// SPEC 3.11: what a press of 설치 does to the folders of skills, by the engine under test, on pretend
// computers with the content that ships.
import assert from 'node:assert/strict';
import { MANIFEST, onPc, sha256, SKILL, skillFiles } from './helpers/ai-settings-pc.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();

test('a skill as we wrote it gets the new version; a changed one, or someone else’s, is kept first', () =>
  onPc({ codex: true }, async ({ files, skill, text, put, older, kept, press }) => {
    await press();
    const { 'SKILL.md': newest } = skillFiles(SKILL);
    older({ 'SKILL.md': 'an older version\n' });
    // Of this one the manifest does not know the file any more.
    put(skill('SKILL.md', SKILL, '.agents'), 'my own edit\n');
    const other = 'progress-report';
    files.store.delete(skill(MANIFEST, other));
    put(skill('SKILL.md', other), 'someone else’s\n');
    put(skill('extra.md', other), 'theirs\n');
    const { rows, message } = await press();
    assert.deepEqual(rows, {
      [`스킬 ${SKILL}`]: 'update',
      [`스킬 ${other}`]: 'replace',
      [`Codex CLI 스킬 ${SKILL}`]: 'replace',
    });
    assert.match(
      message,
      new RegExp(
        `^새 버전 1개\\(스킬 ${SKILL}\\)\\. 고쳐져 있거나 따로 있던 2개` +
          `\\(스킬 ${other}, Codex CLI 스킬 ${SKILL}\\)는 백업한 뒤 새 버전으로 바꿨습니다\\. `,
      ),
    );
    assert.equal(text(skill('SKILL.md')), newest);
    assert.equal(text(skill('SKILL.md', SKILL, '.agents')), newest);
    assert.equal(text(skill('SKILL.md', other)), skillFiles(other)['SKILL.md']);
    assert.equal(kept('claude', 'skills', SKILL, 'SKILL.md'), 'an older version\n');
    assert.equal(kept('agents', 'skills', SKILL, 'SKILL.md'), 'my own edit\n');
    assert.equal(kept('claude', 'skills', other, 'SKILL.md'), 'someone else’s\n');
    // A file that is not ours stays where it is.
    assert.equal(kept('claude', 'skills', other, 'extra.md'), 'theirs\n');
    assert.equal(text(skill('extra.md', other)), 'theirs\n');
    assert.deepEqual((await press()).rows, {});
  }));

test('a skill folder of any other name is not even read', () =>
  onPc({}, async ({ pc, paths, skill, text, put, press }) => {
    const mine = skill('SKILL.md', 'my-own');
    const theirs = skill(MANIFEST, 'another-tool');
    put(mine, 'my own skill\n');
    put(theirs, { version: 1, files: {} });
    const looked = [];
    for (const [of, name] of [
      [pc.check, 'readFile'],
      [pc.check, 'listFiles'],
      [pc.files, 'read'],
    ]) {
      const own = of[name];
      of[name] = (path) => (looked.push(path), own(path));
    }
    await press();
    const isOther = (path) => /my-own|another-tool/.test(path);
    assert.ok(looked.length > 0);
    assert.deepEqual(looked.filter(isOther), []);
    assert.deepEqual(paths().filter(isOther), [mine, theirs], 'not even a backup');
    assert.equal(text(mine), 'my own skill\n');
  }));

test('a file of ours that no longer ships goes to the backup, and one that was changed stays (#261)', () =>
  onPc({}, async ({ files, skill, text, put, older, kept, press }) => {
    await press();
    older({ 'scripts/old name.js': 'old\n', 'changed.md': 'old\n', 'late.md': 'old\n' });
    put(skill('changed.md'), 'old, and mine\n');
    put(skill('scripts/mine.js'), 'my own\n');
    // Someone changes this one while the press writes.
    const { write } = files;
    files.write = (path, data) => {
      if (path === skill('SKILL.md')) put(skill('late.md'), 'changed meanwhile\n');
      write(path, data);
    };
    const { status, removed } = await press();
    assert.equal(status, 'done');
    assert.deepEqual(removed, [`~/.claude/skills/${SKILL}/scripts/old name.js`]);
    assert.equal(text(skill('scripts/old name.js')), undefined);
    assert.equal(kept('claude', 'skills', SKILL, 'scripts', 'old name.js'), 'old\n');
    assert.equal(text(skill('changed.md')), 'old, and mine\n');
    assert.equal(text(skill('late.md')), 'changed meanwhile\n');
    assert.equal(text(skill('scripts/mine.js')), 'my own\n');
    // Whoever changed them has them now.
    assert.deepEqual((await press()).rows, {});
  }));

test('a rename that changes only the case removes nothing, nor does a path that leaves the folder', () =>
  onPc({}, async ({ skill, text, older, press }) => {
    await press();
    const newest = skillFiles(SKILL)['SKILL.md'];
    // On Windows the first is the new file itself.
    const stay = ['skill.md', '../other.md', '..\\another.md', 'scripts/../../third.md'];
    older({ 'old.md': 'old\n', ...Object.fromEntries(stay.map((name) => [name, newest])) });
    const { removed } = await press();
    assert.deepEqual(removed, [`~/.claude/skills/${SKILL}/old.md`]);
    for (const name of stay) assert.equal(text(skill(name)), newest, name);
  }));

test('without a backup nothing of a target is written or removed, and the others get theirs', () =>
  onPc({}, async ({ files, rules, settings, skill, text, json, put, older, press }) => {
    await press();
    older({ 'SKILL.md': 'older\n', 'old.md': 'old\n' });
    put(rules, 'mine\n');
    put(settings, { theme: 'dark' });
    const { write } = files;
    files.write = (path, data) => {
      if (/\\backups\\.*(CLAUDE|old)\.md$/.test(path)) throw new Error('disk full');
      write(path, data);
    };
    const { status, message, rows, removed } = await press();
    assert.equal(status, 'failed');
    assert.equal(message, `전체 규칙을(를) 넣지 못했습니다. 스킬 ${SKILL}을(를) 넣지 못했습니다.`);
    assert.deepEqual([rows, removed], [{ 'Claude 설정': 'fill' }, []]);
    assert.equal(json(settings).theme, 'dark');
    assert.equal(text(rules), 'mine\n');
    assert.equal(text(skill('SKILL.md')), 'older\n');
    assert.equal(text(skill('old.md')), 'old\n');

    files.write = write;
    assert.deepEqual((await press()).rows, { '전체 규칙': 'replace', [`스킬 ${SKILL}`]: 'update' });
    assert.equal(text(skill('old.md')), undefined);
  }));

const NEW_NAME = 'app-control';
const OLD_NAME = 'mcp-in-project';
const oldSkill = { 'SKILL.md': 'old\n', 'scripts/add.mjs': 'script\n' };

test('a skill under its former name goes, but for what the user changed or put there (#307)', () =>
  onPc({ codex: true }, async ({ files, paths, skill, text, put, older, kept, press }) => {
    older(oldSkill, OLD_NAME);
    older(oldSkill, OLD_NAME, '.agents');
    put(skill('SKILL.md', OLD_NAME, '.agents'), 'my edit\n');
    put(skill('mine.md', OLD_NAME, '.agents'), 'my file\n');
    const emptied = [];
    files.removeEmptyFolder = (path) =>
      paths().some((it) => it.startsWith(path)) || emptied.push(path);
    const { status, rows } = await press();
    assert.equal(status, 'done');
    assert.equal(rows[`스킬 ${NEW_NAME}`], 'update');
    assert.equal(rows[`Codex CLI 스킬 ${NEW_NAME}`], 'update');
    const at = (root) => paths().filter((path) => path.startsWith(skill('', OLD_NAME, root)));
    assert.deepEqual(at('.claude'), []);
    assert.deepEqual(emptied.slice(0, 2), [skill('scripts', OLD_NAME), skill('', OLD_NAME)]);
    assert.deepEqual(at('.agents'), [
      skill('SKILL.md', OLD_NAME, '.agents'),
      skill('mine.md', OLD_NAME, '.agents'),
    ]);
    assert.equal(text(skill('SKILL.md', OLD_NAME, '.agents')), 'my edit\n');
    assert.equal(kept('claude', 'skills', OLD_NAME, 'scripts', 'add.mjs'), 'script\n');
    assert.equal(kept('agents', 'skills', OLD_NAME, 'mine.md'), 'my file\n');
    for (const root of ['.claude', '.agents'])
      assert.equal(text(skill('SKILL.md', NEW_NAME, root)), skillFiles(NEW_NAME)['SKILL.md']);
    assert.deepEqual((await press()).rows, {});
  }));

test('a former skill is tried again after a backup that failed, and is ours only by its manifest', () =>
  onPc({}, async ({ files, paths, skill, json, put, older, press }) => {
    await press();
    older(oldSkill, OLD_NAME);
    const { write } = files;
    files.write = (path, data) => {
      if (/\\backups\\.*mcp-in-project/.test(path)) throw new Error('disk full');
      write(path, data);
    };
    const at = () => paths().filter((path) => path.startsWith(skill('', OLD_NAME)));
    const all = at();
    assert.equal((await press()).status, 'failed');
    assert.deepEqual(at(), all);
    files.write = write;

    // Each of these is not one that AccountSwitch wrote.
    const manifest = skill(MANIFEST, OLD_NAME);
    const written = json(manifest);
    for (const other of [
      { ...written, version: 2 },
      { version: 1, files: { 'scripts/add.mjs': written.files['scripts/add.mjs'] } },
      { version: 1, files: { ...written.files, '../mine.md': sha256('mine\n') } },
      { version: 1, files: { ...written.files, 'more.md': 'no hash' } },
    ]) {
      put(manifest, other);
      assert.deepEqual((await press()).rows, {}, JSON.stringify(other));
      assert.deepEqual(at(), all);
    }
    put(manifest, written);
    assert.deepEqual((await press()).rows, { [`스킬 ${NEW_NAME}`]: 'update' });
    assert.deepEqual(at(), []);
  }));
