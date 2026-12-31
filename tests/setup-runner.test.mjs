import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { getHeapSpaceStatistics } from 'node:v8';
import { realCheckDeps } from '../src/core/setup/check-deps.ts';
import { runCommand } from '../src/core/system/commands.ts';
import {
  buildInstallDeps,
  CANCEL_GRACE_MS,
  ITEM_TIMEOUT_MS,
  underNodeTest,
} from '../src/core/setup/install-deps.ts';
import { readLogTail } from '../src/core/setup/install-log.ts';
import { SetupService } from '../src/core/setup/service.ts';
import { checkDeps } from './helpers/check-deps.mjs';
import {
  APPDATA,
  BIN,
  changesOf,
  CLAUDE_CONFIG,
  commandName,
  exit,
  fakePc,
  HOME,
  itemOf,
  LOCAL,
  NOTE,
  notThere,
  ok,
  PROGRAMS,
  SECRET,
  SETTINGS,
  stateIn,
  statusOf,
  until,
  WINGET,
  LATEST,
  LATEST_URLS,
  LAUNCHER,
  LAUNCHER_COMMAND,
  RHINOMCP_ROOT,
  RUNTIME,
  withRunner,
} from './helpers/setup-install-helpers.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';
import { catalog, PINS } from './helpers/setup-facts.mjs';

const { test } = engineTests();

const GIT = `${PROGRAMS}\\Git\\cmd\\git.exe`;
const GH = `${PROGRAMS}\\GitHub CLI\\gh.exe`;
const NODE = `${PROGRAMS}\\nodejs\\node.exe`;
const NPM_CLI = `${PROGRAMS}\\nodejs\\node_modules\\npm\\bin\\npm-cli.js`;
const UV = `${BIN}\\uv.exe`;
const UVX = `${BIN}\\uvx.exe`;
const PY = `${LOCAL}\\Programs\\Python\\Launcher\\py.exe`;
const CLAUDE = `${BIN}\\claude.exe`;
const CODEX = `${APPDATA}\\npm\\codex.cmd`;
const npmShim = (name) => `${APPDATA}\\npm\\${name}.cmd`;
const RHINO = `${PROGRAMS}\\Rhino 8\\System\\Rhino.exe`;
const YAK = `${PROGRAMS}\\Rhino 8\\System\\Yak.exe`;
const DECLINED = 2316632332;

const auto = (...items) => ({ items, mode: 'auto' });

// --- Nothing real can run

test('the guard is on in this suite', () => {
  assert.equal(underNodeTest(), true);
});

test('a default real runner refuses to exist under node --test', () => {
  const fake = fakePc();
  const fakes = { run: fake.check.run, env: fake.check.env, home: fake.check.home };
  const real = (over) => realCheckDeps({ exclusive: (task) => task(), ...fakes, ...over });
  const fetch = async () => new Response('');
  assert.throws(() => buildInstallDeps(real({ run: runCommand }), 'x', { fetch }), /REAL_INSTALL/);
  assert.throws(() => buildInstallDeps(real({}), 'x', {}), /REAL_INSTALL.*fetch/);
  assert.throws(() => buildInstallDeps(real({ env: process.env }), 'x', { fetch }), /REAL_INSTALL/);
  assert.throws(() => buildInstallDeps(real({ home: homedir() }), 'x', { fetch }), /REAL_INSTALL/);
  assert.equal(buildInstallDeps(real({}), 'x', { fetch }).check.run, fakes.run);
});

test('a service with no fakes refuses to start a run, and asking about runs builds nothing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-setup-guard-'));
  try {
    const service = new SetupService(directory, (task) => task());
    assert.equal(service.runProgress(), null);
    assert.equal(service.log(), '');
    assert.throws(
      () => service.cancelRun(),
      (error) => error.code === 'SETUP_RUN_NOT_ACTIVE',
    );
    assert.throws(
      () => service.skipItem('git'),
      (error) => error.code === 'SETUP_RUN_NOT_WAITING',
    );
    assert.throws(
      () => service.retryItem('nope'),
      (error) => error.code === 'INVALID_INPUT',
    );
    assert.throws(() => service.startRun(auto('git')), /REAL_INSTALL/);
    assert.equal(service.runProgress(), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('after a run the engine gives back the memory that the run took (#435)', async () => {
  const MB = 1024 * 1024;
  const young = () =>
    getHeapSpaceStatistics().find((space) => space.space_name === 'new_space').space_size / MB;
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-setup-memory-'));
  try {
    const pc = fakePc({ present: [GIT] });
    const service = new SetupService(directory, (task) => task(), pc.check, pc.overrides);
    // As a run with much to read leaves it: V8 grows this space and, once idle, never shrinks it.
    for (let kept = []; young() < 8; ) kept.push(Array(1000).fill(kept.length));
    service.startRun(auto('git'));
    await until(() => service.runProgress().phase === 'finished', 'the run finished');
    await until(() => young() <= 2, 'the memory given back');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the defaults are the ones in the SPEC', () => {
  assert.equal(ITEM_TIMEOUT_MS, 15 * 60 * 1000);
  assert.equal(CANCEL_GRACE_MS, 30 * 1000);
});

test('no setup source stops a program by name or writes PATH through setx', () => {
  const folders = ['setup-manifest', 'src/core/setup', 'src/core/system', 'src/engine/src/setup'];
  for (const folder of folders) {
    const files = readdirSync(folder, { recursive: true, withFileTypes: true });
    for (const file of files.filter((entry) => entry.isFile())) {
      const path = join(file.parentPath, file.name);
      const text = readFileSync(path, 'utf8');
      for (const banned of [
        /taskkill/i,
        /Stop-Process/i,
        /\/IM\b/,
        /--factory-startup['"]/,
        /['"]setx['"]/,
      ])
        assert.doesNotMatch(text, banned, path);
    }
  }
});

// --- Starting

test('a run goes in catalog order, once per item, whatever order was asked', () =>
  withRunner({ present: [GIT, NODE, UV, UVX, PY] }, async ({ runner }) => {
    const run = await runner.start({ items: ['python', 'git', 'uv', 'git', 'node'], mode: 'auto' });
    assert.deepEqual(
      run.items.map((item) => item.id),
      ['git', 'node', 'uv', 'python'],
    );
    assert.equal(run.phase, 'running');
    assert.equal(run.mode, 'auto');
    assert.equal(run.cancelling, false);
    await runner.settled();
    assert.equal(runner.progress().phase, 'finished');
    assert.ok(runner.progress().finishedAt);
  }));

test('the catalog puts every dependency before what depends on it', () => {
  const seen = new Set();
  for (const item of catalog.items) {
    for (const id of item.dependsOn) assert.ok(seen.has(id), `${item.id} after ${id}`);
    seen.add(item.id);
  }
});

test('unknown items, an empty list and a replace that is no MCP item are refused', () =>
  withRunner({}, async ({ runner, pc }) => {
    for (const request of [
      auto('nope'),
      auto('git', 'nope'),
      auto(),
      { items: ['git'], mode: 'auto', replace: ['git'] },
      { items: ['git'], mode: 'auto', replace: ['nope'] },
    ])
      await assert.rejects(
        () => runner.start(request),
        (error) => error.code === 'INVALID_INPUT',
        JSON.stringify(request),
      );
    assert.equal(pc.calls.length, 0);
    assert.equal(runner.progress(), null);
  }));

test('one run at a time; after it ends another may start', async () => {
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  await withRunner(
    {
      on: async (_request, name) => {
        if (name === 'winget') {
          await hold;
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      assert.equal(runner.active(), true);
      await until(() => pc.named('winget').length === 1, 'winget started');
      await assert.rejects(
        () => runner.start(auto('node')),
        (error) => error.code === 'SETUP_RUN_ACTIVE',
      );
      pc.add(GIT);
      release();
      await runner.settled();
      assert.equal(runner.active(), false);
      await runner.start(auto('git'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'git'), 'done');
    },
  );
});

test('elsewhere than Windows and macOS no run starts, and macOS refuses a Windows-only item', async () => {
  const pc = fakePc();
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-setup-mac-'));
  try {
    const service = new SetupService(
      directory,
      (task) => task(),
      { ...pc.check, platform: 'linux' },
      pc.overrides,
    );
    assert.throws(
      () => service.startRun(auto('git')),
      (error) => error.code === 'UNSUPPORTED_PLATFORM',
    );
    const mac = new SetupService(
      directory,
      (task) => task(),
      { ...pc.check, platform: 'darwin' },
      pc.overrides,
    );
    assert.throws(
      () => mac.startRun(auto('rhino')),
      (error) => error.code === 'INVALID_INPUT',
    );
    assert.equal(pc.calls.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// --- One item

test('an item already installed is done and installs nothing', () =>
  withRunner({ present: [GIT] }, async ({ runner, pc }) => {
    await runner.start(auto('git'));
    await runner.settled();
    const item = itemOf(runner.progress(), 'git');
    assert.equal(item.status, 'done');
    assert.equal(item.foundVersion, '2.50.0');
    assert.equal(pc.named('winget').length, 0);
    assert.equal(pc.downloads.length, 0);
    assert.ok(item.startedAt && item.finishedAt);
  }));

test('an item that reports installed after its install is done, with the version found', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(GIT);
          return ok();
        }
      },
    },
    async ({ runner, pc, directory }) => {
      await runner.start(auto('git'));
      await runner.settled();
      const run = runner.progress();
      assert.equal(statusOf(run, 'git'), 'done');
      assert.equal(itemOf(run, 'git').foundVersion, '2.50.0');
      const [install] = pc.named('winget');
      assert.equal(install.program, WINGET);
      assert.deepEqual(install.args, [
        'install',
        '--id',
        'Git.Git',
        '-e',
        '--source',
        'winget',
        '--accept-source-agreements',
        '--accept-package-agreements',
        '--disable-interactivity',
      ]);
      assert.equal(install.timeoutMs <= 15 * 60 * 1000, true);
      assert.equal(pc.downloads.length, 0);
      const state = stateIn(directory);
      assert.equal(state.items.git.status, 'done');
      assert.equal(state.items.git.version, '2.50.0');
      assert.equal(state.mode, 'auto');
      assert.ok(state.finishedAt);
    },
  ));

test('a mayElevate item tells the user about the prompt while it runs, and not afterwards', async () => {
  let during;
  let current;
  await withRunner(
    {
      on: (_request, name, pc) => {
        if (name === 'winget') {
          during = current.progress();
          pc.add(GIT);
          return ok();
        }
      },
    },
    async ({ runner }) => {
      current = runner;
      await runner.start(auto('git'));
      await runner.settled();
      assert.equal(
        itemOf(during, 'git').message,
        "권한 확인 창이 뜨면 '예'를 누르세요. 창이 안 보이면 작업 표시줄을 확인하세요.",
      );
      assert.equal(itemOf(during, 'git').status, 'running');
      assert.equal(itemOf(runner.progress(), 'git').message, undefined);
    },
  );
});

test('every program gets the fresh PATH, no keys and no account folder', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(GIT);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await runner.settled();
      assert.ok(!pc.env.PATH.includes('stale'));
      const [install] = pc.named('winget');
      assert.ok(install.env.PATH.includes('C:\\Windows\\System32'));
      for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_CONFIG_DIR', 'CLAUDECODE'])
        assert.equal(install.env[name], undefined, name);
    },
  ));

// --- winget, then the fallback

test('a failing winget moves to the fallback: the newest LTS, found with its published hash', () =>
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
      await runner.start(auto('node'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'node'), 'done');
      assert.deepEqual(pc.downloads, [
        'https://nodejs.org/dist/index.json',
        `https://nodejs.org/dist/v${LATEST.node}/SHASUMS256.txt`,
        LATEST_URLS.node,
      ]);
      const [msi] = pc.named('msiexec');
      assert.equal(msi.program, 'C:\\Windows\\System32\\msiexec.exe');
      assert.equal(msi.args[0], '/i');
      assert.ok(msi.args[1].endsWith(`node-v${LATEST.node}-x64.msi`));
      assert.deepEqual(msi.args.slice(2), ['/passive', '/norestart']);
      // The installer is gone once it ran.
      assert.equal(pc.files.read(msi.args[1]), undefined);
    },
  ));

test('a winget that cannot start moves to the fallback; the file itself is what runs', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') return notThere();
        if (name.startsWith('git-')) {
          pc.add(GIT);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'git'), 'done');
      const installer = pc.calls.find((call) => commandName(call).startsWith('git-'));
      assert.deepEqual(installer.args, ['/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']);
      assert.deepEqual(pc.downloads, [
        'https://api.github.com/repos/git-for-windows/git/releases/latest',
        LATEST_URLS.git,
      ]);
    },
  ));

test('winget says done but the program is not there: the fallback still gets its turn', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'msiexec') {
          pc.add(NODE);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('node'));
      await runner.settled();
      assert.equal(pc.named('winget').length, 1);
      assert.equal(pc.named('msiexec').length, 1);
      assert.equal(statusOf(runner.progress(), 'node'), 'done');
    },
  ));

test('an installer exit code does not matter once the program is there', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') return exit(1);
        if (name === 'msiexec') {
          // 3010: installed, a restart is wanted.
          pc.add(NODE);
          return exit(3010);
        }
      },
    },
    async ({ runner }) => {
      await runner.start(auto('node'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'node'), 'done');
    },
  ));

test('a download from a host off the list ends in failed and runs nothing', () =>
  withRunner(
    {
      on: (request, name) => (name === 'winget' ? exit(1) : undefined),
      fetch: async () =>
        new Response(null, { status: 302, headers: { location: 'https://example.com/x.msi' } }),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('node'));
      await until(() => runner.progress().phase === 'waiting');
      const item = itemOf(runner.progress(), 'node');
      assert.equal(item.status, 'failed');
      assert.equal(item.reason, 'DOWNLOAD_BLOCKED');
      assert.equal(pc.named('msiexec').length, 0);
    },
  ));

// --- Elevation (SPEC 3.6)

for (const [label, code] of [
  ['as the unsigned number', DECLINED],
  ['as the signed number', DECLINED | 0],
])
  test(`a declined winget prompt ends the item, ${label}, and no fallback starts`, () =>
    withRunner(
      { on: (request, name) => (name === 'winget' ? exit(code) : undefined) },
      async ({ runner, pc }) => {
        await runner.start(auto('git', 'uv'));
        await until(() => runner.progress().phase === 'waiting');
        const item = itemOf(runner.progress(), 'git');
        assert.equal(item.status, 'failed');
        assert.equal(item.reason, 'ELEVATION_DECLINED');
        assert.equal(item.message, "권한 확인에서 '아니요'를 눌렀습니다.");
        assert.equal(pc.downloads.length, 0);
        assert.equal(statusOf(runner.progress(), 'uv'), 'pending');
      },
    ));

for (const code of [1602, 1223])
  test(`msiexec exit ${code} is a declined prompt`, () =>
    withRunner(
      {
        on: (request, name) =>
          name === 'winget' ? notThere() : name === 'msiexec' ? exit(code) : undefined,
      },
      async ({ runner }) => {
        await runner.start(auto('node'));
        await until(() => runner.progress().phase === 'waiting');
        assert.equal(itemOf(runner.progress(), 'node').reason, 'ELEVATION_DECLINED');
      },
    ));

test('Inno Setup exit 2 is a declined prompt for the Git fallback', () =>
  withRunner(
    {
      on: (request, name) =>
        name === 'winget' ? notThere() : name.startsWith('git-') ? exit(2) : undefined,
    },
    async ({ runner }) => {
      await runner.start(auto('git'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'git').reason, 'ELEVATION_DECLINED');
    },
  ));

test('exit 2 from winget or 1602 from Git are ordinary failures, not a decline', () =>
  withRunner(
    {
      on: (request, name) =>
        name === 'winget' ? exit(2) : name.startsWith('git-') ? exit(1602) : undefined,
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(pc.downloads.filter((url) => url.endsWith('.exe')).length, 1);
      assert.equal(itemOf(runner.progress(), 'git').reason, 'INSTALL_FAILED');
    },
  ));

// --- Failed, skip, retry (SPEC 3.4)

test('a failed item stops the run, and skip marks it and goes on', () =>
  withRunner(
    {
      present: [UV, UVX],
      on: (request, name) => (['winget', 'msiexec'].includes(name) ? exit(1) : undefined),
    },
    async ({ runner, directory }) => {
      await runner.start(auto('node', 'uv'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(runner.active(), true);
      assert.equal(statusOf(runner.progress(), 'node'), 'failed');
      assert.equal(statusOf(runner.progress(), 'uv'), 'pending');
      assert.equal(stateIn(directory).items.node.status, 'failed');
      assert.equal(stateIn(directory).finishedAt, undefined);

      const answer = await runner.skip('node');
      assert.equal(statusOf(answer, 'node'), 'skipped');
      await runner.settled();
      const run = runner.progress();
      assert.equal(run.phase, 'finished');
      assert.equal(statusOf(run, 'uv'), 'done');
      assert.equal(stateIn(directory).items.node.status, 'skipped');
    },
  ));

test('retry runs the failed item again and goes on', () => {
  let attempts = 0;
  return withRunner(
    {
      on: (request, name, pc) => {
        if (name !== 'winget') return undefined;
        attempts++;
        if (attempts === 1) return exit(2316632332);
        pc.add(GIT);
        return ok();
      },
    },
    async ({ runner }) => {
      await runner.start(auto('git'));
      await until(() => runner.progress().phase === 'waiting');
      const answer = await runner.retry('git');
      assert.equal(answer.phase, 'running');
      assert.equal(statusOf(answer, 'git'), 'pending');
      assert.equal(itemOf(answer, 'git').reason, undefined);
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'git'), 'done');
      assert.equal(attempts, 2);
    },
  );
});

test('skip and retry are refused unless the run waits on that item', () =>
  withRunner(
    { present: [UV, UVX], on: (request, name) => (name === 'winget' ? exit(DECLINED) : undefined) },
    async ({ runner }) => {
      const notWaiting = (error) => error.code === 'SETUP_RUN_NOT_WAITING';
      await assert.rejects(() => runner.skip('git'), notWaiting);
      await runner.start(auto('git', 'uv'));
      await until(() => runner.progress().phase === 'waiting');
      await assert.rejects(() => runner.retry('uv'), notWaiting);
      await assert.rejects(() => runner.skip('codex'), notWaiting);
      await assert.rejects(
        () => runner.retry('nope'),
        (error) => error.code === 'INVALID_INPUT',
      );
      await runner.skip('git');
      await runner.settled();
      await assert.rejects(() => runner.retry('git'), notWaiting);
    },
  ));

// --- Dependencies and needs-user (end of SPEC 3.4)

test('Rhino missing is needs-user, does not stop the run, and its items wait with a message', () =>
  withRunner(
    { present: [CLAUDE, UV, UVX], files: { [SETTINGS]: settingsXml('False') } },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      const run = runner.progress();
      assert.equal(run.phase, 'finished');
      const rhino = itemOf(run, 'rhino');
      assert.equal(rhino.status, 'needs-user');
      assert.equal(rhino.message, 'Rhino 8을 먼저 설치하세요');
      const id = 'rhino-settings';
      const item = itemOf(run, id);
      assert.equal(item.status, 'skipped', id);
      assert.equal(item.reason, 'WAITING_FOR');
      assert.match(item.message, /Rhino 8/);
      assert.equal(pc.named('yak').length, 0);
    },
  ));

test('a dependency failed and skipped makes what needs it skipped too; the rest continue', () =>
  withRunner(
    {
      present: [UV, UVX],
      on: (request, name) => (['winget', 'msiexec'].includes(name) ? exit(1) : undefined),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('node', 'uv', 'codex'));
      await until(() => runner.progress().phase === 'waiting');
      await runner.skip('node');
      await runner.settled();
      const run = runner.progress();
      assert.equal(statusOf(run, 'uv'), 'done');
      assert.equal(statusOf(run, 'codex'), 'skipped');
      assert.match(itemOf(run, 'codex').message, /Node\.js/);
      assert.equal(pc.calls.filter((call) => call.args.includes('@openai/codex')).length, 0);
    },
  ));

test('a dependency outside the run is checked instead', () =>
  withRunner({}, async ({ runner, pc }) => {
    await runner.start(auto('codex'));
    await runner.settled();
    assert.equal(statusOf(runner.progress(), 'codex'), 'skipped');
    assert.equal(pc.calls.filter((call) => call.args.includes('@openai/codex')).length, 0);
    pc.add(NODE);
    pc.add(NPM_CLI);
    pc.on = undefined;
    await runner.start(auto('codex'));
    await until(() => runner.progress().phase === 'waiting');
    assert.equal(pc.calls.filter((call) => call.args.includes('@openai/codex')).length, 1);
  }));

test('a check that cannot answer is failed, and nothing installs over the unknown', () =>
  withRunner(
    {
      present: [CLAUDE, UV, UVX],
      files: { [CLAUDE_CONFIG]: '{ broken' },
    },
    async ({ runner, pc }) => {
      await runner.start(confirmed);
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'shared-mcp').reason, 'CHECK_FAILED');
      assert.equal(mcpWrites(pc).length, 0);
      assert.equal(pc.files.read(CLAUDE_CONFIG).toString(), '{ broken');
    },
  ));

// --- Timeouts and cancel (SPEC 3.4)

test('a timeout ends the item and starts no fallback', () =>
  withRunner(
    {
      on: (request, name) =>
        name === 'winget' ? { code: null, stdout: '', stderr: '', timedOut: true } : undefined,
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'git').reason, 'TIMEOUT');
      assert.equal(pc.downloads.length, 0);
    },
  ));

test('each command gets only what is left of the item time', () =>
  withRunner(
    { itemTimeoutMs: 60000, on: (request, name) => (name === 'winget' ? exit(1) : undefined) },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await until(() => runner.progress().phase === 'waiting');
      assert.ok(pc.named('winget')[0].timeoutMs <= 60000);
    },
  ));

function hanging(pc, request) {
  return new Promise((resolve) => {
    pc.finishCommand = () => resolve(ok());
    request.signal.addEventListener('abort', () =>
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, cancelled: true }),
    );
  });
}

test('cancel lets the current command end, and starts nothing after it', () =>
  withRunner(
    { on: (request, name, pc) => (name === 'winget' ? hanging(pc, request) : undefined) },
    async ({ runner, pc, directory }) => {
      await runner.start(auto('git', 'uv'));
      await until(() => pc.finishCommand, 'winget started');
      const answer = await runner.cancel();
      assert.equal(answer.cancelling, true);
      assert.equal(answer.phase, 'running');
      assert.equal(pc.named('winget')[0].signal.aborted, false);

      pc.finishCommand();
      await runner.settled();
      const run = runner.progress();
      assert.equal(run.phase, 'cancelled');
      assert.equal(run.cancelling, false);
      assert.equal(runner.active(), false);
      assert.equal(itemOf(run, 'git').reason, 'CANCELLED');
      assert.equal(itemOf(run, 'uv').status, 'skipped');
      assert.equal(itemOf(run, 'uv').reason, 'CANCELLED');
      assert.equal(pc.downloads.length, 0);
      // An item never reached is not recorded as if it had run.
      assert.equal(stateIn(directory).items.uv, undefined);
      assert.ok(stateIn(directory).finishedAt);
    },
  ));

test('a command that outlasts the grace period is killed through its own signal', () =>
  withRunner(
    {
      cancelGraceMs: 5,
      on: (request, name, pc) => (name === 'winget' ? hanging(pc, request) : undefined),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await until(() => pc.finishCommand, 'winget started');
      await runner.cancel();
      await runner.settled();
      assert.equal(pc.named('winget')[0].signal.aborted, true);
      assert.equal(runner.progress().phase, 'cancelled');
      assert.equal(itemOf(runner.progress(), 'git').reason, 'CANCELLED');
      // Killing went through the signal alone: no command was started to do it.
      assert.equal(pc.calls.filter((call) => /taskkill|tskill/i.test(call.program)).length, 0);
    },
  ));

test('a program that finished installing just as cancel came still counts as done', () =>
  withRunner(
    { on: (request, name, pc) => (name === 'winget' ? hanging(pc, request) : undefined) },
    async ({ runner, pc }) => {
      await runner.start(auto('git', 'uv'));
      await until(() => pc.finishCommand, 'winget started');
      await runner.cancel();
      pc.add(GIT);
      pc.finishCommand();
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'git'), 'done');
      assert.equal(statusOf(runner.progress(), 'uv'), 'skipped');
      // Git's folder is off PATH, but no new write starts after a cancel.
      assert.deepEqual(pc.pathWrites, []);
    },
  ));

test('cancel stops a download at once', () => {
  const started = [];
  return withRunner(
    {
      on: (request, name) => (name === 'winget' ? notThere() : undefined),
      fetch: (url, init) =>
        new Promise((_resolve, reject) => {
          started.push(url);
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await until(() => started.length === 1, 'download started');
      await runner.cancel();
      await runner.settled();
      assert.equal(runner.progress().phase, 'cancelled');
      assert.equal(itemOf(runner.progress(), 'git').reason, 'CANCELLED');
      assert.equal(pc.calls.filter((call) => commandName(call).startsWith('git-')).length, 0);
    },
  );
});

test('cancel while waiting on a failed item ends the run', () =>
  withRunner(
    { on: (request, name) => (name === 'winget' ? exit(DECLINED) : undefined) },
    async ({ runner }) => {
      await runner.start(auto('git', 'uv'));
      await until(() => runner.progress().phase === 'waiting');
      await runner.cancel();
      await runner.settled();
      assert.equal(runner.progress().phase, 'cancelled');
      assert.equal(statusOf(runner.progress(), 'git'), 'failed');
      assert.equal(statusOf(runner.progress(), 'uv'), 'skipped');
    },
  ));

test('cancel without an active run is refused; twice is the same as once', () =>
  withRunner(
    { on: (request, name, pc) => (name === 'winget' ? hanging(pc, request) : undefined) },
    async ({ runner, pc }) => {
      const none = (error) => error.code === 'SETUP_RUN_NOT_ACTIVE';
      await assert.rejects(() => runner.cancel(), none);
      await runner.start(auto('git'));
      await until(() => pc.finishCommand, 'winget started');
      await runner.cancel();
      assert.equal((await runner.cancel()).cancelling, true);
      pc.finishCommand();
      await runner.settled();
      await assert.rejects(() => runner.cancel(), none);
    },
  ));

// --- PATH after an install (SPEC 3.5)

test('a program whose folder is on no PATH gets the folder appended, then the broadcast', () =>
  withRunner(
    {
      userPath: 'C:\\Mine;%USERPROFILE%\\own',
      on: (request, name, pc) => {
        if (name === 'powershell' && request.args.at(-1).includes('install.ps1')) return undefined;
        if (name === 'powershell' && request.args.at(-1).includes('ACCOUNTSWITCH_SCRIPT')) {
          pc.add(UV);
          pc.add(UVX);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('uv'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'uv'), 'done');
      assert.deepEqual(pc.pathWrites, ['C:\\Mine;%USERPROFILE%\\own;%USERPROFILE%\\.local\\bin']);
      assert.equal(pc.broadcasts, 1);
      const names = pc.calls.map(commandName);
      assert.ok(!names.includes('setx'));
      assert.ok(!names.includes('reg'));
    },
  ));

test('a folder already on either PATH is left alone', () =>
  withRunner(
    {
      present: [GIT, UV, UVX],
      machinePath: `C:\\Windows\\System32;${PROGRAMS}\\Git\\cmd`,
      userPath: '%USERPROFILE%\\.local\\bin',
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git', 'uv'));
      await runner.settled();
      assert.deepEqual(pc.pathWrites, []);
      assert.equal(pc.broadcasts, 0);
    },
  ));

test('when the user PATH cannot be read nothing is written, and the program still counts', async () => {
  for (const said of [exit(1), ok('no path'), ok('{}'), ok('{"value":5}')])
    await withRunner(
      {
        present: [UV, UVX],
        userPath: 'C:\\Mine',
        on: (request, name) =>
          name === 'powershell' && request.args.at(-1).includes('OpenSubKey') ? said : undefined,
      },
      async ({ runner, pc }) => {
        await runner.start(auto('uv'));
        await runner.settled();
        assert.deepEqual(pc.pathWrites, []);
        assert.equal(statusOf(runner.progress(), 'uv'), 'done');
        assert.match(pc.log(), /PATH 추가 실패/);
      },
    );
});

test('a user PATH that would get longer than Windows takes stays as it is', () =>
  withRunner(
    { present: [UV, UVX], userPath: `C:\\${'a'.repeat(32_000)}` },
    async ({ runner, pc }) => {
      await runner.start(auto('uv'));
      await runner.settled();
      assert.deepEqual([pc.pathWrites, pc.broadcasts], [[], 0]);
      assert.equal(statusOf(runner.progress(), 'uv'), 'done');
      assert.match(pc.log(), /PATH 추가 실패/);
    },
  ));

test('nothing is appended for a program that is not in that folder', () =>
  withRunner(
    {
      userPath: 'C:\\Mine',
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(`${LOCAL}\\Programs\\Git\\cmd\\git.exe`);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await runner.settled();
      assert.deepEqual(pc.pathWrites, ['C:\\Mine;%LOCALAPPDATA%\\Programs\\Git\\cmd']);
    },
  ));

// --- Base items

test('uv and Claude Code: the script is fetched through the host list, then run', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'powershell' && request.args.at(-1).includes('ACCOUNTSWITCH_SCRIPT')) {
          assert.equal(
            pc.files.read(request.env.ACCOUNTSWITCH_SCRIPT).toString(),
            'installer bytes',
          );
          if (request.env.ACCOUNTSWITCH_SCRIPT.includes('claude-install')) pc.add(CLAUDE);
          else {
            pc.add(UV);
            pc.add(UVX);
          }
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('uv', 'claude'));
      await runner.settled();
      assert.deepEqual(pc.downloads, [
        'https://astral.sh/uv/install.ps1',
        'https://claude.ai/install.ps1',
      ]);
      assert.equal(statusOf(runner.progress(), 'uv'), 'done');
      assert.equal(statusOf(runner.progress(), 'claude'), 'done');
      assert.equal(pc.calls.filter((call) => call.env?.ACCOUNTSWITCH_SCRIPT).length, 2);
    },
  ));

test('the Claude Code install runs inside the account lock, uv outside it', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'powershell' && request.env?.ACCOUNTSWITCH_SCRIPT) {
          if (pc.files.read(request.env.ACCOUNTSWITCH_SCRIPT)) {
            if (request.env.ACCOUNTSWITCH_SCRIPT.includes('claude-install')) pc.add(CLAUDE);
            else {
              pc.add(UV);
              pc.add(UVX);
            }
          }
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('uv', 'claude'));
      await runner.settled();
      const scripts = pc.insideLock.filter((call) => call.env?.ACCOUNTSWITCH_SCRIPT);
      assert.equal(scripts.length, 1);
      assert.ok(scripts[0].env.ACCOUNTSWITCH_SCRIPT.includes('claude-install'));
      assert.equal(scripts[0].env.CLAUDE_CONFIG_DIR, undefined);
      // The script file is cleaned up afterwards.
      assert.equal(pc.files.read(scripts[0].env.ACCOUNTSWITCH_SCRIPT), undefined);
    },
  ));

test('a script declined by the host list never reaches PowerShell', () =>
  withRunner(
    {
      fetch: async () =>
        new Response(null, { status: 302, headers: { location: 'https://example.com/a.ps1' } }),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('uv'));
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'uv').reason, 'DOWNLOAD_BLOCKED');
      assert.equal(pc.calls.filter((call) => call.env?.ACCOUNTSWITCH_SCRIPT).length, 0);
    },
  ));

test('codex: npm runs through node and npm-cli.js, not npm.cmd', () =>
  withRunner(
    {
      present: [NODE, NPM_CLI],
      on: (request, name, pc) => {
        if (name === 'node' && request.args.includes('install')) {
          pc.add(CODEX);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('codex'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'codex'), 'done');
      const install = pc.calls.find((call) => call.args.includes('@openai/codex'));
      assert.equal(install.program, NODE);
      assert.equal(install.args[0], NPM_CLI);
      assert.deepEqual(install.args.slice(1, 4), ['install', '-g', '@openai/codex']);
      assert.equal(pc.calls.filter((call) => /npm(\.cmd)?$/i.test(call.program)).length, 0);
      assert.deepEqual(pc.pathWrites.at(-1).split(';').at(-1), '%APPDATA%\\npm');
    },
  ));

test('python: the user scope winget, known folders count before PATH knows them', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(PY);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('python'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'python'), 'done');
      assert.deepEqual(pc.named('winget')[0].args.slice(-2), ['--scope', 'user']);
      assert.equal(itemOf(runner.progress(), 'python').foundVersion, '3.13.5');
      assert.ok(pc.pathWrites.at(-1).includes('%LOCALAPPDATA%\\Programs\\Python\\Launcher'));
    },
  ));

const PY_PACKAGES = catalog.items.find((item) => item.id === 'py-packages').check.packages;
const pipInstalls = (request, name, pc) => {
  if (name === 'py' && request.args.includes('install')) {
    for (const package_ of request.args.slice(request.args.indexOf('install') + 1))
      pc.pip.add(package_);
    return ok();
  }
};

test('py-packages installs only what the check found missing, in one pip call', () =>
  withRunner(
    {
      present: [PY, RUNTIME],
      pip: PY_PACKAGES.filter(
        (name) => !['beautifulsoup4', 'python-dotenv', 'rtree', 'trimesh'].includes(name),
      ),
      on: pipInstalls,
    },
    async ({ runner, pc }) => {
      await runner.start(auto('py-packages'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'py-packages'), 'done');
      const installs = pc.calls.filter((call) => call.args.includes('install'));
      assert.equal(installs.length, 1);
      assert.equal(installs[0].program, PY);
      assert.deepEqual(installs[0].args.slice(0, 3), ['-3.13', '-m', 'pip']);
      assert.deepEqual(installs[0].args.slice(-4), [
        'beautifulsoup4',
        'python-dotenv',
        'rtree',
        'trimesh',
      ]);
    },
  ));

test('the Python packages need Python, and all of them install at once when it is there', () =>
  withRunner({ present: [PY, RUNTIME], on: pipInstalls }, async ({ runner, pc }) => {
    await runner.start(auto('py-packages'));
    await runner.settled();
    assert.equal(statusOf(runner.progress(), 'py-packages'), 'done');
    const installs = pc.calls.filter((call) => call.args.includes('install'));
    assert.equal(installs.length, 1);
    assert.deepEqual(installs[0].args.slice(-PY_PACKAGES.length), PY_PACKAGES);
  }));

/**
 * Installs the Python packages where the C++ runtime is missing. `winget` and `own`: the exit codes of
 * winget and of Microsoft's own installer, and `brings` which of them puts the file there.
 */
async function withoutRuntime({ winget = 0, own = 0, brings, pip = [], fetch }) {
  let result;
  await withRunner(
    {
      present: [PY],
      pip,
      fetch,
      on: (request, name, pc) => {
        const code = { winget, vc_redist: own }[name.replace(/^.*(vc_redist).*$/, '$1')];
        if (code === undefined) return pipInstalls(request, name, pc);
        if (brings === name.replace(/^.*(vc_redist).*$/, '$1')) pc.add(RUNTIME);
        return exit(code);
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('py-packages'));
      await until(() => ['waiting', 'finished'].includes(runner.progress().phase));
      const { status, reason, message } = itemOf(runner.progress(), 'py-packages');
      // What ran, in order, but for the checks.
      const ran = pc.calls
        .map(({ program, args }) => [win32.basename(program), args])
        .filter(([, args]) => args.some((it) => /^\/?install$/.test(it)))
        .map(([name]) => (/vc_redist/i.test(name) ? 'own' : name.replace('.exe', '')));
      result = {
        status,
        reason,
        message,
        ran,
        downloads: pc.downloads,
        winget: pc.named('winget'),
      };
    },
  );
  return result;
}

test("winget brings Microsoft's C++ runtime before pip", async () => {
  const { status, message, ran, winget } = await withoutRuntime({ brings: 'winget' });
  assert.deepEqual([status, message, ran], ['done', undefined, ['winget', 'py']]);
  assert.equal(winget[0].args[2], 'Microsoft.VCRedist.2015+.x64');
});

test('with every package there, only the C++ runtime is installed', async () => {
  const { status, ran } = await withoutRuntime({ brings: 'winget', pip: PY_PACKAGES });
  assert.deepEqual([status, ran], ['done', ['winget']]);
});

test("Microsoft's own installer of the C++ runtime comes after winget", async () => {
  for (const own of [0, 1638]) {
    const { status, ran, downloads } = await withoutRuntime({
      winget: 1,
      own,
      brings: 'vc_redist',
    });
    assert.deepEqual([status, ran], ['done', ['winget', 'own', 'py']], own);
    assert.equal(downloads.length, 1);
    assert.match(
      downloads[0],
      /^https:\/\/download\.visualstudio\.microsoft\.com\/.*\/VC_redist\.x64\.exe$/,
    );
  }
});

test('a C++ runtime that is there counts, whatever winget says; a restart is told', async () => {
  // INSTALL_DOWNGRADE: a newer one is there.
  const newer = await withoutRuntime({ winget: 0x8a15010e, brings: 'winget' });
  assert.deepEqual([newer.status, newer.ran], ['done', ['winget', 'py']]);
  const note = 'PC를 다시 시작해야 설치가 마무리됩니다.';
  // INSTALL_REBOOT_REQUIRED_TO_FINISH
  const restart = await withoutRuntime({ winget: 0x8a150109, brings: 'winget' });
  assert.deepEqual([restart.status, restart.message], ['done', note]);
  const own = await withoutRuntime({ winget: 1, own: 3010, brings: 'vc_redist' });
  assert.deepEqual([own.status, own.message], ['done', note]);
});

test('without the C++ runtime pip does not run, and the row says why', async () => {
  const cases = [
    [{ winget: 2316632332 }, 'failed', 'ELEVATION_DECLINED', ['winget']],
    [{ winget: 1, own: 1602 }, 'failed', 'ELEVATION_DECLINED', ['winget', 'own']],
    [{ winget: 1, own: 1223 }, 'failed', 'ELEVATION_DECLINED', ['winget', 'own']],
    [{ winget: 0x8a15010f }, 'needs-user', 'WINGET_BLOCKED_BY_POLICY', ['winget']],
    [{ winget: 1, own: 3010 }, 'needs-user', 'REBOOT_PENDING', ['winget', 'own']],
    [{ winget: 1, own: 1638 }, 'failed', 'RUNTIME_FAILED', ['winget', 'own']],
    [{}, 'failed', 'RUNTIME_FAILED', ['winget', 'own']],
    [
      { winget: 1, fetch: async () => new Response('other') },
      'failed',
      'HASH_MISMATCH',
      ['winget'],
    ],
    [
      { winget: 1, fetch: async () => new Response('', { status: 404 }) },
      'failed',
      'DOWNLOAD_FAILED',
      ['winget'],
    ],
  ];
  for (const [options, ...expected] of cases) {
    const { status, reason, message, ran } = await withoutRuntime(options);
    assert.deepEqual([status, reason, ran], expected);
    assert.match(message, /[가-힣]/);
  }
});

// --- env

const envItem = (over, body) =>
  withRunner(
    {
      userPath: 'C:\\Mine',
      pythonUtf8: null,
      policy: { MachinePolicy: 'Undefined', UserPolicy: 'Undefined', CurrentUser: 'Undefined' },
      ...over,
    },
    async (context) => {
      await context.runner.start(auto('env'));
      await context.runner.settled();
      await body(context);
    },
  );

test('env sets what is missing, keeps REG_EXPAND_SZ through its own script, and broadcasts', () =>
  envItem({}, async ({ runner, pc }) => {
    assert.equal(statusOf(runner.progress(), 'env'), 'done');
    assert.deepEqual(pc.pathWrites, ['C:\\Mine;%USERPROFILE%\\.local\\bin']);
    assert.equal(pc.pythonUtf8, '1');
    assert.equal(pc.policy.CurrentUser, 'RemoteSigned');
    assert.equal(pc.broadcasts, 2);
    const write = pc.calls.find((call) => call.args.at(-1)?.includes("SetValue('Path'"));
    assert.ok(write.args.at(-1).includes('ExpandString'));
    // The value travels in the environment, not on a command line.
    assert.ok(!write.args.join(' ').includes('C:\\Mine'));
    assert.ok(!pc.log().includes('C:\\Mine'), 'PATH stays out of the log');
    const policy = pc.calls.find((call) => call.args.at(-1)?.includes('Set-ExecutionPolicy'));
    assert.ok(policy.args.at(-1).includes('-Scope CurrentUser'));
  }));

test('env with everything in place changes nothing', () =>
  envItem(
    {
      userPath: BIN,
      pythonUtf8: '1',
      policy: { CurrentUser: 'RemoteSigned' },
    },
    async ({ runner, pc }) => {
      assert.equal(statusOf(runner.progress(), 'env'), 'done');
      assert.equal(itemOf(runner.progress(), 'env').message, '이미 설치됨');
      assert.deepEqual(pc.pathWrites, []);
      assert.equal(pc.broadcasts, 0);
    },
  ));

test('a group policy over the execution policy is needs-user; the rest is still set', () =>
  envItem(
    { policy: { MachinePolicy: 'AllSigned', UserPolicy: 'Undefined', CurrentUser: 'Undefined' } },
    async ({ runner, pc }) => {
      const item = itemOf(runner.progress(), 'env');
      assert.equal(item.status, 'needs-user');
      assert.equal(item.reason, 'POLICY_BLOCKED');
      assert.equal(pc.pythonUtf8, '1');
      assert.equal(pc.pathWrites.length, 1);
      assert.equal(
        pc.calls.filter((c) => c.args.at(-1)?.includes('Set-ExecutionPolicy')).length,
        0,
      );
      assert.equal(runner.progress().phase, 'finished');
    },
  ));

test('a policy the user chose is left alone', () =>
  envItem({ policy: { CurrentUser: 'AllSigned' } }, async ({ runner, pc }) => {
    assert.equal(itemOf(runner.progress(), 'env').reason, 'POLICY_LEFT_ALONE');
    assert.equal(pc.policy.CurrentUser, 'AllSigned');
    assert.equal(pc.calls.filter((c) => c.args.at(-1)?.includes('Set-ExecutionPolicy')).length, 0);
  }));

// --- MCP (SPEC 3.3, 3.7)

const claudeCalls = (pc) => pc.calls.filter((call) => commandName(call) === 'claude');
const mcpWrites = (pc) => claudeCalls(pc).filter((call) => call.args[0] === 'mcp');

const CODEX_CONFIG = `${HOME}\\.codex\\config.toml`;
const confirmed = { items: ['shared-mcp'], mode: 'auto', replace: ['shared-mcp'] };

const OURS = {
  rhino: {
    type: 'stdio',
    command: 'uv',
    args: LAUNCHER_COMMAND.slice(1),
    env: { RHINO_MCP_HOST: '127.0.0.1' },
  },
  cordyceps: { type: 'http', url: 'http://127.0.0.1:26929/mcp' },
  blender: {
    type: 'stdio',
    command: 'uvx',
    args: ['--with', 'mcp==1.30.0', 'blender-mcp@1.5.5'],
    env: { DISABLE_TELEMETRY: 'true' },
  },
};
/** A CAD server the user added, with a secret. */
const CAD = { type: 'stdio', command: 'cad-mcp', args: [], env: { TOKEN: SECRET } };
const config = (mcpServers) =>
  JSON.stringify({ oauthAccount: { emailAddress: SECRET }, mcpServers });
const CODEX_TEXT = [
  '[mcp_servers.cad]',
  `env = { TOKEN = "${SECRET}" }`,
  '',
  '[mcp_servers.cordyceps]',
  'url = "http://127.0.0.1:26929/mcp"',
  '',
].join('\n');

/** `mcp remove` of both programs, on the pretend files. */
function removes(request, name, pc) {
  if (request.args[0] !== 'mcp') return undefined;
  assert.equal(request.args[1], 'remove');
  const server = request.args.at(-1);
  if (name === 'claude') {
    const now = JSON.parse(pc.files.read(CLAUDE_CONFIG).toString());
    delete now.mcpServers[server];
    pc.files.write(CLAUDE_CONFIG, JSON.stringify(now));
  } else {
    const text = pc.files.read(CODEX_CONFIG).toString();
    pc.files.write(CODEX_CONFIG, text.slice(0, text.indexOf(`[mcp_servers.${server}]`)));
  }
  return { code: 0, stdout: SECRET, stderr: SECRET, timedOut: false };
}
const backups = (pc) => [...pc.files.store.keys()].filter((path) => path.includes('\\backups\\'));

test('정리: without the yes nothing is removed, in either mode', () =>
  withRunner(
    { present: [CLAUDE], files: { [CLAUDE_CONFIG]: config(OURS) }, on: removes },
    async ({ runner, pc }) => {
      for (const mode of ['auto', 'check']) {
        await runner.start({ items: ['shared-mcp'], mode });
        await runner.settled();
        const item = itemOf(runner.progress(), 'shared-mcp');
        assert.equal(item.status, 'needs-user');
        assert.equal(item.reason, 'REPLACE_NOT_CONFIRMED');
        assert.match(item.message, /Rhino·Grasshopper·Blender의 이전 공통 연결을 지웁니다/);
      }
      assert.equal(mcpWrites(pc).length, 0);
      assert.deepEqual(backups(pc), []);
    },
  ));

test('정리: only what AccountSwitch wrote goes, saved first, inside the lock, with nothing logged', () =>
  withRunner(
    {
      present: [CLAUDE, CODEX],
      files: {
        [CLAUDE_CONFIG]: config({
          ...OURS,
          cad: CAD,
          // The user changed this one, so it stays.
          blender: { ...OURS.blender, env: { DISABLE_TELEMETRY: 'false' } },
        }),
        [CODEX_CONFIG]: CODEX_TEXT,
      },
      on: (request, name, pc) => {
        if (request.args[0] === 'mcp')
          assert.ok(backups(pc).length, 'saved before the first one goes');
        return removes(request, name, pc);
      },
    },
    async ({ runner, pc }) => {
      const place = CLAUDE_CONFIG.replace('.claude.json', '.claude\\backups');
      const old = [1, 2, 3, 4].map((n) => `accountswitch-mcp-2026010${n}-000000`);
      pc.check.listFolders = (path) =>
        path === place
          ? [...old, ...new Set(backups(pc).map((file) => file.split('\\').at(-2)))]
          : [];
      const removed = [];
      pc.files.remove = (path) => removed.push(path);
      await runner.start(confirmed);
      await runner.settled();
      // Of the older backups only the second goes (SPEC 3.11, #410).
      assert.deepEqual(removed, [`${place}\\${old[1]}`]);
      const item = itemOf(runner.progress(), 'shared-mcp');
      assert.equal(item.status, 'done');
      assert.match(
        item.message,
        /Rhino·Grasshopper 공통 연결을 지웠습니다\. 백업은 ~\/\.claude\/backups\//,
      );
      assert.deepEqual(
        mcpWrites(pc).map((call) => call.args),
        ['rhino', 'cordyceps'].map((name) => ['mcp', 'remove', '-s', 'user', name]),
      );
      for (const call of mcpWrites(pc)) {
        assert.ok(pc.insideLock.includes(call));
        assert.equal(call.env.CLAUDE_CONFIG_DIR, undefined);
        assert.equal(call.env.ANTHROPIC_API_KEY, undefined);
      }
      const codex = pc.named('codex').filter((call) => call.args[0] === 'mcp');
      assert.deepEqual(
        codex.map((call) => call.args),
        [['mcp', 'remove', 'cordyceps']],
      );
      const left = JSON.parse(pc.files.read(CLAUDE_CONFIG)).mcpServers;
      assert.deepEqual(Object.keys(left).sort(), ['blender', 'cad']);
      assert.deepEqual(left.cad, CAD);

      const saved = backups(pc);
      assert.deepEqual(
        saved.map((path) => path.split('\\').at(-1)),
        ['claude.json', 'codex-config.toml'],
      );
      assert.deepEqual(JSON.parse(pc.files.read(saved[0])), {
        mcpServers: { rhino: OURS.rhino, cordyceps: OURS.cordyceps },
      });
      assert.match(pc.files.read(saved[1]).toString(), /^\[mcp_servers\.cordyceps\]\nurl = /);
      for (const text of [...saved.map((path) => pc.files.read(path).toString()), pc.log()])
        assert.ok(!text.includes(SECRET));
    },
  ));

test('정리: only Claude Code changes ~/.claude.json, and what it leaves stays byte for byte', async () => {
  // Nothing that writes JSON anew would leave this form.
  const entry = (name) => `    "${name}":  ${JSON.stringify(OURS[name])},\r\n`;
  const text = [
    `{ "oauthAccount" : {"emailAddress":"${SECRET}", "name":"\\uD64D \\u0041/\\/"},\r\n`,
    '  "started": 12345678901234567890.10, "same": 1, "same": 2,\r\n  "mcpServers": {\r\n',
    entry('rhino'),
    entry('cordyceps'),
    `    "cad":\t${JSON.stringify(CAD)}\r\n  }\r\n}\r\n\r\n`,
  ].join('');
  for (const refused of [undefined, 'rhino', 'cordyceps']) {
    let expected = text;
    const on = ({ args }, _name, pc) => {
      if (args[0] !== 'mcp') return undefined;
      assert.ok(pc.lockHolders, 'inside the lock');
      assert.equal(pc.files.read(CLAUDE_CONFIG).toString(), expected);
      if (args.at(-1) === refused) return exit(1);
      expected = expected.replace(entry(args.at(-1)), '');
      pc.files.store.set(CLAUDE_CONFIG, Buffer.from(expected));
      return ok();
    };
    const files = { [CLAUDE_CONFIG]: text };
    await withRunner({ present: [CLAUDE], files, on }, async ({ runner, pc }) => {
      const changes = changesOf(pc, CLAUDE_CONFIG);
      await runner.start(confirmed);
      await until(() => runner.progress().phase !== 'running');
      const { status } = itemOf(runner.progress(), 'shared-mcp');
      assert.equal(status, refused ? 'failed' : 'done');
      assert.equal(mcpWrites(pc).length, refused === 'rhino' ? 1 : 2);
      assert.equal(pc.files.read(CLAUDE_CONFIG).toString(), expected);
      assert.deepEqual(changes, []);
    });
  }
});

test('정리: the Codex entry a project leans on stays, the rest goes, and the row says so', () => {
  const project = 'D:\\work\\.codex\\config.toml';
  const envOnly = '[mcp_servers.cordyceps]\nenabled = false\n';
  const codex = `[projects.'D:\\work']\ntrust_level = "trusted"\n\n${CODEX_TEXT}`;
  return withRunner(
    {
      present: [CLAUDE, CODEX],
      files: { [CLAUDE_CONFIG]: config(OURS), [CODEX_CONFIG]: codex, [project]: envOnly },
      on: removes,
    },
    async ({ runner, pc }) => {
      await runner.start(confirmed);
      await runner.settled();
      const item = itemOf(runner.progress(), 'shared-mcp');
      assert.equal(item.status, 'done');
      assert.match(
        item.message,
        /지웠습니다\. 백업은 .* D:\\work\. .*"그래스호퍼 이전 MCP 연결을 지워 주세요"/,
      );
      assert.equal(mcpWrites(pc).length, 3);
      assert.equal(pc.files.read(CODEX_CONFIG).toString(), codex);
      assert.equal(pc.files.read(project).toString(), envOnly);

      // Nothing is left to remove: asking again runs nothing.
      await runner.start(confirmed);
      await runner.settled();
      const again = itemOf(runner.progress(), 'shared-mcp');
      assert.deepEqual([again.status, again.reason], ['needs-user', 'PROJECTS_FIRST']);
      assert.equal(mcpWrites(pc).length, 3);
    },
  );
});

test('정리: a backup that cannot be written, and a remove that fails, take nothing more', async () => {
  const pcOf = (on) => ({ present: [CLAUDE], files: { [CLAUDE_CONFIG]: config(OURS) }, on });
  await withRunner(pcOf(removes), async ({ runner, pc }) => {
    const { write } = pc.files;
    pc.files.write = (path, data) => {
      if (path.includes('\\backups\\')) throw new Error('disk full');
      write(path, data);
    };
    await runner.start(confirmed);
    await until(() => runner.progress().phase === 'waiting');
    assert.equal(mcpWrites(pc).length, 0);
  });
  await withRunner(
    pcOf((request) => (request.args[0] === 'mcp' ? exit(1, SECRET) : undefined)),
    async ({ runner, pc }) => {
      await runner.start(confirmed);
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'shared-mcp').reason, 'MCP_FAILED');
      assert.equal(mcpWrites(pc).length, 1);
      assert.ok(!pc.log().includes(SECRET));
    },
  );
});

test('정리: a lock that never comes ends in a timeout rather than a hang', () => {
  // The check of the item reads under the same lock, so only the second turn hangs.
  let turn = 0;
  const exclusive = async (task) => (++turn === 1 ? task() : new Promise(() => {}));
  return withRunner(
    { present: [CLAUDE], files: { [CLAUDE_CONFIG]: config(OURS) }, itemTimeoutMs: 20, exclusive },
    async ({ runner, pc }) => {
      await runner.start(confirmed);
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'shared-mcp').reason, 'TIMEOUT');
      assert.equal(mcpWrites(pc).length, 0);
    },
  );
});

test('정리: a cancel while waiting for the lock ends the wait, and nothing runs when it comes', () => {
  let turn = 0;
  let letGo;
  let waiting = false;
  const exclusive = async (task) => {
    if (++turn === 1) return task();
    waiting = true;
    await new Promise((resolve) => (letGo = resolve));
    return task();
  };
  return withRunner(
    { present: [CLAUDE], files: { [CLAUDE_CONFIG]: config(OURS) }, exclusive },
    async ({ runner, pc }) => {
      await runner.start(confirmed);
      await until(() => waiting, 'waiting for the lock');
      await runner.cancel();
      await runner.settled();
      assert.equal(itemOf(runner.progress(), 'shared-mcp').reason, 'CANCELLED');
      letGo();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(mcpWrites(pc).length, 0);
    },
  );
});

const cleanup = { mode: 'check', items: ['retired-mcp'], replace: ['retired-mcp'] };
test('retired connections need their own confirmation, even when the programs are closed', () =>
  withRunner({ present: [LAUNCHER], files: { [LAUNCHER]: 'old' } }, async ({ runner, pc }) => {
    await assert.rejects(() => runner.start({ ...cleanup, items: ['retired-mcp', 'git'] }), {
      code: 'INVALID_INPUT',
    });
    for (const mode of ['auto', 'check']) {
      await runner.start({ mode, items: cleanup.items });
      await runner.settled();
      assert.equal(itemOf(runner.progress(), 'retired-mcp').reason, 'REPLACE_NOT_CONFIRMED');
      assert.equal(pc.files.read(LAUNCHER).toString(), 'old');
      assert.equal(pc.named('tasklist').length, 0);
    }
  }));
test('cleanup backs up every target before Yak, preserves fast control and unrelated files, and runs once', () => {
  const root = win32.join(APPDATA, 'Blender Foundation', 'Blender');
  const addon = win32.join(root, '4.2', 'scripts', 'addons', 'blender_mcp_addon.py');
  const cache = win32.join(
    win32.dirname(addon),
    '__pycache__',
    'blender_mcp_addon.cpython-311.pyc',
  );
  const start = win32.join(root, '5.2', 'scripts', 'startup', 'accountswitch_blender_mcp.py');
  const fast = win32.join(win32.dirname(start), 'accountswitch_control.py');
  const other = win32.join(win32.dirname(LAUNCHER), 'mine.py');
  const cord = win32.join(win32.dirname(RHINOMCP_ROOT), 'cordyceps');
  const folders = { [root]: ['4.2', '5.2'], [RHINOMCP_ROOT]: ['1.0'], [cord]: ['2.0'] };
  const files = {
    [addon]: 'addon',
    [cache]: 'cache',
    [start]: 'start',
    [fast]: 'fast',
    [other]: 'mine',
    [LAUNCHER]: 'launch',
    [SETTINGS]: rhinoSaved('_Grid _mcpstart'),
    [win32.join(RHINOMCP_ROOT, '1.0', 'plugin.rhp')]: 'plugin',
    [win32.join(cord, '2.0', 'component.gha')]: 'component',
  };
  let saved;
  return withRunner(
    {
      present: [YAK, ...Object.keys(files)],
      files,
      folders,
      on: (request, name, pc) => {
        if (name !== 'yak') return;
        saved ??= [...pc.files.store]
          .filter(([file]) => file.includes('retired-mcp-'))
          .map(([, v]) => v.toString());
        folders[request.args[1] === 'rhinomcp' ? RHINOMCP_ROOT : cord] = [];
        return ok();
      },
    },
    async ({ runner, pc }) => {
      for (let i = 0; i < 2; i++) {
        await runner.start(cleanup);
        await runner.settled();
        assert.equal(statusOf(runner.progress(), 'retired-mcp'), 'done');
      }
      assert.deepEqual(
        saved.sort(),
        ['addon', 'cache', 'start', 'launch', 'plugin', 'component', files[SETTINGS]].sort(),
      );
      assert.deepEqual(
        pc.named('yak').map((r) => [r.program, ...r.args]),
        [
          [YAK, 'uninstall', 'rhinomcp'],
          [YAK, 'uninstall', 'cordyceps'],
        ],
      );
      for (const file of [addon, cache, start, LAUNCHER])
        assert.equal(pc.files.read(file), undefined);
      for (const file of [other, fast]) assert.equal(pc.files.read(file).toString(), files[file]);
      assert.equal(pc.files.read(SETTINGS).toString(), rhinoSaved('_Grid'));
      assert.equal(pc.named('blender').length + pc.named('rhino').length, 0);
    },
  );
});
for (const [reason, running] of [
  ['APP_RUNNING', ['Rhino.exe']],
  ['APP_RUNNING', ['blender.exe']],
  ['APP_STATE_UNKNOWN', []],
  ['BACKUP_FAILED', []],
  ['YAK_FAILED', []],
]) {
  test('cleanup keeps scripts on ' + reason + ' ' + running.join(), () =>
    withRunner(
      {
        present: [LAUNCHER, YAK],
        files: { [LAUNCHER]: 'old' },
        folders: { [RHINOMCP_ROOT]: ['1.0'] },
        running,
        on: (_, name) =>
          name === 'yak' || (name === 'tasklist' && reason === 'APP_STATE_UNKNOWN')
            ? exit(1)
            : undefined,
      },
      async ({ runner, pc }) => {
        if (reason === 'BACKUP_FAILED')
          pc.files.copy = () => {
            throw new Error('disk full');
          };
        await runner.start(cleanup);
        if (reason.endsWith('_FAILED')) await until(() => runner.progress().phase === 'waiting');
        else await runner.settled();
        assert.equal(itemOf(runner.progress(), 'retired-mcp').reason, reason);
        assert.equal(pc.named('yak').length, reason === 'YAK_FAILED' ? 1 : 0);
        assert.equal(pc.files.read(LAUNCHER).toString(), 'old');
      },
    ),
  );
}

test('auto mode keeps an older Node, and what needs Node still goes ahead', () =>
  withRunner(
    {
      present: [NODE, NPM_CLI],
      on: (request, name, pc) => {
        if (name === 'node' && request.args.includes('install')) {
          pc.add(CODEX);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      pc.versions.node = 'v20.18.0';
      await runner.start(auto('node', 'codex'));
      await runner.settled();
      const run = runner.progress();
      assert.equal(itemOf(run, 'node').reason, 'OTHER_VERSION_KEPT');
      assert.equal(itemOf(run, 'node').foundVersion, '20.18.0');
      assert.match(itemOf(run, 'node').message, /20\.18\.0/);
      assert.equal(pc.named('winget').length, 0);
      assert.equal(statusOf(run, 'codex'), 'done');
    },
  ));

test('after an install the old version still answering is reported, not called done', () =>
  withRunner(
    { present: [NODE], on: (request, name) => (name === 'msiexec' ? notThere() : undefined) },
    async ({ runner, pc }) => {
      pc.versions.node = 'v20.18.0';
      await runner.start({ items: ['node'], mode: 'check' });
      await until(() => runner.progress().phase === 'waiting');
      const item = itemOf(runner.progress(), 'node');
      assert.equal(item.status, 'failed');
      assert.equal(pc.named('winget').length, 1);
      assert.equal(item.foundVersion, '20.18.0');
    },
  ));

// --- Blender

test('Blender: the pinned winget version, then the MSI', () =>
  withRunner(
    {
      folders: {},
      on: (request, name) => (name === 'winget' ? exit(1) : undefined),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('blender'));
      await until(() => runner.progress().phase === 'waiting');
      assert.deepEqual(pc.named('winget')[0].args.slice(-2), ['--version', PINS.blender]);
      assert.deepEqual(pc.downloads, [
        `https://download.blender.org/release/Blender5.3/blender-${PINS.blender}-windows-x64.msi`,
      ]);
    },
  ));

// --- Rhino settings

/** `startup`: the start commands, in a `General` child where Rhino puts it. */
const settingsXml = (value, startup) =>
  `\uFEFF<settings id="2.0">\r\n  <settings>\r\n    <child key="Options">\r\n      <child key="FileSettings">\r\n        <entry key="EnableFileLockingOpenWarning">${value}</entry>\r\n      </child>\r\n${startup === undefined ? '' : `      <child key="General">\r\n        <entry key="StartupCommands">${startup}</entry>\r\n      </child>\r\n`}    </child>\r\n  </settings>\r\n</settings>\r\n`;

/** What Rhino 8 saves: no warning entry, since on is its default. */
const rhinoSaved = (startup) =>
  `\uFEFF<settings id="2.0">\r\n  <settings>\r\n    <child key="Options">\r\n      <child key="General">\r\n        <entry key="StartupCommands">${startup}</entry>\r\n      </child>\r\n    </child>\r\n  </settings>\r\n</settings>\r\n`;

test('a file as Rhino saves it counts as done; the user\u2019s own start commands are kept', () =>
  withRunner(
    {
      present: [RHINO],
      files: { [SETTINGS]: rhinoSaved('_SetDisplayMode') },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'rhino-settings'), 'done');
      assert.equal(pc.files.read(SETTINGS).toString(), rhinoSaved(`_SetDisplayMode`));
    },
  ));

test('Rhino open: nothing changes, and Rhino is only looked at', () =>
  withRunner(
    {
      present: [RHINO, CLAUDE],
      running: ['Rhino.exe'],
      files: { [SETTINGS]: settingsXml('False'), [NOTE]: 'mine\n' },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      const item = itemOf(runner.progress(), 'rhino-settings');
      assert.equal(item.status, 'needs-user');
      assert.equal(item.reason, 'RHINO_RUNNING');
      assert.equal(item.message, 'Rhino를 닫고 다시 시도하세요');
      assert.equal(pc.files.read(SETTINGS).toString(), settingsXml('False'));
      assert.equal(pc.files.read(NOTE).toString(), 'mine\n');
      assert.equal(pc.files.read(`${SETTINGS}.accountswitch-bak`), undefined);
      assert.deepEqual(
        [...new Set(pc.calls.map(commandName))].sort(),
        ['powershell', 'tasklist'],
        'nothing else was started, and nothing was stopped',
      );
      assert.equal(pc.calls.filter((call) => call.program.includes('Rhino.exe')).length, 0);
    },
  ));

test('when Windows does not say whether Rhino runs, nothing changes either', () =>
  withRunner(
    {
      present: [RHINO, CLAUDE],
      files: { [SETTINGS]: settingsXml('False') },
      on: (request, name) => (name === 'tasklist' ? exit(1) : undefined),
    },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.equal(itemOf(runner.progress(), 'rhino-settings').reason, 'RHINO_STATE_UNKNOWN');
      assert.equal(pc.files.read(SETTINGS).toString(), settingsXml('False'));
    },
  ));

test('Rhino closed: backup, warning on, the rule file untouched, and the item is done', () =>
  withRunner(
    {
      present: [RHINO, CLAUDE],
      files: { [SETTINGS]: settingsXml('False'), [NOTE]: '# Mine\nkeep this\n' },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      const item = itemOf(runner.progress(), 'rhino-settings');
      assert.equal(item.status, 'done');
      assert.equal(pc.files.read(SETTINGS).toString(), settingsXml('True'));
      assert.equal(pc.files.read(`${SETTINGS}.accountswitch-bak`).toString(), settingsXml('False'));
      // Part 4 is retired (#288): the rule file is not written.
      assert.equal(pc.files.read(NOTE).toString(), '# Mine\nkeep this\n');
      assert.equal([...pc.files.store.keys()].filter((path) => path.endsWith('.gh')).length, 0);
      assert.equal(runner.progress().phase, 'finished');
    },
  ));

test('a second run keeps the first backup and does not touch what is already right', () =>
  withRunner(
    {
      present: [RHINO, CLAUDE],
      files: { [SETTINGS]: settingsXml('False') },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.equal(pc.files.read(`${SETTINGS}.accountswitch-bak`).toString(), settingsXml('False'));
      assert.equal(pc.files.read(SETTINGS).toString(), settingsXml('True'));
    },
  ));

test('no settings file yet: no rule file is made, and the default warning is on', () =>
  withRunner({ present: [RHINO, CLAUDE] }, async ({ runner, pc }) => {
    await runner.start(auto('rhino', 'rhino-settings'));
    await runner.settled();
    const item = itemOf(runner.progress(), 'rhino-settings');
    assert.equal(item.status, 'done');
    assert.equal(pc.files.read(NOTE), undefined);
    assert.equal(pc.files.read(SETTINGS), undefined);
  }));

test('a settings file that is not clean UTF-8 is left alone, byte for byte', () => {
  const bytes = Buffer.concat([Buffer.from(settingsXml('False')), Buffer.from([0xff, 0xfe])]);
  return withRunner({ present: [RHINO, CLAUDE] }, async ({ runner, pc }) => {
    pc.files.write(SETTINGS, bytes);
    await runner.start(auto('rhino', 'rhino-settings'));
    await runner.settled();
    assert.match(itemOf(runner.progress(), 'rhino-settings').message, /예상과 달라서/);
    assert.deepEqual(pc.files.read(SETTINGS), bytes);
    assert.equal(pc.files.read(`${SETTINGS}.accountswitch-bak`), undefined);
  });
});

test('an old note with broken markers is left alone by this item', () => {
  const broken = '<!-- accountswitch:start -->\nmine\n';
  return withRunner(
    { present: [RHINO, CLAUDE], files: { [SETTINGS]: settingsXml('False'), [NOTE]: broken } },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'rhino-settings'), 'done');
      assert.equal(pc.files.read(NOTE).toString(), broken);
      assert.equal(pc.files.read(SETTINGS).toString(), settingsXml('True'));
    },
  );
});

test('everything in place by hand: done without changing a thing', () => {
  const xml = settingsXml('True');
  const note = '# Mine\n';
  return withRunner(
    {
      present: [RHINO],
      files: { [SETTINGS]: xml, [NOTE]: note },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('rhino', 'rhino-settings'));
      await runner.settled();
      assert.equal(statusOf(runner.progress(), 'rhino-settings'), 'done');
      assert.equal(pc.files.read(NOTE).toString(), note);
      assert.equal(pc.named('tasklist').length, 0);
    },
  );
});

// --- State and log (SPEC 3.4, 3.9)

test('the state file is written after each item, before the next starts', () => {
  const seen = [];
  let directory_;
  return withRunner(
    {
      present: [GIT],
      on: (request, name, pc) => {
        if (name === 'powershell' && request.env?.ACCOUNTSWITCH_SCRIPT) {
          seen.push(stateIn(directory_)?.items.git?.status);
          pc.add(UV);
          pc.add(UVX);
          return ok();
        }
      },
    },
    async ({ runner, directory }) => {
      directory_ = directory;
      await runner.start(auto('git', 'uv'));
      await runner.settled();
      assert.deepEqual(seen, ['done']);
      const state = stateIn(directory);
      assert.equal(state.version, 1);
      assert.deepEqual(Object.keys(state.items), ['git', 'uv']);
      assert.ok(state.items.uv.at);
    },
  );
});

test('a state file that cannot be written does not stop the run', () =>
  withRunner({ present: [GIT] }, async ({ runner, directory, pc }) => {
    // A folder where the file should go makes the rename fail.
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(directory, 'setup-state.json'));
    await runner.start(auto('git'));
    await runner.settled();
    assert.equal(statusOf(runner.progress(), 'git'), 'done');
    assert.equal(runner.progress().phase, 'finished');
    assert.match(pc.log(), /setup-state\.json/);
  }));

test('the log goes to the file of the day, in the data folder, with no secret in it', () =>
  withRunner(
    {
      now: () => new Date(2026, 10, 6, 9, 30, 15),
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(GIT);
          return {
            code: 0,
            stdout: `Found Git\nANTHROPIC_API_KEY=${SECRET}\nAuthorization: Bearer ${SECRET}\n`,
            stderr: `sk-ant-oat01-${SECRET}`,
            timedOut: false,
          };
        }
      },
    },
    async ({ runner, pc, directory }) => {
      await runner.start(auto('git'));
      await runner.settled();
      const path = join(directory, 'logs', 'setup-2026-11-06.log');
      const log = pc.files.read(path).toString();
      assert.match(log, /\[09:30:15\] git: 시작/);
      assert.ok(log.includes('Found Git'));
      assert.ok(log.includes('winget.exe install --id Git.Git'));
      assert.ok(!log.includes(SECRET));
      if (engine === 'node')
        assert.equal(readLogTail(pc.files, directory, new Date(2026, 10, 6)), log);
      assert.equal(existsSync(path), false, 'in the fake files, not on this disk');
    },
  ));

test('environment values given to a command never reach the log', () =>
  withRunner(
    {
      on: (request, name, pc) => {
        if (name === 'winget') {
          pc.add(GIT);
          return ok();
        }
      },
    },
    async ({ runner, pc }) => {
      await runner.start(auto('git'));
      await runner.settled();
      const log = pc.log();
      assert.ok(!log.includes(SECRET));
      assert.ok(!log.includes('C:\\some\\account'));
    },
  ));

// --- All of it

test('a fresh PC in auto mode: base group, in order, nothing but the planned programs', () =>
  withRunner(
    {
      userPath: '',
      pythonUtf8: null,
      policy: { CurrentUser: 'Undefined' },
      on: (request, name, pc) => {
        if (name === 'winget') {
          const id = request.args[2];
          if (id === 'Git.Git') pc.add(GIT);
          if (id === 'GitHub.cli') pc.add(GH);
          if (id === 'OpenJS.NodeJS.LTS') {
            pc.add(NODE);
            pc.add(NPM_CLI);
          }
          if (id === 'Python.Python.3.13') pc.add(PY);
          if (id === 'Microsoft.VCRedist.2015+.x64') pc.add(RUNTIME);
          return ok();
        }
        if (name === 'powershell' && request.env?.ACCOUNTSWITCH_SCRIPT) {
          if (request.env.ACCOUNTSWITCH_SCRIPT.includes('claude-install')) pc.add(CLAUDE);
          else {
            pc.add(UV);
            pc.add(UVX);
          }
          return ok();
        }
        if (name === 'node' && request.args.includes('install')) {
          // The base group's npm programs (SPEC 3.3): the package names the program.
          for (const program of ['wrangler', 'vercel'])
            if (request.args.includes(program)) pc.add(npmShim(program));
          if (request.args.includes('@openai/codex')) pc.add(CODEX);
          return ok();
        }
        if (name === 'py' && request.args.includes('install')) {
          for (const package_ of request.args.slice(request.args.indexOf('install') + 1))
            pc.pip.add(package_);
          return ok();
        }
      },
    },
    async ({ runner, pc, directory }) => {
      const base = catalog.items
        .filter((item) => item.group === 'base' && !['shared-mcp', 'retired-mcp'].includes(item.id))
        .map((item) => item.id);
      await runner.start({ items: base, mode: 'auto' });
      await runner.settled();
      const run = runner.progress();
      assert.equal(run.phase, 'finished');
      for (const id of base) assert.equal(statusOf(run, id), 'done', id);
      const allowed = new Set([
        'powershell',
        'winget',
        'node',
        'py',
        'git',
        'gh',
        'uv',
        'uvx',
        'claude',
        'codex',
        'wrangler',
        'vercel',
      ]);
      for (const call of pc.calls) assert.ok(allowed.has(commandName(call)), call.program);
      for (const banned of ['taskkill', 'setx', 'reg', 'cmd'])
        assert.equal(pc.named(banned).length, 0, banned);
      const state = stateIn(directory);
      assert.ok(state.finishedAt);
      assert.deepEqual(Object.keys(state.items), base);
      assert.ok(!pc.log().includes(SECRET));
      assert.ok(!pc.log().includes('ANTHROPIC'));
    },
  ));

test('a pretend home is all the fakes know', () => {
  const pc = fakePc();
  assert.notEqual(pc.check.home, homedir());
  assert.notEqual(pc.check.env, process.env);
  assert.equal(checkDeps({}).run, undefined);
});
