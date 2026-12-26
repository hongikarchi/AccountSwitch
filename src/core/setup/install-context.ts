import { codexEnvironment, subscriptionEnvironment } from '../cli.ts';
import type { CommandRequest, CommandResult } from '../system/command-types.ts';
import { expandPath, findProgram } from '../system/environment.ts';
import type { InstallDeps, InstallFiles } from './install-deps.ts';
import { describeCommand, type SetupLog } from './install-log.ts';
import type { CheckResult, SetupItem } from './types.ts';

// What the install steps share: their context, how they end and what that says, the look at the bytes
// before they run, whether a program runs, and where uv is. It calls no step, so each step's file can
// import it.

export const INSTALL_FAILED = '설치하지 못했습니다. 로그를 확인해 보세요.';
const DECLINED_MESSAGE = "권한 확인에서 '아니요'를 눌렀습니다.";
export const ELEVATION_HINT =
  "권한 확인 창이 뜨면 '예'를 누르세요. 창이 안 보이면 작업 표시줄을 확인하세요.";
export const CANCELLED_MESSAGE = '취소됨';
const TIMEOUT_MESSAGE = '시간이 너무 오래 걸려서 멈췄습니다.';

/**
 * Ends a step. `fallback`: the next step may still try. Otherwise the item ends here, like a declined
 * elevation prompt (SPEC 3.6).
 */
export class StepStop extends Error {
  status: 'failed' | 'needs-user';
  reason: string;
  userMessage: string;
  fallback: boolean;
  constructor(
    status: 'failed' | 'needs-user',
    reason: string,
    userMessage: string,
    fallback = false,
  ) {
    super(reason);
    this.status = status;
    this.reason = reason;
    this.userMessage = userMessage;
    this.fallback = fallback;
  }
}

export interface StepFailure {
  reason: string;
  message: string;
}

/**
 * - `ran`: a command ran, so the check is worth repeating whatever it answered.
 * - `failure`: what to report if that check does not say installed.
 * - `needsUser`: the same, when it is up to the user.
 * - `stop`: the same, and no later step may run: the reason would only be bypassed by one.
 * - `note`: said along with `done`, when that check does say installed.
 */
export interface StepResult {
  ran: boolean;
  failure?: StepFailure;
  needsUser?: StepFailure;
  stop?: StepFailure & { status: 'failed' | 'needs-user' };
  note?: string;
}

interface ExecOptions {
  /** Shown in the log in place of the command line, for scripts. */
  label?: string;
  /** Only how it ended goes to the log, not its output. */
  quiet?: boolean;
  /** Less than what is left of the item's time, for a command the item can do without. */
  maxMs?: number;
}

export interface StepContext {
  deps: InstallDeps;
  item: SetupItem;
  precheck: CheckResult;
  /** The user said yes to what this clean-up item asks (SPEC 3.3). */
  replace: boolean;
  log: SetupLog;
  /** Fires at once on a cancel. */
  cancelSignal: AbortSignal;
  /** Fires when the current command outlasted the grace period after a cancel. */
  killSignal: AbortSignal;
  remainingMs: () => number;
  path: (template: string) => string;
  childEnv: () => NodeJS.ProcessEnv;
  /** Runs one command and logs it. A cancel or a timeout ends the item here. */
  exec: (
    request: Omit<CommandRequest, 'timeoutMs' | 'signal'>,
    options?: ExecOptions,
  ) => Promise<CommandResult>;
  /** Check again just before launching an installer or replacing an app (SPEC 3.13). */
  beforeInstaller?: () => Promise<void>;
  /** Inside DefaultLogin.exclusive, giving up when the item's time or the run ends (SPEC 3.7). */
  claudeLock: <T>(task: () => Promise<T>) => Promise<T>;
}

/** No API key, no account folder and no session of whoever started the engine (SPEC 3.7). */
export function installEnvironment(env: NodeJS.ProcessEnv) {
  const clean = codexEnvironment(subscriptionEnvironment(env));
  for (const key of Object.keys(clean)) if (key.toUpperCase() === 'CLAUDECODE') delete clean[key];
  return clean;
}

export function createStepContext(
  deps: InstallDeps,
  item: SetupItem,
  precheck: CheckResult,
  options: {
    replace: boolean;
    log: SetupLog;
    cancelSignal: AbortSignal;
    killSignal: AbortSignal;
    deadline: number;
  },
): StepContext {
  const { check } = deps;
  const remainingMs = () => options.deadline - Date.now();
  const timeout = () => new StepStop('failed', 'TIMEOUT', TIMEOUT_MESSAGE);
  const cancelled = () => new StepStop('failed', 'CANCELLED', CANCELLED_MESSAGE);
  const childEnv = () => installEnvironment(check.env as NodeJS.ProcessEnv);
  return {
    deps,
    item,
    precheck,
    replace: options.replace,
    log: options.log,
    cancelSignal: options.cancelSignal,
    killSignal: options.killSignal,
    remainingMs,
    childEnv,
    path: (template) => expandPath(template, check.env, check.home),
    exec: async (request, { label, quiet, maxMs = Infinity } = {}) => {
      const timeoutMs = Math.min(remainingMs(), maxMs);
      if (timeoutMs <= 0) throw timeout();
      options.log.line(`$ ${label ?? describeCommand(request.program, request.args)}`);
      const result = await check.run({
        env: childEnv(),
        ...request,
        timeoutMs,
        signal: options.killSignal,
      });
      options.log.result(result, { quiet });
      if (result.cancelled) throw cancelled();
      if (result.timedOut) throw timeout();
      return result;
    },
    claudeLock: <T>(task: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        let started = false;
        let abandoned = false;
        const give = (reason: StepStop) => {
          if (started || abandoned) return;
          abandoned = true;
          clearTimeout(waiting);
          reject(reason);
        };
        const onCancel = () => give(cancelled());
        const waiting = setTimeout(() => give(timeout()), Math.max(1, remainingMs()));
        options.cancelSignal.addEventListener('abort', onCancel, { once: true });
        if (options.cancelSignal.aborted) onCancel();
        check
          .exclusive(async () => {
            options.cancelSignal.removeEventListener('abort', onCancel);
            clearTimeout(waiting);
            if (abandoned) return undefined;
            started = true;
            return task();
          })
          .then((value) => {
            if (!abandoned) resolve(value as T);
          }, reject);
      }),
  };
}

export const REBOOT_NOTE = 'PC를 다시 시작해야 설치가 마무리됩니다.';
export const REBOOT_RETRY = 'PC를 다시 시작한 뒤 다시 시도하세요.';
export const REBOOT_SOON = 'PC가 곧 다시 시작될 수 있습니다. 열어 둔 파일을 저장하세요.';
/** ERROR_SUCCESS_REBOOT_REQUIRED and ERROR_SUCCESS_REBOOT_INITIATED, from any installer. */
const REBOOT_PENDING: Record<number, string> = { 3010: REBOOT_RETRY, 1641: REBOOT_SOON };

/** A step's exit code and what it says. Windows codes can arrive as negative numbers. */
export function judge(
  result: CommandResult,
  declined: number[] = [],
  failure: StepFailure = { reason: 'INSTALL_FAILED', message: INSTALL_FAILED },
): StepResult {
  if (result.spawnError) return { ran: false, failure };
  const code = result.code === null ? null : result.code >>> 0;
  if (code !== null && declined.includes(code))
    throw new StepStop('failed', 'ELEVATION_DECLINED', DECLINED_MESSAGE);
  if (code !== null && Object.hasOwn(REBOOT_PENDING, code))
    return {
      ran: true,
      note: code === 1641 ? REBOOT_SOON : REBOOT_NOTE,
      stop: { status: 'needs-user', reason: 'REBOOT_PENDING', message: REBOOT_PENDING[code] },
    };
  return code === 0 ? { ran: true } : { ran: true, failure };
}

/** On the bytes about to run, as late as possible, so nothing can change between this and the run. */
export async function verifyInstaller(context: StepContext, file: string, sha256: string) {
  let actual: string;
  try {
    actual = await context.deps.files.hash(file);
  } catch {
    throw new StepStop(
      'failed',
      'HASH_MISMATCH',
      '내려받은 설치 파일을 확인하지 못해서 실행하지 않았습니다.',
    );
  }
  if (actual !== sha256.toLowerCase())
    throw new StepStop(
      'failed',
      'HASH_MISMATCH',
      '내려받은 설치 파일이 기대한 파일과 달라서 실행하지 않았습니다.',
    );
  if (context.cancelSignal.aborted) throw new StepStop('failed', 'CANCELLED', CANCELLED_MESSAGE);
}

/**
 * A file left behind is logged and nothing more: after a timeout or a kill the installer can still
 * hold it, and that must not turn the item's real result into something else.
 */
export function cleanUp(files: InstallFiles, log: SetupLog, path: string) {
  try {
    files.remove(path);
  } catch (error) {
    log.line(
      `임시 파일 지우기 실패: ${path} (${(error as NodeJS.ErrnoException).code ?? 'error'})`,
    );
  }
}

/** Whether `tasklist /FO CSV /NH` lists exactly this program. Another language's "none" won't. */
export function tasklistHas(stdout: string, image: string) {
  const wanted = `"${image.toLowerCase()}",`;
  return stdout.split(/\r?\n/).some((line) => line.trim().toLowerCase().startsWith(wanted));
}

/** True, false, or undefined when Windows did not say. Looks only; nothing here ever stops one. */
export async function isProgramRunning(context: StepContext, image: string) {
  const result = await context.exec(
    {
      program: context.path('%SystemRoot%\\System32\\tasklist.exe'),
      args: ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'],
    },
    { label: `tasklist: ${image}`, quiet: true },
  );
  if (result.code !== 0) return undefined;
  return tasklistHas(result.stdout, image);
}

/** uv, on PATH or in `folders`; without it the item ends with this message. */
export function findUv(context: StepContext, folders: string[], missing: string) {
  const { env, exists, platform } = context.deps.check;
  const uv = findProgram('uv', folders.map(context.path), env, exists, platform);
  if (!uv) throw new StepStop('failed', 'UV_MISSING', missing);
  return uv;
}

const PGREP = '/usr/bin/pgrep';

/** True, false, or undefined when `pgrep` did not say. Looks only; nothing here ever stops one. */
async function isMacProgramRunning(context: StepContext, name: string) {
  const result = await context.exec(
    { program: PGREP, args: ['-x', name] },
    { label: `pgrep: ${name}`, quiet: true },
  );
  if (result.code === 0) return true;
  return result.code === 1 ? false : undefined;
}

/** Whether a program runs, asked the way this computer answers (SPEC 3.3, 3.12). */
export function isRunningHere(context: StepContext, image: string) {
  return context.deps.check.platform === 'darwin'
    ? isMacProgramRunning(context, image)
    : isProgramRunning(context, image);
}
