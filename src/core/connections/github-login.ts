import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { DomainError } from '../errors.ts';
import { GitSettings, readAccount } from './git-settings.ts';
import {
  ServiceLogin,
  type Launch,
  type ServiceDefinition,
  type ServiceStatus,
} from './service-login.ts';

// GitHub 연결 (SPEC 8.6, ADR-027): starts the GitHub CLI's own browser sign-in and shows its
// state. gh asks GitHub for the token and keeps it in its own credential store; this module
// never reads, stores, logs or returns it. Of gh's output it keeps only the one-time code (in
// memory, while the sign-in runs) and, from `gh auth status --json`, the login and its state.
// Not the 키 store (secret-store.ts), not the setup wizard, no account module. It runs through
// the shared connection of service-login.ts, as Cloudflare and Vercel do (SPEC 8.7).

export type GitHubStatus = ServiceStatus;
export interface GitHubLoginOptions {
  /** Tests: the gh to run (a `.mjs` runs through Node); null: gh is missing. */
  gh?: string | null;
  /** The sign-in's limit; a device code expires in 15 minutes. */
  timeoutMs?: number;
  /** Tests: the git to run (a `.mjs` runs through Node); null: git is missing. */
  git?: string | null;
}

const HOST = 'github.com';
// Variables that make gh use a token of the environment instead of its own login.
const DROPPED = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GH_HOST',
];
const CODE = /\b[0-9A-Z]{4}-[0-9A-Z]{4}\b/;
const TOO_OLD = /unknown flag/i;

function onPath(name: string) {
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    const file = folder && join(folder, name);
    if (file && existsSync(file)) return file;
  }
  return undefined;
}

/** gh, where the setup wizard installs it (SPEC 3.3, 3.12), then PATH; undefined when missing. */
export function ghExecutable() {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return (
      [
        join(process.env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI', 'gh.exe'),
        join(local, 'Programs', 'GitHub CLI', 'gh.exe'),
      ].find((file) => existsSync(file)) || onPath('gh.exe')
    );
  }
  return (
    [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
      .map((folder) => join(folder, 'gh'))
      .find((file) => existsSync(file)) || onPath('gh')
  );
}

/** The environment gh runs with: the engine's, without token variables, never prompting. */
export function ghEnvironment(source: NodeJS.ProcessEnv = process.env) {
  const env = { ...source };
  for (const key of Object.keys(env)) if (DROPPED.includes(key.toUpperCase())) delete env[key];
  return {
    ...env,
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_SPINNER_DISABLED: '1',
    NO_COLOR: '1',
  };
}

const statusJson = z.object({
  hosts: z.record(
    z.string(),
    z.array(
      z.object({ state: z.string(), active: z.boolean(), login: z.string().max(100) }).loose(),
    ),
  ),
});

/** What `gh auth status --json hosts` says, reduced to the active github.com login and state. */
export function readStatus(code: number | null, out: string, err: string): GitHubStatus {
  if (TOO_OLD.test(err)) return { state: 'unknown', reason: 'GH_TOO_OLD' };
  let parsed;
  try {
    parsed = statusJson.parse(JSON.parse(out));
  } catch {
    return { state: 'unknown', reason: 'GITHUB_STATUS_FAILED' };
  }
  // gh answers 0 with --json whatever the login's state; anything else is a failure of gh.
  if (code !== 0) return { state: 'unknown', reason: 'GITHUB_STATUS_FAILED' };
  const entry = parsed.hosts[HOST]?.find((item) => item.active);
  if (!entry) return { state: 'disconnected' };
  const login = /^[A-Za-z0-9-]{1,39}$/.test(entry.login) ? entry.login : undefined;
  if (!login) return { state: 'unknown', reason: 'GITHUB_STATUS_FAILED' };
  if (entry.state === 'success') return { state: 'connected', login };
  if (entry.state === 'error') return { state: 'expired', login };
  return { state: 'unknown', login, reason: 'GITHUB_STATUS_FAILED' };
}

/** GitHub 연결 as a definition of the shared connection (SPEC 8.6, ADR-027). */
export function githubService(): ServiceDefinition {
  return {
    codes: {
      unavailable: 'GH_UNAVAILABLE',
      busy: 'GITHUB_BUSY',
      notConnected: 'GITHUB_NOT_CONNECTED',
      loginFailed: 'GITHUB_LOGIN_FAILED',
      loginTimeout: 'GITHUB_LOGIN_TIMEOUT',
      logoutFailed: 'GITHUB_LOGOUT_FAILED',
      statusFailed: 'GITHUB_STATUS_FAILED',
    },
    find: () => {
      const file = ghExecutable();
      return file ? { file, args: [] } : undefined;
    },
    environment: () => ghEnvironment(),
    status: {
      args: ['auth', 'status', '--json', 'hosts', '--hostname', HOST],
      timeoutMs: 10_000,
      read: readStatus,
    },
    login: {
      args: [
        'auth',
        'login',
        '--web',
        '--hostname',
        HOST,
        '--git-protocol',
        'https',
        '--skip-ssh-key',
        '--clipboard',
      ],
      // A device code expires in 15 minutes.
      limitMs: 15 * 60_000,
      showLimit: true,
      // Only the code, and whether gh copied it, are taken.
      read: (seen, job) => {
        const line = seen.split(/\r?\n/).find((text) => /code/i.test(text) && CODE.test(text));
        if (line && !job.code) {
          job.code = line.match(CODE)![0];
          job.copied = /copied to clipboard/i.test(line);
        }
      },
      failure: (seen) => (TOO_OLD.test(seen) ? 'GH_TOO_OLD' : undefined),
      judgeByState: false,
    },
    // Without a terminal gh skips git's credential setup; it is idempotent, and a failure leaves
    // the sign-in itself in place.
    afterLogin: { args: ['auth', 'setup-git', '--hostname', HOST], timeoutMs: 20_000 },
    logout: {
      args: (login) => ['auth', 'logout', '--hostname', HOST, '--user', login ?? ''],
      needsLogin: true,
    },
  };
}

export class GitHubLogin extends ServiceLogin {
  private readonly git: GitSettings;
  constructor(options: GitHubLoginOptions = {}) {
    super(githubService(), { program: options.gh, timeoutMs: options.timeoutMs });
    this.git = new GitSettings({ git: options.git });
  }

  /** The account's id, login and name, asked of gh; the token stays with gh. */
  private async account(launch: Launch) {
    const { code, out } = await this.run(
      launch,
      ['api', 'user', '--hostname', HOST, '--jq', '{id,login,name}'],
      15_000,
    );
    return readAccount(code, out);
  }

  /** After a sign-in: git's name, e-mail and long paths (SPEC 8.6); a failure is ignored. */
  protected override async afterConnected(launch: Launch) {
    try {
      await this.git.fill(() => this.account(launch));
    } catch {
      // Like setup-git: the sign-in itself stays done, and the page offers the button.
    }
  }

  /** The state, with `git: 'incomplete'` for a connected PC whose git settings are missing. */
  override async status(): Promise<ServiceStatus> {
    const status = await super.status();
    if (status.state !== 'connected' || this.running() || this.loggingOut) return status;
    return (await this.git.incomplete().catch(() => false))
      ? { ...status, git: 'incomplete' }
      : status;
  }

  /** git 설정 채우기: fills the missing git settings of a connected PC (SPEC 8.6). */
  async fillGit(): Promise<ServiceStatus> {
    const launch = this.launch();
    if (!launch) throw new DomainError('GH_UNAVAILABLE');
    if (this.running() || this.loggingOut) throw new DomainError('GITHUB_BUSY');
    const now = await super.status();
    if (now.state !== 'connected') throw new DomainError('GITHUB_NOT_CONNECTED');
    await this.git.fill(() => this.account(launch));
    return this.status();
  }
}
