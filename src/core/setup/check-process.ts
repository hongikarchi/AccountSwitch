import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { codexEnvironment, killOwnedProcess, subscriptionEnvironment } from '../cli.ts';
import { DomainError } from '../errors.ts';
import { runCommand } from '../system/commands.ts';
import { setEnginePath } from '../system/environment.ts';
import { realCheckDeps, type CheckDeps } from './check-deps.ts';
import { runChecks } from './run-checks.ts';
import type { CheckReport } from './types.ts';

// A setup check in a process of its own, so that its memory goes back when it ends (SPEC 3.4,
// ADR-053): the engine's own program, started with `--setup-check`. Both sides are here. The check
// says lines of JSON (`said`) on its output. The engine answers with a line when the check has the
// account-switch lock; when the check's input closes, it stops.

const said = z.strictObject({
  /** The PATH it read, at once: an install run may be using the engine's (SPEC 3.5). */
  path: z.string().optional(),
  /** It wants the lock of SPEC 3.7, or gives it back. */
  lock: z.boolean().optional(),
  report: z
    .looseObject({
      supported: z.boolean(),
      results: z.array(z.looseObject({ id: z.string(), status: z.string() })),
    })
    .optional(),
});

const LIMITS = {
  /** Longer than a check whose every command runs into its own timeout. */
  checkMs: 5 * 60_000,
  /** Longer than the one command inside the lock and its wait for a free place take together. */
  lockMs: 90_000,
  /** From closing its input to killing it. */
  stopMs: 5000,
};
/** How long a stopped check waits for its commands to be killed: less than `stopMs`. */
const COMMANDS_STOP_MS = 4000;

/**
 * The engine's side. `report` settles as soon as the answer is known, `ended` once the process is
 * gone. `signal` stops it.
 */
export function checkInOwnProcess(
  [program, ...args]: string[],
  deps: CheckDeps,
  signal: AbortSignal,
  limits = LIMITS,
) {
  const stopped = () => new DomainError('SETUP_CHECK_STOPPED');
  if (signal.aborted) throw stopped();
  // No API keys and no account folders, as for the commands of a check.
  const env = codexEnvironment(subscriptionEnvironment(deps.env as NodeJS.ProcessEnv));
  // SPEC 3.12: a check asks what a new terminal finds, so it starts with the PATH the engine had.
  if (deps.platform === 'darwin') setEnginePath(env, deps.startPath ?? '');
  const child = spawn(program!, args, {
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let resolve: (report: CheckReport) => void;
  let reject: (error: Error) => void;
  const report = new Promise<CheckReport>((...settle) => ([resolve, reject] = settle));
  let over = false;
  let giveBack = () => {};
  let kill: NodeJS.Timeout | undefined;
  const stop = () => {
    child.stdin?.end();
    kill ??= setTimeout(() => void killOwnedProcess(child), limits.stopMs);
  };
  const fail = (why: string) => {
    reject(new Error(`The setup check ${why}.`));
    stop();
  };
  // Asked for, so not a failure to write down.
  const closing = () => {
    reject(stopped());
    stop();
  };
  const lend = () =>
    new Promise<void>((done) => {
      if (over) return done();
      const limit = setTimeout(() => fail('kept the lock'), limits.lockMs);
      giveBack = () => {
        clearTimeout(limit);
        done();
      };
      child.stdin.write('locked\n');
    });
  const late = setTimeout(() => fail('did not answer'), limits.checkMs);
  signal.addEventListener('abort', closing, { once: true });

  const ended = new Promise<void>((done) => {
    const end = (why: string) => {
      over = true;
      reject(new Error(`The setup check ${why}.`));
      clearTimeout(late);
      clearTimeout(kill);
      signal.removeEventListener('abort', closing);
      giveBack();
      done();
    };
    child.once('error', (error) => end(`did not start: ${error.message}`));
    child.once('close', (code) => end(`ended without an answer, exit code ${code}`));
  });
  // Too many open files: no process and no pipes, and `error` is still to come.
  if (!child.stdin) return { report, ended };
  child.stdin.on('error', () => {}); // The process has ended, which is seen above.
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const { path, lock, report } = said.parse(JSON.parse(line));
      if (path !== undefined) {
        setEnginePath(deps.env, path);
        deps.pathRebuilt?.(path);
      }
      if (lock) void deps.exclusive(lend);
      if (lock === false) giveBack();
      if (!report) return;
      resolve(report as unknown as CheckReport);
      stop();
    } catch {
      fail('answered something else');
    }
  });
  return { report, ended };
}

/** One line for the engine that started this process. `readline` ends one at these two as well. */
export const say = (line: object) =>
  process.stdout.write(
    JSON.stringify(line).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029') + '\n',
  );

/** What the engine's program does when it was started with `--setup-check`. */
export async function answerCheck(dataDirectory: string) {
  process.stdout.on('error', () => {}); // The engine is gone, and so the input closes too.
  const stop = new AbortController();
  const waiting: (() => void)[] = [];
  createInterface({ input: process.stdin })
    .on('line', () => waiting.shift()?.())
    .on('close', () => {
      stop.abort();
      for (const go of waiting) go(); // Nobody lends the lock any more, and no command starts.
      // It ends by itself once its commands are killed. This is for one that cannot be.
      setTimeout(() => process.exit(1), COMMANDS_STOP_MS).unref();
    });
  const report = await runChecks(
    realCheckDeps({
      dataDirectory,
      run: (request) => runCommand({ ...request, signal: stop.signal }),
      pathRebuilt: (path) => say({ path }),
      exclusive: async (task) => {
        if (!stop.signal.aborted) {
          say({ lock: true });
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        try {
          return await task();
        } finally {
          say({ lock: false });
        }
      },
    }),
  );
  say({ report });
}
