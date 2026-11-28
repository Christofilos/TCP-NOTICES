'use client';
/*
 * Page buttons 1 2 3 under a contract list (owner's request, 2026-11-28): 10 contracts per page.
 * Hidden when everything fits on one page.
 */
import { useEffect, useState } from 'react';

export const PAGE_SIZE = 10;

/*
 * Page state for one list. `items` is what the list shows (after search and status buttons).
 * - The page goes back to 1 when the search or status changes (`resetKey`).
 * - jumpTo(id) shows the page holding that item, so a contract just added or edited is in view.
 * - If the list shrinks (an archive, a filter), the page is kept in range.
 */
export function usePages<T extends { id: string }>(items: T[], resetKey: string) {
  const [page, setPage] = useState(1);
  const [jump, setJump] = useState<string | null>(null);
  useEffect(function () { setPage(1); }, [resetKey]);
  useEffect(function () {
    if (!jump) return;
    const i = items.findIndex(function (x) { return x.id === jump; });
    if (i !== -1) setPage(Math.floor(i / PAGE_SIZE) + 1);
    setJump(null);
  }); // after every render: runs once the new item is in the list
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const cur = Math.min(page, pages);
  return {
    page: cur,
    pages: pages,
    setPage: setPage,
    jumpTo: setJump,
    slice: items.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE)
  };
}

export default function Pager(props: { idp: string; page: number; pages: number; setPage: (n: number) => void; label: string; topId: string }) {
  if (props.pages < 2) return null;
  const nums: number[] = [];
  for (let i = 1; i <= props.pages; i++) nums.push(i);
  function go(n: number) {
    props.setPage(n);
    // Bring the start of the list back into view if it has scrolled off the top.
    const top = document.getElementById(props.topId);
    if (top && top.getBoundingClientRect().top < 0) top.scrollIntoView({ block: 'start' });
  }
  return (
    <nav className="pager" id={props.idp + '-pages'} aria-label={props.label}>
      {nums.map(function (n) {
        return (
          <button key={n} type="button" aria-current={n === props.page ? 'page' : undefined}
            aria-label={'Page ' + n} onClick={function () { go(n); }}>{n}</button>
        );
      })}
    </nav>
  );
}
