import { useCallback, useEffect, useState } from 'react';
import { api, errors } from './gateway.ts';
import { failureMessage } from './setup-logic.ts';
import {
  SERVICES,
  action,
  parseService,
  remaining,
  running,
  stateText,
  type ServiceStatus,
  type ServiceView,
} from './service-logic.ts';

// The 연결 part of the 키 tab (SPEC 8.6, 8.7; DESIGN 5.8): one press starts a CLI's own browser
// sign-in (gh, wrangler, vercel), and the row flips to 연결됨 by itself when the approval is done.

const message = (error: unknown) => failureMessage(error, errors);
// Quick until the code or the address is there (the CLI prints it within a second), then calmer.
const POLL_MS = 1500;
const FIRST_POLL_MS = 300;
// The one line under a row whose CLI is missing (its state says "gh 없음" and the like).
const MISSING_LINE = '설치 탭의 기본 항목에서 먼저 설치하세요.';

function ServiceRow({ view, active }: { view: ServiceView; active: boolean }) {
  const [status, setStatus] = useState<ServiceStatus>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copyNote, setCopyNote] = useState('');
  const [, tick] = useState(0);
  const path = `/${view.id}`;

  const load = useCallback(async () => {
    try {
      setStatus(parseService(await api(path)));
    } catch (failure) {
      setError(message(failure));
    }
  }, [path]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  // While a sign-in runs: ask again until it ends, and count the time down.
  const waiting = running(status);
  const hasArrived = !!(status?.job?.code || status?.job?.url);
  useEffect(() => {
    if (!waiting || !active) return;
    const poll = setInterval(() => void load(), hasArrived ? POLL_MS : FIRST_POLL_MS);
    const clock = setInterval(() => tick((value) => value + 1), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [waiting, hasArrived, active, load]);

  const job = status?.job;
  useEffect(() => {
    if (job?.state === 'failed' && job.reason) setError(errors[job.reason] ?? job.reason);
  }, [job?.state, job?.reason]);

  const post = async (to: string) => {
    setBusy(true);
    setError('');
    try {
      setStatus(parseService(await api(to, 'POST', {})));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  const connect = () => {
    // A fixed page is opened in the click itself, so both shells send it to the default browser.
    // The other CLIs open the browser themselves, on an address made for this sign-in.
    if (view.openFirst) window.open(view.openFirst, '_blank', 'noreferrer');
    setCopyNote('');
    void post(`${path}/login`);
  };

  const copy = (code: string) =>
    void navigator.clipboard
      .writeText(code)
      .then(() => setCopyNote('복사했어요.'))
      .catch(() => setCopyNote('코드를 직접 선택해 복사하세요.'));

  if (!status)
    return error ? (
      <li className="secret-row">
        <p className="secret-name">{view.title}</p>
        <p className="secret-error">{error}</p>
      </li>
    ) : null;

  const offer = action(status);
  const reason = status.state === 'unknown' && status.reason ? errors[status.reason] : '';
  const again = view.openFirst ?? job?.url;

  return (
    <li className="secret-row">
      <div className="secret-line">
        <div className="secret-text">
          <p className="secret-name">
            <span className="secret-title">{view.title}</span>
            {view.signup && offer === 'connect' ? (
              <a
                className="secret-open"
                href={view.signup}
                target="_blank"
                rel="noreferrer"
                aria-label="GitHub 계정 가입하기"
              >
                가입
              </a>
            ) : null}
          </p>
          {status.state === 'missing' ? <p className="secret-description">{MISSING_LINE}</p> : null}
        </div>
        <div className="secret-actions">
          {confirming ? (
            <>
              <span className="secret-state">연결을 끊을까요?</span>
              <button
                type="button"
                className="text-button secret-danger"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                  void post(`${path}/logout`);
                }}
              >
                연결 끊기
              </button>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                취소
              </button>
            </>
          ) : (
            <>
              <span
                className="secret-state"
                data-empty={
                  status.state === 'disconnected' || status.state === 'missing' ? 'true' : undefined
                }
              >
                {waiting ? '연결하는 중…' : stateText(status, view.missingState)}
                {!waiting && status.login && status.state !== 'unknown' ? (
                  <span className="secret-mono">{status.login}</span>
                ) : null}
              </span>
              {offer === 'connect' ? (
                <button type="button" disabled={busy} onClick={connect}>
                  연결
                </button>
              ) : null}
              {offer === 'disconnect' ? (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    setConfirming(true);
                  }}
                >
                  {busy ? '끊는 중…' : '연결 끊기'}
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
      {confirming ? <p className="secret-description">{view.confirmNote}</p> : null}
      {waiting && job ? (
        <div className="login-panel github-panel" aria-label={`${view.title} 로그인`}>
          <div className="login-head">
            <strong>{view.waitTitle}</strong>
            {job.expiresAt ? <small>남은 시간 {remaining(job.expiresAt)}</small> : null}
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void post(`${path}/cancel`)}
            >
              취소
            </button>
          </div>
          {job.code || job.url ? (
            <>
              <div className="login-actions">
                {job.code ? <code className="github-code">{job.code}</code> : null}
                {job.code && view.openFirst ? (
                  <button type="button" onClick={() => copy(job.code!)}>
                    코드 복사
                  </button>
                ) : null}
                {again ? (
                  <a href={again} target="_blank" rel="noreferrer">
                    브라우저 다시 열기
                  </a>
                ) : null}
              </div>
              <small role="status">
                {copyNote || (job.copied ? '클립보드에 복사해 두었어요.' : '')}
              </small>
            </>
          ) : (
            <small role="status">{view.waitNote}</small>
          )}
        </div>
      ) : null}
      {status.git === 'incomplete' && !waiting && !confirming ? (
        <p className="secret-description">
          이 PC의 git 설정 일부가 비어 있어요.{' '}
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => void post(`${path}/git`)}
          >
            {busy ? '채우는 중…' : 'git 설정 채우기'}
          </button>
        </p>
      ) : null}
      {status.state === 'unknown' && reason ? <p className="secret-error">{reason}</p> : null}
      {error ? <p className="secret-error">{error}</p> : null}
    </li>
  );
}

export function ServiceConnections({ active }: { active: boolean }) {
  return (
    <section className="secret-part" aria-labelledby="secret-part-connect">
      <h2 id="secret-part-connect" className="secret-part-title">
        연결
      </h2>
      <ul className="secret-list">
        {SERVICES.map((view) => (
          <ServiceRow key={view.id} view={view} active={active} />
        ))}
      </ul>
    </section>
  );
}
