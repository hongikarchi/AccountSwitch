// #202: a scoped Cloudflare deploy token in the 키 tab, keys put into GitHub Actions secrets with
// `secret.mjs gh-secret`, keys saved with `secret.mjs set` through the running engine, and a value
// moved from an ego lite page with `ego-save.mjs`. Every value here is made up for the test; gh
// and ego-browser are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_SECRETS, SecretStore } from '../src/core/secret-store.ts';
import { startServer } from '../src/server/server.ts';
import { nameProblem } from '../src/ui/secrets-logic.ts';

const SCRIPTS = new URL('../setup-content/claude/skills/secret-store/scripts/', import.meta.url);
const READER = fileURLToPath(new URL('secret.mjs', SCRIPTS));
const SAVE = fileURLToPath(new URL('ego-save.mjs', SCRIPTS));
const FAKE_SECURITY = fileURLToPath(new URL('./fake-security.mjs', import.meta.url));
const FAKE_GH = fileURLToPath(new URL('./fake-gh-secret.mjs', import.meta.url));
const FAKE_EGO = fileURLToPath(new URL('./fake-ego-save.mjs', import.meta.url));
const TOKEN = 'fakeCfToken_0000000000000000000000000000-test';
const PASS = 'fake share "pass" \\ $HOME 가나다';

async function store() {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-deploy-'));
  process.env.FAKE_KEYCHAIN_FILE = join(directory, 'fake-keychain.json');
  return {
    directory,
    store: new SecretStore({ directory, platform: 'darwin', security: FAKE_SECURITY }),
  };
}

function node(script, directory, args, { input, env } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      ACCOUNTSWITCH_DATA: directory,
      ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY,
      ...env,
    },
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function assertNoValue(text, label) {
  for (const value of [TOKEN, PASS, 'fakeCfToken', 'fake share'])
    assert.ok(!text.includes(value), `${label} holds a value`);
}

/** The engine running on a scratch data folder, with the launch link a second start reads. */
async function running(directory) {
  const app = await startServer({
    directory,
    secretStore: { platform: 'darwin', security: FAKE_SECURITY },
  });
  writeFileSync(
    join(directory, 'launch.json'),
    JSON.stringify({ url: app.launchUrl, pid: process.pid }),
  );
  return app;
}

test('the two Cloudflare deploy names are allowed, nothing else of Cloudflare', async () => {
  const { directory, store: secrets } = await store();
  for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
    const known = KNOWN_SECRETS.find((entry) => entry.name === name);
    assert.equal(known?.kind, 'key', `${name} is a known key`);
    assert.match(known.url, /^https:\/\/dash\.cloudflare\.com/);
    assert.equal(nameProblem(name, []), '', `${name} on the page`);
    await secrets.save({ name, kind: 'key', value: TOKEN });
  }
  assert.match(KNOWN_SECRETS.find((e) => e.name === 'CLOUDFLARE_API_TOKEN').description, /Workers/);
  const list = await secrets.list();
  assert.ok(list.entries.find((e) => e.name === 'CLOUDFLARE_API_TOKEN').stored);
  for (const name of [
    'CLOUDFLARE_API_KEY',
    'CLOUDFLARE_EMAIL',
    'CLOUDFLARE_API_TOKEN2',
    'CLOUDFLARE_ACCOUNT_IDS',
    'CF_API_TOKEN',
    'CF_ACCOUNT_ID',
  ]) {
    await assert.rejects(secrets.save({ name, kind: 'key', value: TOKEN }), {
      code: 'SECRET_NAME_RESERVED',
    });
    assert.notEqual(nameProblem(name, []), '', `${name} on the page`);
  }
  for (const site of ['https://dash.cloudflare.com', 'https://cloudflare.com'])
    await assert.rejects(
      secrets.save({ name: 'CF_SITE', kind: 'login', site, id: 'x', password: 'y' }),
      { code: 'SECRET_NAME_RESERVED' },
    );
  await assert.rejects(
    secrets.save({
      name: 'SOME_LOGIN',
      kind: 'login',
      site: 'https://dash.cloudflare.com',
      id: 'x',
      password: 'y',
    }),
    { code: 'SECRET_SITE_RESERVED' },
  );
  assert.ok(!readFileSync(join(directory, 'secrets.json'), 'utf8').includes(TOKEN));
});

test('gh-secret hands each value to gh on standard input only, and prints none', async () => {
  const { directory, store: secrets } = await store();
  await secrets.save({ name: 'CLOUDFLARE_API_TOKEN', kind: 'key', value: TOKEN });
  await secrets.save({ name: 'SHARE_PASSWORD', kind: 'key', value: PASS });
  const log = join(directory, 'gh.log');
  const env = { ACCOUNTSWITCH_SECRET_GH: FAKE_GH, FAKE_GH_SECRET_LOG: log };
  const result = node(
    READER,
    directory,
    ['gh-secret', 'CLOUDFLARE_API_TOKEN', 'SHARE_PASSWORD=PAGE_PASSWORD', '--repo', 'owner/site'],
    { env },
  );
  assert.equal(result.code, 0, result.err);
  assertNoValue(result.out + result.err, 'output');
  assert.match(result.out, /set CLOUDFLARE_API_TOKEN in owner\/site/);
  assert.match(result.out, /set PAGE_PASSWORD in owner\/site from SHARE_PASSWORD/);
  assert.match(result.err, /Set Actions secret \(echo \*\*\*\)/);
  const calls = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    calls.map((call) => call.args),
    [
      ['secret', 'set', 'CLOUDFLARE_API_TOKEN', '--app', 'actions', '--repo', 'owner/site'],
      ['secret', 'set', 'PAGE_PASSWORD', '--app', 'actions', '--repo', 'owner/site'],
    ],
  );
  // Exactly the value, no line ending added; never on the command line.
  assert.deepEqual(
    calls.map((call) => call.input),
    [TOKEN, PASS.trim()],
  );
  for (const call of calls) assertNoValue(call.args.join(' '), 'arguments');

  // Refusals, before gh runs.
  const before = readFileSync(log, 'utf8');
  for (const args of [
    ['gh-secret', 'CLOUDFLARE_API_TOKEN'],
    ['gh-secret', 'CLOUDFLARE_API_TOKEN', '--repo', 'not a repo'],
    ['gh-secret', 'CLOUDFLARE_API_TOKEN=GITHUB_TOKEN', '--repo', 'owner/site'],
    ['gh-secret', 'CLOUDFLARE_API_TOKEN=bad-name', '--repo', 'owner/site'],
  ])
    assert.equal(node(READER, directory, args, { env }).code, 2, args.join(' '));
  const missing = node(READER, directory, ['gh-secret', 'NOT_THERE', '--repo', 'owner/site'], {
    env,
  });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /NOT_THERE is not stored/);
  assert.equal(readFileSync(log, 'utf8'), before, 'gh did not run');

  // gh failing: a plain line, still no value.
  const failed = node(
    READER,
    directory,
    ['gh-secret', 'CLOUDFLARE_API_TOKEN', '--repo', 'owner/site'],
    {
      env: { ...env, FAKE_GH_SECRET_EXIT: '1' },
    },
  );
  assert.equal(failed.code, 1);
  assertNoValue(failed.out + failed.err, 'failed output');
});

test('gh-secret refuses a site login', async () => {
  const { directory, store: secrets } = await store();
  await secrets.save({ name: 'NGII_LOGIN', kind: 'login', id: 'someone', password: PASS });
  const result = node(READER, directory, ['gh-secret', 'NGII_LOGIN', '--repo', 'owner/site'], {
    env: { ACCOUNTSWITCH_SECRET_GH: FAKE_GH, FAKE_GH_SECRET_LOG: join(directory, 'gh.log') },
  });
  assert.equal(result.code, 2);
  assert.ok(!existsSync(join(directory, 'gh.log')));
  assertNoValue(result.out + result.err, 'output');
});

test('set saves a key from standard input through the running engine', async () => {
  const { directory } = await store();
  const missing = node(READER, directory, ['set', 'CLOUDFLARE_ACCOUNT_ID'], { input: TOKEN });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /AccountSwitch is not running/);
  assertNoValue(missing.out + missing.err, 'output');

  const app = await running(directory);
  try {
    // Run asynchronously: the engine answers in this same process.
    const saved = await nodeAsync(
      READER,
      directory,
      ['set', 'CLOUDFLARE_ACCOUNT_ID'],
      TOKEN + '\n',
    );
    assert.equal(saved.code, 0, saved.err);
    assert.equal(saved.out, 'saved CLOUDFLARE_ACCOUNT_ID\n');
    assertNoValue(saved.out + saved.err, 'output');
    assert.equal(node(READER, directory, ['get', 'CLOUDFLARE_ACCOUNT_ID']).out, TOKEN);

    const refused = await nodeAsync(READER, directory, ['set', 'CLOUDFLARE_API_KEY'], TOKEN);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /kept for an account login/);
    const login = await nodeAsync(READER, directory, ['set', 'NGII_LOGIN'], TOKEN);
    assert.equal(login.code, 1);
    assert.match(login.err, /site login/);
    assertNoValue(refused.err + login.err, 'refusals');
    assert.equal((await nodeAsync(READER, directory, ['set', 'MY_KEY'], '')).code, 2);
  } finally {
    await app.close();
  }
});

test('ego-save moves the one value the page script hands over into the store, unseen', async () => {
  const { directory } = await store();
  const script = join(directory, 'save.js');
  writeFileSync(
    script,
    'const page = (await useTaskSpace("t")).page("p1");\nawait egoSave(page, /[A-Za-z0-9_-]{40,}/);\n',
  );
  const ego = ['--ego', process.execPath, '--ego-arg', FAKE_EGO];
  const app = await running(directory);
  try {
    const run = (env, args = []) =>
      nodeAsync(
        SAVE,
        directory,
        ['CLOUDFLARE_API_TOKEN', '--host', 'dash.cloudflare.com', script, ...ego, ...args],
        '',
        {
          FAKE_EGO_VALUE: TOKEN,
          ...env,
        },
      );
    const saved = await run({});
    assert.equal(saved.code, 0, saved.err);
    assert.match(saved.out, /host:dash\.cloudflare\.com/);
    assert.match(saved.out, /page says \*\*\*/);
    assert.match(saved.out, /saved CLOUDFLARE_API_TOKEN in the 키 tab/);
    assert.doesNotMatch(saved.out, /EGO_SAVE_/);
    assertNoValue(saved.out + saved.err, 'output');
    assert.equal(node(READER, directory, ['get', 'CLOUDFLARE_API_TOKEN']).out, TOKEN);

    // ego lite 0.6 prints console.log on standard error: the mark is found and dropped there too.
    const secrets = new SecretStore({ directory, platform: 'darwin', security: FAKE_SECURITY });
    await secrets.remove('CLOUDFLARE_API_TOKEN');
    const onStderr = await run({ FAKE_EGO_STDERR: '1' });
    assert.equal(onStderr.code, 0, onStderr.err);
    assert.doesNotMatch(onStderr.out + onStderr.err, /EGO_SAVE_/);
    assertNoValue(onStderr.out + onStderr.err, 'output with the mark on standard error');
    assert.equal(node(READER, directory, ['get', 'CLOUDFLARE_API_TOKEN']).out, TOKEN);

    // Not exactly one value, or ego failing: nothing is saved.
    await secrets.remove('CLOUDFLARE_API_TOKEN');
    for (const env of [{ FAKE_EGO_TIMES: '0' }, { FAKE_EGO_TIMES: '2' }, { FAKE_EGO_EXIT: '3' }]) {
      const result = await run(env);
      assert.notEqual(result.code, 0, JSON.stringify(env));
      assertNoValue(result.out + result.err, JSON.stringify(env));
      assert.equal(node(READER, directory, ['get', 'CLOUDFLARE_API_TOKEN']).code, 1);
    }
  } finally {
    await app.close();
  }
  // A script without egoSave, a bad host or name: usage mistakes, ego never started.
  const plain = join(directory, 'plain.js');
  writeFileSync(plain, 'console.log(1);\n');
  for (const args of [
    ['CLOUDFLARE_API_TOKEN', '--host', 'dash.cloudflare.com', plain],
    ['CLOUDFLARE_API_TOKEN', '--host', 'https://dash.cloudflare.com', script],
    ['lower', '--host', 'dash.cloudflare.com', script],
  ])
    assert.equal(node(SAVE, directory, [...args, ...ego]).code, 2, args.join(' '));
});

function nodeAsync(script, directory, args, input, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: {
        ...process.env,
        ACCOUNTSWITCH_DATA: directory,
        ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY,
        ...env,
      },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}
