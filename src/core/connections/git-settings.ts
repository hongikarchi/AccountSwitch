import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { killOwnedProcess } from '../cli.ts';
import { DomainError } from '../errors.ts';

// git's settings after GitHub 연결 (SPEC 8.6, ADR-030): the global user.name and user.email, only
// when empty, from the GitHub account gh names; on Windows core.longpaths. git's output is read
// only for these values and never logged. Not the 키 store, not the setup wizard, no account
// module; the GitHub token is never touched (the account comes from `gh api user`).

export interface Run {
  code: number | null;
  out: string;
  err: string;
}
export interface GitAccount {
  id: number;
  login: string;
  name: string;
}
/** What `git config --global --get <key>` answered: a value, unset, or a config git cannot read. */
export type GitValue = { kind: 'set'; value: string } | { kind: 'unset' } | { kind: 'broken' };
export interface GitCurrent {
  name: GitValue;
  email: GitValue;
  longpaths: GitValue;
}
export interface GitSettingsOptions {
  /** Tests: the git to run (a `.mjs` runs through Node); null: git is missing. */
  git?: string | null;
}

const TIMEOUT_MS = 10_000;

/** Runs a program without a shell, hidden, no input; its output stays here. */
export function runQuiet(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<Run> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(file, args, {
        env,
        cwd: tmpdir(),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve({ code: null, out: '', err: '' });
      return;
    }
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

function onPath(name: string, skip: string[] = []) {
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    const file = folder && join(folder, name);
    if (file && !skip.includes(file) && existsSync(file)) return file;
  }
  return undefined;
}

/**
 * git, where the setup wizard looks for it (SPEC 3.3, 3.12), then PATH; undefined when missing.
 * On macOS `/usr/bin/git` is never run: before Apple's developer tools are installed it is a
 * stub that opens their install window. The tools' own git is used instead.
 */
export async function gitExecutable(): Promise<string | undefined> {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return (
      [
        join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe'),
        join(local, 'Programs', 'Git', 'cmd', 'git.exe'),
      ].find((file) => existsSync(file)) || onPath('git.exe')
    );
  }
  const brew = ['/opt/homebrew/bin/git', '/usr/local/bin/git'].find((file) => existsSync(file));
  if (brew) return brew;
  if (process.platform === 'darwin' && existsSync('/usr/bin/xcode-select')) {
    const { code, out } = await runQuiet('/usr/bin/xcode-select', ['-p'], process.env, 5_000);
    const folder = code === 0 ? out.trim() : '';
    const tool = folder && join(folder, 'usr', 'bin', 'git');
    if (tool && existsSync(tool)) return tool;
  }
  return onPath('git', process.platform === 'darwin' ? ['/usr/bin/git'] : []);
}

const accountJson = z.object({
  id: z.number().int().positive(),
  login: z.string(),
  name: z.string().nullable().optional(),
});

/** The account of `gh api user --jq '{id,login,name}'`; undefined when it is not that. */
export function readAccount(code: number | null, out: string): GitAccount | undefined {
  if (code !== 0) return undefined;
  let parsed;
  try {
    parsed = accountJson.parse(JSON.parse(out));
  } catch {
    return undefined;
  }
  if (!/^[A-Za-z0-9-]{1,39}$/.test(parsed.login)) return undefined;
  const name = (parsed.name ?? '').trim();
  const usable = name.length > 0 && name.length <= 100 && !/[\u0000-\u001f\u007f]/.test(name);
  return { id: parsed.id, login: parsed.login, name: usable ? name : parsed.login };
}

/** GitHub's noreply address of an account: commits show no personal e-mail. */
export const noreplyEmail = (account: GitAccount) =>
  `${account.id}+${account.login}@users.noreply.github.com`;

/** What `git config --get` answered: exit 0 a value, exit 1 unset, anything else unreadable. */
export function readValue({ code, out }: Run): GitValue {
  if (code === 0) {
    const value = out.trim();
    return value ? { kind: 'set', value } : { kind: 'unset' };
  }
  return code === 1 ? { kind: 'unset' } : { kind: 'broken' };
}

const empty = (value: GitValue) => value.kind === 'unset';
const longpathsOff = (value: GitValue, platform: string) =>
  platform === 'win32' && !(value.kind === 'set' && value.value.toLowerCase() === 'true');

/** Whether a setting of SPEC 8.6 is missing; a config git cannot read counts as not missing. */
export function incomplete(current: GitCurrent, platform: string = process.platform) {
  if (Object.values(current).some((value) => value.kind === 'broken')) return false;
  return empty(current.name) || empty(current.email) || longpathsOff(current.longpaths, platform);
}

/**
 * The `git config --global` writes that fill what is missing: name and e-mail only when empty,
 * core.longpaths on Windows. undefined: a value could not be read, so nothing is written.
 */
export function plan(
  current: GitCurrent,
  account: GitAccount | undefined,
  platform: string = process.platform,
): string[][] | undefined {
  if (Object.values(current).some((value) => value.kind === 'broken')) return undefined;
  const writes: string[][] = [];
  if (account && empty(current.name)) writes.push(['user.name', account.name]);
  if (account && empty(current.email)) writes.push(['user.email', noreplyEmail(account)]);
  if (longpathsOff(current.longpaths, platform)) writes.push(['core.longpaths', 'true']);
  return writes;
}

export class GitSettings {
  private readonly options: GitSettingsOptions;
  constructor(options: GitSettingsOptions = {}) {
    this.options = options;
  }

  private async locate(): Promise<{ file: string; args: string[] } | undefined> {
    const git = this.options.git;
    if (git === null) return undefined;
    if (git !== undefined)
      return /\.m?js$/i.test(git)
        ? { file: process.execPath, args: [git] }
        : { file: git, args: [] };
    const file = await gitExecutable();
    return file ? { file, args: [] } : undefined;
  }

  private git(launch: { file: string; args: string[] }, args: string[]) {
    return runQuiet(
      launch.file,
      [...launch.args, ...args],
      { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      TIMEOUT_MS,
    );
  }

  private async current(launch: { file: string; args: string[] }): Promise<GitCurrent> {
    const get = async (key: string) =>
      readValue(await this.git(launch, ['config', '--global', '--get', key]));
    return {
      name: await get('user.name'),
      email: await get('user.email'),
      longpaths: await get('core.longpaths'),
    };
  }

  /** Whether a setting is missing (reads only); false without git. */
  async incomplete(): Promise<boolean> {
    const launch = await this.locate();
    if (!launch) return false;
    return incomplete(await this.current(launch));
  }

  /**
   * Fills what is missing. `account` is asked only when the name or the e-mail is empty.
   * GIT_UNAVAILABLE without git; GIT_SETUP_FAILED when a value could not be read or written.
   */
  async fill(account: () => Promise<GitAccount | undefined>): Promise<void> {
    const launch = await this.locate();
    if (!launch) throw new DomainError('GIT_UNAVAILABLE');
    const current = await this.current(launch);
    const needed = empty(current.name) || empty(current.email);
    const who = needed ? await account() : undefined;
    const writes = plan(current, who);
    if (!writes) throw new DomainError('GIT_SETUP_FAILED');
    for (const [key, value] of writes) {
      const { code } = await this.git(launch, ['config', '--global', key, value]);
      if (code !== 0) throw new DomainError('GIT_SETUP_FAILED');
    }
    // Without the account, core.longpaths is still set, and the failure is reported after it.
    if (needed && !who) throw new DomainError('GIT_SETUP_FAILED');
  }
}
