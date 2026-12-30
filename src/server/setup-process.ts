import type { IncomingMessage, ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { DomainError } from '../core/errors.ts';
import type { CheckDeps } from '../core/setup/check-deps.ts';
import { say } from '../core/setup/check-process.ts';
import { SetupService, type SetupMemory } from '../core/setup/service.ts';
import { recordCheck } from '../core/setup/state.ts';
import type { CheckReport } from '../core/setup/types.ts';
import { runCommand } from '../core/system/commands.ts';
import { setEnginePath } from '../core/system/environment.ts';
import { refusalOf, routeOf } from './routes.ts';
import type { Options } from './server.ts';
import { setupRoutes } from './setup-routes.ts';

// The setup alone, for the Rust engine (ADR-059): this program started with `--setup`. The engine
// starts it for a question that needs it and ends it when nobody asks any more. Both talk in lines
// of JSON over this program's input and output; the engine's side is src/engine/src/setup/node.rs.
// Nothing listens here, and nothing of accounts, connections or keys is made.

/** One line of the engine's: exactly one of these fields, but for the parts of a question. */
interface Told {
  /** What an earlier process knew. Comes first. */
  start?: Partial<SetupMemory>;
  /** A question of the page, which the engine has let in, by its number. */
  ask?: number;
  /**
   * `KEEP` is the engine's own, after a check that it did: the PATH it has now, and the check when
   * that is to be written down (ADR-061).
   */
  method?: string;
  target?: string;
  /** Left out when the page sent none. */
  body?: unknown;
  /** The lock of SPEC 3.7 is this process's now. */
  locked?: true;
  /** A number to answer with what is to outlive this process. */
  rest?: number;
  /** The engine ends: stop as it would, and then end. */
  stop?: true;
}

/**
 * How long the current command of a run may go on when the engine ends. Less than STOP_GRACE_MS: with
 * the 2 s after it, it has to fit into the 9 s that a part of the Rust engine has.
 */
const STOP_GRACE_MS = 6000;
/** How long this waits for its commands to be killed once the engine is gone. */
const COMMANDS_STOP_MS = 6000;

export function answerSetup({
  directory,
  setupChecks = {},
  setupInstall,
}: Pick<Options, 'directory' | 'setupChecks' | 'setupInstall'>) {
  process.stdout.on('error', () => {}); // The engine is gone, and so the input closes too.
  const gone = new AbortController();
  const { run = runCommand, env = process.env } = setupChecks;

  let locked = () => {};
  let queue: Promise<unknown> = Promise.resolve();
  /** `DefaultLogin.exclusive` over the pipe: the engine gives the lock, to one task at a time. */
  const exclusive: CheckDeps['exclusive'] = (task) => {
    const mine = queue.then(async () => {
      say({ lock: true });
      await new Promise<void>((resolve) => (locked = resolve));
      try {
        return await task();
      } finally {
        say({ lock: false });
      }
    });
    queue = mine.catch(() => {});
    return mine;
  };

  const setup = new SetupService(
    directory,
    exclusive,
    {
      pathRebuilt: (path) => say({ path }),
      ...setupChecks,
      run: ({ signal = gone.signal, ...request }) =>
        run({ ...request, signal: AbortSignal.any([signal, gone.signal]) }),
    },
    { stopGraceMs: STOP_GRACE_MS, ...setupInstall },
  );

  // The engine tells its accounts of the switch itself.
  const routes = setupRoutes(setup, () => {});
  async function answer({ ask, method, target = '', body }: Told) {
    const sent = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const request = Object.assign(Readable.from(sent), {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
    }) as unknown as IncomingMessage;
    try {
      if (method === 'KEEP') {
        const { path, report } = body as { path: string; report: CheckReport | null };
        setEnginePath(env, path);
        if (report) recordCheck(directory, report);
        say({ answer: ask, status: 200 });
        return;
      }
      const url = new URL(target, 'http://127.0.0.1');
      const route = routes[routeOf(request, url)];
      if (!route) throw new DomainError('NOT_FOUND');
      // No answer of the setup sets a header.
      const answered = await route(request, url, undefined as unknown as ServerResponse);
      say({ answer: ask, status: 200, body: answered });
    } catch (error) {
      const [status, refusal] = refusalOf(error);
      say({ answer: ask, status, body: refusal });
    }
  }

  const open = new Set<Promise<void>>();
  const end = async (closed: Promise<void>) => {
    await closed;
    // What a question still runs beside the run, such as a switch being turned.
    if (open.size) gone.abort();
    await Promise.all(open);
    process.stdout.write('', () => process.exit(0));
  };
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      const told = JSON.parse(line) as Told;
      if (told.start) setup.remember(told.start);
      if (told.locked) locked();
      if (told.rest !== undefined)
        say({ answer: told.rest, run: setup.runProgress(), memory: setup.memory() });
      if (told.stop) void end(setup.close());
      if (told.ask === undefined) return;
      const answered = answer(told).finally(() => open.delete(answered));
      open.add(answered);
    })
    .on('close', () => {
      // Nobody lends the lock any more, so what still runs is cut off and nothing else starts. With
      // nothing to stop, the engine only let this process go, and may have started the next one.
      const { phase = '' } = setup.runProgress() ?? {};
      if (!open.size && !['running', 'waiting'].includes(phase)) process.exit(0);
      const closed = setup.close();
      gone.abort();
      void end(closed);
      setTimeout(() => process.exit(1), COMMANDS_STOP_MS).unref();
    });
}
