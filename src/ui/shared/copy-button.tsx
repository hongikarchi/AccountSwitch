import { useEffect, useRef, useState } from 'react';
import { Icon } from './icon.tsx';

const SHOWN_MS = 2000;

/** Copies a text and answers on the button itself: a check for two seconds (DESIGN 5.3). */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    clearTimeout(timer.current);
    navigator.clipboard.writeText(text).then(
      () => {
        setState('copied');
        timer.current = setTimeout(() => setState('idle'), SHOWN_MS);
      },
      () => setState('failed'),
    );
  };
  return (
    <>
      {/* The label keeps its place under the check, so the button keeps its width. */}
      <button
        type="button"
        className="copy-button"
        aria-label={label}
        data-copied={state === 'copied' ? 'true' : undefined}
        onClick={copy}
      >
        <span>{label}</span>
        {state === 'copied' ? <Icon name="check" /> : null}
      </button>
      <span className={state === 'failed' ? 'copy-failed' : 'sr-only'} role="status">
        {state === 'copied' ? '복사했어요' : state === 'failed' ? '직접 선택해 복사하세요.' : ''}
      </span>
    </>
  );
}
