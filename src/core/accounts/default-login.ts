import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DomainError } from '../errors.ts';
import { jwtPayload } from './account-usage.ts';
import { claudeKeychainService, macKeychain, type Keychain } from './keychain.ts';
import { expiresAt, refreshClaude, refreshCodex } from './token-refresh.ts';
import type { Provider } from '../providers.ts';

// The default login is what a plain `claude` / `codex` (terminal, VS Code) uses: ~/.claude and
// ~/.codex. Choosing an account moves its login there. Refresh tokens rotate, so one login may
// live in only one place at a time: a switch first puts the installed login (maybe refreshed
// since) back in its owner's folder, then installs the chosen one. Only the login entries (and
// what the CLI caches about that account) move; settings, history and other keys stay.

/**
 * One piece of a login: a whole JSON file, some keys of a JSON file shared with other settings,
 * or (macOS) some keys of Claude Code's keychain item, which holds what .credentials.json holds
 * elsewhere.
 */
interface Part {
  store: 'file' | 'keychain';
  /** Where the default login keeps it (files). */
  home?: (home: string) => string;
  /** Its file name inside an account folder (CLAUDE_CONFIG_DIR / CODEX_HOME). */
  name: string;
  keys?: string[];
}
/**
 * The signed-in account and what Claude caches about that account or its organization (usage,
 * models, plan and privacy settings); left behind, another account would show them until refetched.
 */
const CLAUDE_ACCOUNT = [
  'oauthAccount',
  'cachedUsageUtilization',
  'cachedExtraUsageDisabledReason',
  'passesEligibilityCache',
  'modelAccessCache',
  'orgModelDefaultCache',
  'additionalModelOptionsCache',
  'additionalModelOptionsAnsweredAt',
  'additionalModelCostsCache',
  'penguinModeOrgEnabled',
  'groveConfigCache',
  'metricsStatusCache',
  'githubWebConnectionStatusCache',
  'cachedArtifactRoster',
];
const CLAUDE_CREDENTIALS: Part = {
  store: 'file',
  home: (home) => join(home, '.claude', '.credentials.json'),
  name: '.credentials.json',
  keys: ['claudeAiOauth'],
};
// Claude keeps the signed-in account next to its folder by default, inside it when relocated.
const CLAUDE_CONFIG: Part = {
  store: 'file',
  home: (home) => join(home, '.claude.json'),
  name: '.claude.json',
  keys: CLAUDE_ACCOUNT,
};
function partsOf(provider: Provider, platform: NodeJS.Platform): Part[] {
  if (provider === 'codex-cli')
    return [
      { store: 'file', home: (home) => join(home, '.codex', 'auth.json'), name: 'auth.json' },
    ];
  // macOS: the keychain item first; the file too, which Claude Code uses when the keychain is not.
  return platform === 'darwin'
    ? [
        { store: 'keychain', name: 'keychain', keys: ['claudeAiOauth'] },
        CLAUDE_CREDENTIALS,
        CLAUDE_CONFIG,
      ]
    : [CLAUDE_CREDENTIALS, CLAUDE_CONFIG];
}
/**
 * Claude Code's own advisory locks (npm proper-lockfile: a directory whose creation is the mutex,
 * touched every 5 s while held). Its token refresh takes the first two (stale after 60 s), its
 * ~/.claude.json writes the third (10 s). Holding them while swapping keeps a running Claude Code
 * from saving a refreshed old-account token over the new login: under the lock it re-reads the
 * file, finds the new login and stops, and it uses the new account from its next message (on
 * macOS within about 30 s, as it caches keychain reads).
 * Codex needs none: before a refresh it re-reads auth.json and gives up when the account changed
 * (a running Codex keeps its account until restarted).
 */
function claudeLocks(configHome: string, configFile: string) {
  return [
    { path: join(configHome, '.oauth_refresh.lock'), stale: 60_000 },
    { path: configHome + '.lock', stale: 60_000 },
    { path: configFile + '.lock', stale: 10_000, config: true },
  ];
}

const fail = (code: string): never => {
  throw new DomainError(code);
};
const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const parse = (text: string) => {
  try {
    return record(JSON.parse(text)) ?? fail('DEFAULT_LOGIN_UNREADABLE');
  } catch (error) {
    if (error instanceof DomainError) throw error;
    return fail('DEFAULT_LOGIN_UNREADABLE');
  }
};

/** Where one part of one login is: a file, or a keychain item. */
type Place = { file: string } | { service: string };

/**
 * Windows refuses to replace a file that another program has open, often for a moment only: a virus
 * scanner, or `icacls` at the app's start (ADR-043). Tried again for about a second; waiting here
 * keeps a switch one step.
 */
function replace(temporary: string, file: string) {
  for (let left = 20; ; left--)
    try {
      return renameSync(temporary, file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(code) || !left)
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
}

class Store {
  private keychain: () => Keychain;
  constructor(keychain: () => Keychain) {
    this.keychain = keychain;
  }
  private load(place: Place): Record<string, unknown> | undefined {
    if ('service' in place) {
      const text = this.keychain().get(place.service);
      return text === undefined ? undefined : parse(text);
    }
    const file = place.file;
    if (!existsSync(file)) return undefined;
    if (lstatSync(file).isSymbolicLink() || lstatSync(file).size > 16 * 1024 * 1024)
      fail('DEFAULT_LOGIN_UNREADABLE');
    return parse(readFileSync(file, 'utf8'));
  }
  read(part: Part, place: Place) {
    const data = this.load(place);
    if (!part.keys || !data) return data;
    return Object.fromEntries(
      part.keys.filter((key) => key in data).map((key) => [key, data[key]]),
    );
  }
  /** Write one part, keeping every other key of a shared place; a missing key or place is removed. */
  write(part: Part, place: Place, value: Record<string, unknown> | undefined) {
    let next = value;
    if (part.keys) {
      const data = { ...this.load(place) };
      for (const key of part.keys)
        if (value && key in value) data[key] = value[key];
        else delete data[key];
      next = data;
    }
    if ('service' in place) {
      // An item left with nothing (no login) is removed, as a logged-out Claude Code leaves it.
      if (next === undefined || !Object.keys(next).length) this.keychain().delete(place.service);
      else this.keychain().set(place.service, JSON.stringify(next));
      return;
    }
    const file = place.file;
    if (next === undefined) {
      if (existsSync(file)) unlinkSync(file);
      return;
    }
    // Nothing to keep and no file yet: do not create an empty one.
    if (!Object.keys(next).length && !existsSync(file)) return;
    mkdirSync(dirname(file), { recursive: true });
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
      replace(temporary, file);
    } catch {
      if (existsSync(temporary)) unlinkSync(temporary);
      fail('DEFAULT_LOGIN_LOCKED');
    }
  }
}

/** Which account a login belongs to, when its files say so. */
function owner(provider: Provider, parts: Part[], values: unknown[]) {
  if (provider === 'codex-cli') {
    const id = record(record(values[0])?.tokens)?.account_id;
    return typeof id === 'string' ? id : undefined;
  }
  const account = record(record(values[parts.indexOf(CLAUDE_CONFIG)])?.oauthAccount);
  const id = account?.accountUuid ?? account?.emailAddress;
  return typeof id === 'string' ? id : undefined;
}

/** A Codex account_id is a whole workspace; the id token says which of its members signed in. */
function member(values: unknown[]) {
  const token = record(record(values[0])?.tokens)?.id_token;
  if (typeof token !== 'string') return undefined;
  const auth = record(jwtPayload(token)?.['https://api.openai.com/auth']);
  const id = auth?.chatgpt_user_id ?? auth?.user_id;
  return typeof id === 'string' ? id : undefined;
}

const differ = (a?: string, b?: string) => !!a && !!b && a !== b;

interface Options {
  /** Where the app keeps its data: the first original login and set-aside logins go here. */
  root: string;
  home?: string;
  now?: () => number;
  /** How long to wait for a lock Claude Code holds (it holds one for a network round trip). */
  lockWaitMs?: number;
  platform?: NodeJS.Platform;
  keychain?: Keychain;
}
export class DefaultLogin {
  private options: Required<Omit<Options, 'keychain'>> & Pick<Options, 'keychain'>;
  private store: Store;
  private queue = new Map<Provider, Promise<unknown>>();
  /** The renewal of each service from its request until its answer is saved; see close(). */
  private saving = new Map<Provider, Promise<void>>();
  private closing = false;
  constructor(options: Options) {
    this.options = {
      home: homedir(),
      now: Date.now,
      lockWaitMs: 9000,
      platform: process.platform,
      ...options,
    };
    let keychain = this.options.keychain;
    this.store = new Store(() => (keychain ??= macKeychain()));
  }
  /** Where a part of the default login (folder undefined) or of an account folder is. */
  private place(part: Part, folder?: string): Place {
    if (part.store === 'keychain') return { service: claudeKeychainService(folder) };
    return { file: folder === undefined ? part.home!(this.options.home) : join(folder, part.name) };
  }
  /** Refuse a switch that cannot be done with files. */
  assertReady(provider: Provider) {
    if (provider === 'codex-cli') {
      const config = join(this.options.home, '.codex', 'config.toml');
      const store = existsSync(config)
        ? readFileSync(config, 'utf8').match(
            /^\s*cli_auth_credentials_store\s*=\s*["']([a-z]+)["']/m,
          )?.[1]
        : undefined;
      if (store && store !== 'file') fail('CODEX_KEYRING');
    }
  }
  /** Take the CLI's own locks for a swap (Claude Code only); call the result to release them. */
  /**
   * Take the CLI's own locks (Claude Code only) for the default login, or for an account folder
   * used as CLAUDE_CONFIG_DIR; `credentialsOnly` skips the settings-file lock (held across a
   * network round trip it would hold up Claude Code's own saves). Call the result to release.
   */
  async lock(provider: Provider, folder?: string, credentialsOnly = false) {
    const held: string[] = [];
    let touch: ReturnType<typeof setInterval> | undefined;
    const release = () => {
      clearInterval(touch);
      for (const folder of held.reverse())
        try {
          rmdirSync(folder);
        } catch {
          /* Already gone. */
        }
    };
    if (provider !== 'claude-cli') return release;
    const { home } = this.options;
    const locks =
      folder === undefined
        ? claudeLocks(join(home, '.claude'), join(home, '.claude.json'))
        : claudeLocks(folder, join(folder, '.claude.json'));
    try {
      for (const lock of locks.filter((l) => !(credentialsOnly && l.config)))
        held.push(await this.acquire(lock.path, lock.stale));
    } catch (error) {
      release();
      throw error;
    }
    // Live holders keep their lock fresh so it is never taken as stale.
    touch = setInterval(() => {
      const now = new Date();
      for (const folder of held)
        try {
          utimesSync(folder, now, now);
        } catch {
          /* Released. */
        }
    }, 3000);
    return release;
  }
  private async acquire(folder: string, stale: number) {
    mkdirSync(dirname(folder), { recursive: true });
    const deadline = Date.now() + this.options.lockWaitMs;
    for (;;) {
      try {
        mkdirSync(folder);
        return folder;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      // Checked on every path, so a lock that cannot be read or removed never spins forever.
      if (Date.now() > deadline) fail('CLI_LOCK_TIMEOUT');
      try {
        // Left behind by a process that ended while holding it.
        if (Date.now() - statSync(folder).mtimeMs > stale) {
          rmdirSync(folder);
          continue;
        }
      } catch {
        /* Released meanwhile, or not removable: try again after the pause. */
      }
      await new Promise((resolve) => setTimeout(resolve, 150 + Math.random() * 250));
    }
  }
  /**
   * Run one switch or refresh of a service at a time: a switch reads a login and moves it, so a
   * refresh saving new tokens in between would be lost and the moved copy no longer work.
   */
  exclusive<T>(provider: Provider, task: () => Promise<T>): Promise<T> {
    const previous = this.queue.get(provider) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.queue.set(
      provider,
      next.catch(() => undefined),
    );
    return next;
  }
  /**
   * Renew the expired login of the default login (folder undefined) or an account folder and save
   * the new tokens where the old ones were. Call inside exclusive(). Claude: under its locks, read
   * again after taking them, so a Claude Code that refreshed meanwhile is not repeated.
   */
  async refresh(
    provider: Provider,
    folder: string | undefined,
    fetcher: typeof fetch,
  ): Promise<'refreshed' | 'current' | 'none' | 'skipped'> {
    const release = await this.lock(provider, folder, true);
    let saved = () => {};
    this.saving.set(provider, new Promise((resolve) => (saved = resolve)));
    try {
      if (this.closing) return 'skipped';
      const parts = partsOf(provider, this.options.platform).filter((part) =>
        provider === 'codex-cli' ? true : part.keys?.[0] === 'claudeAiOauth',
      );
      // Where the login is now (macOS: the keychain first), and what it holds.
      let found: { part: Part; value: Record<string, unknown> } | undefined;
      for (const part of parts) {
        const data = this.store.read(part, this.place(part, folder));
        const value =
          provider === 'codex-cli' ? data : (data?.claudeAiOauth as Record<string, unknown>);
        if (value && typeof value === 'object') {
          found = { part, value };
          break;
        }
      }
      if (!found) return 'none';
      const now = this.options.now();
      const expires = expiresAt(found.value);
      if (expires === undefined || expires > now + 60_000) return 'current';
      const next =
        provider === 'codex-cli'
          ? await refreshCodex(found.value, fetcher, now)
          : await refreshClaude(found.value, fetcher, now);
      const save = provider === 'codex-cli' ? next : { claudeAiOauth: next };
      try {
        this.store.write(found.part, this.place(found.part, folder), save);
      } catch (error) {
        // The old refresh token no longer works: keep the new login where it can be restored.
        const rescue = join(
          this.options.root,
          `refresh-rescue-${provider}-${this.options.now()}.json`,
        );
        writeFileSync(rescue, JSON.stringify({ folder: folder ?? 'default', login: save }), {
          mode: 0o600,
        });
        throw error;
      }
      return 'refreshed';
    } finally {
      release();
      saved();
    }
  }
  /**
   * Quitting: send no more renewals, and wait for the answer of one already sent (8 s at most, see
   * token-refresh.ts). Its old refresh token no longer works, so the process must not end before.
   */
  async close() {
    this.closing = true;
    await Promise.all(this.saving.values());
  }
  /**
   * The Claude login (claudeAiOauth) of the default login (folder undefined) or an account
   * folder: from the keychain on macOS, else (or when the keychain has none) .credentials.json.
   */
  claudeCredentials(folder?: string) {
    for (const part of partsOf('claude-cli', this.options.platform).filter(
      (p) => p.keys?.[0] === 'claudeAiOauth',
    )) {
      const value = this.store.read(part, this.place(part, folder))?.claudeAiOauth;
      if (value !== undefined) return value;
    }
    return undefined;
  }
  /**
   * The account in use signed in again in the app: its folder still names who it was at the last
   * swap. Note the new login there, or the next swap takes it for one made outside the app.
   */
  adopt(provider: Provider, folder: string) {
    const parts = partsOf(provider, this.options.platform);
    const read = (from?: string) =>
      parts.map((part) => this.store.read(part, this.place(part, from)));
    if (!owner(provider, parts, read(folder))) return;
    const installed = read();
    // The name is the last part and goes first: if a token cannot be written after it, the next
    // swap still knows the owner and writes the whole login; the other way round it would not.
    for (let i = parts.length - 1; i >= 0; i--)
      this.store.write(parts[i], this.place(parts[i], folder), installed[i]);
  }
  /**
   * Put the installed login back in `from` (its owner's folder); call the result to install the
   * one in `to` over it. When that fails the installed login goes back in place, and then `undo`
   * is called. Account folders use the CLI's own layout, so the CLI can still use and refresh them.
   */
  swap(provider: Provider, from: string, to: string): (undo: () => void) => void {
    const parts = partsOf(provider, this.options.platform);
    const { root } = this.options;
    const read = (folder?: string) =>
      parts.map((part) => this.store.read(part, this.place(part, folder)));
    const put = (i: number, folder: string | undefined, values: ReturnType<typeof read>) =>
      this.store.write(parts[i], this.place(parts[i], folder), values[i]);
    const write = (folder: string, values: ReturnType<typeof read>) =>
      parts.forEach((_, i) => put(i, folder, values));
    const installed = read();
    const target = read(to);
    // The login found at the very first switch is kept once, untouched, to restore by hand.
    const original = join(root, 'original-' + provider);
    if (!existsSync(original)) {
      mkdirSync(original);
      write(original, installed);
    }
    // Signed in to another account outside the app: set it aside instead of overwriting the owner.
    const before = read(from);
    let keep = from;
    if (
      differ(owner(provider, parts, installed), owner(provider, parts, before)) ||
      differ(member(installed), member(before))
    ) {
      keep = join(root, `set-aside-${provider}-${this.options.now()}`);
      mkdirSync(keep);
    }
    write(keep, installed);
    return (undo) => {
      let i = 0;
      try {
        for (; i < parts.length; i++) put(i, undefined, target);
      } catch (error) {
        // Put back what was replaced; the owner's folder has it too. When even that fails, the new
        // choice stays: the next switch then sets the mixed login aside, not over a whole one.
        try {
          // A file that failed is as it was; a keychain call that failed may have written or not.
          if (parts[i].store === 'file') i--;
          for (; i >= 0; i--)
            try {
              put(i, undefined, installed);
            } catch (again) {
              const there = this.store.read(parts[i], this.place(parts[i]));
              if (!isDeepStrictEqual(there, installed[i])) throw again;
            }
          undo();
        } catch {
          /* Reported as the first failure. */
        }
        throw error;
      }
    };
  }
}
