'use client';
/*
 * Search box and status buttons above a contract list (owner's request, 2026-11-28).
 * The Contracts and Notices tabs each show one, sharing the same setting (held in App.tsx),
 * so a search made on one tab still applies on the other.
 */
import type { Contract } from '../lib/types';
import { matchesSearch, phaseOf, type PhaseFilter } from '../lib/rules';

export type FinderState = { q: string; phase: PhaseFilter };

const PHASES: [PhaseFilter, string][] = [['all', 'All'], ['active', 'Active now'], ['upcoming', 'Upcoming'], ['ended', 'Ended']];

export default function Finder(props: {
  idp: string;                 // id prefix, 'c' or 'n', so both copies have their own element ids
  pool: Contract[];            // the contracts this list could show
  shown: number;               // how many it shows now
  finder: FinderState;
  setFinder: (f: FinderState) => void;
}) {
  const { finder, pool } = props;
  const searched = pool.filter(function (c) { return matchesSearch(c, finder.q); });
  const count = function (p: PhaseFilter) {
    return p === 'all' ? searched.length : searched.filter(function (c) { return phaseOf(c) === p; }).length;
  };
  const filtered = !!finder.q.trim() || finder.phase !== 'all';
  const noun = pool.length === 1 ? ' contract' : ' contracts';

  return (
    <div className="finder" role="search" aria-label="Find a contract">
      <input id={props.idp + '-find'} type="search" autoComplete="off" spellCheck={false}
        aria-label="Search contracts" placeholder="Find vessel, party, ref, operator"
        value={finder.q}
        onChange={function (e) { props.setFinder({ q: e.target.value, phase: finder.phase }); }}
        onKeyDown={function (e) { if (e.key === 'Escape') props.setFinder({ q: '', phase: finder.phase }); }} />
      <div className="phases" role="group" aria-label="Show contracts that are">
        {PHASES.map(function (p) {
          return (
            <button key={p[0]} type="button" id={props.idp + '-ph-' + p[0]} aria-pressed={finder.phase === p[0]}
              onClick={function () { props.setFinder({ q: finder.q, phase: p[0] }); }}>
              {p[1]} <span className="n">{count(p[0])}</span>
            </button>
          );
        })}
      </div>
      {filtered ? (
        <small className="hint fcount" id={props.idp + '-count'} role="status">
          {props.shown ? 'Showing ' + props.shown + ' of ' + pool.length + noun + '. ' : 'No contracts match. '}
          <button type="button" className="linkbtn" id={props.idp + '-showall'} onClick={function () { props.setFinder({ q: '', phase: 'all' }); }}>Show all</button>
        </small>
      ) : null}
    </div>
  );
}
