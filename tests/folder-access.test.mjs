// #364, SPEC 2.5, ADR-043: the data folder is for this user, the system and administrators, and a
// second start shows the running app only when that process listens on the port. Each test starts an
// engine on a scratch folder; a script in place of a program of the system brings in what goes wrong.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import './helpers/engine/recorded.mjs'; // says where the records are
import { engine, engineTests, startEngine } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();
const windows = process.platform === 'win32';
const onWindows = { skip: !windows && 'Windows permissions' };
const USERS = '*S-1-5-32-545'; // the group Users, by SID

const roots = [];
function scratch(name) {
  const root = mkdtempSync(join(tmpdir(), `accountswitch-${name}-`));
  roots.push(root);
  return root;
}
after(() => {
  const left = roots.flatMap((root) => readdirSync(root, { recursive: true }));
  for (const root of roots)
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  // The name is a UUID or a token and no more: `<file>.<token>.tmp` is a file whose write was cut off
  // as its engine ended.
  const lists = left.filter((name) => /^([\da-f-]{36}|[\w-]{43})\.tmp$/.test(basename(name)));
  assert.deepEqual(lists, [], 'an engine left what it made to look at the permissions');
});

/**
 * A script in place of a program of the system. `work` gets its arguments, `real`, which runs the
 * real icacls with them, and `given`; it stands alone, because only its text goes into the script.
 */
function script(work, given) {
  const file = join(scratch('script'), 'script.mjs');
  writeFileSync(
    file,
    `import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
const args = process.argv.slice(2);
const real = () => {
  const icacls = process.env.SystemRoot + '\\\\System32\\\\icacls.exe';
  process.exitCode = spawnSync(icacls, args, { stdio: 'inherit', windowsHide: true }).status;
};
await (${work})({ args, real, fs, given: ${JSON.stringify(given)} });
`,
  );
  return file;
}

async function until(there, what) {
  for (let i = 0; !there(); i++) {
    assert.ok(i < 600, 'not in a minute: ' + what);
    await setTimeout(100);
  }
}

/** What an engine said it could not set. */
class NotSet extends Error {}

/**
 * Starts an engine on `folder`, lets it set the permissions, and ends it. Fails with what the engine
 * says when it could not set something. `programs` are scripts in place of the system's.
 */
async function setPermissions(folder, { env, home, by, ...standIns } = {}) {
  const done = join(scratch('done'), 'done');
  const app = await startEngine({
    directory: folder,
    env,
    home,
    by,
    standIns: { logins: 'files', permissions: done, ...standIns },
  });
  try {
    await until(() => existsSync(done), 'the permissions are done');
  } finally {
    await app.close();
  }
  const failed = /^Permissions of the data folder: (?:Error: )?(.*?)\r?$/m.exec(app.log());
  if (failed) throw new NotSet(failed[1]);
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
 * A folder for the apps' data with one more entry that what is inside takes over, and in it the
 * usual data folder. `run` starts an engine there.
 */
function home() {
  const root = scratch('access');
  if (windows) icacls(root, '/grant', `${USERS}:(OI)(CI)RX`, '/Q');
  const directory = join(root, 'AccountSwitch');
  const account = join(directory, 'profiles', 'a1');
  mkdirSync(account, { recursive: true });
  const login = join(account, 'auth.json');
  writeFileSync(login, '{}');
  const run = (folder = directory, standIns) =>
    setPermissions(folder, { env: { LOCALAPPDATA: root }, ...standIns });
  return { root, directory, account, login, run };
}

test(
  'the data folder and all inside it are for the user, the system and administrators',
  onWindows,
  async () => {
    const { root, directory, account, login, run } = home();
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
    const { directory, login, run } = home();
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
    const { root, directory, login, run } = home();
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
    const { root, directory, run } = home();
    const told = join(root, 'told');
    // The first look at the folder says so.
    const icacls = script(({ args, real, fs, given }) => {
      real();
      const list = args[args.indexOf('/save') + 1];
      if (!args.includes('/save') || args.includes('/T') || fs.existsSync(given)) return;
      fs.writeFileSync(given, '');
      const line = 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)';
      fs.writeFileSync(list, `AccountSwitch\r\n${line}\r\n`, 'utf16le');
    }, told);
    await run(directory, { programs: { icacls } });
    assert.ok(existsSync(told));
    assert.equal(names(directory).length, 3, 'the user was added');
  },
);

test(
  'a folder that cannot be looked at stays usable, and so it does for two starts at once',
  onWindows,
  async () => {
    const { directory, login, run } = home();
    const blind = script(({ args, real, fs }) => {
      real();
      if (args.includes('/save')) fs.writeFileSync(args[args.indexOf('/save') + 1], '');
    });
    await assert.rejects(run(directory, { programs: { icacls: blind } }), {
      message: 'Not set: AccountSwitch',
    });
    writeFileSync(login, '{"still":true}');
    assert.match(permissions(directory), /^D:P/, 'what was set is not taken back');

    const other = home();
    // Each waits with its first step until the other is there, before either is the running app.
    const together = script(async ({ real, fs, given }) => {
      fs.writeFileSync(`${given}/${process.ppid}`, '');
      while (fs.readdirSync(given).length < 2) await new Promise((go) => setTimeout(go, 20));
      real();
    }, scratch('together'));
    const programs = { icacls: together };
    await Promise.all([1, 2].map(() => other.run(other.directory, { programs })));
    assert.match(permissions(other.directory), /^D:P/);
    assert.equal(names(other.login).length, 3);
  },
);

test('what could not be set in profiles is named by its folder', onWindows, async () => {
  const { directory, account, login, run } = home();
  const beside = join(account, 'beside.json');
  writeFileSync(beside, '');
  icacls(login, '/grant', `${USERS}:R`, '/Q');
  const noReset = script(({ args, real }) => {
    if (args.includes('/reset')) process.exitCode = 5;
    else real();
  });
  await assert.rejects(run(directory, { programs: { icacls: noReset } }), {
    message: 'Not set: profiles\\a1',
  });
  assert.equal(names(beside).length, 3);
  assert.match(permissions(directory), /^D:P/);
  await run();
  assert.equal(names(login).length, 3, 'the next start does it');
});

test(
  'a later start changes nothing, and takes in a login that was moved there',
  onWindows,
  async () => {
    const { root, directory, account, login, run } = home();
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
  const { root, directory, account, login, run } = home();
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

test('what is installed sets them without being told to', onWindows, async () => {
  const { root, directory, login } = home();
  const app = await startEngine({ directory, env: { LOCALAPPDATA: root }, product: true });
  try {
    const three = () => /^D:P/.test(permissions(directory)) && names(login).length === 3;
    await until(three, 'the permissions are done');
  } finally {
    await app.close();
  }
  assert.deepEqual(names(login), names(directory));
  assert.doesNotMatch(app.log(), /permissions of the data folder/i);
});

test('what WebView2 set in its folder stays', onWindows, async () => {
  const { directory, run } = home();
  const inner = join(directory, 'webview', 'inner');
  mkdirSync(inner, { recursive: true });
  icacls(inner, '/grant', '*S-1-15-2-1:(OI)(CI)RX', '/Q');
  await run();
  assert.ok(names(inner).includes('AC'), 'its own entry');
  assert.ok(!names(inner).includes('BU'), 'nothing from the home');
});

test('a file made while the folder is being closed follows it too', onWindows, async () => {
  const { root, directory, run } = home();
  // Such a file keeps what it got from the folder before; one that is moved in does the same.
  const old = join(root, 'made.json');
  const made = join(directory, 'made.json');
  writeFileSync(old, '{}');
  const meanwhile = script(
    ({ args, real, fs, given }) => {
      real();
      if (args.includes('/inheritance:r')) fs.renameSync(given.old, given.made);
    },
    { old, made },
  );
  await run(directory, { programs: { icacls: meanwhile } });
  assert.deepEqual(names(made), names(directory));
});

test(
  'an entry Windows cannot resolve keeps neither the others nor launch.json',
  onWindows,
  async () => {
    const { root, run } = home();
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
    const { root, run } = home();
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
      const { directory, run } = home();
      await run(write(directory));
      assert.match(permissions(directory), /^D:P/, write(directory));
    }
    const { root, directory, run } = home();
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
  const { directory, login, run } = home();
  const before = permissions(directory);
  const nowhere = { node: join(directory, 'nowhere'), programs: { icacls: 'x', whoami: 'x' } };
  await assert.rejects(run(directory, nowhere), NotSet);
  assert.equal(permissions(directory), before);
  writeFileSync(login, '{"still":true}');
});

test('the data folder has mode 700', { skip: windows && 'modes' }, async () => {
  const root = scratch('access');
  const mode = (path) => statSync(path).mode & 0o777;
  const empty = join(root, 'empty');
  mkdirSync(empty, { mode: 0o755 });
  await setPermissions(empty);
  assert.equal(mode(empty), 0o700);

  const chosen = join(root, 'chosen');
  mkdirSync(join(chosen, 'photos'), { recursive: true, mode: 0o755 });
  writeFileSync(join(chosen, 'launch.json'), '{}', { mode: 0o644 });
  const before = [mode(chosen), mode(join(chosen, 'photos'))];
  await setPermissions(chosen);
  assert.deepEqual([mode(chosen), mode(join(chosen, 'photos'))], before);
  assert.equal(mode(join(chosen, 'profiles')), 0o700);
  assert.equal(mode(join(chosen, 'launch.json')), 0o600);

  // The usual folder is the app's whatever is in it, and the home around it stays as it is.
  const user = join(root, 'user');
  const usual = join(user, 'Library', 'Application Support', 'AccountSwitch');
  mkdirSync(join(usual, 'profiles'), { recursive: true, mode: 0o755 });
  await setPermissions(usual, { home: user });
  assert.equal(mode(usual), process.platform === 'darwin' ? 0o700 : 0o755);
  assert.equal(mode(user), 0o755);
});

/** What `icacls /save` writes for each of these paths in a folder; undefined where there is nothing. */
function permissionsOf(root, paths) {
  const list = join(scratch('list'), 'list');
  icacls(root, '/save', list, '/T', '/C', '/Q');
  const lines = readFileSync(list, 'utf16le').split('\r\n');
  const next = new Map(lines.map((line, i) => [line, lines[i + 1]]));
  return Object.fromEntries(paths.map((path) => [path, next.get(join(basename(root), path))]));
}

// To the letter, as both engines leave them: `tests/recorded/`. The user is whoever is neither the
// system nor the administrators, and has another number on every computer.
test(
  'the permissions are those that were recorded, and a later start of either engine keeps them',
  onWindows,
  async (t) => {
    const states = {
      empty: ({ directory }) => rmSync(join(directory, 'profiles'), { recursive: true }),
      'open to others': ({ directory, account, login }) => {
        icacls(directory, '/grant', `${USERS}:(OI)(CI)R`, '/grant', '*S-1-1-0:R', '/Q');
        icacls(login, '/grant', `${USERS}:R`, '/Q');
        const apart = join(account, 'apart');
        mkdirSync(apart);
        writeFileSync(join(apart, 'kept.json'), '{}');
        icacls(apart, '/inheritance:d', '/Q');
      },
      'a link inside': ({ root, directory, account, login }) => {
        const outside = join(root, 'elsewhere');
        mkdirSync(outside);
        writeFileSync(join(outside, 'file.txt'), '');
        icacls(join(outside, 'file.txt'), '/grant', `${USERS}:R`, '/Q');
        for (const place of [account, directory])
          symlinkSync(outside, join(place, 'linked'), 'junction');
        icacls(login, '/grant', `${USERS}:R`, '/Q');
      },
      'a part for WebView2': ({ directory }) => {
        const inner = join(directory, 'webview', 'inner');
        mkdirSync(inner, { recursive: true });
        icacls(inner, '/grant', '*S-1-15-2-1:(OI)(CI)RX', '/Q');
      },
      'a chosen folder': ({ root, directory }) => {
        const chosen = join(root, 'chosen');
        renameSync(directory, chosen);
        mkdirSync(join(chosen, 'photos'));
        writeFileSync(join(chosen, 'letter.txt'), '');
        return chosen;
      },
    };
    const found = {};
    for (const [name, make] of Object.entries(states)) {
      const place = home();
      const folder = make(place) ?? place.directory;
      // What the state has, and what is made; the Node engine makes more by and by.
      const own = ['profiles', 'launch.json'].map((name) => join(basename(folder), name));
      const there = readdirSync(place.root, { recursive: true });
      const paths = [...new Set(['.', ...own, ...there])].sort();
      const all = () => permissionsOf(place.root, paths);
      const before = all();
      await place.run(folder);
      const first = all();
      found[name] = paths
        .filter((path) => first[path] !== before[path])
        .map((path) => `${path}: ${first[path].replace(/;;;(?!(?:SY|BA|AC)\))[^)]+/g, ';;;USER')}`);
      for (const path of paths) assert.match(first[path], /^D:/, path);
      // The other one only while there are two.
      for (const by of engine === 'rust' ? ['rust', 'node'] : ['node']) {
        await place.run(folder, { by });
        assert.deepEqual(all(), first, `${name}, again by ${by}`);
      }
    }
    t.assert.snapshot(found);
  },
);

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

const waits = ['-e', 'setInterval(() => {}, 1000)'];

test('the running app is the process that listens on the port in launch.json', async () => {
  const directory = scratch('running');
  const file = join(directory, 'launch.json');
  const { port, close } = await listener();
  const idle = spawn(process.execPath, waits, { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}/#token_-1`;
  /** The address of the running app that a start shows; undefined when it starts one. */
  const runningApp = async () => {
    const app = await startEngine({ directory, standIns: { logins: 'files' } });
    await app.close();
    const [, what, shown] = /^AccountSwitch (attached|launch): (.*)$/.exec(app.line);
    return what === 'attached' ? shown : undefined;
  };
  try {
    assert.equal(await runningApp(), undefined, 'no file');
    writeFileSync(file, JSON.stringify({ url, pid: process.pid }));
    assert.equal(await runningApp(), url);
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
      assert.equal(await runningApp(), undefined, JSON.stringify(other));
    }
    writeFileSync(file, '');
    assert.equal(await runningApp(), undefined, 'an empty file');
  } finally {
    idle.kill();
    await close();
  }
});

const CANNOT_TELL =
  /^Error: The engine ended with 1 before its line: [^]*\n이미 켜져 있는지 확인하지 못했습니다\. 컴퓨터를 다시 시작한 뒤 AccountSwitch를 실행하세요\.\s*$/;

/** A start while the system does not say who listens on the port in launch.json, and one more when nobody does. */
async function startsWithoutAnswer(standIns) {
  const directory = scratch('running');
  const { port, received, close } = await listener();
  const url = `http://127.0.0.1:${port}/#token`;
  writeFileSync(join(directory, 'launch.json'), JSON.stringify({ url, pid: process.pid }));
  const start = () => startEngine({ directory, standIns: { logins: 'files', ...standIns } });
  await assert.rejects(
    start().then((app) => app.close()),
    CANNOT_TELL,
  );
  assert.equal(received(), 0, 'it was sent nothing');
  await close();
  const app = await start();
  await app.close();
  assert.match(app.line, /^AccountSwitch launch: /, 'the port refuses');
}

test('when the system does not say who listens, a port that refuses means not running', () =>
  startsWithoutAnswer({
    node: join(tmpdir(), 'accountswitch-no-such-program'),
    programs: { netstat: 'x', lsof: 'x' },
  }));

test('a start that cannot tell whether the app runs ends, and says what to do', () => {
  const noAnswer = script(() => {
    process.exitCode = 2;
  });
  return startsWithoutAnswer({ programs: { netstat: noAnswer, lsof: noAnswer } });
});

test('a second start shows the running app, and starts one when another program has the port', async () => {
  const root = scratch('start');
  const directory = join(root, 'AccountSwitch');
  mkdirSync(directory);
  const file = join(directory, 'launch.json');
  const other = await listener();
  // The process lives and something answers on the port, but it is not that process.
  const idle = spawn(process.execPath, waits, { stdio: 'ignore' });
  writeFileSync(
    file,
    JSON.stringify({ url: `http://127.0.0.1:${other.port}/#stale`, pid: idle.pid }),
  );
  const permissions = join(scratch('done'), 'done');
  const start = () =>
    startEngine({
      directory,
      env: { LOCALAPPDATA: root },
      standIns: { logins: 'files', permissions },
    });
  let first;
  try {
    first = await start();
    const url = /^AccountSwitch launch: (http:\/\/127\.0\.0\.1:\d+\/#[\w-]+)$/.exec(
      first.line,
    )?.[1];
    assert.ok(url, first.line);
    assert.doesNotMatch(first.log(), /permissions of the data folder/i);
    assert.equal(other.received(), 0, 'nothing went to the other program');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { url, pid: first.pid });
    await until(() => existsSync(permissions), 'the permissions are done');
    if (windows) assert.deepEqual(names(file), names(directory));

    const second = await start();
    assert.equal(second.line, `AccountSwitch attached: ${url}`);
    await second.close();
  } finally {
    idle.kill();
    await first?.close();
    await other.close();
  }
});

test(
  'a start waits about three seconds for the permissions, not until they are set',
  onWindows,
  async () => {
    // They end by themselves some time after the engine.
    const hangs = script(() => new Promise((end) => setTimeout(end, 15_000)));
    const permissions = join(scratch('done'), 'done');
    const before = performance.now();
    const app = await startEngine({
      directory: join(scratch('start'), 'AccountSwitch'),
      standIns: { permissions, programs: { icacls: hangs, whoami: hangs } },
    });
    const waited = performance.now() - before;
    assert.ok(!existsSync(permissions));
    await app.close();
    assert.match(app.line, /^AccountSwitch launch: /);
    assert.ok(waited > 2900 && waited < 8000, String(waited));
  },
);
