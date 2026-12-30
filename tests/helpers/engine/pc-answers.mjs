// The pretend computer of a test for the Rust engine, which runs in a process of its own: it asks over
// a connection for what the Node engine calls, the `deps` of a check. Each question is a line, and so
// is its answer (src/engine/src/setup/stand_ins.rs).
import { once } from 'node:events';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { catalogFor } from '../../../src/core/setup/manifest.ts';
import { getEnv, setEnginePath } from '../../../src/core/system/environment.ts';
import { paseoCli } from '../../../src/core/system/paseo-cli.ts';

/**
 * Answers for `deps` on the port `pc.port`; `pc` is what the engine gets as its stand-in. `failed`
 * says whether a question failed. Nothing here keeps the test's process alive.
 */
export async function answerFor(deps, asked = { items: catalogFor(deps.platform).items }) {
  let failed = false;
  const lines = new Set();
  const server = net.createServer((line) => {
    lines.add(line.unref());
    const answers = answersOf(deps, asked);
    line.on('error', () => {}); // The engine was killed.
    line.on('close', () => {
      lines.delete(line);
      answers.end();
    });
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
  await once(server.listen(0, '127.0.0.1').unref(), 'listening');
  const { concurrency, home, platform, timeouts } = deps;
  return {
    pc: { port: server.address().port, platform, home, concurrency, ...timeouts },
    failed: () => failed,
    close() {
      server.close();
      for (const line of lines) line.destroy();
    },
  };
}

function answersOf(deps, asked) {
  let ended = false;
  let giveBack = () => {};
  let held;
  return {
    items: () => asked,
    variable: ({ name }) => getEnv(deps.env, name) || undefined,
    // The PATH of this process is the engine's own, which sets it itself.
    takePath: ({ path }) => {
      if (deps.env === process.env) return false;
      setEnginePath(deps.env, path);
      return true;
    },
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
    // Without one of the test's the engine has its own.
    lock: () =>
      !!deps.exclusive &&
      new Promise((resolve, reject) => {
        const untilGivenBack = (done) => {
          giveBack = done;
          if (ended) done();
          resolve(true);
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
