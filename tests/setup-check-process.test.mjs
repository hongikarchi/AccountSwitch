import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { engineTests, openPage, ENGINE, startEngine } from './helpers/engine/start-engine.mjs';
import { catalogFor } from './helpers/setup-facts.mjs';

const { test } = engineTests();

// A setup check by the engine's own program, on a scratch home (SPEC 3.4). It looks at the programs of
// this computer, as any check does, and changes nothing.

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-check-process-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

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

test("the engine's program checks everything and ends", real, async () => {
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
  const { stdout } = await promisify(execFile)(ENGINE, ['--setup-check'], { env });
  const { results } = JSON.parse(stdout).report;
  assert.deepEqual(
    results.map(({ id }) => id),
    catalogFor(process.platform).items.map(({ id }) => id),
  );
  const claude = results.find(({ id }) => id === 'claude');
  assert.deepEqual([claude.status, claude.foundVersion], ['installed', '9.8.7']);
  assert.equal(results.find(({ id }) => id === 'ai-settings').status, 'missing');
});

for (const end of ['is told to stop', 'is killed'])
  test(`nothing of a check is left when the engine ${end}`, real, async (t) => {
    const { claude, ...on } = computer(hangs);
    const app = await startEngine(on);
    const kill = () => alive(app.pid) && process.kill(app.pid, 'SIGKILL');
    t.after(kill);
    const ask = await openPage(app);
    const asked = ask('POST', '/api/v1/setup/check', {}).catch(() => {}); // Killed, it answers nothing.
    const [pid, parent] = await until(claude, 'the check has started its command');
    t.after(() => alive(pid) && process.kill(pid));
    if (end === 'is killed') {
      kill();
      await assert.rejects(app.close(), /did not end well/);
      // The parent is the engine, and on Windows the shim, its command.
      await until(() => !alive(parent), 'the check is gone');
      // What the engine started stays there on macOS, and what the shim started on Windows (SPEC 3.4).
      return;
    }
    await app.close();
    assert.equal(alive(pid), false);
    assert.equal((await asked)?.[0], 409);
    assert.equal(app.log().trim(), app.line); // It was asked to end, so nothing went wrong.
  });
