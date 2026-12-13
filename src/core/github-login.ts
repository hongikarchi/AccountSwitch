import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { killOwnedProcess } from './cli.ts';
import { DomainError } from './errors.ts';

// GitHub 연결 (SPEC 8.6, ADR-027): starts the GitHub CLI's own browser sign-in and shows its
// state. gh asks GitHub for the token and keeps it in its own credential store; this module
// never reads, stores, logs or returns it. Of gh's output it keeps only the one-time code (in
// memory, while the sign-in runs) and, from `gh auth status --json`, the login and its state.
// Not the 키 store (secret-store.ts), not the setup wizard, no account module.

export type GitHubState = 'missing' | 'disconnected' | 'connected' | 'expired' | 'unknown';
export interface GitHubJob {
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  /** The one-time code, only while the sign-in runs. */
  code?: string;
  /** Whether gh says it copied the code to the clipboard. */
  copied?: boolean;
  expiresAt?: string;
  reason?: string;
}
export interface GitHubStatus {
  state: GitHubState;
  login?: string;
  reason?: string;
  job?: GitHubJob;
}
export interface GitHubLoginOptions {
  /** Tests: the gh to run (a `.mjs` runs through Node); null: gh is missing. */
  gh?: string | null;
  /** The sign-in's limit; a device code expires in 15 minutes. */
  timeoutMs?: number;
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

interface Job {
  status: GitHubJob;
  child: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
  stopped?: 'cancelled' | 'GITHUB_LOGIN_TIMEOUT';
  done: Promise<void>;
}

export class GitHubLogin {
  private job?: Job;
  private last: GitHubStatus = { state: 'unknown' };
  private loggingOut = false;
  private readonly options: GitHubLoginOptions;
  constructor(options: GitHubLoginOptions = {}) {
    this.options = options;
  }

  private program() {
    return this.options.gh === undefined ? ghExecutable() : (this.options.gh ?? undefined);
  }

  private spawn(program: string, args: string[]) {
    const viaNode = /\.m?js$/i.test(program);
    return spawn(viaNode ? process.execPath : program, viaNode ? [program, ...args] : args, {
      env: ghEnvironment(),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  /** Runs a short gh command; its output stays here. */
  private run(program: string, args: string[], timeoutMs: number) {
    return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = this.spawn(program, args);
      let out = '';
      let err = '';
      let settled = false;
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, out, err });
      };
      const timer = setTimeout(() => {
        void killOwnedProcess(child).catch(() => false);
        finish(null);
      }, timeoutMs);
      child.stdout?.on('data', (part: Buffer) => {
        if (out.length < 65536) out += part.toString('utf8');
      });
      child.stderr?.on('data', (part: Buffer) => {
        if (err.length < 65536) err += part.toString('utf8');
      });
      child.once('error', () => finish(null));
      child.once('close', (code) => finish(code));
    });
  }

  private running() {
    return this.job?.status.state === 'running';
  }

  private answer(status: GitHubStatus): GitHubStatus {
    return {
      ...status,
      ...(this.job ? { job: { ...this.job.status } } : {}),
    };
  }

  /** Asks gh for the state, unless a sign-in runs (then the last state, with the job). */
  async status(): Promise<GitHubStatus> {
    const program = this.program();
    if (!program) return this.answer({ state: 'missing' });
    if (this.running() || this.loggingOut) return this.answer(this.last);
    const { code, out, err } = await this.run(
      program,
      ['auth', 'status', '--json', 'hosts', '--hostname', HOST],
      10_000,
    );
    const status = readStatus(code, out, err);
    // An unknown state keeps the login last known, so the row does not read as signed out.
    this.last =
      status.state === 'unknown' && !status.login && this.last.login
        ? { ...status, login: this.last.login }
        : status;
    return this.answer(this.last);
  }

  /** Starts `gh auth login --web`; the page polls `status()` until the job ends. */
  async start(): Promise<GitHubStatus> {
    const program = this.program();
    if (!program) throw new DomainError('GH_UNAVAILABLE');
    if (this.running() || this.loggingOut) throw new DomainError('GITHUB_BUSY');
    const child = this.spawn(program, [
      'auth',
      'login',
      '--web',
      '--hostname',
      HOST,
      '--git-protocol',
      'https',
      '--skip-ssh-key',
      '--clipboard',
    ]);
    const timeout = this.options.timeoutMs ?? 15 * 60_000;
    let resolve!: () => void;
    const done = new Promise<void>((finish) => (resolve = finish));
    const job: Job = {
      status: { state: 'running', expiresAt: new Date(Date.now() + timeout).toISOString() },
      child,
      done,
      timer: setTimeout(() => this.stop(job, 'GITHUB_LOGIN_TIMEOUT'), timeout),
    };
    this.job = job;
    // Only the code, and whether gh copied it, are taken; the rest is dropped unread.
    let seen = '';
    let tooOld = false;
    const read = (part: Buffer) => {
      if (seen.length > 16384) return;
      seen += part.toString('utf8');
      if (TOO_OLD.test(seen)) tooOld = true;
      if (job.status.state !== 'running') return;
      const line = seen.split(/\r?\n/).find((text) => /code/i.test(text) && CODE.test(text));
      if (line && !job.status.code) {
        job.status.code = line.match(CODE)![0];
        job.status.copied = /copied to clipboard/i.test(line);
      }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    let finishing = false;
    const finish = async (code: number | null) => {
      if (finishing) return;
      finishing = true;
      clearTimeout(job.timer);
      let reason: string | undefined;
      if (job.stopped) reason = job.stopped === 'cancelled' ? undefined : job.stopped;
      else if (code !== 0) reason = tooOld ? 'GH_TOO_OLD' : 'GITHUB_LOGIN_FAILED';
      else {
        // Without a terminal gh skips git's credential setup; it is idempotent, and a failure
        // leaves the sign-in itself in place.
        await this.run(program, ['auth', 'setup-git', '--hostname', HOST], 20_000);
        const {
          code: statusCode,
          out,
          err,
        } = await this.run(
          program,
          ['auth', 'status', '--json', 'hosts', '--hostname', HOST],
          10_000,
        );
        this.last = readStatus(statusCode, out, err);
        if (this.last.state !== 'connected') reason = 'GITHUB_LOGIN_FAILED';
      }
      job.status = {
        state: job.stopped === 'cancelled' ? 'cancelled' : reason ? 'failed' : 'succeeded',
        ...(reason ? { reason } : {}),
      };
      resolve();
    };
    child.once('error', () => void finish(null));
    child.once('close', (code) => void finish(code));
    return this.answer(this.last);
  }

  private stop(job: Job, reason: 'cancelled' | 'GITHUB_LOGIN_TIMEOUT') {
    if (job.status.state !== 'running' || job.stopped) return;
    job.stopped = reason;
    clearTimeout(job.timer);
    void killOwnedProcess(job.child).catch(() => false);
  }

  /** Stops a running sign-in. */
  async cancel(): Promise<GitHubStatus> {
    const job = this.job;
    if (job && job.status.state === 'running') {
      this.stop(job, 'cancelled');
      await job.done;
    }
    return this.answer(this.last);
  }

  /** `gh auth logout` for the active login, on this PC only. */
  async logout(): Promise<GitHubStatus> {
    const program = this.program();
    if (!program) throw new DomainError('GH_UNAVAILABLE');
    if (this.running() || this.loggingOut) throw new DomainError('GITHUB_BUSY');
    const now = await this.status();
    if (now.state === 'disconnected') throw new DomainError('GITHUB_NOT_CONNECTED');
    if (!now.login) throw new DomainError(now.reason ?? 'GITHUB_STATUS_FAILED');
    this.loggingOut = true;
    try {
      const { code } = await this.run(
        program,
        ['auth', 'logout', '--hostname', HOST, '--user', now.login],
        20_000,
      );
      if (code !== 0) throw new DomainError('GITHUB_LOGOUT_FAILED');
    } finally {
      this.loggingOut = false;
    }
    return this.status();
  }

  /** Stops a running sign-in when the engine closes. */
  async close() {
    const job = this.job;
    if (!job || job.status.state !== 'running') return;
    this.stop(job, 'cancelled');
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      job.done,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, 10_000))),
    ]);
    clearTimeout(timer);
  }
}
