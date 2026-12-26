import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Hint } from '../shared/hint.tsx';
import { IconButton, Mark } from '../shared/icon.tsx';
import { type Confirmation } from './setup-logic.ts';
import { ELEVATION_NOTE, type NodeState, type StepView } from './setup-sentences.ts';

/** The circle of a step (DESIGN 5.6), on the 24 px grid. Only the running ring moves. */
function StepNode({ state, label }: { state: NodeState; label: string }) {
  return (
    <span className="step-node" role="img" aria-label={label} title={label}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        {state === 'done' ? (
          <>
            <circle cx="12" cy="12" r="12" className="node-fill" />
            <path d="M7.5 12.5l3 3 6-7" className="node-check" />
          </>
        ) : null}
        {state === 'running' ? (
          <>
            <circle cx="12" cy="12" r="11" className="node-track" />
            <circle cx="12" cy="12" r="11" className="node-arc" />
          </>
        ) : null}
        {state === 'pending' ? <circle cx="12" cy="12" r="11.25" className="node-ring" /> : null}
        {state === 'failed' ? (
          <>
            <circle cx="12" cy="12" r="11" className="node-danger" />
            <path d="M12 6.5v7M12 16.5v1" className="node-danger-mark" />
          </>
        ) : null}
        {state === 'needs-user' ? (
          <>
            <circle cx="12" cy="12" r="11" className="node-strong" />
            <path d="M7 12h9.5M12.5 8l4 4-4 4" className="node-mark" />
          </>
        ) : null}
        {state === 'mismatch' ? (
          <>
            <circle cx="12" cy="12" r="11" className="node-strong" />
            <path d="M7.5 9.5h9M7.5 14.5h9M14.5 7l-5 10" className="node-mark" />
          </>
        ) : null}
        {state === 'unknown' ? (
          <>
            <circle cx="12" cy="12" r="11.25" className="node-ring" />
            <path
              d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1 1-1.1 1.8M12 16.5v.5"
              className="node-faint-mark"
            />
          </>
        ) : null}
        {state === 'skipped' ? (
          <>
            <circle cx="12" cy="12" r="11.25" className="node-ring" />
            <path d="M8 12h8" className="node-faint-mark" />
          </>
        ) : null}
      </svg>
    </span>
  );
}

/**
 * One step: meta line, title, then whatever this step needs said. The one line of description shows
 * only on an unfolded row and on the rows inside it (SPEC 3.2, #63).
 */
export function StepRow({
  view,
  describe = false,
  control,
  fold,
  actions,
  children,
}: {
  view: StepView;
  /** Shows the description: the row is unfolded, or sits inside an unfolded row. */
  describe?: boolean;
  control?: ReactNode;
  /** A row that unfolds: the chevron after its title. */
  fold?: { open: boolean; toggle: () => void };
  actions?: ReactNode;
  /** A group's own steps, unfolded inside its step. */
  children?: ReactNode;
}) {
  return (
    <li
      className="step"
      data-node={view.node}
      // Paseo 열기 without Paseo scrolls here (SPEC 4.1).
      data-item={view.id}
    >
      <StepNode state={view.node} label={view.state} />
      <div className="step-body" data-meta={view.meta ? undefined : 'none'}>
        <div className="step-main">
          {view.meta ? <small className="step-meta">{view.meta}</small> : null}
          <div className="step-head">
            <h3 className="step-title">{view.label}</h3>
            {view.hints.length ? (
              <Hint label={`${view.label} 안내`}>{view.hints.join(' ')}</Hint>
            ) : null}
            {fold ? (
              <IconButton
                name={fold.open ? 'up' : 'down'}
                label={`${view.label} ${fold.open ? '접기' : '펼치기'}`}
                tooltip={fold.open ? '접기' : '펼치기'}
                aria-expanded={fold.open}
                onClick={fold.toggle}
              />
            ) : null}
          </div>
          {describe && view.description ? (
            <p className="step-description">{view.description}</p>
          ) : null}
        </div>
        {control ? <div className="step-control">{control}</div> : null}
        {view.elevating ? <p className="step-elevation">{ELEVATION_NOTE}</p> : null}
        {view.notes.map((note) => (
          <p key={note.text} className="step-note" data-tone={note.tone} title={note.more}>
            {note.text}
          </p>
        ))}
        {view.parts.length ? (
          <ul className="step-parts">
            {view.parts.map((part) => (
              <li key={part.label} data-ok={String(part.ok)}>
                <Mark name={part.ok ? 'check' : 'ring'} label={part.ok ? '됨' : '아직 안 됨'} />
                <span>{part.label}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {view.manual ? (
          <p className="step-manual">
            {view.manual.url ? (
              <a href={view.manual.url} target="_blank" rel="noreferrer">
                {view.manual.message}
              </a>
            ) : (
              view.manual.message
            )}
          </p>
        ) : null}
        {actions ? <div className="step-actions">{actions}</div> : null}
        {children}
      </div>
    </li>
  );
}

/** The label above a group's first step, with the group's size as a small index. */
export function GroupLabel({ label, count }: { label: string; count: number }) {
  return (
    <h2 className="step-group">
      {label}
      <sup>{String(count).padStart(2, '0')}</sup>
    </h2>
  );
}

/** One card of the program screen, ticked by its border. Without `toggle` it cannot be chosen. */
export function ProgramCard({
  name,
  note,
  picked = false,
  toggle,
}: {
  name: string;
  note?: ReactNode;
  picked?: boolean;
  toggle?: (on: boolean) => void;
}) {
  return (
    <label
      className="program-card"
      data-picked={picked ? 'true' : undefined}
      data-disabled={toggle ? undefined : 'true'}
    >
      <input
        className="sr-only"
        type="checkbox"
        checked={picked}
        disabled={!toggle}
        onChange={(event) => toggle?.(event.target.checked)}
      />
      <span className="program-name">{name}</span>
      {note ? <small>{note}</small> : null}
    </label>
  );
}

/** The app's one modal (DESIGN 5.6). The browser keeps the keyboard in it and gives it back. */
export function WarningDialog({ title, close }: { title: string; close: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (box.current && !box.current.open) box.current.showModal();
  }, []);
  return (
    <dialog ref={box} className="setup-warning" aria-labelledby={titleId} onClose={close}>
      <h2 id={titleId} className="confirm-title">
        {title}
      </h2>
      <form method="dialog" className="setup-warning-actions">
        <button type="submit" className="primary-button">
          확인
        </button>
      </form>
    </dialog>
  );
}

/** "8개 중 5개 완료" and the area's one primary button, kept in view at the bottom. */
export function SummaryBar({
  line,
  checking = false,
  detail,
  error,
  children,
}: {
  line?: string;
  /** Said to a screen reader only; the turning icon shows it. */
  checking?: boolean;
  detail?: string;
  error?: string;
  children?: ReactNode;
}) {
  return (
    <div className="setup-summary">
      <div className="summary-text" role="status" aria-live="polite">
        {line ? <span className="summary-line">{line}</span> : null}
        {checking ? <span className="sr-only">지금 상태를 확인하는 중입니다.</span> : null}
        {detail ? <small className="summary-detail">{detail}</small> : null}
        {error ? (
          <small className="summary-detail" data-tone="danger">
            {error}
          </small>
        ) : null}
      </div>
      {children ? <div className="summary-actions">{children}</div> : null}
    </div>
  );
}

/** Puts the keyboard back on the button that opened a panel, once the panel closes. */
function useFocusBack() {
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
}

/** Asks before anything that changes what the user already has (SPEC 3.3). */
export function ConfirmPanel({
  entries,
  confirm,
  cancel,
  busy,
}: {
  entries: Confirmation[];
  confirm: () => void;
  cancel: () => void;
  busy: boolean;
}) {
  useFocusBack();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.focus(), []);
  return (
    <div
      ref={panel}
      className="setup-confirm"
      role="alertdialog"
      aria-labelledby="setup-confirm-title"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel();
      }}
    >
      <h2 id="setup-confirm-title" className="confirm-title">
        {entries.every((entry) => entry.replace)
          ? '연결을 지웁니다. 진행할까요?'
          : '이미 있는 것을 바꿉니다. 진행할까요?'}
      </h2>
      <ul className="confirm-list">
        {entries.map((entry) => (
          <li key={entry.id}>
            <strong>{entry.label}</strong>
            <span>{entry.text}</span>
          </li>
        ))}
      </ul>
      <div className="confirm-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={confirm}>
          진행
        </button>
        <button type="button" onClick={cancel}>
          돌아가기
        </button>
      </div>
    </div>
  );
}

/** 로그 보기: the end of today's log, as plain text, opened at its newest line. */
export function LogPanel({
  text,
  error,
  reload,
  close,
}: {
  text: string | undefined;
  error: string;
  reload: () => void;
  close: () => void;
}) {
  useFocusBack();
  const body = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [text]);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => closeButton.current?.focus(), []);
  return (
    <section className="setup-log" aria-labelledby="setup-log-title">
      <div className="log-head">
        <h2 id="setup-log-title" className="log-title">
          설치 기록(로그)
        </h2>
        <button type="button" className="text-button" onClick={reload}>
          새로 고침
        </button>
        <button ref={closeButton} type="button" className="text-button" onClick={close}>
          닫기
        </button>
      </div>
      {error ? (
        <p className="log-error">{error}</p>
      ) : (
        <pre ref={body} className="log-body" tabIndex={0}>
          {text === undefined ? '불러오는 중…' : text || '아직 기록 없음'}
        </pre>
      )}
    </section>
  );
}
