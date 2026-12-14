import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server/server.ts';
import {
  CloudflareLogin,
  VercelLogin,
  cloudflareEnvironment,
  cloudflareUrl,
  readCloudflare,
  readVercel,
  vercelDevice,
  vercelEnvironment,
} from '../src/core/connections/deploy-login.ts';

// Cloudflare 연결 and Vercel 연결 (SPEC 8.7) against stand-ins: no real sign-in runs here.
const FAKE = {
  cloudflare: fileURLToPath(new URL('./fake-wrangler.mjs', import.meta.url)),
  vercel: fileURLToPath(new URL('./fake-vercel.mjs', import.meta.url)),
};

function fake(state = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'accountswitch-deploy-'));
  writeFileSync(join(folder, 'state.json'), JSON.stringify(state));
  process.env.FAKE_DEPLOY_DIR = folder;
  return {
    folder,
    approve: () => writeFileSync(join(folder, 'approve'), ''),
    state: () => JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')),
    grandchild: () => Number(readFileSync(join(folder, 'grandchild.pid'), 'utf8')),
    calls: () =>
      existsSync(join(folder, 'calls.log'))
        ? readFileSync(join(folder, 'calls.log'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : [],
  };
}

async function server(options) {
  const directory = mkdtempSync(join(tmpdir(), 'accountswitch-data-'));
  const logged = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  for (const name of Object.keys(original))
    console[name] = (...parts) => logged.push(parts.map(String).join(' '));
  const app = await startServer({ directory, github: { gh: null }, ...options });
  const origin = new URL(app.url).origin;
  const token = new URL(app.launchUrl).hash.slice(1);
  const session = await fetch(origin + '/api/v1/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ token }),
  });
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const texts = [];
  const call = async (path, data) => {
    const response = await fetch(origin + '/api/v1' + path, {
      method: data ? 'POST' : 'GET',
      headers: data
        ? { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin }
        : { Cookie: cookie },
      body: data ? JSON.stringify(data) : undefined,
    });
    const text = await response.text();
    texts.push(text);
    return { status: response.status, body: JSON.parse(text) };
  };
  return {
    directory,
    call,
    texts,
    logged,
    close: async () => {
      await app.close();
      Object.assign(console, original);
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function until(check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('Cloudflare: one press, the browser address, then connected by itself; no token leaves', async () => {
  const cf = fake();
  process.env.CLOUDFLARE_API_TOKEN = 'cfat_fromTheEnvironment';
  process.env.CI = '1';
  const app = await server({ cloudflare: { program: FAKE.cloudflare } });
  try {
    assert.deepEqual((await app.call('/cloudflare')).body, { state: 'disconnected' });
    const started = await app.call('/cloudflare/login', {});
    assert.equal(started.status, 202);
    assert.equal(started.body.job.state, 'running');
    assert.ok(started.body.job.expiresAt, 'wrangler has a known limit');
    const waiting = await until(async () => {
      const { body } = await app.call('/cloudflare');
      return body.job?.url ? body : undefined;
    });
    assert.match(waiting.job.url, /^https:\/\/dash\.cloudflare\.com\/oauth2\/auth\?/);
    assert.equal(waiting.job.code, undefined);
    assert.equal((await app.call('/cloudflare/login', {})).body.code, 'CLOUDFLARE_BUSY');
    cf.approve();
    const done = await until(async () => {
      const { body } = await app.call('/cloudflare');
      return body.job?.state === 'succeeded' ? body : undefined;
    });
    assert.deepEqual(done, {
      state: 'connected',
      login: 'octo@example.com',
      job: { state: 'succeeded' },
    });
    const calls = cf.calls();
    assert.deepEqual(
      calls.find((item) => item.args[0] === 'login').args,
      ['login'],
      'wrangler opens the browser itself',
    );
    assert.ok(
      calls.every((item) => !item.tokenEnv),
      'token variables or CI reach wrangler',
    );
    for (const text of [...app.texts, ...app.logged]) assert.ok(!text.includes('cfat_'), text);
    // Nothing of the connection is written to the data folder: no 키 store, no file of its own.
    assert.deepEqual(readdirSync(app.directory), ['profiles']);

    const out = await app.call('/cloudflare/logout', {});
    assert.deepEqual(out.body, { state: 'disconnected', job: { state: 'succeeded' } });
    assert.equal((await app.call('/cloudflare/logout', {})).body.code, 'CLOUDFLARE_NOT_CONNECTED');
  } finally {
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.CI;
    await app.close();
  }
});

test('Vercel: the code from the device page, connected by itself, and no token leaves', async () => {
  const vc = fake();
  process.env.VERCEL_TOKEN = 'vca_fromTheEnvironment';
  const app = await server({ vercel: { program: FAKE.vercel } });
  try {
    assert.deepEqual((await app.call('/vercel')).body, { state: 'disconnected' });
    const started = await app.call('/vercel/login', {});
    assert.equal(started.status, 202);
    assert.equal(started.body.job.expiresAt, undefined, 'Vercel does not say when the code ends');
    const waiting = await until(async () => {
      const { body } = await app.call('/vercel');
      return body.job?.code ? body : undefined;
    });
    assert.equal(waiting.job.code, 'ABCD-EFGH');
    assert.equal(waiting.job.url, 'https://vercel.com/oauth/device?user_code=ABCD-EFGH');
    vc.approve();
    const done = await until(async () => {
      const { body } = await app.call('/vercel');
      return body.job?.state === 'succeeded' ? body : undefined;
    });
    assert.deepEqual(done, { state: 'connected', login: 'octo-cat', job: { state: 'succeeded' } });
    assert.ok(vc.calls().every((item) => !item.tokenEnv));
    for (const text of [...app.texts, ...app.logged]) assert.ok(!text.includes('vca_'), text);
    assert.deepEqual(readdirSync(app.directory), ['profiles']);
    assert.equal((await app.call('/vercel/logout', {})).body.state, 'disconnected');
    assert.deepEqual(vc.calls().find((item) => item.args[0] === 'logout').args, ['logout']);
  } finally {
    delete process.env.VERCEL_TOKEN;
    await app.close();
  }
});

test('cancel stops the sign-in and the program it started, so a late approval changes nothing', async () => {
  const vc = fake();
  const vercel = new VercelLogin({ program: FAKE.vercel });
  await vercel.start();
  await until(async () => (await vercel.status()).job?.code);
  const pid = vc.grandchild();
  assert.ok(alive(pid));
  const cancelled = await vercel.cancel();
  assert.equal(cancelled.job.state, 'cancelled');
  assert.equal(cancelled.job.code, undefined);
  await until(() => !alive(pid), 5000);
  vc.approve();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(vc.state().login, undefined);
});

test('the engine closing stops a running sign-in and what it started', async () => {
  const vc = fake();
  const app = await server({ vercel: { program: FAKE.vercel } });
  await app.call('/vercel/login', {});
  await until(async () => (await app.call('/vercel')).body.job?.code);
  const pid = vc.grandchild();
  await app.close();
  await until(() => !alive(pid), 5000);
});

test('a CLI that hangs after saving the login is stopped, and the state decides', async () => {
  fake({ hangAfter: true });
  const vercel = new VercelLogin({ program: FAKE.vercel });
  await vercel.start();
  await until(async () => (await vercel.status()).job?.code);
  writeFileSync(join(process.env.FAKE_DEPLOY_DIR, 'approve'), '');
  const status = await until(async () => {
    const now = await vercel.status();
    return now.job?.state === 'running' ? undefined : now;
  }, 15_000);
  assert.deepEqual(status, { state: 'connected', login: 'octo-cat', job: { state: 'succeeded' } });
});

test('failures: missing CLI, busy port, time limit, expired login', async () => {
  const missing = await server({ cloudflare: { program: null }, vercel: { program: null } });
  try {
    assert.deepEqual((await missing.call('/cloudflare')).body, { state: 'missing' });
    assert.deepEqual((await missing.call('/vercel')).body, { state: 'missing' });
    const refused = await missing.call('/cloudflare/login', {});
    assert.deepEqual([refused.status, refused.body.code], [409, 'WRANGLER_UNAVAILABLE']);
    assert.equal((await missing.call('/vercel/logout', {})).body.code, 'VERCEL_UNAVAILABLE');
  } finally {
    await missing.close();
  }

  fake({ portBusy: true });
  const busy = new CloudflareLogin({ program: FAKE.cloudflare });
  await busy.start();
  const failed = await until(async () => {
    const now = await busy.status();
    return now.job?.state === 'running' ? undefined : now;
  });
  assert.deepEqual(failed, {
    state: 'disconnected',
    job: { state: 'failed', reason: 'CLOUDFLARE_PORT_BUSY' },
  });

  fake({ ownTimeout: true });
  const ended = new CloudflareLogin({ program: FAKE.cloudflare });
  await ended.start();
  const own = await until(async () => {
    const now = await ended.status();
    return now.job?.state === 'running' ? undefined : now;
  });
  assert.deepEqual(own.job, { state: 'failed', reason: 'CLOUDFLARE_LOGIN_TIMEOUT' });

  fake();
  const slow = new CloudflareLogin({ program: FAKE.cloudflare, timeoutMs: 300 });
  await slow.start();
  const late = await until(async () => {
    const now = await slow.status();
    return now.job?.state === 'running' ? undefined : now;
  });
  assert.deepEqual(late.job, { state: 'failed', reason: 'CLOUDFLARE_LOGIN_TIMEOUT' });

  fake({ login: 'octo@example.com', expired: true });
  assert.deepEqual(await new CloudflareLogin({ program: FAKE.cloudflare }).status(), {
    state: 'expired',
  });
  fake({ login: 'octo-cat', expired: true });
  assert.deepEqual(await new VercelLogin({ program: FAKE.vercel }).status(), { state: 'expired' });
});

test('readCloudflare and readVercel keep only the state and an account name', () => {
  const json = (value) => JSON.stringify(value);
  assert.deepEqual(
    readCloudflare(0, json({ loggedIn: true, email: 'a@b.co', accounts: [{ name: 'T' }] }), ''),
    { state: 'connected', login: 'a@b.co' },
  );
  assert.deepEqual(readCloudflare(0, json({ loggedIn: true, accounts: [{ name: 'Team' }] }), ''), {
    state: 'connected',
    login: 'Team',
  });
  assert.deepEqual(readCloudflare(1, '{"loggedIn":false}', ''), { state: 'disconnected' });
  assert.equal(readCloudflare(1, '', 'fetch failed').state, 'unknown');
  assert.equal(readCloudflare(null, '', '').state, 'unknown');
  assert.deepEqual(readVercel(0, 'octo-cat\n', ''), { state: 'connected', login: 'octo-cat' });
  assert.deepEqual(readVercel(0, json({ username: 'octo-cat', email: 'x' }), ''), {
    state: 'connected',
    login: 'octo-cat',
  });
  assert.deepEqual(readVercel(1, '', '> Logged out.\n'), { state: 'disconnected' });
  assert.deepEqual(readVercel(1, json({ status: 'error', reason: 'login_required' }), ''), {
    state: 'expired',
  });
  assert.equal(readVercel(0, '<script>\n', '').state, 'unknown');
  assert.equal(readVercel(1, '', 'fetch failed').state, 'unknown');
});

test('a sign-in address is taken only from the service itself', () => {
  const good =
    'https://dash.cloudflare.com/oauth2/auth?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A8976%2Foauth%2Fcallback&state=x';
  assert.equal(cloudflareUrl(`Opening a link in your default browser: ${good}\n`), good);
  for (const bad of [
    'https://dash.cloudflare.com.evil.test/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8976%2F',
    'https://dash.cloudflare.com/oauth2/auth?redirect_uri=https%3A%2F%2Fevil.test%2F',
    'https://dash.cloudflare.com/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A9999%2F',
    'http://dash.cloudflare.com/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8976%2F',
  ])
    assert.equal(cloudflareUrl(bad), undefined, bad);
  assert.deepEqual(vercelDevice('Visit https://vercel.com/oauth/device?user_code=GFZL-BMFS'), {
    code: 'GFZL-BMFS',
    url: 'https://vercel.com/oauth/device?user_code=GFZL-BMFS',
  });
  assert.equal(
    vercelDevice('Visit https://vercel.com.evil.test/oauth/device?user_code=AB'),
    undefined,
  );
  assert.equal(vercelDevice('https://evil.test/?u=https://vercel.com/oauth/device'), undefined);
});

test('wrangler and vercel run without token variables, redirects or CI', () => {
  const env = cloudflareEnvironment({
    PATH: '/bin',
    CLOUDFLARE_API_TOKEN: 'x',
    cf_api_key: 'y',
    WRANGLER_AUTH_URL: 'https://evil.test',
    CLOUDFLARE_COMPLIANCE_REGION: 'fedramp_high',
    CI: '1',
  });
  for (const key of [
    'CLOUDFLARE_API_TOKEN',
    'cf_api_key',
    'WRANGLER_AUTH_URL',
    'CLOUDFLARE_COMPLIANCE_REGION',
    'CI',
  ])
    assert.equal(env[key], undefined, key);
  assert.equal(env.PATH, '/bin');
  assert.equal(env.WRANGLER_HIDE_BANNER, 'true');
  const vc = vercelEnvironment({
    VERCEL_TOKEN: 'x',
    VERCEL_OIDC_TOKEN: 'y',
    CI: 'true',
    HOME: '/h',
  });
  assert.deepEqual(
    [vc.VERCEL_TOKEN, vc.VERCEL_OIDC_TOKEN, vc.CI, vc.HOME],
    [undefined, undefined, undefined, '/h'],
  );
});

test('the page offers one button per state and names every reason in plain Korean', async () => {
  const { action, parseService, stateText, SERVICES } =
    await import('../src/ui/keys/service-logic.ts');
  const { errors } = await import('../src/ui/shared/gateway.ts');
  assert.equal(action(parseService({ state: 'expired' })), 'connect');
  assert.equal(action(parseService({ state: 'expired', login: 'a' })), 'disconnect');
  assert.equal(stateText(parseService({ state: 'connected' }), 'x'), '연결됨');
  assert.equal(stateText(parseService({ state: 'missing' }), 'wrangler 없음'), 'wrangler 없음');
  assert.deepEqual(
    SERVICES.map((service) => service.id),
    ['github', 'cloudflare', 'vercel'],
  );
  for (const code of [
    'WRANGLER_UNAVAILABLE',
    'CLOUDFLARE_BUSY',
    'CLOUDFLARE_NOT_CONNECTED',
    'CLOUDFLARE_LOGIN_FAILED',
    'CLOUDFLARE_LOGIN_TIMEOUT',
    'CLOUDFLARE_LOGOUT_FAILED',
    'CLOUDFLARE_STATUS_FAILED',
    'CLOUDFLARE_PORT_BUSY',
    'VERCEL_UNAVAILABLE',
    'VERCEL_BUSY',
    'VERCEL_NOT_CONNECTED',
    'VERCEL_LOGIN_FAILED',
    'VERCEL_LOGIN_TIMEOUT',
    'VERCEL_LOGOUT_FAILED',
    'VERCEL_STATUS_FAILED',
  ])
    assert.ok(errors[code], code);
  assert.match(errors.WRANGLER_UNAVAILABLE, /설치 탭/);
  assert.match(errors.VERCEL_UNAVAILABLE, /설치 탭/);
});
