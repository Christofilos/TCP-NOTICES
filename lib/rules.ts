/*
 * Date helpers and the notice rules used by the page.
 * Ported from the old index.html. status() and currentRem() must stay in step
 * with pickDue() in lib/server/core.ts.
 *
 * Dates are 'YYYY-MM-DD' strings. Parse them with parse() (local midnight),
 * never with new Date('2026-11-20'), which is UTC and can shift the day.
 */
import type { AppState, Contract, Notice, Reminder } from './types';

export const MAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/* The time is only shown. Reminders are still decided by the date. */
export function fmtWhen(date: string, time?: string): string {
  return fmt(date) + (date && time ? ' at ' + time : '');
}

export function ymd(d: Date): string {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
export function parse(s: string): Date { return new Date(s + 'T00:00:00'); }
export function fmt(s: string): string {
  return s ? parse(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'not set';
}
export function todayStr(): string { return ymd(new Date()); }
export function daysUntil(s: string): number {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((parse(s).getTime() - t.getTime()) / 86400000);
}
export function uid(): string { return String(Date.now()) + Math.random().toString(16).slice(2, 6); }

export function byId(state: AppState, id: string): Contract | undefined {
  return state.contracts.filter(function (c) { return c.id === id; })[0];
}
/* Archived contracts, and every notice of an archived contract, only appear on the Archive tab. */
export function liveC(c: Contract | undefined): boolean { return !!c && !c.archived; }
export function live(state: AppState, n: Notice): boolean {
  if (n.archived) return false;
  const c = byId(state, n.cid);
  return !(c && c.archived);
}

export function sortedContracts(state: AppState): Contract[] {
  return state.contracts.slice().sort(function (a, b) { return (a.delivery || '').localeCompare(b.delivery || ''); });
}

/*
 * Finding contracts (owner's request, 2026-11-28): a search box and status buttons above the
 * contract lists, and a "type to find" box in the notice form.
 * Phase: upcoming = delivery still to come, ended = redelivery has passed, active = in between.
 * A contract without dates counts as active, so it is never hidden by "Active now".
 */
export type Phase = 'active' | 'upcoming' | 'ended';
export type PhaseFilter = Phase | 'all';
export function phaseOf(c: Contract, today?: string): Phase {
  const t = today || todayStr();
  if (c.delivery && t < c.delivery) return 'upcoming';
  if (c.redelivery && t > c.redelivery) return 'ended';
  return 'active';
}
/* Every word typed must appear in the vessel, counterparty, reference or operator (any case). */
export function matchesSearch(c: Contract, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [c.vessel, c.party, c.ref, c.operator].filter(Boolean).join(' ').toLowerCase();
  return words.every(function (w) { return hay.indexOf(w) !== -1; });
}
export function matchesFinder(c: Contract, f: { q: string; phase: PhaseFilter }, today?: string): boolean {
  return matchesSearch(c, f.q) && (f.phase === 'all' || phaseOf(c, today) === f.phase);
}

/* Older notices may have `remind` (one number) or `reminds` (numbers) instead of `rems`. */
export function remindsOf(n: Notice): number[] {
  if (n.rems && n.rems.length) return n.rems.map(function (r) { return r.days; });
  if (n.reminds && n.reminds.length) return n.reminds;
  return [typeof n.remind === 'number' ? n.remind : 0];
}

/* The reminder you have reached: the smallest `days` that is at least the days remaining. */
export function currentRem(n: Notice): Reminder | null {
  if (!n.rems) return null;
  const d = daysUntil(n.date);
  return n.rems.filter(function (r) { return r.days >= d; }).sort(function (a, b) { return a.days - b.days; })[0] || null;
}

/* A notice is "soon" if overdue or due within its largest reminder window. */
export function status(n: Notice): { soon: boolean; text: string } {
  if (n.archived) return { soon: false, text: 'Archived' };
  if (n.done) return { soon: false, text: 'Actioned (switched off)' };
  const d = daysUntil(n.date);
  if (d < 0) return { soon: true, text: 'Overdue by ' + (-d) + (d === -1 ? ' day' : ' days') };
  if (d === 0) return { soon: true, text: 'Due today' };
  if (d <= Math.max.apply(null, remindsOf(n))) return { soon: true, text: 'Due in ' + d + (d === 1 ? ' day' : ' days') };
  return { soon: false, text: 'Due in ' + d + ' days' };
}

/*
 * "What is due?" presets. Delivery and redelivery notices are counted back from a contract date.
 * The default 10 and 30 days are placeholders, not contractual facts.
 */
export interface Preset { anchor: 'delivery' | 'redelivery'; days: number; type: 'shipping' | 'contract' }
export const PRESETS: Record<string, Preset> = {
  'Delivery notice': { anchor: 'delivery', days: 10, type: 'shipping' },
  'Redelivery notice': { anchor: 'redelivery', days: 30, type: 'shipping' }
};
/*
 * Heel nomination (owner's request, 2026-11-28): "Count from" chooses the redelivery date,
 * the delivery date, or a specific typed date. Counted from a contract date it works like the
 * presets above, one notice per ticked period, but no period is ticked in advance because
 * the heel nomination period is a contract term we must not invent (rule 8).
 */
export const HEEL = 'Heel nomination';
export type HeelFrom = 'redelivery' | 'delivery' | 'date';
export function heelPreset(from: HeelFrom): Preset | null {
  return from === 'date' ? null : { anchor: from, days: 0, type: 'contract' };
}

/* There is no Type field: delivery and redelivery notices are shipping notices, everything else a contract obligation. */
export function typeFor(what: string): 'shipping' | 'contract' {
  return PRESETS[what] ? PRESETS[what].type : 'contract';
}

/*
 * Calendar colour of a notice (owner's requests): delivery and redelivery notices (green),
 * nominations (blue), period lifting options and other option notices (orange), and every other notice, such as those added
 * with "Other (type your own)", in purple (2026-11-28). Contract dates are grey; reminder
 * dates are not shown.
 */
export function calKind(n: Notice): 'dn' | 'hn' | 'ol' | 'ot' {
  const t = n.title || '';
  if (/^(re)?delivery notice/i.test(t)) return 'dn';
  if (/nomination/i.test(t)) return 'hn';
  if (/option/i.test(t)) return 'ol';
  return 'ot';
}

export const DAY_CHOICES: number[] = (function () {
  const list: number[] = [];
  for (let i = 1; i <= 30; i++) list.push(i);
  return list.concat([35, 40, 45, 50, 55, 60, 75, 90, 120, 150, 180]);
})();
export function dueFor(c: Contract, p: Preset, k: number): string {
  const d = parse(c[p.anchor]); d.setDate(d.getDate() - k); return ymd(d);
}

/*
 * Notices follow their contract's dates (bug fix, owner's reports 2026-11-30).
 * Every time a contract is saved, its counted notices are lined up with its CURRENT delivery and
 * redelivery dates: a counted notice is one titled "Delivery notice (N days)", "Redelivery notice
 * (N days)" or "Heel nomination (N days)", and its date becomes the contract date minus N.
 * This also repairs notices left behind when a contract's dates were changed before this fix.
 * Left alone: notices with their own date (other titles), notices whose date was changed by hand
 * (`fixedDate`, set by the notice edit form), and notices switched off (actioned) or archived.
 * A heel nomination follows the date it was counted from: the one (delivery or redelivery) that
 * its date matches, or else the one its date is nearest to. Its time follows the contract date's
 * time unless the notice had its own different time while it was in step.
 * Changes `state.notices` in place (call inside change()); returns how many notices moved.
 */
const COUNTED = /^(Delivery notice|Redelivery notice|Heel nomination) \((\d{1,4}) days?\)$/;
export function followContractDates(state: AppState, before: Contract, after: Contract): number {
  const anchors: ('delivery' | 'redelivery')[] = ['delivery', 'redelivery'];
  const timeOf = function (c: Contract, a: 'delivery' | 'redelivery') { return (a === 'delivery' ? c.deliveryTime : c.redeliveryTime) || ''; };
  const minus = function (c: Contract, a: 'delivery' | 'redelivery', k: number) { return dueFor(c, { anchor: a, days: k, type: 'shipping' }, k); };
  const gap = function (x: string, y: string) { return Math.abs(parse(x).getTime() - parse(y).getTime()); };
  let moved = 0;
  state.notices.forEach(function (n) {
    if (n.cid !== after.id || n.done || n.archived || n.fixedDate) return;
    const m = COUNTED.exec(n.title || '');
    if (!m) return;
    const k = parseInt(m[2], 10);
    const allowed = (m[1] === 'Delivery notice' ? ['delivery'] : m[1] === 'Redelivery notice' ? ['redelivery'] : anchors)
      .filter(function (a) { return !!after[a as 'delivery' | 'redelivery']; }) as ('delivery' | 'redelivery')[];
    if (!allowed.length) return;
    // In step with the contract as it was? Then we know which date it came from.
    const inStep = allowed.filter(function (a) { return before[a] && n.date === minus(before, a, k); });
    const from = inStep[0] || allowed.slice().sort(function (a, b) {
      return gap(n.date, minus(before[a] ? before : after, a, k)) - gap(n.date, minus(before[b] ? before : after, b, k));
    })[0];
    const newDate = minus(after, from, k);
    const oldT = timeOf(before, from), newT = timeOf(after, from);
    let touched = false;
    if (n.date !== newDate) { n.date = newDate; touched = true; }
    const keepOwnTime = inStep.length && (n.time || '') !== oldT;
    if (!keepOwnTime && (n.time || '') !== newT) { if (newT) n.time = newT; else delete n.time; touched = true; }
    if (touched) moved++;
  });
  return moved;
}

/* Email links for a notice that needs attention. */
function mailText(state: AppState, n: Notice) {
  const c = byId(state, n.cid);
  const subj = 'Reminder: ' + n.title + (c ? ' - ' + c.vessel : '');
  const body = n.title + (c ? ' for ' + c.vessel + ' (' + c.party + ')' : '') + ' is due on ' + fmtWhen(n.date, n.time) + '. ' + status(n).text + '.';
  return { subj, body };
}
export function outlookWebFor(state: AppState, n: Notice, r: Reminder): string {
  const m = mailText(state, n);
  return 'https://outlook.office.com/mail/deeplink/compose?to=' + encodeURIComponent(r.to.join(';')) + '&subject=' + encodeURIComponent(m.subj) + '&body=' + encodeURIComponent(m.body);
}
export function mailtoFor(state: AppState, n: Notice, r: Reminder): string {
  const m = mailText(state, n);
  return 'mailto:' + r.to.join(',') + '?subject=' + encodeURIComponent(m.subj) + '&body=' + encodeURIComponent(m.body);
}

export function isEmpty(s: AppState | null): boolean { return !s || (!s.contracts.length && !s.notices.length); }
