import { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineTests, startEngine } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

// Quitting while an expired login is being renewed (SPEC 2.3). main.ts ends the process as soon as
// close() resolves, so what is not on disk by then is lost. A scratch home, logins in files (never
// the macOS keychain) and a stand-in for the network: no real login is read, written or sent.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-quit-')));
after(() => rmSync(root, { recursive: true, force: true }));

test('quitting waits until a renewal already sent is saved', { timeout: 30_000 }, async () => {
  const directory = join(root, 'data');
  // Stands in for Anthropic: everything but the renewal is out of order.
  const renewal = Promise.withResolvers();
  const quitting = Promise.withResolvers();
  const anthropic = createServer(async (request, response) => {
    const body = (await request.toArray()).join('');
    if (request.url !== '/v1/oauth/token') return response.writeHead(503).end();
    renewal.resolve(JSON.parse(body).refresh_token);
    // The answer comes only after the user has quit.
    await quitting.promise;
    await new Promise((resolve) => setTimeout(resolve, 300));
    response.end(JSON.stringify({ access_token: 'new', refresh_token: 'r2' }));
  }).listen(0, '127.0.0.1');
  after(() => anthropic.close());
  await once(anthropic, 'listening');
  const standIn = `http://127.0.0.1:${anthropic.address().port}`;
  const addresses = {
    'https://platform.claude.com': standIn,
    'https://api.anthropic.com': standIn,
  };
  const app = await startEngine({ directory, standIns: { logins: 'files', addresses } });
  const { origin } = new URL(app.url);
  const post = (path, data, headers) =>
    fetch(origin + '/api/v1/' + path, {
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
  const usage = fetch(origin + '/api/v1/accounts/usage', {
    headers: { Cookie },
    signal: window.signal,
  }).catch(() => {});
  assert.equal(await renewal.promise, 'r1');
  // The user quits: the window goes first, then the server is told to stop.
  window.abort();
  await usage;
  const closing = app.close();
  quitting.resolve();
  await closing;
  // The provider has taken r1 back by now, so only r2 still signs in.
  assert.equal(login().refreshToken, 'r2');
  // The renewed login may then be asked for its usage: from the stand-in, never over the network.
  assert.deepEqual(app.outside(), []);
});
