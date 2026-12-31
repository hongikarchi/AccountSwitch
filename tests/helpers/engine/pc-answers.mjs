// The pretend computer of a test for the Rust engine, which runs in a process of its own: it asks over
// a connection for what the Node engine calls, the `deps` of a check and the files of an install. Each
// question is a line, and so is its answer (src/engine/src/setup/stand_ins.rs).
import { once } from 'node:events';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { posix, win32 } from 'node:path';
import { variable } from '../check-deps.mjs';
import { catalogFor, values } from '../setup-facts.mjs';

/**
 * Answers for `deps` on the port `pc.port`; `pc` is what the engine gets as its stand-in. `failed`
 * says whether a question failed. Nothing here keeps the test's process alive. `run` is for installs:
 * the `files` they work with (`InstallFiles`), without which the engine has the real ones, and `told`,
 * which hears how the run stands.
 */
export async function answerFor(
  deps,
  asked = { items: catalogFor(deps.platform).items },
  { files, told = () => {} } = {},
) {
  let failed = false;
  // One with the variables of this process stands for those of the engine, which sets its PATH itself.
  const isOwn = deps.env === process.env;
  if (isOwn) deps = { ...deps, env: { ...process.env } };
  const lines = new Set();
  const server = net.createServer((line) => {
    lines.add(line.unref());
    const answers = { ...answersOf(deps, asked, isOwn), ...answersOfRun({ files, told }) };
    line.on('error', () => {}); // The engine was killed.
    line.on('close', () => {
      lines.delete(line);
      answers.end();
    });
    const questions = createInterface(line);
    questions.on('error', () => {}); // One that was given up ends with the engine.
    questions.on('line', async (question) => {
      const { ask, ...about } = JSON.parse(question);
      if (ask === 'stop') return answers.stop();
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
    pc: {
      port: server.address().port,
      platform,
      home,
      concurrency,
      ...timeouts,
      files: !!files,
    },
    failed: () => failed,
    close() {
      server.close();
      for (const line of lines) line.destroy();
    },
  };
}

/** Paseo's command line where Paseo installs, as `paseo_in` of programs.rs finds it on a real computer. */
function paseoOn({ platform, env, home, exists }) {
  const usual = {
    LOCALAPPDATA: `${home}\\AppData\\Local`,
    ProgramFiles: 'C:\\Program Files',
    HOME: home,
  };
  const place = (folder) =>
    folder.replace(/%(\w+)%/, (_, name) => variable(env, name) || usual[name]);
  if (platform === 'darwin') {
    const { everyone, user } = values.macApps;
    const program = [everyone, user]
      .map((folder) => posix.join(place(folder), 'Paseo.app/Contents/Resources/bin/paseo'))
      .find(exists);
    return program && { program, before: [] };
  }
  for (const folder of [values.paseo.user, values.paseo.everyone].map(place)) {
    const program = win32.join(folder, 'Paseo.exe');
    const [runner, cli] = [
      'app.asar.unpacked/dist/daemon/node-entrypoint-runner.js',
      'app.asar/node_modules/@getpaseo/cli/dist/index.js',
    ].map((file) => win32.join(folder, 'resources', file));
    if (!exists(program) || !exists(runner)) continue;
    const before = ['--disable-warning=DEP0040', runner, 'node-script', cli];
    return { program, before, asNode: true };
  }
}

function answersOf(deps, asked, isOwn) {
  let ended = false;
  let giveBack = () => {};
  let held;
  let command;
  return {
    items: () => asked,
    variable: ({ name }) => variable(deps.env, name) || undefined,
    takePath: ({ path }) => {
      deps.env[Object.keys(deps.env).find((name) => /^path$/i.test(name)) ?? 'PATH'] = path;
      return !isOwn;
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
    paseo: () => paseoOn(deps),
    environment: () => deps.env,
    run: ({ cwd, ...request }) => {
      command = new AbortController();
      return deps.run({ ...request, ...(cwd ? { cwd } : {}), signal: command.signal });
    },
    /** The command that this connection waits for is not wanted any more. Gets no answer. */
    stop: () => command.abort(),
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

/** What only a run asks. Bytes go as base64, and an error of a file is an answer too. */
function answersOfRun({ files, told }) {
  const bytes = (text) => Buffer.from(text, 'base64');
  const changes = {
    read: async (path) => (await files.read(path))?.toString('base64'),
    write: (path, content) => void files.write(path, bytes(content)),
    save: (path, content) =>
      files.save(path, new Blob([bytes(content)]).stream(), new AbortController().signal, Infinity),
  };
  return {
    async file({ name, args }) {
      try {
        const value = await (changes[name] ?? files[name])(...args);
        return { value: ['read', 'hash'].includes(name) ? value : undefined };
      } catch (error) {
        return { code: error.code ?? error.message };
      }
    },
    progress: ({ progress }) => told(progress),
  };
}
