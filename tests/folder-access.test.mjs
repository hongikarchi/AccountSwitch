// #364, SPEC 2.5, ADR-043: the data folder is for this user, the system and administrators, and a
// second start shows the running app only when that process listens on the port. Everything runs in
// scratch folders; the server that is started gets a scratch home and no real CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataFolder } from '../src/server/data-folder.ts';
import { keepToUser } from '../src/server/folder-access.ts';
import { runningApp } from '../src/server/running-app.ts';

const MAIN = fileURLToPath(new URL('../src/server/main.ts', import.meta.url));
const windows = process.platform === 'win32';
const onWindows = { skip: !windows && 'Windows permissions' };
const USERS = '*S-1-5-32-545'; // the group Users, by SID

const icacls = (...args) =>
  execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, args, { stdio: 'pipe' });

/** What Windows has for a path: "D:PAI(A;OICI;FA;;;SY)…". */
function permissions(path) {
  const list = path + '.list';
  icacls(path, '/save', list, '/Q');
  const text = readFileSync(list, 'utf16le');
  rmSync(list);
  return text.split('\r\n').find((line) => line.startsWith('D:'));
}
const names = (path) =>
  [...permissions(path).matchAll(/;;;([^;)]+)/g)].map((entry) => entry[1]).sort();
const own = (path) => /\(A;(?:(?!ID)[A-Z])*;/.test(permissions(path));

/**
 * A home with one more entry that what is inside takes over, and a data folder in the usual place.
 * `run` calls `keepToUser` as the server does, with that home.
 */
async function home() {
  const root = await mkdtemp(join(tmpdir(), 'accountswitch-access-'));
  if (windows) icacls(root, '/grant', `${USERS}:(OI)(CI)RX`, '/Q');
  const directory = dataFolder({ LOCALAPPDATA: root }, 'win32');
  const account = join(directory, 'profiles', 'a1');
  mkdirSync(account, { recursive: true });
  const login = join(account, 'auth.json');
  writeFileSync(login, '{}');
  const run = async (folder = directory) => {
    const before = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = root;
    try {
      await keepToUser(folder, join(folder, 'launch.json'));
    } finally {
      process.env.LOCALAPPDATA = before;
    }
  };
  return { root, directory, account, login, run };
}

test(
  'the data folder and all inside it are for the user, the system and administrators',
  onWindows,
  async () => {
    const { root, directory, account, login, run } = await home();
    assert.ok(names(login).includes('BU'), 'the entry of the home');
    // Entries of its own on a file, and a folder that takes nothing from above.
    icacls(login, '/grant', `${USERS}:R`, '/Q');
    const apart = join(account, 'apart');
    mkdirSync(apart);
    writeFileSync(join(apart, 'kept.json'), '{}');
    icacls(apart, '/inheritance:d', '/Q');

    await run();
    const three = names(directory);
    assert.equal(three.length, 3);
    assert.ok(three.includes('SY') && three.includes('BA') && !three.includes('BU'));
    assert.match(permissions(directory), /^D:P/, 'nothing comes from the home');
    for (const path of [
      join(directory, 'profiles'),
      account,
      login,
      apart,
      join(apart, 'kept.json'),
    ]) {
      assert.deepEqual(names(path), three, path);
      assert.ok(!own(path), `${path} follows the folder`);
    }
    // Made later: the same, without another start.
    const later = join(account, 'sessions');
    mkdirSync(later);
    writeFileSync(join(later, 'new.json'), '{}');
    assert.deepEqual(names(join(later, 'new.json')), three);
    assert.equal(readFileSync(login, 'utf8'), '{}');
    assert.ok(names(root).includes('BU'), 'the home itself is as it was');
  },
);

test(
  'a later start changes nothing, and takes in a login that was moved there',
  onWindows,
  async () => {
    const { root, directory, account, login, run } = await home();
    await run();
    const three = names(directory);
    // Not looked into again: an entry given outside `profiles` after the first start stays.
    const notes = join(directory, 'notes.txt');
    writeFileSync(notes, '');
    icacls(notes, '/grant', `${USERS}:R`, '/Q');
    await run();
    assert.ok(names(notes).includes('BU'));

    const outside = join(root, 'auth.json');
    writeFileSync(outside, '{"moved":true}');
    renameSync(outside, login);
    assert.ok(names(login).includes('BU'), 'a move keeps the permissions');
    await run();
    assert.deepEqual(names(login), three);
    assert.equal(readFileSync(login, 'utf8'), '{"moved":true}');
    assert.ok(existsSync(account));
  },
);

test('a link inside is left alone, and so is what it points to', onWindows, async () => {
  const { root, directory, account, login, run } = await home();
  const outside = join(root, 'elsewhere');
  mkdirSync(outside);
  const file = join(outside, 'file.txt');
  writeFileSync(file, '');
  icacls(file, '/grant', `${USERS}:R`, '/Q');
  const before = [permissions(outside), permissions(file)];
  symlinkSync(outside, join(account, 'linked'), 'junction');
  symlinkSync(outside, join(directory, 'linked'), 'junction');
  icacls(login, '/grant', `${USERS}:R`, '/Q');

  await run();
  assert.deepEqual([permissions(outside), permissions(file)], before);
  assert.deepEqual(names(login), names(directory), 'the files beside it are done');
  await run();
  assert.deepEqual([permissions(outside), permissions(file)], before);
});

test('what WebView2 set in its folder stays', onWindows, async () => {
  const { directory, run } = await home();
  const inner = join(directory, 'webview', 'inner');
  mkdirSync(inner, { recursive: true });
  icacls(inner, '/grant', '*S-1-15-2-1:(OI)(CI)RX', '/Q');
  await run();
  assert.ok(names(inner).includes('AC'), 'its own entry');
  assert.ok(!names(inner).includes('BU'), 'nothing from the home');
});

test(
  'in a chosen folder that holds other things only the app’s own are set',
  onWindows,
  async () => {
    const { root, run } = await home();
    const chosen = join(root, 'chosen');
    mkdirSync(join(chosen, 'photos'), { recursive: true });
    writeFileSync(join(chosen, 'letter.txt'), '');
    const others = [chosen, join(chosen, 'photos'), join(chosen, 'letter.txt')];
    const before = others.map(permissions);
    await run(chosen);
    assert.deepEqual(others.map(permissions), before);
    for (const name of ['profiles', 'launch.json']) {
      assert.match(permissions(join(chosen, name)), /^D:P/, name);
      assert.ok(!names(join(chosen, name)).includes('BU'), name);
    }
    // The app can still write both, and a file made later in `profiles` follows it.
    writeFileSync(join(chosen, 'launch.json'), '{"pid":1}');
    assert.equal(readFileSync(join(chosen, 'launch.json'), 'utf8'), '{"pid":1}');
    writeFileSync(join(chosen, 'profiles', 'profiles.json'), '{}');
    assert.ok(!names(join(chosen, 'profiles', 'profiles.json')).includes('BU'));

    const empty = join(root, 'empty');
    mkdirSync(empty);
    await run(empty);
    assert.match(permissions(empty), /^D:P/, 'an empty one is the app’s');
  },
);

test('when the system’s program does not run the folder stays usable', onWindows, async () => {
  const { directory, login, run } = await home();
  const before = permissions(directory);
  const root = process.env.SystemRoot;
  process.env.SystemRoot = join(directory, 'nowhere');
  try {
    await assert.rejects(run());
  } finally {
    process.env.SystemRoot = root;
  }
  assert.equal(permissions(directory), before);
  writeFileSync(login, '{"still":true}');
});

test('the data folder has mode 700', { skip: windows && 'modes' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'accountswitch-access-'));
  const mode = (path) => statSync(path).mode & 0o777;
  const empty = join(root, 'empty');
  mkdirSync(empty, { mode: 0o755 });
  await keepToUser(empty, join(empty, 'launch.json'));
  assert.equal(mode(empty), 0o700);

  const chosen = join(root, 'chosen');
  mkdirSync(join(chosen, 'photos'), { recursive: true, mode: 0o755 });
  writeFileSync(join(chosen, 'launch.json'), '{}', { mode: 0o644 });
  const before = [mode(chosen), mode(join(chosen, 'photos'))];
  await keepToUser(chosen, join(chosen, 'launch.json'));
  assert.deepEqual([mode(chosen), mode(join(chosen, 'photos'))], before);
  assert.equal(mode(join(chosen, 'profiles')), 0o700);
  assert.equal(mode(join(chosen, 'launch.json')), 0o600);
});

/** Something that listens on a free port of 127.0.0.1 in this process, and what it was sent. */
async function listener() {
  let received = 0;
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (data) => {
      received += data.length;
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    received: () => received,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('the running app is the process that listens on the port in launch.json', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-running-'));
  const file = join(directory, 'launch.json');
  const { port, close } = await listener();
  const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}/#token_-1`;
  try {
    assert.equal(await runningApp(file), undefined, 'no file');
    writeFileSync(file, JSON.stringify({ url, pid: process.pid }));
    assert.equal(await runningApp(file), url);
    for (const other of [
      { url, pid: idle.pid }, // it lives, and does not listen there
      { url, pid: 0 },
      { url },
      { url: `http://localhost:${port}/#token`, pid: process.pid },
      { url: `http://127.0.0.1:${port}/`, pid: process.pid },
      { url: `http://127.0.0.1:${port}/x#token`, pid: process.pid },
      { url: `http://127.0.0.1:${port}@example.com/#token`, pid: process.pid },
    ]) {
      writeFileSync(file, JSON.stringify(other));
      assert.equal(await runningApp(file), undefined, JSON.stringify(other));
    }
    writeFileSync(file, '');
    assert.equal(await runningApp(file), undefined, 'an empty file');
  } finally {
    idle.kill();
    await close();
  }
});

/** `main.ts` under the window program, with a scratch home. Its first line, and an end to it. */
async function start(root, directory) {
  const cli = join(root, 'no-cli.exe');
  const child = spawn(process.execPath, [MAIN, '--desktop'], {
    env: {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      LOCALAPPDATA: root,
      APPDATA: root,
      CLAUDE_CONFIG_DIR: join(root, '.claude'),
      CODEX_HOME: join(root, '.codex'),
      ACCOUNTSWITCH_CLAUDE_PATH: cli,
      ACCOUNTSWITCH_CODEX_PATH: cli,
      ACCOUNTSWITCH_DATA: directory,
    },
  });
  let errors = '';
  child.stderr.on('data', (chunk) => (errors += chunk));
  const ended = new Promise((resolve) => child.on('close', resolve));
  const line = await new Promise((resolve, reject) => {
    let text = '';
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (text.includes('\n')) resolve(text.split('\n')[0].trim());
    });
    void ended.then((code) => reject(new Error(`ended with ${code}: ${errors}`)));
  });
  return {
    line,
    pid: child.pid,
    ended,
    errors: () => errors,
    stop: () => {
      child.stdin.end();
      return ended;
    },
  };
}

// Not on macOS, where the server looks into the login keychain, which a scratch home may not change.
const noKeychain = { skip: !windows && 'the login keychain' };
test(
  'a second start shows the running app, and starts one when another program has the port',
  noKeychain,
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'accountswitch-start-'));
    const directory = join(root, 'AccountSwitch');
    mkdirSync(directory);
    const file = join(directory, 'launch.json');
    const other = await listener();
    // The process lives and something answers on the port, but it is not that process.
    const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    writeFileSync(
      file,
      JSON.stringify({ url: `http://127.0.0.1:${other.port}/#stale`, pid: idle.pid }),
    );
    let first;
    try {
      first = await start(root, directory);
      const url = /^AccountSwitch launch: (http:\/\/127\.0\.0\.1:\d+\/#[\w-]+)$/.exec(
        first.line,
      )?.[1];
      assert.ok(url, first.line);
      assert.doesNotMatch(first.errors(), /permissions of the data folder/);
      assert.equal(other.received(), 0, 'nothing went to the other program');
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { url, pid: first.pid });
      assert.deepEqual(names(file), names(directory));

      const second = await start(root, directory);
      assert.equal(second.line, `AccountSwitch attached: ${url}`);
      assert.equal(await second.ended, 0);
    } finally {
      idle.kill();
      await first?.stop();
      await other.close();
    }
  },
);
