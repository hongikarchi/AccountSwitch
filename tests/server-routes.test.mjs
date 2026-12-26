import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server/server.ts';

// What the server says before an area gets a request: who is refused, in which order, and with
// what words. What each area answers is in the test of that area.

/** Addresses of the areas; `body` where one is read. */
const ROUTES = [
  ['GET', '/api/v1/launcher'],
  ['POST', '/api/v1/launcher/open', 'body'],
  ['POST', '/api/v1/launcher/paseo', 'body'],
  ['GET', '/api/v1/providers'],
  ['GET', '/api/v1/setup'],
  ['POST', '/api/v1/setup/check', 'body'],
  ['GET', '/api/v1/setup/updates'],
  ['GET', '/api/v1/setup/run'],
  ['POST', '/api/v1/setup/run', 'body'],
  ['POST', '/api/v1/setup/run/skip', 'body'],
  ['POST', '/api/v1/setup/run/retry', 'body'],
  ['POST', '/api/v1/setup/cancel'],
  ['GET', '/api/v1/setup/log'],
  ['GET', '/api/v1/setup/question-news'],
  ['PUT', '/api/v1/setup/question-news', 'body'],
  ['GET', '/api/v1/setup/low-usage-notice'],
  ['PUT', '/api/v1/setup/low-usage-notice', 'body'],
  ['GET', '/api/v1/accounts'],
  ['POST', '/api/v1/accounts/order', 'body'],
  ['GET', '/api/v1/secrets'],
  ['POST', '/api/v1/secrets/remove', 'body'],
];
const TOO_LARGE = JSON.stringify('x'.repeat(64 * 1024));
const JSON_TYPE = { 'Content-Type': 'application/json' };

/** `ask` answers with status, headers and text; fetch() cannot set Host. */
async function withServer(work) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-server-routes-'));
  const setupChecks = {
    exists: () => false,
    listFolders: () => [],
    listFiles: () => [],
    readFile: () => undefined,
    executable: () => undefined,
    run: () => Promise.reject(new Error('nothing may start here')),
  };
  const app = await startServer({ directory, setupChecks });
  const { origin, port, hash } = new URL(app.launchUrl);
  const ask = (method, path, headers = {}, body) =>
    new Promise((resolve, reject) => {
      const length = body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) };
      request(origin, { method, path, headers: { ...length, ...headers } }, async (response) => {
        const text = (await response.toArray()).join('');
        resolve({ status: response.statusCode, headers: response.headers, text });
      })
        .on('error', reject)
        .end(body);
    });
  const refused = async (...args) => {
    const { status, text } = await ask(...args);
    return [status, text];
  };
  const token = hash.slice(1);
  const signIn = await ask(
    'POST',
    '/api/v1/session',
    { ...JSON_TYPE, Origin: origin },
    JSON.stringify({ token }),
  );
  const Cookie = signIn.headers['set-cookie'][0].split(';')[0];
  try {
    await work({ ask, refused, origin, port, signIn, page: { Cookie, Origin: origin }, Cookie });
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}

const FORBIDDEN = [403, '{"code":"FORBIDDEN"}'];
const UNAUTHORIZED = [401, '{"code":"UNAUTHORIZED"}'];
const NOT_FOUND = [404, '{"code":"NOT_FOUND"}'];

test('every address refuses in one order: the host, the page, the session, then the body', async () => {
  await withServer(async ({ refused, origin, port, page, Cookie }) => {
    const evil = 'http://evil.example';
    for (const [method, path, body] of ROUTES) {
      const say = (headers) =>
        refused(method, path, { ...JSON_TYPE, ...headers }, body && TOO_LARGE);
      const what = `${method} ${path}`;
      assert.deepEqual(await say({ ...page, Host: 'attacker.example' }), FORBIDDEN, what);
      assert.deepEqual(await say({ Host: 'attacker.example' }), FORBIDDEN, what);
      assert.deepEqual(await say({ Cookie, Origin: evil }), FORBIDDEN, what);
      assert.deepEqual(await say({ Origin: evil }), FORBIDDEN, what);
      if (method !== 'GET') assert.deepEqual(await say({ Cookie }), FORBIDDEN, what);
      assert.deepEqual(await say({ Origin: origin }), UNAUTHORIZED, what);
      const wrong = { Cookie: `accountswitch_${port}=${'x'.repeat(43)}`, Origin: origin };
      assert.deepEqual(await say(wrong), UNAUTHORIZED, what);
      if (!body) continue;
      assert.deepEqual(await say(page), [413, '{"code":"INPUT_TOO_LARGE"}'], what);
      const text = { ...page, 'Content-Type': 'text/plain' };
      assert.deepEqual(await say(text), [400, '{"code":"JSON_REQUIRED"}'], what);
      const broken = await refused(method, path, { ...page, ...JSON_TYPE }, '{ broken');
      assert.deepEqual(broken, [400, '{"code":"INVALID_INPUT"}'], what);
    }
  });
});

test('an address or a method that is not there is told only to who may ask', async () => {
  await withServer(async ({ refused, page }) => {
    const known = new Set(ROUTES.map(([method, path]) => `${method} ${path}`));
    const missing = [
      ...['/api/', '/api/v1/nothing', '/api/v1/setup/', '/api/v1/SETUP', '/api/v1/setup%2Frun'],
      ...['/api/v1/constructor', '/api/v1/__proto__', '/api/v1/setup/nothing'],
    ].flatMap((path) => [
      ['GET', path],
      ['POST', path],
    ]);
    const methods = ROUTES.filter(([, path]) => /launcher|providers|setup/.test(path)).flatMap(
      ([, path]) =>
        ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
          .filter((method) => !known.has(`${method} ${path}`))
          .map((method) => [method, path]),
    );
    for (const [method, path] of [...missing, ...methods, ['GET', '/api/v1/session']]) {
      assert.deepEqual(await refused(method, path, page), NOT_FOUND, `${method} ${path}`);
      const { Origin } = page;
      assert.deepEqual(await refused(method, path, { Origin }), UNAUTHORIZED, `${method} ${path}`);
    }
  });
});

test('signing in: only the token of the launch link, from this page, gives the cookie', async () => {
  await withServer(async ({ ask, refused, origin, port, signIn }) => {
    assert.deepEqual([signIn.status, signIn.text], [200, '{"authenticated":true}']);
    assert.equal(signIn.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(signIn.headers['cache-control'], 'no-store');
    const [cookie, ...rest] = signIn.headers['set-cookie'];
    const form = `^accountswitch_${port}=[\\w-]{43}; HttpOnly; SameSite=Strict; Path=/$`;
    assert.match(cookie, new RegExp(form));
    assert.deepEqual(rest, []);

    const headers = { ...JSON_TYPE, Origin: origin };
    const post = (body, more) => refused('POST', '/api/v1/session', { ...headers, ...more }, body);
    for (const body of ['null', '{}', '{"token":7}', `{"token":"${'x'.repeat(43)}"}`])
      assert.deepEqual(await post(body), UNAUTHORIZED, body);
    assert.deepEqual(await post('{ broken'), [400, '{"code":"INVALID_INPUT"}']);
    assert.deepEqual(await post(TOO_LARGE), [413, '{"code":"INPUT_TOO_LARGE"}']);
    assert.deepEqual(await post('{}', { 'Content-Type': 'text/plain' }), [
      400,
      '{"code":"JSON_REQUIRED"}',
    ]);
    assert.deepEqual(await post('{}', { Host: 'attacker.example' }), FORBIDDEN);
    const { status, headers: got } = await ask('POST', '/api/v1/session', JSON_TYPE, '{}');
    assert.deepEqual([status, got['set-cookie']], [403, undefined]);
  });
});

test('the files of the page need no session, but this address and GET', async () => {
  await withServer(async ({ refused, page }) => {
    for (const path of ['/nothing.js', '/api', '/../package.json', '/%2e%2e/package.json'])
      assert.deepEqual(await refused('GET', path), NOT_FOUND, path);
    for (const method of ['POST', 'PUT', 'DELETE'])
      for (const path of ['/', '/nothing'])
        assert.deepEqual(await refused(method, path, page), NOT_FOUND, `${method} ${path}`);
    assert.deepEqual(await refused('GET', '/', { Host: 'attacker.example' }), FORBIDDEN);
    assert.deepEqual(await refused('GET', '/', { Origin: 'http://evil.example' }), FORBIDDEN);
  });
});

const built = existsSync(new URL('../dist/ui/index.html', import.meta.url));
test('the page itself, with what it may load', { skip: !built && 'not built' }, async () => {
  await withServer(async ({ ask }) => {
    const { status, headers, text } = await ask('GET', '/');
    assert.equal(status, 200);
    assert.equal(headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(
      headers['content-security-policy'],
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    );
    assert.equal((await ask('GET', '/index.html')).text, text);
    for (const [path, type] of [
      [/\/assets\/[^"]+\.js/, 'text/javascript; charset=utf-8'],
      [/\/assets\/[^"]+\.css/, 'text/css; charset=utf-8'],
    ]) {
      const file = await ask('GET', path.exec(text)[0]);
      assert.deepEqual([file.status, file.headers['content-type']], [200, type]);
      assert.equal(file.headers['x-content-type-options'], 'nosniff');
      assert.equal('content-security-policy' in file.headers, false);
    }
  });
});

test('whether Claude Code and Codex CLI are there, and signed in when that is asked too', async () => {
  const names = ['ACCOUNTSWITCH_CLAUDE_PATH', 'ACCOUNTSWITCH_CODEX_PATH'];
  const saved = names.map((name) => process.env[name]);
  // Named, so taken for installed, but nothing that starts: no real CLI is asked.
  for (const name of names) process.env[name] = join(tmpdir(), 'accountswitch-no-such-program');
  try {
    await withServer(async ({ ask, page }) => {
      const answer = async (query) =>
        JSON.parse((await ask('GET', '/api/v1/providers' + query, page)).text);
      const quick = [
        { id: 'claude-cli', installed: true },
        { id: 'codex-cli', installed: true },
      ];
      assert.deepEqual(await answer('?installed=1'), quick);
      const asked = quick.map((row) => ({ ...row, available: false, reason: 'CLI_UNAVAILABLE' }));
      assert.deepEqual(await answer(''), asked);
      assert.deepEqual(await answer('?installed=0'), asked);
    });
  } finally {
    names.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
  }
});
