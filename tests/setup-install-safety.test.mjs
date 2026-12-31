import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { symlinkSync, readFileSync } from 'node:fs';
import { chmod, lstat, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathExists, realCheckDeps } from '../src/core/setup/check-deps.ts';
import { readWindowsSnapshot } from '../src/core/system/environment.ts';
import { realInstallFiles } from '../src/core/setup/install-deps.ts';
import { catalog, PINS } from '../src/core/setup/manifest.ts';
import {
  APPDATA,
  BIN,
  exit,
  fakePc,
  HOME,
  installSteps,
  itemOf,
  LOCAL,
  NOTE,
  ok,
  pinnedHash,
  PROGRAMS,
  SETTINGS,
  statusOf,
  until,
  latestAnswer,
  LATEST_URLS,
  withRunner,
} from './helpers/setup-install-helpers.mjs';
import { runChecks } from './helpers/engine/checks.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();

const GIT = `${PROGRAMS}\\Git\\cmd\\git.exe`;
const NODE = `${PROGRAMS}\\nodejs\\node.exe`;
const PY = `${LOCAL}\\Programs\\Python\\Launcher\\py.exe`;
const CLAUDE = `${BIN}\\claude.exe`;
const RHINO = `${PROGRAMS}\\Rhino 8\\System\\Rhino.exe`;
const BLENDER_ROOT = `${PROGRAMS}\\Blender Foundation`;
const BLENDER = `${BLENDER_ROOT}\\Blender 5.2\\blender.exe`;
const auto = (...items) => ({ items, mode: 'auto' });
const itemById = (id) => catalog.items.find((item) => item.id === id);
const timedOut = () => ({ code: null, stdout: '', stderr: '', timedOut: true });
const errno = (code) => Object.assign(new Error(code), { code });

// --- Finding 1: ~/.claude/CLAUDE.md and the Rhino settings file

const XML = (value) =>
  `<settings><child key="Options"><child key="FileSettings"><entry key="EnableFileLockingOpenWarning">${value}</entry></child></child></settings>`;
const NOTE_BACKUP = `${NOTE}.accountswitch-bak`;
const SETTINGS_BACKUP = `${SETTINGS}.accountswitch-bak`;

/** A file that exists, whose read fails with this error. */
const failingRead = (pc, path, code) => {
  const read = pc.files.read;
  pc.files.read = (file) => {
    if (file === path) throw errno(code);
    return read(file);
  };
};

test('a Rhino settings file that cannot be read is not called missing, and nothing changes', () =>
  withRunner(
    { present: [RHINO, CLAUDE], files: { [SETTINGS]: XML('False'), [NOTE]: '# Mine\n' } },
    async ({ runner, pc }) => {
      pc.add(SETTINGS);
      failingRead(pc, SETTINGS, 'EBUSY');
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      const item = itemOf(runner.progress(), 'rhino-settings');
      assert.equal(item.status, 'needs-user');
      assert.match(item.message, /Rhino 설정 파일을 읽거나 쓰지 못해서/);
      assert.doesNotMatch(item.message, /한 번 켰다가/);
      assert.equal(pc.files.store.get(SETTINGS).toString(), XML('False'));
      assert.equal(pc.files.store.has(SETTINGS_BACKUP), false);
    },
  ));

test('a Rhino backup that cannot be read is not overwritten with a later state', () =>
  withRunner(
    {
      present: [RHINO, CLAUDE],
      files: {
        [SETTINGS]: XML('False'),
        [SETTINGS_BACKUP]: 'the first backup',
        [NOTE]: '# Mine\n',
      },
    },
    async ({ runner, pc }) => {
      failingRead(pc, SETTINGS_BACKUP, 'EBUSY');
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.equal(pc.files.store.get(SETTINGS_BACKUP).toString(), 'the first backup');
      assert.equal(pc.files.store.get(SETTINGS).toString(), XML('False'));
    },
  ));

test('a Rhino settings file in UTF-16 is left alone', () => {
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(XML('False'), 'utf16le')]);
  return withRunner(
    { present: [RHINO, CLAUDE], files: { [SETTINGS]: bytes, [NOTE]: '# Mine\n' } },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.deepEqual(pc.files.read(SETTINGS), bytes);
      assert.equal(pc.files.read(SETTINGS_BACKUP), undefined);
    },
  );
});

test('the real read: undefined only for a missing file, and any other error reaches the caller', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'accountswitch-read-'));
  try {
    assert.equal(realInstallFiles.read(join(folder, 'none.md')), undefined);
    assert.throws(() => realInstallFiles.read(folder), /EISDIR/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test(
  'the real write keeps the mode of a file that is there, also through a link',
  { skip: process.platform === 'win32' && 'modes' },
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'accountswitch-install-mode-'));
    try {
      const modeOf = async (path) => (await stat(path)).mode & 0o7777;
      const [file, link, usual] = ['a.json', 'link.json', 'usual'].map((it) => join(folder, it));
      realInstallFiles.write(file, '{}');
      await writeFile(usual, '');
      assert.equal(await modeOf(file), await modeOf(usual), 'a new file');
      await symlink('a.json', link);
      // The last is more than a umask leaves of it.
      for (const mode of [0o600, 0o640, 0o666])
        for (const path of [file, link]) {
          await chmod(file, mode);
          realInstallFiles.write(path, '[]');
          assert.equal(await modeOf(file), mode, path);
        }
      assert.ok((await lstat(link)).isSymbolicLink());
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);

// --- Finding 2: no restart on its own, and the user hears about a pending one

test('every MSI and bundle fallback passes /norestart, and the Git one its own flag', () => {
  const fallback = (id) =>
    itemById(id).install.steps.find((s) =>
      ['download-installer', 'download-latest'].includes(s.kind),
    );
  assert.deepEqual(fallback('node').args, ['/i', '<file>', '/passive', '/norestart']);
  assert.deepEqual(fallback('blender').args, ['/i', '<file>', '/passive', '/norestart']);
  assert.deepEqual(fallback('python').args, [
    '/passive',
    '/norestart',
    'InstallAllUsers=0',
    'PrependPath=1',
  ]);
  assert.ok(fallback('git').args.includes('/NORESTART'));
  const runtime = installSteps.find((s) => s.url?.endsWith('/VC_redist.x64.exe'));
  assert.deepEqual(runtime.args, ['/install', '/passive', '/norestart']);
});

test('exit 3010 with the program there: done, and the message asks for a restart', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') return exit(1);
        if (name === 'msiexec') {
          pc.add(NODE);
          return exit(3010);
        }
      },
    },
    async ({ runner }) => {
      await runner.start(auto('node'));
      await runner.settled();
      const item = itemOf(runner.progress(), 'node');
      assert.equal(item.status, 'done');
      assert.match(item.message, /PC를 다시 시작/);
    },
  ));

test('exit 1641: the message says to save open files', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') return exit(1);
        if (name === 'msiexec') {
          pc.add(NODE);
          return exit(1641);
        }
      },
    },
    async ({ runner }) => {
      await runner.start(auto('node'));
      await runner.settled();
      assert.match(itemOf(runner.progress(), 'node').message, /저장하세요/);
    },
  ));

test('exit 3010 with the program not found yet: needs-user, and the run goes on', () =>
  withRunner(
    { on: (request, name) => (name === 'winget' ? exit(3010) : undefined) },
    async ({ runner, pc }) => {
      await runner.start(auto('node', 'env'));
      await runner.settled();
      const item = itemOf(runner.progress(), 'node');
      assert.equal(item.status, 'needs-user');
      assert.equal(item.reason, 'REBOOT_PENDING');
      assert.match(item.message, /PC를 다시 시작/);
      assert.equal(pc.named('msiexec').length, 0, 'no second installer before the restart');
      assert.equal(runner.progress().phase, 'finished');
    },
  ));

// --- Finding 3: a Blender outside the known folder

const BLENDER_ITEM = [itemById('blender')];
const elsewhere = (over = {}) => ({
  name: 'Blender',
  version: '5.1.0',
  location: 'D:\\프로그램\\Blender\\',
  ...over,
});

test('a Blender found in the registry only: version-mismatch with its version, never started', async () => {
  const pc = fakePc({
    present: ['D:\\프로그램\\Blender\\blender.exe'],
    blenderInstalls: [elsewhere()],
  });
  const [result] = (await runChecks(pc.check, BLENDER_ITEM)).results;
  assert.equal(result.status, 'version-mismatch');
  assert.equal(result.foundVersion, '5.1.0');
  assert.match(result.message, /D:\\프로그램\\Blender/, 'Korean survives');
  assert.equal(pc.named('blender').length, 0);
});

test('a pinned version outside the known folder stays external', async () => {
  const pc = fakePc({ blenderInstalls: [elsewhere({ version: PINS.blender, location: '' })] });
  const [result] = (await runChecks(pc.check, BLENDER_ITEM)).results;
  assert.equal(result.status, 'version-mismatch');
  assert.equal(result.foundVersion, PINS.blender);
});

test('the highest of several, no version is fine, and other programs named Blender do not count', async () => {
  const check = async (blenderInstalls, present = []) => {
    const pc = fakePc({ present, blenderInstalls });
    return (await runChecks(pc.check, BLENDER_ITEM)).results[0];
  };
  const several = await check([
    elsewhere({ version: '4.5.2', location: null }),
    elsewhere({ version: '5.1.0', location: null }),
  ]);
  assert.equal(several.foundVersion, '5.1.0');
  const steam = await check([{ name: 'Blender', version: null, location: null }]);
  assert.equal(steam.status, 'version-mismatch');
  assert.equal(steam.foundVersion, undefined);
  assert.equal(
    (await check([elsewhere({ name: 'Blender 4.5 LTS', location: null })])).status,
    'version-mismatch',
  );
  for (const name of ['Blender Launcher', 'BlenderKit', 'Blender Tools 2'])
    assert.equal((await check([elsewhere({ name, location: null })])).status, 'missing', name);
});

test('an uninstall entry whose folder has no blender.exe is a leftover', async () => {
  const pc = fakePc({ blenderInstalls: [elsewhere()] });
  const [result] = (await runChecks(pc.check, BLENDER_ITEM)).results;
  assert.equal(result.status, 'missing');
});

test('the known folder answers first; the registry is only for when it holds nothing', async () => {
  const pc = fakePc({
    present: [BLENDER, 'D:\\프로그램\\Blender\\blender.exe'],
    folders: { [BLENDER_ROOT]: ['Blender 5.2'] },
    blenderInstalls: [elsewhere()],
  });
  const [result] = (await runChecks(pc.check, BLENDER_ITEM)).results;
  assert.equal(result.status, 'installed');
  assert.equal(result.foundVersion, '5.2.3');
});

test('no snapshot means the answer is unknown, not missing', async () => {
  const pc = fakePc();
  pc.snapshotFails = true;
  const [result] = (await runChecks(pc.check, BLENDER_ITEM)).results;
  assert.equal(result.status, 'error');
});

test('auto mode keeps a Blender found in the registry and winget never runs', () =>
  withRunner(
    { present: ['D:\\프로그램\\Blender\\blender.exe'], blenderInstalls: [elsewhere()] },
    async ({ runner, pc }) => {
      await runner.start(auto('blender'));
      await runner.settled();
      const item = itemOf(runner.progress(), 'blender');
      assert.equal(item.status, 'skipped');
      assert.equal(item.reason, 'OTHER_VERSION_KEPT');
      assert.equal(pc.named('winget').length, 0);
    },
  ));

test('the snapshot reads the three Uninstall keys, reads only, and asks for UTF-8', async () => {
  let script = '';
  const run = async (request) => {
    script = request.args.at(-1);
    return exit(1);
  };
  await readWindowsSnapshot(run, { SystemRoot: 'C:\\Windows' }, HOME);
  const path = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*';
  assert.ok(script.includes(`'HKLM:\\${path}'`));
  assert.ok(script.includes(`'HKCU:\\${path}'`));
  assert.ok(
    script.includes(
      `'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'`,
    ),
  );
  assert.ok(script.includes('UTF8Encoding'));
  assert.ok(script.includes('-ErrorAction SilentlyContinue'));
  assert.doesNotMatch(script, /Set-Item|New-Item|Remove-Item|SetValue|Start-Process|blender\.exe/i);
});

test('a list in an unexpected shape loses only that list, not the rest of the snapshot', async () => {
  const answer = (blenderInstalls) => async () =>
    ok(
      JSON.stringify({
        machinePath: 'C:\\A',
        userPath: 'C:\\B',
        pythonUtf8: null,
        documents: null,
        executionPolicy: {},
        blenderInstalls,
      }),
    );
  for (const odd of [{ name: 'Blender' }, 'Blender', [{ version: 1 }], undefined]) {
    const snapshot = await readWindowsSnapshot(answer(odd), { SystemRoot: 'C:\\W' }, HOME);
    assert.deepEqual(snapshot.blenderInstalls, []);
    assert.equal(snapshot.machinePath, 'C:\\A');
  }
  const korean = await readWindowsSnapshot(answer([elsewhere()]), { SystemRoot: 'C:\\W' }, HOME);
  assert.equal(korean.blenderInstalls[0].location, 'D:\\프로그램\\Blender\\');
});

// --- Finding 4: a check after a step that cannot answer

test('winget exit 0, then Blender does not answer: failed, and the MSI does not run', () =>
  withRunner(
    {
      folders: { [BLENDER_ROOT]: ['Blender 5.2'] },
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(BLENDER);
          return ok();
        }
        if (name === 'blender') return timedOut();
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('blender'));
      await until(() => runner.progress().phase === 'waiting');
      const item = itemOf(runner.progress(), 'blender');
      assert.equal(item.status, 'failed');
      assert.equal(item.reason, 'CHECK_FAILED');
      assert.equal(pc.named('msiexec').length, 0);
      assert.equal(pc.downloads.length, 0);
    },
  ));

test('a check that errors after a step is the same as one that times out', () =>
  withRunner(
    {
      folders: { [BLENDER_ROOT]: ['Blender 5.2'] },
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(BLENDER);
          return exit(1);
        }
        if (name === 'blender') return ok('no version here');
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('blender'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'blender').reason, 'CHECK_FAILED');
      assert.equal(pc.named('msiexec').length, 0);
    },
  ));

// --- Finding 5: winget's own exit codes (returnCodes.md)

const STOPS = [
  [0x8a15002b, 2316632107, 'WINGET_ALREADY_INSTALLED', 'failed', /이미 설치/],
  [0x8a15010d, 2316632333, 'WINGET_ALREADY_INSTALLED', 'failed', /이미 설치/],
  [0x8a150061, 2316632161, 'WINGET_ALREADY_INSTALLED', 'failed', /이미 설치/],
  [0x8a15010e, 2316632334, 'WINGET_NEWER_INSTALLED', 'needs-user', /더 높은 버전/],
  [0x8a15010f, 2316632335, 'WINGET_BLOCKED_BY_POLICY', 'needs-user', /정책/],
  [0x8a15003a, 2316632122, 'WINGET_BLOCKED_BY_POLICY', 'needs-user', /정책/],
  [0x8a150102, 2316632322, 'WINGET_INSTALL_IN_PROGRESS', 'failed', /다른 설치/],
  [0x8a150101, 2316632321, 'WINGET_APP_IN_USE', 'failed', /쓰이고/],
  [0x8a150103, 2316632323, 'WINGET_APP_IN_USE', 'failed', /쓰이고/],
  [0x8a150111, 2316632337, 'WINGET_APP_IN_USE', 'failed', /쓰이고/],
  [0x8a150105, 2316632325, 'WINGET_DISK_FULL', 'failed', /디스크/],
  [0x8a150109, 2316632329, 'WINGET_REBOOT_REQUIRED', 'needs-user', /PC를 다시 시작/],
  [0x8a15010a, 2316632330, 'WINGET_REBOOT_REQUIRED', 'needs-user', /PC를 다시 시작/],
  [0x8a15010b, 2316632331, 'WINGET_REBOOT_REQUIRED', 'needs-user', /저장하세요/],
];

for (const [hex, unsigned, reason, status, message] of STOPS) {
  const name = `0x${hex.toString(16).toUpperCase()}`;
  test(`winget ${name} ends the item as ${reason}, with no fallback`, async () => {
    assert.equal(hex, unsigned);
    // Unsigned as SPEC 3.6 says, and negative too, as `judge` has always allowed.
    for (const code of [unsigned, unsigned | 0])
      await withRunner(
        { on: (request, command) => (command === 'winget' ? exit(code) : undefined) },
        async ({ runner, pc }) => {
          await runner.start(auto('node'));
          await until(() => runner.progress().items[0].status === status);
          const item = itemOf(runner.progress(), 'node');
          assert.equal(item.reason, reason);
          assert.match(item.message, message);
          assert.equal(pc.named('msiexec').length, 0);
          assert.equal(pc.downloads.length, 0);
        },
      );
  });
}

test('already installed and no applicable upgrade are checked again, and that can be done', async () => {
  for (const code of [2316632107, 2316632333, 2316632161])
    await withRunner(
      {
        on: (request, name, pc) => {
          if (name === 'winget') {
            pc.add(NODE);
            return exit(code);
          }
        },
      },
      async ({ runner }) => {
        await runner.start(auto('node'));
        await runner.settled();
        const item = itemOf(runner.progress(), 'node');
        assert.equal(item.status, 'done');
        assert.equal(item.message, undefined);
      },
    );
});

test('restart needed to finish, with the program there: done, and it says to restart', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(NODE);
          return exit(2316632329);
        }
      },
    },
    async ({ runner }) => {
      await runner.start(auto('node'));
      await runner.settled();
      const item = itemOf(runner.progress(), 'node');
      assert.equal(item.status, 'done');
      assert.match(item.message, /PC를 다시 시작/);
    },
  ));

test('a policy block leaves the run going; an install in progress stops to offer a retry', async () => {
  await withRunner(
    { on: (request, name) => (name === 'winget' ? exit(2316632335) : undefined) },
    async ({ runner }) => {
      await runner.start(auto('node', 'env'));
      await runner.settled();
      assert.equal(runner.progress().phase, 'finished');
    },
  );
  await withRunner(
    { on: (request, name) => (name === 'winget' ? exit(2316632322) : undefined) },
    async ({ runner }) => {
      await runner.start(auto('node', 'env'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(statusOf(runner.progress(), 'env'), 'pending');
    },
  );
});

test('a code off the list still falls back, and the declined code still ends it as before', async () => {
  await withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') return exit(0x8a150011 | 0); // INSTALLER_HASH_MISMATCH
        if (name === 'msiexec') {
          pc.add(NODE);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('node'));
      await runner.settled();
      assert.equal(pc.named('msiexec').length, 1);
    },
  );
  await withRunner(
    { on: (request, name) => (name === 'winget' ? exit(2316632332) : undefined) },
    async ({ runner, pc }) => {
      await runner.start(auto('node'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'node').reason, 'ELEVATION_DECLINED');
      assert.equal(pc.named('msiexec').length, 0);
    },
  );
});

// --- Finding 7: installers are checked against the published hash

test('every fixed installer carries the hash its project publishes, and SPEC says the same', () => {
  const published = {
    'python-3.13.17-amd64.exe': '5da012101ba2e17113a9a1cd901e9ce1441086f2b7ecb5de06ec94163899a190',
    'blender-5.3.1-windows-x64.msi':
      '7fee8f729b655c758097c70800d0e9c582f7308b6c619647d1cf0bfbe423e8b0',
    'VC_redist.x64.exe': '9c02c9ed120f671b900e6b9471d890e3b2414117a7e53f4ae2e855466fa2b7c9',
  };
  const spec = readFileSync(new URL('../docs/spec/03-03-item-catalog.md', import.meta.url), 'utf8');
  const steps = installSteps.filter((step) => step.kind === 'download-installer');
  assert.equal(steps.length, Object.keys(published).length);
  for (const step of steps) {
    assert.match(step.sha256, /^[0-9a-f]{64}$/, step.url);
    const file = step.url.split('/').pop();
    assert.equal(step.sha256, published[file], file);
    assert.match(spec, new RegExp(`\\| \`${file}\`( [\\d.]+)? \\| \`${step.sha256}\` \\|`), file);
    assert.equal(pinnedHash(file), step.sha256);
  }
});

test('a download that does not match its hash never runs, and is not left behind', () =>
  withRunner(
    {
      on: (request, name) => (name === 'winget' ? exit(1) : undefined),
      fetch: async (url) => new Response(latestAnswer(url) ?? 'tampered bytes'),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('node'));
      await until(() => runner.progress().phase === 'waiting');
      const item = itemOf(runner.progress(), 'node');
      assert.equal(item.status, 'failed');
      assert.equal(item.reason, 'HASH_MISMATCH');
      assert.equal(pc.named('msiexec').length, 0);
      assert.deepEqual(
        [...pc.files.store.keys()].filter((path) => path.endsWith('.msi')),
        [],
      );
    },
  ));

test('the hash is of the file on disk after it was saved, not of what came over the wire', () =>
  withRunner(
    { on: (request, name) => (name === 'winget' ? exit(1) : undefined) },
    async ({ runner, pc }) => {
      const save = pc.files.save;
      pc.files.save = async (path, ...rest) => {
        await save(path, ...rest);
        pc.files.store.set(path, Buffer.from('changed on disk'));
      };
      await runner.start(auto('node'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'node').reason, 'HASH_MISMATCH');
      assert.equal(pc.named('msiexec').length, 0);
    },
  ));

test('a file that cannot be hashed does not run either', () =>
  withRunner(
    { on: (request, name) => (name === 'winget' ? exit(1) : undefined) },
    async ({ runner, pc }) => {
      pc.files.hash = async () => {
        throw errno('EBUSY');
      };
      await runner.start(auto('node'));
      await until(() => runner.progress().phase === 'waiting');
      const item = itemOf(runner.progress(), 'node');
      assert.equal(item.reason, 'HASH_MISMATCH');
      assert.match(item.message, /확인하지 못해서/);
      assert.equal(pc.named('msiexec').length, 0);
    },
  ));

test('a cancel while the hash is being checked starts nothing', () =>
  withRunner(
    { on: (request, name) => (name === 'winget' ? exit(1) : undefined) },
    async ({ runner, pc }) => {
      const hash = pc.files.hash;
      pc.files.hash = async (path) => {
        await runner.cancel();
        return hash(path);
      };
      await runner.start(auto('node'));
      await runner.settled();
      assert.equal(runner.progress().phase, 'cancelled');
      assert.equal(pc.named('msiexec').length, 0);
    },
  ));

test('the real hash is SHA-256 of the file, and a missing file throws', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'accountswitch-hash-'));
  try {
    const path = join(folder, 'x.msi');
    await writeFile(path, 'payload');
    assert.equal(
      await realInstallFiles.hash(path),
      createHash('sha256').update('payload').digest('hex'),
    );
    await assert.rejects(realInstallFiles.hash(join(folder, 'none.msi')));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

// --- Finding 10: cleanup never changes the outcome

const stuckFile = (pc) => {
  pc.files.remove = () => {
    throw errno('EPERM');
  };
};

test('an installer that timed out and still holds its file stays a TIMEOUT', () =>
  withRunner(
    {
      on: (request, name) => {
        if (name === 'winget') return exit(1);
        if (name === 'msiexec') return timedOut();
      },
    },
    async ({ runner, pc }) => {
      stuckFile(pc);
      await runner.start(auto('node'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'node').reason, 'TIMEOUT');
      assert.match(pc.log(), /임시 파일 지우기 실패/);
    },
  ));

test('an installer that worked stays done when its file cannot be removed', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') return exit(1);
        if (name === 'msiexec') {
          pc.add(NODE);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      stuckFile(pc);
      await runner.start(auto('node'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'node'), 'done');
    },
  ));

test('a script that timed out and cannot be removed stays a TIMEOUT', () =>
  withRunner(
    {
      fetch: async () => new Response('# script'),
      on: (request, name) =>
        name === 'powershell' && request.args.at(-1).includes('ACCOUNTSWITCH_SCRIPT')
          ? timedOut()
          : undefined,
    },
    async ({ runner, pc }) => {
      stuckFile(pc);
      await runner.start(auto('uv'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'uv').reason, 'TIMEOUT');
    },
  ));

const isScript = (request) => !!request.env?.ACCOUNTSWITCH_SCRIPT;

test('a script runs by PowerShell’s full path from its saved copy, and the log names its address', () =>
  withRunner({}, async ({ runner, pc }) => {
    await runner.start(auto('uv'));
    await until(() => runner.progress().phase === 'waiting');
    const [script, ...more] = pc.calls.filter(isScript);
    assert.deepEqual(more, []);
    assert.equal(script.program, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(script.args, [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      'iex (Get-Content -Raw -Encoding UTF8 -LiteralPath $env:ACCOUNTSWITCH_SCRIPT)',
    ]);
    assert.equal(script.cwd, undefined);
    assert.match(script.env.ACCOUNTSWITCH_SCRIPT, /[\\/]downloads[\\/]uv-install\.ps1$/);
    assert.equal(script.env.CLAUDE_CONFIG_DIR, undefined);
    assert.match(pc.log(), /\$ PowerShell: https:\/\/astral\.sh\/uv\/install\.ps1/);
  }));

for (const [how, end, reason] of [
  ['failed', () => exit(1), 'INSTALL_FAILED'],
  ['timed out', timedOut, 'TIMEOUT'],
  [
    'was killed by a cancel',
    async (runner) => {
      await runner.cancel();
      return { ...exit(null), cancelled: true };
    },
    'CANCELLED',
  ],
])
  test(`a script that ${how} is removed all the same`, () => {
    let running;
    let saved;
    return withRunner(
      {
        on: (request, _name, pc) => {
          if (!isScript(request)) return undefined;
          saved = request.env.ACCOUNTSWITCH_SCRIPT;
          assert.ok(pc.files.read(saved));
          return end(running);
        },
      },
      async ({ runner, pc }) => {
        running = runner;
        await runner.start(auto('uv'));
        await until(() => runner.progress().phase !== 'running');
        assert.equal(itemOf(runner.progress(), 'uv').reason, reason);
        assert.ok(saved);
        assert.equal(pc.files.read(saved), undefined);
      },
    );
  });

test('a cancel while a script waits for the account lock runs nothing and removes the script', () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  return withRunner({ exclusive: (task) => held.then(task) }, async ({ runner, pc }) => {
    const script = () =>
      [...pc.files.store.keys()].find((path) => path.endsWith('claude-install.ps1'));
    await runner.start(auto('claude'));
    await until(script, 'script saved');
    await runner.cancel();
    await runner.settled();
    assert.equal(itemOf(runner.progress(), 'claude').reason, 'CANCELLED');
    assert.equal(script(), undefined);
    release();
    await held;
    assert.deepEqual(pc.calls.filter(isScript), []);
  });
});

// --- Finding 11: app-execution aliases

test('the real exists finds a link whose target cannot be followed, like an execution alias', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'accountswitch-alias-'));
  try {
    const link = join(folder, 'py.exe');
    symlinkSync(join(folder, 'nowhere'), link, 'junction');
    assert.equal(pathExists(link), true);
    assert.equal(pathExists(join(folder, 'none.exe')), false);
    assert.equal(pathExists(folder), true);
    assert.equal(realCheckDeps({ exclusive: (task) => task() }).exists, pathExists);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('a py that exists only as an alias on PATH is found and asked, so no second Python', async () => {
  const windowsApps = `${LOCAL}\\Microsoft\\WindowsApps`;
  const pc = fakePc({ present: [`${windowsApps}\\py.exe`], userPath: windowsApps });
  const [result] = (await runChecks(pc.check, [itemById('python')])).results;
  assert.equal(result.status, 'installed');
  assert.equal(pc.named('py')[0].program, `${windowsApps}\\py.exe`);
});

// --- Half-installed Git

const brokenGit = (over) => (request, name, pc) => {
  if (name === 'winget') {
    pc.add(GIT);
    return ok();
  }
  if (name === 'git') return exit(1);
  return over?.(request, name, pc);
};

test('git.exe there but git --version failing: the install is not done', () =>
  withRunner({ on: brokenGit() }, async ({ runner, pc }) => {
    await runner.start(auto('git'));
    await until(() => runner.progress().phase === 'waiting');
    const item = itemOf(runner.progress(), 'git');
    assert.equal(item.status, 'failed');
    assert.equal(item.reason, 'NOT_DETECTED');
    assert.equal(pc.named('winget').length, 1);
    // The fallback got its turn: the lookup of the newest Git, then that installer.
    assert.deepEqual(pc.downloads, [
      'https://api.github.com/repos/git-for-windows/git/releases/latest',
      LATEST_URLS.git,
    ]);
  }));

test('a retry of that is not fooled by the file either, and a working Git then counts', () => {
  let fixed = false;
  return withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(GIT);
          return ok();
        }
        if (name === 'git') return fixed ? ok('git version 2.56.0') : exit(1);
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await until(() => runner.progress().phase === 'waiting');
      const before = pc.named('winget').length;
      await runner.retry('git');
      await until(
        () =>
          runner.progress().phase === 'waiting' && statusOf(runner.progress(), 'git') === 'failed',
      );
      assert.ok(pc.named('winget').length > before, 'it tried again, not "already installed"');
      fixed = true;
      await runner.retry('git');
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'git'), 'done');
    },
  );
});

test('a git --version that does not answer after an install is unknown, not done', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(GIT);
          return ok();
        }
        if (name === 'git') return timedOut();
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'git').reason, 'CHECK_FAILED');
      assert.equal(pc.downloads.length, 0);
    },
  ));

test('for an existing user nothing changes: the plain check and a first run accept the file', async () => {
  const pc = fakePc({
    present: [GIT],
    on: (request, name) => (name === 'git' ? exit(1) : undefined),
  });
  const [result] = (await runChecks(pc.check, [itemById('git')])).results;
  assert.equal(result.status, 'installed');
  await withRunner(
    { present: [GIT], on: (request, name) => (name === 'git' ? exit(1) : undefined) },
    async ({ runner, pc: runnerPc }) => {
      await runner.start(auto('git'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'git'), 'done');
      assert.equal(runnerPc.named('winget').length, 0);
    },
  );
});

test('the other checks are not affected by the bar set after an install', async () => {
  const pc = fakePc({ present: [PY] });
  const [result] = (await runChecks(pc.check, [itemById('python')], { requireCommand: true }))
    .results;
  assert.equal(result.status, 'installed');
  assert.equal(pc.named('py').length, 1);
});

const CODEX = `${APPDATA}\\npm\\codex.cmd`;

// --- The tool-role note is retired (SPEC 3.8 part 4, #288)

const AGENTS = `${HOME}\\.codex\\AGENTS.md`;

test('rhino-settings writes neither rule file, whatever they hold', () => {
  const bytes = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x0d, 0x0a]);
  return withRunner(
    {
      present: [RHINO, CLAUDE, CODEX],
      files: { [SETTINGS]: XML('True'), [NOTE]: bytes },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.equal(itemOf(runner.progress(), 'rhino-settings').status, 'done');
      assert.deepEqual(pc.files.read(NOTE), bytes);
      assert.equal(pc.files.read(NOTE_BACKUP), undefined);
      assert.equal(pc.files.read(AGENTS), undefined);
    },
  );
});
