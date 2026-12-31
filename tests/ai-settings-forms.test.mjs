// What the engine writes into a settings.json as people keep it (SPEC 3.11), byte for byte: the two
// switches as it was recorded, a press of 설치 by its rule, since what that adds is what ships.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { content, onPc, paseoWith } from './helpers/ai-settings-pc.mjs';
import { compareRecorded, readable, recordOf } from './helpers/engine/recorded.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import { hooksOf, switchFacts } from './helpers/setup-facts.mjs';

const { test } = engineTests();
const { cloneHint, lowUsageNotice, questionNews } = switchFacts;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-ai-forms-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
const tools = join(root, 'tools');
mkdirSync(tools);
writeFileSync(join(tools, process.platform === 'win32' ? 'node.exe' : 'node'), '');

/** Someone's settings: an own hook, a value of a shipped key, an empty list and keys of digits. */
const OWN = {
  model: 'opus',
  2: 'two',
  1: 'one',
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'echo "끝" && exit 0' }] }],
    PreToolUse: [],
  },
  ratio: 1.5,
  permissions: { deny: [], allow: ['Bash(ls:*)'] },
};

const textIn = ({ indent = 2, line = '\n', start = '' }, settings) =>
  start + (JSON.stringify(settings, null, indent) + '\n').replaceAll('\n', line);
/** Forms that a file keeps. */
const FORMS = {
  'three spaces': { indent: 3 },
  'a tab': { indent: '\t' },
  CRLF: { indent: 4, line: '\r\n' },
  'a byte order mark': { start: '\uFEFF' },
};
/** Files that nobody writes like that, with the form they get. */
const ODD = {
  'more than ten characters': [
    textIn({}, OWN).replace(/^ +/gm, (spaces) => ' '.repeat(spaces.length * 6)),
    { indent: 10 },
  ],
  'one line': [JSON.stringify(OWN), {}],
  'no line end': [textIn({}, OWN).trimEnd(), {}],
  'some CRLF': [textIn({}, OWN).replace('\n', '\r\n'), { line: '\r\n' }],
  'empty object': ['{}', {}],
  'a key twice': ['{\n  "model": "opus",\n  "env": {"A": "1"},\n  "model": "sonnet"\n}\n', {}],
  // Numbers such as `1.0` are written differently on purpose (ADR-055).
  escapes: [
    '{\n  "a": "\\u00e9\\/\\ud83d\\ude00",\n  "b": "\\ud83d",\n  "c": "\\u007f\\u2028"\n}\n',
    {},
  ],
  'hooks that are no object': ['{\n  "hooks": []\n}\n', {}],
  'an event that is no list': ['{\n  "hooks": { "Stop": {}, "UserPromptSubmit": "x" }\n}\n', {}],
};
/** The text as an old Korean editor saves it: JSON all the same, but for two bytes that are no UTF-8. */
const inCp949 = (text) => {
  const [before, after] = text.split('끝').map((part) => Buffer.from(part));
  return Buffer.concat([before, Buffer.from([0xb3, 0xa1]), after]);
};
/** What is left alone. */
const UNREADABLE = {
  'empty file': '',
  'a list': '[]\n',
  'a comment': '{\n  // mine\n  "model": "opus"\n}\n',
  'a comma at the end': '{\n  "model": "opus",\n}\n',
  'UTF-16': Buffer.from('\uFEFF' + textIn({}, OWN), 'utf16le'),
  CP949: inCp949(textIn({}, OWN)),
};
const READABLE = {
  ...Object.fromEntries(
    Object.entries(FORMS).map(([name, form]) => [name, [textIn(form, OWN), form]]),
  ),
  ...ODD,
};

/** Hooks with those of these switches beside them, where they are of the form that is known. */
function withHooks(hooks, pathOf, ...switches) {
  const all = { ...hooks };
  for (const { script, ...facts } of switches)
    for (const [event, groups] of Object.entries(hooksOf(facts, pathOf(...script.split('/')))))
      if (Array.isArray((all[event] ??= []))) all[event] = [...all[event], ...groups];
  return all;
}

// --- The switches

const put = (path, data) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
};
const settingsIn = (home) => join(home, '.claude', 'settings.json');
/** Without the time, which is also in the name of a backup. */
const timeless = (text) => text.replace(/(accountswitch-[a-z-]+)-\d{8}-\d{6}/g, '$1');

/**
 * The engine on a real scratch home with the scripts that the switches need. `work` gets the home, the
 * path of the saved choices and `turn`, which asks for a switch and answers with what that changed.
 */
const switching = (work, prepare = () => {}) => ({
  prepare({ home }) {
    for (const { script } of [questionNews, lowUsageNotice])
      put(join(home, '.claude', 'skills', script), '//');
    prepare(home);
  },
  options: ({ home }) => ({
    env: { PATH: tools },
    standIns: { pc: { home, realFiles: true, newPath: tools, calls: join(root, 'calls') } },
  }),
  async work({ ask, home, directory }) {
    // The engine finds Node by it, as after an install.
    await ask('POST', '/api/v1/setup/check', {});
    const choices = join(directory, 'ai-settings.json');
    const backups = join(home, '.claude', 'backups');
    let last = {};
    const turn = async (method, name, data) => {
      const answer = await ask(method, `/api/v1/setup/${name}`, data);
      const made = existsSync(backups) ? readdirSync(backups, { recursive: true }) : [];
      const now = { settings: textOf(settingsIn(home)), choices: textOf(choices) };
      for (const path of made.filter((path) => path.endsWith('.json')))
        now[timeless(path).replaceAll('\\', '/')] = textOf(join(backups, path));
      // Two of one second would share a folder.
      rmSync(backups, { recursive: true, force: true });
      const changed = Object.entries(now).filter(([name, text]) => text !== last[name]);
      last = now;
      return [...answer, Object.fromEntries(changed)];
    };
    return work({ turn, home, choices });
  },
});
const textOf = (path) => (existsSync(path) ? readable(readFileSync(path)) : null);

/** Both switches, each to where it changes something. */
const everySwitch = async ({ turn }) => [
  await turn('PUT', 'low-usage-notice', { on: true }),
  await turn('GET', 'low-usage-notice'),
  await turn('GET', 'question-news'),
  await turn('PUT', 'question-news', { on: false }),
  await turn('PUT', 'low-usage-notice', { on: false }),
  await turn('GET', 'low-usage-notice'),
];

test('the switches write into a settings.json of every form what was recorded', (t) =>
  compareRecorded(
    t,
    switching(async ({ turn, home, choices }) => {
      const settings = settingsIn(home);
      const hooks = withHooks(
        OWN.hooks,
        (...names) => join(home, '.claude', 'skills', ...names),
        questionNews,
      );
      const news = textIn({}, { ...OWN, hooks });
      const files = {
        ...Object.fromEntries(Object.entries(READABLE).map(([name, [text]]) => [name, text])),
        ...UNREADABLE,
        'the news on': news,
        'the news on in CP949': inCp949(news),
      };
      const steps = {};
      for (const [name, text] of Object.entries(files)) {
        rmSync(choices, { force: true });
        put(settings, text);
        steps[name] = await everySwitch({ turn });
        if (Buffer.isBuffer(text)) assert.deepEqual(readFileSync(settings), text, name);
        else if (name in FORMS) assert.equal(readFileSync(settings, 'utf8'), text, name);
      }
      return steps;
    }),
  ));

test('the switches take no other bodies', (t) =>
  compareRecorded(
    t,
    switching(async ({ turn }) => {
      const said = [];
      for (const name of ['question-news', 'low-usage-notice'])
        for (const body of [
          {},
          { on: 1 },
          { on: 'true' },
          { on: true, more: 1 },
          [],
          { on: false },
        ])
          said.push([name, body, ...(await turn('PUT', name, body))]);
      return said;
    }),
  ));

for (const what of ['file', 'folder'])
  test(`the switches keep a link: the ${what}`, async (t) => {
    const link = (home) => {
      const settings = settingsIn(home);
      const kept = join(home, 'dotfiles');
      if (what === 'folder') {
        renameSync(dirname(settings), kept);
        symlinkSync(kept, dirname(settings), 'junction');
      } else {
        mkdirSync(kept);
        symlinkSync(join(kept, 'settings.json'), settings, 'file');
      }
      put(join(kept, 'settings.json'), READABLE.CRLF[0]);
    };
    const without = (home) => put(settingsIn(home), READABLE.CRLF[0]);
    let linked;
    try {
      linked = await recordOf(switching(everySwitch, link));
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
      return t.skip('this Windows makes no links');
    }
    // A link that is gone or a file in its place would be among the files.
    assert.equal(linked, await recordOf(switching(everySwitch, without)));
  });

// --- A press

const shipped = JSON.parse(content.get('claude/settings.json'));
const isGroup = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const filled = (own, more) =>
  Object.entries(more).reduce((all, [key, value]) => {
    if (!(key in own)) return { ...all, [key]: value };
    return isGroup(own[key]) && isGroup(value) ? { ...all, [key]: filled(own[key], value) } : all;
  }, own);

test('a press fills a settings.json of every form, and it keeps its form', () =>
  onPc({ node: true }, async ({ files, settings, choices, home, put, kept, press }) => {
    for (const [name, [text, form]] of Object.entries(READABLE)) {
      const own = JSON.parse(text.replace('\uFEFF', ''));
      const all = filled(own, shipped);
      if (isGroup(all.hooks ?? {}))
        all.hooks = withHooks(
          all.hooks,
          (...names) => home('.claude', 'skills', ...names),
          lowUsageNotice,
          cloneHint,
        );
      files.store.delete(choices);
      put(settings, text);
      assert.equal((await press()).rows['Claude 설정'], 'fill', name);
      assert.equal(files.store.get(settings).toString(), textIn(form, all), name);
      assert.equal(kept('claude', 'settings.json'), text, name);
      for (const path of files.store.keys()) if (/\\backups\\/.test(path)) files.store.delete(path);
    }
  }));

test('a press leaves a settings.json alone that nobody can read', () =>
  onPc({ node: true }, async ({ files, settings, put, kept, press }) => {
    for (const [name, text] of Object.entries(UNREADABLE)) {
      put(settings, text);
      const { status, rows } = await press();
      assert.deepEqual([status, rows['Claude 설정']], ['done', undefined], name);
      assert.deepEqual(files.store.get(settings), Buffer.from(text), name);
      assert.equal(kept('claude', 'settings.json'), undefined);
    }
  }));
