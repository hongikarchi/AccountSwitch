// The checks of the setup by the engine under test (ADR-061), on the pretend computer of a test: its
// `deps`, which the Node engine calls. The Rust one runs in a process of its own and asks for the same
// over a connection, a line for each question and each answer (src/engine/src/setup/stand_ins.rs).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { catalogFor } from '../../../src/core/setup/manifest.ts';
import { runChecks as nodeChecks } from '../../../src/core/setup/run-checks.ts';
import { getEnv, setEnginePath } from '../../../src/core/system/environment.ts';
import { paseoCli } from '../../../src/core/system/paseo-cli.ts';
import { engine, RUST_ENGINE } from './start-engine.mjs';

/** As `runChecks` of run-checks.ts. */
export const runChecks = engine === 'rust' ? rustChecks : nodeChecks;

async function rustChecks(
  deps,
  items = catalogFor(deps.platform).items,
  { requireCommand = false } = {},
) {
  let failed = false;
  const lines = new Set();
  const server = net.createServer((line) => {
    lines.add(line);
    const answers = answersOf(deps, { items, requireCommand });
    line.on('close', answers.end);
    const questions = createInterface(line);
    questions.on('error', () => {}); // One that was given up ends with the engine.
    questions.on('line', async (question) => {
      const { ask, ...about } = JSON.parse(question);
      const answer = await Promise.resolve()
        .then(() => answers[ask](about))
        .then(
          (answer) => ({ answer }),
          (error) => {
            failed = true;
            return { failed: String(error) };
          },
        );
      if (!line.destroyed) line.write(JSON.stringify(answer) + '\n');
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  try {
    const { concurrency, home, platform, timeouts } = deps;
    const pc = { port: server.address().port, platform, home, concurrency, ...timeouts };
    const child = spawn(RUST_ENGINE, ['--setup-check'], {
      env: {
        SystemRoot: process.env.SystemRoot,
        ACCOUNTSWITCH_DATA: join(tmpdir(), 'accountswitch-no-such-data'),
        ACCOUNTSWITCH_TEST_STAND_INS: JSON.stringify({ pc }),
      },
      windowsHide: true,
    });
    const [output, errors] = await Promise.all([text(child.stdout), text(child.stderr)]);
    // It says something there only when a question failed, or when it is wrong itself.
    if (errors && !failed) throw new Error(errors);
    return JSON.parse(output).report;
  } finally {
    server.close();
    for (const line of lines) line.destroy();
  }
}

function answersOf(deps, asked) {
  let ended = false;
  let giveBack = () => {};
  let held;
  return {
    items: () => asked,
    variable: ({ name }) => getEnv(deps.env, name) || undefined,
    takePath: ({ path }) => setEnginePath(deps.env, path),
    startPath: () => deps.startPath,
    dataDirectory: () => deps.dataDirectory,
    exists: ({ path }) => deps.exists(path),
    listFolders: ({ path }) => deps.listFolders(path),
    listFiles: ({ path }) => deps.listFiles(path),
    readFile: ({ path }) => deps.readFile(path)?.toString('base64'),
    readFileLater: async ({ path }) =>
      (await deps.readFileLater(path).catch(() => undefined))?.toString('base64'),
    executable: ({ provider }) => deps.executable(provider),
    paseo: () => {
      const cli = paseoCli(deps)?.([]);
      return cli && { program: cli.program, before: cli.args, asNode: !!cli.env.PASEO_NODE_ENV };
    },
    environment: () => deps.env,
    run: ({ cwd, ...request }) => deps.run({ ...request, ...(cwd ? { cwd } : {}) }),
    lock: () =>
      new Promise((resolve, reject) => {
        const untilGivenBack = (done) => {
          giveBack = done;
          if (ended) done();
          resolve();
        };
        held = deps.exclusive(() => new Promise(untilGivenBack));
        held.catch(reject);
      }),
    unlock: () => {
      giveBack();
      return held;
    },
    end: () => {
      ended = true;
      giveBack();
    },
  };
}
