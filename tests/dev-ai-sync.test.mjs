// SPEC 3.11, `npm run dev:ai-sync`: this checkout's rule files and skills on a scratch home. The Rust
// engine does it, so only its run looks here. What the plan and the writer do with each kind of file is
// in ai-settings.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engine, engineTests, startEngine } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();
const rustOnly = { skip: engine !== 'rust' && 'the Rust engine does it' };

const content = fileURLToPath(new URL('../setup-content/claude/', import.meta.url));
const skills = readdirSync(join(content, 'skills'));
/** One with files in a folder. */
const SKILL = 'secret-store';
const MANIFEST = '.accountswitch-managed.json';
const RULES = readFileSync(join(content, 'CLAUDE.md'), 'utf8').replaceAll('\r\n', '\n').trimEnd();

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
/** A backup of an earlier run; those that the tests make are newer. */
const backupOf = (day) => `accountswitch-ai-settings-2025010${day}-000000`;

// For the comparison with the TypeScript one.
/** Without the time of a new backup, and the process that left a file unfinished. */
const timeless = (text) =>
  text.replace(/(ai-settings-)(?!2025)\d{8}-\d{6}/g, '$1NOW').replace(/\.\d+(\.tmp)/g, '$1');
/** Every link and file below `root` with what is in it. */
function filesOf(root, folder = '') {
  const found = {};
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const name = join(folder, entry.name);
    if (entry.isSymbolicLink()) found[name] = { link: readlinkSync(join(root, name)) };
    else if (entry.isDirectory()) Object.assign(found, { [name]: null }, filesOf(root, name));
    else found[name] = readFileSync(join(root, name));
  }
  return found;
}
function putBack(root, files) {
  rmSync(root, { recursive: true });
  mkdirSync(root);
  for (const [name, what] of Object.entries(files)) {
    if (!what) mkdirSync(join(root, name));
    else if (what.link) symlinkSync(what.link, join(root, name), 'junction');
    else writeFileSync(join(root, name), what);
  }
}
const comparable = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([name, what]) => [timeless(name), what?.toString('latin1') ?? what]),
  );

function scratch(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-dev-ai-sync-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const home = join(root, 'home');
  const data = join(root, 'data');
  // An empty path is none: then it is looked for, and not found.
  let codex = '';
  mkdirSync(home);

  /** Runs the command. */
  async function run(...options) {
    const before = filesOf(root);
    const app = await startEngine({
      directory: data,
      home,
      env: { ACCOUNTSWITCH_CODEX_PATH: codex },
      options: ['--dev-ai-sync', ...options],
    });
    const failure = await app.close().then(
      () => undefined,
      (error) => error.message,
    );
    const output = app.log();

    // The TypeScript one on the same files.
    const after = filesOf(root);
    putBack(root, before);
    mkdirSync(data, { recursive: true });
    const script = fileURLToPath(new URL('../scripts/dev-ai-sync.mjs', import.meta.url));
    const other = spawnSync(process.execPath, [script, ...options], {
      env: app.environment,
      encoding: 'utf8',
    });
    assert.equal(other.status, failure ? 1 : 0, other.stderr);
    const said = output.replace(/\d+ could not be written\n$/, '');
    assert.equal(timeless(said), timeless(other.stdout));
    assert.deepEqual(comparable(after), comparable(filesOf(root)));
    putBack(root, after);
    t.diagnostic(`the same with both: ${Object.keys(after).length} files and folders`);

    const rows = output.split('\n').map((line) => /^(\S+)\s+(\S+)\s*(.*)$/.exec(line));
    return {
      output,
      failure,
      /** The action of a row, and what the command did with it. */
      row: (id) => rows.find((row) => row?.[1] === id)?.slice(2),
      ids: rows.flatMap((row) => (/^[a-z]/.test(row?.[1] ?? '') ? [row[1]] : [])),
      /** The folder of what it replaced. */
      backup: /^Backups: ~\/(.*)$/m.exec(output)?.[1],
    };
  }
  const skill = (...parts) => join(home, '.claude', 'skills', SKILL, ...parts);
  /** Makes the skill an earlier version, as AccountSwitch would have written it. */
  function older(files) {
    const manifest = readJson(skill(MANIFEST));
    for (const [name, text] of Object.entries(files)) {
      put(skill(name), text);
      manifest.files[name] = sha256(text);
    }
    put(skill(MANIFEST), JSON.stringify(manifest));
  }
  const rules = join(home, '.claude', 'CLAUDE.md');
  const addCodex = () => (codex = join(root, 'codex.exe'));
  return { home, data, addCodex, run, rules, skill, older };
}

test('dev:ai-sync: a dry run names every row and writes nothing', rustOnly, async (t) => {
  const { home, data, addCodex, run } = scratch(t);
  const planned = await run('--dry-run');
  assert.deepEqual(planned.ids, [
    'rules:claude',
    'rules:codex',
    'settings',
    ...skills.map((name) => `skill:${name}`),
    'agents-skills',
    'paseo',
    'paseo-plugin',
  ]);
  assert.deepEqual(planned.row('rules:claude'), ['add', 'would apply']);
  assert.deepEqual(planned.row('rules:codex'), ['skip', 'left alone']);
  assert.deepEqual(planned.row(`skill:${SKILL}`), ['add', 'would apply']);
  const elsewhere = 'out of scope: use the app (AI 작업 설정)';
  assert.deepEqual(planned.row('settings'), ['add', elsewhere]);
  assert.deepEqual(planned.row('paseo'), ['-', elsewhere]);
  assert.deepEqual(planned.row('paseo-plugin'), ['-', elsewhere]);
  assert.match(planned.output, /\n\nDry run: nothing was written\.\n$/);

  addCodex();
  const withCodex = await run('--dry-run');
  assert.deepEqual(withCodex.row('rules:codex'), ['add', 'would apply']);
  assert.deepEqual(withCodex.row(`agents-skill:${SKILL}`), ['add', 'would apply']);
  assert.deepEqual([...readdirSync(home), ...readdirSync(data)], []);
});

test(
  'dev:ai-sync: applies the rule files and the skills, and nothing else',
  rustOnly,
  async (t) => {
    const { home, data, addCodex, run, rules, skill, older } = scratch(t);
    addCodex();
    const first = await run();
    assert.deepEqual(first.row('rules:claude'), ['add', 'applied']);
    assert.deepEqual(first.row(`agents-skill:${SKILL}`), ['add', 'applied']);
    assert.equal(first.backup, undefined);
    assert.equal(readFileSync(rules, 'utf8'), RULES + '\n');
    assert.equal(existsSync(join(home, '.agents', 'skills', SKILL, MANIFEST)), true);
    assert.equal(existsSync(join(home, '.claude', 'settings.json')), false);
    // No log either: that is the app's.
    assert.deepEqual(readdirSync(data), ['ai-settings.json']);
    const choices = join(data, 'ai-settings.json');
    assert.equal(readJson(choices).written['rules:claude'], sha256(RULES));

    const second = await run();
    for (const id of ['rules:claude', 'rules:codex', `skill:${SKILL}`, `agents-skill:${SKILL}`])
      assert.deepEqual(second.row(id), ['same', ''], id);

    // The content went on.
    older({ 'SKILL.md': 'older\n' });
    put(rules, '# Older\n');
    const saved = readJson(choices);
    saved.written['rules:claude'] = sha256('# Older');
    put(choices, JSON.stringify(saved));
    const third = await run();
    assert.deepEqual(third.row('rules:claude'), ['update', 'applied']);
    assert.deepEqual(third.row(`skill:${SKILL}`), ['update', 'applied']);
    assert.equal(
      readFileSync(join(home, third.backup, 'claude', 'CLAUDE.md'), 'utf8'),
      '# Older\n',
    );
    assert.notEqual(readFileSync(skill('SKILL.md'), 'utf8'), 'older\n');
    assert.equal(readJson(choices).written['rules:claude'], sha256(RULES));
    assert.deepEqual((await run('--dry-run')).row('rules:claude'), ['same', '']);
  },
);

test('dev:ai-sync: old files of ours go, and a withdrawn skill too', rustOnly, async (t) => {
  const { home, run, skill, older } = scratch(t);
  await run();
  older({ 'old/js/old.js': 'old\n', 'pictures/old.svg': 'old\n' });
  put(skill('pictures', 'mine.svg'), 'mine\n');
  const [claude, agents] = ['.claude', '.agents'].map((folder) => {
    const withdrawn = join(home, folder, 'skills', 'slack-in-project');
    put(join(withdrawn, 'SKILL.md'), 'ours');
    put(join(withdrawn, 'scripts', 'tool.mjs'), 'tool');
    const files = { 'SKILL.md': sha256('ours'), 'scripts/tool.mjs': sha256('tool') };
    put(join(withdrawn, MANIFEST), JSON.stringify({ version: 1, files }));
    return withdrawn;
  });
  put(join(agents, 'SKILL.md'), 'edited');

  const result = await run();
  assert.deepEqual(result.row(`skill:${SKILL}`), ['update', 'applied']);
  assert.equal(existsSync(skill('old')), false);
  assert.deepEqual(readdirSync(skill('pictures')), ['mine.svg']);
  const kept = join(home, result.backup, 'claude', 'skills', SKILL, 'old', 'js', 'old.js');
  assert.equal(readFileSync(kept, 'utf8'), 'old\n');
  assert.deepEqual(result.row('agents-skill:slack-in-project'), ['update', 'applied']);
  assert.equal(existsSync(claude), false);
  assert.deepEqual(readdirSync(agents), ['SKILL.md']);
  assert.equal((await run()).row('agents-skill:slack-in-project'), undefined);
});

test('dev:ai-sync: what was changed here stays, unless --replace is given', rustOnly, async (t) => {
  const { home, data, run, rules, skill } = scratch(t);
  await run();
  put(rules, '# Mine\n');
  put(skill('SKILL.md'), 'my own edit\n');
  // What the app keeps in there beside the hashes.
  const choices = join(data, 'ai-settings.json');
  const others = { newsMade: ['hooks'], lowUsageNotice: false, cloneHint: true };
  put(choices, JSON.stringify({ version: 1, written: { 'rules:codex': 'abc' }, ...others }));

  const skipped = await run();
  const changed = 'changed on this PC: skipped (run with --replace to back it up and replace it)';
  assert.deepEqual(skipped.row('rules:claude'), ['replace', changed]);
  assert.deepEqual(skipped.row(`skill:${SKILL}`), ['replace', changed]);
  assert.equal(readFileSync(rules, 'utf8'), '# Mine\n');
  assert.equal(readFileSync(skill('SKILL.md'), 'utf8'), 'my own edit\n');
  const planned = await run('--dry-run', '--replace');
  assert.deepEqual(planned.row('rules:claude'), ['replace', 'would apply']);

  const replaced = await run('--replace');
  assert.deepEqual(replaced.row(`skill:${SKILL}`), ['replace', 'applied']);
  assert.equal(readFileSync(rules, 'utf8'), RULES + '\n');
  const kept = join(home, replaced.backup, 'claude', 'skills', SKILL, 'SKILL.md');
  assert.equal(readFileSync(kept, 'utf8'), 'my own edit\n');
  const written = { 'rules:codex': 'abc', 'rules:claude': sha256(RULES) };
  assert.deepEqual(readJson(choices), { version: 1, written, ...others });
});

test('dev:ai-sync: old backups go, but not after a run that failed (#410)', rustOnly, async (t) => {
  const { home, run, skill } = scratch(t);
  await run();
  const backups = join(home, '.claude', 'backups');
  const [first, second, third, fourth, fifth, link] = [1, 2, 3, 4, 5, 6].map(backupOf);
  const others = ['accountswitch-question-news-20250101-000000', `my-${second}`, `${second}-copy`];
  for (const name of [first, second, third, fourth, fifth, ...others])
    put(join(backups, name, 'claude', 'CLAUDE.md'), name);
  // It has such a name, and is no backup of ours.
  put(join(home, 'elsewhere', 'kept.txt'), 'kept');
  symlinkSync(join(home, 'elsewhere'), join(backups, link), 'junction');
  const all = readdirSync(backups);
  assert.equal((await run()).backup, undefined);
  assert.deepEqual(readdirSync(backups), all, 'it made none');

  // A folder in the place of a file.
  rmSync(skill('SKILL.md'));
  mkdirSync(skill('SKILL.md'));
  const failed = await run('--replace');
  const why = `FAILED: 스킬 ${SKILL}을(를) 넣지 못했습니다.`;
  assert.deepEqual(failed.row(`skill:${SKILL}`), ['replace', why]);
  assert.match(failed.failure, /1 could not be written/);
  assert.equal(readdirSync(backups).length, all.length + 1);

  rmSync(join(home, failed.backup), { recursive: true });
  rmSync(skill('SKILL.md'), { recursive: true });
  const { backup } = await run('--replace');
  const kept = [first, fourth, fifth, link, ...others, backup.split('/').at(-1)];
  assert.deepEqual(readdirSync(backups).sort(), kept.sort(), 'the second and the third went');
  assert.deepEqual(readdirSync(join(home, 'elsewhere')), ['kept.txt']);
});

test('dev:ai-sync: an option that it does not know', rustOnly, async (t) => {
  const { home, data } = scratch(t);
  await assert.rejects(
    startEngine({ directory: data, home, options: ['--dev-ai-sync', '--dry-run', '--force'] }),
    /ended with 1 .*Unknown option: --force \(known: --dry-run,--replace\)/,
  );
  assert.deepEqual([...readdirSync(home), ...readdirSync(data)], []);
});
