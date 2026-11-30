/*
 * Browser tests for the whole page, against the local test server (real React components,
 * real API handlers, stand-in Redis and Brevo). Ported from the old e2e.js, excel.js and
 * cloud-e2e.js, plus checks for what is new: sign-in, saving straight to Redis, failed saves,
 * conflicts between devices, and importing the data the old page left in a browser.
 *
 * Uses Playwright's Chromium, or another Chrome if CHROME_PATH is set.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { chromium, type Browser, type Page } from 'playwright';
import { start, PASSWORD } from './harness/server';

const fails: string[] = [];
function ok(name: string, cond: unknown, extra?: string) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' -> ' + extra : ''));
  if (!cond) fails.push(name);
}
function plusDays(n: number) {
  const d = new Date(); d.setDate(d.getDate() + n);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

(async () => {
  const s = await start(0);
  const URL = 'http://127.0.0.1:' + s.port + '/';
  const b: Browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const errs: string[] = [];
  const stored = () => { const r = s.fakes.db['tcp:state']; return r ? JSON.parse(r) : null; };

  async function device(seed?: Record<string, unknown>, width?: number): Promise<Page> {
    const ctx = await b.newContext({ viewport: { width: width || 1200, height: 1000 } });
    if (seed) await ctx.addInitScript(function (kv: Record<string, unknown>) {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      Object.keys(kv).forEach(function (k) { localStorage.setItem(k, JSON.stringify(kv[k])); });
    }, seed);
    // The test machine has no internet: answer the font and Excel library requests locally.
    await ctx.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await ctx.route('**/xlsx.full.min.js', r => r.fulfill({ contentType: 'application/javascript', body: `
      window.__sheets = {};
      window.XLSX = { utils: {
        book_new: () => ({}),
        aoa_to_sheet: (aoa) => ({ aoa }),
        book_append_sheet: (wb, ws, name) => { window.__sheets[name] = ws.aoa; }
      }, write: () => new ArrayBuffer(8) };` }));
    const p = await ctx.newPage();
    countPuts(p);
    p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    p.on('dialog', async d => { errs.push('DIALOG: ' + d.message()); await d.dismiss(); });
    await p.goto(URL);
    return p;
  }
  async function signIn(p: Page, pw?: string) {
    await p.waitForSelector('#cl-pw');
    await p.fill('#cl-pw', pw || PASSWORD);
    await p.click('#cl-go');
    await p.waitForSelector('#tab-c', { timeout: 5000 });
  }
  // Counts finished saves per page. saved() waits for the next one after the action that
  // triggered it (saves wait 500 ms after a change, so the count is read before it happens).
  const puts = new WeakMap<Page, number>();
  function countPuts(p: Page) {
    puts.set(p, 0);
    p.on('requestfinished', r => { if (r.method() === 'PUT' && r.url().endsWith('/api/state')) puts.set(p, (puts.get(p) || 0) + 1); });
    p.on('requestfailed', r => { if (r.method() === 'PUT' && r.url().endsWith('/api/state')) puts.set(p, (puts.get(p) || 0) + 1); });
  }
  async function saved(p: Page) {
    const before = puts.get(p) || 0;
    const until = Date.now() + 5000;
    while ((puts.get(p) || 0) <= before && Date.now() < until) await p.waitForTimeout(50);
    await p.waitForTimeout(100); // let the page show the result
  }
  const text = (p: Page, sel: string) => p.textContent(sel).then(t => t || '');
  // Editing a contract moves the cursor to the vessel box a moment later; wait for it before typing elsewhere.
  const waitForVessel = (p: Page) => p.waitForFunction(() => document.activeElement && document.activeElement.id === 'c-vessel', null, { timeout: 3000 }).catch(() => null);

  /* ---------- Signing in ---------- */
  console.log('signing in');
  const A = await device();
  await A.waitForSelector('#cl-pw');
  ok('first visit shows the sign-in screen', await A.isVisible('#cl-pw') && !(await A.isVisible('#tab-c')));
  await A.fill('#cl-pw', 'nope'); await A.click('#cl-go'); await A.waitForTimeout(300);
  ok('wrong password message', /not right/.test(await text(A, '#login-msg')), await text(A, '#login-msg'));
  await A.fill('#cl-pw', PASSWORD); await A.press('#cl-pw', 'Enter');
  await A.waitForSelector('#tab-c', { timeout: 5000 }).catch(() => null);
  ok('Enter signs in and shows the app', await A.isVisible('#tab-c'));
  ok('the app is called Notices Calendar', (await text(A, 'h1')) === 'Notices Calendar' && (await A.title()) === 'Notices Calendar');
  ok('empty team data shows empty lists', /No contracts yet/.test(await text(A, '#list')));
  ok('no import offer when the browser has no old data', !(await A.isVisible('#import')));
  ok('password remembered on this device', await A.evaluate(() => JSON.parse(localStorage.getItem('deadlineCalendar.cloud.v1') || '{}').pw === 'test-pass'));
  await A.reload(); await A.waitForSelector('#tab-c', { timeout: 5000 }).catch(() => null);
  ok('stays signed in after reload', await A.isVisible('#tab-c'));

  /* ---------- Contracts and notices (from the old e2e.js) ---------- */
  console.log('workflow');
  await A.click('#c-submit'); await A.waitForTimeout(200);
  ok('empty form saves nothing', (await A.locator('#list .ccard').count()) === 0);
  await A.fill('#c-vessel', 'MV Aurora'); await A.fill('#c-party', 'Nordic Bulk');
  await A.fill('#c-ref', 'TC-1'); await A.fill('#c-del', '2026-11-20'); await A.fill('#c-red', '2026-11-10');
  await A.click('#c-submit'); await A.waitForTimeout(200);
  ok('redelivery before delivery is refused', /on or after/.test(await text(A, '#c-msg')) && (await A.locator('#list .ccard').count()) === 0);
  await A.fill('#c-red', '2027-05-20');
  await A.click('#c-submit'); await saved(A);
  let st = stored();
  ok('contract saved to Redis', st && st.state.contracts.length === 1 && st.state.contracts[0].vessel === 'MV Aurora', JSON.stringify(st && st.state.contracts[0]));
  ok('success message', /Contract saved/.test(await text(A, '#c-msg')));
  ok('form cleared', (await A.inputValue('#c-vessel')) === '');
  ok('contract card shown', (await A.locator('#list .ccard').count()) === 1);
  await A.click('#today');
  if (new Date().getFullYear() === 2026 && new Date().getMonth() === 10) ok('calendar shows delivery', (await A.locator('.chip.leg').count()) >= 1);
  ok('save line says saved', /All changes saved/.test(await text(A, '#save-msg')));

  await A.click('#tab-n');
  ok('notices pane visible', await A.isVisible('#pane-n'));
  ok('contracts pane hidden', !(await A.isVisible('#pane-c')));
  ok('hint shows estimate', /10 days/.test(await text(A, '#n-hint')), await text(A, '#n-hint'));
  await A.click('#n-days-dd summary');
  await A.check('#n-days input[value="5"]'); await A.check('#n-days input[value="2"]');
  ok('summary text', /10, 5, 2 days selected/.test(await text(A, '#n-days-sum')), await text(A, '#n-days-sum'));
  await A.click('#n-submit'); await saved(A);
  st = stored();
  ok('3 notices created', st.state.notices.length === 3, st.state.notices.map((n: any) => n.title + ' ' + n.date).join(' | '));
  ok('dates correct', ['2026-11-10', '2026-11-15', '2026-11-18'].every(d => st.state.notices.some((n: any) => n.date === d)));
  ok('reminders saved', st.state.notices[0].rems && st.state.notices[0].rems[0].days === 7);
  await A.click('#n-submit'); await A.waitForTimeout(300);
  ok('same notices are not added twice', /already on this contract/.test(await text(A, '#n-msg')) && stored().state.notices.length === 3);

  await A.selectOption('#n-what', 'Redelivery notice');
  ok('redelivery default 30 ticked', await A.isChecked('#n-days input[value="30"]'));
  await A.click('#n-submit'); await saved(A);
  ok('redelivery notice date 2027-04-20', stored().state.notices.some((n: any) => n.date === '2027-04-20'));

  await A.selectOption('#n-what', 'Heel nomination');
  ok('heel offers Count from, redelivery first', await A.isVisible('#n-from') && (await A.inputValue('#n-from')) === 'redelivery');
  await A.selectOption('#n-from', 'date');
  ok('heel with a specific date shows date box', await A.isVisible('#n-date'));
  ok('heel with a specific date hides day picker', !(await A.isVisible('#n-days-wrap')));
  await A.selectOption('#n-what', 'Delivery notice');
  ok('one ticked period of 10 reads "10 days selected"', /^10 days selected$/.test((await text(A, '#n-days-sum')).trim()), await text(A, '#n-days-sum'));
  await A.selectOption('#n-what', 'Heel nomination'); await A.selectOption('#n-from', 'date');
  ok('there is no Type field', (await A.locator('#n-type').count()) === 0);
  const soon = plusDays(2);
  await A.fill('#n-date', soon);
  await A.fill('#n-remind', '7'); await A.fill('#n-to1', 'a@x.com, b@x.com');
  await A.fill('#n-remind2', '3'); await A.fill('#n-to2', 'bad-address');
  await A.click('#n-submit'); await A.waitForTimeout(200);
  ok('bad email address is caught', /Please fix: bad-address/.test(await text(A, '#n-msg')));
  await A.fill('#n-to2', 'c@x.com');
  await A.fill('#n-remind3', '1'); await A.fill('#n-to3', 'd@x.com');
  await A.click('#n-submit'); await saved(A);
  const heel = stored().state.notices.find((n: any) => n.title === 'Heel nomination');
  ok('heel notice saved', !!heel && heel.date === soon, JSON.stringify(heel));
  ok('recipients saved', heel && heel.rems.length === 3 && heel.rems[0].to.length === 2);
  ok('banner visible', await A.isVisible('#banner'), (await text(A, '#banner')).slice(0, 120));
  ok('email links present', (await A.locator('#nlist a').count()) >= 2);
  const href = await A.locator('#nlist a').first().getAttribute('href');
  // Two days before the due date the 3-day reminder is the one reached, so its recipient gets the link.
  ok('Outlook link goes to the reminder reached', /outlook\.office\.com.*to=c%40x\.com&subject=Reminder/.test(href || ''), (href || '').slice(0, 100));

  await A.selectOption('#n-what', '');
  await A.fill('#n-title', 'Hire payment'); await A.fill('#n-date', '2026-12-01'); await A.fill('#n-time', '14:30');
  await A.click('#n-submit'); await saved(A);
  ok('custom notice saved', stored().state.notices.some((n: any) => n.title === 'Hire payment'));
  ok('due time saved and shown', stored().state.notices.some((n: any) => n.title === 'Hire payment' && n.time === '14:30') && /at 14:30/.test(await A.locator('#nlist li').filter({ hasText: 'Hire payment' }).innerText()));
  ok('notices without a time stay date-only', stored().state.notices.filter((n: any) => n.title !== 'Hire payment').every((n: any) => n.time === undefined));

  // calendar click fills the due date
  await A.click('#today');
  await A.locator('.cell:not(.blank)').nth(3).click();
  const picked = await A.locator('.cell.sel').getAttribute('aria-label');
  ok('calendar click fills due date', picked !== null && (await A.inputValue('#n-date')) === picked.slice(0, 10), picked + ' / ' + (await A.inputValue('#n-date')));
  ok('chips have text', (await A.locator('.cell .chip').count()) > 0);

  // edit notice
  const editBtns = A.locator('#nlist .editbtn');
  ok('edit buttons exist', (await editBtns.count()) >= 6, 'count=' + (await editBtns.count()));
  await A.locator('#nlist li').filter({ hasText: 'Hire payment' }).locator('.editbtn').click();
  ok('edit mode label', (await text(A, '#n-sum')) === 'Edit notice');
  ok('cancel visible', await A.isVisible('#n-cancel'));
  ok('title prefilled', (await A.inputValue('#n-title')).length > 0);
  ok('time prefilled', (await A.inputValue('#n-time')) === '14:30');
  await A.fill('#n-title', 'EDITED title'); await A.fill('#n-date', '2026-12-24'); await A.fill('#n-time', '09:15');
  await A.click('#n-submit'); await saved(A);
  st = stored();
  ok('notice edit applied', st.state.notices.some((n: any) => n.title === 'EDITED title' && n.date === '2026-12-24' && n.time === '09:15'));
  ok('count unchanged after edit', st.state.notices.length === 6, 'n=' + st.state.notices.length);
  ok('form reset after edit', (await text(A, '#n-sum')) === 'Add a notice' && (await A.inputValue('#n-what')) === 'Delivery notice');

  // edit contract
  await A.click('#tab-c');
  await A.click('#list .ccard button:has-text("Edit contract")'); await waitForVessel(A);
  ok('contract form prefilled', (await A.inputValue('#c-vessel')) === 'MV Aurora');
  await A.fill('#c-vessel', 'MV Borealis');
  await A.fill('#c-del-time', '08:00'); await A.fill('#c-red-time', '17:30');
  await A.press('#c-vessel', 'Enter'); await saved(A);
  st = stored();
  ok('Enter saves the contract edit', st.state.contracts[0].vessel === 'MV Borealis' && st.state.contracts.length === 1);
  ok('contract times saved and shown', st.state.contracts[0].deliveryTime === '08:00' && st.state.contracts[0].redeliveryTime === '17:30' && /at 08:00.*at 17:30/.test(await A.locator('#list .ccard').first().innerText()));
  ok('notices still linked', st.state.notices.every((n: any) => n.cid === st.state.contracts[0].id));

  // second contract, "Add notice" from its card
  await A.fill('#c-vessel', 'MV Two'); await A.fill('#c-party', 'Other Ltd'); await A.fill('#c-del', '2026-12-05'); await A.fill('#c-red', '2027-01-05');
  await A.click('#c-submit'); await saved(A);
  ok('2 contract cards', (await A.locator('#list .ccard').count()) === 2);
  await A.locator('#list .ccard').filter({ hasText: 'MV Two' }).locator('button:has-text("Add notice")').click();
  ok('switched to notices tab', await A.isVisible('#pane-n'));
  ok('contract preselected', /MV Two/.test(await A.evaluate(() => (document.getElementById('n-contract') as HTMLSelectElement).selectedOptions[0].textContent || '')));

  // reload: everything comes back from Redis
  await A.reload(); await A.waitForSelector('#tab-c');
  ok('contracts come back after reload', (await A.locator('#list .ccard').count()) === 2);
  ok('nothing kept in the browser as a data copy', await A.evaluate(() => localStorage.getItem('deadlineCalendar.v2') === null));

  // on/off switch and delete (after a reload the contract groups start closed)
  await A.click('#tab-n');
  ok('notice groups start closed after a reload', (await A.locator('#nlist details.ngroup[open]').count()) === 0 && /Show/.test(await text(A, '#nlist details.ngroup summary')));
  await A.locator('#nlist details.ngroup summary').first().click(); await A.waitForTimeout(150);
  ok('opening a group shows its notices', await A.locator('#nlist li').first().isVisible() && /Hide/.test(await text(A, '#nlist details.ngroup summary')), String(await A.locator('#nlist li').first().isVisible()) + ' / ' + await text(A, '#nlist details.ngroup summary') + ' / ' + await A.locator('#nlist details.ngroup').first().evaluate(e => String((e as HTMLDetailsElement).open)));
  await A.locator('#nlist li').filter({ hasText: 'Redelivery notice' }).locator('.switch').click(); await saved(A);
  ok('done saved', stored().state.notices.some((n: any) => n.done));
  await A.locator('#nlist li').filter({ hasText: 'Delivery notice (2 days)' }).locator('.del').click(); await saved(A);
  ok('delete notice', stored().state.notices.length === 5);
  await A.click('#tab-c');
  const two = A.locator('#list .ccard').filter({ hasText: 'MV Two' });
  await two.locator('button.danger').click();
  ok('delete asks for a second click', /Click again/.test(await two.locator('button.danger').textContent() || '') && stored().state.contracts.length === 2);
  await two.locator('button.danger').click(); await saved(A);
  ok('second click deletes the contract', stored().state.contracts.length === 1);

  /* ---------- Excel (from the old excel.js) ---------- */
  console.log('excel');
  await A.click('#xl'); await A.waitForFunction(() => /downloaded|did not load/.test(document.getElementById('xl-msg')?.textContent || ''), null, { timeout: 5000 });
  const sheets: any = await A.evaluate(() => (window as any).__sheets);
  ok('two sheets built', sheets && Object.keys(sheets).join() === 'Contracts,Notices by contract', sheets && Object.keys(sheets).join());
  const nrows = sheets && sheets['Notices by contract'];
  ok('every row has 19 columns, ending Comments then Operator', nrows && nrows.every((r: any[]) => r.length === 19) && nrows[0][17] === 'Comments' && nrows[0][18] === 'Operator' && nrows[0][10] === 'Actioned');
  const drow = nrows && nrows.find((r: any[]) => r[5] === 'Delivery notice (10 days)');
  ok('dates are Excel date numbers', drow && drow[7].t === 'n' && drow[7].v === 46336, drow && JSON.stringify(drow[7]));

  /* ---------- Saving fails, then recovers ---------- */
  console.log('failed save');
  await A.route('**/api/state', r => r.request().method() === 'PUT' ? r.abort() : r.continue());
  await A.click('#tab-n');
  await A.locator('#nlist li').filter({ hasText: 'Delivery notice (5 days)' }).locator('.switch').click();
  await A.waitForSelector('#save-retry', { timeout: 5000 }).catch(() => null);
  ok('failed save is shown with a retry button', /Not saved/.test(await text(A, '#save-msg')) && await A.isVisible('#save-retry'), await text(A, '#save-msg'));
  await A.unroute('**/api/state');
  await A.click('#save-retry'); await saved(A);
  ok('retry saves the change', stored().state.notices.filter((n: any) => n.done).length === 2);

  /* ---------- Email reminders panel (from the old cloud-e2e.js) ---------- */
  console.log('email panel');
  await A.click('#cloud summary');
  await A.fill('#cl-to', 'bad'); await A.click('#cl-test');
  ok('bad test address caught in page', /valid email/.test(await text(A, '#cl-msg')));
  await A.fill('#cl-to', 'me@x.com'); await A.click('#cl-test'); await A.waitForTimeout(400);
  ok('test email sent', /Test email sent/.test(await text(A, '#cl-msg')) && s.fakes.sentMails.length === 1, await text(A, '#cl-msg'));
  s.fakes.mode.brevo = 'fail';
  await A.click('#cl-test'); await A.waitForTimeout(400);
  ok('Brevo refusal shown with reason', /Brevo refused.*sender/.test(await text(A, '#cl-msg')), await text(A, '#cl-msg'));
  s.fakes.mode.brevo = 'ok';
  await A.click('#cl-prev'); await A.waitForTimeout(500);
  ok('preview lists the due reminder', /1 reminder email/.test(await text(A, '#cl-msg')) && /Heel nomination/.test(await text(A, '#cl-out')), await text(A, '#cl-msg'));
  ok('preview sent nothing', s.fakes.sentMails.length === 1);
  await A.click('#cl-run'); await A.waitForFunction(() => /sent,/.test(document.getElementById('cl-msg')?.textContent || ''), null, { timeout: 5000 }).catch(() => null);
  ok('run sends the email', /1 sent, 0 failed/.test(await text(A, '#cl-msg')) && s.fakes.sentMails.length === 2, await text(A, '#cl-msg'));
  await A.click('#cl-run'); await A.waitForTimeout(500);
  ok('second run sends nothing', /0 sent/.test(await text(A, '#cl-msg')) && s.fakes.sentMails.length === 2);
  await A.click('#cl-stat'); await A.waitForTimeout(400);
  ok('sent list shows the email', /sent: Heel nomination/.test(await text(A, '#cl-out')), await text(A, '#cl-out'));

  /* ---------- A second device ---------- */
  console.log('two devices');
  const B = await device();
  await signIn(B);
  ok('second device sees the team data', (await B.locator('#list .ccard').count()) === 1 && /MV Borealis/.test(await text(B, '#list')));
  await B.click('#list .ccard button:has-text("Edit contract")'); await waitForVessel(B);
  await B.fill('#c-ref', 'FROM-B'); await B.click('#c-submit'); await saved(B);
  ok('second device saves', stored().state.contracts[0].ref === 'FROM-B', stored().state.contracts.map((c: any) => c.vessel + ':' + c.ref).join() + ' / ' + await text(B, '#save-msg') + ' / ' + await text(B, '#c-msg'));
  await A.evaluate(() => window.dispatchEvent(new Event('focus'))); await A.waitForTimeout(500);
  ok('first device picks up the change when it comes back', /Ref FROM-B/.test(await text(A, '#list')), await text(A, '#save-msg'));

  // conflict: B saves, then A saves from the older version
  await B.click('#list .ccard button:has-text("Edit contract")'); await waitForVessel(B);
  await B.fill('#c-ref', 'NEWER-B'); await B.click('#c-submit'); await saved(B);
  await A.click('#tab-c');
  await A.click('#list .ccard button:has-text("Edit contract")'); await waitForVessel(A);
  await A.fill('#c-ref', 'STALE-A'); await A.click('#c-submit');
  await A.waitForSelector('#conflict', { timeout: 5000 }).catch(() => null);
  ok('stale device is asked to choose, nothing overwritten', await A.isVisible('#conflict') && stored().state.contracts[0].ref === 'NEWER-B', await text(A, '#save-msg'));
  await A.click('#cf-theirs'); await A.waitForTimeout(200);
  ok('"use the saved version" shows it', /Ref NEWER-B/.test(await text(A, '#list')) && !(await A.isVisible('#conflict')));
  await A.click('#list .ccard button:has-text("Edit contract")'); await waitForVessel(A);
  await A.fill('#c-ref', 'A-AGAIN'); await A.click('#c-submit'); await saved(A);
  ok('after choosing, saving works again', stored().state.contracts[0].ref === 'A-AGAIN');

  await B.click('#list .ccard button:has-text("Edit contract")'); await waitForVessel(B);
  await B.fill('#c-ref', 'B-WINS'); await B.click('#c-submit');
  await B.waitForSelector('#conflict', { timeout: 5000 }).catch(() => null);
  ok('the other device also gets the choice', await B.isVisible('#conflict'));
  await B.click('#cf-mine'); await saved(B);
  ok('"keep my version" overwrites', stored().state.contracts[0].ref === 'B-WINS');

  /* ---------- Importing what the old page left in a browser ---------- */
  console.log('import');
  const team = stored().state;
  const oldData = { contracts: [team.contracts[0], { id: 'old-c', ref: '', vessel: 'MV Old', party: 'Legacy Ltd', delivery: '2027-02-01', redelivery: '2027-08-01' }],
    notices: [team.notices[0], { id: 'old-n1', cid: 'old-c', title: 'Old notice', type: 'shipping', date: '2027-01-20', done: false, rems: [{ days: 7, to: ['old@x.com'] }] },
      { id: 'old-n2', cid: 'old-c', title: 'Older shape', type: 'contract', date: '2027-01-25', remind: 5 }] };
  const D = await device({ 'deadlineCalendar.v2': oldData });
  await signIn(D);
  ok('offer to import appears', await D.isVisible('#import'));
  ok('offer counts only what is missing', /1 contract and 2 notices are/.test(await text(D, '#import')), await text(D, '#import'));
  await D.click('#imp-go');
  await D.waitForSelector('#import', { state: 'detached', timeout: 5000 }).catch(() => null);
  st = stored();
  ok('import adds the missing data', st.state.contracts.length === 2 && st.state.notices.some((n: any) => n.id === 'old-n1') && st.state.notices.some((n: any) => n.id === 'old-n2'));
  ok('import keeps the older reminder format', st.state.notices.find((n: any) => n.id === 'old-n2').remind === 5);
  ok('import did not change the existing contract', st.state.contracts[0].ref === 'B-WINS');
  ok('imported data shown', /MV Old/.test(await text(D, '#list')));
  ok('old browser data is kept, not deleted', await D.evaluate(() => !!localStorage.getItem('deadlineCalendar.v2')));
  await D.reload(); await D.waitForSelector('#tab-c');
  ok('no second offer after importing', !(await D.isVisible('#import')));

  const E = await device({ 'deadlineCalendar.items.v1': [{ id: 'flat1', title: 'Very old notice', type: 'shipping', date: '2027-03-01', remind: 3 }] });
  await signIn(E);
  ok('the original flat list is offered too', await E.isVisible('#import') && /1 contract and 1 notice are/.test(await text(E, '#import')), await text(E, '#import'));
  await E.click('#imp-later');
  ok('"not now" hides the offer', !(await E.isVisible('#import')));
  await E.reload(); await E.waitForSelector('#tab-c');
  ok('"not now" asks again next time', await E.isVisible('#import'));
  await E.click('#imp-never');
  await E.reload(); await E.waitForSelector('#tab-c');
  ok('"don\'t ask again" is remembered', !(await E.isVisible('#import')) && !stored().state.notices.some((n: any) => n.id === 'flat1'));

  /* ---------- Sign out ---------- */
  console.log('sign out');
  await E.click('#cloud summary'); await E.click('#cl-off');
  await E.waitForSelector('#cl-pw', { timeout: 5000 }).catch(() => null);
  ok('sign out shows the sign-in screen and forgets the password', await E.isVisible('#cl-pw') && await E.evaluate(() => JSON.parse(localStorage.getItem('deadlineCalendar.cloud.v1') || '{}').pw === ''));
  await E.reload(); await E.waitForSelector('#cl-pw');
  ok('still signed out after reload', await E.isVisible('#cl-pw'));

  /* ---------- Features added 6-8 Nov: switch, calendar colours, drop-downs, archive, comments ---------- */
  console.log('new features');
  const F = await device();
  await signIn(F);
  async function gotoMonth(p: Page, day: string) {
    await p.click('#today');
    for (let i = 0; i < 14 && !(await p.locator('.cell[aria-label^="' + day + '"]').count()); i++) await p.click('#next');
  }
  const chipOn = (p: Page, day: string, label: string) => p.locator('.cell[aria-label^="' + day + '"] .chip').filter({ hasText: label });
  const dDel = plusDays(20), dRed = plusDays(200), dHeel = plusDays(5), dOpt = plusDays(6), dHire = plusDays(4);
  await F.click('#c-sum');
  await F.fill('#c-vessel', 'MV Feature'); await F.fill('#c-party', 'Test Ltd'); await F.fill('#c-del', dDel); await F.fill('#c-red', dRed);
  await F.fill('#c-operator', '  Maria Ops ');
  await F.click('#c-submit'); await saved(F);
  const fcid = stored().state.contracts.find((c: any) => c.vessel === 'MV Feature').id;
  ok('operator saved on the contract, trimmed', stored().state.contracts.find((c: any) => c.id === fcid).operator === 'Maria Ops');
  ok('contract card shows the operator', /Operator: Maria Ops/.test(await F.locator('#list .ccard').filter({ hasText: 'MV Feature' }).innerText()));
  await F.locator('#list .ccard').filter({ hasText: 'MV Feature' }).locator('button:has-text("Add notice")').click();
  await F.click('#n-submit'); await saved(F);   // Delivery notice, 10 days by default
  await F.selectOption('#n-what', 'Heel nomination'); await F.selectOption('#n-from', 'date'); await F.fill('#n-date', dHeel); await F.fill('#n-notes', 'Heel note\nsecond line');
  await F.click('#n-submit'); await saved(F);
  ok('comments box cleared after adding', (await F.inputValue('#n-notes')) === '');
  await F.selectOption('#n-what', 'Period lifting option');
  ok('the choice is called Period lifting option', (await F.locator('#n-what option[value="Period lifting option"]').innerText()) === 'Period lifting option' && (await F.locator('#n-what option', { hasText: 'Option period lifting' }).count()) === 0);
  ok('option lifting asks for a date, not notice periods', await F.isVisible('#n-date') && !(await F.isVisible('#n-days-wrap')));
  await F.fill('#n-date', dOpt); await F.fill('#n-notes', 'Declare option'); await F.click('#n-submit'); await saved(F);
  await F.selectOption('#n-what', ''); await F.fill('#n-title', 'Hire payment F'); await F.fill('#n-date', dHire);
  await F.click('#n-submit'); await saved(F);
  let fn = stored().state.notices.filter((n: any) => n.cid === fcid);
  const fget = (t: string) => fn.find((n: any) => n.title === t);
  ok('four notices on the new contract', fn.length === 4, fn.map((n: any) => n.title).join(' | '));
  ok('types set automatically', fget('Delivery notice (10 days)').type === 'shipping' && fget('Heel nomination').type === 'contract' && fget('Period lifting option').type === 'contract' && fget('Hire payment F').type === 'contract');
  ok('comments saved', fget('Heel nomination').notes === 'Heel note\nsecond line' && fget('Period lifting option').notes === 'Declare option' && fget('Hire payment F').notes === undefined);
  ok('comment shown under the notice', /Heel note/.test(await F.locator('#nlist li').filter({ hasText: 'Heel nomination' }).locator('small.notes').innerText()));
  ok('group opens by itself after adding', await F.locator('#nlist li').filter({ hasText: 'Hire payment F' }).isVisible());
  const fItems = F.locator('#nlist details.ngroup').filter({ hasText: 'MV Feature' }).locator('li.item');
  ok('every notice of the contract shows its operator', (await fItems.count()) === 4 && (await fItems.locator('small.op').allInnerTexts()).every(t => t === 'Operator: Maria Ops'));
  ok('notices do not store their own copy of the operator', stored().state.notices.filter((n: any) => n.cid === fcid).every((n: any) => n.operator === undefined));
  ok('notice form shows the contract operator', /Operator: Maria Ops \(from the contract\)/.test(await text(F, '#n-operator')));
  ok('notices of other contracts do not show it', (await F.locator('#nlist details.ngroup').filter({ hasNotText: 'MV Feature' }).locator('small.op').filter({ hasText: 'Maria Ops' }).count()) === 0);

  // calendar colours and what it leaves out
  await gotoMonth(F, fget('Delivery notice (10 days)').date);
  ok('delivery notice on the calendar in green', await chipOn(F, fget('Delivery notice (10 days)').date, 'Delivery notice (10 days) - MV Feature').getAttribute('class').then(c => /\bdn\b/.test(c || '')));
  await gotoMonth(F, dHeel);
  ok('heel nomination in blue', await chipOn(F, dHeel, 'Heel nomination - MV Feature').getAttribute('class').then(c => /\bhn\b/.test(c || '')));
  await gotoMonth(F, dOpt);
  ok('option lifting in orange', await chipOn(F, dOpt, 'Period lifting option - MV Feature').getAttribute('class').then(c => /\bol\b/.test(c || '')));
  await gotoMonth(F, dHire);
  ok('other notices are on the calendar in purple', await chipOn(F, dHire, 'Hire payment F - MV Feature').getAttribute('class').then(c => /\bot\b/.test(c || '')).catch(() => false));
  await gotoMonth(F, dDel);
  ok('delivery date still grey', await chipOn(F, dDel, 'Delivery: MV Feature').getAttribute('class').then(c => /\bleg\b/.test(c || '')));
  ok('legend lists the new colours', /Delivery \/ redelivery notice[\s\S]*Heel nomination[\s\S]*Period lifting option[\s\S]*Other notice/.test(await text(F, '.legend')));
  const legStyle = await F.evaluate(() => ['--dn', '--hn', '--ol', '--ot'].map(n => getComputedStyle(document.documentElement).getPropertyValue(n).trim()));
  ok('the four colours are set and different', legStyle.every(x => x) && new Set(legStyle).size === 4, legStyle.join(' '));

  // double-click opens
  await chipOn(F, dDel, 'Delivery: MV Feature').dblclick();
  ok('double-click on a delivery date opens its contract', await F.isVisible('#pane-c') && (await F.inputValue('#c-vessel')) === 'MV Feature' && (await text(F, '#c-submit')) === 'Save changes');
  ok('contract form shows the operator when editing', (await F.inputValue('#c-operator')) === 'Maria Ops');
  await F.fill('#c-operator', 'Ops Desk B'); await F.click('#c-submit'); await saved(F);
  await F.click('#tab-n');
  ok('changing the operator on the contract updates all its notices', (await F.locator('#nlist details.ngroup').filter({ hasText: 'MV Feature' }).locator('small.op').allInnerTexts()).every(t => t === 'Operator: Ops Desk B') && stored().state.contracts.find((c: any) => c.id === fcid).operator === 'Ops Desk B');
  await gotoMonth(F, dHeel);
  await chipOn(F, dHeel, 'Heel nomination - MV Feature').dblclick();
  ok('double-click on a notice opens it for editing', await F.isVisible('#pane-n') && (await text(F, '#n-sum')) === 'Edit notice' && (await F.inputValue('#n-title')) === 'Heel nomination' && (await F.inputValue('#n-notes')) === 'Heel note\nsecond line');
  await F.fill('#n-notes', '   '); await F.click('#n-submit'); await saved(F);
  fn = stored().state.notices.filter((n: any) => n.cid === fcid);
  ok('emptying the comment removes it, type kept on edit', fget('Heel nomination').notes === undefined && fget('Heel nomination').type === 'contract');

  // on/off switch
  const hire = F.locator('#nlist li').filter({ hasText: 'Hire payment F' });
  ok('switch starts on', await hire.locator('input[role=switch]').isChecked() && /On/.test(await hire.locator('.switch').innerText()));
  await hire.locator('.switch').click(); await saved(F);
  await F.click('#tab-c');
  const offLine = F.locator('#list .ccard').filter({ hasText: 'MV Feature' }).locator('li.line').filter({ hasText: 'Hire payment F' });
  const offRed = await F.evaluate(() => { const e = document.createElement('span'); e.style.color = 'var(--warn)'; document.body.appendChild(e); const c = getComputedStyle(e).color; e.remove(); return c; });
  ok('a switched-off notice is grey and says Off under the contract', /Off/.test(await offLine.locator('.lstat').textContent() || '') && (await offLine.locator('.lstat').evaluate(e => getComputedStyle(e).color)) !== offRed);
  await F.click('#tab-n');
  fn = stored().state.notices.filter((n: any) => n.cid === fcid);
  ok('switching off saves it as actioned', fget('Hire payment F').done === true && /Off/.test(await F.locator('#nlist li').filter({ hasText: 'Hire payment F' }).locator('.switch').innerText()) && /Actioned/.test(await F.locator('#nlist li').filter({ hasText: 'Hire payment F' }).innerText()));
  await F.locator('#nlist li').filter({ hasText: 'Hire payment F' }).locator('input[role=switch]').focus(); await F.keyboard.press('Space'); await saved(F);
  fn = stored().state.notices.filter((n: any) => n.cid === fcid);
  ok('switch works from the keyboard and turns back on', fget('Hire payment F').done === false);

  // contracts tab: notices as a drop-down of lines
  await F.click('#tab-c');
  const fcard = F.locator('#list .ccard').filter({ hasText: 'MV Feature' });
  ok('notice lines start closed', !(await fcard.locator('details.lineset').evaluate(e => (e as HTMLDetailsElement).open)) && /4 notices/.test(await fcard.locator('details.lineset summary').innerText()));
  await fcard.locator('details.lineset summary').click(); await F.waitForTimeout(150);
  ok('drop-down label changes to Hide', /Hide/.test(await fcard.locator('details.lineset summary').innerText()));
  ok('opening shows the notices as lines', (await fcard.locator('li.line').count()) === 4 && await fcard.locator('li.line').first().isVisible());
  const lineColours = await fcard.locator('li.line').evaluateAll(ls => ls.map(l => [l.querySelector('.lname')!.textContent, getComputedStyle(l.querySelector('.lstat')!).color]));
  const red = await F.evaluate(() => { const e = document.createElement('span'); e.style.color = 'var(--warn)'; document.body.appendChild(e); const c = getComputedStyle(e).color; e.remove(); return c; });
  ok('every active notice status is red under the contract, including heel nomination and option lifting', lineColours.length === 4 && lineColours.every(l => l[1] === red), JSON.stringify(lineColours));
  await fcard.locator('button.lname', { hasText: 'Period lifting option' }).click();
  ok('clicking a line opens that notice', await F.isVisible('#pane-n') && (await F.inputValue('#n-title')) === 'Period lifting option');

  // archive a notice from the edit form
  ok('archive button shown only while editing', await F.isVisible('#n-archive'));
  await F.click('#n-archive'); await saved(F);
  fn = stored().state.notices.filter((n: any) => n.cid === fcid);
  ok('archiving saves the flag and date', fget('Period lifting option').archived === true && /^\d{4}-\d{2}-\d{2}$/.test(fget('Period lifting option').archivedAt));
  ok('archived notice leaves the list and the form closes', (await F.locator('#nlist li').filter({ hasText: 'Period lifting option' }).count()) === 0 && (await text(F, '#n-sum')) === 'Add a notice' && !(await F.isVisible('#n-archive')));
  await gotoMonth(F, dOpt);
  ok('archived notice leaves the calendar', (await chipOn(F, dOpt, 'Period lifting option - MV Feature').count()) === 0);
  ok('archive tab shows a count', /\(1\)/.test(await text(F, '#tab-a')), await text(F, '#tab-a'));
  await F.click('#tab-c');
  ok('contract card counts the archived notice', /3 notices.*\(1 archived\)/.test(await F.locator('#list .ccard').filter({ hasText: 'MV Feature' }).innerText()));
  await F.click('#tab-a');
  ok('archive tab lists the notice', /Period lifting option/.test(await text(F, '#alist')));
  await F.locator('#alist button', { hasText: 'Restore' }).click(); await saved(F);
  fn = stored().state.notices.filter((n: any) => n.cid === fcid);
  ok('restore brings it back', !fget('Period lifting option').archived && /Restored/.test(await text(F, '#a-msg')) && /Nothing archived/.test(await text(F, '#alist')));

  // archive the whole contract
  await F.click('#tab-c');
  await F.locator('#list .ccard').filter({ hasText: 'MV Feature' }).locator('button:has-text("Archive contract")').click(); await saved(F);
  ok('archiving a contract saves the flag', stored().state.contracts.find((c: any) => c.id === fcid).archived === true);
  ok('archived contract leaves the Contracts tab', (await F.locator('#list .ccard').filter({ hasText: 'MV Feature' }).count()) === 0 && /Archived MV Feature/.test(await text(F, '#c-msg')));
  ok('its notices leave the Notices tab', (await F.locator('#nlist li').filter({ hasText: 'Hire payment F' }).count()) === 0);
  ok('it is not offered when adding a notice', !(await F.evaluate((id: string) => Array.from(document.querySelectorAll('#n-contract option')).some(o => (o as HTMLOptionElement).value === id), fcid)));
  await gotoMonth(F, dDel);
  ok('its dates leave the calendar', (await chipOn(F, dDel, 'MV Feature').count()) === 0);
  ok('its notices are not in the alert banner', !/MV Feature/.test(await F.locator('#banner').count() ? await text(F, '#banner') : ''));
  await F.click('#tab-a');
  const acard = F.locator('#alist .acontract').filter({ hasText: 'MV Feature' });
  ok('archive tab lists the contract with its notices', (await acard.count()) === 1 && (await acard.locator('li.line').count()) === 4);
  await acard.locator('button:has-text("Restore contract")').click(); await saved(F);
  ok('restore contract brings it back', !stored().state.contracts.find((c: any) => c.id === fcid).archived && (await F.locator('#alist .acontract').count()) === 0);

  // Excel keeps comments and archived status
  await F.click('#tab-c');
  await F.locator('#list .ccard').filter({ hasText: 'MV Feature' }).locator('button:has-text("Archive contract")').click(); await saved(F);
  await F.click('#xl'); await F.waitForFunction(() => /downloaded|did not load/.test(document.getElementById('xl-msg')?.textContent || ''), null, { timeout: 5000 });
  const fsheets: any = await F.evaluate(() => (window as any).__sheets);
  const optRow = fsheets['Notices by contract'].find((r: any[]) => r[0] === 'MV Feature' && r[5] === 'Period lifting option');
  ok('Excel has the comment, the archived status and the operator', optRow && optRow[17] === 'Declare option' && optRow[9] === 'Archived' && optRow[18] === 'Ops Desk B', JSON.stringify(optRow && [optRow[9], optRow[17], optRow[18]]));
  const fsum = fsheets['Contracts'].find((r: any[]) => r[0] === 'MV Feature');
  ok('Excel contracts sheet has the operator', fsum && fsum[8] === 'Ops Desk B' && fsheets['Contracts'][0][8] === 'Operator');

  // delete the archived contract for good
  await F.click('#tab-a');
  const del = F.locator('#alist .acontract').filter({ hasText: 'MV Feature' }).locator('button.danger');
  await del.click();
  ok('deleting an archived contract asks for a second click', /Click again/.test(await del.innerText()) && !!stored().state.contracts.find((c: any) => c.id === fcid));
  await del.click(); await saved(F);
  ok('second click deletes the contract and its notices', !stored().state.contracts.find((c: any) => c.id === fcid) && !stored().state.notices.some((n: any) => n.cid === fcid));

  /* ---------- Phone width ---------- */
  /* ---------- Heel nomination counted from a contract date (2026-11-28) ---------- */
  console.log('heel nomination dates');
  const H = await device();
  await signIn(H);
  await H.click('#c-sum');
  await H.fill('#c-vessel', 'MV Heel'); await H.fill('#c-party', 'Heel Ltd');
  await H.fill('#c-del', '2027-03-01'); await H.fill('#c-red', '2027-09-30'); await H.fill('#c-red-time', '14:00');
  await H.click('#c-submit'); await saved(H);
  const hcid = stored().state.contracts.find((c: any) => c.vessel === 'MV Heel').id;
  await H.locator('#list .ccard').filter({ hasText: 'MV Heel' }).locator('button:has-text("Add notice")').click();
  await H.selectOption('#n-what', 'Heel nomination');
  ok('Count from appears for heel nomination only', await H.isVisible('#n-from'));
  // Heel days are typed in one number box (owner's request, 2026-11-28), not ticked.
  ok('counting from redelivery shows a number box for the days, not tick boxes or a date', await H.isVisible('#n-heel-days') && !(await H.isVisible('#n-days-wrap')) && !(await H.isVisible('#n-date')));
  ok('the number box is labelled for the redelivery date and starts empty', /Days before the redelivery date/.test(await text(H, '#n-heel-days-wrap')) && (await H.inputValue('#n-heel-days')) === '' && /Type the number of days/.test(await text(H, '#n-hint')));
  ok('the box is a number box', (await H.getAttribute('#n-heel-days', 'type')) === 'number');
  await H.click('#n-submit'); await H.waitForTimeout(200);
  ok('empty: asks for the days, adds nothing', !stored().state.notices.some((n: any) => n.cid === hcid));
  await H.press('#n-heel-days', 'e'); await H.press('#n-heel-days', '-');
  ok('letters and minus signs cannot be typed', (await H.inputValue('#n-heel-days')) === '');
  await H.fill('#n-heel-days', '15');
  ok('hint counts back from the redelivery date', /1 notice, counted back from the redelivery date/.test(await text(H, '#n-hint')) && /15 days = Sep 15, 2027/.test(await text(H, '#n-hint')), await text(H, '#n-hint'));
  await H.click('#n-submit'); await saved(H);
  await H.fill('#n-heel-days', '7'); await H.press('#n-heel-days', 'Enter'); await saved(H);
  let hn = stored().state.notices.filter((n: any) => n.cid === hcid);
  const hget = (t: string) => hn.find((n: any) => n.title === t);
  ok('one heel nomination per number typed, counted from redelivery (Enter works too)', hn.length === 2 && hget('Heel nomination (15 days)')?.date === '2027-09-15' && hget('Heel nomination (7 days)')?.date === '2027-09-23', hn.map((n: any) => n.title + ' ' + n.date).join(' | '));
  ok('counted heel nominations are contract obligations', hn.every((n: any) => n.type === 'contract'));
  ok('counted heel nominations take the redelivery time', hn.every((n: any) => n.time === '14:00'));
  await H.selectOption('#n-from', 'delivery');
  ok('the typed number is kept when switching to the delivery date', (await H.inputValue('#n-heel-days')) === '7' && /Days before the delivery date/.test(await text(H, '#n-heel-days-wrap')) && /counted back from the delivery date/.test(await text(H, '#n-hint')));
  await H.click('#n-submit'); await saved(H);
  await H.fill('#n-heel-days', '15'); await H.click('#n-submit'); await saved(H);
  hn = stored().state.notices.filter((n: any) => n.cid === hcid);
  ok('counted from the delivery date', hn.length === 4 && hn.some((n: any) => n.title === 'Heel nomination (15 days)' && n.date === '2027-02-14') && hn.some((n: any) => n.title === 'Heel nomination (7 days)' && n.date === '2027-02-22'), hn.map((n: any) => n.title + ' ' + n.date).join(' | '));
  await H.fill('#n-heel-days', '4000'); await H.click('#n-submit'); await H.waitForTimeout(300);
  ok('more than 3650 days is refused', stored().state.notices.filter((n: any) => n.cid === hcid).length === 4);
  await H.fill('#n-heel-days', '0');
  ok('0 days means on the contract date itself', /0 days = Mar 1, 2027/.test(await text(H, '#n-hint')), await text(H, '#n-hint'));
  await H.selectOption('#n-what', 'Delivery notice');
  ok('delivery notices still use the tick boxes', await H.isVisible('#n-days-wrap') && !(await H.isVisible('#n-heel-days')));
  await H.selectOption('#n-what', 'Heel nomination');
  await H.selectOption('#n-from', 'date');
  await H.fill('#n-date', '2027-06-10');
  await H.click('#n-submit'); await saved(H);
  hn = stored().state.notices.filter((n: any) => n.cid === hcid);
  ok('a specific date still works', hn.length === 5 && hn.some((n: any) => n.title === 'Heel nomination' && n.date === '2027-06-10'));
  await gotoMonth(H, '2027-09-15');
  ok('counted heel nomination shows in blue on the calendar', /\bhn\b/.test(await chipOn(H, '2027-09-15', 'Heel nomination (15 days)').getAttribute('class') || ''));
  await H.selectOption('#n-what', 'Delivery notice');
  ok('Count from is hidden for other notices', !(await H.isVisible('#n-from')));
  await H.locator('#nlist li').filter({ hasText: 'Heel nomination (15 days)' }).first().locator('.editbtn').click();
  ok('editing a heel nomination shows its date, not Count from', (await text(H, '#n-sum')) === 'Edit notice' && !(await H.isVisible('#n-from')) && await H.isVisible('#n-date'));
  await H.click('#n-cancel');

  /* ---------- "Add notice" on a contract card always opens a fresh form (bug, 2026-11-28) ---------- */
  console.log('add notice from a contract card');
  const addFromCard = async () => {
    await H.click('#tab-c');
    await H.locator('#list .ccard').filter({ hasText: 'MV Heel' }).locator('button:has-text("Add notice")').click();
  };
  const freshForm = async () => (await text(H, '#n-sum')) === 'Add a notice' && (await H.inputValue('#n-what')) === 'Delivery notice'
    && await H.isVisible('#n-days-wrap') && !(await H.isVisible('#n-other-wrap')) && !(await H.isVisible('#n-cancel'));
  await H.selectOption('#n-what', ''); await H.fill('#n-title', 'Bunker survey'); await H.fill('#n-date', '2027-05-01');
  await H.click('#n-submit'); await saved(H);
  await addFromCard();
  ok('after adding an "Other" notice, Add notice shows the notice periods again', await freshForm(), await H.inputValue('#n-what'));
  await H.locator('#nlist li').filter({ hasText: 'Bunker survey' }).locator('.editbtn').click();
  ok('editing a notice', (await text(H, '#n-sum')) === 'Edit notice');
  await addFromCard();
  ok('Add notice while editing starts a new notice instead', await freshForm(), await text(H, '#n-sum'));
  ok('the notice being edited is left unchanged', stored().state.notices.some((n: any) => n.title === 'Bunker survey' && n.date === '2027-05-01'));
  await H.selectOption('#n-what', 'Heel nomination'); await H.selectOption('#n-from', 'date');
  await addFromCard();
  ok('Count from goes back to the redelivery date', await freshForm() && (await H.inputValue('#n-from')) === 'redelivery');
  ok('the contract is chosen for you', /MV Heel/.test(await H.evaluate(() => (document.getElementById('n-contract') as HTMLSelectElement).selectedOptions[0].textContent || '')));

  /* ---------- Finding contracts: search box, status buttons, contract picker (2026-11-28) ---------- */
  console.log('finding contracts');
  const S = await device();
  await signIn(S);
  async function addContract(vessel: string, party: string, ref: string, op: string, d: number, r: number) {
    if (!(await S.isVisible('#c-vessel'))) await S.click('#c-sum');
    await S.fill('#c-vessel', vessel); await S.fill('#c-party', party); await S.fill('#c-ref', ref); await S.fill('#c-operator', op);
    await S.fill('#c-del', plusDays(d)); await S.fill('#c-red', plusDays(r));
    await S.click('#c-submit'); await saved(S);
  }
  await addContract('MV Alpha', 'Fleet Nordic Bulk', 'TC-2025-001', 'Maria Fleet', -400, -100);   // ended
  await addContract('MV Bravo', 'Fleet Ocean Trade', 'TC-2026-014', '', -30, 200);              // active
  await addContract('MV Charlie', 'Fleet Nordic Tankers', '', 'John Fleet', 40, 400);           // upcoming
  await addContract('MV Delta', 'Fleet Blue Sea', '', '', -10, 50);                             // active
  const cards = async () => (await S.locator('#list .ccard strong').allInnerTexts()).filter(t => /Fleet/.test(t)).map(t => t.split(' / ')[0]).sort().join(',');
  const pressed = async (sel: string) => (await S.getAttribute(sel, 'aria-pressed')) === 'true';
  ok('list starts on All', await pressed('#c-ph-all'));
  await S.fill('#c-find', 'fleet');
  ok('search narrows the list as you type', (await cards()) === 'MV Alpha,MV Bravo,MV Charlie,MV Delta' && (await S.locator('#list .ccard').count()) === 4, await cards());
  ok('no "Showing ... / Show all" line under the buttons (owner removed it)', (await S.locator('.fcount, #c-count, #c-showall').count()) === 0 && !/Showing|Show all/.test(await text(S, '.finder')));
  ok('status buttons count what the search found', /All\s*4/.test(await text(S, '#c-ph-all')) && /Active now\s*2/.test(await text(S, '#c-ph-active')) && /Upcoming\s*1/.test(await text(S, '#c-ph-upcoming')) && /Ended\s*1/.test(await text(S, '#c-ph-ended')));
  await S.fill('#c-find', 'fleet nordic');
  ok('several words must all match', (await cards()) === 'MV Alpha,MV Charlie', await cards());
  await S.fill('#c-find', 'tc-2026-014');
  ok('finds a contract by its reference, any case', (await S.locator('#list .ccard').count()) === 1 && (await cards()) === 'MV Bravo');
  await S.fill('#c-find', 'john fleet');
  ok('finds a contract by its operator', (await cards()) === 'MV Charlie', await cards());
  await S.fill('#c-find', 'fleet');
  await S.click('#c-ph-upcoming');
  ok('Upcoming: delivery still to come', (await cards()) === 'MV Charlie' && await pressed('#c-ph-upcoming'));
  await S.click('#c-ph-ended');
  ok('Ended: redelivery has passed', (await cards()) === 'MV Alpha');
  await S.click('#c-ph-active');
  ok('Active now: between delivery and redelivery', (await cards()) === 'MV Bravo,MV Delta');
  await S.fill('#c-find', 'zzzz');
  ok('no match: empty list, the buttons show 0, no "No contracts match" line', (await S.locator('#list .ccard').count()) === 0 && /All\s*0/.test(await text(S, '#c-ph-all')) && !/No contracts match/.test(await text(S, '#pane-c')));
  await S.fill('#c-find', ''); await S.click('#c-ph-all');
  ok('clearing the search and pressing All shows contracts again', (await S.locator('#list .ccard').count()) >= 4);
  await S.fill('#c-find', 'fleet'); await S.press('#c-find', 'Escape');
  ok('Escape clears the search box', (await S.inputValue('#c-find')) === '');

  // shared with the Notices tab
  for (const v of ['MV Bravo', 'MV Charlie']) {
    await S.click('#tab-c');
    await S.locator('#list .ccard').filter({ hasText: v }).locator('button:has-text("Add notice")').click();
    await S.selectOption('#n-what', ''); await S.fill('#n-title', 'Hire ' + v); await S.fill('#n-date', plusDays(60));
    await S.click('#n-submit'); await saved(S);
  }
  await S.click('#tab-c'); await S.fill('#c-find', 'fleet'); await S.click('#c-ph-active');
  await S.click('#tab-n');
  const groups = async () => (await S.locator('#nlist details.ngroup > summary strong').allInnerTexts()).map(t => t.split(' / ')[0]).sort().join(',');
  ok('the Notices tab uses the same search and status', (await S.inputValue('#n-find')) === 'fleet' && await pressed('#n-ph-active') && (await groups()) === 'MV Bravo', await groups());
  await S.click('#n-ph-all');
  ok('the Notices tab lists only contracts that have notices', (await groups()) === 'MV Bravo,MV Charlie', await groups());
  await S.click('#tab-c');
  ok('a choice made on the Notices tab shows on the Contracts tab', await pressed('#c-ph-all'));

  // remembered per device: the status button, not the search text
  await S.click('#c-ph-ended'); await S.fill('#c-find', 'alpha');
  await S.reload(); await S.waitForSelector('#tab-c');
  ok('the status button is remembered after a reload, the search is not', await pressed('#c-ph-ended') && (await S.inputValue('#c-find')) === '');

  // a contract you add or edit is never hidden by the filter
  await addContract('MV Echo', 'Fleet New Charter', '', '', 90, 500);   // upcoming, while "Ended" is chosen
  ok('adding a contract the filter would hide switches back to All', await pressed('#c-ph-all') && /MV Echo/.test(await text(S, '#list')));
  await S.click('#c-ph-active');
  await S.locator('#list .ccard').filter({ hasText: 'MV Delta' }).locator('button:has-text("Edit contract")').click();
  await S.fill('#c-del', plusDays(20)); await S.fill('#c-red', plusDays(80));   // now upcoming
  await S.click('#c-submit'); await saved(S);
  ok('editing a contract out of the filter also switches back to All', await pressed('#c-ph-all') && /MV Delta/.test(await text(S, '#list')));

  // The add/edit notice form has no search box (owner's request, 2026-11-28): just the Contract drop-down.
  await S.click('#tab-n');
  if (!(await S.isVisible('#n-contract'))) await S.click('#ndetails summary');
  const pickedText = async () => S.evaluate(() => (document.getElementById('n-contract') as HTMLSelectElement).selectedOptions[0].textContent || '');
  ok('no search box in the notice form', (await S.locator('#nform input[type="search"], #n-contract-find').count()) === 0);
  ok('the Contract drop-down lists every active contract', (await S.locator('#n-contract option').count()) === stored().state.contracts.filter((c: any) => !c.archived).length);
  await S.click('#n-ph-upcoming');   // Bravo is Active now, so this filter hides it
  await S.selectOption('#n-contract', { label: 'MV Bravo / Fleet Ocean Trade (TC-2026-014)' });
  await S.selectOption('#n-what', ''); await S.fill('#n-title', 'Found by typing'); await S.fill('#n-date', plusDays(70));
  await S.click('#n-submit'); await saved(S);
  const bravoId = stored().state.contracts.find((c: any) => c.vessel === 'MV Bravo').id;
  ok('a notice added goes on the contract chosen in the drop-down', stored().state.notices.some((n: any) => n.title === 'Found by typing' && n.cid === bravoId));
  ok('a notice saved on a contract the filter hides is shown (filter back to All)', await pressed('#n-ph-all') && await S.locator('#nlist li').filter({ hasText: 'Found by typing' }).isVisible());
  await S.click('#tab-c'); await S.click('#c-ph-all');
  await S.locator('#list .ccard').filter({ hasText: 'MV Delta' }).locator('button:has-text("Add notice")').click();
  ok('Add notice on a card picks that contract', /MV Delta/.test(await pickedText()));
  await S.setViewportSize({ width: 390, height: 900 });
  await S.click('#tab-c'); await S.fill('#c-find', 'fleet');
  ok('phone: no sideways scroll with the search strip', await S.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await S.fill('#c-find', '');

  /* ---------- 10 contracts per page, page buttons 1 2 3 (2026-11-28) ---------- */
  console.log('pages');
  // Replace the team data with 23 contracts (delivery dates in order) and one notice each.
  const many: any = { contracts: [], notices: [] };
  for (let i = 1; i <= 23; i++) {
    const nn = String(i).padStart(2, '0');
    many.contracts.push({ id: 'pg' + nn, ref: 'PG-' + nn, vessel: 'MV Page ' + nn, party: 'Pager Ltd', delivery: plusDays(-300 + i * 20), redelivery: plusDays(400 + i) });
    many.notices.push({ id: 'pgn' + nn, cid: 'pg' + nn, title: 'Hire ' + nn, type: 'contract', date: plusDays(100 + i), done: false, rems: [{ days: 1, to: [] }] });
  }
  await S.evaluate(async (st) => {
    await fetch('/api/state', { method: 'PUT', headers: { 'x-app-password': 'test-pass', 'Content-Type': 'application/json' }, body: JSON.stringify({ state: st, baseRev: 0, force: true }) });
  }, many);
  await S.setViewportSize({ width: 1200, height: 1000 });
  await S.reload(); await S.waitForSelector('#tab-c'); await S.click('#c-ph-all');
  const pageNames = async (sel: string) => (await S.locator(sel).allInnerTexts()).map(t => t.replace(/^MV Page (\d+).*$/s, '$1')).join(',');
  const curPage = async (idp: string) => (await S.locator('#' + idp + '-pages button[aria-current="page"]').innerText().catch(() => ''));
  ok('10 contracts on the first page', (await S.locator('#list .ccard').count()) === 10 && (await pageNames('#list .ccard strong')) === '01,02,03,04,05,06,07,08,09,10', await pageNames('#list .ccard strong'));
  ok('page buttons 1 2 3, on page 1', (await S.locator('#c-pages button').allInnerTexts()).join(' ') === '1 2 3' && (await curPage('c')) === '1');
  await S.click('#c-pages button:has-text("3")');
  ok('page 3 shows the last 3 contracts', (await pageNames('#list .ccard strong')) === '21,22,23' && (await curPage('c')) === '3');
  await S.click('#c-pages button:has-text("2")');
  ok('page 2 shows contracts 11 to 20', (await pageNames('#list .ccard strong')) === '11,12,13,14,15,16,17,18,19,20');
  await S.fill('#c-find', 'page 2');
  ok('a search goes back to page 1, no page buttons when it fits', (await pageNames('#list .ccard strong')) === '02,12,20,21,22,23' && (await S.locator('#c-pages').count()) === 0, await pageNames('#list .ccard strong'));
  await S.fill('#c-find', '');
  ok('clearing the search shows page 1 again', (await curPage('c')) === '1' && (await S.locator('#list .ccard').count()) === 10);
  await S.click('#c-pages button:has-text("3")');
  await S.click('#c-ph-active');
  ok('changing the status button goes back to page 1', (await S.locator('#c-pages').count()) === 0 || (await curPage('c')) === '1');
  await S.click('#c-ph-all');
  // a new contract that sorts last appears on its page
  await S.click('#c-sum');
  await S.fill('#c-vessel', 'MV Page 99'); await S.fill('#c-party', 'Pager Ltd'); await S.fill('#c-del', plusDays(900)); await S.fill('#c-red', plusDays(1200));
  await S.click('#c-submit'); await saved(S);
  ok('a contract you add is shown on its page (page 3)', (await curPage('c')) === '3' && /MV Page 99/.test(await text(S, '#list')), await curPage('c'));
  // archiving everything on page 3 moves back to page 2
  for (const v of ['MV Page 21', 'MV Page 22', 'MV Page 23', 'MV Page 99']) {
    await S.locator('#list .ccard').filter({ hasText: v }).locator('button:has-text("Archive contract")').click(); await saved(S);
  }
  ok('when the last page empties, page 2 is shown', (await curPage('c')) === '2' && (await S.locator('#list .ccard').count()) === 10 && (await S.locator('#c-pages button').count()) === 2);
  // the Notices tab has its own pages
  await S.click('#tab-n');
  ok('Notices tab: 10 contracts per page with page buttons 1 2', (await S.locator('#nlist details.ngroup').count()) === 10 && (await S.locator('#n-pages button').allInnerTexts()).join(' ') === '1 2');
  await S.click('#n-pages button:has-text("2")');
  ok('Notices tab page 2 shows contracts 11 to 20', (await pageNames('#nlist details.ngroup > summary strong')) === '11,12,13,14,15,16,17,18,19,20');
  // adding a notice to a contract on page 1 while on page 2 shows its group
  await S.click('#tab-c'); await S.click('#c-pages button:has-text("1")');
  await S.locator('#list .ccard').filter({ hasText: 'MV Page 03' }).locator('button:has-text("Add notice")').click();
  await S.selectOption('#n-what', ''); await S.fill('#n-title', 'Paged notice'); await S.fill('#n-date', plusDays(50));
  await S.click('#n-submit'); await saved(S);
  ok('after adding a notice its contract\'s page is shown, opened', (await curPage('n')) === '1' && await S.locator('#nlist li').filter({ hasText: 'Paged notice' }).isVisible());
  await S.setViewportSize({ width: 390, height: 900 });
  ok('phone: no sideways scroll with the page buttons', await S.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await S.setViewportSize({ width: 320, height: 800 });
  for (const t of ['#tab-c', '#tab-n', '#tab-a']) {
    await S.click(t);
    ok('small phone (320px): no sideways scroll on ' + t.slice(5), await S.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), String(await S.evaluate(() => document.documentElement.scrollWidth)));
  }
  await S.click('#tab-c');

  /* ---------- Archive tab: search box and 10 items per page (2026-11-30) ---------- */
  console.log('archive search and pages');
  const arch: any = { contracts: [], notices: [] };
  for (let i = 1; i <= 8; i++) {      // 8 archived contracts, one notice each
    const nn = String(i).padStart(2, '0');
    arch.contracts.push({ id: 'ac' + nn, ref: 'AR-' + nn, vessel: 'MV Archived ' + nn, party: 'Old Lines', operator: i === 3 ? 'Kim Ops' : undefined, delivery: plusDays(-900 + i), redelivery: plusDays(-400 + i), archived: true, archivedAt: plusDays(-10) });
    arch.notices.push({ id: 'acn' + nn, cid: 'ac' + nn, title: i === 5 ? 'Bunker survey' : 'Hire ' + nn, type: 'contract', date: plusDays(-500 + i), done: false });
  }
  arch.contracts.push({ id: 'live1', ref: '', vessel: 'MV Live One', party: 'Active Ltd', delivery: plusDays(-30), redelivery: plusDays(300) });
  arch.contracts.push({ id: 'live2', ref: '', vessel: 'MV Live Two', party: 'Active Ltd', delivery: plusDays(-20), redelivery: plusDays(310) });
  for (let i = 1; i <= 7; i++) {      // 7 archived notices on two active contracts
    arch.notices.push({ id: 'an' + i, cid: i <= 4 ? 'live1' : 'live2', title: (i === 6 ? 'Period lifting option' : 'Old notice ' + i), type: 'contract', date: plusDays(i), done: false, archived: true, archivedAt: plusDays(-1) });
  }
  arch.notices.push({ id: 'keep1', cid: 'live1', title: 'Still active', type: 'contract', date: plusDays(40), done: false });
  await S.evaluate(async (st) => {
    await fetch('/api/state', { method: 'PUT', headers: { 'x-app-password': 'test-pass', 'Content-Type': 'application/json' }, body: JSON.stringify({ state: st, baseRev: 0, force: true }) });
  }, arch);
  await S.setViewportSize({ width: 1200, height: 1000 });
  await S.reload(); await S.waitForSelector('#tab-c');
  await S.click('#tab-a');
  const aCards = () => S.locator('#alist .acontract').count();
  const aLines = () => S.locator('#alist li.aline').count();
  ok('the Archive tab has a search box', await S.isVisible('#a-find'));
  ok('page 1 shows 10 items: the 8 archived contracts first, then 2 archived notices', (await aCards()) === 8 && (await aLines()) === 2, (await aCards()) + ' + ' + (await aLines()));
  ok('page buttons 1 2 under the archive', (await S.locator('#a-pages button').allInnerTexts()).join(' ') === '1 2' && (await curPage('a')) === '1');
  await S.click('#a-pages button:has-text("2")');
  ok('page 2 shows the other 5 archived notices, under their contracts', (await aCards()) === 0 && (await aLines()) === 5 && /Archived notices/.test(await text(S, '#alist')) && !/Archived contracts/.test(await text(S, '#alist')) && /MV Live Two/.test(await text(S, '#alist')));
  await S.fill('#a-find', 'archived 07');
  ok('search by vessel finds the archived contract, back on page 1', (await aCards()) === 1 && /MV Archived 07/.test(await text(S, '#alist')) && (await S.locator('#a-pages').count()) === 0);
  await S.fill('#a-find', 'kim');
  ok('search by operator', (await aCards()) === 1 && /MV Archived 03/.test(await text(S, '#alist')));
  await S.fill('#a-find', 'bunker');
  ok('search by notice name finds the archived contract holding it', (await aCards()) === 1 && /MV Archived 05/.test(await text(S, '#alist')));
  await S.fill('#a-find', 'period lifting');
  ok('search by notice name finds an archived notice', (await aCards()) === 0 && (await aLines()) === 1 && /Period lifting option/.test(await text(S, '#alist')));
  await S.fill('#a-find', 'live one');
  ok('search by its contract finds archived notices', (await aLines()) === 4 && (await aCards()) === 0);
  ok('the archive search does not change the other tabs\' search', (await S.inputValue('#c-find')) === '');
  await S.fill('#a-find', 'zzzz');
  ok('no match: empty list, no extra message line', (await aCards()) + (await aLines()) === 0 && !/No .* match/.test(await text(S, '#pane-a')));
  await S.press('#a-find', 'Escape');
  ok('Escape clears the archive search', (await S.inputValue('#a-find')) === '' && (await aCards()) === 8);
  // restoring from page 2 keeps you on a page that exists
  await S.click('#a-pages button:has-text("2")');
  for (let i = 0; i < 5; i++) { await S.locator('#alist li.aline').first().locator('button', { hasText: 'Restore' }).click(); await saved(S); }
  ok('restoring every item on page 2 moves you to page 1, and the page buttons go', (await S.locator('#a-pages').count()) === 0 && (await aCards()) === 8 && (await aLines()) === 2);
  ok('restored notices are active again', stored().state.notices.filter((n: any) => /^an/.test(n.id) && !n.archived).length === 5);
  await S.setViewportSize({ width: 320, height: 800 });
  ok('small phone (320px): no sideways scroll on the Archive tab with search', await S.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await S.setViewportSize({ width: 1200, height: 1000 });
  await S.click('#tab-c');

  /* ---------- Notices follow their contract's dates (bug fix, 2026-11-30) ---------- */
  console.log('notices follow contract dates');
  await S.click('#tab-c'); await S.fill('#c-find', '');
  if (!(await S.isVisible('#c-vessel'))) await S.click('#c-sum');
  await S.fill('#c-vessel', 'MV Follow'); await S.fill('#c-party', 'Dates Ltd');
  await S.fill('#c-del', '2027-03-01'); await S.fill('#c-red', '2027-09-30'); await S.fill('#c-red-time', '14:00');
  await S.click('#c-submit'); await saved(S);
  const fcid2 = stored().state.contracts.find((c: any) => c.vessel === 'MV Follow').id;
  const addN = async (fill: () => Promise<void>) => {
    await S.click('#tab-c'); await S.locator('#list .ccard').filter({ hasText: 'MV Follow' }).locator('button:has-text("Add notice")').click();
    await fill(); await S.click('#n-submit'); await saved(S);
  };
  await addN(async () => { await S.click('#n-days-dd summary'); await S.check('#n-days input[value="5"]'); });          // delivery 10 + 5
  await addN(async () => { await S.selectOption('#n-what', 'Redelivery notice'); });                                      // redelivery 30
  await addN(async () => { await S.selectOption('#n-what', 'Heel nomination'); await S.fill('#n-heel-days', '7'); });      // heel from redelivery
  await addN(async () => { await S.selectOption('#n-what', 'Heel nomination'); await S.selectOption('#n-from', 'delivery'); await S.fill('#n-heel-days', '3'); });
  await addN(async () => { await S.selectOption('#n-what', 'Heel nomination'); await S.selectOption('#n-from', 'date'); await S.fill('#n-date', '2027-06-10'); });
  await addN(async () => { await S.selectOption('#n-what', ''); await S.fill('#n-title', 'Hire payment'); await S.fill('#n-date', '2027-04-15'); });
  await addN(async () => { await S.selectOption('#n-what', 'Redelivery notice'); await S.click('#n-days-dd summary'); await S.uncheck('#n-days input[value="30"]'); await S.check('#n-days input[value="15"]'); await S.check('#n-days input[value="20"]'); });
  // hand-edit one notice's date, switch one off, archive one
  const fnotes = () => stored().state.notices.filter((n: any) => n.cid === fcid2);
  const fnt = (t: string) => fnotes().find((n: any) => n.title === t);
  ok('set-up: 9 notices on the contract', fnotes().length === 9, fnotes().map((n: any) => n.title + ' ' + n.date).join(' | '));
  await S.evaluate(async (cid) => {
    const r = await fetch('/api/state', { headers: { 'x-app-password': 'test-pass' } }); const j = await r.json();
    j.state.notices.forEach((n: any) => {
      if (n.cid !== cid) return;
      if (n.title === 'Redelivery notice (15 days)') n.done = true;              // switched off (actioned)
      if (n.title === 'Redelivery notice (20 days)') { n.archived = true; n.archivedAt = '2026-11-30'; }
    });
    await fetch('/api/state', { method: 'PUT', headers: { 'x-app-password': 'test-pass', 'Content-Type': 'application/json' }, body: JSON.stringify({ state: j.state, baseRev: j.rev }) });
  }, fcid2);
  await S.reload(); await S.waitForSelector('#tab-c');
  // edit one counted notice's date by hand in the notice form: it is marked and kept
  await S.click('#tab-n');
  await S.locator('#nlist details.ngroup').filter({ hasText: 'MV Follow' }).evaluate((dd: any) => { dd.open = true; });
  await S.locator('#nlist li').filter({ hasText: 'Delivery notice (5 days)' }).locator('.editbtn').click();
  await S.fill('#n-date', '2027-02-20'); await S.click('#n-submit'); await saved(S);
  ok('a counted notice whose date is changed by hand is marked (and the mark is saved)', fnt('Delivery notice (5 days)').fixedDate === true && fnt('Delivery notice (5 days)').date === '2027-02-20');
  await S.click('#tab-c');
  // edit only the name: nothing moves
  await S.locator('#list .ccard').filter({ hasText: 'MV Follow' }).locator('button:has-text("Edit contract")').click();
  await S.fill('#c-ref', 'REF-1'); await S.click('#c-submit'); await saved(S);
  ok('changing only the reference moves nothing', (await text(S, '#c-msg')).trim() === 'Changes saved.' && fnt('Delivery notice (10 days)').date === '2027-02-19');
  // the real test: new delivery and redelivery dates, new redelivery time
  await S.locator('#list .ccard').filter({ hasText: 'MV Follow' }).locator('button:has-text("Edit contract")').click();
  await S.fill('#c-del', '2027-03-11'); await S.fill('#c-red', '2027-10-20'); await S.fill('#c-red-time', '09:30');
  await S.click('#c-submit'); await saved(S);
  ok('delivery notice (10 days) follows the new delivery date', fnt('Delivery notice (10 days)').date === '2027-03-01', fnt('Delivery notice (10 days)').date);
  ok('redelivery notice (30 days) follows the new redelivery date and time', fnt('Redelivery notice (30 days)').date === '2027-09-20' && fnt('Redelivery notice (30 days)').time === '09:30', JSON.stringify(fnt('Redelivery notice (30 days)')));
  ok('heel nomination counted from redelivery follows it', fnt('Heel nomination (7 days)').date === '2027-10-13' && fnt('Heel nomination (7 days)').time === '09:30');
  ok('heel nomination counted from delivery follows it', fnt('Heel nomination (3 days)').date === '2027-03-08');
  ok('a heel nomination with its own date stays', fnt('Heel nomination').date === '2027-06-10');
  ok('an Other notice stays', fnt('Hire payment').date === '2027-04-15');
  ok('a notice whose date was edited by hand stays', fnt('Delivery notice (5 days)').date === '2027-02-20');
  ok('a switched-off (actioned) notice stays', fnt('Redelivery notice (15 days)').date === '2027-09-15');
  ok('an archived notice stays', fnt('Redelivery notice (20 days)').date === '2027-09-10');
  ok('the message says how many notices moved', /4 notices were moved to follow the new dates/.test(await text(S, '#c-msg')), await text(S, '#c-msg'));
  // and back again: they follow a second change too
  await S.locator('#list .ccard').filter({ hasText: 'MV Follow' }).locator('button:has-text("Edit contract")').click();
  await S.fill('#c-del', '2027-03-01'); await S.click('#c-submit'); await saved(S);
  ok('a second change moves them again (delivery only)', fnt('Delivery notice (10 days)').date === '2027-02-19' && fnt('Heel nomination (3 days)').date === '2027-02-26' && fnt('Redelivery notice (30 days)').date === '2027-09-20' && /2 notices were moved/.test(await text(S, '#c-msg')), await text(S, '#c-msg'));

  // The owner's case: the contract's dates were changed BEFORE the fix, so its notices were left
  // behind. Simulate that by changing the stored contract dates without moving any notice.
  await S.evaluate(async (cid) => {
    const r = await fetch('/api/state', { headers: { 'x-app-password': 'test-pass' } }); const j = await r.json();
    const c = j.state.contracts.find((x: any) => x.id === cid); c.delivery = '2027-04-01'; c.redelivery = '2027-11-30';
    await fetch('/api/state', { method: 'PUT', headers: { 'x-app-password': 'test-pass', 'Content-Type': 'application/json' }, body: JSON.stringify({ state: j.state, baseRev: j.rev }) });
  }, fcid2);
  await S.reload(); await S.waitForSelector('#tab-c');
  ok('set-up: the notices are left behind on the old dates', fnt('Delivery notice (10 days)').date === '2027-02-19' && fnt('Redelivery notice (30 days)').date === '2027-09-20');
  await S.locator('#list .ccard').filter({ hasText: 'MV Follow' }).locator('button:has-text("Edit contract")').click();
  await S.click('#c-submit'); await saved(S);   // Edit, then Save without changing anything
  ok('just saving the contract lines left-behind notices up with its dates', fnt('Delivery notice (10 days)').date === '2027-03-22' && fnt('Redelivery notice (30 days)').date === '2027-10-31' && fnt('Heel nomination (7 days)').date === '2027-11-23' && fnt('Heel nomination (3 days)').date === '2027-03-29', JSON.stringify(fnotes().map((n: any) => n.title + ' ' + n.date)));
  ok('the message says how many were moved', /4 notices were moved/.test(await text(S, '#c-msg')), await text(S, '#c-msg'));
  ok('the hand-edited notice still keeps its date', fnt('Delivery notice (5 days)').date === '2027-02-20');
  ok('notices with their own date, switched off or archived are still untouched', fnt('Heel nomination').date === '2027-06-10' && fnt('Hire payment').date === '2027-04-15' && fnt('Redelivery notice (15 days)').date === '2027-09-15' && fnt('Redelivery notice (20 days)').date === '2027-09-10');
  await S.locator('#list .ccard').filter({ hasText: 'MV Follow' }).locator('button:has-text("Edit contract")').click();
  await S.click('#c-submit'); await saved(S);
  ok('saving again when everything is in step moves nothing', (await text(S, '#c-msg')).trim() === 'Changes saved.');

  console.log('phone');
  const P = await device(undefined, 390);
  await P.waitForSelector('#cl-pw');
  ok('no sideways scroll on the sign-in screen', await P.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await signIn(P);
  await P.click('#cloud summary'); await P.click('#tab-n'); await P.click('#ndetails summary').catch(() => null);
  ok('no sideways scroll on the app at 390px', await P.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), String(await P.evaluate(() => document.documentElement.scrollWidth)));

  ok('no page errors or pop-up dialogs', errs.length === 0, errs.join(' | '));

  await b.close(); s.srv.close();
  console.log(fails.length ? '\nFAILED: ' + fails.join('; ') : '\nAll browser checks passed');
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
