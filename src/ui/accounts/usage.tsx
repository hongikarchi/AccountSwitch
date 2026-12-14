import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { api, errors } from '../shared/gateway.ts';
import { IconButton } from '../shared/icon.tsx';
import { showsSession, windowLabel } from './usage-logic.ts';

const tileIcons = {
  install: 'M12 4v10M8 10.5l4 4 4-4M5 19.5h14',
  terminal: 'M6 8l4 4-4 4M12.5 16.5H18',
  error: 'M12 5.5v8.5M12 17.5v1',
};

/** An empty or error state (DESIGN 5.7); large where it fills the page, not a column. */
export function EmptyState({
  kind,
  title,
  detail,
  size,
  children,
}: {
  kind: keyof typeof tileIcons;
  title: string;
  detail?: string;
  size?: 'large';
  children?: ReactNode;
}) {
  return (
    <div className="empty-state" data-size={size}>
      <span className="empty-tile" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path
            d={tileIcons[kind]}
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <p className="empty-title">{title}</p>
      {detail ? <p className="empty-detail">{detail}</p> : null}
      {children ? <div className="empty-body">{children}</div> : null}
    </div>
  );
}

// Every account's sign-in and usage (the shorter window, 7 days, reset times), loaded once
// for the page and shown inside each account's row; the usage lookup switch sits at the bottom.
const windowSchema = z
  .object({
    percent: z.number(),
    resetsAt: z.string().nullable(),
    windowSeconds: z.number().optional(),
  })
  .optional();
const usageSchema = z.object({
  settings: z.object({ autoSwitch: z.boolean(), threshold: z.number() }),
  autoSwitch: z
    .object({
      last: z.object({ provider: z.string(), to: z.string(), at: z.string() }).optional(),
      failure: z.object({ provider: z.string(), code: z.string(), at: z.string() }).optional(),
    })
    .optional(),
  accounts: z.array(
    z.object({
      provider: z.enum(['claude-cli', 'codex-cli']),
      id: z.string(),
      signedIn: z.boolean(),
      email: z.string().optional(),
      plan: z.string().optional(),
      loginEndsAt: z.string().optional(),
      session: windowSchema,
      weekly: windowSchema,
      models: z
        .array(z.object({ name: z.string(), percent: z.number(), resetsAt: z.string().nullable() }))
        .optional(),
      limitReached: z.boolean(),
      checkedAt: z.string().optional(),
      state: z.enum(['ok', 'signed-out', 'token-expired', 'error']),
      error: z.string().optional(),
    }),
  ),
});
export type Usage = z.infer<typeof usageSchema>;
export type AccountUsage = Usage['accounts'][number];
type Window = AccountUsage['session'];

/** A reset time, always as "10.12 오후 05:59" so every line has the same width. */
export function resetTime(value: string) {
  const date = new Date(value);
  const two = (n: number) => String(n).padStart(2, '0');
  const hour = date.getHours();
  return `${two(date.getMonth() + 1)}.${two(date.getDate())} ${hour < 12 ? '오전' : '오후'} ${two(hour % 12 || 12)}:${two(date.getMinutes())}`;
}
const when = (value: string | null | undefined) => {
  if (!value) return '';
  const date = new Date(value);
  const hours = (date.getTime() - Date.now()) / 3600_000;
  return hours < 24
    ? date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit' });
};

/** The page's usage: loaded now, every minute, after account changes and on request. */
export function useUsage() {
  const [usage, setUsage] = useState<Usage>();
  const [failure, setFailure] = useState('');
  const load = useCallback(async (refresh = false) => {
    try {
      setUsage(usageSchema.parse(await api('/accounts/usage' + (refresh ? '?refresh=1' : ''))));
      setFailure('');
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '사용량을 불러오지 못했어요.');
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    const changed = () => void load();
    window.addEventListener('accounts-changed', changed);
    return () => {
      clearInterval(timer);
      window.removeEventListener('accounts-changed', changed);
    };
  }, [load]);
  return { usage, failure, load };
}

function Line({ label, value }: { label: string; value: Window }) {
  const percent = Math.min(100, Math.max(0, value?.percent ?? 0));
  return (
    <div className="usage-line" data-level={percent >= 100 ? 'limit' : 'ok'}>
      <span className="usage-label" title={label}>
        {label}
      </span>
      <span className="usage-track">
        <span className="usage-fill" style={{ width: percent + '%' }} />
      </span>
      <span className="usage-value">{value ? `${Math.round(value.percent)}%` : '—'}</span>
      <span className="usage-reset">{value?.resetsAt ? resetTime(value.resetsAt) : ''}</span>
    </div>
  );
}

/** One account's usage bars, under its row; nothing while signed out. */
export function AccountUsageLines({ account }: { account?: AccountUsage }) {
  if (!account?.signedIn || account.state === 'signed-out') return null;
  return (
    <div className="account-usage">
      {showsSession(account) ? (
        <Line
          label={account.provider === 'claude-cli' ? '5시간' : windowLabel(account.session)}
          value={account.session}
        />
      ) : null}
      <Line label="7일" value={account.weekly} />
      {account.models?.map((model) => (
        <Line key={model.name} label={model.name} value={model} />
      ))}
      {account.state === 'token-expired' ? (
        <small className="usage-note" data-error={String(account.error === 'LOGIN_EXPIRED')}>
          {account.error === 'LOGIN_EXPIRED' ? '로그인이 만료됐어요' : '마지막으로 확인한 값이에요'}
        </small>
      ) : null}
      {account.state === 'error' ? (
        <small className="usage-note" data-error="true" title={account.error}>
          사용량을 확인하지 못했어요
        </small>
      ) : null}
    </div>
  );
}

/** Auto switch, the last check and refresh, once for the page. */
export function UsageToolbar({
  usage,
  failure,
  load,
  children,
}: {
  usage?: Usage;
  failure: string;
  load: (refresh?: boolean) => Promise<void>;
  /** Shown left of 새로고침: the launch buttons. */
  children?: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const checked = usage?.accounts
    .map((row) => row.checkedAt)
    .filter(Boolean)
    .sort()
    .at(-1);
  const save = async (next: Partial<Usage['settings']>) => {
    setSaving(true);
    try {
      await api('/accounts/usage-settings', 'POST', next);
      await load(true);
      // An automatic switch may follow at once.
      window.dispatchEvent(new Event('accounts-changed'));
    } finally {
      setSaving(false);
    }
  };
  const settings = usage?.settings;
  const service = (provider: string) => (provider === 'codex-cli' ? 'ChatGPT' : 'Claude');
  const last = usage?.autoSwitch?.last;
  const lastTo =
    last && usage?.accounts.find((a) => a.provider === last.provider && a.id === last.to);
  const autoFailure = usage?.autoSwitch?.failure;
  return (
    <footer className="usage-toolbar">
      <label
        className="auto-switch"
        title="쓰고 있는 계정이 기준을 넘으면 여유가 가장 많은 계정으로 바꿔요"
      >
        <input
          type="checkbox"
          checked={!!settings?.autoSwitch}
          disabled={!settings || saving}
          onChange={(event) => void save({ autoSwitch: event.target.checked })}
        />
        자동 전환
        {settings?.autoSwitch ? (
          <select
            aria-label="자동 전환 기준"
            value={settings.threshold}
            disabled={saving}
            onChange={(event) => void save({ threshold: Number(event.target.value) })}
          >
            {[...new Set([80, 90, 95, 99, settings.threshold])]
              .sort((a, b) => a - b)
              .map((value) => (
                <option key={value} value={value}>
                  {value}%
                </option>
              ))}
          </select>
        ) : null}
      </label>
      <div className="toolbar-actions">
        {children}
        <IconButton
          name="refresh"
          label="새로고침"
          tooltip={checked ? `새로고침 · ${when(checked)} 확인` : '새로고침'}
          busy={refreshing}
          disabled={!usage || refreshing}
          onClick={() => {
            setRefreshing(true);
            void load(true).finally(() => setRefreshing(false));
          }}
        />
      </div>
      {/* Its own line under the buttons, there only with something to say (DESIGN 5.3). */}
      <div className="toolbar-notes">
        {settings?.autoSwitch && last ? (
          <small>
            자동 전환 · {service(last.provider)} → {lastTo?.email ?? '다른 계정'} ({when(last.at)})
          </small>
        ) : null}
        {settings?.autoSwitch && autoFailure ? (
          <small className="remote-error">
            자동 전환 실패 · {service(autoFailure.provider)}:{' '}
            {errors[autoFailure.code] ?? autoFailure.code}
          </small>
        ) : null}
        {failure ? <small className="remote-error">{failure}</small> : null}
      </div>
    </footer>
  );
}
