// #202, #209: Cloudflare deploy tokens in the 키 tab, one per Cloudflare account
// (CLOUDFLARE_API_TOKEN_<ACCOUNT>); a project's account read from its wrangler config; keys put
// into GitHub Actions secrets with `secret.mjs gh-secret`, handed to a program with `run`, saved
// and removed through the running engine, and moved from an ego lite page with `ego-save.mjs`.
// Every value here is made up for the test; gh, ego-browser and Cloudflare's API are fakes.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listen } from '../src/server/listen.ts';
import { engineTests, openPage, startEngine } from './helpers/engine/start-engine.mjs';
import { FAKE_SECURITY, openStore, writeStore } from './helpers/key-store.mjs';
import {
  cloudflareLabel,
  cloudflareLabelProblem,
  nameProblem,
} from '../src/ui/keys/secrets-logic.ts';

const { test } = engineTests(import.meta);

const SCRIPTS = new URL('../setup-content/claude/skills/secret-store/scripts/', import.meta.url);
const READER = fileURLToPath(new URL('secret.mjs', SCRIPTS));
const SAVE = fileURLToPath(new URL('ego-save.mjs', SCRIPTS));
const FAKE_GH = fileURLToPath(new URL('./helpers/fake-gh-secret.mjs', import.meta.url));
const FAKE_EGO = fileURLToPath(new URL('./helpers/fake-ego-save.mjs', import.meta.url));
const TOKEN = 'fakeCfToken_0000000000000000000000000000-test';
const OTHER = 'fakeCfOther_1111111111111111111111111111-test';
const PASS = 'fake share "pass" \\ $HOME 가나다';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TEAM = 'CLOUDFLARE_API_TOKEN_TEAM';
const SPARE = 'CLOUDFLARE_API_TOKEN_SPARE';

const scratches = [];
// A program a test started can hold a file a moment longer on Windows.
after(() =>
  scratches.forEach((folder) =>
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  ),
);

/** A data folder on the fake keychain, with what the user has saved in it. */
async function folderWith(...entries) {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-deploy-'));
  scratches.push(directory);
  process.env.FAKE_KEYCHAIN_FILE = join(directory, 'fake-keychain.json');
  if (entries.length) writeStore(directory, process.env.FAKE_KEYCHAIN_FILE, entries);
  return directory;
}

const baseEnv = (directory, env = {}) => ({
  ...process.env,
  ACCOUNTSWITCH_DATA: directory,
  ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY,
  ...env,
});

function node(script, directory, args, { input, env } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    env: baseEnv(directory, env),
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

/** The same, without blocking: an engine or fake API in this process has to answer. */
function nodeAsync(script, directory, args, input = '', env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: baseEnv(directory, env) });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

function assertNoValue(text, label) {
  for (const value of [TOKEN, OTHER, PASS, 'fakeCf', 'fake share'])
    assert.ok(!text.includes(value), `${label} holds a value`);
}

const onFakeKeychain = (directory) => ({
  directory,
  standIns: { programs: { security: FAKE_SECURITY } },
});
/** The engine running on a scratch data folder, with the launch link a second start reads. */
const running = (directory) => startEngine(onFakeKeychain(directory));

/** Cloudflare's account-token check, passing only `tokens[account]`, and the calls it got. */
async function fakeCloudflare(tokens) {
  const calls = [];
  const server = await listen((request, response) => {
    const account = /^\/client\/v4\/accounts\/([0-9a-f]{32})\/tokens\/verify$/.exec(
      request.url,
    )?.[1];
    const bearer = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    calls.push(account);
    const ok = !!account && tokens[account] === bearer;
    response.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify(
        ok
          ? { success: true, result: { id: 'x', status: 'active' } }
          : { success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] },
      ),
    );
  });
  const api = `http://127.0.0.1:${server.address().port}/client/v4`;
  return { api, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** A project folder whose wrangler config names `account`. */
function project(directory, file, text) {
  const folder = join(directory, `project-${Math.random().toString(36).slice(2)}`);
  mkdirSync(folder);
  if (file) writeFileSync(join(folder, file), text);
  return folder;
}

test('a deploy token per Cloudflare account is allowed, nothing else of Cloudflare', async (t) => {
  const directory = await folderWith();
  const secrets = await openStore(onFakeKeychain(directory));
  t.after(() => secrets.close());
  for (const name of [TEAM, 'CLOUDFLARE_API_TOKEN_A1', 'CLOUDFLARE_API_TOKEN_' + 'X'.repeat(43)]) {
    assert.equal(nameProblem(name, []), '', `${name} on the page`);
    await secrets.save({ name, kind: 'key', value: TOKEN });
  }
  const { entries } = await secrets.list();
  const row = entries.find((entry) => entry.name === TEAM);
  assert.equal(row.stored, true);
  assert.equal(row.known, false);
  assert.match(row.title, /Cloudflare 배포용 토큰 · TEAM/);
  assert.match(row.description, /Workers/);
  assert.match(row.url, /^https:\/\/dash\.cloudflare\.com\//);
  assert.ok(!entries.some((entry) => entry.known && entry.name.startsWith('CLOUDFLARE_')));
  await assert.rejects(
    secrets.save({
      name: TEAM,
      kind: 'login',
      site: 'https://example.com',
      id: 'x',
      password: 'y',
    }),
    { code: 'SECRET_KIND_FIXED' },
  );
  for (const name of [
    'CLOUDFLARE_API_TOKEN', // the plain names of #202: listed if stored before, never saved again
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_ACCOUNT_ID_TEAM',
    'CLOUDFLARE_API_TOKEN_',
    'CLOUDFLARE_API_TOKEN__X',
    'CLOUDFLARE_API_TOKEN_' + 'X'.repeat(44),
    'CLOUDFLARE_API_TOKENX',
    'CLOUDFLARE_API_KEY_X',
    'CLOUDFLARE_EMAIL_X',
    'CF_API_TOKEN_X',
  ]) {
    await assert.rejects(
      secrets.save({ name, kind: 'key', value: TOKEN }),
      { code: /^(SECRET_NAME_(RESERVED|INVALID)|INVALID_INPUT)$/ },
      name,
    );
    assert.notEqual(nameProblem(name, []), '', `${name} on the page`);
  }
  for (const site of ['https://dash.cloudflare.com', 'https://cloudflare.com'])
    await assert.rejects(
      secrets.save({ name: 'SOME_LOGIN', kind: 'login', site, id: 'x', password: 'y' }),
      { code: 'SECRET_SITE_RESERVED' },
    );
  assert.ok(!readFileSync(join(directory, 'secrets.json'), 'utf8').includes(TOKEN));

  // The page's add form: the label is upper-cased and checked like the engine checks the name.
  assert.equal(cloudflareLabel('my-team 2'), 'MY_TEAM_2');
  assert.equal(cloudflareLabelProblem('NEW', [TEAM]), '');
  assert.match(cloudflareLabelProblem('TEAM', [TEAM]), /이미/);
  assert.match(cloudflareLabelProblem('_X', []), /계정 이름/);
});

test('cloudflare-account reads the one account_id of the project’s wrangler config', async () => {
  const directory = await folderWith();
  const toml = project(
    directory,
    'wrangler.toml',
    `name = "site"\naccount_id = "${ACCOUNT}"\n\n[env.staging]\naccount_id = "ffffffffffffffffffffffffffffffff"\n`,
  );
  assert.equal(node(READER, directory, ['cloudflare-account', toml]).out, ACCOUNT + '\n');
  const jsonc = project(
    directory,
    'wrangler.jsonc',
    `{\n  // the team's account\n  "name": "site",\n  "account_id": "${ACCOUNT}"\n}\n`,
  );
  assert.equal(node(READER, directory, ['cloudflare-account', jsonc]).out, ACCOUNT + '\n');
  const none = node(READER, directory, ['cloudflare-account', project(directory)]);
  assert.equal(none.code, 1);
  assert.match(none.err, /names no Cloudflare account/);
  const two = project(
    directory,
    'wrangler.json',
    `{"account_id":"${ACCOUNT}","env":{"x":{"account_id":"ffffffffffffffffffffffffffffffff"}}}`,
  );
  assert.equal(node(READER, directory, ['cloudflare-account', two]).code, 2);
  const bad = project(directory, 'wrangler.toml', 'account_id = "not-an-id"\n');
  assert.equal(node(READER, directory, ['cloudflare-account', bad]).code, 2);
});

test('the project’s account picks its token; gh and run get the plain names, no value printed', async () => {
  const entries = [
    { name: TEAM, kind: 'key', value: TOKEN },
    { name: SPARE, kind: 'key', value: OTHER },
    { name: 'SHARE_PASSWORD', kind: 'key', value: PASS },
  ];
  const directory = await folderWith(...entries);
  const folder = project(directory, 'wrangler.toml', `account_id = "${ACCOUNT}"\n`);
  const cloudflare = await fakeCloudflare({ [ACCOUNT]: TOKEN });
  const log = join(directory, 'gh.log');
  const env = {
    ACCOUNTSWITCH_SECRET_CLOUDFLARE_API: cloudflare.api,
    ACCOUNTSWITCH_SECRET_GH: FAKE_GH,
    FAKE_GH_SECRET_LOG: log,
  };
  try {
    const found = await nodeAsync(READER, directory, ['cloudflare-token', folder], '', env);
    assert.equal(found.code, 0, found.err);
    assert.equal(found.out, TEAM + '\n');
    assert.deepEqual(cloudflare.calls, [ACCOUNT, ACCOUNT], 'both tokens were checked');

    const pushed = await nodeAsync(
      READER,
      directory,
      ['gh-secret', '--cloudflare', folder, 'SHARE_PASSWORD=PAGE_PASSWORD', '--repo', 'owner/site'],
      '',
      env,
    );
    assert.equal(pushed.code, 0, pushed.err);
    assertNoValue(pushed.out + pushed.err, 'gh-secret output');
    assert.match(pushed.err, /CLOUDFLARE_API_TOKEN_TEAM is the token of the project's account/);
    assert.match(
      pushed.out,
      /set CLOUDFLARE_API_TOKEN in owner\/site from CLOUDFLARE_API_TOKEN_TEAM/,
    );
    assert.match(pushed.out, /set CLOUDFLARE_ACCOUNT_ID in owner\/site from the project/);
    assert.match(pushed.out, /set PAGE_PASSWORD in owner\/site from SHARE_PASSWORD/);
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      calls.map((call) => [call.args[2], call.input]),
      [
        ['CLOUDFLARE_API_TOKEN', TOKEN],
        ['CLOUDFLARE_ACCOUNT_ID', ACCOUNT],
        ['PAGE_PASSWORD', PASS],
      ],
    );
    for (const call of calls) assertNoValue(call.args.join(' '), 'arguments');

    // run: wrangler gets the plain names in its environment, and nothing is printed.
    const seen = join(directory, 'seen.json');
    const ran = await nodeAsync(
      READER,
      directory,
      [
        'run',
        '--cloudflare',
        folder,
        'SHARE_PASSWORD=PAGE_PASSWORD',
        '--',
        process.execPath,
        '-e',
        `require('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ token: process.env.CLOUDFLARE_API_TOKEN, account: process.env.CLOUDFLARE_ACCOUNT_ID, page: process.env.PAGE_PASSWORD, team: process.env.${TEAM} ?? null }))`,
      ],
      '',
      env,
    );
    assert.equal(ran.code, 0, ran.err);
    assertNoValue(ran.out + ran.err, 'run output');
    assert.deepEqual(JSON.parse(readFileSync(seen, 'utf8')), {
      token: TOKEN,
      account: ACCOUNT,
      page: PASS,
      team: null,
    });

    // No token of that account, or two: refused before gh runs.
    const before = readFileSync(log, 'utf8');
    const elsewhere = project(directory, 'wrangler.toml', `account_id = "${'a'.repeat(32)}"\n`);
    const none = await nodeAsync(
      READER,
      directory,
      ['gh-secret', '--cloudflare', elsewhere, '--repo', 'owner/site'],
      '',
      env,
    );
    assert.equal(none.code, 1);
    assert.match(none.err, /no token .* is for this project's Cloudflare account \(2 checked\)/);
    const copy = { name: 'CLOUDFLARE_API_TOKEN_COPY', kind: 'key', value: TOKEN };
    writeStore(directory, process.env.FAKE_KEYCHAIN_FILE, [...entries, copy]);
    const both = await nodeAsync(READER, directory, ['cloudflare-token', folder], '', env);
    assert.equal(both.code, 1);
    assert.match(both.err, /CLOUDFLARE_API_TOKEN_TEAM, CLOUDFLARE_API_TOKEN_COPY are all tokens/);
    assertNoValue(none.err + both.err, 'refusals');
    assert.equal(readFileSync(log, 'utf8'), before, 'gh did not run');
  } finally {
    await cloudflare.close();
  }
  // Cloudflare out of reach: said so, not taken for "no token".
  const away = await nodeAsync(READER, directory, ['cloudflare-token', folder], '', {
    ACCOUNTSWITCH_SECRET_CLOUDFLARE_API: cloudflare.api,
  });
  assert.equal(away.code, 1);
  assert.match(away.err, /could not be reached/);
});

test('gh-secret hands named values to gh on standard input only, and prints none', async () => {
  const directory = await folderWith(
    { name: TEAM, kind: 'key', value: TOKEN },
    { name: 'SHARE_PASSWORD', kind: 'key', value: PASS },
  );
  const log = join(directory, 'gh.log');
  const env = { ACCOUNTSWITCH_SECRET_GH: FAKE_GH, FAKE_GH_SECRET_LOG: log };
  const result = node(
    READER,
    directory,
    ['gh-secret', `${TEAM}=CLOUDFLARE_API_TOKEN`, 'SHARE_PASSWORD', '--repo', 'owner/site'],
    { env },
  );
  assert.equal(result.code, 0, result.err);
  assertNoValue(result.out + result.err, 'output');
  assert.match(result.err, /Set Actions secret \(echo \*\*\*\)/);
  const calls = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    calls.map((call) => call.args),
    [
      ['secret', 'set', 'CLOUDFLARE_API_TOKEN', '--app', 'actions', '--repo', 'owner/site'],
      ['secret', 'set', 'SHARE_PASSWORD', '--app', 'actions', '--repo', 'owner/site'],
    ],
  );
  // Exactly the value, no line ending added; never on the command line.
  assert.deepEqual(
    calls.map((call) => call.input),
    [TOKEN, PASS],
  );

  const before = readFileSync(log, 'utf8');
  for (const args of [
    ['gh-secret', TEAM],
    ['gh-secret', TEAM, '--repo', 'not a repo'],
    ['gh-secret', `${TEAM}=GITHUB_TOKEN`, '--repo', 'owner/site'],
    ['gh-secret', `${TEAM}=bad-name`, '--repo', 'owner/site'],
    ['gh-secret', '--cloudflare', '--repo', 'owner/site'],
  ])
    assert.equal(node(READER, directory, args, { env }).code, 2, args.join(' '));
  const missing = node(READER, directory, ['gh-secret', 'NOT_THERE', '--repo', 'owner/site'], {
    env,
  });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /NOT_THERE is not stored/);
  assert.equal(readFileSync(log, 'utf8'), before, 'gh did not run');

  const failed = node(READER, directory, ['gh-secret', TEAM, '--repo', 'owner/site'], {
    env: { ...env, FAKE_GH_SECRET_EXIT: '1' },
  });
  assert.equal(failed.code, 1);
  assertNoValue(failed.out + failed.err, 'failed output');
});

test('gh-secret and run refuse a site login', async () => {
  const directory = await folderWith({
    name: 'NGII_LOGIN',
    kind: 'login',
    site: 'https://map.ngii.go.kr',
    id: 'someone',
    password: PASS,
  });
  const env = { ACCOUNTSWITCH_SECRET_GH: FAKE_GH, FAKE_GH_SECRET_LOG: join(directory, 'gh.log') };
  const result = node(READER, directory, ['gh-secret', 'NGII_LOGIN', '--repo', 'owner/site'], {
    env,
  });
  assert.equal(result.code, 2);
  assert.ok(!existsSync(join(directory, 'gh.log')));
  const ran = node(READER, directory, ['run', 'NGII_LOGIN', '--', process.execPath, '-e', '1']);
  assert.equal(ran.code, 2);
  assertNoValue(result.out + result.err + ran.out + ran.err, 'output');
});

test('set and remove go through the running engine', async () => {
  const directory = await folderWith();
  const missing = node(READER, directory, ['set', TEAM], { input: TOKEN });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /AccountSwitch is not running/);
  assertNoValue(missing.out + missing.err, 'output');

  const app = await running(directory);
  try {
    const saved = await nodeAsync(READER, directory, ['set', TEAM], TOKEN + '\n');
    assert.equal(saved.code, 0, saved.err);
    assert.equal(saved.out, `saved ${TEAM}\n`);
    assertNoValue(saved.out + saved.err, 'output');
    assert.equal(node(READER, directory, ['get', TEAM]).out, TOKEN);

    const refused = await nodeAsync(READER, directory, ['set', 'CLOUDFLARE_API_TOKEN'], TOKEN);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /kept for an account login/);
    const login = await nodeAsync(READER, directory, ['set', 'NGII_LOGIN'], TOKEN);
    assert.equal(login.code, 1);
    assert.match(login.err, /site login/);
    assertNoValue(refused.err + login.err, 'refusals');
    assert.equal((await nodeAsync(READER, directory, ['set', 'MY_KEY'], '')).code, 2);

    const removed = await nodeAsync(READER, directory, ['remove', TEAM]);
    assert.equal(removed.code, 0, removed.err);
    assert.equal(removed.out, `removed ${TEAM}\n`);
    assert.equal(node(READER, directory, ['get', TEAM]).code, 1);
    const gone = await nodeAsync(READER, directory, ['remove', TEAM]);
    assert.equal(gone.code, 1);
  } finally {
    await app.close();
  }
});

/** Takes the right to read a file from everybody, and gives it back. */
function unreadable(file, yes = true) {
  if (process.platform !== 'win32') return chmodSync(file, yes ? 0 : 0o600);
  const change = yes ? ['/deny', '*S-1-1-0:(R)'] : ['/remove:d', '*S-1-1-0'];
  execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, [file, ...change, '/Q']);
}

test('a launch file this user may not read is not called an app that is off', async () => {
  const directory = await folderWith();
  const file = join(directory, 'launch.json');
  writeFileSync(file, '{}');
  unreadable(file);
  const refused = node(READER, directory, ['set', TEAM], { input: TOKEN });
  unreadable(file, false);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /^secret-store: this user may not read .+\n$/);
  assertNoValue(refused.out + refused.err, 'output');
});

test('set sends only to the process that launch.json names, straight to 127.0.0.1', async () => {
  const directory = await folderWith();
  const file = join(directory, 'launch.json');
  // Something that counts what it is sent: as the program on the port, then as a proxy.
  let received = 0;
  const other = createTcpServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (data) => {
      received += data.length;
      socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
    });
  });
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  const { port } = other.address();
  const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const app = await running(directory);
  const { url } = JSON.parse(readFileSync(file, 'utf8'));
  const [, appPort, token] = /:(\d+)\/#(.+)$/.exec(url);
  try {
    for (const launch of [
      { url: `http://127.0.0.1:${port}/#${token}`, pid: idle.pid }, // it lives and does not listen
      { url, pid: idle.pid },
      { url: `http://localhost:${appPort}/#${token}`, pid: app.pid },
      { url: `http://127.0.0.1:${appPort}/x/#${token}`, pid: app.pid },
      { url, pid: String(app.pid) },
      { url },
    ]) {
      writeFileSync(file, JSON.stringify(launch));
      const refused = await nodeAsync(READER, directory, ['set', TEAM], TOKEN);
      assert.equal(refused.code, 1, JSON.stringify(launch));
      assert.match(refused.err, /AccountSwitch is not running/);
      assertNoValue(refused.out + refused.err, 'refusals');
    }
    assert.equal(received, 0, 'nothing was sent');
    assert.equal(node(READER, directory, ['get', TEAM]).code, 1);

    writeFileSync(file, JSON.stringify({ url, pid: app.pid }));
    const proxy = `http://127.0.0.1:${port}`;
    const saved = await nodeAsync(READER, directory, ['set', TEAM], TOKEN, {
      NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: proxy,
      http_proxy: proxy,
      NO_PROXY: '',
      no_proxy: '',
    });
    assert.equal(saved.code, 0, saved.err);
    assert.equal(received, 0, 'the proxy was not used');
  } finally {
    idle.kill();
    await app.close();
    await new Promise((resolve) => other.close(resolve));
  }
});

test('ego-save moves the one value the page script hands over into the store, unseen', async () => {
  const directory = await folderWith();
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
        [TEAM, '--host', 'dash.cloudflare.com', script, ...ego, ...args],
        '',
        { FAKE_EGO_VALUE: TOKEN, ...env },
      );
    const saved = await run({});
    assert.equal(saved.code, 0, saved.err);
    assert.match(saved.out, /host:dash\.cloudflare\.com/);
    assert.match(saved.out, /page says \*\*\*/);
    assert.match(saved.out, new RegExp(`saved ${TEAM} in the 키 tab`));
    assert.doesNotMatch(saved.out, /EGO_SAVE_/);
    assertNoValue(saved.out + saved.err, 'output');
    assert.equal(node(READER, directory, ['get', TEAM]).out, TOKEN);

    // ego lite 0.6 prints console.log on standard error: the mark is found and dropped there too.
    const ask = await openPage(app);
    const remove = () => ask('POST', '/api/v1/secrets/remove', { name: TEAM });
    assert.equal((await remove())[0], 200);
    const onStderr = await run({ FAKE_EGO_STDERR: '1' });
    assert.equal(onStderr.code, 0, onStderr.err);
    assert.doesNotMatch(onStderr.out + onStderr.err, /EGO_SAVE_/);
    assertNoValue(onStderr.out + onStderr.err, 'output with the mark on standard error');
    assert.equal(node(READER, directory, ['get', TEAM]).out, TOKEN);

    // Not exactly one value, or ego failing: nothing is saved.
    assert.equal((await remove())[0], 200);
    for (const env of [{ FAKE_EGO_TIMES: '0' }, { FAKE_EGO_TIMES: '2' }, { FAKE_EGO_EXIT: '3' }]) {
      const result = await run(env);
      assert.notEqual(result.code, 0, JSON.stringify(env));
      assertNoValue(result.out + result.err, JSON.stringify(env));
      assert.equal(node(READER, directory, ['get', TEAM]).code, 1);
    }
  } finally {
    await app.close();
  }
  // A script without egoSave, a bad host or name: usage mistakes, ego never started.
  const plain = join(directory, 'plain.js');
  writeFileSync(plain, 'console.log(1);\n');
  for (const args of [
    [TEAM, '--host', 'dash.cloudflare.com', plain],
    [TEAM, '--host', 'https://dash.cloudflare.com', script],
    ['lower', '--host', 'dash.cloudflare.com', script],
  ])
    assert.equal(node(SAVE, directory, [...args, ...ego]).code, 2, args.join(' '));
});
