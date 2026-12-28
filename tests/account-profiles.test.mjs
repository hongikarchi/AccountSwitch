// The list of accounts and their folders (SPEC 2.1), asked of a whole engine on a scratch computer
// with invented accounts (helpers/accounts.mjs).
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { CLAUDE, CODEX, computer, get, put } from './helpers/accounts.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

const NOT_FOUND = ['PROFILE_NOT_FOUND', 404];
const INVALID = ['INVALID_INPUT', 400];
const listFile = (pc) => join(pc.profiles, 'profiles.json');
const remove = (provider, id) => ['/remove', { provider, id, deleteLocalData: true }];
/** A sign-in that goes on until it is cancelled, so that its service is busy. */
const waits = { claude: 'setInterval(() => {}, 1000);', codex: 'setInterval(() => {}, 1000);' };
const linkTo = (target, link) =>
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

test('the list persists, the services stay separate and a switch moves the login', async (t) => {
  const pc = await computer(t);
  const a = await pc.add(CODEX, ' Personal ');
  const b = await pc.add(CLAUDE, 'Claude');
  pc.signIn(CODEX, 'mine');
  pc.signIn(CODEX, 'a', a);
  for (const id of [b, '../outside', '', 'Default'])
    await pc.refused('/select', { provider: CODEX, id }, ...NOT_FOUND);

  pc.cli(waits);
  await pc.ok('/login', { provider: CODEX, id: a });
  await pc.refused('/select', { provider: CODEX, id: a }, 'PROFILE_LOGIN_IN_PROGRESS');
  for (const [path, data] of [
    remove(CODEX, a),
    ['/login', { provider: CODEX, id: a }],
    ['/logout', { provider: CODEX, id: a }],
    ['/login-command', { provider: CODEX, id: a }],
  ])
    await pc.refused(path, data, 'PROFILE_IN_USE');
  assert.equal(pc.login(CODEX), 'mine');
  assert.deepEqual(pc.names(), [a, b, 'profiles.json'].sort());
  await pc.ok('/login/cancel', { provider: CODEX });
  assert.equal((await pc.signedIn(CODEX)).state, 'cancelled');

  const answer = await pc.select(CODEX, a);
  assert.deepEqual(answer, {
    version: 2,
    profiles: [
      { id: a, provider: CODEX, label: 'Personal' },
      { id: b, provider: CLAUDE, label: 'Claude' },
    ],
    active: { [CLAUDE]: 'default', [CODEX]: a },
  });
  const text = JSON.stringify(answer);
  assert.equal(readFileSync(listFile(pc), 'utf8'), text);
  // The active login is the default one; the original one rests in its own folder.
  assert.equal(pc.login(CODEX, 'default-codex-cli'), 'mine');
  // The same once more: nothing is moved.
  pc.plan({});
  assert.deepEqual(await pc.select(CODEX, a), answer);
  assert.deepEqual(pc.planned(), []);
  await pc.restart();
  assert.equal(JSON.stringify(await pc.ok('')), text);
});

test('a list of an earlier version: its choice was never the login of the terminal', async (t) => {
  const id = '11111111-1111-4111-8111-111111111111';
  const pc = await computer(t, {
    prepare: ({ profiles }) => {
      mkdirSync(join(profiles, id), { recursive: true });
      put(join(profiles, 'profiles.json'), {
        profiles: [{ label: 'A', provider: CLAUDE, id }],
        pending: { [CLAUDE]: null, [CODEX]: id },
        active: { [CLAUDE]: id, [CODEX]: 'default' },
        version: 1,
      });
    },
  });
  const expected = {
    version: 2,
    profiles: [{ id, provider: CLAUDE, label: 'A' }],
    active: { [CLAUDE]: 'default', [CODEX]: 'default' },
  };
  assert.deepEqual(await pc.ok(''), expected);
  assert.deepEqual(get(listFile(pc)), expected);
});

test('only an account that is signed out and not in use is removed, with its folder', async (t) => {
  const pc = await computer(t);
  const row = await pc.add(CODEX, 'Remove');
  const keep = await pc.add(CLAUDE, 'Keep');
  const folder = pc.folder(row);
  mkdirSync(join(folder, 'history'));
  writeFileSync(join(folder, 'history', 'invented.txt'), 'test');
  pc.signIn(CODEX, 'mine');
  pc.signIn(CODEX, 'row', row);
  await pc.refused(...remove(CODEX, row), 'PROFILE_LOGOUT_REQUIRED');
  await pc.select(CODEX, row);
  await pc.refused(...remove(CODEX, row), 'PROFILE_ACTIVE');
  await pc.select(CODEX, 'default');
  await pc.refused(...remove(CODEX, 'default'), 'PROFILE_ACTIVE');
  // Whether it is signed out is the CLI's to say, and one that says nothing did not say so.
  pc.cli({ status: { signedIn: 'x'.repeat(70_000) } });
  await pc.refused(...remove(CODEX, row), 'PROFILE_LOGOUT_REQUIRED');

  pc.cli({ status: { signedIn: false } });
  await pc.refused(...remove(CODEX, keep), ...NOT_FOUND);
  for (const more of [{ deleteLocalData: false }, { id: 'x' }, { more: 1 }]) {
    const [path, data] = remove(CODEX, row);
    await pc.refused(path, { ...data, ...more }, ...INVALID);
  }
  assert.equal(existsSync(folder), true);
  await pc.ok(...remove(CODEX, row));
  assert.equal(existsSync(folder), false);
  await pc.restart();
  const list = await pc.ok('');
  assert.equal(list.active[CODEX], 'default');
  assert.deepEqual(
    list.profiles.map((it) => it.id),
    [keep],
  );
  assert.equal(existsSync(pc.folder(keep)), true);
});

test('a folder with a link in it is not removed, and nothing in it either', async (t) => {
  const pc = await computer(t);
  pc.cli({ status: { signedIn: false } });
  const id = await pc.add(CODEX, 'Nested');
  const outside = join(pc.root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), 'untouched');
  writeFileSync(join(pc.folder(id), 'a.txt'), 'first');
  mkdirSync(join(pc.folder(id), 'nested'));
  linkTo(outside, join(pc.folder(id), 'nested', 'link'));
  await pc.refused(...remove(CODEX, id), 'PROFILE_PATH_INVALID');
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'untouched');
  assert.equal(existsSync(join(pc.folder(id), 'a.txt')), true);
  assert.equal((await pc.ok('')).profiles.length, 1);
});

test('an account folder that leads elsewhere is not used, nor a list that is not one', async (t) => {
  const pc = await computer(t);
  const id = await pc.add(CODEX, 'Test');
  const folder = pc.folder(id);
  renameSync(folder, folder + '-original');
  const outside = join(pc.root, 'outside');
  mkdirSync(outside);
  linkTo(outside, folder);
  for (const [path, data] of [
    ['/select', { provider: CODEX, id }],
    remove(CODEX, id),
    ['/login', { provider: CODEX, id }],
  ])
    await pc.refused(path, data, 'PROFILE_PATH_INVALID');
  assert.deepEqual(pc.names(outside), []);

  await pc.app.close();
  const good = readFileSync(listFile(pc), 'utf8');
  const list = JSON.parse(good);
  const [row] = list.profiles;
  for (const wrong of [
    '{}',
    '{ broken',
    { ...list, version: 3 },
    { ...list, more: 1 },
    { ...list, profiles: [row, row] },
    { ...list, profiles: [{ ...row, id: 'x' }] },
    { ...list, profiles: [{ ...row, label: ' ' }] },
    { ...list, active: { ...list.active, [CLAUDE]: id } },
    { ...list, order: { [CLAUDE]: 'default' } },
    { ...list, removedDefaults: { [CLAUDE]: false } },
  ]) {
    const text = typeof wrong === 'string' ? wrong : JSON.stringify(wrong);
    writeFileSync(listFile(pc), text);
    // The accounts are never replaced by an empty list: the engine does not start.
    await assert.rejects(
      pc.start(),
      /ended with 1 before its line: [^]*\n계정 목록 파일.*\s*$/,
      text,
    );
    assert.equal(readFileSync(listFile(pc), 'utf8'), text);
  }
  writeFileSync(listFile(pc), good);
  await pc.start();
});

test('accounts can be renamed, including the existing CLI login, even while busy', async (t) => {
  const pc = await computer(t);
  pc.cli(waits);
  const work = await pc.add(CLAUDE, 'Claude 2');
  await pc.ok('/login', { provider: CLAUDE, id: work });
  const rename = (provider, id, label) => ['/rename', { provider, id, label }];
  // Renaming changes only the shown name; it never touches logins or running work.
  assert.equal(
    (await pc.ok(...rename(CLAUDE, work, ' 회사 Claude '))).profiles[0].label,
    '회사 Claude',
  );
  const named = await pc.ok(...rename(CLAUDE, 'default', '개인 Claude'));
  assert.deepEqual(named.defaultLabels, { [CLAUDE]: '개인 Claude' });
  assert.equal((await pc.signingIn(CLAUDE)).state, 'running');
  await pc.restart();
  const list = await pc.ok('');
  assert.deepEqual(list.defaultLabels, { [CLAUDE]: '개인 Claude' });
  assert.equal(list.profiles[0].label, '회사 Claude');
  // An empty name gives the default login its standard name back; an account needs a name.
  assert.deepEqual((await pc.ok(...rename(CLAUDE, 'default', ' '))).defaultLabels, {});
  await pc.refused(...rename(CLAUDE, work, '  '), ...INVALID);
  await pc.refused(...rename(CODEX, work, 'x'), ...NOT_FOUND);
  // A name has 80 of what JavaScript counts: an emoji is two.
  await pc.refused(...rename(CLAUDE, 'default', 'x'.repeat(81)), ...INVALID);
  await pc.refused(...rename(CLAUDE, work, '🙂'.repeat(41)), ...INVALID);
  await pc.ok(...rename(CLAUDE, work, '🙂'.repeat(40)));
});

test('accounts keep the order they were given; a removed one leaves it', async (t) => {
  const pc = await computer(t);
  pc.cli({ status: { signedIn: false } });
  const a = await pc.add(CLAUDE, 'A');
  const b = await pc.add(CLAUDE, 'B');
  const other = await pc.add(CODEX, 'Other');
  await pc.ok('/order', { provider: CLAUDE, ids: [b, 'default', a] });
  for (const ids of [
    [b, a],
    [b, 'default', a, a],
    [b, 'default', other],
    [b, 'default', 1],
  ])
    await pc.refused('/order', { provider: CLAUDE, ids }, ...INVALID);
  await pc.restart();
  assert.deepEqual((await pc.ok('')).order, { [CLAUDE]: [b, 'default', a] });
  assert.deepEqual((await pc.ok(...remove(CLAUDE, b))).order, { [CLAUDE]: ['default', a] });
});

test('a default login that is not in use can be removed, and it stays gone (0.3.1)', async (t) => {
  const pc = await computer(t);
  const a = await pc.add(CLAUDE, 'A');
  const b = await pc.add(CODEX, 'B');
  pc.signIn(CLAUDE, 'mine');
  pc.signIn(CLAUDE, 'a', a);
  await pc.ok('/rename', { provider: CLAUDE, id: 'default', label: '옛 계정' });
  await pc.ok('/order', { provider: CLAUDE, ids: [a, 'default'] });
  // In use: refused, and nothing changes.
  await pc.refused(...remove(CLAUDE, 'default'), 'PROFILE_ACTIVE');
  await pc.select(CLAUDE, a);
  const folder = pc.folder('default-claude-cli');
  assert.ok(statSync(folder).isDirectory());
  pc.cli({ status: { signedIn: false } });
  await pc.ok(...remove(CLAUDE, 'default'));
  assert.equal(existsSync(folder), false);

  await pc.restart();
  const list = await pc.ok('');
  assert.deepEqual(list.removedDefaults, { [CLAUDE]: true });
  assert.deepEqual(list.defaultLabels, {});
  assert.deepEqual(list.order, { [CLAUDE]: [a] });
  const { rows } = await pc.usage();
  assert.deepEqual(
    rows.map((row) => [row.provider, row.id]),
    [
      [CLAUDE, a],
      [CODEX, 'default'],
      [CODEX, b],
    ],
  );
  for (const [path, data] of [
    ['/select', { provider: CLAUDE, id: 'default' }],
    ['/login', { provider: CLAUDE, id: 'default' }],
    ['/rename', { provider: CLAUDE, id: 'default', label: 'x' }],
    remove(CLAUDE, 'default'),
  ])
    await pc.refused(path, data, ...NOT_FOUND);
  assert.equal(existsSync(folder), false, 'no call made the folder again');
  await pc.refused('/order', { provider: CLAUDE, ids: ['default', a] }, ...INVALID);
  await pc.ok('/order', { provider: CLAUDE, ids: [a] });
});

test('there are 30 accounts at most, and a folder that is gone is made again', async (t) => {
  const pc = await computer(t);
  for (const label of [' ', '', 'x'.repeat(81), 5])
    await pc.refused('', { provider: CLAUDE, label }, ...INVALID);
  const ids = [];
  for (let count = 0; count < 30; count++)
    ids.push(await pc.add(count % 2 ? CLAUDE : CODEX, `${count}`));
  await pc.refused('', { provider: CLAUDE, label: 'x' }, 'PROFILE_LIMIT');
  assert.equal(pc.names().length, 31);
  rmSync(pc.folder(ids[1]), { recursive: true });
  await pc.ok('/login-command', { provider: CLAUDE, id: ids[1] });
  assert.deepEqual(pc.names(pc.folder(ids[1])), []);
});
