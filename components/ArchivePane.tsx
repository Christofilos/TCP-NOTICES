'use client';
/*
 * Archive tab. Archived contracts (with all their notices) and archived notices of active
 * contracts are kept here, out of the calendar, the lists, the alerts and the reminder emails.
 * Restore brings them back. Delete removes them for good and needs a second click.
 * A search box and 10 items per page with page buttons 1 2 3 (owner's request, 2026-11-30): each
 * archived contract is one item and each archived notice is one item; contracts come first.
 */
import { useState } from 'react';
import type { AppState, Contract, Notice } from '../lib/types';
import { byId, fmt, liveC, matchesSearch, sortedContracts } from '../lib/rules';
import Pager, { usePages } from './Pager';
import { msgClass, type Msg } from './forms';

export function archiveCount(state: AppState): number {
  return state.contracts.filter(function (c) { return c.archived; }).length +
    state.notices.filter(function (n) { return n.archived && liveC(byId(state, n.cid)); }).length;
}

export default function ArchivePane(props: { state: AppState; hidden: boolean; change: (fn: (d: AppState) => void) => void }) {
  const { state } = props;
  const [armed, setArmed] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>({ text: '' });
  const [q, setQ] = useState('');   // the Archive tab's own search, separate from the other tabs

  const archC = sortedContracts(state).filter(function (c) { return c.archived; });
  const archN = state.notices.filter(function (n) { return n.archived && liveC(byId(state, n.cid)); });
  const byDate = function (a: Notice, b: Notice) { return a.date.localeCompare(b.date); };

  // One list of items: archived contracts, then archived notices (in contract order, then by date).
  // The search matches every typed word against the contract's vessel, counterparty, reference and
  // operator, plus the notice name (for a contract, the names of its notices).
  type Item = { id: string; c: Contract; n?: Notice };
  const hasWords = function (c: Contract, extra: string[]) {
    return matchesSearch(Object.assign({}, c, { operator: [c.operator || ''].concat(extra).join(' ') }), q);
  };
  const order = sortedContracts(state).filter(liveC);
  const items: Item[] = archC
    .filter(function (c) { return hasWords(c, state.notices.filter(function (n) { return n.cid === c.id; }).map(function (n) { return n.title; })); })
    .map(function (c): Item { return { id: 'c:' + c.id, c: c }; })
    .concat(order.reduce(function (acc: Item[], c) {
      archN.filter(function (n) { return n.cid === c.id && hasWords(c, [n.title]); }).sort(byDate)
        .forEach(function (n) { acc.push({ id: n.id, c: c, n: n }); });
      return acc;
    }, []));
  const pg = usePages(items, q);
  const pageC = pg.slice.filter(function (it) { return !it.n; });
  const pageN = pg.slice.filter(function (it) { return !!it.n; });
  const pageGroups = pageN.reduce(function (acc: { c: Contract; ns: Notice[] }[], it) {
    const last = acc[acc.length - 1];
    if (last && last.c.id === it.c.id) last.ns.push(it.n as Notice); else acc.push({ c: it.c, ns: [it.n as Notice] });
    return acc;
  }, []);

  function restoreContract(c: Contract) {
    props.change(function (d) { const cur = byId(d, c.id); if (cur) { delete cur.archived; delete cur.archivedAt; } });
    setArmed(null); setMsg({ text: 'Restored ' + c.vessel + ' / ' + c.party + '. It is back on the Contracts tab with its notices.', good: true });
  }
  function deleteContract(c: Contract) {
    if (armed !== 'c:' + c.id) { setArmed('c:' + c.id); return; }
    props.change(function (d) {
      d.contracts = d.contracts.filter(function (x) { return x.id !== c.id; });
      d.notices = d.notices.filter(function (x) { return x.cid !== c.id; });
    });
    setArmed(null); setMsg({ text: 'Contract and its notices deleted for good.', good: true });
  }
  function restoreNotice(n: Notice) {
    props.change(function (d) { d.notices.forEach(function (x) { if (x.id === n.id) { delete x.archived; delete x.archivedAt; } }); });
    setArmed(null); setMsg({ text: 'Restored "' + n.title + '". It is back on the Notices tab.', good: true });
  }
  function deleteNotice(n: Notice) {
    if (armed !== n.id) { setArmed(n.id); return; }
    props.change(function (d) { d.notices = d.notices.filter(function (x) { return x.id !== n.id; }); });
    setArmed(null); setMsg({ text: 'Deleted for good.', good: true });
  }

  return (
    <div id="pane-a" role="tabpanel" aria-labelledby="tab-a" hidden={props.hidden}>
      <p className="hint">Archived contracts and notices are kept here. They are not shown on the calendar or in the lists, and get no alerts or reminder emails. Restore one to bring it back.</p>
      <small className={msgClass(msg)} id="a-msg" role="status">{msg.text}</small>
      {archC.length || archN.length ? (
        <div className="finder" role="search" aria-label="Find in the archive">
          <input id="a-find" type="search" autoComplete="off" spellCheck={false} aria-label="Search the archive"
            placeholder="Find vessel, party, ref, operator, notice" value={q}
            onChange={function (e) { setQ(e.target.value); }}
            onKeyDown={function (e) { if (e.key === 'Escape') setQ(''); }} />
        </div>
      ) : null}
      <div id="alist">
        {!archC.length && !archN.length ? <p className="empty">Nothing archived. To archive a notice, open it with Edit and press Archive notice. To archive a whole contract, press Archive contract on the Contracts tab.</p> : null}
        {pageC.length ? <h3 className="ahead">Archived contracts</h3> : null}
        {pageC.map(function (it) {
          const c = it.c;
          const ns = state.notices.filter(function (n) { return n.cid === c.id; }).sort(byDate);
          return (
            <div key={c.id} className="contract ccard agroup acontract">
              <strong>{c.vessel + ' / ' + c.party}</strong>
              {c.ref ? <small>{'Ref ' + c.ref}</small> : null}
              {c.operator ? <small>{'Operator: ' + c.operator}</small> : null}
              <small>{'Delivery ' + fmt(c.delivery) + ' to redelivery ' + fmt(c.redelivery)}</small>
              <small>{ns.length + (ns.length === 1 ? ' notice' : ' notices') + (c.archivedAt ? ' · archived ' + fmt(c.archivedAt) : '')}</small>
              {ns.length ? (
                <ul className="lines">
                  {ns.map(function (n) {
                    return (
                      <li key={n.id} className={'line ' + (n.type === 'shipping' ? 'l-ship' : 'l-con')}>
                        <span className="lname">{n.title}</span>
                        <span className="ldate">{fmt(n.date)}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              <div className="actions">
                <button type="button" aria-label={'Restore contract ' + c.vessel + ' / ' + c.party} onClick={function () { restoreContract(c); }}>Restore contract</button>
                <button type="button" className={'danger' + (armed === 'c:' + c.id ? ' armed' : '')}
                  aria-label={'Delete contract ' + c.vessel + ' / ' + c.party + ' and its notices for good'}
                  onClick={function () { deleteContract(c); }}>{armed === 'c:' + c.id ? 'Click again to delete' : 'Delete contract'}</button>
              </div>
            </div>
          );
        })}
        {pageN.length ? <h3 className="ahead">Archived notices</h3> : null}
        {pageGroups.map(function (g) {
          const c = g.c, ns = g.ns;
          return (
            <div key={c.id} className="contract ccard agroup">
              <strong>{c.vessel + ' / ' + c.party}</strong>
              <ul className="lines">
                {ns.map(function (n) {
                  return (
                    <li key={n.id} className={'line aline ' + (n.type === 'shipping' ? 'l-ship' : 'l-con')}>
                      <div className="ainfo">
                        <span className="lname">{n.title}</span>
                        <small>{'Due ' + fmt(n.date) + (n.archivedAt ? ' · archived ' + fmt(n.archivedAt) : '')}</small>
                      </div>
                      <div className="btns">
                        <button type="button" aria-label={'Restore ' + n.title} onClick={function () { restoreNotice(n); }}>Restore</button>
                        <button type="button" className={'danger' + (armed === n.id ? ' armed' : '')} aria-label={'Delete ' + n.title + ' for good'}
                          onClick={function () { deleteNotice(n); }}>{armed === n.id ? 'Click again to delete' : 'Delete'}</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
      <Pager idp="a" page={pg.page} pages={pg.pages} setPage={pg.setPage} label="Pages of the archive" topId="pane-a" />
    </div>
  );
}
