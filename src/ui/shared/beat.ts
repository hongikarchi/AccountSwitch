import { useEffect, useRef } from 'react';

/**
 * Reads now, and again `ms` after each answer. Out of sight (the window in the tray, or all of it
 * covered) the page asks nothing, unless `unseen`; shown again, it reads at once. `read` answers
 * for its own failures. Returns what stops it.
 */
export function startBeat(read: () => Promise<unknown>, ms: number, unseen = false) {
  let timer: ReturnType<typeof setTimeout>;
  // Only the newest reading goes on, so one at an odd moment starts no second row of them.
  let latest = 0;
  const go = () => {
    const mine = ++latest;
    clearTimeout(timer);
    if (document.hidden && !unseen) return;
    void read().then(() => {
      if (mine === latest) timer = setTimeout(go, ms);
    });
  };
  go();
  document.addEventListener('visibilitychange', go);
  return () => {
    latest++;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', go);
  };
}

/** `startBeat` for a component; no `ms`: nothing to look for now. Another `ms` reads at once. */
export function useBeat(read: () => Promise<unknown>, ms: number | undefined, unseen = false) {
  const newest = useRef(read);
  newest.current = read;
  useEffect(
    () => (ms === undefined ? undefined : startBeat(() => newest.current(), ms, unseen)),
    [ms, unseen],
  );
}
