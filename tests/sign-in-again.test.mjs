import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server/server.ts';

// "다시 로그인" on the account in use (SPEC 2.1). A scratch home, logins in files (never the macOS
// keychain) and a stand-in for Claude Code: no real login is read or written.
Object.defineProperty(process, 'platform', { value: 'win32' });
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-again-')));
const home = join(root, 'home');
const directory = join(root, 'data');
for (const folder of [join(home, '.claude'), directory]) mkdirSync(folder, { recursive: true });
process.env.HOME = process.env.USERPROFILE = home;
const cwd = process.cwd();
test.after(() => {
  process.chdir(cwd);
  rmSync(root, { recursive: true, force: true });
});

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

test('an account in use that signs in as someone else in the app keeps that login', async (t) => {
  process.chdir(root);
  process.env.ACCOUNTSWITCH_CLAUDE_PATH = process.execPath;
  const app = await startServer({ directory });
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
  login('old', join(directory, 'profiles', id));

  await call('accounts/select', { provider: 'claude-cli', id });
  assert.equal(token(join(home, '.claude')), 'old');
  await call('accounts/login', { provider: 'claude-cli', id });
  const deadline = Date.now() + 30_000;
  let state;
  do {
    await new Promise((resolve) => setTimeout(resolve, 20));
    [{ state }] = await call('accounts/login');
  } while (state === 'running' && Date.now() < deadline);
  assert.equal(state, 'succeeded');
  assert.equal(token(join(home, '.claude')), 'new');

  // Away and back: P is the account the user signed in to, not the one it was before.
  await call('accounts/select', { provider: 'claude-cli', id: 'default' });
  assert.equal(token(join(home, '.claude')), 'mine');
  await call('accounts/select', { provider: 'claude-cli', id });
  assert.equal(token(join(home, '.claude')), 'new');
});
