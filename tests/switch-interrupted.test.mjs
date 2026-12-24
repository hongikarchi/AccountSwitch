import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountProfiles } from '../src/core/accounts/account-profiles.ts';
import { DefaultLogin } from '../src/core/accounts/default-login.ts';
import { claudeKeychainService } from '../src/core/accounts/keychain.ts';

// A switch that fails or stops halfway (SPEC 2.1): both logins must still be there, whole. Everything runs
// in a temporary home, with logins in files or a stand-in for the macOS keychain.
const put = (file, value) => writeFileSync(file, JSON.stringify(value));
const get = (file) => JSON.parse(readFileSync(file, 'utf8'));

function fixture(t, options = { platform: 'win32' }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-interrupted-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const data = join(root, 'profiles');
  mkdirSync(join(home, '.claude'), { recursive: true });
  /** The app started on this data folder: what it knows is what is saved there. */
  const start = () => {
    const profiles = new AccountProfiles(data, () => false);
    const login = new DefaultLogin({ root: data, home, ...options });
    const select = (id) =>
      profiles.select('claude-cli', id, (from, to) => login.swap('claude-cli', from, to));
    return { profiles, select, selected: () => profiles.selected('claude-cli') };
  };
  /** Sign in as `account` in the terminal, or in an account folder. */
  const signIn = (account, token = account, folder = undefined) => {
    put(join(folder ?? join(home, '.claude'), '.credentials.json'), {
      claudeAiOauth: { accessToken: token },
    });
    put(join(folder ?? home, '.claude.json'), { oauthAccount: { accountUuid: account } });
  };
  /** The account and token in the terminal, or in an account folder. */
  const login = (folder) => [
    get(join(folder ?? home, '.claude.json')).oauthAccount.accountUuid,
    get(join(folder ?? join(home, '.claude'), '.credentials.json')).claudeAiOauth.accessToken,
  ];
  const app = start();
  signIn('mine');
  const { id } = app.profiles.add('claude-cli', 'P');
  signIn('p', 'p', join(data, id));
  const terminal = {
    '.credentials.json': join(home, '.claude', '.credentials.json'),
    '.claude.json': join(home, '.claude.json'),
  };
  return { data, id, folder: join(data, id), app, start, signIn, login, terminal };
}

/** While `task` runs, a file for which `fails(file, nth)` is true cannot be replaced; how many were tried. */
function failing(fails, task) {
  const { renameSync } = fs;
  let count = 0;
  fs.renameSync = (from, to) => {
    if (fails(to, count++)) throw Object.assign(new Error('EPERM: ' + to), { code: 'EPERM' });
    renameSync(from, to);
  };
  syncBuiltinESMExports();
  try {
    task();
  } finally {
    fs.renameSync = renameSync;
    syncBuiltinESMExports();
  }
  return count;
}

test('whichever writes of a switch fail, neither login is lost', (t) => {
  // Every set of failed writes there can be: a stop (nothing is written from there on), a file held
  // by another program, and one that is held only when the login is put back.
  const sets = [[]];
  let runs = 0;
  for (const failed of sets) {
    // The program was ended there, or it goes on running.
    for (const ended of [true, false]) {
      const { id, app, start, signIn, login } = fixture(t);
      // Used once before, so the original login's folder holds an older copy of it.
      app.select(id);
      app.select('default');
      signIn('mine', 'mine-2');
      const tried = failing(
        (_file, nth) => failed.includes(nth),
        () => {
          if (failed.length) assert.throws(() => app.select(id));
          else app.select(id);
        },
      );
      if (ended) for (let k = (failed.at(-1) ?? -1) + 1; k < tried; k++) sets.push([...failed, k]);
      const { select, selected } = ended ? start() : app;
      const expected = { default: ['mine', 'mine-2'], [id]: ['p', 'p'] };
      for (const account of selected() === id ? ['default', id] : [id, 'default']) {
        select(account);
        assert.deepEqual(login(), expected[account], `failed: ${failed}, ended: ${ended}`);
      }
      runs++;
    }
  }
  assert.ok(runs >= 18, `only ${runs} runs`);
});

for (const held of ['.credentials.json', '.claude.json'])
  test(`a login that cannot be installed while ${held} is held: the choice is the old one again`, (t) => {
    const { id, folder, app, start, login, terminal } = fixture(t);
    failing(
      (file) => file === terminal[held],
      () => assert.throws(() => app.select(id), { code: 'DEFAULT_LOGIN_LOCKED' }),
    );
    assert.deepEqual(login(), ['mine', 'mine']);
    assert.deepEqual(login(folder), ['p', 'p']);
    assert.equal(app.selected(), 'default');
    assert.equal(start().selected(), 'default');
    app.select(id);
    assert.deepEqual(login(), ['p', 'p']);
    assert.equal(start().selected(), id);
  });

test('macOS: a keychain write that timed out but was done is put back, and so is the choice', (t) => {
  const items = new Map();
  let late = false;
  const keychain = {
    get: (service) => items.get(service),
    delete: (service) => items.delete(service),
    set(service, value) {
      items.set(service, value);
      if (!late || service !== 'Claude Code-credentials') return;
      late = false;
      throw new Error('KEYCHAIN_UNAVAILABLE');
    },
  };
  const { id, folder, app } = fixture(t, { platform: 'darwin', keychain });
  const item = (name) => JSON.stringify({ claudeAiOauth: { accessToken: name } });
  items.set('Claude Code-credentials', item('mine'));
  items.set(claudeKeychainService(folder), item('p'));
  late = true;
  assert.throws(() => app.select(id), /KEYCHAIN_UNAVAILABLE/);
  assert.equal(items.get('Claude Code-credentials'), item('mine'));
  assert.equal(app.selected(), 'default');
});

test('a choice that cannot be saved moves nothing, whatever else is held', (t) => {
  // The terminal's login is the account's own, or one made outside the app.
  for (const account of ['p', 'outside']) {
    const { data, id, folder, app, start, signIn, login, terminal } = fixture(t);
    app.select(id);
    signIn(account);
    const held = [join(data, 'profiles.json'), terminal['.credentials.json']];
    failing(
      (file) => held.includes(file),
      // What the user is told is the first failure.
      () => assert.throws(() => app.select('default'), /profiles\.json/),
    );
    assert.deepEqual(login(), [account, account]);
    assert.deepEqual(login(folder), ['p', 'p']);
    assert.equal(app.selected(), id);
    assert.equal(start().selected(), id);
  }
});
