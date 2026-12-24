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

// A switch that stops halfway (SPEC 2.1): both logins must still be there, whole. Everything runs
// in a temporary home with logins in files; the real ones and the macOS keychain are not touched.
const put = (file, value) => writeFileSync(file, JSON.stringify(value));
const get = (file) => JSON.parse(readFileSync(file, 'utf8'));

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-interrupted-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const data = join(root, 'profiles');
  mkdirSync(join(home, '.claude'), { recursive: true });
  /** The app started on this data folder: what it knows is what is saved there. */
  const start = () => {
    const profiles = new AccountProfiles(data, () => false);
    const login = new DefaultLogin({ root: data, home, platform: 'win32' });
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
  return { home, data, id, folder: join(data, id), app, start, signIn, login };
}

/** While `task` runs, files whose replacing `fails(file, nth)` cannot be replaced. */
function failing(fails, task) {
  const { renameSync } = fs;
  let count = 0;
  let failed = false;
  fs.renameSync = (from, to) => {
    if (fails(to, count++)) {
      failed = true;
      throw Object.assign(new Error('EPERM: ' + to), { code: 'EPERM' });
    }
    renameSync(from, to);
  };
  syncBuiltinESMExports();
  try {
    task();
  } finally {
    fs.renameSync = renameSync;
    syncBuiltinESMExports();
  }
  return failed;
}

test('a switch that stops at any write loses neither login', (t) => {
  // The program was ended there, or it went on running after the disk came back.
  for (const ended of [true, false]) {
    let step = 0;
    for (let stopped = true; stopped; step++) {
      const { id, app, start, signIn, login } = fixture(t);
      // Used once before, so the original login's folder holds an older copy of it.
      app.select(id);
      app.select('default');
      signIn('mine', 'mine-2');
      stopped = failing(
        (_file, nth) => nth >= step,
        () => {
          try {
            app.select(id);
          } catch {
            /* What the page would say. */
          }
        },
      );
      const { select, selected } = ended ? start() : app;
      const expected = { default: ['mine', 'mine-2'], [id]: ['p', 'p'] };
      for (const account of selected() === id ? ['default', id] : [id, 'default']) {
        select(account);
        assert.deepEqual(login(), expected[account], `stopped at write ${step}, ended: ${ended}`);
      }
    }
    assert.ok(step > 5, `only ${step} writes`);
  }
});

test('a login that cannot be installed: the choice is the old one again', (t) => {
  const { home, id, folder, app, start, login } = fixture(t);
  // ~/.claude.json is held by another program; the token before it was already replaced.
  const held = join(home, '.claude.json');
  failing(
    (file) => file === held,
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

test('a choice that cannot be saved leaves a login made outside the app in place', (t) => {
  const { data, id, folder, app, start, signIn, login } = fixture(t);
  app.select(id);
  signIn('outside');
  failing(
    (file) => file === join(data, 'profiles.json'),
    () => assert.throws(() => app.select('default'), { code: 'EPERM' }),
  );
  assert.deepEqual(login(), ['outside', 'outside']);
  assert.deepEqual(login(folder), ['p', 'p']);
  assert.equal(app.selected(), id);
  assert.equal(start().selected(), id);
});
