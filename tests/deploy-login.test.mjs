import { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFrom, engineTests, written } from './helpers/engine/start-engine.mjs';
import { signedInServer } from './helpers/signed-in-server.mjs';

const { test } = engineTests(import.meta);

// Cloudflare 연결 and Vercel 연결 (SPEC 8.7) against stand-ins: no real sign-in runs here. What is taken
// from the texts that wrangler and vercel print is in connection-answers.test.mjs.
const FAKE = {
  cloudflare: fileURLToPath(new URL('./helpers/fake-wrangler.mjs', import.meta.url)),
  vercel: fileURLToPath(new URL('./helpers/fake-vercel.mjs', import.meta.url)),
};

const scratches = [];
// A program a test started can hold a file a moment longer on Windows.
after(() =>
  scratches.forEach((folder) =>
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  ),
);

function fake(state = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'accountswitch-deploy-'));
  scratches.push(folder);
  writeFileSync(join(folder, 'state.json'), JSON.stringify(state));
  process.env.FAKE_DEPLOY_DIR = folder;
  return {
    folder,
    approve: () => writeFileSync(join(folder, 'approve'), ''),
    state: () => JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')),
    grandchild: () => Number(readFileSync(join(folder, 'grandchild.pid'), 'utf8')),
    calls: () => written(join(folder, 'calls.log')),
    seen: () => written(join(folder, 'seen.log')),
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

/** Waits for the sign-in to end and answers how it did. */
const ended = (app, service) =>
  until(async () => {
    const { body } = await app.call(`/${service}`);
    return body.job.state === 'running' ? undefined : body;
  });

test('Cloudflare: one press, the browser address, then connected by itself; no token leaves', async () => {
  const cf = fake();
  const app = await signedInServer({
    programs: { wrangler: FAKE.cloudflare },
    env: { CLOUDFLARE_API_TOKEN: 'cfat_fromTheEnvironment', CI: '1' },
  });
  const kept = readdirSync(app.directory);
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
    assert.deepEqual(readdirSync(app.directory), kept);

    const out = await app.call('/cloudflare/logout', {});
    assert.deepEqual(out.body, { state: 'disconnected', job: { state: 'succeeded' } });
    assert.equal((await app.call('/cloudflare/logout', {})).body.code, 'CLOUDFLARE_NOT_CONNECTED');
  } finally {
    await app.close();
  }
  // Once more when it has ended: nothing it wrote is still on its way.
  for (const text of app.logged) assert.ok(!text.includes('cfat_'), text);
});

test('Vercel: the code from the device page, connected by itself, and no token leaves', async () => {
  const vc = fake();
  const app = await signedInServer({
    programs: { vercel: FAKE.vercel },
    env: { VERCEL_TOKEN: 'vca_fromTheEnvironment' },
  });
  const kept = readdirSync(app.directory);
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
    assert.deepEqual(done, {
      state: 'connected',
      login: 'octo-cat',
      job: { state: 'succeeded' },
    });
    assert.ok(vc.calls().every((item) => !item.tokenEnv));
    for (const text of [...app.texts, ...app.logged]) assert.ok(!text.includes('vca_'), text);
    assert.deepEqual(readdirSync(app.directory), kept);
    assert.equal((await app.call('/vercel/logout', {})).body.state, 'disconnected');
    assert.deepEqual(vc.calls().find((item) => item.args[0] === 'logout').args, ['logout']);
  } finally {
    await app.close();
  }
  // Once more when it has ended: nothing it wrote is still on its way.
  for (const text of app.logged) assert.ok(!text.includes('vca_'), text);
});

test('cancel stops the sign-in and the program it started, so a late approval changes nothing', async () => {
  const vc = fake();
  const app = await signedInServer({ programs: { vercel: FAKE.vercel } });
  try {
    await app.call('/vercel/login', {});
    await until(async () => (await app.call('/vercel')).body.job?.code);
    const pid = vc.grandchild();
    assert.ok(alive(pid));
    const cancelled = await app.call('/vercel/cancel', {});
    assert.equal(cancelled.status, 200);
    assert.deepEqual(cancelled.body.job, { state: 'cancelled' });
    await until(() => !alive(pid), 5000);
    vc.approve();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(vc.state().login, undefined);
  } finally {
    await app.close();
  }
});

test('of two sign-ins at once one is refused, and two cancels wait for the same end', async () => {
  const vc = fake();
  const app = await signedInServer({ programs: { vercel: FAKE.vercel } });
  const twice = (path) => Promise.all([app.call(path, {}), app.call(path, {})]);
  try {
    const started = await twice('/vercel/login');
    assert.deepEqual(started.map(({ status }) => status).sort(), [202, 409]);
    await until(async () => (await app.call('/vercel')).body.job?.code);
    for (const { body } of await twice('/vercel/cancel'))
      assert.deepEqual(body.job, { state: 'cancelled' });
    assert.deepEqual(
      vc.calls().map(({ args }) => args),
      [['login']],
    );
  } finally {
    await app.close();
  }
});

test('the engine closing stops a running sign-in and what it started', async () => {
  const vc = fake();
  const app = await signedInServer({ programs: { vercel: FAKE.vercel } });
  await app.call('/vercel/login', {});
  await until(async () => (await app.call('/vercel')).body.job?.code);
  const pid = vc.grandchild();
  await app.close();
  await until(() => !alive(pid), 5000);
});

test('a CLI that hangs after saving the login is stopped, and the state decides', async () => {
  const vc = fake({ hangAfter: true });
  const app = await signedInServer({ programs: { vercel: FAKE.vercel } });
  try {
    await app.call('/vercel/login', {});
    await until(async () => (await app.call('/vercel')).body.job?.code);
    vc.approve();
    assert.deepEqual(await ended(app, 'vercel'), {
      state: 'connected',
      login: 'octo-cat',
      job: { state: 'succeeded' },
    });
    await until(() => !alive(vc.grandchild()), 5000);
  } finally {
    await app.close();
  }
});

test('failures: missing CLI, busy port, time limit, expired login', async () => {
  const missing = await signedInServer({ programs: { wrangler: null, vercel: null } });
  try {
    assert.deepEqual((await missing.call('/cloudflare')).body, { state: 'missing' });
    assert.deepEqual((await missing.call('/vercel')).body, { state: 'missing' });
    const refused = await missing.call('/cloudflare/login', {});
    assert.deepEqual([refused.status, refused.body.code], [409, 'WRANGLER_UNAVAILABLE']);
    assert.equal((await missing.call('/vercel/logout', {})).body.code, 'VERCEL_UNAVAILABLE');
  } finally {
    await missing.close();
  }

  const cloudflare = async (state, reason, loginLimitMs) => {
    fake(state);
    const app = await signedInServer({ programs: { wrangler: FAKE.cloudflare }, loginLimitMs });
    try {
      await app.call('/cloudflare/login', {});
      assert.deepEqual(await ended(app, 'cloudflare'), {
        state: 'disconnected',
        job: { state: 'failed', reason },
      });
    } finally {
      await app.close();
    }
  };
  await cloudflare({ portBusy: true }, 'CLOUDFLARE_PORT_BUSY');
  await cloudflare({ ownTimeout: true }, 'CLOUDFLARE_LOGIN_TIMEOUT');
  await cloudflare({}, 'CLOUDFLARE_LOGIN_TIMEOUT', 300);

  fake({ login: 'octo-cat', expired: true });
  const programs = { wrangler: FAKE.cloudflare, vercel: FAKE.vercel };
  const expired = await signedInServer({ programs });
  try {
    assert.deepEqual((await expired.call('/cloudflare')).body, { state: 'expired' });
    assert.deepEqual((await expired.call('/vercel')).body, { state: 'expired' });
  } finally {
    await expired.close();
  }
});

test('wrangler and vercel run without token variables, redirects or CI, and outside any project', async () => {
  const DROPPED = {
    wrangler: [
      'CLOUDFLARE_API_TOKEN',
      'CF_API_TOKEN',
      'CLOUDFLARE_API_KEY',
      'cf_api_key',
      'CLOUDFLARE_EMAIL',
      'CF_EMAIL',
      'WRANGLER_AUTH_DOMAIN',
      'WRANGLER_AUTH_URL',
      'WRANGLER_CLIENT_ID',
      'WRANGLER_TOKEN_URL',
      'WRANGLER_REVOKE_URL',
      'CLOUDFLARE_COMPLIANCE_REGION',
      'CI',
    ],
    vercel: [
      'VERCEL_TOKEN',
      'VERCEL_AUTH_TOKEN',
      'VERCEL_OIDC_TOKEN',
      'VERCEL_OIDC_TOKEN_FILE',
      'CI',
    ],
  };
  const ADDED = {
    wrangler: { WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' },
    vercel: { VERCEL_TELEMETRY_DISABLED: '1' },
  };
  const cli = fake();
  const app = await signedInServer({
    programs: { wrangler: FAKE.cloudflare, vercel: FAKE.vercel },
    // Of the variables for the temporary folder, the one that Node does not take first.
    env: {
      TMP: cli.folder,
      ...Object.fromEntries(
        Object.values(DROPPED).flatMap((names) => names.map((it) => [it, '1'])),
      ),
    },
    cwd: cli.folder,
  });
  try {
    await app.call('/cloudflare');
    await app.call('/vercel');
  } finally {
    await app.close();
  }
  const seen = cli.seen();
  assert.deepEqual(
    seen.map(({ name }) => name),
    ['wrangler', 'vercel'],
  );
  for (const { name, cwd, env } of seen) {
    assert.deepEqual(changedFrom(app, env), {
      ...Object.fromEntries(DROPPED[name].map((it) => [it.toUpperCase(), null])),
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      ...ADDED[name],
    });
    assert.equal(realpathSync(cwd), realpathSync(tmpdir()));
  }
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
