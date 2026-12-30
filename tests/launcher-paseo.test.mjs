import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  changedFrom,
  engine,
  engineTests,
  openPage,
  startEngine,
  written,
} from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

// "Paseo 열기" (SPEC 4.1), asked as the page asks it. Paseo's CLI is a fake here and its window is
// written down: the real Paseo is never touched by these tests.

const windows = process.platform === 'win32';
const windowsOnly = { skip: !windows };
const FAKE_PASEO = fileURLToPath(new URL('./helpers/fake-paseo.mjs', import.meta.url));
const UNREACHABLE = '{"error":{"code":"DAEMON_UNREACHABLE"}}';

/** An engine whose Paseo gives `answers`, by command; `paseo: null` for a PC without Paseo. */
async function withPaseo(t, answers = {}, { env, paseo = FAKE_PASEO } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'accountswitch-paseo-'));
  let app;
  t.after(async () => {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const [log, file, opened] = ['calls', 'answers', 'opened'].map((name) => join(root, name));
  const say = (texts) => writeFileSync(file, JSON.stringify(texts));
  say(answers);
  const home = join(root, 'home');
  app = await startEngine({
    directory: join(root, 'data'),
    home,
    env: { FAKE_PASEO_LOG: log, FAKE_PASEO_ANSWERS: file, ...env },
    standIns: { programs: { paseo }, opened },
  });
  const ask = await openPage(app);
  return {
    app,
    root,
    home,
    folder(name) {
      mkdirSync(join(root, name));
      return join(root, name);
    },
    say,
    available: async () => (await ask('GET', '/api/v1/launcher'))[1].paseo,
    open: (folder) => ask('POST', '/api/v1/launcher/paseo', { folder }),
    calls: () => written(log),
    opened: () => written(opened),
  };
}
const list = (...entries) => JSON.stringify(entries);

test(
  'the CLI runs without the marks of a Paseo agent the engine was started from',
  windowsOnly,
  async (t) => {
    const marks = {
      PASEO_AGENT_ID: 'a',
      PASEO_AGENT_CWD: 'b',
      PASEO_WORKSPACE_ID: 'c',
      PASEO_CLI: 'd',
      PASEO_DESKTOP_CLI: '1',
    };
    const without = Object.fromEntries(Object.keys(marks).map((name) => [name, null]));
    const { app, folder, open, calls, opened } = await withPaseo(
      t,
      { ls: list({ id: 'agent-1', workspaceId: 'w-1' }) },
      { env: { ...marks, PASEO_HOME: 'h', ELECTRON_NO_ATTACH_CONSOLE: '1' } },
    );
    assert.equal((await open(folder('Project')))[0], 200);
    assert.equal(calls().length, 4);
    for (const { env } of calls())
      assert.deepEqual(changedFrom(app, env), {
        ...without,
        ELECTRON_RUN_AS_NODE: '1',
        PASEO_NODE_ENV: 'production',
      });
    assert.deepEqual(changedFrom(app, opened()[0].options.env), {
      ...without,
      ELECTRON_NO_ATTACH_CONSOLE: null,
    });
  },
);

test('the window opens without the marks that make Paseo run as Node', windowsOnly, async (t) => {
  const { app, folder, open, opened } = await withPaseo(
    t,
    { ls: list({ id: 'agent-1', workspaceId: 'w-1' }) },
    { env: { ELECTRON_RUN_AS_NODE: '1', PASEO_NODE_ENV: 'production', PASEO_AGENT_ID: 'a' } },
  );
  assert.equal((await open(folder('Project')))[0], 200);
  assert.deepEqual(changedFrom(app, opened()[0].options.env), {
    ELECTRON_RUN_AS_NODE: null,
    PASEO_NODE_ENV: null,
    PASEO_AGENT_ID: null,
  });
});

test(
  'answers are read from their first JSON, past the lines Paseo prints before it',
  windowsOnly,
  async (t) => {
    const { folder, say, open } = await withPaseo(t);
    const project = folder('Project');
    const created = async (text) => {
      say({ 'workspace create': text });
      return open(project);
    };
    const made = [200, { folder: project, workspaceId: 'a', shown: 'window' }];
    assert.deepEqual(await created('Created workspace w - x\nTip: y\n{"workspaceId":"a"}'), made);
    assert.deepEqual(await created('{\n  "workspaceId": "a"\n}\n'), made);
    // A folder name with brackets on the line before is not where the answer starts.
    assert.deepEqual(
      await created('Created workspace w - [최종] {x}\r\n{"workspaceId":"a"}\r\n'),
      made,
    );
    for (const text of ['no json', '{broken', '[1]', ''])
      assert.deepEqual(await created(text), [409, { code: 'PASEO_FAILED' }], text);
  },
);

test('the agent link', windowsOnly, async (t) => {
  const { folder, say, open, opened } = await withPaseo(t);
  const project = folder('Project');
  for (const [serverId, id] of [
    ['srv_A', 'id-1'],
    ['a/b', 'c d'],
    ["-_.!~*'()", '한?&%'],
  ]) {
    say({ status: JSON.stringify({ serverId }), ls: list({ id, workspaceId: 'w-1' }) });
    assert.equal((await open(project))[0], 200);
  }
  assert.deepEqual(
    opened().map(({ args }) => args),
    [
      ['paseo://h/srv_A/agent/id-1'],
      ['paseo://h/a%2Fb/agent/c%20d'],
      ["paseo://h/-_.!~*'()/agent/%ED%95%9C%3F%26%25"],
    ],
  );
});

const CREATE = (folder) => [
  'workspace',
  'create',
  '--isolation',
  'local',
  '--path',
  folder,
  '--no-background',
  '--json',
];

test(
  'open: registers the folder, makes no agent, and asks for the window to come forward',
  windowsOnly,
  async (t) => {
    const { root, folder: make, say, open, calls, opened } = await withPaseo(t);
    const folder = make("한글 폴더 & echo X %PATH% !x! (1) ';=,");
    say({
      'workspace ls': list(
        { workspaceId: 'w-worktree', isolation: 'worktree', cwd: folder, background: false },
        { workspaceId: 'w-hidden', isolation: 'local', cwd: folder, background: true },
        { workspaceId: 'w-other', isolation: 'local', cwd: root, background: false },
      ),
      'workspace create': `Created workspace w - [x]\n${JSON.stringify({ workspaceId: 'w-new' })}`,
      ls: list({ id: 'elsewhere', workspaceId: 'w-other', background: false }),
    });
    assert.deepEqual(await open(folder), [200, { folder, workspaceId: 'w-new', shown: 'window' }]);
    // Nothing that would make an agent or send a message.
    assert.deepEqual(
      calls().map(({ args }) => args),
      [
        ['status', '--json'],
        ['workspace', 'ls', '--json'],
        CREATE(folder),
        ['ls', '--global', '--json'],
      ],
    );
    assert.deepEqual(opened(), [], 'no agent to show');
  },
);

test(
  "open: reuses the folder's workspace and shows an agent it already has",
  windowsOnly,
  async (t) => {
    const { folder: make, say, open, calls, opened } = await withPaseo(t);
    const folder = make('Project');
    const local = { workspaceId: 'w-0', isolation: 'local', background: false };
    say({
      'workspace ls': list(
        { cwd: '가'.repeat(100_000), ...local }, // A long list is read to its end.
        { ...local, workspaceId: 'w-1', cwd: folder.toUpperCase() + '\\' },
      ),
      ls: list(
        { id: 'helper', workspaceId: 'w-1', background: true },
        { id: 'agent-2', workspaceId: 'w-1', background: false },
      ),
    });
    assert.deepEqual(await open(folder), [200, { folder, workspaceId: 'w-1', shown: 'agent' }]);
    assert.ok(!calls().some(({ args }) => args[1] === 'create'));
    assert.deepEqual(
      opened().map(({ command, args }) => [command, args]),
      [[process.execPath, ['paseo://h/srv_A/agent/agent-2']]],
    );
  },
);

test(
  'open: starts Paseo when its daemon does not answer, and gives up after a while',
  windowsOnly,
  async (t) => {
    // Side by side: giving up takes the 20 seconds that a user waits.
    const ls = '[{"id":"agent-3","workspaceId":"w-1"}]';
    const [waking, asleep] = await Promise.all([
      withPaseo(t, { status: [UNREACHABLE, UNREACHABLE, UNREACHABLE, '{"serverId":"srv_B"}'], ls }),
      withPaseo(t, { status: UNREACHABLE, ls }),
    ]);
    const started = ({ opened }) => opened().map(({ args }) => args);
    const [[woke], failed] = await Promise.all([
      waking.open(waking.folder('Project')),
      asleep.open(asleep.folder('Project')),
    ]);
    assert.equal(woke, 200);
    assert.deepEqual(started(waking), [[], ['paseo://h/srv_B/agent/agent-3']]);
    assert.deepEqual(failed, [409, { code: 'PASEO_FAILED' }]);
    assert.deepEqual(started(asleep), [[]]);
  },
);

test('open: refuses before Paseo is asked anything', async (t) => {
  const { root, open, calls, opened } = await withPaseo(t);
  const refused = async (asked, folder, code) =>
    assert.deepEqual(await asked(folder), [409, { code }], folder);
  if (windows) {
    await refused(open, join(root, 'nothing'), 'FOLDER_NOT_FOUND');
    await refused(open, '\\\\server\\share', 'FOLDER_NETWORK');
    const without = await withPaseo(t, {}, { paseo: null });
    await refused(without.open, root, 'PASEO_UNAVAILABLE');
  } else await refused(open, root, 'UNSUPPORTED_PLATFORM');
  assert.deepEqual([calls(), opened()], [[], []]);
});

test(
  'open: no workspace in the answer is a failure, and nothing is shown',
  windowsOnly,
  async (t) => {
    const { root, open, opened } = await withPaseo(t, {
      'workspace create': '{"error":{"code":"UNKNOWN_ERROR"}}',
    });
    assert.deepEqual(await open(root), [409, { code: 'PASEO_FAILED' }]);
    assert.deepEqual(opened(), []);
  },
);

// The Node engine ends once the command has: after 30 seconds, or when the PC program ends both.
const node = engine === 'node' && 'it waits for the command';
test('a command that hangs ends with the engine', { skip: node || !windows }, async (t) => {
  const { app, folder, open, calls, opened } = await withPaseo(t, { status: null });
  const answer = open(folder('Project')).catch(() => {}); // The engine ends before it.
  while (!calls().length) await setTimeout(50);
  await app.close();
  await answer;
  assert.throws(() => process.kill(calls()[0].pid, 0), { code: 'ESRCH' });
  assert.deepEqual([calls().length, opened()], [1, []], 'nothing starts in its place');
});

test('Paseo is there when its command line is, for one user or for all', async (t) => {
  const runner = 'resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js';
  const places = windows
    ? ['AppData/Local/Programs/Paseo', 'Program Files/Paseo'].map((it) => [
        `${it}/Paseo.exe`,
        `${it}/${runner}`,
      ])
    : [['Applications/Paseo.app/Contents/Resources/bin/paseo']];
  for (const files of places) {
    const { home, available } = await withPaseo(t, {}, { paseo: null });
    for (const file of files) {
      // On a Mac it is also looked for among the programs of the whole computer.
      if (windows) assert.equal(await available(), false, file);
      mkdirSync(dirname(join(home, file)), { recursive: true });
      writeFileSync(join(home, file), '');
    }
    assert.equal(await available(), true, files[0]);
  }
});
