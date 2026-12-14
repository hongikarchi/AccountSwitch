import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { killOwnedProcess } from '../cli.ts';
import { DomainError } from '../errors.ts';

// One shape for the connections of the 키 tab (SPEC 8.6, 8.7; ADR-027, ADR-029): a service's own
// CLI signs in through the browser and keeps its credential; this module starts it, reads only
// what the service's definition names, and shows the state. It never reads, stores, logs or
// returns a token. Not the 키 store (secret-store.ts), not the setup wizard, no account module.

export type ServiceState = 'missing' | 'disconnected' | 'connected' | 'expired' | 'unknown';
export interface ServiceJob {
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  /** A one-time code the user matches or types in the browser, only while the sign-in runs. */
  code?: string;
  /** Whether the CLI says it copied the code to the clipboard. */
  copied?: boolean;
  /** The browser address of this sign-in, checked against the service's own host. */
  url?: string;
  expiresAt?: string;
  reason?: string;
}
export interface ServiceStatus {
  state: ServiceState;
  login?: string;
  reason?: string;
  job?: ServiceJob;
  /** GitHub only (SPEC 8.6): a git setting is missing on this PC. */
  git?: 'incomplete';
}
export interface ServiceLoginOptions {
  /** Tests: the CLI to run (a `.mjs` runs through Node); null: the CLI is missing. */
  program?: string | null;
  /** The sign-in's limit, in place of the service's own. */
  timeoutMs?: number;
}

/** How to start a CLI: a program and the arguments that come before the command's own. */
export interface Launch {
  file: string;
  args: string[];
}

export interface ServiceCodes {
  unavailable: string;
  busy: string;
  notConnected: string;
  loginFailed: string;
  loginTimeout: string;
  logoutFailed: string;
  statusFailed: string;
}

export interface ServiceDefinition {
  codes: ServiceCodes;
  /** Where the CLI is, looked up on every request; undefined when it is missing. */
  find: () => Launch | undefined;
  /** The environment it runs with: without token variables, never prompting. */
  environment: () => NodeJS.ProcessEnv;
  /** A folder with no project files in it, so none of them changes what the CLI does. */
  cwd?: () => string;
  status: {
    args: string[];
    timeoutMs: number;
    read: (code: number | null, out: string, err: string) => ServiceStatus;
  };
  login: {
    args: string[];
    /** The sign-in's limit; past it the CLI is stopped. */
    limitMs: number;
    /** Whether the page shows the time left (when the CLI's own limit is known). */
    showLimit: boolean;
    /** Takes the code, the address or whether it was copied from what the CLI printed so far. */
    read: (seen: string, job: ServiceJob) => void;
    /** A reason for a failed sign-in, from its output, in place of `loginFailed`. */
    failure?: (seen: string) => string | undefined;
    /**
     * Whether the state decides the outcome whatever the exit code (a CLI that may still ask
     * something after it saved the login); otherwise a nonzero exit is a failure.
     */
    judgeByState: boolean;
    /** Printed when the login is saved; the CLI gets a few seconds to exit, then is stopped. */
    doneText?: RegExp;
  };
  /** Runs after a sign-in that ended well; a failure is ignored. */
  afterLogin?: { args: string[]; timeoutMs: number };
  logout: {
    args: (login: string | undefined) => string[];
    /** Whether sign-out names the login, so an unknown one cannot be signed out. */
    needsLogin: boolean;
  };
}

const AFTER_DONE_MS = 5_000;

function onPath(name: string) {
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    const file = folder && join(folder, name);
    if (file && existsSync(file)) return file;
  }
  return undefined;
}

/** Node, where the setup wizard installs it (SPEC 3.3, 3.12), then PATH. */
export function nodeExecutable() {
  if (process.platform === 'win32')
    return (
      [join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe')].find((file) =>
        existsSync(file),
      ) || onPath('node.exe')
    );
  return (
    [join(homedir(), '.local', 'node', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
      .map((folder) => join(folder, 'node'))
      .find((file) => existsSync(file)) || onPath('node')
  );
}

/**
 * A CLI that npm installed globally (SPEC 8.7), run as `node <its script>`: on Windows npm's
 * `.cmd` shim cannot start with `shell: false`, and on macOS the link's `#!/usr/bin/env node`
 * needs a PATH the engine may not have. The script is the package's own, found beside the shim
 * (Windows) or behind the link (macOS).
 */
export function npmCli(name: string, pkg: string, script: string): Launch | undefined {
  const pathFolders = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  let entry: string | undefined;
  // npm's own shim prefers a node.exe beside it; then the wizard's Node, then PATH.
  let besideNode: string | undefined;
  if (process.platform === 'win32') {
    const npm = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm');
    const folder = [npm, ...pathFolders].find(
      (candidate) =>
        existsSync(join(candidate, `${name}.cmd`)) &&
        existsSync(join(candidate, 'node_modules', pkg, ...script.split('/'))),
    );
    if (folder) {
      entry = join(folder, 'node_modules', pkg, ...script.split('/'));
      besideNode = [join(folder, 'node.exe')].find((file) => existsSync(file));
    }
  } else {
    for (const folder of [
      join(homedir(), '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      ...pathFolders,
    ]) {
      const link = join(folder, name);
      if (!existsSync(link)) continue;
      try {
        const real = realpathSync(link);
        if (real.endsWith(join('node_modules', pkg, ...script.split('/')))) {
          entry = real;
          break;
        }
      } catch {
        // A broken link: look further.
      }
    }
  }
  if (!entry) return undefined;
  const node = besideNode || nodeExecutable();
  return node ? { file: node, args: [entry] } : undefined;
}

/** The engine's environment without the named variables (any letter case), plus `add`. */
export function withoutVariables(
  source: NodeJS.ProcessEnv,
  dropped: string[],
  add: Record<string, string>,
) {
  const env = { ...source };
  for (const key of Object.keys(env)) if (dropped.includes(key.toUpperCase())) delete env[key];
  return { ...env, ...add };
}

interface Job {
  status: ServiceJob;
  child: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
  settle?: ReturnType<typeof setTimeout>;
  stopped?: 'cancelled' | 'timeout' | 'done';
  done: Promise<void>;
}

/** Stops a CLI and what it started: the whole process group off Windows, the tree on Windows. */
function stopTree(child: ChildProcess) {
  if (process.platform === 'win32' || !child.pid) {
    void killOwnedProcess(child).catch(() => false);
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

export class ServiceLogin {
  private job?: Job;
  private last: ServiceStatus = { state: 'unknown' };
  protected loggingOut = false;
  private readonly definition: ServiceDefinition;
  private readonly options: ServiceLoginOptions;
  constructor(definition: ServiceDefinition, options: ServiceLoginOptions = {}) {
    this.definition = definition;
    this.options = options;
  }

  protected launch(): Launch | undefined {
    const program = this.options.program;
    if (program === null) return undefined;
    if (program === undefined) return this.definition.find();
    return /\.m?js$/i.test(program)
      ? { file: process.execPath, args: [program] }
      : { file: program, args: [] };
  }

  private spawn(launch: Launch, args: string[]) {
    return spawn(launch.file, [...launch.args, ...args], {
      env: this.definition.environment(),
      cwd: this.definition.cwd?.(),
      shell: false,
      windowsHide: true,
      // Its own process group off Windows, so stopping it stops what it started too.
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  /** Runs a short command; its output stays here. */
  protected run(launch: Launch, args: string[], timeoutMs: number) {
    return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = this.spawn(launch, args);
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
        stopTree(child);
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

  private async ask(launch: Launch) {
    const { args, timeoutMs, read } = this.definition.status;
    const { code, out, err } = await this.run(launch, args, timeoutMs);
    return read(code, out, err);
  }

  protected running() {
    return this.job?.status.state === 'running';
  }

  private answer(status: ServiceStatus): ServiceStatus {
    return {
      ...status,
      ...(this.job ? { job: { ...this.job.status } } : {}),
    };
  }

  /** Asks the CLI for the state, unless a sign-in runs (then the last state, with the job). */
  async status(): Promise<ServiceStatus> {
    const launch = this.launch();
    if (!launch) return this.answer({ state: 'missing' });
    if (this.running() || this.loggingOut) return this.answer(this.last);
    const status = await this.ask(launch);
    // An unknown state keeps the login last known, so the row does not read as signed out.
    this.last =
      status.state === 'unknown' && !status.login && this.last.login
        ? { ...status, login: this.last.login }
        : status;
    return this.answer(this.last);
  }

  /** Starts the CLI's own sign-in; the page polls `status()` until the job ends. */
  async start(): Promise<ServiceStatus> {
    const { codes, login } = this.definition;
    const launch = this.launch();
    if (!launch) throw new DomainError(codes.unavailable);
    if (this.running() || this.loggingOut) throw new DomainError(codes.busy);
    const child = this.spawn(launch, login.args);
    const timeout = this.options.timeoutMs ?? login.limitMs;
    let resolve!: () => void;
    const done = new Promise<void>((finish) => (resolve = finish));
    const job: Job = {
      status: {
        state: 'running',
        ...(login.showLimit ? { expiresAt: new Date(Date.now() + timeout).toISOString() } : {}),
      },
      child,
      done,
      timer: setTimeout(() => this.stop(job, 'timeout'), timeout),
    };
    this.job = job;
    // Only what the definition reads is taken; the rest is dropped unread.
    let seen = '';
    const read = (part: Buffer) => {
      if (seen.length > 16384) return;
      seen += part.toString('utf8');
      if (job.status.state !== 'running' || job.stopped) return;
      login.read(seen, job.status);
      if (login.doneText?.test(seen) && !job.settle)
        job.settle = setTimeout(() => this.stop(job, 'done'), AFTER_DONE_MS);
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    let finishing = false;
    const finish = async (code: number | null) => {
      if (finishing) return;
      finishing = true;
      clearTimeout(job.timer);
      clearTimeout(job.settle);
      let reason: string | undefined;
      const exited = job.stopped === undefined || job.stopped === 'done';
      if (job.stopped === 'cancelled') reason = undefined;
      else if (!exited && !login.judgeByState) reason = codes.loginTimeout;
      else if (exited && code !== 0 && !login.judgeByState && job.stopped !== 'done')
        reason = login.failure?.(seen) ?? codes.loginFailed;
      else {
        if (exited && this.definition.afterLogin) {
          const { args, timeoutMs } = this.definition.afterLogin;
          await this.run(launch, args, timeoutMs);
        }
        this.last = await this.ask(launch);
        if (this.last.state === 'connected') await this.afterConnected(launch);
        if (this.last.state !== 'connected')
          reason = exited ? (login.failure?.(seen) ?? codes.loginFailed) : codes.loginTimeout;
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

  /** Runs once a sign-in ended connected (GitHub: SPEC 8.6's git settings); must not throw. */
  protected async afterConnected(_launch: Launch): Promise<void> {}

  private stop(job: Job, reason: 'cancelled' | 'timeout' | 'done') {
    if (job.status.state !== 'running' || job.stopped) return;
    job.stopped = reason;
    clearTimeout(job.timer);
    clearTimeout(job.settle);
    stopTree(job.child);
  }

  /** Stops a running sign-in. */
  async cancel(): Promise<ServiceStatus> {
    const job = this.job;
    if (job && job.status.state === 'running') {
      this.stop(job, 'cancelled');
      await job.done;
    }
    return this.answer(this.last);
  }

  /** The CLI's own sign-out, on this PC. */
  async logout(): Promise<ServiceStatus> {
    const { codes, logout } = this.definition;
    const launch = this.launch();
    if (!launch) throw new DomainError(codes.unavailable);
    if (this.running() || this.loggingOut) throw new DomainError(codes.busy);
    const now = await this.status();
    if (now.state === 'disconnected') throw new DomainError(codes.notConnected);
    if (logout.needsLogin && !now.login) throw new DomainError(now.reason ?? codes.statusFailed);
    this.loggingOut = true;
    try {
      const { code } = await this.run(launch, logout.args(now.login), 20_000);
      if (code !== 0) throw new DomainError(codes.logoutFailed);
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
