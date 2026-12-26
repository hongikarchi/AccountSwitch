import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { realCheckDeps } from '../src/core/setup/check-deps.ts';
import { checkInOwnProcess } from '../src/core/setup/check-process.ts';
import { catalogFor } from '../src/core/setup/manifest.ts';
import { SetupService } from '../src/core/setup/service.ts';
import { signedInServer } from './helpers/signed-in-server.mjs';

// A setup check in a process of its own (SPEC 3.4, ADR-052): with a stand-in for that process, then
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
    program.splice(0, 3, node, FAKE, 'answers');
    assert.equal((await service.check()).results.length, 1);
    await service.close();
    assert.equal(alive(started().pid), false);
  });

test('the page gets the answer of a failed check, and the app goes on', async () => {
  const { checks, program } = engine('dies');
  const server = await signedInServer({ setupChecks: checks, setupCheckProgram: program });
  try {
    const failed = await server.call('/setup/check', {});
    assert.deepEqual(failed, { status: 500, body: { code: 'INTERNAL_ERROR' } });
    assert.match(server.logged.join('\n'), /ended without an answer, exit code 3/);
    program[2] = 'answers';
    assert.equal((await server.call('/setup/check', {})).status, 200);
  } finally {
    await server.close();
  }
});

test('a process that hangs gives the lock back first, then fails the check and is killed', async () => {
  const { checks, program, exclusive, process } = engine('hangs with the lock');
  let asked = false;
  const deps = realCheckDeps({
    ...checks,
    exclusive: (task) => {
      asked = true;
      return exclusive(task);
    },
  });
  const limits = { checkMs: 4000, lockMs: 100, stopMs: 100 };
  const { signal } = new AbortController();
  const { report, ended } = checkInOwnProcess(program, deps, signal, limits);
  const failed = assert.rejects(report, /did not answer/);
  await until(() => asked, 'it asks for the lock');
  await exclusive(async () => {});
  assert.ok(alive(process().pid));
  await failed;
  await ended;
  assert.equal(alive(process().pid), false);
});

// --- The engine's own program, on a scratch home. It looks at the programs of this computer, as any
// check does, and changes nothing.

const real = { skip: !['win32', 'darwin'].includes(process.platform), timeout: 120_000 };

/** `claude` and `codex` are a stand-in that prints a version, or stays until it is killed. */
function computer(claudeDoes) {
  const directory = scratch();
  const home = join(directory, 'home');
  mkdirSync(home);
  const script = join(directory, 'claude.mjs');
  const file = join(directory, 'claude.json');
  writeFileSync(
    script,
    claudeDoes === 'hangs'
      ? `import { writeFileSync } from 'node:fs';
         writeFileSync(${JSON.stringify(file)}, JSON.stringify([process.pid, process.ppid]));
         setInterval(() => {}, 1000);`
      : `console.log('9.8.7 (Claude Code)');`,
  );
  const windows = process.platform === 'win32';
  const program = join(directory, windows ? 'claude.cmd' : 'claude');
  const node = process.execPath;
  writeFileSync(
    program,
    windows ? `@"${node}" "${script}"\r\n` : `#!/bin/sh\nexec "${node}" "${script}"\n`,
  );
  chmodSync(program, 0o755);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'roaming'),
    LOCALAPPDATA: join(home, 'local'),
    CLAUDE_CONFIG_DIR: join(home, 'claude'),
    CODEX_HOME: join(home, 'codex'),
    ACCOUNTSWITCH_DATA: join(directory, 'data'),
    ACCOUNTSWITCH_CLAUDE_PATH: program,
    ACCOUNTSWITCH_CODEX_PATH: program,
  };
  return { env, home, claude: () => written(file) };
}

test("the engine's program checks everything and ends", real, async () => {
  const { env, home } = computer('prints a version');
  const service = new SetupService(env.ACCOUNTSWITCH_DATA, queue(), { env, home }, {}, [
    process.execPath,
    MAIN,
    '--setup-check',
  ]);
  const { results } = await service.check();
  assert.deepEqual(
    results.map(({ id }) => id),
    catalogFor(process.platform).items.map(({ id }) => id),
  );
  const claude = results.find(({ id }) => id === 'claude');
  assert.deepEqual([claude.status, claude.foundVersion], ['installed', '9.8.7']);
  assert.equal(results.find(({ id }) => id === 'ai-settings').status, 'missing');
  await service.close();
});

for (const end of ['is told to stop', 'is killed'])
  test(`nothing of a check is left when the engine ${end}`, real, async () => {
    const { env, claude } = computer('hangs');
    const app = spawn(process.execPath, [MAIN, '--desktop'], {
      env,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const [line] = await new Promise((resolve) =>
      createInterface({ input: app.stdout }).once('line', (...found) => resolve(found)),
    );
    const { origin, hash } = new URL(line.split('launch: ')[1]);
    const session = await fetch(origin + '/api/v1/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ token: hash.slice(1) }),
    });
    const Cookie = session.headers.get('set-cookie').split(';')[0];
    const asked = fetch(origin + '/api/v1/setup/check', {
      method: 'POST',
      headers: { Cookie, Origin: origin },
    }).catch(() => {});
    const [pid, parent] = await until(claude, 'the check has started its command');
    const gone = new Promise((resolve) => app.once('exit', resolve));
    if (end === 'is killed') app.kill('SIGKILL');
    else app.stdin.end();
    await gone;
    await asked;
    if (end === 'is killed') {
      // Nobody waited. The parent is the check on macOS, and on Windows the shim, its command.
      await until(() => !alive(parent), 'the check is gone');
      // What a shim started stays there until it is done, as it always did.
      if (process.platform === 'win32') process.kill(pid);
      await until(() => !alive(pid), 'its command is gone');
    }
    assert.equal(alive(pid), false);
  });
