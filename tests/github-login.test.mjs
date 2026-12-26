import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server/server.ts';
import { GitHubLogin, ghEnvironment, readStatus } from '../src/core/connections/github-login.ts';
import { incomplete, plan, readAccount, readValue } from '../src/core/connections/git-settings.ts';

// GitHub 연결 (SPEC 8.6) against a stand-in gh: the real sign-in never runs here.
const FAKE_GH = fileURLToPath(new URL('./fake-gh.mjs', import.meta.url));
// git is always the stand-in here, so no test can change this PC's real git configuration.
const FAKE_GIT = fileURLToPath(new URL('./fake-git.mjs', import.meta.url));
const TOKEN = 'gho_FAKEtokenFAKEtokenFAKEtokenFAKE0000';

function fakeGh(state = {}, git) {
  const folder = mkdtempSync(join(tmpdir(), 'accountswitch-gh-'));
  writeFileSync(join(folder, 'state.json'), JSON.stringify(state));
  if (git) writeFileSync(join(folder, 'git.json'), JSON.stringify(git));
  process.env.FAKE_GH_DIR = folder;
  return {
    folder,
    approve: () => writeFileSync(join(folder, 'approve'), ''),
    calls: () =>
      existsSync(join(folder, 'calls.log'))
        ? readFileSync(join(folder, 'calls.log'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : [],
    gitConfig: () =>
      existsSync(join(folder, 'git.json'))
        ? (JSON.parse(readFileSync(join(folder, 'git.json'), 'utf8')).config ?? {})
        : {},
    gitWrites: () =>
      existsSync(join(folder, 'git-calls.log'))
        ? readFileSync(join(folder, 'git-calls.log'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
            .filter((args) => args[2] !== '--get')
        : [],
  };
}

async function server(options) {
  const directory = mkdtempSync(join(tmpdir(), 'accountswitch-data-'));
  const logged = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  for (const name of Object.keys(original))
    console[name] = (...parts) => logged.push(parts.map(String).join(' '));
  const app = await startServer({ directory, github: { git: FAKE_GIT, ...options } });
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

/** How often gh and git were started so far: each start adds a line to a log. */
const started = () =>
  ['calls.log', 'git-calls.log']
    .map((name) => join(process.env.FAKE_GH_DIR, name))
    .filter((file) => existsSync(file))
    .reduce((sum, file) => sum + readFileSync(file, 'utf8').split('\n').length - 1, 0);

/**
 * Waits for `check`. After an approval the engine starts nine programs one after another (gh three
 * times, git six), and on a busy PC each start can take a second, so one limit for all of them
 * failed at random (#230). The limit is for one step, like the engine's own: it begins again
 * whenever the next program has started.
 */
async function until(check, stepMs = 15_000) {
  let steps = started();
  let end = Date.now() + stepMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    const now = started();
    if (now !== steps) {
      steps = now;
      end = Date.now() + stepMs;
    }
    if (Date.now() > end) throw new Error(`nothing happened for ${stepMs} ms after ${steps} steps`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Waits for the sign-in to end; a sign-in that ends another way fails at once, saying how. */
async function ended(app, state) {
  const body = await until(async () => {
    const { body } = await app.call('/github');
    return body.job && body.job.state !== 'running' ? body : undefined;
  });
  assert.equal(body.job.state, state, JSON.stringify(body));
  return body;
}

test('sign in: code shown, then connected by itself, and no token ever leaves the engine', async () => {
  const gh = fakeGh();
  process.env.GH_TOKEN = 'gho_fromTheEnvironment';
  const app = await server({ gh: FAKE_GH });
  try {
    assert.deepEqual((await app.call('/github')).body, { state: 'disconnected' });
    const started = await app.call('/github/login', {});
    assert.equal(started.status, 202);
    assert.equal(started.body.job.state, 'running');
    const waiting = await until(async () => {
      const { body } = await app.call('/github');
      return body.job?.code ? body : undefined;
    });
    assert.equal(waiting.job.code, 'AB12-CD34');
    assert.equal(waiting.job.copied, true);
    assert.equal((await app.call('/github/login', {})).body.code, 'GITHUB_BUSY');
    gh.approve();
    const done = await ended(app, 'succeeded');
    assert.deepEqual(done, { state: 'connected', login: 'octo-cat', job: { state: 'succeeded' } });

    const calls = gh.calls();
    const login = calls.find((item) => item.args[1] === 'login').args;
    for (const flag of ['--web', '--clipboard', '--skip-ssh-key'])
      assert.ok(login.includes(flag), flag);
    assert.deepEqual(login.slice(login.indexOf('--hostname'), login.indexOf('--hostname') + 2), [
      '--hostname',
      'github.com',
    ]);
    const after = calls.findIndex((item) => item.args[1] === 'login');
    assert.ok(calls.slice(after).some((item) => item.args[1] === 'setup-git'));
    assert.ok(
      calls.every((item) => !item.tokenEnv),
      'token variables reach gh',
    );

    for (const text of [...app.texts, ...app.logged]) assert.ok(!text.includes('gho_'), text);
    // Nothing of GitHub 연결 is written to the data folder: no 키 store, no file of its own.
    assert.deepEqual(readdirSync(app.directory), ['profiles']);
  } finally {
    delete process.env.GH_TOKEN;
    await app.close();
  }
});

test('sign out names the active login, and is refused when not connected', async () => {
  const gh = fakeGh({ login: 'octo-cat' });
  const app = await server({ gh: FAKE_GH });
  try {
    assert.equal((await app.call('/github')).body.state, 'connected');
    const out = await app.call('/github/logout', {});
    assert.equal(out.status, 200);
    assert.deepEqual(out.body, { state: 'disconnected' });
    const logout = gh.calls().find((item) => item.args[1] === 'logout').args;
    assert.deepEqual(logout.slice(2), ['--hostname', 'github.com', '--user', 'octo-cat']);
    assert.equal((await app.call('/github/logout', {})).body.code, 'GITHUB_NOT_CONNECTED');
  } finally {
    await app.close();
  }
});

test('gh missing points to the 설치 tab; cancel stops a sign-in; a failed one says so', async () => {
  const missing = await server({ gh: null });
  try {
    assert.deepEqual((await missing.call('/github')).body, { state: 'missing' });
    const refused = await missing.call('/github/login', {});
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'GH_UNAVAILABLE');
  } finally {
    await missing.close();
  }
  const gh = fakeGh({ failLogin: true });
  const app = await server({ gh: FAKE_GH });
  try {
    await app.call('/github/login', {});
    await until(async () => (await app.call('/github')).body.job?.code);
    const cancelled = await app.call('/github/cancel', {});
    assert.equal(cancelled.body.job.state, 'cancelled');
    assert.equal(cancelled.body.job.code, undefined);
    await app.call('/github/login', {});
    await until(async () => (await app.call('/github')).body.job?.code);
    gh.approve();
    const failed = await ended(app, 'failed');
    assert.equal(failed.job.reason, 'GITHUB_LOGIN_FAILED');
    assert.equal(failed.state, 'disconnected');
  } finally {
    await app.close();
  }
});

test('an old gh is reported as too old, not as signed out', async () => {
  fakeGh({ old: true, login: 'octo-cat' });
  const github = new GitHubLogin({ gh: FAKE_GH, git: FAKE_GIT });
  assert.deepEqual(await github.status(), { state: 'unknown', reason: 'GH_TOO_OLD' });
  await github.start();
  const status = await until(async () => {
    const now = await github.status();
    return now.job?.state === 'running' ? undefined : now;
  });
  assert.deepEqual(status.job, { state: 'failed', reason: 'GH_TOO_OLD' });
});

test('readStatus keeps only the active github.com login and its state', () => {
  const json = (entries) => JSON.stringify({ hosts: { 'github.com': entries } });
  assert.deepEqual(
    readStatus(
      0,
      json([
        { state: 'success', active: false, login: 'other', token: TOKEN },
        { state: 'success', active: true, login: 'octo-cat', token: TOKEN },
      ]),
      '',
    ),
    { state: 'connected', login: 'octo-cat' },
  );
  assert.deepEqual(readStatus(0, json([{ state: 'error', active: true, login: 'octo-cat' }]), ''), {
    state: 'expired',
    login: 'octo-cat',
  });
  assert.deepEqual(readStatus(0, json([{ state: 'timeout', active: true, login: 'a' }]), ''), {
    state: 'unknown',
    login: 'a',
    reason: 'GITHUB_STATUS_FAILED',
  });
  assert.deepEqual(readStatus(0, '{"hosts":{}}', 'not logged in'), { state: 'disconnected' });
  assert.equal(readStatus(0, 'garbage', '').state, 'unknown');
  assert.equal(readStatus(1, '{"hosts":{}}', '').state, 'unknown');
  assert.equal(
    readStatus(0, json([{ state: 'success', active: true, login: '<script>' }]), '').state,
    'unknown',
  );
});

test('gh runs without token variables and never prompts', () => {
  const env = ghEnvironment({ PATH: '/bin', GH_TOKEN: 'x', github_token: 'y', GH_HOST: 'h' });
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.github_token, undefined);
  assert.equal(env.GH_HOST, undefined);
  assert.equal(env.PATH, '/bin');
  assert.equal(env.GH_PROMPT_DISABLED, '1');
});

test('the page offers one button per state and names every reason in plain Korean', async () => {
  const { SERVICES, action, parseService, stateText } =
    await import('../src/ui/keys/service-logic.ts');
  const { remaining } = await import('../src/ui/shared/time-left.ts');
  const { errors } = await import('../src/ui/shared/gateway.ts');
  const gh = SERVICES.find((service) => service.id === 'github').missingState;
  assert.equal(action(parseService({ state: 'disconnected' })), 'connect');
  assert.equal(action(parseService({ state: 'connected', login: 'a' })), 'disconnect');
  assert.equal(action(parseService({ state: 'expired', login: 'a' })), 'disconnect');
  assert.equal(action(parseService({ state: 'unknown', login: 'a' })), 'disconnect');
  assert.equal(action(parseService({ state: 'unknown' })), 'connect');
  assert.equal(action(parseService({ state: 'missing' })), 'none');
  assert.equal(
    action(parseService({ state: 'disconnected', job: { state: 'running', code: 'AB12-CD34' } })),
    'none',
  );
  assert.equal(stateText(parseService({ state: 'connected', login: 'a' }), gh), '연결됨');
  assert.equal(stateText(parseService({ state: 'missing' }), gh), 'gh 없음');
  assert.equal(remaining(new Date(90_000).toISOString(), 0), '1:30');
  for (const code of [
    'GH_UNAVAILABLE',
    'GH_TOO_OLD',
    'GITHUB_BUSY',
    'GITHUB_NOT_CONNECTED',
    'GITHUB_LOGIN_FAILED',
    'GITHUB_LOGIN_TIMEOUT',
    'GITHUB_LOGOUT_FAILED',
    'GITHUB_STATUS_FAILED',
  ])
    assert.ok(errors[code], code);
  assert.match(errors.GH_UNAVAILABLE, /설치 탭/);
});

const LONGPATHS = process.platform === 'win32' ? { 'core.longpaths': 'true' } : {};

test('after a sign-in, git gets the account name and the noreply e-mail, only where empty', async () => {
  const gh = fakeGh({ name: 'Octo Cat' });
  const app = await server({ gh: FAKE_GH });
  try {
    await app.call('/github/login', {});
    await until(async () => (await app.call('/github')).body.job?.code);
    gh.approve();
    const done = await ended(app, 'succeeded');
    assert.equal(done.git, undefined);
    assert.deepEqual(gh.gitConfig(), {
      'user.name': 'Octo Cat',
      'user.email': '1234567+octo-cat@users.noreply.github.com',
      ...LONGPATHS,
    });
    const api = gh.calls().find((item) => item.args[0] === 'api').args;
    assert.deepEqual(api, ['api', 'user', '--hostname', 'github.com', '--jq', '{id,login,name}']);
    for (const text of [...app.texts, ...app.logged]) assert.ok(!text.includes('gho_'), text);
  } finally {
    await app.close();
  }

  // A name already there stays; only the empty e-mail is filled, and gh's login is the name.
  const kept = fakeGh({}, { config: { 'user.name': 'Someone Else' } });
  const second = await server({ gh: FAKE_GH });
  try {
    await second.call('/github/login', {});
    await until(async () => (await second.call('/github')).body.job?.code);
    kept.approve();
    await ended(second, 'succeeded');
    assert.deepEqual(kept.gitConfig(), {
      'user.name': 'Someone Else',
      'user.email': '1234567+octo-cat@users.noreply.github.com',
      ...LONGPATHS,
    });
  } finally {
    await second.close();
  }
});

test('a connected PC with empty git settings is told so, and filled only on the button', async () => {
  const gh = fakeGh({ login: 'octo-cat' });
  const app = await server({ gh: FAKE_GH });
  try {
    const before = (await app.call('/github')).body;
    assert.deepEqual(before, { state: 'connected', login: 'octo-cat', git: 'incomplete' });
    assert.deepEqual(gh.gitWrites(), [], 'the state check wrote to git');
    const filled = await app.call('/github/git', {});
    assert.equal(filled.status, 200);
    assert.deepEqual(filled.body, { state: 'connected', login: 'octo-cat' });
    assert.equal(gh.gitConfig()['user.name'], 'octo-cat');
    assert.equal(gh.gitConfig()['user.email'], '1234567+octo-cat@users.noreply.github.com');
  } finally {
    await app.close();
  }

  const out = fakeGh({});
  const signedOut = await server({ gh: FAKE_GH });
  try {
    assert.equal((await signedOut.call('/github/git', {})).body.code, 'GITHUB_NOT_CONNECTED');
    assert.deepEqual(out.gitWrites(), []);
  } finally {
    await signedOut.close();
  }

  fakeGh({ login: 'octo-cat' });
  const noGit = await server({ gh: FAKE_GH, git: null });
  try {
    assert.deepEqual((await noGit.call('/github')).body, { state: 'connected', login: 'octo-cat' });
    assert.equal((await noGit.call('/github/git', {})).body.code, 'GIT_UNAVAILABLE');
  } finally {
    await noGit.close();
  }

  // A config git cannot read: nothing is written, and the button says it failed.
  const broken = fakeGh({ login: 'octo-cat' }, { broken: true });
  const unreadable = await server({ gh: FAKE_GH });
  try {
    assert.equal((await unreadable.call('/github')).body.git, undefined);
    assert.equal((await unreadable.call('/github/git', {})).body.code, 'GIT_SETUP_FAILED');
    assert.deepEqual(broken.gitWrites(), []);
  } finally {
    await unreadable.close();
  }
});

test('a failed account answer leaves the sign-in done and git untouched', async () => {
  const gh = fakeGh({ failApi: true });
  const app = await server({ gh: FAKE_GH });
  try {
    await app.call('/github/login', {});
    await until(async () => (await app.call('/github')).body.job?.code);
    gh.approve();
    await ended(app, 'succeeded');
    assert.equal(gh.gitConfig()['user.name'], undefined);
    assert.equal(gh.gitConfig()['user.email'], undefined);
  } finally {
    await app.close();
  }
});

test('git settings: only empty values are filled; long paths on Windows only', () => {
  const unset = { kind: 'unset' };
  const set = (value) => ({ kind: 'set', value });
  const account = { id: 7, login: 'octo-cat', name: 'Octo Cat' };
  const empty = { name: unset, email: unset, longpaths: unset };
  assert.deepEqual(plan(empty, account, 'darwin'), [
    ['user.name', 'Octo Cat'],
    ['user.email', '7+octo-cat@users.noreply.github.com'],
  ]);
  assert.deepEqual(plan(empty, account, 'win32').at(-1), ['core.longpaths', 'true']);
  assert.deepEqual(
    plan({ name: set('A'), email: set('a@b'), longpaths: set('false') }, account, 'win32'),
    [['core.longpaths', 'true']],
  );
  assert.deepEqual(
    plan({ name: set('A'), email: set('a@b'), longpaths: set('true') }, account, 'win32'),
    [],
  );
  assert.equal(plan({ ...empty, email: { kind: 'broken' } }, account, 'darwin'), undefined);
  assert.equal(
    incomplete({ name: set('A'), email: set('a@b'), longpaths: unset }, 'darwin'),
    false,
  );
  assert.equal(incomplete({ name: set('A'), email: set('a@b'), longpaths: unset }, 'win32'), true);
  assert.equal(incomplete({ ...empty, name: { kind: 'broken' } }, 'darwin'), false);

  assert.deepEqual(readValue({ code: 0, out: 'x\n' }), set('x'));
  assert.deepEqual(readValue({ code: 0, out: '  \n' }), unset);
  assert.deepEqual(readValue({ code: 1, out: '' }), unset);
  assert.deepEqual(readValue({ code: 3, out: '' }), { kind: 'broken' });
  assert.deepEqual(readValue({ code: null, out: '' }), { kind: 'broken' });

  assert.deepEqual(readAccount(0, '{"id":7,"login":"octo-cat","name":null}'), {
    id: 7,
    login: 'octo-cat',
    name: 'octo-cat',
  });
  assert.equal(readAccount(0, '{"id":7,"login":"octo-cat","name":"a\\nb"}').name, 'octo-cat');
  assert.equal(readAccount(0, '{"id":7,"login":"octo-cat","name":"  Octo  "}').name, 'Octo');
  assert.equal(readAccount(0, '{"id":-1,"login":"octo-cat"}'), undefined);
  assert.equal(readAccount(0, '{"id":7,"login":"<script>"}'), undefined);
  assert.equal(readAccount(1, '{"id":7,"login":"octo-cat"}'), undefined);
  assert.equal(readAccount(0, 'garbage'), undefined);
});

test('the GitHub row links to sign-up and names the git errors in plain Korean', async () => {
  const { SERVICES, SIGNUP_URL, parseService } = await import('../src/ui/keys/service-logic.ts');
  const { errors } = await import('../src/ui/shared/gateway.ts');
  assert.equal(SIGNUP_URL, 'https://github.com/signup');
  assert.equal(SERVICES.find((view) => view.id === 'github').signup, SIGNUP_URL);
  assert.ok(SERVICES.filter((view) => view.id !== 'github').every((view) => !view.signup));
  assert.equal(
    parseService({ state: 'connected', login: 'a', git: 'incomplete' }).git,
    'incomplete',
  );
  for (const code of ['GIT_UNAVAILABLE', 'GIT_SETUP_FAILED']) assert.ok(errors[code], code);
});
