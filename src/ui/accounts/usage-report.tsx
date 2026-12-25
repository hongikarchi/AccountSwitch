import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errors } from '../shared/gateway.ts';
import { failureMessage } from '../setup/setup-logic.ts';
import {
  codeUsed,
  needsReconnect,
  parseReport,
  problemText,
  sentText,
  type ReportStatus,
} from './usage-report-logic.ts';

// 사용량 보내기 under the accounts (SPEC 2.7), with the row and the fields of the 키 tab (DESIGN 5.8).

const message = (error: unknown) => failureMessage(error, errors);

export function ConnectForm({
  computer: known = '',
  done,
  cancel,
}: {
  computer?: string;
  done: (status: ReportStatus) => void;
  cancel: () => void;
}) {
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [computer, setComputer] = useState(known);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      done(parseReport(await api('/usage-report/connect', 'POST', { address, code, computer })));
    } catch (failure) {
      setError(message(failure));
      if (codeUsed(failure)) setCode('');
      setBusy(false);
    }
  };
  return (
    <form className="secret-form" onSubmit={(event) => void submit(event)}>
      <p className="usage-report-note">
        컴퓨터 이름과 계정마다 이름, 사용량, 로그인 상태를 이 주소로 보냅니다. 로그인 정보와 메일
        주소는 보내지 않습니다.
      </p>
      <p className="usage-report-note">
        받는 화면에서 본인이 만든 코드만 넣으세요. 코드를 만든 사람이 이 컴퓨터의 사용량을 봅니다.
      </p>
      <div className="secret-fields">
        <label className="secret-field">
          <span>주소</span>
          <input
            value={address}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://"
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
        <label className="secret-field">
          <span>코드</span>
          <input
            className="secret-mono"
            value={code}
            autoComplete="off"
            spellCheck={false}
            placeholder="ABCD-EFGH"
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <label className="secret-field">
          <span>컴퓨터 이름</span>
          <input
            value={computer}
            autoComplete="off"
            placeholder="작업용 컴퓨터"
            onChange={(event) => setComputer(event.target.value)}
          />
        </label>
      </div>
      {error ? (
        <p className="secret-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="secret-form-actions">
        <button
          type="submit"
          className="primary-button"
          disabled={busy || !address.trim() || !code || !computer.trim()}
        >
          {busy ? '연결 중…' : '연결'}
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={cancel}>
          취소
        </button>
      </div>
    </form>
  );
}

export function ConfirmDisconnect({
  busy,
  disconnect,
  cancel,
}: {
  busy: boolean;
  disconnect: () => void;
  cancel: () => void;
}) {
  return (
    <>
      <span className="secret-state">연결을 끊을까요?</span>
      <button
        type="button"
        className="text-button secret-danger"
        disabled={busy}
        onClick={disconnect}
      >
        {busy ? '끊는 중…' : '연결 끊기'}
      </button>
      {/* The focus would stay on the button above, and a second Enter disconnect. */}
      <button type="button" className="text-button" autoFocus disabled={busy} onClick={cancel}>
        취소
      </button>
    </>
  );
}

export function UsageReport() {
  const [status, setStatus] = useState<ReportStatus>();
  const [view, setView] = useState<'row' | 'form' | 'confirm'>('row');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setStatus(parseReport(await api('/usage-report')));
    } catch {
      /* The page already says that AccountSwitch does not answer; the last state stays. */
    }
  }, []);
  useEffect(() => void load(), [load]);
  // Soon after connecting, for the first send; then as often as the page's usage.
  const { connected = false, sentAt, problem } = status ?? {};
  const first = connected && !sentAt && !problem;
  useEffect(() => {
    if (!connected) return;
    const timer = setInterval(() => void load(), first ? 2000 : 60_000);
    return () => clearInterval(timer);
  }, [connected, first, load]);

  if (!status) return null;

  const disconnect = async () => {
    setBusy(true);
    setError('');
    try {
      setStatus(parseReport(await api('/usage-report/disconnect', 'POST', {})));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
      setView('row');
    }
  };
  const show = (next: typeof view) => {
    setError('');
    setView(next);
  };
  const said = error || problemText(status);

  return (
    <section className="usage-report" aria-labelledby="usage-report-title">
      <div className="secret-line">
        <div className="secret-text">
          <h2 id="usage-report-title" className="secret-part-title">
            사용량 보내기
          </h2>
          {connected ? <p className="secret-description">{sentText(status)}</p> : null}
        </div>
        <div className="secret-actions">
          {view === 'confirm' ? (
            <ConfirmDisconnect
              busy={busy}
              disconnect={() => void disconnect()}
              cancel={() => show('row')}
            />
          ) : view === 'row' ? (
            <>
              {!connected || needsReconnect(status) ? (
                <button type="button" onClick={() => show('form')}>
                  {connected ? '다시 연결' : '연결'}
                </button>
              ) : null}
              {connected ? (
                <button type="button" className="text-button" onClick={() => show('confirm')}>
                  연결 끊기
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      {view === 'form' ? (
        <ConnectForm
          computer={status.computer}
          done={(next) => {
            setStatus(next);
            show('row');
          }}
          cancel={() => show('row')}
        />
      ) : said ? (
        <p className="secret-error" role="status">
          {said}
        </p>
      ) : null}
    </section>
  );
}
