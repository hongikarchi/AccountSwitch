import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server/server.ts';

// Quitting while an expired login is being renewed (SPEC 2.3). main.ts ends the process as soon as
// close() resolves, so what is not on disk by then is lost. A scratch home, logins in files (never
// the macOS keychain) and a stand-in for the network: no real login is read, written or sent.
Object.defineProperty(process, 'platform', { value: 'win32' });
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-quit-')));
process.env.HOME = process.env.USERPROFILE = join(root, 'home');
mkdirSync(process.env.HOME);
const network = globalThis.fetch;
test.after(() => {
  globalThis.fetch = network;
  rmSync(root, { recursive: true, force: true });
});

const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';

test('quitting waits until a renewal already sent is saved', async () => {
  const directory = join(root, 'data');
  mkdirSync(directory);
  const app = await startServer({ directory });
  const { origin } = new URL(app.url);
  const post = (path, data, headers) =>
    network(origin + '/api/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
      body: JSON.stringify(data),
    });
  const session = await post('session', { token: new URL(app.launchUrl).hash.slice(1) });
  const Cookie = session.headers.get('set-cookie').split(';')[0];
  const added = await post('accounts', { provider: 'claude-cli', label: 'P' }, { Cookie });
  const file = join(directory, 'profiles', (await added.json()).id, '.credentials.json');
  const login = () => JSON.parse(readFileSync(file, 'utf8')).claudeAiOauth;
  const expired = { accessToken: 'old', refreshToken: 'r1', expiresAt: Date.now() - 1000 };
  writeFileSync(file, JSON.stringify({ claudeAiOauth: expired }));

  let reached;
  const asked = new Promise((resolve) => (reached = resolve));
  globalThis.fetch = async (url, init) => {
    // The usage lookup after the renewal: never answered, it does not matter here.
    if (String(url) !== TOKEN_URL) return new Promise(() => {});
    reached(JSON.parse(init.body).refresh_token);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return new Response(JSON.stringify({ access_token: 'new', refresh_token: 'r2' }));
  };
  // The page asks for the usage when the window opens, which renews the expired login.
  const window = new AbortController();
  const usage = network(origin + '/api/v1/accounts/usage', {
    headers: { Cookie },
    signal: window.signal,
  }).catch(() => {});
  assert.equal(await asked, 'r1');
  // The user quits: the window goes first, then the server is told to stop.
  window.abort();
  await usage;
  await app.close();
  // The provider has taken r1 back by now, so only r2 still signs in.
  assert.equal(login().refreshToken, 'r2');
});
