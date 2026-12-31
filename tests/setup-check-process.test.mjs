import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { realCheckDeps } from '../src/core/setup/check-deps.ts';
import { checkInOwnProcess } from '../src/core/setup/check-process.ts';
import { SetupService } from '../src/core/setup/service.ts';
import {
  engine as tested,
  engineTests,
  RUST_ENGINE,
  startEngine,
} from './helpers/engine/start-engine.mjs';
import { catalogFor } from './helpers/setup-facts.mjs';

const { test: engineTest } = engineTests();
/** The Rust engine checks without a process (ADR-061); its own tests are in setup-engine.test.mjs. */
const nodeTest = tested === 'rust' ? test.skip : test;

// A setup check in a process of its own (SPEC 3.4, ADR-053): with a stand-in for that process, then
// with the engine's own program.

const FAKE = fileURLToPath(new URL('./helpers/fake-setup-check.mjs', import.meta.url));
const MAIN = fileURLToPath(new URL('../src/server/main.ts', import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-check-process-')));
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

let folders = 0;
function scratch() {
  const directory = join(root, String(folders++));
  mkdirSync(directory);
  return directory;
}
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
async function until(what, name) {
  for (const end = Date.now() + 20_000; Date.now() < end; ) {
    const value = what();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Waited too long: ' + name);
}
/** What a stand-in wrote about itself; undefined while it has not. */
const written = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
/** Signs in as the page does. What comes back asks as the page does. */
async function page({ url, launchUrl }) {
  const session = await fetch(url + '/api/v1/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url },
    body: JSON.stringify({ token: new URL(launchUrl).hash.slice(1) }),
  });
  const headers = { Cookie: session.headers.get('set-cookie').split(';')[0], Origin: url };
  return async (method, path) => {
    const response = await fetch(url + '/api/v1' + path, { method, headers });
    return { status: response.status, body: await response.json() };
  };
}
/** One task at a time, as `DefaultLogin.exclusive`. */
function queue() {
  let last = Promise.resolve();
  return (task) => (last = last.then(task, task));
}

/** An engine whose checks run in the stand-in that `does` this. */
function engine(does) {
  const directory = scratch();
  const file = join(directory, 'check.json');
  const env = { ...process.env, FAKE_CHECK_FILE: file, CODEX_HOME: 'x', ANTHROPIC_API_KEY: 'x' };
  const commands = [];
  const checks = {
    platform: 'win32',
    env,
    run: async (request) => {
      commands.push(request);
      return { code: 1, stdout: '', stderr: '', timedOut: false };
    },
  };
  const program = [process.execPath, FAKE, does];
  const exclusive = queue();
  const service = new SetupService(directory, exclusive, checks, {}, program);
  return { directory, commands, checks, program, exclusive, service, process: () => written(file) };
}

test('what the process answers is the check, and nothing of it runs in the engine', async () => {
  const { directory, commands, checks, exclusive, service, process } = engine('answers');
  const both = [service.check(), service.check({ record: true })];
  const [first, second] = await Promise.all(both);
  assert.equal(first, second);
  assert.equal(first.results[0].message, '한글');
  assert.deepEqual(commands, []);
  assert.equal((await service.overview()).lastCheck, first);
  assert.equal(existsSync(join(directory, 'setup-state.json')), true);
  // The engine takes the PATH over, in whatever case its name is written.
  const path = Object.keys(checks.env).find((name) => name.toLowerCase() === 'path');
  assert.equal(checks.env[path], 'C:\\Fresh');
  await exclusive(async () => {}); // The lock is free again.
  await service.close();
  const { pid, env } = process();
  assert.equal(alive(pid), false);
  assert.deepEqual([env.CODEX_HOME, env.ANTHROPIC_API_KEY], [undefined, undefined]);
});

for (const does of [
  'dies',
  'dies with the lock',
  'answers no JSON',
  'answers another shape',
  'is not there',
])
  test(`a process that ${does} is a failed check; the lock and the next check are free`, async () => {
    const { directory, exclusive, program, service, process: started } = engine(does);
    const [node] = program;
    if (does === 'is not there') program[0] = join(directory, 'nothing.exe');
    await assert.rejects(service.check(), /The setup check/);
    await exclusive(async () => {});
    assert.equal((await service.overview()).lastCheck, null);
    const failed = started()?.pid;
    program.splice(0, 3, node, FAKE, 'answers');
    assert.equal((await service.check()).results.length, 1);
    await service.close();
    // The first one too, which may not have been gone when the second began.
    for (const pid of [failed, started().pid]) assert.equal(!!pid && alive(pid), false);
  });

nodeTest('the page gets the answer of a failed check, and the app goes on', async () => {
  const directory = scratch();
  const app = await startEngine({
    directory,
    env: { FAKE_CHECK_FILE: join(directory, 'check.json') },
    standIns: { setupCheck: [process.execPath, FAKE, 'dies'] },
  });
  try {
    const ask = await page(app);
    const failed = { status: 500, body: { code: 'INTERNAL_ERROR' } };
    assert.deepEqual(await ask('POST', '/setup/check'), failed);
    assert.match(app.log(), /ended without an answer, exit code 3/);
    const { status, body } = await ask('GET', '/setup');
    assert.deepEqual([status, body.lastCheck], [200, null]);
  } finally {
    await app.close();
  }
});

nodeTest('a program that a check finds in a new PATH is found by the engine too', async () => {
  const directory = scratch();
  const folder = join(directory, '새 폴더');
  mkdirSync(folder);
  writeFileSync(join(folder, process.platform === 'win32' ? 'codex.exe' : 'codex'), '');
  const app = await startEngine({
    directory,
    env: {
      ACCOUNTSWITCH_CODEX_PATH: '',
      FAKE_CHECK_FILE: join(directory, 'check.json'),
      FAKE_CHECK_PATH: folder,
    },
    standIns: { setupCheck: [process.execPath, FAKE, 'answers'] },
  });
  try {
    const ask = await page(app);
    const isThere = async () => (await ask('GET', '/launcher')).body.installed['codex-cli'];
    assert.equal(await isThere(), false);
    assert.equal((await ask('POST', '/setup/check')).status, 200);
    assert.equal(await isThere(), true);
  } finally {
    await app.close();
  }
});

for (const [does, limit, why] of [
  ['hangs', { checkMs: 100 }, /did not answer/],
  ['hangs with the lock', { lockMs: 100 }, /kept the lock/],
])
  test(`a process that ${does} is killed, and only then the lock is free`, async () => {
    const { checks, program, exclusive, process } = engine(does);
    let asked = false;
    const deps = realCheckDeps({
      ...checks,
      exclusive: (task) => {
        asked = true;
        return exclusive(task);
      },
    });
    const limits = { checkMs: 60_000, lockMs: 60_000, stopMs: 100, ...limit };
    const { signal } = new AbortController();
    const { report, ended } = checkInOwnProcess(program, deps, signal, limits);
    await assert.rejects(report, why);
    assert.equal(asked, does === 'hangs with the lock');
    await exclusive(async () => asked && assert.equal(alive(process().pid), false));
    await ended;
    assert.equal(!!process() && alive(process().pid), false);
  });

// --- The engine's own program, on a scratch home. It looks at the programs of this computer, as any
// check does, and changes nothing.

const real = { skip: !['win32', 'darwin'].includes(process.platform), timeout: 120_000 };

const version = "console.log('9.8.7 (Claude Code)');";
const windows = process.platform === 'win32';

/** A scratch home whose `codex` prints a version, and whose `claude` does this. */
function computer(claudeDoes = () => version) {
  const directory = scratch();
  const home = join(directory, 'home');
  mkdirSync(home);
  const file = join(directory, 'claude.json');
  const program = (name, text) => {
    const script = join(directory, name + '.mjs');
    writeFileSync(script, text);
    const path = join(directory, windows ? name + '.cmd' : name);
    const node = `"${process.execPath}"`;
    // cmd reads the file in the system's code page, not in UTF-8, so it holds no path of the test.
    const shim = `@${node} "%~dp0${name}.mjs"\r\n`;
    writeFileSync(path, windows ? shim : `#!/bin/sh\nexec ${node} "${script}"\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const env = {
    ACCOUNTSWITCH_CLAUDE_PATH: program('claude', claudeDoes(file)),
    ACCOUNTSWITCH_CODEX_PATH: program('codex', version),
  };
  return { directory: join(directory, 'data'), home, env, claude: () => written(file) };
}
/** Writes its own process number and its parent's down, and stays until it is killed. */
const hangs = (file) => `import { writeFileSync } from 'node:fs';
  writeFileSync(${JSON.stringify(file)}, JSON.stringify([process.pid, process.ppid]));
  setInterval(() => {}, 1000);`;

engineTest("the engine's program checks everything and ends", real, async () => {
  const { directory, home, env: programs } = computer();
  const env = {
    ...process.env,
    ...programs,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'roaming'),
    LOCALAPPDATA: join(home, 'local'),
    CLAUDE_CONFIG_DIR: join(home, 'claude'),
    CODEX_HOME: join(home, 'codex'),
    ACCOUNTSWITCH_DATA: directory,
  };
  const { results } = await (tested === 'rust' ? rustCheck(env) : nodeCheck(directory, env));
  assert.deepEqual(
    results.map(({ id }) => id),
    catalogFor(process.platform).items.map(({ id }) => id),
  );
  const claude = results.find(({ id }) => id === 'claude');
  assert.deepEqual([claude.status, claude.foundVersion], ['installed', '9.8.7']);
  assert.equal(results.find(({ id }) => id === 'ai-settings').status, 'missing');
});
async function rustCheck(env) {
  const { stdout } = await promisify(execFile)(RUST_ENGINE, ['--setup-check'], { env });
  return JSON.parse(stdout).report;
}
async function nodeCheck(directory, env) {
  const program = [process.execPath, MAIN, '--setup-check'];
  const service = new SetupService(directory, queue(), { env, home: env.HOME }, {}, program);
  try {
    return await service.check();
  } finally {
    await service.close();
  }
}

for (const end of ['is told to stop', 'is killed'])
  engineTest(`nothing of a check is left when the engine ${end}`, real, async (t) => {
    const { claude, ...on } = computer(hangs);
    const app = await startEngine(on);
    const kill = () => alive(app.pid) && process.kill(app.pid, 'SIGKILL');
    t.after(kill);
    const ask = await page(app);
    const asked = ask('POST', '/setup/check').catch(() => {}); // Killed, it answers nothing.
    const [pid, parent] = await until(claude, 'the check has started its command');
    t.after(() => alive(pid) && process.kill(pid));
    if (end === 'is killed') {
      kill();
      await assert.rejects(app.close(), /did not end well/);
      // The parent is the check on macOS, in Rust the engine, and on Windows the shim, its command.
      await until(() => !alive(parent), 'the check is gone');
      // What the shim started stays there, as with every command of the engine (SPEC 3.4). So does
      // the command itself on macOS, where the Rust engine has no process that would end it.
      if (!windows && tested === 'node') await until(() => !alive(pid), 'its command is gone');
      return;
    }
    await app.close();
    assert.equal(alive(pid), false);
    assert.equal((await asked)?.status, 409);
    assert.equal(app.log().trim(), app.line); // It was asked to end, so nothing went wrong.
  });
