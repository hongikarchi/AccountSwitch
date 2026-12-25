import { accountIds, type AccountProfiles } from '../accounts/account-profiles.ts';
import type { AccountUsage, UsageWindow } from '../accounts/account-usage.ts';

// What this computer sends to the user's own page (SPEC 2.7). Built key by key: a row of the usage
// service also holds an id, a mail address and a plan, and none of them may get out by being new.

const SERVICES = [
  { provider: 'claude-cli', service: 'claude', title: 'Claude' },
  { provider: 'codex-cli', service: 'codex', title: 'ChatGPT' },
] as const;

/** A name as it may be sent; undefined when it holds an "@" or nothing that can be seen. */
export function sentName(text: string) {
  const name = text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '').trim();
  const empty = /^[\p{C}\p{Z}\p{M}\p{DI}\u2800]*$/u.test(name);
  // The full-width and the small at-sign are an "@" once normalized.
  return empty || name.normalize('NFKC').includes('@') ? undefined : name;
}

const minute = (time: string | null) =>
  time && new Date(Math.round(Date.parse(time) / 60_000) * 60_000).toISOString();
const limit = (use?: UsageWindow) =>
  use
    ? { usedPercent: Math.max(0, Math.round(use.percent)), resetsAt: minute(use.resetsAt) }
    : null;
/** ChatGPT's shorter window is not always one of five hours. */
const isFiveHours = (use?: UsageWindow) =>
  Math.round((use?.windowSeconds ?? 5 * 3600) / 3600) === 5;

export function usageReport(
  data: ReturnType<AccountProfiles['list']>,
  rows: AccountUsage[],
  now: number,
) {
  return {
    version: 1,
    sentAt: new Date(now).toISOString(),
    accounts: SERVICES.flatMap(({ provider, service, title }) => {
      const order = data.order?.[provider] ?? [];
      const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
      return accountIds(data, provider)
        .sort((a, b) => place(a) - place(b))
        .flatMap((id, index) => {
          const use = rows.find((row) => row.provider === provider && row.id === id);
          // Added while the numbers were read: it is in the next report.
          if (!use) return [];
          const label =
            data.profiles.find((row) => row.id === id)?.label ??
            data.defaultLabels?.[provider] ??
            '기본 계정';
          const ended =
            use.error === 'LOGIN_EXPIRED' ||
            (!!use.loginEndsAt && Date.parse(use.loginEndsAt) < now);
          return {
            name: sentName(label) ?? `${title} ${index + 1}`,
            service,
            active: data.active[provider] === id,
            needsSignIn: !use.signedIn || ended,
            checkedAt: use.checkedAt ?? null,
            fiveHour: isFiveHours(use.session) ? limit(use.session) : null,
            sevenDay: limit(use.weekly),
            signInEndsAt: use.loginEndsAt ?? null,
          };
        });
    }),
  };
}
export type UsageReport = ReturnType<typeof usageReport>;
