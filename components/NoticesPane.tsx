'use client';
// Notices tab: the add/edit form ("What is due?", notice periods, three reminders) and
// the notices grouped by contract. Lists are deliberately compact.
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { AppState, Notice, Reminder } from '../lib/types';
import {
  DAY_CHOICES, HEEL, MAIL_RE, PRESETS, byId, currentRem, dueFor, fmtWhen, live, liveC, mailtoFor, outlookWebFor,
  heelPreset, matchesFinder, matchesSearch, remindsOf, sortedContracts, status, todayStr, typeFor, uid, type HeelFrom
} from '../lib/rules';
import { enterPresses, msgClass, runIfValid, type Msg } from './forms';
import Finder, { type FinderState } from './Finder';
import Pager, { usePages } from './Pager';

type Fields = {
  what: string; from: HeelFrom; title: string; days: number[]; date: string; time: string; notes: string;
  r1: string; r2: string; r3: string; to1: string; to2: string; to3: string;
};

function defaults(date: string): Fields {
  return { what: 'Delivery notice', from: 'redelivery', title: '', days: [PRESETS['Delivery notice'].days], date: date,
    time: '', notes: '',
    r1: '7', r2: '3', r3: '1', to1: '', to2: '', to3: '' };
}
function wholeNumbersOnly(e: KeyboardEvent<HTMLInputElement>) {
  if (['e', 'E', '+', '-', '.', ','].indexOf(e.key) !== -1) e.preventDefault();
}

// 'edit' opens a notice in the form (from the calendar or a line on the Contracts tab).
export type NoticeRequest = { kind: 'add' | 'select' | 'edit'; cid: string; nid?: string; seq: number };

export default function NoticesPane(props: {
  state: AppState;
  hidden: boolean;
  selected: string;
  selectedSeq: number;
  change: (fn: (d: AppState) => void) => void;
  request: NoticeRequest | null;
  finder: FinderState;                 // search box and status buttons, shared with the Contracts tab
  setFinder: (f: FinderState) => void;
  onContractSaved: (cid: string) => void;  // App shows everything again if the filter would hide that contract
}) {
  const { state } = props;
  const [f, setF] = useState<Fields>(function () { return defaults(props.selected); });
  const [cidPick, setCidPick] = useState('');
  const [pickFind, setPickFind] = useState('');   // "type to find" box above the contract picker
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(function () { return !state.notices.length; });
  const [daysOpen, setDaysOpen] = useState(false);
  const [msg, setMsg] = useState<Msg>({ text: '' });
  // Each contract's notices are a drop-down, closed until opened. Adding or editing opens it.
  const [openN, setOpenN] = useState<Record<string, boolean>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const whatRef = useRef<HTMLSelectElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const liveContracts = state.contracts.filter(liveC);
  const cid = liveC(byId(state, cidPick)) ? cidPick : (liveContracts[0] ? liveContracts[0].id : '');
  // A delivery or redelivery notice, or a heel nomination counted from a contract date.
  const isHeel = f.what === HEEL && !editing;
  const preset = PRESETS[f.what] || (isHeel ? heelPreset(f.from) : null);
  const ticked = f.days.slice().sort(function (a, b) { return b - a; });

  function set<K extends keyof Fields>(k: K, v: Fields[K]) { setF(function (o) { return Object.assign({}, o, { [k]: v }); }); }

  // Clicking a calendar day fills in the due date.
  useEffect(function () { set('date', props.selected); }, [props.selected, props.selectedSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Add notice" on a contract card, or a contract that was just added.
  useEffect(function () {
    const r = props.request;
    if (!r) return;
    if (r.kind === 'edit') {
      const n = state.notices.filter(function (x) { return x.id === r.nid; })[0];
      if (n && live(state, n)) startEdit(n);
      return;
    }
    setCidPick(r.cid); setPickFind('');
    if (r.kind === 'add') {
      // "Add notice" always starts a fresh notice, whatever the form showed before
      // (an unfinished edit, or "Other" chosen last time). Bug report, 2026-11-28.
      setEditing(null); setMsg({ text: '' }); setDaysOpen(false);
      setF(defaults(props.selected));
      setOpen(true);
      setTimeout(function () { if (whatRef.current) whatRef.current.focus(); }, 0);
    }
  }, [props.request]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stop editing if the notice disappears or is archived (here or on another device).
  useEffect(function () {
    if (editing && !state.notices.some(function (x) { return x.id === editing && live(state, x); })) endEdit();
  });

  // Opens a contract's notices and shows the page it is on (10 contracts per page).
  function openGroup(id: string) { setOpenN(function (o) { return Object.assign({}, o, { [id]: true }); }); pg.jumpTo(id); }

  function applyWhat(what: string) {
    setF(function (o) {
      const p = PRESETS[what];
      const n = Object.assign({}, o, { what: what });
      if (p) n.days = [p.days];
      if (what === HEEL) n.days = [];   // no heel nomination period is ticked in advance
      return n;
    });
  }
  function toggleDay(k: number, on: boolean) {
    setF(function (o) {
      const days = o.days.filter(function (x) { return x !== k; });
      if (on) days.push(k);
      return Object.assign({}, o, { days: days });
    });
  }

  function endEdit() {
    setEditing(null); setMsg({ text: '' });
    setF(defaults(props.selected));
  }

  function startEdit(n: Notice) {
    setEditing(n.id); setOpen(true); setMsg({ text: '' }); setCidPick(n.cid); setPickFind(''); openGroup(n.cid);
    const days = remindsOf(n);
    const pair = function (i: number): [string, string] {
      const r = n.rems && n.rems[i];
      if (r) return [String(r.days), r.to.join(', ')];
      return [n.rems ? '' : (days[i] === undefined ? '' : String(days[i])), ''];
    };
    const p1 = pair(0), p2 = pair(1), p3 = pair(2);
    setF({ what: '', from: 'redelivery', title: n.title, days: [], date: n.date, time: n.time || '', notes: n.notes || '', r1: p1[0], to1: p1[1], r2: p2[0], to2: p2[1], r3: p3[0], to3: p3[1] });
    setTimeout(function () { if (titleRef.current) titleRef.current.focus(); }, 0);
  }

  function readRems(): Reminder[] | null {
    const pairs: [string, string][] = [[f.r1, f.to1], [f.r2, f.to2], [f.r3, f.to3]];
    const out: Reminder[] = [], bad: string[] = [];
    pairs.forEach(function (p, i) {
      const v = parseInt(p[0], 10);
      const to = p[1].split(/[,;\s]+/).filter(Boolean);
      to.forEach(function (a) { if (!MAIL_RE.test(a)) bad.push(a); });
      if (!isNaN(v) && v >= 0) out.push({ days: v, to: to });
      else if (to.length) bad.push('reminder ' + (i + 1) + ' has recipients but no number of days');
    });
    if (bad.length) { setMsg({ text: 'Please fix: ' + bad.join(', ') }); return null; }
    return out.length ? out : [{ days: 0, to: [] }];
  }

  function submit() {
    if (!cid) return;
    setMsg({ text: '' });
    const rems = readRems(); if (!rems) return;
    const notes = f.notes.trim().slice(0, 1000);
    if (editing) {
      const title = f.title.trim();
      if (!title || !f.date) { setMsg({ text: 'Enter a name and a due date.' }); return; }
      const id = editing;
      props.change(function (d) {
        const cur = d.notices.filter(function (x) { return x.id === id; })[0];
        // Editing keeps the notice's type (there is no Type field).
        if (cur) { cur.cid = cid; cur.title = title; cur.date = f.date; cur.rems = rems; delete cur.remind; delete cur.reminds;
          if (f.time) cur.time = f.time; else delete cur.time;
          if (notes) cur.notes = notes; else delete cur.notes;
        }
      });
      props.onContractSaved(cid); openGroup(cid);
      setEditing(null); setF(defaults(props.selected)); setMsg({ text: 'Changes saved.', good: true });
      return;
    }
    const toAdd: { title: string; date: string; time: string }[] = [];
    if (preset) {
      const c = byId(state, cid);
      if (!c || !c[preset.anchor]) { setMsg({ text: 'This contract has no ' + preset.anchor + ' date, so these notices cannot be calculated.' }); return; }
      if (!ticked.length) { setMsg({ text: 'Tick at least one notice period.' }); return; }
      ticked.forEach(function (k) {
        toAdd.push({ title: f.what + ' (' + k + (k === 1 ? ' day)' : ' days)'), date: dueFor(c, preset, k), time: (preset.anchor === 'delivery' ? c.deliveryTime : c.redeliveryTime) || '' });
      });
    } else {
      toAdd.push({ title: f.what || f.title.trim(), date: f.date, time: f.time });
    }
    let skipped = 0;
    const fresh: Notice[] = [];
    toAdd.forEach(function (t, i) {
      const dup = state.notices.some(function (x) { return live(state, x) && x.cid === cid && x.title === t.title && x.date === t.date; });
      if (dup) { skipped++; return; }
      const notice: Notice = { id: uid() + '-' + i, cid: cid, title: t.title, type: typeFor(f.what), date: t.date, rems: JSON.parse(JSON.stringify(rems)), done: false };
      if (t.time) notice.time = t.time;
      if (notes) notice.notes = notes;
      fresh.push(notice);
    });
    if (fresh.length) props.change(function (d) { d.notices = d.notices.concat(fresh); });
    const added = fresh.length;
    if (skipped) setMsg({ text: skipped + (skipped === 1 ? ' notice was' : ' notices were') + ' already on this contract, so not added again.' + (added ? ' ' + added + ' added.' : '') });
    else setMsg({ text: added + (added === 1 ? ' notice added.' : ' notices added.'), good: true });
    set('title', ''); set('notes', '');
    props.onContractSaved(cid); openGroup(cid);
  }

  /* Archive the notice being edited. Restore or delete it on the Archive tab. */
  function archive() {
    const id = editing; if (!id) return;
    const n = state.notices.filter(function (x) { return x.id === id; })[0];
    const day = todayStr();
    props.change(function (d) { d.notices.forEach(function (x) { if (x.id === id) { x.archived = true; x.archivedAt = day; } }); });
    setEditing(null); setF(defaults(props.selected));
    setMsg({ text: 'Archived "' + (n ? n.title : 'notice') + '". You can find it on the Archive tab.', good: true });
  }

  let hint = '';
  if (preset) {
    const c = byId(state, cid);
    if (!c || !c[preset.anchor]) hint = 'This contract has no ' + preset.anchor + ' date, so these notices cannot be calculated.';
    else if (!ticked.length) hint = 'Tick at least one notice period.';
    else hint = 'Will add ' + ticked.length + (ticked.length === 1 ? ' notice' : ' notices') + ', counted back from the ' + preset.anchor + ' date (' + fmtWhen(c[preset.anchor], preset.anchor === 'delivery' ? c.deliveryTime : c.redeliveryTime) + '): '
      + ticked.map(function (k) { return k + (k === 1 ? ' day' : ' days') + ' = ' + fmtWhen(dueFor(c, preset, k)); }).join('; ') + '.';
  }

  const remRows: [keyof Fields, keyof Fields, string, string, boolean][] = [
    ['r1', 'to1', 'n-remind', 'n-to1', true], ['r2', 'to2', 'n-remind2', 'n-to2', false], ['r3', 'to3', 'n-remind3', 'n-to3', false]
  ];
  const ordinal = ['1st', '2nd', '3rd'];

  // Contract picker: the typed words narrow the list. The chosen contract is always listed.
  const pickMatches = liveContracts.filter(function (c) { return matchesSearch(c, pickFind); });
  const pickList = !pickMatches.length ? liveContracts
    : pickMatches.some(function (c) { return c.id === cid; }) ? pickMatches
    : liveContracts.filter(function (c) { return c.id === cid; }).concat(pickMatches);
  function findContract(text: string) {
    setPickFind(text);
    const m = liveContracts.filter(function (c) { return matchesSearch(c, text); });
    if (m.length && !m.some(function (c) { return c.id === cid; })) setCidPick(m[0].id);
  }

  // The list below the form: contracts with active notices, then what the search box lets through.
  const groupPool = sortedContracts(state).filter(liveC).filter(function (c) {
    return state.notices.some(function (n) { return n.cid === c.id && live(state, n); });
  });
  const groupShown = groupPool.filter(function (c) { return matchesFinder(c, props.finder); });
  const pg = usePages(groupShown, props.finder.q + '|' + props.finder.phase);

  return (
    <div id="pane-n" role="tabpanel" aria-labelledby="tab-n" hidden={props.hidden}>
      <details className="block" id="ndetails" open={open} onToggle={function (e) { setOpen((e.currentTarget as HTMLDetailsElement).open); }}>
        <summary id="n-sum">{editing ? 'Edit notice' : 'Add a notice'}</summary>
        <form id="nform" ref={formRef} onSubmit={function (e) { e.preventDefault(); }} onKeyDown={enterPresses(saveRef)}>
          <label htmlFor="n-contract">Contract</label>
          {liveContracts.length > 1 ? (
            <div className="pickfind">
              <input id="n-contract-find" type="search" autoComplete="off" spellCheck={false}
                aria-label="Type to find a contract" aria-describedby="n-contract-found" placeholder="Type to find a contract"
                value={pickFind} onChange={function (e) { findContract(e.target.value); }}
                onKeyDown={function (e) { if (e.key === 'Escape') findContract(''); }} />
              {pickFind.trim() ? <small className="hint" id="n-contract-found" role="status">{pickMatches.length ? pickMatches.length + (pickMatches.length === 1 ? ' contract matches' : ' contracts match') : 'No contract matches, so all are listed'}</small> : null}
            </div>
          ) : null}
          <label className="pickwrap">
            <select id="n-contract" required value={cid} aria-label="Contract" onChange={function (e) { setCidPick(e.target.value); }}>
              {!liveContracts.length ? <option value="">Add a contract first</option> : null}
              {pickList.map(function (c) {
                return <option key={c.id} value={c.id}>{c.vessel + ' / ' + c.party + (c.ref ? ' (' + c.ref + ')' : '')}</option>;
              })}
            </select>
          </label>
          {(function () { const pc = byId(state, cid); return pc && pc.operator ? <small className="hint" id="n-operator">{'Operator: ' + pc.operator + ' (from the contract)'}</small> : null; })()}
          <label id="n-what-wrap" hidden={!!editing}>What is due?
            <select id="n-what" ref={whatRef} value={f.what} onChange={function (e) { applyWhat(e.target.value); }}>
              <option value="Delivery notice">Delivery notice</option>
              <option value="Redelivery notice">Redelivery notice</option>
              <option value="Heel nomination">Heel nomination</option>
              <option value="Hire Option Period">Hire Option Period</option>
              <option value="">Other (type your own)</option>
            </select>
          </label>
          <label id="n-from-wrap" hidden={!isHeel}>Count from
            <select id="n-from" value={f.from} onChange={function (e) { set('from', e.target.value as HeelFrom); }}>
              <option value="redelivery">Redelivery date</option>
              <option value="delivery">Delivery date</option>
              <option value="date">A specific date</option>
            </select>
          </label>
          <label id="n-other-wrap" hidden={f.what !== ''}>Describe it
            <input id="n-title" ref={titleRef} maxLength={80} placeholder="e.g. Hire payment" required={f.what === ''}
              value={f.title} onChange={function (e) { set('title', e.target.value); }} />
          </label>
          <div id="n-days-wrap" role="group" aria-labelledby="n-days-label" hidden={!preset}>
            <span className="gl" id="n-days-label">Notice periods (days before the contract date)</span>
            <details className="dd" id="n-days-dd" open={daysOpen} onToggle={function (e) { setDaysOpen((e.currentTarget as HTMLDetailsElement).open); }}>
              <summary id="n-days-sum">{ticked.length ? ticked.join(', ') + (ticked.length === 1 && ticked[0] === 1 ? ' day' : ' days') + ' selected' : 'Choose days'}</summary>
              <div className="days" id="n-days">
                {DAY_CHOICES.map(function (k) {
                  return (
                    <label key={k}>
                      <input type="checkbox" value={String(k)} checked={f.days.indexOf(k) !== -1}
                        onChange={function (e) { toggleDay(k, e.target.checked); }} />
                      {String(k)}
                    </label>
                  );
                })}
              </div>
            </details>
          </div>
          <div className="row">
            <label id="n-date-wrap" hidden={!!preset}>Due date
              <input id="n-date" type="date" required={!preset} value={f.date} onChange={function (e) { set('date', e.target.value); }} />
            </label>
          </div>
          <label id="n-time-wrap" hidden={!!preset}>Due time (optional)
            <input id="n-time" type="time" value={f.time} onChange={function (e) { set('time', e.target.value); }} />
          </label>
          <small className="hint" id="n-hint" hidden={!preset}>{hint}</small>
          {remRows.map(function (r, i) {
            return (
              <div className="remrow" key={r[2]}>
                <label>{ordinal[i] + ' reminder (days before)'}
                  <input id={r[2]} type="number" min={0} step={1} inputMode="numeric" required={r[4]}
                    value={f[r[0]] as string} onKeyDown={wholeNumbersOnly}
                    onChange={function (e) { set(r[0], e.target.value as never); }} />
                </label>
                <label>{ordinal[i] + ' reminder sent to'}
                  <input id={r[3]} type="text" placeholder="a@company.com, b@company.com"
                    value={f[r[1]] as string} onChange={function (e) { set(r[1], e.target.value as never); }} />
                </label>
              </div>
            );
          })}
          <small className="hint">Whole days before the due date. Separate several email addresses with commas. Leave a reminder empty if you don&apos;t need it.</small>
          <label className="notesfield"><span>Comments <span className="opt">(optional)</span></span>
            <textarea id="n-notes" rows={3} maxLength={1000} placeholder="e.g. Agreed with charterers by email on 3 Nov"
              value={f.notes} onChange={function (e) { set('notes', e.target.value); }} />
          </label>
          <button className="primary" type="button" id="n-submit" ref={saveRef} disabled={!liveContracts.length}
            onClick={function () { runIfValid(formRef, submit, function (t) { setMsg({ text: t }); }); }}>
            {editing ? 'Save changes' : 'Add notice'}
          </button>
          <button className="ghost" type="button" id="n-cancel" hidden={!editing} onClick={endEdit}>Cancel editing</button>
          <button className="ghost" type="button" id="n-archive" hidden={!editing} onClick={archive}>Archive notice</button>
          <small className={msgClass(msg)} id="n-msg" role="alert">{msg.text}</small>
        </form>
      </details>
      <h3 id="n-list-top">Your notices, by contract</h3>
      {groupPool.length ? <Finder idp="n" pool={groupPool} finder={props.finder} setFinder={props.setFinder} /> : null}
      <div id="nlist">
        {!state.notices.filter(function (n) { return live(state, n); }).length ? <p className="empty">{state.notices.length ? 'No active notices. Archived notices are on the Archive tab.' : 'No notices yet. Use the form above to add one.'}</p> : null}
        {pg.slice.map(function (c) {
          const ns = state.notices.filter(function (n) { return n.cid === c.id && live(state, n); })
            .sort(function (a, b) { return (Number(a.done) - Number(b.done)) || a.date.localeCompare(b.date); });
          if (!ns.length) return null;
          const attn = ns.filter(function (n) { return status(n).soon; }).length;
          return (
            <details key={c.id} className="contract ngroup" open={!!openN[c.id]}
              onToggle={function (e) { const isOpen = (e.currentTarget as HTMLDetailsElement).open; setOpenN(function (o) { return Object.assign({}, o, { [c.id]: isOpen }); }); }}>
              <summary>
                <span className="gtext">
                  <strong>{c.vessel + ' / ' + c.party}</strong>
                  <small className={attn ? 'alert' : undefined}>{ns.length + (ns.length === 1 ? ' notice' : ' notices') + (attn ? ', ' + attn + ' need attention' : '')}</small>
                </span>
                <span className="ddhint">{openN[c.id] ? 'Hide' : 'Show'}</span>
              </summary>
              <div className="cbody">
                <ul className="list">
                  {ns.map(function (n) { return <NoticeItem key={n.id} n={n} state={state} change={props.change} onEdit={startEdit} />; })}
                </ul>
              </div>
            </details>
          );
        })}
      </div>
      <Pager idp="n" page={pg.page} pages={pg.pages} setPage={pg.setPage} label="Pages of contracts with notices" topId="n-list-top" />
    </div>
  );
}

function NoticeItem(props: { n: Notice; state: AppState; change: (fn: (d: AppState) => void) => void; onEdit: (n: Notice) => void }) {
  const { n } = props;
  const s = status(n);
  const anyTo = !n.rems || n.rems.some(function (r) { return r.to.length; });
  const cr = (!n.done && s.soon) ? currentRem(n) : null;
  // The operator is set once on the contract and shown on each of its notices.
  const owner = byId(props.state, n.cid);
  const opName = owner && owner.operator ? owner.operator : '';
  return (
    <li className={'item ' + n.type + (s.soon ? ' soon' : '') + (n.done ? ' isdone' : '')}>
      {/* On/off switch: on = still to do, off = actioned (saved as done, so alerts and reminder emails stop). */}
      <label className="switch">
        <input type="checkbox" role="switch" checked={!n.done} aria-label={'Active: ' + n.title}
          onChange={function (e) {
            const done = !e.target.checked;
            props.change(function (d) { d.notices.forEach(function (x) { if (x.id === n.id) x.done = done; }); });
          }} />
        <span className="track" aria-hidden="true" />
        <span className="swtxt">{n.done ? 'Off' : 'On'}</span>
      </label>
      <div>
        <strong>{n.title}</strong>
        <small className="st">{fmtWhen(n.date, n.time) + ' - ' + s.text}</small>
        {opName ? <small className="op">{'Operator: ' + opName}</small> : null}
        <small>{'Reminders: ' + remindsOf(n).join(', ') + ' days before' + (anyTo ? '' : ' (no recipients)')}</small>
        {n.notes ? <small className="notes" title={n.notes}>{n.notes}</small> : null}
        {cr && cr.to.length ? (
          <small>Email: <a href={outlookWebFor(props.state, n, cr)} target="_blank" rel="noopener noreferrer">Outlook web</a>
            {' | '}<a href={mailtoFor(props.state, n, cr)}>Outlook app</a></small>
        ) : null}
      </div>
      <div className="btns">
        <button type="button" className="editbtn" aria-label={'Edit ' + n.title} onClick={function () { props.onEdit(n); }}>Edit</button>
        <button type="button" className="del" aria-label={'Delete ' + n.title}
          onClick={function () { props.change(function (d) { d.notices = d.notices.filter(function (x) { return x.id !== n.id; }); }); }}>✕</button>
      </div>
    </li>
  );
}
