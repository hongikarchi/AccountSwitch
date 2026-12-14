import { useId, useRef, type ReactNode } from 'react';

const GAP = 8;

/** A "?" with advice only some people need (DESIGN 5.5): shown on pointing, on focus and on a tap. */
export function Hint({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  /** Keeps the sentence inside the scroll area, which would cut it off. */
  const place = () => {
    const text = bubble.current;
    const scroller = root.current?.closest('.tab-scroll');
    if (!text || !scroller) return;
    const area = scroller.getBoundingClientRect();
    // Without the scroll bar, which would cover the edge.
    const right = area.left + scroller.clientWidth - GAP;
    text.style.translate = '';
    text.dataset.above = 'false';
    const box = text.getBoundingClientRect();
    if (box.bottom > area.bottom - GAP) text.dataset.above = 'true';
    const over = box.right - right;
    if (over > 0) text.style.translate = `${-Math.min(over, box.left - area.left - GAP)}px`;
  };
  return (
    <span className="hint" ref={root} onMouseEnter={place} onFocus={place}>
      <button type="button" aria-label={label} aria-describedby={id}>
        ?
      </button>
      <span className="hint-text" role="tooltip" id={id} ref={bubble}>
        {children}
      </span>
    </span>
  );
}
