import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Provider } from '../providers.ts';
import { accountIds, type AccountProfiles } from './account-profiles.ts';
import { LoginExpired } from './token-refresh.ts';

// Multi-account usage, opt-in because the usage addresses are the providers' own undocumented ones:
// each account's own CLI login files are read to show who is signed
// in, and — only with "usage lookup" on — its token is sent to the provider's usage endpoint.
// Tokens are never refreshed or rewritten here (the CLI owns that), never logged or returned.
const CLAUDE_USAGE = 'https://api.anthropic.com/api/oauth/usage';
const CODEX_USAGE = 'https://chatgpt.com/backend-api/wham/usage';
const CODEX_RESETS = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits';
/** Claude's usage endpoint allows about 30 calls an hour per account. */
const MIN_INTERVAL_MS = 3 * 60_000;
const FORCED_INTERVAL_MS = 60_000;
/** The least wait after a service said that it was asked too often (429). */
const REFUSED_MS = 5 * 60_000;
/** Percentage points below the auto-switch threshold an account must be to be switched to. */
const HYSTERESIS = 10;
/** How long auto switch goes by the last numbers of an account that could not be read since. */
const UNREAD_MS = 10 * 60_000;

export interface UsageWindow {
  percent: number;
  resetsAt: string | null;
  /** Codex: how long the service says this window is. */
  windowSeconds?: number;
}
export interface AccountUsage {
  provider: Provider;
  id: string;
  signedIn: boolean;
  email?: string;
  plan?: string;
  /** Claude: when the login itself ends and has to be signed in again. */
  loginEndsAt?: string;
  /** Claude: 5-hour window; Codex: its shorter window when it has one. */
  session?: UsageWindow;
  /** 7-day window. */
  weekly?: UsageWindow;
  /** Claude: per-model weekly limits (e.g. Fable), shown but not counted for auto switch. */
  models?: (UsageWindow & { name: string })[];
  /** ChatGPT: the saved resets of the limits, and when the first of them ends. Only shown. */
  resetCredits?: { count: number; expiresAt?: string };
  limitReached: boolean;
  checkedAt?: string;
  state: 'ok' | 'signed-out' | 'token-expired' | 'error';
  error?: string;
}
/**
 * What is kept of an account: with the time it was last asked, a wait the service told, and until
 * when the address of the saved resets is left alone.
 */
type Kept = AccountUsage & { fetchedAt?: number; waitMs?: number; resetsWaitUntil?: number };
// Usage is always looked up (a former "usage lookup" switch in saved settings is ignored).
const settingsSchema = z.object({
  autoSwitch: z.boolean().default(false),
  threshold: z.number().int().min(50).max(100).default(90),
});
export type UsageSettings = z.infer<typeof settingsSchema>;

/** The use that counts: the higher of the 5-hour and the 7-day one. */
export const load = (usage: AccountUsage) =>
  usage.limitReached ? Infinity : Math.max(usage.session?.percent ?? 0, usage.weekly?.percent ?? 0);
/** Whether the numbers were read in the last ten minutes. */
const recent = (usage: AccountUsage, now: number) =>
  Math.abs(now - Date.parse(usage.checkedAt ?? '')) < UNREAD_MS;
/**
 * Whether an account can take over at this threshold: signed in, its use known and not for long
 * unread, and at least HYSTERESIS below (so two accounts near the line do not take turns).
 */
export const hasRoom = (usage: AccountUsage, threshold: number, now: number) =>
  usage.signedIn &&
  // A login the provider refused looks signed in but fails on first use.
  usage.error !== 'LOGIN_EXPIRED' &&
  !!(usage.session || usage.weekly) &&
  (usage.state === 'ok' || recent(usage, now)) &&
  load(usage) < threshold - HYSTERESIS;

/** Too many requests, and how long the service wants to be left alone. */
class AskedTooOften extends Error {
  waitMs: number;
  constructor(retryAfter: string, now: number) {
    super('HTTP_429');
    // Seconds or a date; nothing, 0 and what is neither give the least wait.
    const told = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Date.parse(retryAfter) - now;
    this.waitMs = Math.max(REFUSED_MS, told || 0);
  }
}
const visible = ({
  fetchedAt: _fetchedAt,
  waitMs: _waitMs,
  resetsWaitUntil: _resetsWaitUntil,
  ...usage
}: Kept): AccountUsage => usage;

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
export const jwtPayload = (token: string | undefined) => {
  try {
    return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
};
const iso = (value: unknown) =>
  typeof value === 'number'
    ? new Date(value * 1000).toISOString()
    : typeof value === 'string' && value
      ? new Date(value).toISOString()
      : null;

interface Options {
  profiles: AccountProfiles;
  /** Settings file (next to the account profiles). */
  file: string;
  home?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /**
   * The Claude login (claudeAiOauth) of the default login (folder undefined) or an account
   * folder; on macOS it is in the keychain (DefaultLogin.claudeCredentials). Default: the file.
   */
  claudeCredentials?: (folder?: string) => unknown;
  /**
   * Renew an account's expired login (DefaultLogin.refresh under its lock); without it an
   * expired login shows its last values until its CLI is used.
   */
  refresh?: (provider: Provider, id: string) => Promise<string>;
}
type RenewResult = 'refreshed' | 'current' | 'none' | 'skipped' | 'expired' | 'failed';
/** The person of an account, and that person's login: signing in again changes the second. */
const person = (now: { email?: string; account?: string }) =>
  JSON.stringify([now.email, now.account]);
const loginOf = (now: { email?: string; account?: string; token?: string }) =>
  JSON.stringify([now.email, now.account, now.token]);
const known = (now: { email?: string; account?: string }) => !!(now.email || now.account);
export class AccountUsageService {
  private options: Required<Omit<Options, 'profiles' | 'file' | 'claudeCredentials' | 'refresh'>> &
    Options;
  private cache = new Map<string, Kept>();
  private people = new Map<string, string>();
  private pending = new Map<string, { login: string; answer: Promise<AccountUsage | undefined> }>();
  private renewing = new Map<string, Promise<RenewResult>>();
  private renewFailed = new Map<string, { result: RenewResult; until: number }>();
  constructor(options: Options) {
    this.options = { home: homedir(), fetch: globalThis.fetch, now: Date.now, ...options };
  }
  settings(): UsageSettings {
    return settingsSchema.parse(readJson(this.options.file) ?? {});
  }
  setSettings(next: Partial<UsageSettings>) {
    const value = settingsSchema.parse({ ...this.settings(), ...next });
    const temporary = this.options.file + '.' + randomUUID() + '.tmp';
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    renameSync(temporary, this.options.file);
    return value;
  }
  /** The CLI folder of an account (the active one is in the user's own ~/.claude / ~/.codex). */
  private folder(provider: Provider, id: string) {
    return (
      this.options.profiles.directory(provider, id) ??
      join(this.options.home, provider === 'claude-cli' ? '.claude' : '.codex')
    );
  }
  /** A keychain that cannot be read (locked) shows the account as signed out, not an error. */
  private readCredentials(folder?: string) {
    try {
      return this.options.claudeCredentials!(folder);
    } catch {
      return undefined;
    }
  }
  /** Who is signed in, from the CLI's own files (no network). */
  private identity(provider: Provider, id: string) {
    const relocated = this.options.profiles.directory(provider, id) !== undefined;
    const folder = this.folder(provider, id);
    if (provider === 'claude-cli') {
      const directory = relocated ? folder : undefined;
      const credentials = z
        .object({
          accessToken: z.string(),
          expiresAt: z.number().optional(),
          // When the login itself ends (refreshing does not move it): sign in again by then.
          refreshTokenExpiresAt: z.number().optional(),
          subscriptionType: z.string().optional(),
        })
        .passthrough()
        .safeParse(
          this.options.claudeCredentials
            ? this.readCredentials(directory)
            : z
                .object({ claudeAiOauth: z.unknown() })
                .passthrough()
                .safeParse(readJson(join(folder, '.credentials.json'))).data?.claudeAiOauth,
        ).data;
      // Claude keeps account details next to its folder by default, inside it when relocated.
      const account = z
        .object({ oauthAccount: z.object({ emailAddress: z.string() }).passthrough() })
        .passthrough()
        .safeParse(
          readJson(
            relocated ? join(folder, '.claude.json') : join(this.options.home, '.claude.json'),
          ),
        ).data?.oauthAccount;
      return {
        token: credentials?.accessToken,
        expiresAt: credentials?.expiresAt,
        loginEndsAt: credentials?.refreshTokenExpiresAt,
        email: account?.emailAddress,
        plan: credentials?.subscriptionType,
      };
    }
    const tokens = z
      .object({
        tokens: z
          .object({ access_token: z.string(), account_id: z.string(), id_token: z.string() })
          .passthrough(),
      })
      .passthrough()
      .safeParse(readJson(join(folder, 'auth.json'))).data?.tokens;
    const claims = jwtPayload(tokens?.id_token);
    const access = jwtPayload(tokens?.access_token);
    return {
      token: tokens?.access_token,
      account: tokens?.account_id,
      expiresAt: typeof access?.exp === 'number' ? access.exp * 1000 : undefined,
      email: typeof claims?.email === 'string' ? claims.email : undefined,
      plan: claims?.['https://api.openai.com/auth']?.chatgpt_plan_type,
    };
  }
  private key(provider: Provider, id: string) {
    return provider + ':' + id;
  }
  /**
   * Current usage of one account; network only when lookup is on and the cache is stale. The answer
   * is of whoever is signed in when it is given, also when that changed on the way.
   */
  async get(provider: Provider, id: string, force = false): Promise<AccountUsage> {
    const key = this.key(provider, id);
    let identity = this.identity(provider, id);
    // Somebody else signed in: the numbers so far are not theirs. A file that cannot be read just
    // now names nobody, and that is not somebody else.
    if (known(identity)) {
      if (this.people.get(key) !== person(identity)) this.cache.delete(key);
      this.people.set(key, person(identity));
    }
    const cached = this.cache.get(key);
    const base = {
      provider,
      id,
      signedIn: !!identity.token,
      email: identity.email,
      plan: identity.plan,
      ...('loginEndsAt' in identity && identity.loginEndsAt
        ? { loginEndsAt: new Date(identity.loginEndsAt).toISOString() }
        : {}),
    };
    if (!identity.token)
      return this.store(key, { ...base, limitReached: false, state: 'signed-out' });
    // Either way: numbers from before the clock was put back are old, not from the future.
    const age = cached?.fetchedAt ? Math.abs(this.options.now() - cached.fetchedAt) : Infinity;
    const wait = Math.max(cached?.waitMs ?? 0, force ? FORCED_INTERVAL_MS : MIN_INTERVAL_MS);
    if (cached && age < wait) return visible({ ...cached, ...base });
    // An account not used for a while has an expired token: renew it as its CLI would.
    if (identity.expiresAt && identity.expiresAt < this.options.now()) {
      const renewed = await this.renew(provider, id);
      const now = this.identity(provider, id);
      if (known(now) && person(now) !== person(identity)) return this.get(provider, id, force);
      if (renewed === 'refreshed') identity = now;
      if (!identity.expiresAt || identity.expiresAt < this.options.now())
        return this.store(key, {
          ...(cached ?? {}),
          ...base,
          limitReached: cached?.limitReached ?? false,
          state: 'token-expired',
          ...(renewed === 'expired' ? { error: 'LOGIN_EXPIRED' } : {}),
        });
    }
    const login = loginOf(identity);
    let running = this.pending.get(key);
    if (running?.login !== login) {
      const keep = (value: Kept) =>
        loginOf(this.identity(provider, id)) === login ? this.store(key, value) : undefined;
      const answer = this.fetchUsage(provider, identity)
        .then((usage) => {
          const before = cached?.resetCredits;
          const isSame = before?.count === usage.resetCredits?.count;
          const row = keep({
            ...base,
            ...usage,
            // The date so far stands until the next answer about it.
            resetCredits: isSame ? before : usage.resetCredits,
            resetsWaitUntil: cached?.resetsWaitUntil,
            state: 'ok' as const,
            fetchedAt: this.options.now(),
          });
          // Nobody waits for it, and what goes wrong there changes nothing here.
          if (row?.resetCredits && this.options.now() >= (cached?.resetsWaitUntil ?? 0))
            void this.readResetDate(provider, id, identity).catch(() => {});
          return row;
        })
        .catch((error: Error) =>
          keep({
            ...(cached ?? {}),
            ...base,
            limitReached: cached?.limitReached ?? false,
            state: 'error' as const,
            error: error.message,
            fetchedAt: this.options.now(),
            waitMs: error instanceof AskedTooOften ? error.waitMs : undefined,
          }),
        )
        .finally(() => {
          if (this.pending.get(key)?.login === login) this.pending.delete(key);
        });
      running = { login, answer };
      this.pending.set(key, running);
    }
    return (await running.answer) ?? this.get(provider, id, force);
  }
  /**
   * Renew an expired login once at a time per account; after a failure wait 15 minutes, after the
   * provider refused the login (sign in again) an hour, so a dead login is not hammered.
   */
  private async renew(provider: Provider, id: string) {
    if (!this.options.refresh) return 'skipped';
    const key = this.key(provider, id);
    const failed = this.renewFailed.get(key);
    if (failed && this.options.now() < failed.until) return failed.result;
    let running = this.renewing.get(key);
    if (!running) {
      running = this.options
        .refresh(provider, id)
        .then((result) => result as RenewResult)
        .catch((error: Error) =>
          error instanceof LoginExpired ? ('expired' as const) : ('failed' as const),
        )
        .then((result) => {
          if (result === 'expired' || result === 'failed')
            this.renewFailed.set(key, {
              result,
              until: this.options.now() + (result === 'expired' ? 3600_000 : 900_000),
            });
          else this.renewFailed.delete(key);
          return result;
        })
        .finally(() => this.renewing.delete(key));
      this.renewing.set(key, running);
    }
    return running;
  }
  private store(key: string, value: Kept) {
    this.cache.set(key, value);
    return visible(value);
  }
  /** When the first of the saved resets ends, for the numbers kept of that login. */
  private async readResetDate(
    provider: Provider,
    id: string,
    identity: ReturnType<AccountUsageService['identity']>,
  ) {
    let expiresAt: string | undefined;
    let resetsWaitUntil: number | undefined;
    try {
      const body = z
        .object({
          credits: z.array(z.object({ status: z.string(), expires_at: z.string().nullish() })),
        })
        .parse(await this.askCodex(CODEX_RESETS, identity));
      const now = this.options.now();
      [expiresAt] = body.credits
        .filter((credit) => credit.status === 'available')
        .map((credit) => iso(credit.expires_at))
        .filter((date) => date !== null)
        .filter((date) => Date.parse(date) > now)
        .sort();
    } catch (error) {
      if (error instanceof AskedTooOften) resetsWaitUntil = this.options.now() + error.waitMs;
    }
    const key = this.key(provider, id);
    const kept = this.cache.get(key);
    if (kept?.resetCredits && loginOf(this.identity(provider, id)) === loginOf(identity))
      this.store(key, {
        ...kept,
        resetCredits: { count: kept.resetCredits.count, expiresAt },
        resetsWaitUntil,
      });
  }
  private async askCodex(
    address: string,
    identity: ReturnType<AccountUsageService['identity']>,
  ): Promise<unknown> {
    const response = await this.options.fetch(address, {
      headers: {
        Authorization: 'Bearer ' + identity.token,
        'ChatGPT-Account-Id': String(identity.account ?? ''),
        'User-Agent': 'codex_cli_rs',
      },
      signal: AbortSignal.timeout(10_000),
    });
    return this.body(response);
  }
  /** The body of a service's answer. */
  private async body(response: Response) {
    if (response.status === 429)
      throw new AskedTooOften(response.headers.get('retry-after') ?? '', this.options.now());
    if (!response.ok) throw Error('HTTP_' + response.status);
    return response.json();
  }
  private async fetchUsage(
    provider: Provider,
    identity: ReturnType<AccountUsageService['identity']>,
  ): Promise<
    Pick<
      AccountUsage,
      | 'session'
      | 'weekly'
      | 'models'
      | 'resetCredits'
      | 'limitReached'
      | 'checkedAt'
      | 'email'
      | 'plan'
    >
  > {
    const checkedAt = new Date(this.options.now()).toISOString();
    if (provider === 'claude-cli') {
      const response = await this.options.fetch(CLAUDE_USAGE, {
        headers: {
          Authorization: 'Bearer ' + identity.token,
          'anthropic-beta': 'oauth-2025-04-20',
        },
        signal: AbortSignal.timeout(10_000),
      });
      const window = z
        .object({ utilization: z.number(), resets_at: z.string().nullish() })
        .nullish();
      const body = z
        .object({ five_hour: window, seven_day: window, limits: z.unknown().optional() })
        .passthrough()
        .parse(await this.body(response));
      const view = (value: z.infer<typeof window>) =>
        value ? { percent: value.utilization, resetsAt: iso(value.resets_at) } : undefined;
      const session = view(body.five_hour),
        weekly = view(body.seven_day);
      // Per-model weekly limits (e.g. Fable) come only in the newer `limits` list, each with the
      // model's display name; entries of any other shape are skipped.
      const limit = z.object({
        percent: z.number(),
        resets_at: z.union([z.string(), z.number()]).nullish(),
        scope: z.object({ model: z.object({ display_name: z.string().min(1).max(40) }) }),
      });
      const models = (Array.isArray(body.limits) ? body.limits : [])
        .map((entry) => limit.safeParse(entry).data)
        .filter((entry) => !!entry)
        .slice(0, 8)
        .map((entry) => ({
          name: entry.scope.model.display_name,
          percent: entry.percent,
          resetsAt: iso(entry.resets_at),
        }));
      return {
        session,
        weekly,
        ...(models.length ? { models } : {}),
        limitReached: [session, weekly].some((w) => (w?.percent ?? 0) >= 100),
        checkedAt,
      };
    }
    const window = z
      .object({
        used_percent: z.number(),
        limit_window_seconds: z.number().optional(),
        reset_at: z.number().nullish(),
      })
      .nullish();
    const body = z
      .object({
        email: z.string().optional(),
        plan_type: z.string().optional(),
        rate_limit: z
          .object({
            limit_reached: z.boolean().optional(),
            primary_window: window,
            secondary_window: window,
          })
          .nullish(),
        // Of another form it is not known, and no reason to lose the usage.
        rate_limit_reset_credits: z
          .object({ available_count: z.number().int().positive() })
          .optional()
          .catch(undefined),
      })
      .passthrough()
      .parse(await this.askCodex(CODEX_USAGE, identity));
    const windows = [body.rate_limit?.primary_window, body.rate_limit?.secondary_window].filter(
      (value): value is NonNullable<z.infer<typeof window>> => !!value,
    );
    const view = (value?: z.infer<typeof window>) =>
      value
        ? {
            percent: value.used_percent,
            resetsAt: iso(value.reset_at),
            ...(value.limit_window_seconds ? { windowSeconds: value.limit_window_seconds } : {}),
          }
        : undefined;
    // Codex reports one or two windows; the one of a week or longer is the weekly limit.
    const weekly = windows.find((w) => (w.limit_window_seconds ?? 0) >= 6 * 86400);
    const session = windows.find((w) => w !== weekly);
    const count = body.rate_limit_reset_credits?.available_count;
    return {
      session: view(session),
      weekly: view(weekly),
      resetCredits: count ? { count } : undefined,
      limitReached: !!body.rate_limit?.limit_reached,
      checkedAt,
      email: body.email ?? identity.email,
      plan: body.plan_type ?? identity.plan,
    };
  }
  /** Every account (the CLI's own login plus added ones) of both services. */
  async all(force = false) {
    const data = this.options.profiles.list();
    const rows: AccountUsage[] = [];
    for (const provider of ['claude-cli', 'codex-cli'] as const)
      for (const id of accountIds(data, provider)) rows.push(await this.get(provider, id, force));
    return rows;
  }
  /** What was read last of a service's accounts, old or not. Asks nobody. */
  cached(provider: Provider) {
    return accountIds(this.options.profiles.list(), provider)
      .map((id): AccountUsage | undefined => this.cache.get(this.key(provider, id)))
      .filter((usage) => usage !== undefined);
  }
  /**
   * The account to use: the current one unless it is signed out, limited or at the threshold;
   * then the account of the same service with the most headroom, among those with room (hasRoom).
   * `limited`: the current one cannot be used at all.
   */
  async choose(provider: Provider, current: string) {
    const settings = this.settings();
    if (!settings.autoSwitch) return { id: current, switched: false };
    const now = await this.get(provider, current);
    if (now.signedIn && load(now) < settings.threshold) return { id: current, switched: false };
    const data = this.options.profiles.list();
    const others = await Promise.all(
      accountIds(data, provider)
        .filter((id) => id !== current)
        .map((id) => this.get(provider, id)),
    );
    const best = others
      .filter((usage) => hasRoom(usage, settings.threshold, this.options.now()))
      .sort((a, b) => load(a) - load(b))[0];
    if (!best) return { id: current, switched: false };
    return {
      id: best.id,
      switched: true,
      from: current,
      limited: !now.signedIn || load(now) >= 100,
    };
  }
}
