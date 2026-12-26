// SPEC 3.11, `npm run dev:ai-sync`: the app's plan and writer applied to a scratch home, rule
// files and skills only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { devAiSync, formatDevSync, parseDevSyncArgs } from '../scripts/dev-ai-sync.ts';
import { SKILL_MANIFEST } from '../src/core/setup/ai-settings.ts';
import { listFiles, listFolders } from '../src/core/setup/check-deps.ts';
import { realInstallFiles } from '../src/core/setup/install-deps.ts';

const content = new Map([
  ['claude/CLAUDE.md', '# Global instructions\n'],
  ['claude/settings.json', JSON.stringify({ model: 'opus' })],
  ['claude/skills/demo/SKILL.md', 'demo v1\n'],
  ['claude/skills/demo/references/notes.md', 'notes\n'],
  ['claude/skills/other/SKILL.md', 'other v1\n'],
  ['paseo/config.json', JSON.stringify({ daemon: { relay: { enabled: true } } })],
]);

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'dev-ai-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const data = join(root, 'data');
  mkdirSync(home);
  const run = (options = {}) =>
    devAiSync({
      content,
      platform: process.platform,
      home,
      codex: false,
      dataFolder: data,
      read: (path) => {
        try {
          return readFileSync(path);
        } catch {
          return undefined;
        }
      },
      write: realInstallFiles.write,
      remove: realInstallFiles.remove,
      removeEmptyFolder: realInstallFiles.removeEmptyFolder,
      listFiles,
      listFolders,
      now: new Date('2026-12-14T01:02:03Z'),
      replace: false,
      dryRun: false,
      ...options,
    });
  const put = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  return { home, data, run, put };
}

const byId = (result) => Object.fromEntries(result.rows.map((row) => [row.id, row]));

test('withdrawal backs up both installations and leaves edits without pending another update', async (t) => {
  const { home, run, put } = scratch(t);
  const name = 'slack-in-project';
  const old = new Map(content);
  old.set(`claude/skills/${name}/SKILL.md`, 'original');
  old.set(`claude/skills/${name}/scripts/tool.mjs`, 'tool');
  await run({ content: old, codex: true });
  const claude = join(home, '.claude', 'skills', name);
  const agents = join(home, '.agents', 'skills', name);
  put(join(agents, 'SKILL.md'), 'edited');
  put(join(agents, 'mine.md'), 'mine');
  const planned = byId(await run({ dryRun: true }));
  for (const prefix of ['skill', 'agents-skill'])
    assert.equal(planned[`${prefix}:${name}`].action, 'update');
  const result = await run();
  assert.equal(existsSync(claude), false);
  assert.equal(existsSync(join(agents, 'scripts')), false);
  assert.equal(readFileSync(join(agents, 'SKILL.md'), 'utf8'), 'edited');
  assert.equal(readFileSync(join(agents, 'mine.md'), 'utf8'), 'mine');
  assert.equal(existsSync(join(agents, SKILL_MANIFEST)), false);
  assert.ok(result.backupFolder);
  assert.ok(!(await run({ dryRun: true })).rows.some((row) => row.id.endsWith(name)));
});

test('dev:ai-sync: a dry run plans every row and writes nothing', async (t) => {
  const { home, data, run } = scratch(t);
  const result = await run({ dryRun: true });
  const rows = byId(result);
  assert.deepEqual(
    result.rows.map((row) => row.id),
    [
      'rules:claude',
      'rules:codex',
      'settings',
      'skill:demo',
      'skill:other',
      'agents-skills',
      'paseo',
      'paseo-plugin',
    ],
  );
  assert.equal(rows['rules:claude'].action, 'add');
  assert.equal(rows['rules:claude'].verdict, 'apply');
  assert.equal(rows['skill:demo'].verdict, 'apply');
  assert.equal(rows.settings.verdict, 'out-of-scope');
  assert.equal(rows.paseo.verdict, 'out-of-scope');
  assert.equal(rows.paseo.action, undefined);
  assert.equal(rows['paseo-plugin'].verdict, 'out-of-scope');
  assert.equal(existsSync(join(home, '.claude')), false);
  assert.equal(existsSync(data), false);
  const text = formatDevSync(result, true);
  assert.match(text, /^rules:claude +add +would apply$/m);
  assert.match(text, /^settings +add +out of scope/m);
  assert.match(text, /^paseo +- +out of scope/m);
  assert.match(text, /Dry run: nothing was written\./);
});

test('dev:ai-sync: applies rule files and skills with manifests, then plans same', async (t) => {
  const { home, data, run } = scratch(t);
  const first = await run();
  assert.equal(byId(first)['rules:claude'].result, 'done');
  assert.equal(byId(first)['skill:demo'].result, 'done');
  assert.equal(first.backupFolder, undefined);
  assert.equal(readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# Global instructions\n');
  assert.equal(
    readFileSync(join(home, '.claude', 'skills', 'demo', 'references', 'notes.md'), 'utf8'),
    'notes\n',
  );
  const manifest = JSON.parse(
    readFileSync(join(home, '.claude', 'skills', 'demo', SKILL_MANIFEST), 'utf8'),
  );
  assert.deepEqual(Object.keys(manifest.files).sort(), ['SKILL.md', 'references/notes.md']);
  // Out of scope: the settings file is never written.
  assert.equal(existsSync(join(home, '.claude', 'settings.json')), false);
  const prefs = JSON.parse(readFileSync(join(data, 'ai-settings.json'), 'utf8'));
  assert.match(prefs.written['rules:claude'], /^[0-9a-f]{64}$/);

  const second = await run({ dryRun: true });
  for (const id of ['rules:claude', 'skill:demo', 'skill:other'])
    assert.equal(byId(second)[id].action, 'same', id);

  // A newer content is an update, backed up first, and the saved hash moves on.
  content.set('claude/skills/demo/SKILL.md', 'demo v2\n');
  content.set('claude/CLAUDE.md', '# Global instructions\n\nMore.\n');
  t.after(() => {
    content.set('claude/skills/demo/SKILL.md', 'demo v1\n');
    content.set('claude/CLAUDE.md', '# Global instructions\n');
  });
  const third = await run();
  assert.equal(byId(third)['skill:demo'].action, 'update');
  assert.equal(byId(third)['rules:claude'].action, 'update');
  assert.equal(byId(third)['skill:demo'].result, 'done');
  assert.match(third.backupFolder, /accountswitch-ai-settings-20261214-010203$/);
  assert.equal(
    readFileSync(join(home, '.claude', 'skills', 'demo', 'SKILL.md'), 'utf8'),
    'demo v2\n',
  );
  const after = await run({ dryRun: true });
  assert.equal(byId(after)['rules:claude'].action, 'same');
  assert.equal(byId(after)['skill:demo'].action, 'same');
});

test('dev:ai-sync: an old file of ours goes with the folders it leaves empty', async (t) => {
  const { home, run, put } = scratch(t);
  const older = new Map([
    ...content,
    ['claude/skills/demo/scripts/js/old.js', 'old\n'],
    ['claude/skills/demo/assets/old.svg', 'old\n'],
  ]);
  await run({ content: older });
  const demo = join(home, '.claude', 'skills', 'demo');
  put(join(demo, 'assets', 'mine.svg'), 'mine\n');
  const result = await run();
  assert.equal(byId(result)['skill:demo'].result, 'done');
  assert.equal(existsSync(join(demo, 'scripts')), false);
  assert.deepEqual(listFiles(join(demo, 'assets')), ['mine.svg']);
  const backup = join(home, '.claude', 'backups', 'accountswitch-ai-settings-20261214-010203');
  assert.ok(existsSync(join(backup, 'claude', 'skills', 'demo', 'scripts', 'js', 'old.js')));
  assert.equal(byId(await run({ dryRun: true }))['skill:demo'].action, 'same');
});

test('dev:ai-sync: a skill changed on this PC is skipped unless --replace, then backed up', async (t) => {
  const { home, run, put } = scratch(t);
  await run();
  const skill = join(home, '.claude', 'skills', 'demo', 'SKILL.md');
  put(skill, 'my own edit\n');

  const skipped = await run();
  const row = byId(skipped)['skill:demo'];
  assert.equal(row.action, 'replace');
  assert.equal(row.verdict, 'changed');
  assert.equal(row.result, undefined);
  assert.equal(readFileSync(skill, 'utf8'), 'my own edit\n');
  assert.match(formatDevSync(skipped, false), /^skill:demo +replace +changed on this PC/m);

  const replaced = await run({ replace: true });
  assert.equal(byId(replaced)['skill:demo'].result, 'done');
  assert.equal(readFileSync(skill, 'utf8'), 'demo v1\n');
  const backup = join(
    home,
    '.claude',
    'backups',
    'accountswitch-ai-settings-20261214-010203',
    'claude',
    'skills',
    'demo',
    'SKILL.md',
  );
  assert.equal(readFileSync(backup, 'utf8'), 'my own edit\n');
});

test('dev:ai-sync: a rules file not written by AccountSwitch is replace, and keeps the saved prefs', async (t) => {
  const { home, data, run, put } = scratch(t);
  put(join(home, '.claude', 'CLAUDE.md'), '# Mine\n');
  const saved = { written: { 'rules:codex': 'abc' }, newsMade: ['hooks'] };
  put(join(data, 'ai-settings.json'), JSON.stringify(saved));
  const skipped = await run();
  assert.equal(byId(skipped)['rules:claude'].verdict, 'changed');
  assert.equal(readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# Mine\n');
  await run({ replace: true });
  const prefs = JSON.parse(readFileSync(join(data, 'ai-settings.json'), 'utf8'));
  assert.equal(prefs.written['rules:codex'], 'abc');
  assert.deepEqual(prefs.newsMade, ['hooks']);
  assert.ok(prefs.written['rules:claude']);
});

/** The home after a first run, with these older backups in it, each with a file inside. */
async function withBackups(t, names) {
  const pc = scratch(t);
  await pc.run();
  const place = join(pc.home, '.claude', 'backups');
  for (const name of names) pc.put(join(place, name, 'claude', 'CLAUDE.md'), name);
  /** Changes a skill on this PC and applies again, which backs it up. */
  const again = (options) => {
    pc.put(join(pc.home, '.claude', 'skills', 'demo', 'SKILL.md'), 'my own edit\n');
    return pc.run({ replace: true, ...options });
  };
  return { ...pc, place, again, left: () => readdirSync(place).sort() };
}
const day = (n) => `accountswitch-ai-settings-2026010${n}-000000`;
const NEW = 'accountswitch-ai-settings-20261214-010203';

test('old backups go after a run, except the very first and the newest three (#410)', async (t) => {
  const others = [
    // Other kinds, and names that only look like ours.
    ...[1, 2, 3, 4, 5].map((n) => `accountswitch-question-news-2026010${n}-000000`),
    `${day(2)}-copy`,
    `my-${day(2)}`,
    'accountswitch-ai-settings-old',
    'mine',
  ];
  const pc = await withBackups(t, [...[1, 2, 3, 4, 5].map(day), ...others]);
  // A link and a file with such a name are no backup of ours.
  const elsewhere = join(pc.home, 'elsewhere');
  pc.put(join(elsewhere, 'kept.txt'), 'kept');
  symlinkSync(elsewhere, join(pc.place, day(6)), 'junction');
  pc.put(join(pc.place, day(7)), 'a file');
  const result = await pc.again();
  assert.match(result.backupFolder, new RegExp(`${NEW}$`));
  assert.deepEqual(
    pc.left(),
    [...[1, 4, 5, 6, 7].map(day), NEW, ...others].sort(),
    'the days 2 and 3 went',
  );
  assert.equal(readFileSync(join(pc.place, day(1), 'claude', 'CLAUDE.md'), 'utf8'), day(1));
  assert.deepEqual(readdirSync(elsewhere), ['kept.txt']);
});

test('up to four backups all stay, and so do all when a run made none or failed (#410)', async (t) => {
  const few = await withBackups(t, [1, 2, 3].map(day));
  await few.again();
  assert.deepEqual(few.left(), [...[1, 2, 3].map(day), NEW]);

  const names = [1, 2, 3, 4, 5].map(day);
  const pc = await withBackups(t, names);
  assert.equal((await pc.run()).backupFolder, undefined);
  assert.deepEqual(pc.left(), names);
  const manifest = join(pc.home, '.claude', 'skills', 'demo', SKILL_MANIFEST);
  const failed = await pc.again({
    write: (path, data) => {
      if (path === manifest) throw new Error('disk full');
      realInstallFiles.write(path, data);
    },
  });
  assert.equal(byId(failed)['skill:demo'].result, 'failed');
  assert.deepEqual(pc.left(), [...names, NEW]);
});

test('an old backup that cannot be removed does not fail the run, and the others go (#410)', async (t) => {
  const pc = await withBackups(t, [1, 2, 3, 4, 5].map(day));
  const result = await pc.again({
    remove: (path) => {
      if (path.endsWith(day(2))) throw Object.assign(new Error('held'), { code: 'EBUSY' });
      realInstallFiles.remove(path);
    },
  });
  assert.equal(byId(result)['skill:demo'].result, 'done');
  assert.deepEqual(pc.left(), [...[1, 2, 4, 5].map(day), NEW]);
});

test('dev:ai-sync: options', () => {
  assert.deepEqual(parseDevSyncArgs([]), { dryRun: false, replace: false });
  assert.deepEqual(parseDevSyncArgs(['--dry-run', '--replace']), { dryRun: true, replace: true });
  assert.throws(() => parseDevSyncArgs(['--force']), /Unknown option: --force/);
});
