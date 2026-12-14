import { useId, type ReactNode } from 'react';

/** A "?" with advice only some people need (DESIGN 5.5): shown on pointing, on focus and on a tap. */
export function Hint({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <span className="hint">
      <button type="button" aria-label={label} aria-describedby={id}>
        ?
      </button>
      <span className="hint-text" role="tooltip" id={id}>
        {children}
      </span>
    </span>
  );
}
