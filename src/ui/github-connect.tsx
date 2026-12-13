import { useCallback, useEffect, useState } from 'react';
import { api, errors } from './gateway.ts';
import { failureMessage } from './setup-logic.ts';
import {
  DEVICE_URL,
  action,
  parseGitHub,
  remaining,
  running,
  stateText,
  type GitHubStatus,
} from './github-logic.ts';

// The GitHub part of the 키 tab (SPEC 8.6, DESIGN 5.8): one press starts gh's own browser
// sign-in, and the row flips to 연결됨 by itself when the approval is done.

const message = (error: unknown) => failureMessage(error, errors);
// Quick until the code is there (gh prints it within a second), then calmer.
const POLL_MS = 1500;
const FIRST_POLL_MS = 300;

export function GitHubConnect({ active }: { active: boolean }) {
  const [status, setStatus] = useState<GitHubStatus>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copyNote, setCopyNote] = useState('');
  const [, tick] = useState(0);

  const load = useCallback(async () => {
    try {
      setStatus(parseGitHub(await api('/github')));
    } catch (failure) {
      setError(message(failure));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  // While a sign-in runs: ask again until it ends, and count the time down.
  const waiting = running(status);
  const hasCode = !!status?.job?.code;
  useEffect(() => {
    if (!waiting || !active) return;
    const poll = setInterval(() => void load(), hasCode ? POLL_MS : FIRST_POLL_MS);
    const clock = setInterval(() => tick((value) => value + 1), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [waiting, hasCode, active, load]);

  const job = status?.job;
  useEffect(() => {
    if (job?.state === 'failed' && job.reason) setError(errors[job.reason] ?? job.reason);
  }, [job?.state, job?.reason]);

  const post = async (path: string) => {
    setBusy(true);
    setError('');
    try {
      setStatus(parseGitHub(await api(path, 'POST', {})));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  const connect = () => {
    // Opened in the click itself, so both shells send it to the default browser.
    window.open(DEVICE_URL, '_blank', 'noreferrer');
    setCopyNote('');
    void post('/github/login');
  };

  const copy = (code: string) =>
    void navigator.clipboard
      .writeText(code)
      .then(() => setCopyNote('복사했어요.'))
      .catch(() => setCopyNote('코드를 직접 선택해 복사하세요.'));

  if (!status)
    return error ? (
      <section className="secret-part" aria-labelledby="secret-part-github">
        <h2 id="secret-part-github" className="secret-part-title">
          GitHub
        </h2>
        <p className="secret-error">{error}</p>
      </section>
    ) : null;

  const offer = action(status);
  const reason = status.state === 'unknown' && status.reason ? errors[status.reason] : '';

  return (
    <section className="secret-part" aria-labelledby="secret-part-github">
      <h2 id="secret-part-github" className="secret-part-title">
        GitHub
      </h2>
      <ul className="secret-list">
        <li className="secret-row">
          <div className="secret-line">
            <div className="secret-text">
              <p className="secret-name">GitHub 연결</p>
              <p className="secret-description">
                {status.state === 'missing'
                  ? 'GitHub 프로그램(gh)이 없어요. 설치 탭의 기본 항목에서 먼저 설치하세요.'
                  : 'Claude가 GitHub에 올리고 받을 때 쓰는 로그인이에요. 토큰은 GitHub 프로그램(gh)이 보관하고 AccountSwitch에는 저장하지 않아요.'}
              </p>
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
                      void post('/github/logout');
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
                      status.state === 'disconnected' || status.state === 'missing'
                        ? 'true'
                        : undefined
                    }
                  >
                    {waiting ? '연결하는 중…' : stateText(status)}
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
          {confirming ? (
            <p className="secret-description">
              이 PC의 GitHub 로그인만 지워요. GitHub 사이트의 승인까지 거두려면 GitHub 설정의
              Applications에서 GitHub CLI를 지우세요.
            </p>
          ) : null}
          {waiting && job ? (
            <div className="login-panel github-panel" aria-label="GitHub 로그인">
              <div className="login-head">
                <strong>브라우저에 이 코드를 붙여 넣고 승인하세요</strong>
                <small>남은 시간 {remaining(job.expiresAt)}</small>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => void post('/github/cancel')}
                >
                  취소
                </button>
              </div>
              {job.code ? (
                <>
                  <div className="login-actions">
                    <code className="github-code">{job.code}</code>
                    <button type="button" onClick={() => copy(job.code!)}>
                      코드 복사
                    </button>
                    <a href={DEVICE_URL} target="_blank" rel="noreferrer">
                      브라우저 다시 열기
                    </a>
                  </div>
                  <small role="status">
                    {copyNote || (job.copied ? '클립보드에 복사해 두었어요.' : '')}
                  </small>
                </>
              ) : (
                <small role="status">코드를 받는 중…</small>
              )}
            </div>
          ) : null}
          {status.state === 'unknown' && reason ? <p className="secret-error">{reason}</p> : null}
          {error ? <p className="secret-error">{error}</p> : null}
        </li>
      </ul>
    </section>
  );
}
