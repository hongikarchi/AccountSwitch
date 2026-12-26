import { useEffect, useRef } from 'react';
import { api } from '../shared/gateway.ts';
import { autoOpens } from './setup-answers.ts';

// Into the 설치 tab from elsewhere on the page.

/**
 * Brings an item's row into view once the checklist shows it: on the first visit it comes only
 * after the check. Gives up after a while, or where the tab is on another screen.
 */
export function showSetupItem(id: string) {
  const until = Date.now() + 5000;
  const look = () => {
    const row = document.querySelector(`#panel-setup [data-item="${id}"]`);
    if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    else if (Date.now() < until) setTimeout(look, 200);
  };
  requestAnimationFrame(look);
}

/** SPEC 3.1: opens the wizard by itself on a new PC only; a failed request changes nothing. */
export function useSetupAutoOpen(open: () => void) {
  const opener = useRef(open);
  opener.current = open;
  useEffect(() => {
    void api('/setup')
      .then((value) => {
        if (autoOpens(value)) opener.current();
      })
      .catch(() => {
        /* The 계정 tab goes on as it is. */
      });
  }, []);
}
