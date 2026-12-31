import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SetupService } from '../src/core/setup/service.ts';
import { checkDeps } from './helpers/check-deps.mjs';
import { answerFor } from './helpers/engine/pc-answers.mjs';
import { engine, engineTests, openPage, startEngine } from './helpers/engine/start-engine.mjs';
import { setupContent } from './helpers/setup-content.mjs';
import { switchFacts } from './helpers/setup-facts.mjs';

const { test } = engineTests();

// The switches that add our hooks to Claude Code's settings.json and take them out again (SPEC
// 3.11, ADR-045, ADR-048), by the engine under test on a pretend PC: every file is in a map.

const { questionNews: QUESTION_NEWS, lowUsageNotice: LOW_USAGE_NOTICE } = switchFacts;
const HOME = 'C:\\Users\\tester';
const SETTINGS = `${HOME}\\.claude\\settings.json`;
const SCRIPT = `${HOME}\\.claude\\skills\\project-manager\\scripts\\news.mjs`;
const NOTICE = `${HOME}\\.claude\\skills\\account-switch\\scripts\\low-usage.mjs`;
const EVENTS = ['PreToolUse', 'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd'];

const CLAUDE = `${HOME}\\.local\\bin\\claude.exe`;
const NODE = 'C:\\nodejs\\node.exe';

/** With `claude` as what `claude --version` says, and Node unless `node` is false. */
async function pretendPc(
  t,
  settings,
  { script = true, ours = QUESTION_NEWS, claude = QUESTION_NEWS.claude, node = true } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-hook-switch-'));
  const store = new Map();
  if (settings !== undefined) store.set(SETTINGS, Buffer.from(settings));
  if (script) {
    store.set(SCRIPT, Buffer.from('//'));
    store.set(NOTICE, Buffer.from('//'));
  }
  const files = {
    read: (path) => store.get(path),
    write: (path, bytes) => void store.set(path, Buffer.from(bytes)),
    remove: (path) => {
      for (const file of [...store.keys()]) if (file.startsWith(`${path}\\`)) store.delete(file);
    },
    append: () => {},
  };
  const listFolders = (path) => [
    ...new Set(
      [...store.keys()]
        .filter((file) => file.startsWith(`${path}\\`))
        .map((file) => file.slice(path.length + 1).split('\\')[0]),
    ),
  ];
  const pc = {
    store,
    files,
    prefs: join(directory, 'ai-settings.json'),
    now: '2026-01-02T03:04:00Z',
    /** What a command waits for before it ends. */
    held: undefined,
    set: (on) => pc.turn(ours, on),
    on: () => pc.isOn(ours),
    text: () => store.get(SETTINGS)?.toString(),
    json: () => JSON.parse(store.get(SETTINGS).toString()),
    backups: () => [...store.keys()].filter((path) => path.includes('\\backups\\')),
  };
  const check = checkDeps({
    platform: 'win32',
    env: { PATH: 'C:\\nodejs', USERPROFILE: HOME },
    home: HOME,
    exists: (path) => path === CLAUDE || (node && path === NODE),
    listFolders,
    listFiles: () => [],
    readFile: () => undefined,
    executable: (name) => (/^claude/.test(name) ? CLAUDE : undefined),
    run: async () => {
      await pc.held;
      return { code: 0, stdout: `${claude} (Claude Code)`, stderr: '', timedOut: false };
    },
  });
  Object.assign(pc, await (engine === 'rust' ? rustSetup : nodeSetup)(pc, check, directory));
  t.after(async () => {
    await pc.close();
    await rm(directory, { recursive: true, force: true });
  });
  return pc;
}

function nodeSetup(pc, check, directory) {
  const install = {
    files: pc.files,
    now: () => new Date(pc.now),
    fetch: () => Promise.reject(new Error('no network')),
  };
  const service = new SetupService(directory, (task) => task(), check, install);
  return {
    isOn: (ours) => (ours === QUESTION_NEWS ? service.questionNews() : service.lowUsageNotice()).on,
    turn: async (ours, on) =>
      ours === QUESTION_NEWS ? service.setQuestionNews(on) : service.setLowUsageNotice(on),
    start: async (items) => service.startRun({ items, mode: 'check' }),
    cancel: async () => service.cancelRun(),
    close: () => service.close(),
  };
}

async function rustSetup(pc, check, directory) {
  const answers = await answerFor(check, undefined, { files: pc.files });
  const clock = `${directory}.clock`;
  const app = await startEngine({
    directory,
    standIns: { pc: answers.pc, clock },
  });
  const page = await openPage(app);
  const ask = async (method, path, data) => {
    writeFileSync(clock, String(new Date(pc.now) - Date.now()));
    const [status, answer] = await page(method, '/api/v1/setup' + path, data);
    if (status === 200) return answer;
    throw Object.assign(new Error(answer.code), answer);
  };
  return {
    // This engine itself looks at a real file: setup-engine.test.mjs.
    isOn: (ours) => !!pc.text()?.includes(JSON.stringify(ours === QUESTION_NEWS ? SCRIPT : NOTICE)),
    turn: (ours, on) => ask('PUT', `/${ours.name}`, { on }),
    start: (items) => ask('POST', '/run', { items, mode: 'check' }),
    cancel: () => ask('POST', '/cancel'),
    async close() {
      await app.close();
      answers.close();
      rmSync(clock, { force: true });
      assert.equal(answers.failed(), false, app.log());
    },
  };
}
const print = (value, indent = 2) => JSON.stringify(value, null, indent) + '\n';
const code = (expected) => (error) => error.code === expected;

test('the switch adds one handler to each of five events, in the form Claude Code runs without a shell', async (t) => {
  const pc = await pretendPc(t, print({ model: 'opus' }));
  assert.equal(pc.on(), false);
  await pc.set(true);
  assert.equal(pc.on(), true);
  const run = { type: 'command', command: 'node', args: [SCRIPT] };
  const asked = [{ matcher: 'AskUserQuestion', hooks: [{ ...run, async: true }] }];
  const waited = [{ hooks: [{ ...run, timeout: 5 }] }];
  assert.deepEqual(pc.json(), {
    model: 'opus',
    hooks: {
      PreToolUse: asked,
      PostToolUse: asked,
      Stop: [{ hooks: [{ ...run, async: true }] }],
      Interrupt: waited,
      SessionEnd: waited,
    },
  });
  // The earlier file is kept beside the row's other backups.
  const [backup, ...more] = pc.backups();
  assert.deepEqual(more, []);
  // The Rust engine's clock goes on while it works.
  assert.equal(
    backup.replace(/(-0304)\d\d/, '$1'),
    `${HOME}\\.claude\\backups\\accountswitch-question-news-20260102-0304\\claude\\settings.json`,
  );
  assert.equal(pc.store.get(backup).toString(), print({ model: 'opus' }));
});

test('of its backups the first and the newest three stay, whatever the other switch has (#410)', async (t) => {
  const pc = await pretendPc(t, print({ model: 'opus' }));
  const press = async (ours, day, on) => {
    pc.now = `2026-01-0${day}T03:04:00Z`;
    await pc.turn(ours, on);
  };
  await press(LOW_USAGE_NOTICE, 1, true);
  await press(LOW_USAGE_NOTICE, 2, false);
  for (const day of [1, 2, 3, 4, 5, 6]) await press(QUESTION_NEWS, day, day % 2 === 1);
  // Nothing to change, so no backup and nothing removed.
  await press(QUESTION_NEWS, 7, false);
  const left = (name) =>
    pc.backups().flatMap((path) => path.match(`${name}-2026010(.)-0304`)?.[1] ?? []);
  assert.deepEqual(left('question-news').sort(), ['1', '4', '5', '6']);
  assert.deepEqual(left('low-usage-notice').sort(), ['1', '2']);
});

test('the script the handlers run is one the app delivers', async (t) => {
  assert.ok(setupContent().get('claude/skills/project-manager/scripts/news.mjs'));
});

test("off leaves the user's file as it was: other hooks, order, empty lists and indent", async (t) => {
  const mine = (command) => ({ type: 'command', command });
  const files = [
    undefined,
    {},
    { hooks: {} },
    { hooks: { Stop: [] }, model: 'opus' },
    {
      permissions: { allow: ['Bash(ls)'], deny: [] },
      hooks: {
        Stop: [{ hooks: [mine('bell')] }],
        PreToolUse: [
          { matcher: 'AskUserQuestion', hooks: [mine('mine.sh')] },
          { matcher: 'Bash', hooks: [mine('node'), { ...mine('node'), args: ['other.mjs'] }] },
        ],
        PostToolUse: [{ matcher: 'AskUserQuestion', hooks: [] }],
        Notification: [{ hooks: [mine('a')] }],
      },
      model: 'opus',
    },
  ];
  for (const file of files)
    for (const indent of [2, 4, '\t']) {
      const before = file && print(file, indent);
      const pc = await pretendPc(t, before);
      await pc.set(true);
      const on = pc.json();
      for (const event of EVENTS) {
        const own = file?.hooks?.[event] ?? [];
        assert.deepEqual(on.hooks[event].slice(0, -1), own, 'the hooks of the user come first');
      }
      if (file)
        assert.deepEqual(Object.keys(on).slice(0, Object.keys(file).length), Object.keys(file));
      await pc.set(false);
      assert.equal(pc.on(), false);
      // A file with nothing in it has no indent to keep.
      assert.equal(pc.text(), Object.keys(file ?? {}).length ? before : '{}\n');
    }
});

test('off after the file was changed meanwhile takes out only what is ours', async (t) => {
  const pc = await pretendPc(t, print({}));
  await pc.set(true);
  const changed = pc.json();
  const mine = { type: 'command', command: 'mine' };
  // Someone put a handler into our group, one more group on the same event, and a new setting.
  changed.hooks.PreToolUse[0].hooks.push(mine);
  changed.hooks.Stop.unshift({ hooks: [mine] });
  changed.theme = 'dark';
  // The same path written another way is still ours.
  changed.hooks.Interrupt[0].hooks[0].args = [SCRIPT.replaceAll('\\', '/').toUpperCase()];
  pc.store.set(SETTINGS, Buffer.from(print(changed)));
  await pc.set(false);
  assert.deepEqual(pc.json(), {
    hooks: {
      PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [mine] }],
      Stop: [{ hooks: [mine] }],
    },
    theme: 'dark',
  });
});

test('on twice is on once, and off when it is off writes nothing', async (t) => {
  const pc = await pretendPc(t, print({ hooks: { Stop: [] } }));
  await pc.set(true);
  const once = pc.text();
  await pc.set(true);
  assert.equal(pc.text(), once);
  await pc.set(false);
  assert.equal(pc.text(), print({ hooks: { Stop: [] } }));
  const { size } = pc.store;
  pc.store.delete(pc.prefs);
  await pc.set(false);
  assert.equal(pc.store.size, size - 1);
});

test('a file that cannot be read or has another form is left alone, and the switch says so', async (t) => {
  for (const text of [
    '{ "model": ',
    '[]',
    '"text"',
    '{ "hooks": [] }',
    '{ "hooks": { "Stop": {} } }',
    '// a comment\n{}',
  ]) {
    const pc = await pretendPc(t, text);
    for (const on of [true, false])
      await assert.rejects(pc.set(on), code('HOOKS_SETTINGS_UNREADABLE'), text);
    assert.equal(pc.on(), false);
    assert.equal(pc.text(), text);
    assert.deepEqual([...pc.store.keys()], [SETTINGS, SCRIPT, NOTICE]);
  }
  const locked = await pretendPc(t, print({}));
  const { read } = locked.files;
  locked.files.read = (path) => {
    if (path === SETTINGS) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return read(path);
  };
  await assert.rejects(locked.set(true), code('HOOKS_SETTINGS_UNREADABLE'));
});

test('without the skill on the PC the switch does not turn on, but it still turns off', async (t) => {
  const pc = await pretendPc(t, print({}), { script: false });
  await assert.rejects(pc.set(true), code('HOOKS_NOT_INSTALLED'));
  assert.equal(pc.text(), print({}));
  pc.store.set(SCRIPT, Buffer.from('//'));
  await pc.set(true);
  pc.store.delete(SCRIPT);
  await pc.set(false);
  assert.equal(pc.text(), '{}\n');
});

test('a write of Claude Code between our read and our write is not lost', async (t) => {
  const pc = await pretendPc(t, print({}));
  const { read, write } = pc.files;
  let writes = 0;
  let busy = 1;
  // It saves a setting of its own while we write the backup, which is between the two reads.
  pc.files.write = (path, bytes) => {
    write(path, bytes);
    if (path.includes('\\backups\\') && writes < busy)
      write(SETTINGS, print({ ...JSON.parse(read(SETTINGS)), theme: `t${++writes}` }));
  };
  await pc.set(true);
  assert.equal(pc.json().theme, 't1');
  assert.equal(pc.on(), true);
  // A file that changes every time is given up, unchanged by us.
  await pc.set(false);
  busy = Infinity;
  await assert.rejects(pc.set(true), code('HOOKS_SETTINGS_BUSY'));
  assert.deepEqual(pc.json(), { theme: 't4' });
});

test('what the switch made is kept in ai-settings.json, and broken values there are dropped', async (t) => {
  const pc = await pretendPc(t, print({ hooks: { Stop: [] } }));
  const saved = () => JSON.parse(pc.store.get(pc.prefs));
  const save = (prefs) => pc.store.set(pc.prefs, Buffer.from(print({ version: 1, ...prefs })));
  const written = { 'rules:claude': 'x' };
  save({
    written: { ...written, settings: 1 },
    newsMade: 'Stop',
    lowUsageNotice: 'x',
    cloneHint: 'x',
  });
  await pc.set(true);
  const newsMade = ['PreToolUse', 'PostToolUse', 'Interrupt', 'SessionEnd'];
  assert.deepEqual(saved(), { version: 1, written, newsMade });
  await pc.set(false);
  assert.deepEqual(saved(), { version: 1, written });
  // Without a list of what it made, it leaves every list where it is.
  await pc.set(true);
  save({ newsMade: newsMade.join() });
  await pc.set(false);
  assert.deepEqual(Object.keys(pc.json().hooks), ['Stop', ...newsMade]);
});

test('the notice about a short account: off takes out only ours, and stays off until it is turned on', async (t) => {
  const mine = { hooks: [{ type: 'command', command: 'mine' }] };
  const before = { hooks: { UserPromptSubmit: [mine] }, permissions: { allow: ['Bash(ls)'] } };
  const pc = await pretendPc(t, print(before), { ours: LOW_USAGE_NOTICE });
  const kept = () => JSON.parse(pc.store.get(pc.prefs) ?? '{}').lowUsageNotice;
  await pc.set(true);
  const handler = { type: 'command', command: 'node', args: [NOTICE], timeout: 5 };
  assert.deepEqual(pc.json().hooks.UserPromptSubmit, [mine, { hooks: [handler] }]);
  assert.equal(kept(), undefined);
  // The other switch, on and off meanwhile, leaves it alone.
  await pc.turn(QUESTION_NEWS, true);
  await pc.turn(QUESTION_NEWS, false);
  assert.equal(pc.on(), true);
  await pc.set(false);
  assert.equal(pc.on(), false);
  assert.equal(pc.text(), print(before));
  assert.equal(kept(), false);
  // Kept also through a write of the other keys, and when there was nothing to take out.
  await pc.turn(QUESTION_NEWS, true);
  assert.equal(kept(), false);
  const none = await pretendPc(t, print({}), { ours: LOW_USAGE_NOTICE });
  await none.set(false);
  assert.equal(JSON.parse(none.store.get(none.prefs)).lowUsageNotice, false);
  assert.deepEqual(none.backups(), []);
  await none.set(true);
  await none.set(false);
  assert.equal(none.text(), '{}\n');
});

test('the switch needs a Claude Code that knows every event it writes', async (t) => {
  const old = await pretendPc(t, print({}), { claude: '2.1.334' });
  await assert.rejects(old.set(true), code('QUESTION_NEWS_CLAUDE_OLD'));
  assert.equal(old.text(), print({}));
  const pc = await pretendPc(t, print({}));
  assert.deepEqual(await pc.set(true), { on: true });
  assert.equal(pc.on(), true);
  assert.deepEqual(await pc.set(false), { on: false });
});

test('the notice does not turn on without Node, and still turns off', async (t) => {
  const pc = await pretendPc(t, print({}), { ours: LOW_USAGE_NOTICE, node: false });
  await assert.rejects(pc.set(true), code('HOOKS_NODE_MISSING'));
  assert.equal(pc.text(), print({}));
  assert.deepEqual(await pc.set(false), { on: false });
});

test('during a run no switch is turned, since a run may write the same files', async (t) => {
  const pc = await pretendPc(t, print({}), { ours: LOW_USAGE_NOTICE });
  let letGo;
  pc.held = new Promise((go) => (letGo = go));
  await pc.start(['git']);
  await assert.rejects(pc.set(true), code('SETUP_RUN_ACTIVE'));
  await assert.rejects(pc.set(false), code('SETUP_RUN_ACTIVE'));
  assert.equal(pc.text(), print({}));
  await pc.cancel();
  letGo();
});

test('a file keeps its line ends, its byte order mark and its indentation', async (t) => {
  const plain = print({ model: 'opus', hooks: { Stop: [] } }, '\t');
  for (const before of [plain.replaceAll('\n', '\r\n'), '\uFEFF' + plain]) {
    const pc = await pretendPc(t, before);
    await pc.set(true);
    assert.equal(pc.text().startsWith('\uFEFF'), before.startsWith('\uFEFF'));
    assert.equal(/[^\r]\n/.test(pc.text()), !before.includes('\r'));
    await pc.set(false);
    assert.equal(pc.text(), before);
  }
});
