// #364, SPEC 2.5, ADR-043: the data folder is for this user, the system and administrators, and a
// second start shows the running app only when that process listens on the port. Everything runs in
// scratch folders; the server that is started gets a scratch home and no real CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, {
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
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { dataFolder } from '../src/server/data-folder.ts';
import { keepToUser } from '../src/server/folder-access.ts';
import { runningApp } from '../src/server/running-app.ts';

const MAIN = fileURLToPath(new URL('../src/server/main.ts', import.meta.url));
const windows = process.platform === 'win32';
const onWindows = { skip: !windows && 'Windows permissions' };
const USERS = '*S-1-5-32-545'; // the group Users, by SID

const roots = [];
async function scratch(name) {
  const root = await mkdtemp(join(tmpdir(), `accountswitch-${name}-`));
  roots.push(root);
  return root;
}
test.after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** Runs `work` with one function of a built-in module replaced, for the code under test too. */
async function replaced(module, name, value, work) {
  const real = module[name];
  module[name] = value(real);
  syncBuiltinESMExports();
  try {
    return await work();
  } finally {
    module[name] = real;
    syncBuiltinESMExports();
  }
}

const icacls = (...args) =>
  execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, args, { stdio: 'pipe' });

/** What Windows has for a path: "D:PAI(A;OICI;FA;;;SY)…". */
function permissions(path) {
  const list = join(tmpdir(), randomUUID() + '.list');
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
  const root = await scratch('access');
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
  'entries of the folder itself for others go, and a second look finds nothing to do',
  onWindows,
  async () => {
    const { directory, login, run } = await home();
    icacls(directory, '/grant', `${USERS}:(OI)(CI)R`, '/grant', '*S-1-1-0:R', '/Q');
    await run();
    assert.equal(names(directory).length, 3);
    assert.deepEqual(names(login), names(directory));
  },
);

test(
  'the user keeps access to a folder where only an entry of their own gives it',
  onWindows,
  async () => {
    const { root, directory, login, run } = await home();
    // What an owner may always do is taken from the user, as on a folder that is somebody else's,
    // and each entry holds for one thing only.
    const whoami = `${process.env.SystemRoot}\\System32\\whoami.exe`;
    const [user] = /S-1-5-21-[\d-]+/.exec(execFileSync(whoami, ['/user'], { encoding: 'utf8' }));
    icacls(directory, '/grant', `*${user}:F`, '/T', '/Q');
    icacls(root, '/grant', '*S-1-3-4:(OI)(CI)R', '/Q');
    icacls(root, '/inheritance:r', '/Q');
    await run();
    writeFileSync(login, '{"still":true}');
    writeFileSync(join(directory, 'new.json'), '');
    assert.match(permissions(directory), /^D:P/);
    assert.equal(names(login).length, 3);
  },
);

test(
  'a folder that names the system and administrators only is not done yet',
  onWindows,
  async () => {
    const { directory, run } = await home();
    let told = false;
    const once =
      (real) =>
      (path, ...rest) => {
        const text = real(path, ...rest);
        if (told || !String(path).endsWith('.tmp') || text.includes('profiles')) return text;
        told = true;
        return 'AccountSwitch\r\nD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)\r\n';
      };
    await replaced(fs, 'readFileSync', once, run);
    assert.ok(told);
    assert.equal(names(directory).length, 3, 'the user was added');
  },
);

test(
  'a folder that cannot be looked at stays usable, and so it does for two starts at once',
  onWindows,
  async () => {
    const { directory, login, run } = await home();
    const blind =
      (real) =>
      (path, ...rest) =>
        String(path).endsWith('.tmp') ? '' : real(path, ...rest);
    await replaced(fs, 'readFileSync', blind, () =>
      assert.rejects(run(), /Not set: AccountSwitch$/),
    );
    writeFileSync(login, '{"still":true}');
    assert.match(permissions(directory), /^D:P/, 'what was set is not taken back');

    const other = await home();
    await Promise.all([other.run(), other.run()]);
    assert.match(permissions(other.directory), /^D:P/);
    assert.equal(names(other.login).length, 3);
  },
);

test('what could not be set in profiles is named by its folder', onWindows, async () => {
  const { directory, account, login, run } = await home();
  const beside = join(account, 'beside.json');
  writeFileSync(beside, '');
  icacls(login, '/grant', `${USERS}:R`, '/Q');
  const noReset = (real) =>
    Object.assign((...args) => real(...args), {
      [promisify.custom]: (program, args, options) =>
        args.includes('/reset')
          ? Promise.reject(new Error('refused'))
          : real[promisify.custom](program, args, options),
    });
  await replaced(childProcess, 'execFile', noReset, () =>
    assert.rejects(run(), { message: 'Not set: profiles\\a1' }),
  );
  assert.equal(names(beside).length, 3);
  assert.match(permissions(directory), /^D:P/);
  await run();
  assert.equal(names(login).length, 3, 'the next start does it');
});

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
  // With a link in `profiles` a later start looks at the folder only, not through the link.
  const notes = join(directory, 'notes.txt');
  writeFileSync(notes, '');
  icacls(notes, '/grant', `${USERS}:R`, '/Q');
  await run();
  assert.ok(names(notes).includes('BU'), 'nothing was done again');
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

test('a file made while the folder is being closed follows it too', onWindows, async () => {
  const { root, directory, run } = await home();
  // Such a file keeps what it got from the folder before; one that is moved in does the same.
  const old = join(root, 'made.json');
  const made = join(directory, 'made.json');
  writeFileSync(old, '{}');
  const meanwhile = (real) =>
    Object.assign((...args) => real(...args), {
      [promisify.custom]: async (program, args, options) => {
        const done = await real[promisify.custom](program, args, options);
        if (args.includes('/inheritance:r')) renameSync(old, made);
        return done;
      },
    });
  await replaced(childProcess, 'execFile', meanwhile, run);
  assert.deepEqual(names(made), names(directory));
});

test(
  'an entry Windows cannot resolve keeps neither the others nor launch.json',
  onWindows,
  async () => {
    const { root, run } = await home();
    const chosen = join(root, 'chosen');
    const profiles = join(chosen, 'profiles');
    mkdirSync(profiles, { recursive: true });
    // An account of an earlier Windows; icacls itself adds no such entry.
    const gone = 'S-1-5-21-1111111111-222222222-333333333-1001';
    const add = `$folder = [IO.DirectoryInfo]$env:FOLDER; $access = $folder.GetAccessControl('Access')
    $who = New-Object Security.Principal.SecurityIdentifier '${gone}'
    $access.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule $who, 'Read', 'Allow'))
    $folder.SetAccessControl($access)`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', add], {
      env: { ...process.env, FOLDER: profiles },
      stdio: 'pipe',
    });
    icacls(profiles, '/grant', `${USERS}:R`, '/grant', '*S-1-1-0:R', '/Q');
    await assert.rejects(run(chosen), { message: 'Not set: profiles' });
    const launch = names(join(chosen, 'launch.json'));
    assert.equal(launch.length, 3);
    assert.deepEqual(names(profiles), [...launch, gone].sort());
  },
);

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

test(
  'the usual folder is the app’s however it is written, and not when it is a link',
  onWindows,
  async () => {
    for (const write of [(path) => path + '\\', (path) => path.toUpperCase()]) {
      const { directory, run } = await home();
      await run(write(directory));
      assert.match(permissions(directory), /^D:P/, write(directory));
    }
    const { root, directory, run } = await home();
    const target = join(root, 'target');
    renameSync(directory, target);
    writeFileSync(join(target, 'letter.txt'), '');
    symlinkSync(target, directory, 'junction');
    const before = [permissions(target), permissions(join(target, 'letter.txt'))];
    await run();
    assert.deepEqual([permissions(target), permissions(join(target, 'letter.txt'))], before);
    assert.match(permissions(join(target, 'profiles')), /^D:P/);
    assert.match(permissions(join(target, 'launch.json')), /^D:P/);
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
  const root = await scratch('access');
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
  const directory = await scratch('running');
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
      { url: 'http://127.0.0.1:99999/#token', pid: process.pid },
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

test('when the system does not say who listens, a port that refuses means not running', async () => {
  const file = join(await scratch('running'), 'launch.json');
  const { port, received, close } = await listener();
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}/#token`, pid: process.pid }));
  const silent = () => (program, args, options, done) => done(new Error('no answer'), '');
  await replaced(childProcess, 'execFile', silent, async () => {
    await assert.rejects(runningApp(file), /no answer/, 'something listens');
    assert.equal(received(), 0, 'it was sent nothing');
    await close();
    assert.equal(await runningApp(file), undefined);
  });
});

/** `main.ts` under the window program, with a scratch home. Its first line, and an end to it. */
async function start(root, directory, ...options) {
  const cli = join(root, 'no-cli.exe');
  const child = spawn(process.execPath, [...options, MAIN, '--desktop'], {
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
    const root = await scratch('start');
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

/** Node options that keep the system's programs from answering: an error, or never. */
function without(root, programs, answer) {
  const file = join(root, 'without.mjs');
  writeFileSync(
    file,
    `import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
const real = childProcess.execFile;
const silent = (program) => ${programs}.test(program);
childProcess.execFile = (program, ...rest) =>
  silent(program) ? (${answer})(rest.at(-1)) : real(program, ...rest);
childProcess.execFile[promisify.custom] = (program, ...rest) =>
  silent(program)
    ? new Promise((done, failed) => (${answer})(failed))
    : real[promisify.custom](program, ...rest);
syncBuiltinESMExports();`,
  );
  return ['--import', pathToFileURL(file).href];
}

test('a start that cannot tell whether the app runs ends, and says what to do', async () => {
  const root = await scratch('start');
  const directory = join(root, 'AccountSwitch');
  mkdirSync(directory);
  const { port, received, close } = await listener();
  writeFileSync(
    join(directory, 'launch.json'),
    JSON.stringify({ url: `http://127.0.0.1:${port}/#token`, pid: process.pid }),
  );
  const options = without(root, '/netstat|lsof/', "(done) => done(new Error('no answer'))");
  await assert.rejects(
    start(root, directory, ...options).then((app) => app.stop()),
    /^Error: ended with 1:[^]*\n이미 켜져 있는지 확인하지 못했습니다\. 컴퓨터를 다시 시작한 뒤 AccountSwitch를 실행하세요\.\s*$/,
  );
  assert.equal(received(), 0);
  await close();
  if (!windows) return; // the login keychain
  const app = await start(root, directory, ...options);
  await app.stop();
  assert.match(app.line, /^AccountSwitch launch: /, 'the port refuses');
});

test(
  'a start waits about three seconds for the permissions, not until they are set',
  onWindows,
  async () => {
    const root = await scratch('start');
    const before = performance.now();
    const options = without(root, '/icacls|whoami/', '() => {}');
    const app = await start(root, join(root, 'AccountSwitch'), ...options);
    const waited = performance.now() - before;
    await app.stop();
    assert.match(app.line, /^AccountSwitch launch: /);
    assert.ok(waited > 2900 && waited < 8000, String(waited));
  },
);
