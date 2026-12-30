// The setup by the engine under test (ADR-062), on the pretend computer of a test: `fakePc` or its like
// for a Mac. The Rust engine runs in a process of its own and asks for everything that a run
// looks at, starts, downloads or writes (pc-answers.mjs, stand_ins.rs); only `setup-state.json` and the
// marker file are real ones in `directory`.
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HOSTS } from '../../../src/core/setup/install-download.ts';
import { buildInstallDeps } from '../../../src/core/setup/install-deps.ts';
import { SetupRunner } from '../../../src/core/setup/runner.ts';
import { SetupService } from '../../../src/core/setup/service.ts';
import { answerFor } from './pc-answers.mjs';
import { engine, openPage, startEngine } from './start-engine.mjs';

/** A `SetupRunner` that answers later, also to `stop`; only its look at the run is at once. */
export const runnerOn = engine === 'rust' ? rustSetup : nodeRunner;
/** What the page can ask of the setup: its runs as `runnerOn` has them, `check` and `updates`. */
export const setupOn = engine === 'rust' ? rustSetup : nodeSetup;

function nodeRunner({ check, overrides }, directory) {
  const runner = new SetupRunner(buildInstallDeps(check, directory, overrides));
  return {
    start: async (request) => runner.start(request),
    skip: async (id) => runner.skip(id),
    retry: async (id) => runner.retry(id),
    cancel: async () => runner.cancel(),
    progress: () => runner.progress(),
    active: () => runner.active(),
    settled: () => runner.settled(),
    stop: async () => runner.stop(),
    close: async () => {
      runner.stop();
      await runner.settled();
    },
  };
}

function nodeSetup({ check, overrides }, directory) {
  const service = new SetupService(directory, check.exclusive, check, overrides);
  return {
    check: () => service.check(),
    updates: (options) => service.updates(options),
    start: async (request) => service.startRun(request),
    cancel: async () => service.cancelRun(),
    progress: () => service.runProgress(),
    close: () => service.close(),
  };
}

const isActive = (run) => ['running', 'waiting'].includes(run?.phase);
const two = (number) => String(number).padStart(2, '0');
const localTime = (at) =>
  [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(two).join('-') +
  ' ' +
  [at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join(':');

async function rustSetup({ check, overrides }, directory) {
  const { files, now, itemTimeoutMs, cancelGraceMs, stopGraceMs } = overrides;
  const publishers = await publishersOf(overrides);
  let progress = null;
  let waiting = [];
  const until = (is) => new Promise((go) => (is(progress) ? go() : waiting.push({ is, go })));
  const answers = await answerFor(check, undefined, {
    files,
    // The run as it is now, told before anything else happens in it.
    told(run) {
      progress = run;
      for (const { is, go } of waiting) if (is(run)) go();
      waiting = waiting.filter(({ is }) => !is(run));
    },
  });
  const scratch = mkdtempSync(join(tmpdir(), 'accountswitch-clock-'));
  const clock = join(scratch, 'clock');
  const setClock = () => now && writeFileSync(clock, String(now().getTime() - Date.now()));
  setClock();
  const app = await startEngine({
    directory,
    standIns: {
      addresses: publishers.addresses,
      clock,
      pc: {
        ...answers.pc,
        itemTimeoutMs,
        cancelGraceMs,
        stopGraceMs,
        ...(now ? { localTime: localTime(now()) } : {}),
      },
    },
  });
  const page = await openPage(app);
  const ask = async (method, path, data) => {
    setClock();
    const [status, answer] = await page(method, '/api/v1/setup' + path, data);
    if (status === 200) return answer;
    throw Object.assign(new Error(answer.code), answer);
  };
  const run = async (path, data) => (await ask('POST', path, data)).run;
  return {
    check: () => ask('POST', '/check', {}),
    updates: async ({ fresh } = {}) =>
      (await ask('GET', '/updates' + (fresh ? '?fresh=1' : ''))).updates,
    start: (request) => run('/run', request),
    skip: (item) => run('/run/skip', { item }),
    retry: (item) => run('/run/retry', { item }),
    cancel: () => run('/cancel'),
    progress: () => structuredClone(progress),
    active: () => isActive(progress),
    settled: () => until((run) => !isActive(run)),
    /** Only an engine that ends stops a run. */
    async stop() {
      const ended = app.close();
      if (isActive(progress)) await until((run) => run.cancelling || !isActive(run));
      else await ended;
    },
    async close() {
      try {
        await app.close();
        if (answers.failed()) throw new Error('A question of the engine failed: ' + app.log());
      } finally {
        answers.close();
        publishers.close();
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  };
}

/** The pretend publishers behind an address of this computer: every host that the setup may ask. */
async function publishersOf({ fetch }) {
  const server = http.createServer(async (request, response) => {
    const gone = new AbortController();
    response.on('close', () => gone.abort());
    try {
      const answer = await fetch('https:/' + request.url, {
        redirect: 'manual',
        signal: gone.signal,
      });
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      if (answer.body) await pipeline(Readable.fromWeb(answer.body), response);
      else response.end();
    } catch {
      request.socket.destroy(); // As when there is no network.
    }
  });
  await once(server.listen(0, '127.0.0.1').unref(), 'listening');
  const here = `http://127.0.0.1:${server.address().port}`;
  return {
    addresses: Object.fromEntries(
      Object.keys(HOSTS).map((host) => [`https://${host}`, `${here}/${host}`]),
    ),
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
