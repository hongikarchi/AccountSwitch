import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountProfiles } from '../src/core/accounts/account-profiles.ts';
import { DefaultLogin } from '../src/core/accounts/default-login.ts';
import { restoreDefaultLogins } from '../src/core/accounts/restore.ts';
import { claudeKeychainService } from '../src/core/accounts/keychain.ts';
import { createHash } from 'node:crypto';

// Everything runs in a temporary home; the real ~/.claude and ~/.codex are never touched.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'accountswitch-default-login-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const data = join(root, 'profiles');
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(join(home, '.codex'), { recursive: true });
  const profiles = new AccountProfiles(data, () => false);
  // Windows layout everywhere, so a macOS test run never touches the real keychain.
  const login = new DefaultLogin({
    root: data,
    home,
    now: () => 7,
    lockWaitMs: 400,
    platform: 'win32',
  });
  const select = (provider, id) =>
    profiles.select(provider, id, (from, to) => login.swap(provider, from, to));
  return { root, home, data, profiles, login, select };
}
const put = (file, value) => writeFileSync(file, JSON.stringify(value));
const get = (file) => JSON.parse(readFileSync(file, 'utf8'));
const claudeLogin = (folder, token, account, extra = {}) => {
  put(join(folder, '.credentials.json'), { claudeAiOauth: { accessToken: token }, ...extra });
  put(join(folder, '.claude.json'), { oauthAccount: { accountUuid: account }, ...extra });
};

/** `file` cannot be replaced, as while another program holds it on Windows; call to let go. */
function hold(t, file) {
  const { renameSync } = fs;
  const held = realpathSync(file);
  fs.renameSync = (from, to) => {
    if (existsSync(to) && realpathSync(to) === held)
      throw Object.assign(new Error('EPERM: ' + to), { code: 'EPERM' });
    renameSync(from, to);
  };
  syncBuiltinESMExports();
  const release = () => {
    fs.renameSync = renameSync;
    syncBuiltinESMExports();
  };
  t.after(release);
  return release;
}

test('Claude: a switch moves only the login, and a refreshed login goes back to its owner', (t) => {
  const { home, data, profiles, select } = fixture(t);
  const credentials = join(home, '.claude', '.credentials.json');
  const account = join(home, '.claude.json');
  put(credentials, { claudeAiOauth: { accessToken: 'mine-1' }, mcpOAuth: { server: 'keep' } });
  put(account, {
    oauthAccount: { accountUuid: 'mine' },
    cachedUsageUtilization: 'mine-usage',
    numStartups: 5,
  });
  const p = profiles.add('claude-cli', 'P');
  const q = profiles.add('claude-cli', 'Q');
  claudeLogin(join(data, p.id), 'p-1', 'p', { projects: 'p-own' });
  claudeLogin(join(data, q.id), 'q-1', 'q');

  select('claude-cli', p.id);
  assert.deepEqual(get(credentials), {
    claudeAiOauth: { accessToken: 'p-1' },
    mcpOAuth: { server: 'keep' },
  });
  // Account caches follow the account: P has none, so none stays behind for it.
  assert.deepEqual(get(account), { oauthAccount: { accountUuid: 'p' }, numStartups: 5 });
  assert.equal(
    get(join(data, 'default-claude-cli', '.claude.json')).cachedUsageUtilization,
    'mine-usage',
  );
  assert.equal(
    get(join(data, 'default-claude-cli', '.credentials.json')).claudeAiOauth.accessToken,
    'mine-1',
  );
  assert.equal(profiles.directory('claude-cli', p.id), undefined);

  // The CLI refreshes the installed login; the refreshed one must go back to P, not the old one.
  put(credentials, { claudeAiOauth: { accessToken: 'p-2' }, mcpOAuth: { server: 'keep' } });
  select('claude-cli', q.id);
  assert.equal(get(credentials).claudeAiOauth.accessToken, 'q-1');
  assert.deepEqual(get(join(data, p.id, '.credentials.json')), {
    claudeAiOauth: { accessToken: 'p-2' },
    projects: 'p-own',
  });
  assert.equal(get(join(data, p.id, '.claude.json')).projects, 'p-own');

  select('claude-cli', 'default');
  assert.deepEqual(get(credentials), {
    claudeAiOauth: { accessToken: 'mine-1' },
    mcpOAuth: { server: 'keep' },
  });
  assert.deepEqual(get(account), {
    oauthAccount: { accountUuid: 'mine' },
    cachedUsageUtilization: 'mine-usage',
    numStartups: 5,
  });
  assert.equal(get(join(data, q.id, '.credentials.json')).claudeAiOauth.accessToken, 'q-1');
  // The login found at the first switch is kept as it was.
  assert.deepEqual(get(join(data, 'original-claude-cli', '.credentials.json')), {
    claudeAiOauth: { accessToken: 'mine-1' },
  });
});

test('Codex: auth.json moves whole; a login changed outside the app is set aside', (t) => {
  const { home, data, profiles, select } = fixture(t);
  const auth = join(home, '.codex', 'auth.json');
  const codex = (token) => ({ tokens: { access_token: token, account_id: 'acct-' + token } });
  put(auth, codex('mine'));
  const p = profiles.add('codex-cli', 'P');
  put(join(data, p.id, 'auth.json'), codex('p'));

  select('codex-cli', p.id);
  assert.deepEqual(get(auth), codex('p'));
  assert.deepEqual(get(join(data, 'default-codex-cli', 'auth.json')), codex('mine'));

  // Signed in to another account in the terminal: P's own login must not be overwritten.
  put(auth, codex('other'));
  select('codex-cli', 'default');
  assert.deepEqual(get(auth), codex('mine'));
  assert.deepEqual(get(join(data, p.id, 'auth.json')), codex('p'));
  assert.deepEqual(get(join(data, 'set-aside-codex-cli-7', 'auth.json')), codex('other'));
});

/** Codex: account_id is the workspace; only the id token says who of its members signed in. */
const member = (user, token = user) => {
  const claims = { chatgpt_account_id: 'workspace', chatgpt_user_id: user };
  const payload = JSON.stringify({ 'https://api.openai.com/auth': claims });
  const id_token = ['e30', Buffer.from(payload).toString('base64url'), 'sig'].join('.');
  return { tokens: { id_token, access_token: token, account_id: 'workspace' } };
};

test('Codex: another member of the same workspace is another account', (t) => {
  const { home, data, profiles, select } = fixture(t);
  const auth = join(home, '.codex', 'auth.json');
  put(auth, member('mine'));
  const p = profiles.add('codex-cli', 'P');
  put(join(data, p.id, 'auth.json'), member('p'));
  select('codex-cli', p.id);

  // Signed in to another member in the terminal: P's own login must not be overwritten.
  put(auth, member('other'));
  select('codex-cli', 'default');
  assert.deepEqual(get(auth), member('mine'));
  assert.deepEqual(get(join(data, p.id, 'auth.json')), member('p'));
  assert.deepEqual(get(join(data, 'set-aside-codex-cli-7', 'auth.json')), member('other'));

  // The same member with renewed tokens goes back to its own folder.
  select('codex-cli', p.id);
  put(auth, member('p', 'p-2'));
  select('codex-cli', 'default');
  assert.deepEqual(get(join(data, p.id, 'auth.json')), member('p', 'p-2'));
});

test('Codex: signed in again in the app as another member of the workspace, the account keeps it', (t) => {
  const { home, data, profiles, login, select } = fixture(t);
  const auth = join(home, '.codex', 'auth.json');
  put(auth, member('mine'));
  const p = profiles.add('codex-cli', 'P');
  put(join(data, p.id, 'auth.json'), member('p'));
  select('codex-cli', p.id);

  put(auth, member('new'));
  login.adopt('codex-cli', profiles.folder('codex-cli', p.id));
  select('codex-cli', 'default');
  assert.deepEqual(get(auth), member('mine'));
  assert.deepEqual(get(join(data, p.id, 'auth.json')), member('new'));
  assert.equal(existsSync(join(data, 'set-aside-codex-cli-7')), false);
});

test('Codex: a login the app made for the account in use stays with that account', (t) => {
  const { home, data, profiles, login, select } = fixture(t);
  const auth = join(home, '.codex', 'auth.json');
  const codex = (token) => ({ tokens: { access_token: token, account_id: 'acct-' + token } });
  put(auth, codex('mine'));
  const p = profiles.add('codex-cli', 'P');
  put(join(data, p.id, 'auth.json'), codex('p'));
  // Before any switch no folder names an owner, and no copy of the login is made.
  login.adopt('codex-cli', profiles.folder('codex-cli', 'default'));
  assert.deepEqual(readdirSync(join(data, 'default-codex-cli')), []);
  select('codex-cli', p.id);

  put(auth, codex('new'));
  login.adopt('codex-cli', profiles.folder('codex-cli', p.id));
  select('codex-cli', 'default');
  assert.deepEqual(get(auth), codex('mine'));
  assert.deepEqual(get(join(data, p.id, 'auth.json')), codex('new'));
  assert.equal(existsSync(join(data, 'set-aside-codex-cli-7')), false);
});

test('a sign-in in the app that cannot be noted whole never mixes two logins', (t) => {
  // The file that cannot be written, and whose login the account has after switching away and back.
  for (const [name, expected] of [
    ['.claude.json', 'old'], // Not noted: set aside, like a login made outside the app.
    ['.credentials.json', 'new'], // The name is noted: the next switch writes the token.
  ]) {
    const { home, data, profiles, login, select } = fixture(t);
    const terminal = () => [
      get(join(home, '.claude', '.credentials.json')).claudeAiOauth.accessToken,
      get(join(home, '.claude.json')).oauthAccount.accountUuid,
    ];
    const signIn = (who) => {
      put(join(home, '.claude', '.credentials.json'), { claudeAiOauth: { accessToken: who } });
      put(join(home, '.claude.json'), { oauthAccount: { accountUuid: who } });
    };
    signIn('mine');
    const p = profiles.add('claude-cli', 'P');
    const folder = join(data, p.id);
    claudeLogin(folder, 'old', 'old');
    select('claude-cli', p.id);

    signIn('new');
    const release = hold(t, join(folder, name));
    assert.throws(() => login.adopt('claude-cli', folder), { code: 'DEFAULT_LOGIN_LOCKED' });
    release();
    select('claude-cli', 'default');
    select('claude-cli', p.id);
    assert.deepEqual(terminal(), [expected, expected], name);
  }
});

test('signed in again in the app, then in the terminal as someone else: the account keeps the first', (t) => {
  const { home, data, profiles, login, select } = fixture(t);
  const credentials = join(home, '.claude', '.credentials.json');
  const signIn = (who) => {
    put(credentials, { claudeAiOauth: { accessToken: who } });
    put(join(home, '.claude.json'), { oauthAccount: { accountUuid: who } });
  };
  signIn('mine');
  const p = profiles.add('claude-cli', 'P');
  claudeLogin(join(data, p.id), 'old', 'old');
  select('claude-cli', p.id);

  signIn('new');
  login.adopt('claude-cli', join(data, p.id));
  signIn('outside');
  select('claude-cli', 'default');
  select('claude-cli', p.id);
  // The token and the name of one login: noting the name alone would bring back the old token.
  assert.equal(get(credentials).claudeAiOauth.accessToken, 'new');
  assert.equal(get(join(home, '.claude.json')).oauthAccount.accountUuid, 'new');
  assert.equal(
    get(join(data, 'set-aside-claude-cli-7', '.credentials.json')).claudeAiOauth.accessToken,
    'outside',
  );
});

test('no switch with a keyring store or an unreadable file', (t) => {
  const { home, data, profiles, login } = fixture(t);
  writeFileSync(join(home, '.codex', 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
  assert.throws(() => login.assertReady('codex-cli'), { code: 'CODEX_KEYRING' });
  writeFileSync(join(home, '.codex', 'config.toml'), 'cli_auth_credentials_store = "file"\n');
  login.assertReady('codex-cli');

  writeFileSync(join(home, '.claude.json'), '{ broken');
  const p = profiles.add('claude-cli', 'P');
  claudeLogin(join(data, p.id), 'p-1', 'p');
  assert.throws(
    () => profiles.select('claude-cli', p.id, (from, to) => login.swap('claude-cli', from, to)),
    { code: 'DEFAULT_LOGIN_UNREADABLE' },
  );
  assert.equal(profiles.selected('claude-cli'), 'default');
  assert.equal(readFileSync(join(home, '.claude.json'), 'utf8'), '{ broken');
  assert.deepEqual(readdirSync(join(home, '.claude')), []);
});

test("a switch holds Claude Code's own locks: waits for a live one, takes over a stale one", async (t) => {
  const { home, login } = fixture(t);
  const locks = [
    join(home, '.claude', '.oauth_refresh.lock'),
    join(home, '.claude.lock'),
    join(home, '.claude.json.lock'),
  ];
  const release = await login.lock('claude-cli');
  assert.deepEqual(locks.map(existsSync), [true, true, true]);
  release();
  assert.deepEqual(locks.map(existsSync), [false, false, false]);

  // Claude Code is refreshing its token: wait, then give up without touching anything.
  mkdirSync(locks[1]);
  await assert.rejects(login.lock('claude-cli'), { code: 'CLI_LOCK_TIMEOUT' });
  assert.deepEqual(locks.map(existsSync), [false, true, false]);
  // Left by a Claude Code that ended while holding it (older than 60 s): taken over.
  const old = new Date(Date.now() - 120_000);
  utimesSync(locks[1], old, old);
  (await login.lock('claude-cli'))();
  assert.deepEqual(locks.map(existsSync), [false, false, false]);

  // Codex takes no lock.
  (await login.lock('codex-cli'))();
  assert.deepEqual(readdirSync(home).sort(), ['.claude', '.codex']);
});

test('uninstalling gives both CLIs their original logins back and keeps the accounts', async (t) => {
  const { home, data, profiles, select } = fixture(t);
  const credentials = join(home, '.claude', '.credentials.json');
  const auth = join(home, '.codex', 'auth.json');
  put(credentials, { claudeAiOauth: { accessToken: 'mine' } });
  put(join(home, '.claude.json'), { oauthAccount: { accountUuid: 'mine' } });
  put(auth, { tokens: { access_token: 'mine', account_id: 'acct-mine' } });
  const p = profiles.add('claude-cli', 'P');
  const q = profiles.add('codex-cli', 'Q');
  claudeLogin(join(data, p.id), 'p-1', 'p');
  put(join(data, q.id, 'auth.json'), { tokens: { access_token: 'q', account_id: 'acct-q' } });
  select('claude-cli', p.id);
  select('codex-cli', q.id);
  // Used (refreshed) since the switch: that login must go back to P.
  put(credentials, { claudeAiOauth: { accessToken: 'p-2' } });

  const result = await restoreDefaultLogins(data, { home, platform: 'win32' });
  assert.deepEqual(result, { restored: ['claude-cli', 'codex-cli'], failed: [] });
  assert.equal(get(credentials).claudeAiOauth.accessToken, 'mine');
  assert.equal(get(auth).tokens.access_token, 'mine');
  assert.equal(get(join(data, p.id, '.credentials.json')).claudeAiOauth.accessToken, 'p-2');
  const after = new AccountProfiles(data, () => false);
  assert.deepEqual(after.list().active, { 'claude-cli': 'default', 'codex-cli': 'default' });
  assert.equal(after.list().profiles.length, 2);
  // Nothing to do the second time, or without any data.
  assert.deepEqual(await restoreDefaultLogins(data, { home, platform: 'win32' }), {
    restored: [],
    failed: [],
  });
  assert.deepEqual(await restoreDefaultLogins(join(data, 'none'), { home, platform: 'win32' }), {
    restored: [],
    failed: [],
  });
});

test('macOS: the Claude login moves between keychain items; other keys and the file stay', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'accountswitch-mac-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const data = join(realpathSync(root), 'profiles');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const items = new Map();
  const keychain = {
    get: (service) => items.get(service),
    set: (service, value) => items.set(service, value),
    delete: (service) => items.delete(service),
  };
  const profiles = new AccountProfiles(data, () => false);
  const login = new DefaultLogin({ root: data, home, platform: 'darwin', keychain, now: () => 7 });
  const select = (id) =>
    profiles.select('claude-cli', id, (from, to) => login.swap('claude-cli', from, to));
  const item = (folder) => JSON.parse(items.get(claudeKeychainService(folder)));

  items.set(
    'Claude Code-credentials',
    JSON.stringify({ claudeAiOauth: { accessToken: 'mine' }, mcpOAuth: { server: 'keep' } }),
  );
  put(join(home, '.claude.json'), { oauthAccount: { accountUuid: 'mine' }, numStartups: 3 });
  const p = profiles.add('claude-cli', 'P');
  const folder = join(data, p.id);
  // What Claude Code writes when it signs in with CLAUDE_CONFIG_DIR=<folder>.
  items.set(claudeKeychainService(folder), JSON.stringify({ claudeAiOauth: { accessToken: 'p' } }));
  put(join(folder, '.claude.json'), { oauthAccount: { accountUuid: 'p' } });
  assert.deepEqual(login.claudeCredentials(folder), { accessToken: 'p' });

  select(p.id);
  assert.deepEqual(item(), { claudeAiOauth: { accessToken: 'p' }, mcpOAuth: { server: 'keep' } });
  assert.deepEqual(get(join(home, '.claude.json')), {
    oauthAccount: { accountUuid: 'p' },
    numStartups: 3,
  });
  assert.deepEqual(item(join(data, 'default-claude-cli')), {
    claudeAiOauth: { accessToken: 'mine' },
  });
  assert.deepEqual(login.claudeCredentials(), { accessToken: 'p' });
  // No .credentials.json anywhere: nothing was written as a file.
  assert.equal(existsSync(join(home, '.claude', '.credentials.json')), false);

  // Refreshed while in use, then back to the original login.
  items.set(
    'Claude Code-credentials',
    JSON.stringify({ claudeAiOauth: { accessToken: 'p-2' }, mcpOAuth: { server: 'keep' } }),
  );
  select('default');
  assert.deepEqual(item(), {
    claudeAiOauth: { accessToken: 'mine' },
    mcpOAuth: { server: 'keep' },
  });
  assert.deepEqual(item(folder), { claudeAiOauth: { accessToken: 'p-2' } });
  assert.equal(get(join(home, '.claude.json')).oauthAccount.accountUuid, 'mine');

  // Signed in again in the app as someone else while in use: the login stays P's.
  select(p.id);
  items.set('Claude Code-credentials', JSON.stringify({ claudeAiOauth: { accessToken: 'new' } }));
  put(join(home, '.claude.json'), { oauthAccount: { accountUuid: 'new' }, numStartups: 3 });
  login.adopt('claude-cli', folder);
  select('default');
  assert.deepEqual(item(folder), { claudeAiOauth: { accessToken: 'new' } });
  assert.equal(get(join(folder, '.claude.json')).oauthAccount.accountUuid, 'new');
});

test('the keychain service name is the one Claude Code derives from CLAUDE_CONFIG_DIR', () => {
  assert.equal(claudeKeychainService(), 'Claude Code-credentials');
  assert.match(claudeKeychainService('/Users/me/profile'), /^Claude Code-credentials-[0-9a-f]{8}$/);
  assert.equal(
    claudeKeychainService('/Users/me/profile'),
    'Claude Code-credentials-' +
      createHash('sha256').update('/Users/me/profile').digest('hex').slice(0, 8),
  );
  // NFC: a decomposed é hashes like the composed one.
  assert.equal(claudeKeychainService('/Users/é'), claudeKeychainService('/Users/é'));
});

test('uninstalling leaves the account in use where the user removed the default login', async (t) => {
  const { home, data, profiles, select } = fixture(t);
  const credentials = join(home, '.claude', '.credentials.json');
  const auth = join(home, '.codex', 'auth.json');
  put(credentials, { claudeAiOauth: { accessToken: 'mine' } });
  put(join(home, '.claude.json'), { oauthAccount: { accountUuid: 'mine' } });
  put(auth, { tokens: { access_token: 'mine', account_id: 'acct-mine' } });
  const p = profiles.add('claude-cli', 'P');
  const q = profiles.add('codex-cli', 'Q');
  claudeLogin(join(data, p.id), 'p-1', 'p');
  put(join(data, q.id, 'auth.json'), { tokens: { access_token: 'q', account_id: 'acct-q' } });
  select('claude-cli', p.id);
  select('codex-cli', q.id);
  profiles.remove('claude-cli', 'default');
  const result = await restoreDefaultLogins(data, { home, platform: 'win32' });
  assert.deepEqual(result, { restored: ['codex-cli'], failed: [] });
  assert.equal(get(credentials).claudeAiOauth.accessToken, 'p-1');
  assert.equal(get(auth).tokens.access_token, 'mine');
  const after = new AccountProfiles(data, () => false);
  assert.deepEqual(after.list().active, { 'claude-cli': p.id, 'codex-cli': 'default' });
});
