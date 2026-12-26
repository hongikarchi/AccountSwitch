import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import { parsePrefs, prefsText } from '../src/core/setup/ai-settings-prefs.ts';
import { hooksOn, NEWS_CLAUDE, setHooks } from '../src/core/setup/hook-switch.ts';
import { LOW_USAGE_NOTICE, QUESTION_NEWS } from '../src/core/setup/own-hooks.ts';
import { SetupService } from '../src/core/setup/service.ts';

// The switches that add our hooks to Claude Code's settings.json and take them out again (SPEC
// 3.11, ADR-045, ADR-048), on a pretend PC: every file is in a map.

const HOME = 'C:\\Users\\tester';
const DATA = join(HOME, 'data');
const PREFS = join(DATA, 'ai-settings.json');
const SETTINGS = `${HOME}\\.claude\\settings.json`;
const SCRIPT = `${HOME}\\.claude\\skills\\project-manager\\scripts\\news.mjs`;
const NOTICE = `${HOME}\\.claude\\skills\\account-switch\\scripts\\low-usage.mjs`;
const EVENTS = ['PreToolUse', 'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd'];

function pretendPc(settings, { script = true, ours = QUESTION_NEWS } = {}) {
  const store = new Map();
  if (settings !== undefined) store.set(SETTINGS, Buffer.from(settings));
  if (script) {
    store.set(SCRIPT, Buffer.from('//'));
    store.set(NOTICE, Buffer.from('//'));
  }
  const deps = {
    platform: 'win32',
    home: HOME,
    directory: DATA,
    now: () => new Date('2026-01-02T03:04:05Z'),
    listFolders: (path) => [
      ...new Set(
        [...store.keys()]
          .filter((file) => file.startsWith(`${path}\\`))
          .map((file) => file.slice(path.length + 1).split('\\')[0]),
      ),
    ],
    files: {
      read: (path) => store.get(path),
      write: (path, bytes) => void store.set(path, Buffer.from(bytes)),
      remove: (path) => {
        for (const file of [...store.keys()]) if (file.startsWith(`${path}\\`)) store.delete(file);
      },
    },
  };
  return {
    store,
    deps,
    set: (on) => setHooks(deps, ours, on),
    on: () => hooksOn(deps, ours),
    text: () => store.get(SETTINGS)?.toString(),
    json: () => JSON.parse(store.get(SETTINGS).toString()),
    backups: () => [...store.keys()].filter((path) => path.includes('\\backups\\')),
  };
}
const print = (value, indent = 2) => JSON.stringify(value, null, indent) + '\n';
const code = (expected) => (error) => error.code === expected;

test('the switch adds one handler to each of five events, in the form Claude Code runs without a shell', () => {
  const pc = pretendPc(print({ model: 'opus' }));
  assert.equal(pc.on(), false);
  pc.set(true);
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
  assert.equal(
    backup,
    `${HOME}\\.claude\\backups\\accountswitch-question-news-20260102-030405\\claude\\settings.json`,
  );
  assert.equal(pc.store.get(backup).toString(), print({ model: 'opus' }));
});

test('of its backups the first and the newest three stay, whatever the other switch has (#410)', () => {
  const pc = pretendPc(print({ model: 'opus' }));
  const press = (ours, day, on) => {
    pc.deps.now = () => new Date(`2026-01-0${day}T03:04:05Z`);
    setHooks(pc.deps, ours, on);
  };
  press(LOW_USAGE_NOTICE, 1, true);
  press(LOW_USAGE_NOTICE, 2, false);
  for (const day of [1, 2, 3, 4, 5, 6]) press(QUESTION_NEWS, day, day % 2 === 1);
  // Nothing to change, so no backup and nothing removed.
  press(QUESTION_NEWS, 7, false);
  const left = (name) =>
    pc.backups().flatMap((path) => path.match(`${name}-2026010(.)-030405`)?.[1] ?? []);
  assert.deepEqual(left('question-news').sort(), ['1', '4', '5', '6']);
  assert.deepEqual(left('low-usage-notice').sort(), ['1', '2']);
});

test('the script the handlers run is one the app delivers', () => {
  assert.ok(loadAiContent().get('claude/skills/project-manager/scripts/news.mjs'));
});

test("off leaves the user's file as it was: other hooks, order, empty lists and indent", () => {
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
      const pc = pretendPc(before);
      pc.set(true);
      const on = pc.json();
      for (const event of EVENTS) {
        const own = file?.hooks?.[event] ?? [];
        assert.deepEqual(on.hooks[event].slice(0, -1), own, 'the hooks of the user come first');
      }
      if (file)
        assert.deepEqual(Object.keys(on).slice(0, Object.keys(file).length), Object.keys(file));
      pc.set(false);
      assert.equal(pc.on(), false);
      // A file with nothing in it has no indent to keep.
      assert.equal(pc.text(), Object.keys(file ?? {}).length ? before : '{}\n');
    }
});

test('off after the file was changed meanwhile takes out only what is ours', () => {
  const pc = pretendPc(print({}));
  pc.set(true);
  const changed = pc.json();
  const mine = { type: 'command', command: 'mine' };
  // Someone put a handler into our group, one more group on the same event, and a new setting.
  changed.hooks.PreToolUse[0].hooks.push(mine);
  changed.hooks.Stop.unshift({ hooks: [mine] });
  changed.theme = 'dark';
  // The same path written another way is still ours.
  changed.hooks.Interrupt[0].hooks[0].args = [SCRIPT.replaceAll('\\', '/').toUpperCase()];
  pc.store.set(SETTINGS, Buffer.from(print(changed)));
  pc.set(false);
  assert.deepEqual(pc.json(), {
    hooks: {
      PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [mine] }],
      Stop: [{ hooks: [mine] }],
    },
    theme: 'dark',
  });
});

test('on twice is on once, and off when it is off writes nothing', () => {
  const pc = pretendPc(print({ hooks: { Stop: [] } }));
  pc.set(true);
  const once = pc.text();
  pc.set(true);
  assert.equal(pc.text(), once);
  pc.set(false);
  assert.equal(pc.text(), print({ hooks: { Stop: [] } }));
  const { size } = pc.store;
  pc.store.delete(PREFS);
  pc.set(false);
  assert.equal(pc.store.size, size - 1);
});

test('a file that cannot be read or has another form is left alone, and the switch says so', () => {
  for (const text of [
    '{ "model": ',
    '[]',
    '"text"',
    '{ "hooks": [] }',
    '{ "hooks": { "Stop": {} } }',
    '// a comment\n{}',
  ]) {
    const pc = pretendPc(text);
    for (const on of [true, false])
      assert.throws(() => pc.set(on), code('HOOKS_SETTINGS_UNREADABLE'), text);
    assert.equal(pc.on(), false);
    assert.equal(pc.text(), text);
    assert.deepEqual([...pc.store.keys()], [SETTINGS, SCRIPT, NOTICE]);
  }
  const locked = pretendPc(print({}));
  const { read } = locked.deps.files;
  locked.deps.files.read = (path) => {
    if (path === SETTINGS) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return read(path);
  };
  assert.throws(() => locked.set(true), code('HOOKS_SETTINGS_UNREADABLE'));
});

test('without the skill on the PC the switch does not turn on, but it still turns off', () => {
  const pc = pretendPc(print({}), { script: false });
  assert.throws(() => pc.set(true), code('HOOKS_NOT_INSTALLED'));
  assert.equal(pc.text(), print({}));
  pc.store.set(SCRIPT, Buffer.from('//'));
  pc.set(true);
  pc.store.delete(SCRIPT);
  pc.set(false);
  assert.equal(pc.text(), '{}\n');
});

test('a write of Claude Code between our read and our write is not lost', () => {
  const pc = pretendPc(print({}));
  const { read, write } = pc.deps.files;
  let writes = 0;
  let busy = 1;
  // It saves a setting of its own while we write the backup, which is between the two reads.
  pc.deps.files.write = (path, bytes) => {
    write(path, bytes);
    if (path.includes('\\backups\\') && writes < busy)
      write(SETTINGS, print({ ...JSON.parse(read(SETTINGS)), theme: `t${++writes}` }));
  };
  pc.set(true);
  assert.equal(pc.json().theme, 't1');
  assert.equal(pc.on(), true);
  // A file that changes every time is given up, unchanged by us.
  pc.set(false);
  busy = Infinity;
  assert.throws(() => pc.set(true), code('HOOKS_SETTINGS_BUSY'));
  assert.deepEqual(pc.json(), { theme: 't4' });
});

test('what the switch made is kept in ai-settings.json, and broken values there are dropped', () => {
  const pc = pretendPc(print({ hooks: { Stop: [] } }));
  pc.store.set(PREFS, Buffer.from(prefsText({ written: { 'rules:claude': 'x' } })));
  pc.set(true);
  const prefs = parsePrefs(pc.store.get(PREFS));
  assert.deepEqual(prefs.newsMade, ['PreToolUse', 'PostToolUse', 'Interrupt', 'SessionEnd']);
  assert.deepEqual(prefs.written, { 'rules:claude': 'x' });
  assert.deepEqual(parsePrefs(Buffer.from(prefsText(prefs))), prefs);
  pc.set(false);
  assert.ok(!('newsMade' in JSON.parse(pc.store.get(PREFS))));
  assert.equal(parsePrefs(Buffer.from('{"newsMade":"PreToolUse"}')).newsMade, undefined);
});

test('the notice about a short account: off takes out only ours, and stays off until it is turned on', () => {
  const mine = { hooks: [{ type: 'command', command: 'mine' }] };
  const before = { hooks: { UserPromptSubmit: [mine] }, permissions: { allow: ['Bash(ls)'] } };
  const pc = pretendPc(print(before), { ours: LOW_USAGE_NOTICE });
  const kept = () => parsePrefs(pc.store.get(PREFS)).lowUsageNotice;
  pc.set(true);
  const handler = { type: 'command', command: 'node', args: [NOTICE], timeout: 5 };
  assert.deepEqual(pc.json().hooks.UserPromptSubmit, [mine, { hooks: [handler] }]);
  assert.equal(kept(), undefined);
  // The other switch, on and off meanwhile, leaves it alone.
  setHooks(pc.deps, QUESTION_NEWS, true);
  setHooks(pc.deps, QUESTION_NEWS, false);
  assert.equal(pc.on(), true);
  pc.set(false);
  assert.equal(pc.on(), false);
  assert.equal(pc.text(), print(before));
  assert.equal(kept(), false);
  // Kept also through a write of the other keys, and when there was nothing to take out.
  setHooks(pc.deps, QUESTION_NEWS, true);
  assert.equal(kept(), false);
  const none = pretendPc(print({}), { ours: LOW_USAGE_NOTICE });
  none.set(false);
  assert.equal(parsePrefs(none.store.get(PREFS)).lowUsageNotice, false);
  assert.deepEqual(none.backups(), []);
  none.set(true);
  none.set(false);
  assert.equal(none.text(), '{}\n');
});

/** The service the routes answer from, on a PC whose `claude --version` says this. */
async function withService(version, work) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-news-switch-'));
  const pc = pretendPc(print({}));
  const claude = `${HOME}\\.local\\bin\\claude.exe`;
  const service = new SetupService(
    directory,
    (task) => task(),
    {
      platform: 'win32',
      env: { PATH: '', USERPROFILE: HOME },
      home: HOME,
      exists: (path) => path === claude,
      listFolders: () => [],
      listFiles: () => [],
      readFile: () => undefined,
      executable: (name) => (/^claude/.test(name) ? claude : undefined),
      run: async () => ({
        code: 0,
        stdout: `${version} (Claude Code)`,
        stderr: '',
        timedOut: false,
      }),
    },
    { files: pc.deps.files, now: pc.deps.now },
  );
  try {
    await work(service, pc);
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test('the switch needs a Claude Code that knows every event it writes', async () => {
  await withService('2.1.334', async (service, pc) => {
    await assert.rejects(service.setQuestionNews(true), code('QUESTION_NEWS_CLAUDE_OLD'));
    assert.equal(pc.text(), print({}));
  });
  await withService(NEWS_CLAUDE, async (service, pc) => {
    assert.deepEqual(service.questionNews(), { on: false });
    assert.deepEqual(await service.setQuestionNews(true), { on: true });
    assert.equal(pc.on(), true);
    assert.deepEqual(await service.setQuestionNews(false), { on: false });
  });
});
