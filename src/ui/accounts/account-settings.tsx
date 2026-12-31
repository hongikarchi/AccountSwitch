import { useEffect, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { api } from '../shared/gateway.ts';
import { AccountUsageLines, ResetCoupons, type AccountUsage } from './usage.tsx';
import { AccountConfirm } from './account-confirm.tsx';
import { CopyButton } from '../shared/copy-button.tsx';
import { EmptyState } from '../shared/empty-state.tsx';
import { Icon } from '../shared/icon.tsx';
import { Hint } from '../shared/hint.tsx';
import { remaining } from '../shared/time-left.ts';
import { providers } from '../shared/providers.ts';
import type { Provider } from '../shared/providers.ts';
import { useBeat } from '../shared/beat.ts';
const schema = z.object({
  profiles: z.array(z.object({ id: z.string(), provider: z.enum(providers), label: z.string() })),
  active: z.record(z.string(), z.string()),
  defaultLabels: z.record(z.string(), z.string()).optional(),
  removedDefaults: z.record(z.string(), z.boolean()).optional(),
  order: z.record(z.string(), z.array(z.string())).optional(),
});
const loginSchema = z.array(
  z.object({
    id: z.string().optional(),
    provider: z.enum(providers),
    profileId: z.string(),
    state: z.enum(['running', 'stopping', 'succeeded', 'failed', 'cancelled']),
    reason: z.string().optional(),
    operation: z.enum(['login', 'logout']).default('login'),
    mode: z.enum(['address', 'browser']).optional(),
    expiresAt: z.string().optional(),
    prompt: z
      .object({
        url: z.string().optional(),
        code: z.string().optional(),
        needsCode: z.boolean(),
        codeSent: z.boolean().optional(),
      })
      .optional(),
  }),
);
type Login = z.infer<typeof loginSchema>[number];
const inProgress = (login?: Login | null) =>
  login?.state === 'running' || login?.state === 'stopping';

// How long after an answer the page asks again (SPEC 2.5).
const ACCOUNTS_MS = 2000;
const LOGINS_MS = 5000;
const LOGIN_RUNNING_MS = 1000;

/** The value there was when the new one says the same, so an answer without news draws nothing. */
const kept =
  <T,>(next: T) =>
  (now?: T) =>
    now && JSON.stringify(now) === JSON.stringify(next) ? now : next;

/** The accounts and the sign-ins of both services, read once for the page while `shown`. */
export function useAccounts(shown: boolean) {
  const [data, setData] = useState<z.infer<typeof schema>>();
  const [logins, setLogins] = useState<Login[]>();
  const [failure, setFailure] = useState<{ text: string }>();
  const refresh = async () => setData(kept(schema.parse(await api('/accounts'))));
  useBeat(
    () =>
      refresh().then(
        () => setFailure(undefined),
        () => setFailure({ text: '계정 목록을 불러오지 못했습니다.' }),
      ),
    shown ? ACCOUNTS_MS : undefined,
  );
  // An answer already on its way when a sign-in starts or is cancelled here is older than that.
  const latest = useRef(0);
  const loggingIn = !!logins?.some(inProgress);
  useBeat(
    async () => {
      const mine = ++latest.current;
      try {
        const value = loginSchema.parse(await api('/accounts/login'));
        if (mine === latest.current) setLogins(kept(value));
      } catch {
        setFailure({ text: '로그인 상태를 확인하지 못했습니다. 새로고침하세요.' });
      }
    },
    loggingIn ? LOGIN_RUNNING_MS : shown ? LOGINS_MS : undefined,
    // The person is in the browser then, with this window behind it.
    loggingIn,
  );
  /** What the engine answered to a sign-in started or cancelled here. */
  const setLogin = (changed: Login[]) => {
    latest.current++;
    setLogins((now = []) => [
      ...now.filter((row) => !changed.some(({ provider }) => provider === row.provider)),
      ...changed,
    ]);
  };
  return { data, setData, refresh, logins, setLogin, failure };
}
const failures: Record<string, string> = {
  LOGIN_TIMEOUT: '10분 안에 로그인을 마치지 못했습니다.',
  DEVICE_LOGIN_DISABLED:
    '이 계정은 코드로 로그인하는 방식이 막혀 있습니다. 브라우저 로그인으로 다시 시도하세요.',
  LOGIN_FAILED: '로그인을 확인하지 못했습니다.',
};
const service = { 'claude-cli': 'Claude', 'codex-cli': 'ChatGPT' } as const;

/** The steps to finish a login in a browser of the user's choice (address mode). */
function LoginPanel({
  login,
  provider,
  cancel,
  notify,
}: {
  login: Login;
  provider: Provider;
  cancel: () => void;
  notify: (message: string) => void;
}) {
  const [code, setCode] = useState('');
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const prompt = login.prompt;
  const stopping = login.state === 'stopping';
  if (login.operation === 'logout')
    return (
      <div className="login-panel" role="status">
        로그아웃 중…
      </div>
    );
  const address = prompt?.url ? (
    <span className="login-actions">
      <CopyButton text={prompt.url} label="주소 복사" />
      <a href={prompt.url} target="_blank" rel="noreferrer">
        기본 브라우저로 열기
      </a>
    </span>
  ) : (
    <small>주소를 준비하는 중…</small>
  );
  return (
    <div className="login-panel" aria-label={`${service[provider]} 로그인`}>
      <div className="login-head">
        <strong>{service[provider]} 로그인</strong>
        <small>{stopping ? '멈추는 중…' : `남은 시간 ${remaining(login.expiresAt)}`}</small>
        <button type="button" className="text-button" disabled={stopping} onClick={cancel}>
          취소
        </button>
      </div>
      {login.mode === 'browser' ? (
        address
      ) : (
        <ol>
          <li>
            <span className="login-step">
              브라우저에서 로그인
              {provider === 'claude-cli' ? (
                <Hint label="인증 메일이 오면">
                  인증 메일이 오면 메일의 버튼 대신 링크를 복사해, 이 주소를 연 브라우저에 붙여
                  넣으세요.
                </Hint>
              ) : null}
            </span>
            {address}
          </li>
          {provider === 'codex-cli' ? (
            <li>
              <span className="login-step">브라우저에 코드 입력</span>
              {prompt?.code ? (
                <span className="login-actions">
                  <code className="login-code">{prompt.code}</code>
                  <CopyButton text={prompt.code} label="코드 복사" />
                </span>
              ) : (
                <small>코드를 받는 중…</small>
              )}
            </li>
          ) : (
            <li>
              <span className="login-step">코드 붙여 넣기</span>
              {prompt?.codeSent ? (
                <small role="status">코드를 확인 중…</small>
              ) : (
                <form
                  className="login-actions"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void api('/accounts/login/code', 'POST', { provider, code }).catch(
                      (error: unknown) =>
                        notify(
                          error instanceof Error ? error.message : '코드를 보내지 못했습니다.',
                        ),
                    );
                  }}
                >
                  <input
                    aria-label="승인 코드"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="승인 코드"
                    autoComplete="off"
                  />
                  <button type="submit" className="primary-button" disabled={!code.trim()}>
                    확인
                  </button>
                </form>
              )}
            </li>
          )}
        </ol>
      )}
    </div>
  );
}

/** "10.22 로그인 만료" within three days of the login's end (Claude), else nothing. */
function endingSoon(value?: string) {
  if (!value) return '';
  const end = Date.parse(value);
  if (!(end - Date.now() < 3 * 86400_000)) return '';
  const date = new Date(end);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(date.getMonth() + 1)}.${two(date.getDate())} 로그인 만료`;
}

/** A service's section head: mark and name. */
export function ServiceHead({ provider }: { provider: Provider }) {
  return (
    <h2 className="service-head" id={`${provider}-title`}>
      <span className="service-dot" />
      {service[provider]}
    </h2>
  );
}

export function AccountSettings({
  provider,
  accounts,
  usage,
  notice,
}: {
  provider: Provider;
  accounts: ReturnType<typeof useAccounts>;
  /** This service's accounts from the page's usage view (who is signed in, usage). */
  usage?: AccountUsage[];
  /** A line between the head and the accounts (SPEC 3.10). */
  notice?: ReactNode;
}) {
  const { data, setData, refresh, logins, setLogin, failure } = accounts;
  const login = logins?.find((row) => row.provider === provider);
  const [label, setLabel] = useState('');
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState('');
  const [messageFailed, setMessageFailed] = useState(false);
  const fail = (text: string) => {
    setMessage(text);
    setMessageFailed(true);
  };
  const [busy, setBusy] = useState(false);
  // A failed login stays until dismissed or retried; success and cancel leave nothing behind.
  const [dismissed, setDismissed] = useState<string>();
  const [renaming, setRenaming] = useState<string>();
  const [newName, setNewName] = useState('');
  // The account whose 제거 is being asked about, in its own box (DESIGN 5.3).
  const [removing, setRemoving] = useState<string>();
  // Dragging a row onto another moves it there (the order is saved per service).
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<string>();
  const loggingIn = inProgress(login);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const notify = (text: string) => {
    setMessage(text);
    clearTimeout(noticeTimer.current);
    setMessageFailed(false);
    noticeTimer.current = setTimeout(() => setMessage(''), 5000);
  };
  // Who is signed in to each account (email · plan), from the page's usage view.
  const who: Record<string, { text: string; signedIn: boolean }> = Object.fromEntries(
    (usage ?? []).map((row) => [
      row.id,
      {
        signedIn: row.signedIn,
        text: row.signedIn
          ? [row.email, row.plan, endingSoon(row.loginEndsAt)].filter(Boolean).join(' · ')
          : '',
      },
    ]),
  );
  useEffect(() => {
    if (failure) fail(failure.text);
  }, [failure]);
  // The login or logout last seen here (null: none), so its end is noticed even between looks.
  const seen = useRef<Login | null>(undefined);
  useEffect(() => {
    if (!logins) return;
    const before = seen.current;
    seen.current = login ?? null;
    if (before === undefined || !login || inProgress(login)) return;
    const followed = before?.id === login.id;
    if (followed && !inProgress(before)) return;
    window.dispatchEvent(new Event('accounts-changed'));
    if (followed && login.state === 'succeeded')
      notify(login.operation === 'logout' ? '로그아웃됨' : '로그인됨');
  }, [logins]);
  const action = async (task: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await task();
      await refresh();
      window.dispatchEvent(new Event('accounts-changed'));
    } catch (error) {
      fail(error instanceof Error ? error.message : '계정 작업 실패');
    } finally {
      setBusy(false);
    }
  };
  const startLogin = (id: string, operation: 'login' | 'logout', browser = false) =>
    void action(async () => {
      setDismissed(undefined);
      const result = await api(`/accounts/${operation}`, 'POST', {
        provider,
        id,
        ...(browser ? { browser: true } : {}),
      });
      setLogin(loginSchema.parse([result]));
    });
  const cancelLogin = () =>
    void action(async () => {
      setLogin(loginSchema.parse(await api('/accounts/login/cancel', 'POST', { provider })));
    });
  const remove = async (id: string) => {
    await api('/accounts/remove', 'POST', { provider, id, deleteLocalData: true });
    setRemoving(undefined);
    // Removed; a list that cannot be read now is the next poll's to report.
    await refresh().catch(() => undefined);
    window.dispatchEvent(new Event('accounts-changed'));
  };
  const order = data?.order?.[provider] ?? [];
  const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  const rows = [
    ...(data?.removedDefaults?.[provider]
      ? []
      : [{ id: 'default', label: data?.defaultLabels?.[provider] ?? '기본 계정' }]),
    ...(data?.profiles.filter((p) => p.provider === provider) ?? []),
  ]
    .map((row, index) => ({ row, index }))
    .sort((a, b) => place(a.row.id) - place(b.row.id) || a.index - b.index)
    .map(({ row }) => row);
  const move = (id: string, target: string) => {
    if (id === target) return;
    const ids = rows.map((row) => row.id).filter((row) => row !== id);
    // Dropped on a row: take its place (above it when moving up, below when moving down).
    const from = rows.findIndex((row) => row.id === id);
    const to = rows.findIndex((row) => row.id === target);
    ids.splice(ids.indexOf(target) + (from < to ? 1 : 0), 0, id);
    setData((current) =>
      current ? { ...current, order: { ...current.order, [provider]: ids } } : current,
    );
    void api('/accounts/order', 'POST', { provider, ids })
      .then((value) => setData(schema.parse(value)))
      .catch((error: unknown) =>
        fail(error instanceof Error ? error.message : '순서를 저장하지 못했습니다.'),
      );
  };
  const failed =
    login?.state === 'failed' && login.id !== dismissed && login.operation === 'login'
      ? login
      : undefined;
  // The list never loaded: the rows below would only be a guess. It keeps polling meanwhile.
  if (!data && messageFailed)
    return (
      <div className="account-settings">
        <ServiceHead provider={provider} />
        <EmptyState
          kind="error"
          title="계정 목록 불러오기 실패"
          detail="AccountSwitch가 켜져 있는지 확인하세요. 저절로 다시 시도합니다."
        >
          <button type="button" onClick={() => void refresh().catch(() => undefined)}>
            다시 시도
          </button>
        </EmptyState>
      </div>
    );
  return (
    <div className="account-settings">
      <ServiceHead provider={provider} />
      {notice}
      <div className="account-list">
        {rows.map((row) => {
          const active = data?.active[provider] === row.id;
          const signedIn = who[row.id]?.signedIn;
          const current = usage?.find((account) => account.id === row.id);
          // Its login ended: only signing in again helps, so that button shows (DESIGN 5.3).
          const expired = current?.error === 'LOGIN_EXPIRED';
          const mine = login?.profileId === row.id;
          const menu = (task: () => void) => (event: React.MouseEvent<HTMLButtonElement>) => {
            event.currentTarget.closest('details')?.removeAttribute('open');
            task();
          };
          return (
            <div
              key={row.id}
              className="account-block"
              data-active={String(active)}
              draggable={rows.length > 1 && renaming !== row.id}
              data-dragging={String(dragging === row.id)}
              data-over={String(!!dragging && over === row.id && dragging !== row.id)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', row.id);
                setDragging(row.id);
              }}
              onDragOver={(event) => {
                if (!dragging) return;
                event.preventDefault();
                setOver(row.id);
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragging) move(dragging, row.id);
                setDragging(undefined);
                setOver(undefined);
              }}
              onDragEnd={() => {
                setDragging(undefined);
                setOver(undefined);
              }}
            >
              <div className="account-row" data-active={String(active)}>
                {renaming === row.id ? (
                  <form
                    className="account-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void action(async () => {
                        await api('/accounts/rename', 'POST', {
                          provider,
                          id: row.id,
                          label: newName,
                        });
                        setRenaming(undefined);
                      });
                    }}
                  >
                    <input
                      aria-label={`${row.label} 새 이름`}
                      value={newName}
                      maxLength={80}
                      autoFocus
                      placeholder={row.id === 'default' ? '비우면 기본 계정' : '계정 이름'}
                      onChange={(event) => setNewName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setRenaming(undefined);
                      }}
                    />
                    <button
                      type="submit"
                      disabled={busy || (row.id !== 'default' && !newName.trim())}
                    >
                      저장
                    </button>
                    <button type="button" onClick={() => setRenaming(undefined)}>
                      취소
                    </button>
                  </form>
                ) : (
                  <span className="account-name">
                    <span className="account-title">
                      {row.label}
                      {active ? <span className="account-marker">사용 중</span> : null}
                      {current?.limitReached ? (
                        <span className="account-marker" data-limit="true">
                          한도
                        </span>
                      ) : null}
                    </span>
                    {who[row.id]?.text ? (
                      <small className="account-meta">
                        <span>{who[row.id].text}</span>
                        <ResetCoupons account={current} />
                      </small>
                    ) : null}
                  </span>
                )}
                {renaming !== row.id && (
                  <span className="account-actions">
                    {(signedIn === false || expired) && !(mine && loggingIn) ? (
                      <button
                        disabled={busy || loggingIn}
                        onClick={() => startLogin(row.id, 'login')}
                      >
                        로그인
                      </button>
                    ) : null}
                    {!active && signedIn !== false ? (
                      <button
                        title="터미널·VS Code의 기본 로그인을 이 계정으로 전환"
                        disabled={busy || loggingIn}
                        onClick={() =>
                          void action(async () => {
                            await api('/accounts/select', 'POST', { provider, id: row.id });
                            notify(
                              provider === 'claude-cli'
                                ? navigator.userAgent.includes('Mac OS X')
                                  ? '바꿨습니다. 켜져 있는 Claude Code도 30초쯤 뒤부터 이 계정을 씁니다.'
                                  : '바꿨습니다. 켜져 있는 Claude Code도 다음 메시지부터 이 계정을 씁니다.'
                                : '바꿨습니다. 켜져 있는 Codex CLI는 다시 시작하면 이 계정을 씁니다.',
                            );
                          })
                        }
                      >
                        사용
                      </button>
                    ) : null}
                    <details
                      className="account-more"
                      onToggle={(event) => {
                        // Near the end of the scroll area the menu would open out of sight.
                        if (event.currentTarget.open)
                          event.currentTarget
                            .querySelector('.account-menu')
                            ?.scrollIntoView({ block: 'nearest' });
                      }}
                    >
                      <summary aria-label={`${row.label} 더보기`}>⋯</summary>
                      <div className="account-menu">
                        <button
                          onClick={menu(() => {
                            setRenaming(row.id);
                            setNewName(
                              row.id === 'default'
                                ? (data?.defaultLabels?.[provider] ?? '')
                                : row.label,
                            );
                          })}
                        >
                          <Icon name="edit" />
                          이름 변경
                        </button>
                        {(() => {
                          // The same items on every account; the ones that do not apply here are
                          // greyed out, with the reason under them. Any account can sign in again
                          // (the one in use in place); the one in use cannot be signed out or
                          // removed, and an account is signed out before it is removed.
                          const off = busy || loggingIn;
                          const inUse = off || active;
                          const kept = inUse || signedIn === true;
                          const why = active
                            ? '다른 계정을 먼저 사용하세요.'
                            : signedIn === true
                              ? '제거하려면 먼저 로그아웃하세요.'
                              : undefined;
                          return (
                            <>
                              <button
                                disabled={off}
                                onClick={menu(() => startLogin(row.id, 'login'))}
                              >
                                {signedIn !== false ? '다시 로그인' : '로그인'}
                              </button>
                              <button
                                disabled={inUse}
                                onClick={menu(() => startLogin(row.id, 'logout'))}
                              >
                                로그아웃
                              </button>
                              <button
                                className="danger"
                                disabled={kept}
                                onClick={menu(() => {
                                  setMessage('');
                                  setRemoving(row.id);
                                })}
                              >
                                <Icon name="remove" />
                                제거
                              </button>
                              {why ? <small className="account-menu-note">{why}</small> : null}
                            </>
                          );
                        })()}
                      </div>
                    </details>
                  </span>
                )}
              </div>
              {removing === row.id ? (
                <AccountConfirm
                  label={row.label}
                  original={row.id === 'default'}
                  confirm={() => remove(row.id)}
                  cancel={() => setRemoving(undefined)}
                />
              ) : null}
              <AccountUsageLines account={current} />
              {mine && loggingIn && login ? (
                <LoginPanel
                  login={login}
                  provider={provider}
                  cancel={cancelLogin}
                  notify={notify}
                />
              ) : null}
              {mine && failed ? (
                <div className="login-failed" role="alert">
                  <span>{failures[failed.reason ?? ''] ?? failures.LOGIN_FAILED}</span>
                  <button onClick={() => startLogin(row.id, 'login')}>다시 시도</button>
                  {failed.reason === 'DEVICE_LOGIN_DISABLED' ? (
                    <button onClick={() => startLogin(row.id, 'login', true)}>
                      기본 브라우저로 로그인
                    </button>
                  ) : null}
                  <button
                    className="text-button"
                    aria-label="알림 닫기"
                    onClick={() => setDismissed(failed.id)}
                  >
                    ×
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {adding ? (
        <form
          className="account-add"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !label.trim()) return;
            void action(async () => {
              await api('/accounts', 'POST', { provider, label });
              setLabel('');
              setAdding(false);
            });
          }}
        >
          <input
            aria-label={`${provider} 계정 이름`}
            value={label}
            maxLength={80}
            autoFocus
            onChange={(e) => setLabel(e.target.value)}
            placeholder={`새 계정 이름 (예: 회사 ${provider === 'codex-cli' ? 'ChatGPT' : 'Claude'})`}
          />
          <button type="submit" disabled={busy || !label.trim()}>
            추가
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setAdding(false);
              setLabel('');
            }}
          >
            취소
          </button>
        </form>
      ) : (
        <div className="account-add">
          <button type="button" className="text-button" onClick={() => setAdding(true)}>
            + 계정 추가
          </button>
        </div>
      )}
      {message ? (
        <p role="status" className="account-message" data-error={String(messageFailed)}>
          {message}
        </p>
      ) : null}
    </div>
  );
}
