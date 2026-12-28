// What a switch moves (SPEC 2.2), asked of a whole engine on a scratch computer with invented logins
// (helpers/accounts.mjs). A switch that stops halfway is in switch-interrupted.test.mjs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE, CODEX, codexLogin, computer, get, put, until } from './helpers/accounts.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

const claudeLogin = (pc, id, token, account, extra = {}) => {
  const { credentials, config } = pc.files(pc.folder(id));
  put(credentials, { claudeAiOauth: { accessToken: token }, ...extra });
  put(config, { oauthAccount: { accountUuid: account }, ...extra });
};

test('Claude: a switch moves only the login, and a refreshed login goes back to its owner', async (t) => {
  const pc = await computer(t);
  const { credentials, config } = pc.files();
  put(credentials, { claudeAiOauth: { accessToken: 'mine-1' }, mcpOAuth: { server: 'keep' } });
  put(config, {
    oauthAccount: { accountUuid: 'mine' },
    cachedUsageUtilization: 'mine-usage',
    numStartups: 5,
  });
  const p = await pc.add(CLAUDE, 'P');
  const q = await pc.add(CLAUDE, 'Q');
  claudeLogin(pc, p, 'p-1', 'p', { projects: 'p-own' });
  claudeLogin(pc, q, 'q-1', 'q');

  await pc.select(CLAUDE, p);
  assert.deepEqual(get(credentials), {
    claudeAiOauth: { accessToken: 'p-1' },
    mcpOAuth: { server: 'keep' },
  });
  // Account caches follow the account: P has none, so none stays behind for it.
  assert.deepEqual(get(config), { oauthAccount: { accountUuid: 'p' }, numStartups: 5 });
  const own = pc.files(pc.folder('default-claude-cli'));
  assert.equal(get(own.config).cachedUsageUtilization, 'mine-usage');
  assert.equal(get(own.credentials).claudeAiOauth.accessToken, 'mine-1');

  // The CLI refreshes the installed login; the refreshed one must go back to P, not the old one.
  put(credentials, { claudeAiOauth: { accessToken: 'p-2' }, mcpOAuth: { server: 'keep' } });
  await pc.select(CLAUDE, q);
  assert.equal(get(credentials).claudeAiOauth.accessToken, 'q-1');
  assert.deepEqual(get(pc.files(pc.folder(p)).credentials), {
    claudeAiOauth: { accessToken: 'p-2' },
    projects: 'p-own',
  });
  assert.equal(get(pc.files(pc.folder(p)).config).projects, 'p-own');

  await pc.select(CLAUDE, 'default');
  assert.deepEqual(get(credentials), {
    claudeAiOauth: { accessToken: 'mine-1' },
    mcpOAuth: { server: 'keep' },
  });
  assert.deepEqual(get(config), {
    oauthAccount: { accountUuid: 'mine' },
    cachedUsageUtilization: 'mine-usage',
    numStartups: 5,
  });
  assert.equal(pc.login(CLAUDE, q)[0], 'q-1');
  // The login found at the first switch is kept as it was.
  assert.deepEqual(get(pc.files(pc.folder('original-claude-cli')).credentials), {
    claudeAiOauth: { accessToken: 'mine-1' },
  });
});

test('Codex: auth.json moves whole; a login changed outside the app is set aside', async (t) => {
  const pc = await computer(t);
  const { auth } = pc.files();
  const codex = (token) => ({ tokens: { access_token: token, account_id: 'acct-' + token }, x: 1 });
  put(auth, codex('mine'));
  const p = await pc.add(CODEX, 'P');
  put(pc.files(pc.folder(p)).auth, codex('p'));

  await pc.select(CODEX, p);
  assert.deepEqual(get(auth), codex('p'));
  assert.deepEqual(get(pc.files(pc.folder('default-codex-cli')).auth), codex('mine'));

  // Signed in to another account in the terminal: P's own login must not be overwritten.
  put(auth, codex('other'));
  await pc.select(CODEX, 'default');
  assert.deepEqual(get(auth), codex('mine'));
  assert.deepEqual(get(pc.files(pc.folder(p)).auth), codex('p'));
  assert.deepEqual(pc.aside(CODEX), ['other']);
});

/** Codex: account_id is the workspace; only the id token says who of its members signed in. */
const member = (user, token = user) => {
  const { tokens } = codexLogin(user, { user, workspace: 'workspace' });
  return { tokens: { ...tokens, access_token: token } };
};

test('Codex: another member of the same workspace is another account', async (t) => {
  const pc = await computer(t);
  const { auth } = pc.files();
  put(auth, member('mine'));
  const p = await pc.add(CODEX, 'P');
  const own = pc.files(pc.folder(p)).auth;
  put(own, member('p'));
  await pc.select(CODEX, p);

  // Signed in to another member in the terminal: P's own login must not be overwritten.
  put(auth, member('other'));
  await pc.select(CODEX, 'default');
  assert.deepEqual(get(auth), member('mine'));
  assert.deepEqual(get(own), member('p'));
  assert.deepEqual(pc.aside(CODEX), ['other']);

  // The same member with renewed tokens goes back to its own folder.
  await pc.select(CODEX, p);
  put(auth, member('p', 'p-2'));
  await pc.select(CODEX, 'default');
  assert.deepEqual(get(own), member('p', 'p-2'));
  assert.equal(pc.aside(CODEX).length, 1);
});

test('Codex: signed in again in the app as another member of the workspace, the account keeps it', async (t) => {
  const pc = await computer(t);
  const { auth } = pc.files();
  put(auth, member('mine'));
  const p = await pc.add(CODEX, 'P');
  put(pc.files(pc.folder(p)).auth, member('p'));
  await pc.select(CODEX, p);

  pc.cli({ codex: `signIn(${JSON.stringify(member('new'))});` });
  assert.equal(await pc.signInAgain(CODEX, p), 'succeeded');
  assert.deepEqual(get(auth), member('new'));
  await pc.select(CODEX, 'default');
  assert.deepEqual(get(auth), member('mine'));
  assert.deepEqual(get(pc.files(pc.folder(p)).auth), member('new'));
  assert.deepEqual(pc.aside(CODEX), []);
});

test('Codex: a login the app made for the account in use stays with that account', async (t) => {
  const pc = await computer(t);
  pc.signIn(CODEX, 'mine');
  const p = await pc.add(CODEX, 'P');
  pc.signIn(CODEX, 'p', p);
  // Before any switch no folder names an owner, and no copy of the login is made.
  assert.equal(await pc.signInAgain(CODEX, 'default'), 'succeeded');
  assert.deepEqual(pc.names(pc.folder('default-codex-cli')), []);
  assert.equal(pc.login(CODEX), 'new');
  await pc.select(CODEX, p);

  pc.cli({ codex: `signIn('newer');` });
  assert.equal(await pc.signInAgain(CODEX, p), 'succeeded');
  await pc.select(CODEX, 'default');
  assert.equal(pc.login(CODEX), 'new');
  assert.equal(pc.login(CODEX, p), 'newer');
  assert.deepEqual(pc.aside(CODEX), []);
});

test('signed in again in the app, then in the terminal as someone else: the account keeps the first', async (t) => {
  const pc = await computer(t);
  pc.signIn(CLAUDE, 'mine');
  const p = await pc.add(CLAUDE, 'P');
  pc.signIn(CLAUDE, 'old', p);
  await pc.select(CLAUDE, p);

  assert.equal(await pc.signInAgain(CLAUDE, p), 'succeeded');
  pc.signIn(CLAUDE, 'outside');
  await pc.select(CLAUDE, 'default');
  await pc.select(CLAUDE, p);
  // The token and the name of one login: noting the name alone would bring back the old token.
  assert.deepEqual(pc.login(CLAUDE), ['new', 'new']);
  assert.deepEqual(pc.aside(CLAUDE), [['outside', 'outside']]);
});

test('no switch with a keyring store or an unreadable file', async (t) => {
  const pc = await computer(t);
  const toml = join(pc.home, '.codex', 'config.toml');
  pc.signIn(CODEX, 'mine');
  const q = await pc.add(CODEX, 'Q');
  pc.signIn(CODEX, 'q', q);
  for (const line of [
    'cli_auth_credentials_store = "keyring"',
    "model = 'invented'\r\n  cli_auth_credentials_store='auto' # as I like it",
  ]) {
    writeFileSync(toml, line + '\n');
    await pc.refused('/select', { provider: CODEX, id: q }, 'CODEX_KEYRING');
    assert.equal(pc.login(CODEX), 'mine');
  }
  writeFileSync(
    toml,
    '# cli_auth_credentials_store = "keyring"\ncli_auth_credentials_store = "file"',
  );
  await pc.select(CODEX, q);

  const { config, credentials } = pc.files();
  const p = await pc.add(CLAUDE, 'P');
  claudeLogin(pc, p, 'p-1', 'p');
  // Broken, no object, and larger than any such file.
  const wrong = ['{ broken', '[]', `{"a":"${'x'.repeat(16 * 1024 * 1024)}"}`];
  // The Rust engine reads 127 levels: what is deeper it must not write over either.
  if (engine === 'rust') wrong.push(`{"a":${'['.repeat(200)}${']'.repeat(200)}}`);
  for (const text of wrong) {
    writeFileSync(config, text);
    await pc.refused('/select', { provider: CLAUDE, id: p }, 'DEFAULT_LOGIN_UNREADABLE');
    assert.equal((await pc.ok('')).active[CLAUDE], 'default');
    assert.equal(readFileSync(config, 'utf8'), text);
    assert.equal(existsSync(credentials), false);
  }
});

test("a switch holds Claude Code's own locks: waits for a live one, takes over a stale one", async (t) => {
  const pc = await computer(t);
  const locks = ['.claude/.oauth_refresh.lock', '.claude.lock', '.claude.json.lock'].map((name) =>
    join(pc.home, name),
  );
  const are = (...expected) => assert.deepEqual(locks.map(existsSync), expected);
  pc.signIn(CLAUDE, 'mine');
  const p = await pc.add(CLAUDE, 'P');
  pc.signIn(CLAUDE, 'p', p);

  // Claude Code writes its settings: the switch has the other two and waits for the third.
  mkdirSync(locks[2]);
  const switching = pc.select(CLAUDE, p);
  await until(() => existsSync(locks[1]));
  are(true, true, true);
  assert.deepEqual(pc.login(CLAUDE), ['mine', 'mine']);
  rmdirSync(locks[2]);
  await switching;
  assert.deepEqual(pc.login(CLAUDE), ['p', 'p']);
  are(false, false, false);

  // Left by a Claude Code that ended while holding it (older than 60 s): taken over.
  mkdirSync(locks[1]);
  const old = new Date(Date.now() - 120_000);
  utimesSync(locks[1], old, old);
  await pc.select(CLAUDE, 'default');
  are(false, false, false);

  // Claude Code is refreshing its token: wait, then give up without touching anything.
  mkdirSync(locks[1]);
  const began = Date.now();
  const refused = pc.refused('/select', { provider: CLAUDE, id: p }, 'CLI_LOCK_TIMEOUT');
  // Codex has no such locks, and its switch does not wait for that of Claude Code.
  pc.signIn(CODEX, 'mine');
  const q = await pc.add(CODEX, 'Q');
  pc.signIn(CODEX, 'q', q);
  await pc.select(CODEX, q);
  assert.ok(Date.now() - began < 8_000);
  await refused;
  assert.ok(Date.now() - began >= 9_000);
  are(false, true, false);
  assert.deepEqual(pc.login(CLAUDE), ['mine', 'mine']);
  assert.deepEqual(pc.login(CLAUDE, p), ['p', 'p']);
});

/** Both services with an account in use, P and Q, beside the logins of before. */
async function switched(t) {
  const pc = await computer(t);
  const ids = [];
  for (const [provider, name] of [
    [CLAUDE, 'p'],
    [CODEX, 'q'],
  ]) {
    pc.signIn(provider, 'mine');
    const id = await pc.add(provider, name);
    pc.signIn(provider, name, id);
    await pc.select(provider, id);
    ids.push(id);
  }
  return [pc, ...ids];
}

test('uninstalling gives both CLIs their original logins back and keeps the accounts', async (t) => {
  const [pc, p, q] = await switched(t);
  // Used (refreshed) since the switch: that login must go back to P.
  put(pc.files().credentials, { claudeAiOauth: { accessToken: 'p-2' } });

  assert.equal(await pc.uninstall(), 'AccountSwitch restored: claude-cli, codex-cli');
  assert.deepEqual(pc.login(CLAUDE), ['mine', 'mine']);
  assert.equal(pc.login(CODEX), 'mine');
  assert.deepEqual(pc.login(CLAUDE, p), ['p-2', 'p']);
  assert.equal(pc.login(CODEX, q), 'q');
  // Nothing to do the second time.
  assert.equal(await pc.uninstall(), 'AccountSwitch restored: none');
  await pc.start();
  const list = await pc.ok('');
  assert.deepEqual(list.active, { [CLAUDE]: 'default', [CODEX]: 'default' });
  assert.equal(list.profiles.length, 2);
});

test('uninstalling leaves the account in use where the user removed the default login', async (t) => {
  const [pc, p] = await switched(t);
  pc.cli({ status: { signedIn: false } });
  await pc.ok('/remove', { provider: CLAUDE, id: 'default', deleteLocalData: true });
  assert.equal(await pc.uninstall(), 'AccountSwitch restored: codex-cli');
  assert.deepEqual(pc.login(CLAUDE), ['p', 'p']);
  assert.equal(pc.login(CODEX), 'mine');
  await pc.start();
  assert.deepEqual((await pc.ok('')).active, { [CLAUDE]: p, [CODEX]: 'default' });
});

test('uninstalling without an account, and with one service that fails', async (t) => {
  const none = await computer(t);
  assert.equal(await none.uninstall(), 'AccountSwitch restored: none');

  const [pc, p] = await switched(t);
  writeFileSync(pc.files().config, '{ broken');
  // It says so with how it ends, once it has done the other.
  await assert.rejects(pc.uninstall(), /claude-cli: DEFAULT_LOGIN_UNREADABLE/);
  assert.equal(pc.login(CODEX), 'mine');
  await pc.start();
  assert.deepEqual((await pc.ok('')).active, { [CLAUDE]: p, [CODEX]: 'default' });
});

// The name of the item is that of the folder, made as Claude Code makes it: a decomposed é counts as
// the composed one.
test('macOS: the Claude login moves between keychain items; other keys and the file stay', async (t) => {
  const pc = await computer(t, { logins: 'keychain', data: 'donne\u0301es' });
  pc.cli({ status: { signedIn: true }, claude: '' });
  const { credentials, config } = pc.files();
  pc.setItem(undefined, {
    claudeAiOauth: { accessToken: 'mine' },
    mcpOAuth: { server: 'keep' },
  });
  put(config, { oauthAccount: { accountUuid: 'mine' }, numStartups: 3 });
  const p = await pc.add(CLAUDE, 'P');
  const folder = pc.folder(p);
  // What Claude Code writes when it signs in with CLAUDE_CONFIG_DIR=<folder>.
  pc.signIn(CLAUDE, 'p', p);
  await pc.usage();
  assert.deepEqual(
    pc.asked.map(({ token }) => token),
    ['mine', 'p'],
  );

  await pc.select(CLAUDE, p);
  assert.deepEqual(pc.getItem(), {
    claudeAiOauth: { accessToken: 'p' },
    mcpOAuth: { server: 'keep' },
  });
  assert.equal(get(config).oauthAccount.accountUuid, 'p');
  assert.equal(get(config).numStartups, 3);
  const own = pc.folder('default-claude-cli');
  assert.deepEqual(pc.getItem(own), { claudeAiOauth: { accessToken: 'mine' } });
  // No .credentials.json anywhere: nothing was written as a file.
  for (const place of [undefined, folder, own])
    assert.equal(existsSync(pc.files(place).credentials), false);
  assert.equal(existsSync(credentials), false);

  // Refreshed while in use, then back to the original login.
  pc.setItem(undefined, {
    claudeAiOauth: { accessToken: 'p-2' },
    mcpOAuth: { server: 'keep' },
  });
  await pc.select(CLAUDE, 'default');
  assert.deepEqual(pc.getItem(), {
    claudeAiOauth: { accessToken: 'mine' },
    mcpOAuth: { server: 'keep' },
  });
  assert.deepEqual(pc.getItem(folder), { claudeAiOauth: { accessToken: 'p-2' } });
  assert.equal(get(config).oauthAccount.accountUuid, 'mine');

  // Signed in again in the app as someone else while in use: the login stays P's.
  await pc.select(CLAUDE, p);
  pc.signIn(CLAUDE, 'new');
  assert.equal(await pc.signInAgain(CLAUDE, p), 'succeeded');
  await pc.select(CLAUDE, 'default');
  assert.deepEqual(pc.login(CLAUDE, p), ['new', 'new']);
  // The uninstaller finds them there too.
  await pc.select(CLAUDE, p);
  assert.equal(await pc.uninstall(), 'AccountSwitch restored: claude-cli');
  assert.deepEqual(pc.login(CLAUDE), ['mine', 'mine']);

  // A login that is nowhere leaves no empty item behind.
  await pc.start();
  const none = await pc.add(CLAUDE, 'nobody');
  await pc.select(CLAUDE, none);
  assert.equal(pc.getItem(), undefined);
});
