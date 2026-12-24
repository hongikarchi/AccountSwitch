import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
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
const { lookup } = dns;
test.after(() => {
  globalThis.fetch = network;
  dns.lookup = lookup;
  rmSync(root, { recursive: true, force: true });
});

// Nothing leaves this computer: another host is refused before a connection is made, whoever kept
// the real fetch, and is noted here, which fails the test.
const outside = [];
const left = Promise.withResolvers();
dns.lookup = (host, options, done) => {
  if (['127.0.0.1', 'localhost'].includes(host)) return lookup(host, options, done);
  outside.push(host);
  left.resolve();
  process.nextTick(done, new Error('No network in this test: ' + host));
};

const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

test('quitting waits until a renewal already sent is saved', { timeout: 30_000 }, async () => {
  const directory = join(root, 'data');
  mkdirSync(directory);
  // Stands in for Anthropic, before the server starts: the usage service keeps the fetch it finds.
  const renewal = Promise.withResolvers();
  const usageLookup = Promise.withResolvers();
  globalThis.fetch = async (url, init) => {
    if (String(url) === USAGE_URL) {
      usageLookup.resolve();
      return new Response('', { status: 503 });
    }
    if (String(url) !== TOKEN_URL) return network(url, init);
    renewal.resolve(JSON.parse(init.body).refresh_token);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return new Response(JSON.stringify({ access_token: 'new', refresh_token: 'r2' }));
  };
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

  // The page asks for the usage when the window opens, which renews the expired login.
  const window = new AbortController();
  const usage = network(origin + '/api/v1/accounts/usage', {
    headers: { Cookie },
    signal: window.signal,
  }).catch(() => {});
  assert.equal(await renewal.promise, 'r1');
  // The user quits: the window goes first, then the server is told to stop.
  window.abort();
  await usage;
  await app.close();
  // The provider has taken r1 back by now, so only r2 still signs in.
  assert.equal(login().refreshToken, 'r2');
  // The renewed login is then asked for its usage: also from the stand-in, never over the network.
  await Promise.race([usageLookup.promise, left.promise]);
  assert.deepEqual(outside, []);
});
