// What the two engines write into the settings of Claude Code, Codex CLI and Paseo (SPEC 3.11), on
// files as people keep them: the two switches and a run must leave the same bytes with both.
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
import { realCheckDeps } from '../src/core/setup/check-deps.ts';
import { buildInstallDeps, realInstallFiles } from '../src/core/setup/install-deps.ts';
import { LOW_USAGE_NOTICE, QUESTION_NEWS, withHooks } from '../src/core/setup/own-hooks.ts';
import { SetupRunner } from '../src/core/setup/runner.ts';
import { compareEngines } from './helpers/engine/both-engines.mjs';
import { answerFor } from './helpers/engine/pc-answers.mjs';
import { pretendPc } from './helpers/engine/pretend-pc.mjs';
import { runnerOn } from './helpers/engine/runs.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';
import { APPDATA, exit, fakePc, HOME, LOCAL, ok } from './helpers/setup-install-helpers.mjs';

const { test } = engineTests();

const windows = process.platform === 'win32';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-ai-engines-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
const tools = join(root, 'tools');
mkdirSync(tools);
writeFileSync(join(tools, windows ? 'node.exe' : 'node'), '');

const calls = join(root, 'calls');

const later = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const put = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

/** Someone's settings: an own hook, a value of a shipped key, an empty list and a key of digits. */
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
const own = (indent) => JSON.stringify(OWN, null, indent) + '\n';

/** The text as an old Korean editor saves it: JSON all the same, but for two bytes that are no UTF-8. */
const inCp949 = (text) => {
  const [before, after] = text.split('끝').map((part) => Buffer.from(part));
  return Buffer.concat([before, Buffer.from([0xb3, 0xa1]), after]);
};

/** `settings.json` as it is before, by what is special about it. */
const SETTINGS = {
  'three spaces': own(3),
  'a tab': own('\t'),
  'more than ten characters': own(2).replace(/^ +/gm, (spaces) => ' '.repeat(spaces.length * 6)),
  'one line': JSON.stringify(OWN),
  CRLF: own(4).replaceAll('\n', '\r\n'),
  'some CRLF': own(2).replace('\n', '\r\n'),
  'a byte order mark': '\uFEFF' + own(2),
  'no line end': own(2).trimEnd(),
  'empty object': '{}',
  'empty file': '',
  'a list': '[]\n',
  'a comment': '{\n  // mine\n  "model": "opus"\n}\n',
  'a comma at the end': '{\n  "model": "opus",\n}\n',
  'a key twice': '{\n  "model": "opus",\n  "env": {"A": "1"},\n  "model": "sonnet"\n}\n',
  // Numbers such as `1.0` are written differently on purpose (ADR-055).
  escapes: '{\n  "a": "\\u00e9\\/\\ud83d\\ude00",\n  "b": "\\ud83d",\n  "c": "\\u007f\\u2028"\n}\n',
  'hooks that are no object': '{\n  "hooks": []\n}\n',
  'event that is no list': '{\n  "hooks": { "Stop": {}, "UserPromptSubmit": "x" }\n}\n',
  'UTF-16': Buffer.from('\uFEFF' + own(2), 'utf16le'),
  CP949: inCp949(own(2)),
};

/** The same for a rule file. */
const BLOCK = '<!-- accountswitch:other:start -->\r\nkept\r\n<!-- accountswitch:other:end -->';
const RULES = {
  CRLF: `# Mine\r\n\r\n${BLOCK}\r\nafter\r\n`,
  'a byte order mark': '\uFEFF# 내 규칙\n',
  'UTF-16': Buffer.from('\uFEFF# Mine\n', 'utf16le'),
};

const SETTINGS_FILE = join('.claude', 'settings.json');
const SKILLS = `${HOME}\\.claude\\skills`;
const SCRIPTS = [QUESTION_NEWS, LOW_USAGE_NOTICE].map(({ script }) => script);
const newsIn = (script) =>
  JSON.stringify(withHooks(OWN, script, QUESTION_NEWS).settings, null, 2) + '\n';

/** Without the times, which are also in the name of a backup. */
const timeless = (text) =>
  text
    .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?Z?|\[\d\d:\d\d:\d\d\]/g, 'TIME')
    .replace(/(accountswitch-[a-z-]+)-\d{8}-\d{6}/g, '$1');
const BACKUPS = /[\\/]backups[\\/]/;

/** What `path` holds, byte for byte. */
const bytesOf = (path) => (existsSync(path) ? readFileSync(path, 'latin1') : null);

const runs = { skip: engine === 'node' && 'the Rust engine is compared with it' };

/**
 * The switches of both engines on a real scratch home with the scripts they need. `work` gets `turn`,
 * which asks for a switch and answers with what the two files are then, and the paths of those.
 */
async function compareSwitches(work) {
  let answers;
  let last;
  const pcOf = (home) => ({ home, realFiles: true, newPath: tools, calls });
  try {
    await compareEngines({
      async prepare({ directory, home }) {
        for (const script of SCRIPTS) put(join(home, '.claude', 'skills', ...script), '//');
        answers?.close();
        const { checks } = pretendPc(pcOf(home));
        const env = { PATH: tools, USERPROFILE: home, HOME: home };
        const deps = realCheckDeps({ dataDirectory: directory, ...checks, env });
        answers = await answerFor(deps, undefined, { files: realInstallFiles });
      },
      options: ({ home }) => ({
        env: { PATH: tools },
        standIns: { pc: { ...answers.pc, ...pcOf(home) } },
      }),
      async work({ ask, home, directory, app, by }) {
        const settings = join(home, SETTINGS_FILE);
        const choices = join(directory, 'ai-settings.json');
        const backups = join(home, '.claude', 'backups');
        const turn = async (method, name, data) => {
          const answer = await ask(method, `/api/v1/setup/${name}`, data);
          const made = existsSync(backups) ? readdirSync(backups, { recursive: true }) : [];
          const kept = made
            .filter((path) => path.endsWith('.json'))
            .map((path) => [timeless(path), bytesOf(join(backups, path))]);
          // Two of one second would share a folder, with one engine and not with the other.
          rmSync(backups, { recursive: true, force: true });
          return [answer, bytesOf(settings), bytesOf(choices), kept];
        };

        last = await work({ turn, home, settings, choices });
        if (by === 'rust') assert.equal(answers.failed(), false, app.log());
        return last;
      },
    });
  } finally {
    answers?.close();
  }
  return last;
}

/** Both switches, each to where it changes something, with the files after each step. */
const everySwitch = async (turn) => [
  await turn('PUT', 'low-usage-notice', { on: true }),
  await turn('GET', 'low-usage-notice'),
  await turn('GET', 'question-news'),
  await turn('PUT', 'question-news', { on: false }),
  await turn('PUT', 'low-usage-notice', { on: false }),
  await turn('GET', 'low-usage-notice'),
];

test(
  'the switches of both engines leave the same bytes in a settings.json as people keep it',
  runs,
  async () => {
    const left = await compareSwitches(async ({ turn, home, settings, choices }) => {
      const steps = {};
      const news = newsIn(join(home, '.claude', 'skills', ...QUESTION_NEWS.script));
      const on = { 'the news on': news, 'the news on in CP949': inCp949(news) };
      for (const [name, content] of Object.entries({ ...SETTINGS, ...on })) {
        rmSync(choices, { force: true });
        put(settings, content);
        steps[name] = await everySwitch(turn);
      }
      return steps;
    });
    // That something was compared: turned on, and as before in the end.
    for (const name of ['CRLF', 'a byte order mark', 'a tab', 'three spaces']) {
      assert.equal(left[name][0][0][0], 200, name);
      assert.match(left[name][0][1], /low-usage\.mjs/, name);
      // Object keys of digits come first in what JavaScript writes.
      assert.deepEqual(
        JSON.parse(Buffer.from(left[name].at(-1)[1], 'latin1').toString().replace('\uFEFF', '')),
        OWN,
      );
    }
    assert.doesNotMatch(left['the news on'].at(-1)[1], /news\.mjs/);
    for (const name of ['a list', 'a comment', 'a comma at the end', 'UTF-16', 'CP949'])
      assert.equal(left[name].at(-1)[1], Buffer.from(SETTINGS[name]).toString('latin1'), name);
    for (const name of ['UTF-16', 'CP949', 'the news on in CP949']) {
      const [turned, , isOn] = left[name].map(([answer]) => answer);
      assert.deepEqual(turned, [409, { code: 'HOOKS_SETTINGS_UNREADABLE' }], name);
      assert.deepEqual(isOn, [200, { on: false }], name);
    }
  },
);

for (const what of ['file', 'folder'])
  test(`the switches of both engines keep a link: the ${what}`, runs, async (t) => {
    await compareSwitches(async ({ turn, home, settings }) => {
      const claude = dirname(settings);
      const kept = join(home, 'dotfiles');
      try {
        if (what === 'folder') {
          renameSync(claude, kept);
          symlinkSync(kept, claude, 'junction');
        } else {
          mkdirSync(kept);
          symlinkSync(join(kept, 'settings.json'), settings, 'file');
        }
      } catch (error) {
        if (error.code !== 'EPERM') throw error;
        return t.skip('this Windows makes no links');
      }
      put(join(kept, 'settings.json'), SETTINGS.CRLF);
      return everySwitch(turn);
    });
  });

test('both engines refuse the same bodies', runs, async () => {
  const bodies = [{}, { on: 1 }, { on: 'true' }, { on: true, more: 1 }, [], { on: false }];
  const said = await compareSwitches(async ({ turn }) => {
    const said = [];
    for (const name of ['question-news', 'low-usage-notice'])
      for (const body of bodies) said.push((await turn('PUT', name, body))[0]);
    return said;
  });
  const statuses = said.map(([status]) => status);
  assert.deepEqual(statuses, [...Array(5).fill(400), 200, ...Array(5).fill(400), 200]);
});

/** A run by `by` on a pretend PC of its own: what `work` answers, the files and the commands. */
async function runOf(by, options, work) {
  const directory = mkdtempSync(join(root, 'run-'));
  const pc = fakePc(options());
  pc.check.dataDirectory = directory;
  const runner =
    by === 'rust'
      ? await runnerOn(pc, directory)
      : new SetupRunner(buildInstallDeps(pc.check, directory, pc.overrides));
  const { store } = pc.files;
  const own = (text) => timeless(text).replaceAll(directory, 'DATA');
  /** Takes the files that `is` says out of the store. */
  const take = (is) => {
    const taken = [...store].filter(([path]) => is.test(path));
    for (const [path] of taken) store.delete(path);
    return Object.fromEntries(taken.map(([path, bytes]) => [own(path), bytes.toString('latin1')]));
  };
  const press = async () => {
    await runner.start({ items: ['ai-settings'], mode: 'check' });
    while (runner.progress().phase === 'running') await later(5);
    const { phase, items } = runner.progress();
    // Something failed, and the run waits for what the user says to that.
    if (phase === 'waiting') await runner.cancel();
    await runner.settled();
    return { phase, items: JSON.parse(own(JSON.stringify(items))), backups: take(BACKUPS) };
  };
  try {
    const answers = await work({ press, store, choices: join(directory, 'ai-settings.json') });
    const log = own(Object.values(take(/setup-[^\\/]*\.log$/)).join(''));
    const calls = pc.calls.map(({ program, args }) => [program, ...args]);
    return { answers, log, calls, files: take(/./) };
  } finally {
    await (runner.close?.() ?? runner.settled());
  }
}

/** Both engines at the same time, since neither knows of the other's pretend PC. */
async function compareRuns(options, work) {
  const [today, coming] = await Promise.all(['node', 'rust'].map((by) => runOf(by, options, work)));
  for (const what of Object.keys(today))
    assert.deepEqual(coming[what], today[what], `the engines have different ${what}`);
  return today;
}

const NODE_THERE = { present: ['C:\\nodejs\\node.exe'], machinePath: 'C:\\nodejs' };

const OWN_FILES = {
  [`${SKILLS}\\account-switch\\SKILL.md`]: 'changed\r\n',
  [`${SKILLS}\\account-switch\\mine.txt`]: 'mine',
  [`${SKILLS}\\my-own\\SKILL.md`]: 'mine\r\n',
};
const withCodex = () => ({
  ...NODE_THERE,
  present: [...NODE_THERE.present, `${APPDATA}\\npm\\codex.cmd`, ...Object.keys(OWN_FILES)],
  files: OWN_FILES,
});
const [settings, rules] = ['settings.json', 'CLAUDE.md'].map((name) => `${HOME}\\.claude\\${name}`);

test(
  'a run of both engines leaves the same bytes in the files that people keep',
  runs,
  async () => {
    const news = newsIn([SKILLS, ...QUESTION_NEWS.script].join('\\'));
    const all = Object.entries({ ...SETTINGS, 'the news on': news });
    const parts = [0, 1, 2].map((part) => all.filter((_, number) => number % 3 === part));
    const left = await Promise.all(
      parts.map((part, number) =>
        compareRuns(withCodex, async ({ press, store, choices }) => {
          store.set(rules, Buffer.from(Object.values(RULES)[number]));
          const steps = {};
          for (const [name, content] of part) {
            store.delete(choices);
            store.set(settings, Buffer.from(content));
            // The check after it says whether everything is as it should be now.
            steps[name] = [
              await press(),
              ...[settings, rules, choices].map((path) => store.get(path)?.toString('latin1')),
            ];
          }
          return steps;
        }),
      ),
    );
    const answers = Object.assign({}, ...left.map((part) => part.answers));
    for (const { files, answers } of left) {
      assert.equal(files[`${SKILLS}\\my-own\\SKILL.md`], 'mine\r\n');
      assert.equal(files[`${SKILLS}\\account-switch\\mine.txt`], 'mine');
      const { backups } = Object.values(answers)[0][0];
      assert.ok(Object.keys(backups).some((path) => path.endsWith('account-switch\\mine.txt')));
    }
    for (const name of ['CRLF', 'a byte order mark', 'a tab', 'the news on'])
      assert.match(answers[name][1], /autoCompactWindow/, name);
    assert.doesNotMatch(answers.CRLF[1], /[^\r]\n/);
    for (const name of ['a list', 'a comment', 'a comma at the end', 'UTF-16', 'CP949'])
      assert.equal(answers[name][1], Buffer.from(SETTINGS[name]).toString('latin1'), name);
  },
);

/** Paseo's own program, which answers as `is` says and keeps what it is told in `config`. */
function withPaseo(is, config) {
  const folder = `${LOCAL}\\Programs\\Paseo`;
  const kept = structuredClone(config);
  return {
    present: [
      ...NODE_THERE.present,
      `${folder}\\Paseo.exe`,
      `${folder}\\resources\\app.asar.unpacked\\dist\\daemon\\node-entrypoint-runner.js`,
    ],
    machinePath: NODE_THERE.machinePath,
    on({ args }, name) {
      if (name !== 'paseo') return;
      const told = args.slice(4);
      const [group, what] = told;
      if (told.includes('get')) return ok(JSON.stringify({ path: '', value: kept }));
      if (is === 'failing' && told.includes('set')) return exit(1, 'refused');
      if (is === 'closed' && group !== 'daemon') return exit(1, 'not running');
      if (told.includes('set')) {
        const [path, value] = told.slice(-2);
        const keys = path.split('.');
        const last = keys.pop();
        keys.reduce((at, key) => (at[key] ??= {}), kept)[last] = JSON.parse(value);
      }
      if (group === 'plugin' && what === 'install')
        kept.plugins['accountswitch-archive-merged'] = { source: 'directory', path: told.at(-1) };
      return ok();
    },
  };
}

const MINE = {
  plugins: { other: { source: 'directory', path: 'D:\\mine' } },
  한글: { b: 1, a: 2 },
};
for (const is of ['open', 'closed', 'failing'])
  test(`a run of both engines tells Paseo the same: ${is}`, runs, async () => {
    const { answers, calls } = await compareRuns(
      () => withPaseo(is, MINE),
      async ({ press }) => [await press(), await press()],
    );
    const told = calls.filter(([program]) => program.endsWith('Paseo.exe'));
    assert.ok(told.some((args) => args.includes('set')));
    const [{ reason, status }] = answers[0].items;
    assert.equal(reason ?? status, is === 'failing' ? 'AI_SETTINGS_FAILED' : 'done');
  });
