import { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineTests, startEngine } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

// "다시 로그인" on the account in use (SPEC 2.1). A scratch home, logins in files (never the macOS
// keychain) and a stand-in for Claude Code: no real login is read or written.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-again-')));
const home = join(root, 'home');
mkdirSync(join(home, '.claude'), { recursive: true });
after(() => rmSync(root, { recursive: true, force: true }));

const put = (file, value) => writeFileSync(file, JSON.stringify(value));
const token = (folder) =>
  JSON.parse(readFileSync(join(folder, '.credentials.json'), 'utf8')).claudeAiOauth.accessToken;
/** The login of an account, in an account folder or in the home folder. */
function login(name, folder) {
  put(join(folder ?? join(home, '.claude'), '.credentials.json'), {
    claudeAiOauth: { accessToken: name },
  });
  put(join(folder ?? home, '.claude.json'), { oauthAccount: { accountUuid: name } });
}
// `node auth login` and `node auth status` run this file: it signs in as "new" where Claude Code
// would, and says that somebody is signed in.
writeFileSync(
  join(root, 'auth'),
  `const { writeFileSync } = require('node:fs');
  const { join } = require('node:path');
  const folder = process.env.CLAUDE_CONFIG_DIR;
  const put = (file, value) => writeFileSync(file, JSON.stringify(value));
  if (process.argv[2] === 'login') {
    put(join(folder ?? join(process.env.HOME, '.claude'), '.credentials.json'), {
      claudeAiOauth: { accessToken: 'new' },
    });
    put(join(folder ?? process.env.HOME, '.claude.json'), { oauthAccount: { accountUuid: 'new' } });
  } else console.log('{"loggedIn":true,"authMethod":"claude.ai"}');`,
);

/** The app on its own data folder, with an account P in use that is signed in as "old". */
async function start(t, name) {
  const directory = join(root, name);
  const held = join(root, name + '.held');
  const app = await startEngine({
    directory,
    home,
    cwd: root,
    env: { ACCOUNTSWITCH_CLAUDE_PATH: process.execPath },
    standIns: { logins: 'files', held },
  });
  t.after(() => app.close());
  const { origin } = new URL(app.url);
  const headers = { 'Content-Type': 'application/json', Origin: origin };
  const call = async (path, data) => {
    const answer = await fetch(origin + '/api/v1/' + path, {
      headers,
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    });
    assert.ok(answer.ok, `${path}: ${answer.status}`);
    headers.Cookie ??= answer.headers.get('set-cookie')?.split(';')[0];
    return answer.json();
  };
  await call('session', { token: new URL(app.launchUrl).hash.slice(1) });
  login('mine');
  const { id } = await call('accounts', { provider: 'claude-cli', label: 'P' });
  const folder = join(directory, 'profiles', id);
  login('old', folder);
  const select = (account) => call('accounts/select', { provider: 'claude-cli', id: account });
  await select(id);
  assert.equal(token(join(home, '.claude')), 'old');
  /** "다시 로그인" on P, to the end; what the page then says about it. */
  const signInAgain = async () => {
    await call('accounts/login', { provider: 'claude-cli', id });
    const deadline = Date.now() + 30_000;
    let state;
    do {
      await new Promise((resolve) => setTimeout(resolve, 20));
      [{ state }] = await call('accounts/login');
    } while (state === 'running' && Date.now() < deadline);
    assert.equal(token(join(home, '.claude')), 'new');
    return state;
  };
  /** As while another program holds the file open, until the result is called. */
  const hold = (file) => {
    writeFileSync(held, realpathSync(file));
    return () => rmSync(held);
  };
  return { id, folder, select, signInAgain, hold };
}

test('an account in use that signs in as someone else in the app keeps that login', async (t) => {
  const { id, select, signInAgain } = await start(t, 'keeps');
  assert.equal(await signInAgain(), 'succeeded');

  // Away and back: P is the account the user signed in to, not the one it was before.
  await select('default');
  assert.equal(token(join(home, '.claude')), 'mine');
  await select(id);
  assert.equal(token(join(home, '.claude')), 'new');
});

// Another program holds one file of the account's folder while the user signs in, and which login
// the account has after switching away and back: one login whole, never the token of another.
for (const [held, expected] of [
  ['.claude.json', 'old'], // Not noted: the new login is set aside, as before it was noted at all.
  ['.credentials.json', 'new'], // The name is noted, and the next switch writes the token.
])
  test(`a sign-in that worked is not reported as failed while ${held} is held`, async (t) => {
    const { id, folder, select, signInAgain, hold } = await start(t, 'held' + held);
    const release = hold(join(folder, held));
    assert.equal(await signInAgain(), 'succeeded');
    release();

    await select('default');
    assert.equal(token(join(home, '.claude')), 'mine');
    const aside = readdirSync(join(folder, '..')).filter((name) => name.startsWith('set-aside-'));
    assert.deepEqual(
      aside.map((name) => token(join(folder, '..', name))),
      expected === 'old' ? ['new'] : [],
    );
    await select(id);
    assert.equal(token(join(home, '.claude')), expected);
    const { oauthAccount } = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'));
    assert.equal(oauthAccount.accountUuid, expected);
  });
