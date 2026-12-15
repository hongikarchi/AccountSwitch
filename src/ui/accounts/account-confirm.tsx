import { useEffect, useRef, useState } from 'react';

/** Closes the confirmation that is open: one at a time, over both services. */
let closeOpen: (() => void) | undefined;

/**
 * 제거 asks in the account's own box (DESIGN 5.3). Not `window.confirm`: WebView2 draws that at the
 * window's top edge and cuts it off in a narrow window, and WKWebView shows none at all.
 */
export function AccountConfirm({
  label,
  original,
  confirm,
  cancel,
}: {
  label: string;
  /** The account that was there from the start; it does not come back. */
  original: boolean;
  confirm: () => Promise<void>;
  cancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const latest = useRef(cancel);
  latest.current = cancel;
  useEffect(() => {
    const close = () => latest.current();
    closeOpen?.();
    closeOpen = close;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (closeOpen === close) closeOpen = undefined;
    };
  }, []);
  // Again when a failure makes it taller.
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' });
  }, [failure]);

  const close = () => {
    // The menu item pressed is hidden by now, so the keyboard goes back to its ⋯.
    panel.current?.closest('.account-block')?.querySelector('summary')?.focus();
    cancel();
  };
  const remove = async () => {
    setBusy(true);
    setFailure('');
    try {
      await confirm();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '계정을 제거하지 못했습니다.');
      setBusy(false);
    }
  };
  return (
    <div
      ref={panel}
      className="account-confirm"
      role="alertdialog"
      aria-label={`${label} 계정 제거`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) close();
      }}
    >
      <div>
        <p className="account-confirm-title">'{label}' 계정을 제거할까요?</p>
        <p className="account-confirm-detail">
          이 PC에 있는 이 계정의 설정과 이력도 지웁니다.
          {original ? ' 처음부터 있던 계정이라 다시 생기지 않습니다.' : ''}
        </p>
      </div>
      {failure ? (
        <p className="account-confirm-failure" role="alert">
          {failure}
        </p>
      ) : null}
      <div className="account-confirm-actions">
        <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
          {busy ? '제거 중…' : '제거'}
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={close}>
          취소
        </button>
      </div>
    </div>
  );
}
