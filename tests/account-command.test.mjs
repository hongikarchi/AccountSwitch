import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { listen } from './helpers/listen.mjs';
import { engineTests, startEngine, SYSTEM_PATH } from './helpers/engine/start-engine.mjs';
import { hooksOf, switchFacts } from './helpers/setup-facts.mjs';

const { test, before } = engineTests();

// The account-switch skill's command (SPEC 2.6, ADR-042) against the app's own engine: a scratch
// home and data folder, invented accounts, stand-ins for both CLIs and for the providers. No real
// login is read or written, and nothing leaves this computer.
const script = resolve('setup-content/claude/skills/account-switch/scripts/account.mjs');
const terminal = pathToFileURL(resolve('tests/helpers/fake-terminal.mjs')).href;
const patient = terminal + '?patient';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-command-')));
const home = join(root, 'home');
for (const folder of ['.claude', '.codex']) mkdirSync(join(home, folder), { recursive: true });
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  LOCALAPPDATA: home,
  APPDATA: home,
  CODEX_HOME: join(home, '.codex'),
  ACCOUNTSWITCH_DATA: join(root, 'nobody'),
  ACCOUNTSWITCH_CLAUDE_PATH: process.execPath,
  ACCOUNTSWITCH_CODEX_PATH: process.execPath,
  // No keychain item belongs to this name, should anything ever ask for one.
  USER: 'accountswitch-test',
});

const put = (file, value) => writeFileSync(file, JSON.stringify(value));
const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;
/** Signs an account folder (undefined: the CLI's own) in as this invented person. */
function signIn(provider, who, folder, more) {
  if (provider === 'claude-cli') {
    put(join(folder ?? join(home, '.claude'), '.credentials.json'), {
      claudeAiOauth: { accessToken: who, subscriptionType: 'max', ...more },
    });
    put(join(folder ?? home, '.claude.json'), {
      oauthAccount: { accountUuid: who, emailAddress: `${who}@example.com` },
    });
  } else
    put(join(folder ?? join(home, '.codex'), 'auth.json'), {
      tokens: {
        access_token: who,
        account_id: who,
        id_token: jwt({ email: `${who}@example.com` }),
      },
    });
}

// `node auth …` stands in for Claude Code and `node login …` for Codex CLI. Claude signs in as the
// person named in the code, asks again after a cut one, and takes a moment to end; Codex as the one
// in the file `approve`, once that is there. While the file `late` is there Claude gives no address,
// and while `hold` is there neither says who is signed in; `hold-seen` tells that one was asked.
// Neither outlives a test that went wrong.
const CLAUDE_URL = 'https://claude.ai/oauth/authorize?code=true&state=invented';
const CODEX_URL = 'https://auth.openai.com/codex/device';
const CODEX_CODE = 'WXYZ-12345';
const without = `setTimeout(() => process.exit(1), 60_000).unref();
  const without = (name, go) => {
    const file = join(${JSON.stringify(root)}, name);
    if (!existsSync(file)) return go();
    writeFileSync(file + '-seen', '');
    setTimeout(without, 20, name, go);
  };`;
writeFileSync(
  join(root, 'auth'),
  `const { existsSync, writeFileSync } = require('node:fs');
  const { join } = require('node:path');
  ${without}
  const own = process.env.CLAUDE_CONFIG_DIR;
  const file = join(own ?? join(process.env.HOME, '.claude'), '.credentials.json');
  if (process.argv[2] === 'status')
    without('hold', () =>
      console.log(JSON.stringify({ loggedIn: existsSync(file), authMethod: 'claude.ai' })),
    );
  else {
    process.on('SIGTERM', () => setTimeout(() => process.exit(1), 300));
    without('late', () =>
      console.log('Open this page: \\x1b]8;;${CLAUDE_URL}\\x07${CLAUDE_URL}\\x1b]8;;\\x07'),
    );
    process.stdin.on('data', (line) => {
      if (String(line).startsWith('cut-code')) return console.log('Invalid code. Paste it again:');
      const who = /^good-code-for-(\\w+)$/.exec(String(line).trim())?.[1];
      if (!who) process.exit(1);
      writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: who } }));
      writeFileSync(
        join(own ?? process.env.HOME, '.claude.json'),
        JSON.stringify({ oauthAccount: { accountUuid: who, emailAddress: who + '@example.com' } }),
      );
      process.exit(0);
    });
  }`,
);
writeFileSync(
  join(root, 'login'),
  `const { existsSync, readFileSync, writeFileSync } = require('node:fs');
  const { join } = require('node:path');
  ${without}
  const file = join(process.env.CODEX_HOME ?? join(process.env.HOME, '.codex'), 'auth.json');
  if (process.argv[2] === 'status') {
    if (!existsSync(file)) process.exit(1);
    without('hold', () => console.error('Logged in using ChatGPT'));
  } else {
    console.log('Open ${CODEX_URL} and enter \\x1b[94m${CODEX_CODE}\\x1b[0m');
    const approve = ${JSON.stringify(join(root, 'approve'))};
    setInterval(() => {
      const login = existsSync(approve) && readFileSync(approve);
      if (!login?.length) return;
      writeFileSync(file, login);
      process.exit(0);
    }, 50);
  }`,
);

// Stands in for the providers' usage addresses. Any other host is noted by the engine, which
// fails the last test.
const usage = new Map(); // token → percent of the 5-hour (null: it has none) and the 7-day limit
const answerUsage = (request, response) => {
  const [short, long] = usage.get(request.headers.authorization?.slice(7)) ?? [10, 20];
  const at = Date.now() + 3600_000;
  const answers = {
    '/api/oauth/usage': {
      five_hour:
        short === null ? null : { utilization: short, resets_at: new Date(at).toISOString() },
      seven_day: { utilization: long, resets_at: null },
    },
    '/backend-api/wham/usage': {
      rate_limit: {
        primary_window: { used_percent: long, limit_window_seconds: 604800, reset_at: at / 1000 },
      },
    },
  };
  const answer = answers[request.url];
  response.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(answer ?? {}));
};

const data = join(root, 'data');
let providers;
let app;
let origin;
let port;
let token;
before(async () => {
  providers = await listen(answerUsage);
  const standIn = `http://127.0.0.1:${providers.address().port}`;
  app = await startEngine({
    directory: data,
    home,
    cwd: root,
    env: {
      ACCOUNTSWITCH_CLAUDE_PATH: process.execPath,
      ACCOUNTSWITCH_CODEX_PATH: process.execPath,
      // Our hooks need Node there.
      PATH: [dirname(process.execPath), ...SYSTEM_PATH].join(delimiter),
    },
    standIns: {
      logins: 'files',
      addresses: { 'https://api.anthropic.com': standIn, 'https://chatgpt.com': standIn },
    },
  });
  ({ origin, port } = new URL(app.url));
  token = new URL(app.launchUrl).hash.slice(1);
  headers.Origin = origin;
  await page('/session', { token });
  await prepareAccounts();
});
const launch = (folder, value) => {
  mkdirSync(folder, { recursive: true });
  put(join(folder, 'launch.json'), value);
  return { ACCOUNTSWITCH_DATA: folder };
};

const children = new Set();
after(async () => {
  for (const child of children) child.kill('SIGKILL');
  await app?.close();
  providers?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const headers = { 'Content-Type': 'application/json' };
/** What the page does, to prepare accounts and to see what the command did. */
async function page(path, input, method = 'POST') {
  const answer = await fetch(origin + '/api/v1' + path, {
    headers,
    signal: AbortSignal.timeout(30_000),
    ...(input ? { method, body: JSON.stringify(input) } : {}),
  });
  headers.Cookie ??= answer.headers.get('set-cookie')?.split(';')[0];
  assert.ok(answer.ok, `${path}: ${answer.status}`);
  return answer.json();
}
async function account(provider, label, who, more) {
  const { id } = await page('/accounts', { provider, label });
  if (who) signIn(provider, who, join(data, 'profiles', id), more);
  return id;
}
const inUse = async (provider) => (await page('/accounts')).active[provider];
const job = async (provider) =>
  (await page('/accounts/login')).find((row) => row.provider === provider);
const until = async (true_) => {
  for (const limit = Date.now() + 30_000; !(await true_()); await sleep(20))
    assert.ok(Date.now() < limit, String(true_));
};
const cancelled = (provider) => until(async () => (await job(provider)).state === 'cancelled');

/** Everything the command ever printed here; the last test looks for secrets in it. */
let printed = '';
/** Starts the command; `tty` as in a terminal. */
function start(args, { env, tty } = {}) {
  const child = spawn(process.execPath, [...(tty ? ['--import', tty] : []), script, ...args], {
    env: { ...process.env, ACCOUNTSWITCH_DATA: data, ...env },
    stdio: ['pipe', 'pipe', 'pipe', ...(tty ? ['ipc'] : [])],
  });
  return watch(child);
}
function watch(child) {
  children.add(child);
  const tooLong = setTimeout(() => child.kill('SIGKILL'), 60_000);
  const run = { child, out: '', err: '' };
  child.stdout.setEncoding('utf8').on('data', (text) => {
    run.out += text;
    printed += text;
  });
  child.stderr.setEncoding('utf8').on('data', (text) => {
    run.err += text;
    printed += text;
  });
  child.stdin.on('error', () => {});
  run.ended = once(child, 'close').then(([code]) => {
    clearTimeout(tooLong);
    children.delete(child);
    return Object.assign(run, { code });
  });
  /** Waits until this is on the screen. */
  run.shows = async (text) => {
    for (const limit = Date.now() + 30_000; !run.out.includes(text); await sleep(20))
      assert.ok(
        Date.now() < limit && child.exitCode === null,
        `no "${text}": ${run.out}${run.err}`,
      );
  };
  return run;
}
const command = (args, options) => {
  const run = start(args, options);
  run.child.stdin.end();
  return run.ended;
};
const login = (...args) => start(['login', ...args], { tty: patient });

// Accounts of both services; "공용" is in both. One is named after its mail address.
let work;
let mail;
let shared;
async function prepareAccounts() {
  signIn('claude-cli', 'firstperson');
  signIn('codex-cli', 'secondperson');
  usage.set('thirdperson', [93, 41]);
  usage.set('fourthperson', [null, 20]);
  work = await account('claude-cli', '작업 계정', 'thirdperson', {
    refreshTokenExpiresAt: Date.parse('2099-03-04T12:00:00Z'),
  });
  mail = await account('claude-cli', 'fourthperson@example.com', 'fourthperson');
  await account('claude-cli', '공용', 'fifthperson', { refreshTokenExpiresAt: 1 });
  await account('claude-cli', '빈 계정');
  shared = await account('codex-cli', '공용', 'sixthperson');
  await account('codex-cli', '\x1b[31m빨강\x1b[0m\u202e\x07', 'seventhperson');
}

test('list shows every account, with mail addresses masked and control characters gone', async () => {
  const { code, out, err } = await command(['list']);
  assert.equal(code, 0, err);
  const [claude, chatgpt] = out.split('ChatGPT\n');
  assert.match(claude, /^Claude\n {2}기본 계정 \[사용 중\]\n {4}fi\*\*\*@example\.com · max\n/);
  assert.match(
    claude,
    / {2}작업 계정\n {4}th\*\*\*@example\.com · max\n {4}5시간 93% \(\d+\. \d+\. (?:오전|오후) \d+:\d\d에 초기화\)\n {4}7일 41%\n {4}로그인 끝나는 날: 2099\. 3\. [45]\.\n/,
  );
  // Claude reports only its 7-day limit here.
  assert.match(claude, / {2}fo\*\*\*@example\.com\n {4}fo\*\*\*@example\.com · max\n {4}7일 20%\n/);
  assert.match(claude, / {2}공용\n(?: {4}.+\n)+? {4}로그인이 끝남\. 다시 로그인해야 함\n/);
  assert.match(claude, / {2}빈 계정\n {4}로그인되어 있지 않음\n/);
  // ChatGPT reports only its 7-day limit here.
  assert.match(
    chatgpt,
    / {2}빨강\n {4}se\*\*\*@example\.com\n {4}7일 20% \(\d+\. \d+\. (?:오전|오후) \d+:\d\d에 초기화\)\n/,
  );
  assert.match(chatgpt, /자동 전환: 꺼짐\n$/);
});

test('use switches to the named account, and says so when it already is', async () => {
  const first = await command(['use', '작업 계정']);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^바꿨습니다: Claude 계정 '작업 계정'\n켜져 있는 Claude Code도/);
  assert.equal(await inUse('claude-cli'), work);

  const again = await command(['use', '작업 계정', 'claude']);
  assert.equal(again.code, 0);
  assert.match(again.out, /^이미 사용 중인 계정입니다/);

  // As the list shows it, or as it is.
  assert.equal((await command(['use', 'fo***@example.com'])).code, 0);
  assert.equal(await inUse('claude-cli'), mail);
  await command(['use', '기본 계정', 'claude']);
  assert.equal((await command(['use', 'fourthperson@example.com'])).code, 0);
  assert.equal(await inUse('claude-cli'), mail);
});

test('while the account in use runs short, the hook has the AI say it (SPEC 3.11)', async () => {
  const file = join(data, 'low-usage', 'account.json');
  await command(['use', '작업 계정']);
  // A computer without the hook gets nothing, not even the folder.
  assert.equal(existsSync(join(data, 'low-usage')), false);
  const hook = join(home, '.claude', 'skills', switchFacts.lowUsageNotice.script);
  put(join(home, '.claude', 'settings.json'), {
    hooks: hooksOf(switchFacts.lowUsageNotice, hook),
  });
  await page('/accounts/usage');
  // Not the one whose sign-in has ended, and not the one that is signed out.
  const others = ['기본 계정', 'fourthperson@example.com'];
  const low = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([low.name, low.others.map(({ name }) => name)], ['작업 계정', others]);
  const context = execFileSync(process.execPath, [join(script, '..', 'low-usage.mjs')], {
    env: { ...process.env, ACCOUNTSWITCH_DATA: data },
    input: JSON.stringify({ transcript_path: join(root, 'chat.jsonl') }),
    encoding: 'utf8',
  });
  assert.match(
    context,
    /Claude 계정\(작업 계정\)은 5시간 한도의 93%를 .+ fo\*\*\*@example\.com\(20% 사용\)/,
  );
  await command(['use', 'fourthperson@example.com']);
  assert.equal(existsSync(file), false);
  await command(['use', '작업 계정']);
  assert.ok(existsSync(file));
  await page('/setup/low-usage-notice', { on: false }, 'PUT');
  assert.equal(existsSync(file), false);
  mkdirSync(dirname(hook), { recursive: true });
  put(hook, {});
  assert.deepEqual(await page('/setup/low-usage-notice', { on: true }, 'PUT'), { on: true });
  assert.ok(existsSync(file));
  await page('/setup/low-usage-notice', { on: false }, 'PUT');
  await command(['use', 'fourthperson@example.com']);
});

test('a name in both services, an unknown one and a signed-out account are refused', async () => {
  const before = await page('/accounts');
  const both = await command(['use', '공용']);
  assert.equal(both.code, 1);
  assert.match(both.err, /둘 이상.+\n {2}공용 \(Claude\)\n {2}공용 \(ChatGPT\)\n$/);

  const unknown = await command(['use', '작업', 'claude']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /^그 이름의 계정이 없습니다.+\n {2}기본 계정 \(Claude\)\n/);
  assert.doesNotMatch(unknown.err, /ChatGPT/);

  const empty = await command(['use', '빈 계정']);
  assert.equal(empty.code, 1);
  assert.match(empty.err, /로그인되어 있지 않습니다/);
  assert.deepEqual((await page('/accounts')).active, before.active);

  // Signed in once, and that has ended.
  const ended = await command(['use', '공용', 'claude']);
  assert.equal(ended.code, 1);
  assert.equal(ended.out, '');
  assert.match(
    ended.err,
    /^로그인이 끝난 계정이라 .+ 먼저 다시 로그인하세요: Claude 계정 '공용'\n$/,
  );
  assert.deepEqual((await page('/accounts')).active, before.active);

  assert.equal((await command(['use', '공용', 'codex'])).code, 0);
  assert.equal(await inUse('codex-cli'), shared);
});

test('auto switch goes on with a threshold of the page, on as it was, and off', async () => {
  const settings = async () => (await page('/accounts/usage')).settings;
  // Nothing here is near 95 %, so turning it on switches nothing.
  assert.match((await command(['auto', 'on', '95'])).out, /^자동 전환: 켜짐 \(기준 95%\)\n/);
  assert.deepEqual(await settings(), { autoSwitch: true, threshold: 95 });
  assert.match((await command(['list'])).out, /자동 전환: 켜짐 \(기준 95%\)\n$/);
  assert.equal((await command(['auto', 'off'])).out, '자동 전환: 꺼짐\n');
  assert.match((await command(['auto', 'on'])).out, /기준 95%/);
  await command(['auto', 'off']);
  for (const threshold of ['50', '85', '100', '-1'])
    assert.equal((await command(['auto', 'on', threshold])).code, 2);
  assert.deepEqual(await settings(), { autoSwitch: false, threshold: 95 });
});

test('anything else is a usage mistake, and what was typed is not repeated', async () => {
  for (const args of [
    [],
    ['remove', 'SECRET-TYPED'],
    ['use'],
    ['use', ' '],
    ['use', '작업', '계정'],
    ['list', 'SECRET-TYPED'],
    ['list', '--json', 'SECRET-TYPED'],
    ['login', '작업 계정', 'SECRET-TYPED'],
    ['login', '작업 계정', 'claude', 'SECRET-TYPED'],
  ]) {
    const { code, out, err } = await command(args);
    assert.equal(code, 2, args.join(' '));
    assert.equal(out, '');
    assert.match(err, /^쓰는 법:/);
    assert.doesNotMatch(err, /SECRET-TYPED/);
  }
});

// --- Who answers on the port

/** A server that nothing may reach; counts the connections and the bytes that came anyway. */
async function trap(t) {
  const met = { connections: 0, bytes: 0 };
  const server = createTcpServer((socket) => {
    met.connections++;
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      met.bytes += chunk.length;
      socket.destroy();
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => server.close());
  return Object.assign(met, { port: server.address().port });
}
/** The command refuses this launch.json with one line that says what to do. */
async function refused(t, value, env) {
  const folder = mkdtempSync(join(root, 'launch-'));
  const { code, out, err } = await command(['list'], { env: { ...launch(folder, value), ...env } });
  assert.equal(code, 3, JSON.stringify(value) + err);
  assert.equal(out, '');
  assert.match(err, /^AccountSwitch가 꺼져 있거나, .+ 다시 켠 뒤 해 보세요\.\n$/);
}

test('without a launch file, or with one it cannot read, the app is not running', async (t) => {
  const { code, err } = await command(['list'], {
    env: { ACCOUNTSWITCH_DATA: join(root, 'nobody') },
  });
  assert.equal(code, 3);
  assert.match(err, /^AccountSwitch가 꺼져 있거나/);
  for (const value of ['x', null, {}, { url: app.launchUrl }, { url: app.launchUrl, pid: '1' }])
    await refused(t, value);
});

/** Takes the right to read a file from everybody, and gives it back. */
function unreadable(file, yes = true) {
  if (process.platform !== 'win32') return chmodSync(file, yes ? 0 : 0o600);
  const change = yes ? ['/deny', '*S-1-1-0:(R)'] : ['/remove:d', '*S-1-1-0'];
  execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, [file, ...change, '/Q']);
}

test('a launch file this user may not read is not called an app that is off', async () => {
  const folder = join(root, 'unreadable');
  const env = launch(folder, { url: app.launchUrl, pid: app.pid });
  unreadable(join(folder, 'launch.json'));
  const { code, out, err } = await command(['list'], { env });
  unreadable(join(folder, 'launch.json'), false);
  assert.equal(code, 3);
  assert.equal(out, '');
  assert.match(err, /^이 사용자는 .+ 읽을 수 없습니다\. .+ 사용자로 실행하세요\.\n$/);
});

test('nothing is sent to a port that the named process does not hold', async (t) => {
  const other = await trap(t);
  const url = `http://127.0.0.1:${other.port}/#${token}`;
  // A process of this user that listens nowhere, and one that has ended.
  const idle = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)']);
  children.add(idle);
  const ended = spawn(process.execPath, ['-e', '']);
  await once(ended, 'close');
  // 1 belongs to another user on macOS; there is no such process on Windows.
  for (const pid of [idle.pid, ended.pid, 1]) await refused(t, { url, pid });
  assert.equal(other.connections, 3);
  assert.equal(other.bytes, 0);
  idle.kill('SIGKILL');
  // The right process, and a port where nobody listens.
  await refused(t, { url: `http://127.0.0.1:1/#${token}`, pid: app.pid });
});

test(
  'on Windows, netstat finds the process that listens, also in a long list',
  { skip: process.platform === 'win32' && 'the other tests use the real one' },
  async (t) => {
    // The command as on Windows, with a stand-in where it looks for netstat: more than 1 MiB of
    // connections, and the listener last, with the state in Korean.
    const SystemRoot = join(root, 'windows');
    writeFileSync(
      SystemRoot + '\\System32\\netstat.exe',
      `#!/bin/sh
      yes '  TCP    127.0.0.1:60001        127.0.0.1:60002        ESTABLISHED     4' | head -n 20000
      echo "  TCP    127.0.0.1:${port}        0.0.0.0:0              수신 대기       $HOLDER"`,
      { mode: 0o755 },
    );
    const windows = "Object.defineProperty(process, 'platform', { value: 'win32' })";
    const env = {
      SystemRoot,
      NODE_OPTIONS: `--import "data:text/javascript,${encodeURIComponent(windows)}"`,
    };
    const { code, err } = await command(['list'], { env: { ...env, HOLDER: String(app.pid) } });
    assert.equal(code, 0, err);
    await refused(t, { url: app.launchUrl, pid: app.pid }, { ...env, HOLDER: '4' });
  },
);

test('an address that is not exactly the app’s own is never connected to', async (t) => {
  const other = await trap(t);
  for (const url of [
    `http://localhost:${other.port}/#${token}`,
    `http://[::1]:${other.port}/#${token}`,
    `http://0.0.0.0:${other.port}/#${token}`,
    `https://127.0.0.1:${other.port}/#${token}`,
    `http://127.0.0.1:${other.port}@example.com/#${token}`,
    `http://me@127.0.0.1:${other.port}/#${token}`,
    `http://127.0.0.1.example.com:${other.port}/#${token}`,
    `http://127.0.0.1:${other.port}/other#${token}`,
    `http://127.0.0.1:${other.port}/#`,
    `http://127.0.0.1:99999/#${token}`,
  ])
    await refused(t, { url, pid: process.pid });
  assert.equal(other.connections, 0);
});

test('a token of another start is refused', (t) =>
  refused(t, { url: `${origin}/#${'A'.repeat(token.length)}`, pid: app.pid }));

/**
 * An app of this process with these answers: path → [status, body, headers], or a function that
 * gives them, or nothing when it saw to the answer itself.
 */
async function otherApp(t, answers) {
  const server = createServer((request, response) => {
    const known = answers[request.url.slice('/api/v1'.length)] ?? [404, { code: 'NOT_FOUND' }];
    const answer = typeof known === 'function' ? known(request, server) : known;
    if (!answer) return;
    const [status, body, more] = answer;
    response.writeHead(status, { 'Content-Type': 'application/json', ...more });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}/#${token}`, pid: process.pid };
}
const session = [200, {}, { 'Set-Cookie': 'accountswitch_1=other; Path=/' }];

test('a redirect is not followed', async (t) => {
  const other = await trap(t);
  const to = [307, {}, { Location: `http://127.0.0.1:${other.port}/` }];
  await refused(t, await otherApp(t, { '/session': to }));
  const env = launch(
    join(root, 'redirect'),
    await otherApp(t, { '/session': session, '/accounts': to }),
  );
  assert.equal((await command(['list'], { env })).code, 3);
  assert.equal(other.connections, 0);
});

test('an app that is too old, or answers something else, is said to need an update', async (t) => {
  for (const [name, answers] of Object.entries({
    old: {},
    text: { '/accounts': [200, '<html>'] },
    shape: { '/accounts': [200, { profiles: {} }] },
    rows: {
      '/accounts': [200, { profiles: [], active: {} }],
      '/accounts/usage': [200, { settings: {}, accounts: [null] }],
    },
  })) {
    const env = launch(join(root, name), await otherApp(t, { '/session': session, ...answers }));
    const { code, out, err } = await command(['list'], { env });
    assert.equal(code, 3, name);
    assert.doesNotMatch(out, /undefined/);
    assert.match(err, /^AccountSwitch의 답을 읽지 못했습니다\. .+업데이트한 뒤 다시 하세요\.\n$/);
  }
});

test('an app that is being quit is said to have switched nothing', async (t) => {
  const other = await otherApp(t, {
    '/session': session,
    '/accounts': [
      200,
      { profiles: [{ provider: 'claude-cli', id: 'b', label: '둘째' }], active: {} },
    ],
    '/accounts/usage': [200, { settings: {}, accounts: [] }],
    '/accounts/select': [409, { code: 'ENGINE_ENDS' }],
  });
  const { code, out, err } = await command(['use', '둘째'], {
    env: launch(join(root, 'ends'), other),
  });
  assert.deepEqual([code, out], [1, '']);
  assert.match(err, /^AccountSwitch가 꺼지는 중이라 바꾸지 않았습니다\. .+\n$/);
});

/** Environment that runs this in the command before it starts. */
const first = (code) => ({
  NODE_OPTIONS: `--import "data:text/javascript,${encodeURIComponent(code)}"`,
});
/** The same, with this in place of what asks the system who listens; `open`: it has connected. */
const system = (execFile) =>
  first(`import cp from 'node:child_process';
  import net from 'node:net';
  import { syncBuiltinESMExports } from 'node:module';
  const { connect } = net;
  let open = false;
  let asked = 0;
  net.connect = (...args) => connect(...args).once('connect', () => (open = true));
  cp.execFile = (program, args, options, done) => { ${execFile} };
  syncBuiltinESMExports();`);
const listener = ({ url, pid }) =>
  JSON.stringify(
    `${pid}\n  TCP    127.0.0.1:${new URL(url).port}    0.0.0.0:0    LISTENING    ${pid}\n`,
  );

test('the listener is looked up on every connection, once that is open', async (t) => {
  const met = [];
  const close = { Connection: 'close' };
  const other = await otherApp(t, {
    '/session': () => {
      met.push('session');
      return [200, {}, { ...session[2], ...close }];
    },
    '/accounts': () => {
      met.push('accounts');
      return [200, { profiles: [], active: {} }, close];
    },
    '/accounts/usage': [200, { settings: {}, accounts: [] }, close],
  });
  // Another program takes the port after the first answer.
  const once = `done(null, asked++ ? '' : ${listener(other)});`;
  await refused(t, other, system(once));
  assert.deepEqual(met, ['session']);

  const env = launch(join(root, 'open'), other);
  const answer = `done(null, open ? ${listener(other)} : ''); open = false;`;
  const { code, err } = await command(['list'], { env: { ...env, ...system(answer) } });
  assert.equal(code, 0, err);
});

test('whatever goes wrong ends in one line', async (t) => {
  // A program that may not run throws at once; one that is missing says so later.
  for (const how of ['throw error;', 'done(error);'])
    await refused(
      t,
      { url: app.launchUrl, pid: app.pid },
      system(`const error = new Error('spawn /invented/folder EPERM'); ${how}`),
    );

  const { code, err } = await command(['list'], {
    env: first(`setImmediate(() => { throw new Error('/invented/folder'); });`),
  });
  assert.equal(code, 3);
  assert.match(err, /^AccountSwitch의 답을 읽지 못했습니다\. .+\n$/);

  // Nobody reads the answer any more.
  const run = start(['list']);
  run.child.stdout.destroy();
  assert.equal((await run.ended).err, '');
  assert.equal(run.code, 0);
});

test('list keeps the order of the app, masks every kind of mail and tells a failed switch', async (t) => {
  const names = {
    default: 'first＠example.com',
    b: '"first last"@example.com',
    c: String.raw`"first\"last"@example.com`,
    d: 'name at example.com',
  };
  const { default: label, ...added } = names;
  const settings = { autoSwitch: true, threshold: 80 };
  const failure = { provider: 'codex-cli', to: 'b', code: 'DEFAULT_LOGIN_LOCKED' };
  const env = launch(
    join(root, 'order'),
    await otherApp(t, {
      '/session': session,
      '/accounts': [
        200,
        {
          profiles: Object.entries(added).map(([id, label]) => ({
            provider: 'claude-cli',
            id,
            label,
          })),
          active: {},
          defaultLabels: { 'claude-cli': label },
          removedDefaults: { 'codex-cli': true },
          order: { 'claude-cli': ['d', 'b', 'default'] },
        },
      ],
      '/accounts/usage': () => [
        200,
        {
          settings,
          accounts: Object.keys(names).map((id) => ({ provider: 'claude-cli', id })),
          autoSwitch: { failure },
        },
      ],
    }),
  );
  const shown = ['name at example.com', '***@example.com', 'fi***＠example.com', '***@example.com'];
  const { out } = await command(['list'], { env });
  assert.deepEqual(
    out.match(/^ {2}(?! ).+/gm).map((line) => line.trim()),
    shown,
  );
  assert.match(
    out,
    /자동 전환: 켜짐 \(기준 80%\)\n자동 전환 실패 · ChatGPT: 로그인 파일을 쓰지 못했습니다\. .+\n$/,
  );
  const json = JSON.parse((await command(['list', '--json'], { env })).out);
  assert.deepEqual(
    json.accounts.map((row) => row.name),
    shown,
  );
  failure.code = 'AUTO_SWITCH_FAILED';
  assert.match((await command(['list'], { env })).out, /실패 · ChatGPT: AUTO_SWITCH_FAILED\n$/);
  settings.autoSwitch = false;
  assert.match((await command(['list'], { env })).out, /자동 전환: 꺼짐\n$/);
});

test('list --json holds exactly the keys that other programs read', async (t) => {
  // Every kind of account at once, with facts beside them that must stay out.
  const [id, folder] = ['5f0c', '/invented/folder'];
  const time = '2099-01-02T03:04:05.000Z';
  const past = '2020-01-02T03:04:05.000Z';
  const read = '2020-02-02T12:00:00.000Z';
  const base = { signedIn: true, state: 'ok', plan: 'max', folder, checkedAt: read };
  const claude = { provider: 'claude-cli', ...base, email: 'firstperson@example.com' };
  const codex = { provider: 'codex-cli', ...base, email: 'secondperson@example.com' };
  const env = launch(
    join(root, 'json'),
    await otherApp(t, {
      '/session': session,
      '/accounts': [
        200,
        {
          profiles: [
            { provider: 'claude-cli', id, label: 'firstperson@example.com' },
            { provider: 'claude-cli', id: 'b', label: '오래된 값' },
            { provider: 'claude-cli', id: 'c', label: '빈 계정' },
            { provider: 'claude-cli', id: 'd', label: '방금 지운 계정' },
            { provider: 'claude-cli', id: 'f', label: '답이 없던 계정' },
            { provider: 'codex-cli', id: 'e', label: '세 시간 😀' },
          ],
          active: { 'claude-cli': id, 'codex-cli': 'default' },
          removedDefaults: { 'claude-cli': true },
        },
      ],
      '/accounts/usage': [
        200,
        {
          settings: { autoSwitch: true, threshold: 80, other: folder },
          accounts: [
            {
              ...claude,
              id,
              loginEndsAt: time,
              session: { percent: 82.6, resetsAt: time },
              weekly: { percent: 41, resetsAt: null },
              models: [{ name: 'Fable', percent: 7, resetsAt: time }],
            },
            {
              ...claude,
              id: 'b',
              state: 'token-expired',
              error: 'LOGIN_EXPIRED',
              loginEndsAt: past,
              session: { percent: 104.2, resetsAt: past },
            },
            { provider: 'claude-cli', id: 'c', signedIn: false, state: 'signed-out' },
            { ...claude, id: 'f', state: 'error', error: 'HTTP_500', checkedAt: undefined },
            {
              ...codex,
              id: 'default',
              session: { percent: 1, resetsAt: time, windowSeconds: 17940 },
              weekly: { percent: 2, resetsAt: time, windowSeconds: 604800 },
            },
            {
              ...codex,
              id: 'e',
              state: 'error',
              error: 'HTTP_500',
              session: { percent: 9, resetsAt: time, windowSeconds: 10800 },
            },
          ],
        },
      ],
    }),
  );
  const { code, out, err } = await command(['list', '--json'], { env });
  assert.equal(code, 0, err);
  assert.equal(err, '');
  // ASCII, for a shell that reads it in another code page; the names below are whole all the same.
  assert.match(out, /^[\x20-\x7e]+\n$/);
  assert.deepEqual(JSON.parse(out), {
    version: 1,
    accounts: [
      {
        name: 'fi***@example.com',
        service: 'claude',
        active: true,
        needsSignIn: false,
        checkedAt: read,
        fiveHour: { usedPercent: 83, resetsAt: time },
        sevenDay: { usedPercent: 41, resetsAt: null },
        signInEndsAt: time,
      },
      {
        name: '오래된 값',
        service: 'claude',
        active: false,
        needsSignIn: true,
        checkedAt: read,
        fiveHour: { usedPercent: 104, resetsAt: past },
        sevenDay: null,
        signInEndsAt: past,
      },
      {
        name: '빈 계정',
        service: 'claude',
        active: false,
        needsSignIn: true,
        checkedAt: null,
        fiveHour: null,
        sevenDay: null,
        signInEndsAt: null,
      },
      {
        name: '답이 없던 계정',
        service: 'claude',
        active: false,
        needsSignIn: false,
        checkedAt: null,
        fiveHour: null,
        sevenDay: null,
        signInEndsAt: null,
      },
      {
        name: '기본 계정',
        service: 'codex',
        active: true,
        needsSignIn: false,
        checkedAt: read,
        fiveHour: { usedPercent: 1, resetsAt: time },
        sevenDay: { usedPercent: 2, resetsAt: time },
        signInEndsAt: null,
      },
      {
        name: '세 시간 😀',
        service: 'codex',
        active: false,
        needsSignIn: false,
        checkedAt: read,
        // Its short limit is one of 3 hours.
        fiveHour: null,
        sevenDay: null,
        signInEndsAt: null,
      },
    ],
    autoSwitch: { on: true, threshold: 80 },
  });

  // For a person, the time of the numbers is there only when they are old.
  const text = (await command(['list'], { env })).out;
  const [fresh, old, empty, unread, short, failed] = text.split(/\n {2}(?! )/).slice(1);
  for (const part of [fresh, empty, unread, short]) assert.doesNotMatch(part, /마지막으로/);
  assert.match(
    old,
    /104%.+\n.+\n {4}마지막으로 확인한 값 \(2\. [123]\. (?:오전|오후) \d+:\d\d\)\n {4}로그인이 끝남/,
  );
  // No answer yet, so nothing says that it has no 5-hour limit.
  assert.match(unread, /\n {4}5시간 알 수 없음\n {4}7일 알 수 없음\n/);
  assert.match(failed, /3시간 9%.+\n.+\n {4}사용량 확인 실패\n {4}마지막으로 확인한 값 \(/);
});

test('list --json of the app itself, and nothing on standard output when it fails', async () => {
  const { code, out, err } = await command(['list', '--json']);
  assert.equal(code, 0, err);
  const { version, accounts, autoSwitch } = JSON.parse(out);
  assert.equal(version, 1);
  assert.equal(typeof autoSwitch.on, 'boolean');
  assert.equal(accounts.length, 8);
  const spent = accounts.find((row) => row.name === '작업 계정');
  assert.equal(spent.fiveHour.usedPercent, 93);
  const weekly = accounts.find((row) => row.name === 'fo***@example.com');
  assert.equal(weekly.fiveHour, null);
  assert.equal(weekly.sevenDay.usedPercent, 20);
  // Fresh, and still said when it was read.
  assert.ok(Math.abs(Date.now() - Date.parse(spent.checkedAt)) < 600_000);
  assert.equal(accounts.find((row) => row.name === '빈 계정').checkedAt, null);
  assert.equal(new Date(spent.fiveHour.resetsAt).toISOString(), spent.fiveHour.resetsAt);
  assert.equal(spent.signInEndsAt, '2099-03-04T12:00:00.000Z');
  // The name as `list` shows it, which `use` takes.
  assert.ok(accounts.some((row) => row.service === 'codex' && row.name === '빨강'));

  const failed = await command(['list', '--json'], {
    env: { ACCOUNTSWITCH_DATA: join(root, 'nobody') },
  });
  assert.equal(failed.code, 3);
  assert.equal(failed.out, '');
  assert.match(failed.err, /^AccountSwitch가 꺼져 있거나/);
});

test('proxy variables are not used', async (t) => {
  const proxy = await trap(t);
  const address = `http://127.0.0.1:${proxy.port}`;
  const env = { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: address, http_proxy: address };
  const { code, err } = await command(['list'], { env: { ...env, NO_PROXY: '', no_proxy: '' } });
  assert.equal(code, 0, err);
  assert.equal(proxy.connections, 0);
});

// --- Signing in again

test('a sign-in needs a terminal, and starts nothing without one', async () => {
  const run = start(['login', '작업 계정'], { env: { CODE: 'good-code-for-thirdperson' } });
  run.child.stdin.end('good-code-for-thirdperson\n');
  const { code, out, err } = await run.ended;
  assert.equal(code, 2);
  assert.equal(out, '');
  assert.match(err, /사람이 보는 터미널에서만/);
  // A terminal on one side only is a program's too.
  for (const side of ['input', 'output']) {
    const half = await start(['login', '작업 계정'], { tty: `${terminal}?${side}` }).ended;
    assert.equal(half.code, 2, side);
    assert.match(half.err, /^다시 로그인은 사람이 보는 터미널에서만/);
  }
  assert.deepEqual(await page('/accounts/login'), []);
});

test('Claude: shows the address, takes the code unseen and says it is the same account', async () => {
  const run = login('작업 계정');
  await run.shows('붙여 넣고 Enter');
  assert.match(run.out, /지금까지 이 계정의 메일: th\*\*\*@example\.com\n/);
  assert.equal(run.out.split(`\n${CLAUDE_URL}\n`).length, 2);
  assert.equal(run.err, '<echo off>');
  // Not a code; then one pasted with its line end, and Enter.
  run.child.stdin.write('no\r');
  await run.shows('코드가 아닙니다');
  run.child.stdin.write('good-code-for-thirdperson\r\r');
  const { code, out, err } = await run.ended;
  assert.equal(code, 0, err);
  assert.match(
    out,
    /\n로그인되었습니다\. 메일을 확인하는 중입니다\.\n전과 같은 메일입니다: th\*\*\*@example\.com\n$/,
  );
  assert.equal(err, '<echo off><echo on>');
  assert.equal((await job('claude-cli')).state, 'succeeded');
});

test('Claude: says when another person signed in, and when the code was wrong', async () => {
  const other = login('작업 계정', 'claude');
  await other.shows('붙여 넣고 Enter');
  other.child.stdin.write('good-code-for-otherperson\r');
  const { code, out } = await other.ended;
  assert.equal(code, 0);
  assert.match(
    out,
    /전과 다른 메일입니다\.\n {2}전: th\*\*\*@example\.com\n {2}지금: ot\*\*\*@example\.com\n/,
  );

  const wrong = login('작업 계정');
  await wrong.shows('붙여 넣고 Enter');
  wrong.child.stdin.write('wrong-code-typed\r');
  await wrong.ended;
  assert.equal(wrong.code, 1);
  assert.match(
    wrong.err,
    /로그인을 확인하지 못했습니다\. 다시 하세요\.\n이 계정의 메일은 전과 같습니다: ot\*\*\*@example\.com\n그 사이 새로 로그인되었을 수는 있습니다\.\n$/,
  );
});

test('ChatGPT: shows the one-time code once and says who signed in', async () => {
  const approve = join(root, 'approve');
  const run = login('공용', 'chatgpt');
  await run.shows('승인하면 저절로');
  assert.ok(run.out.includes(`\n${CODEX_URL}\n`));
  put(approve, {
    tokens: {
      access_token: 'sixthperson',
      account_id: 'sixthperson',
      id_token: jwt({ email: 'sixthperson@example.com' }),
    },
  });
  const { code, out, err } = await run.ended;
  rmSync(approve);
  assert.equal(code, 0, err);
  assert.match(out, /전과 같은 메일입니다: si\*\*\*@example\.com\n$/);
  // Alone on its line, which a narrow screen does not break.
  assert.equal(out.split(`\n${CODEX_CODE}\n`).length, 2);
  assert.equal(out.split(CODEX_CODE).length, 2);
});

test('an account that was signed out: the mail is said to be checked', async () => {
  const run = login('빈 계정');
  await run.shows('붙여 넣고 Enter');
  run.child.stdin.write('good-code-for-eighthperson\r');
  const { code, out, err } = await run.ended;
  assert.equal(code, 0, err);
  assert.doesNotMatch(out, /지금까지/);
  assert.match(
    out,
    /이 메일로 로그인했습니다: ei\*\*\*@example\.com\n뜻한 계정이 맞는지 확인하세요\.\n$/,
  );
});

test('a sign-in that is already running is left alone', async () => {
  const { id } = await page('/accounts/login', { provider: 'claude-cli', id: work });
  const { code, err } = await login('작업 계정').ended;
  assert.equal(code, 1);
  assert.match(err, /이미 진행 중입니다\. 그대로 두었습니다/);
  assert.equal((await job('claude-cli')).id, id);
  assert.equal((await job('claude-cli')).state, 'running');
  await page('/accounts/login/cancel', { provider: 'claude-cli' });
  await cancelled('claude-cli');
});

// Windows has no signals from outside; there the command is told the name.
const signal = (name) => (child) =>
  process.platform === 'win32' ? child.send(name) : child.kill(name);
for (const [how, stop] of [
  ['Ctrl+C', (child) => child.stdin.write('\x03')],
  ['Ctrl+Break', (child) => child.send('SIGBREAK')],
  ['the terminal closing', (child) => child.stdin.end()],
  ['the terminal hanging up', signal('SIGHUP')],
  ['an end from outside', signal('SIGTERM')],
])
  test(
    `${how} cancels the sign-in it started, and only that one`,
    { timeout: 60_000 },
    async () => {
      const codex = await page('/accounts/login', { provider: 'codex-cli', id: shared });
      const run = login('작업 계정');
      await run.shows('붙여 넣고 Enter');
      const { id } = await job('claude-cli');
      stop(run.child);
      const { code, err } = await run.ended;
      assert.equal(code, 1);
      assert.match(err, /로그인을 그만두었습니다\.\n$/);
      // It has ended by now, so the next sign-in can start at once.
      assert.equal((await job('claude-cli')).id, id);
      assert.equal((await job('claude-cli')).state, 'cancelled');
      assert.equal((await job('codex-cli')).id, codex.id);
      assert.equal((await job('codex-cli')).state, 'running');
      await page('/accounts/login/cancel', { provider: 'codex-cli' });
      await cancelled('codex-cli');
    },
  );

test('a sign-in the app started in its place is not cancelled', async () => {
  const run = login('작업 계정');
  await run.shows('붙여 넣고 Enter');
  await page('/accounts/login/cancel', { provider: 'claude-cli' });
  await cancelled('claude-cli');
  const { id } = await page('/accounts/login', { provider: 'claude-cli', id: mail });
  run.child.stdin.write('good-code-for-otherperson\r\x03');
  assert.equal((await run.ended).code, 1);
  const now = await job('claude-cli');
  assert.equal(now.id, id);
  assert.equal(now.state, 'running');
  assert.ok(!now.prompt.codeSent);
  await page('/accounts/login/cancel', { provider: 'claude-cli' });
  await cancelled('claude-cli');
});

test('what is typed before the address is shown is neither echoed nor sent', async () => {
  // The echo is off before the command knows anything.
  const unknown = await login('없는 계정').ended;
  assert.match(unknown.err, /^<echo off><echo on>그 이름의 계정이 없습니다/);

  const late = join(root, 'late');
  writeFileSync(late, '');
  const run = login('작업 계정');
  await run.shows('로그인 주소를 기다리는 중입니다. 그만두려면 Ctrl+C를 누르세요.');
  run.child.stdin.write('good-code-for-otherperson\rgood-');
  const unsent = async () => {
    await sleep(1500); // More than one look at the app.
    const { state, prompt } = await job('claude-cli');
    assert.equal(state, 'running');
    assert.ok(!prompt.codeSent);
  };
  await unsent();
  rmSync(late);
  await run.shows('붙여 넣고 Enter');
  await unsent();
  run.child.stdin.write('good-code-for-thirdperson\r');
  const { code, out, err } = await run.ended;
  assert.equal(code, 0, err);
  assert.match(out, / th\*\*\*@example\.com\n(?:뜻한 .+\n)?$/);
});

test('Ctrl+Z does nothing, and a code is taken again', { timeout: 60_000 }, async () => {
  signIn('claude-cli', 'thirdperson', join(data, 'profiles', work));
  const run = login('작업 계정');
  await run.shows('붙여 넣고 Enter');
  run.child.stdin.write('\x1a');
  run.child.stdin.write('cut-code-typed\r');
  await run.shows('그대로면 코드를 처음부터 끝까지 다시 복사해 붙여 넣고');
  // Stopping would turn the echo on, also where the system does not let the command be stopped.
  assert.equal(run.err, '<echo off>');
  run.child.stdin.write('good-code-for-thirdperson\r');
  const { code, out, err } = await run.ended;
  assert.equal(code, 0, err);
  assert.match(out, /전과 같은 메일입니다: th\*\*\*@example\.com\n$/);
});

// The CLI has saved the login, and the app is still asking it who is signed in.
for (const [what, name, before, who, says] of [
  [
    'someone else',
    '작업 계정',
    'thirdperson',
    'otherperson',
    /^명령을 멈췄습니다\.\n하지만 로그인은 이미 되었습니다\.\n {2}전: th\*\*\*@example\.com\n {2}지금: ot\*\*\*@example\.com\n뜻한 계정이/,
  ],
  [
    'the same person',
    '작업 계정',
    'otherperson',
    'otherperson',
    /^명령을 멈췄습니다\.\n이 계정의 메일은 전과 같습니다: ot\*\*\*@example\.com\n그 사이 새로 로그인되었을 수는/,
  ],
  [
    'someone else in ChatGPT',
    '공용',
    'sixthperson',
    'ninthperson',
    /^명령을 멈췄습니다\.\n하지만 로그인은 이미 되었습니다\.\n {2}전: si\*\*\*@example\.com\n {2}지금: ni\*\*\*@example\.com\n/,
  ],
])
  test(`stopped after the CLI signed ${what} in, it says so`, { timeout: 60_000 }, async (t) => {
    const [hold, seen, approve] = ['hold', 'hold-seen', 'approve'].map((file) => join(root, file));
    t.after(() => [hold, seen, approve].forEach((file) => rmSync(file, { force: true })));
    const [provider, id] = name === '공용' ? ['codex-cli', shared] : ['claude-cli', work];
    signIn(provider, before, join(data, 'profiles', id));
    const run = login(name, provider === 'codex-cli' ? 'chatgpt' : 'claude');
    await run.shows(provider === 'codex-cli' ? '승인하면 저절로' : '붙여 넣고 Enter');
    writeFileSync(hold, '');
    if (provider === 'codex-cli') {
      const id_token = jwt({ email: `${who}@example.com` });
      put(approve, { tokens: { access_token: who, account_id: who, id_token } });
    } else run.child.stdin.write(`good-code-for-${who}\r`);
    await until(() => existsSync(seen));
    if (provider === 'claude-cli') await run.shows('코드를 확인하는 중입니다');
    run.child.stdin.write('\x03');
    await until(async () => (await job(provider)).state === 'stopping');
    await sleep(500);
    assert.equal(run.child.exitCode, null);
    assert.equal(run.err, '<echo off>');
    rmSync(hold);
    const { code, err } = await run.ended;
    assert.equal(code, 1);
    assert.match(err.replace('<echo off><echo on>', ''), says);
    assert.equal((await job(provider)).state, 'cancelled');
  });

for (const [where, stop, says] of [
  ['here', (run) => run.child.stdin.write('\x03'), '명령을 멈췄습니다.'],
  [
    'in the app',
    () => page('/accounts/login/cancel', { provider: 'claude-cli' }),
    '이 로그인은 앱에서 취소되었습니다.',
  ],
])
  test(
    `stopped ${where} after a code was entered in the app’s window, it says who is signed in`,
    { timeout: 60_000 },
    async (t) => {
      const [hold, seen] = ['hold', 'hold-seen'].map((file) => join(root, file));
      t.after(() => [hold, seen].forEach((file) => rmSync(file, { force: true })));
      signIn('claude-cli', 'thirdperson', join(data, 'profiles', work));
      const run = login('작업 계정');
      await run.shows('붙여 넣고 Enter');
      writeFileSync(hold, '');
      const code = 'good-code-for-otherperson';
      await page('/accounts/login/code', { provider: 'claude-cli', code });
      await until(() => existsSync(seen));
      await sleep(1500); // More than one look at the app.
      await stop(run);
      await until(async () => (await job('claude-cli')).state === 'stopping');
      rmSync(hold);
      assert.equal((await run.ended).code, 1);
      assert.ok(
        run.err.endsWith(
          `${says}\n하지만 로그인은 이미 되었습니다.\n  전: th***@example.com\n  지금: ot***@example.com\n뜻한 계정이 아니면 다시 로그인하세요.\n`,
        ),
        run.err,
      );
    },
  );

test('stopped after a code that did nothing, a signed-out account is said to be so', async () => {
  // Its mail is still known.
  const id = await account('claude-cli', '새 계정', 'ninthperson');
  rmSync(join(data, 'profiles', id, '.credentials.json'));
  const run = login('새 계정');
  await run.shows('붙여 넣고 Enter');
  run.child.stdin.write('cut-code-typed\r');
  await run.shows('코드를 확인하는 중입니다');
  run.child.stdin.write('\x03');
  const { code, err } = await run.ended;
  assert.equal(code, 1);
  assert.match(
    err,
    /명령을 멈췄습니다\.\n이 계정의 로그인이 보이지 않습니다\. 잠시 뒤 list로 확인하세요\.\n$/,
  );
});

/** An app with one account, 'a', whose sign-in the test leads: `met.rows` is what runs there. */
async function ledApp(t, more, tty = patient) {
  const met = { rows: [], posted: [] };
  met.row = (other) => ({
    id: 'job',
    provider: 'claude-cli',
    profileId: 'a',
    operation: 'login',
    state: 'running',
    startedAt: new Date().toISOString(),
    prompt: { url: CLAUDE_URL, needsCode: true },
    ...other,
  });
  const posted = (what, then) => (request) => {
    met.posted.push(what);
    then?.(request);
    return [200, met.rows];
  };
  met.usage = () => {
    const now = { provider: 'claude-cli', id: 'a', signedIn: true, email: met.email, ...met.now };
    return met.email ? [200, { settings: {}, accounts: [now] }] : [500, { code: 'INTERNAL_ERROR' }];
  };
  const answers = {
    '/session': session,
    '/accounts': [
      200,
      { profiles: [{ provider: 'claude-cli', id: 'a', label: '계정' }], active: {} },
    ],
    '/accounts/usage': () => met.usage(),
    '/accounts/select': posted('select'),
    '/accounts/login': (request, server) =>
      request.method === 'GET' ? met.look(request) : met.start(request, server),
    '/accounts/login/code': posted('code', (request) => met.code?.(request)),
    '/accounts/login/cancel': posted('cancel', () => met.cancel()),
    ...more,
  };
  met.look = () => [200, met.rows];
  met.cancel = () => (met.rows[0].state = 'cancelled');
  met.start = () => {
    met.posted.push('start');
    met.rows = [met.row()];
    return [202, met.rows[0]];
  };
  const env = launch(mkdtempSync(join(root, 'led-')), await otherApp(t, answers));
  met.command = (...args) => start(args, { env, tty });
  return met;
}

test('an app that cannot say who is signed in keeps no one from use and login', async (t) => {
  const met = await ledApp(t);
  assert.equal((await met.command('use', '계정').ended).code, 0);
  assert.deepEqual(met.posted, ['select']);

  met.code = () => (met.rows[0].state = 'succeeded');
  const run = met.command('login', '계정');
  await run.shows('붙여 넣고 Enter');
  run.child.stdin.write('good-code\r');
  assert.equal((await run.ended).code, 0, run.err);
  assert.doesNotMatch(run.out, /지금까지/);
  assert.match(run.out, /어느 메일로 로그인했는지는 확인하지 못했습니다\. list로 확인하세요\.\n$/);

  // Stopped after a code whose answer got lost, it cannot tell what became of it.
  met.code = (request) => request.socket.destroy();
  const stopped = met.command('login', '계정');
  await stopped.shows('붙여 넣고 Enter');
  stopped.child.stdin.write('good-code\r');
  await stopped.shows('코드를 확인하는 중입니다');
  stopped.child.stdin.write('\x03');
  assert.equal((await stopped.ended).code, 1);
  assert.match(
    stopped.err,
    /명령을 멈췄습니다\.\n그 사이 로그인이 되었을 수도 있습니다\. list로 확인하세요\.\n$/,
  );
});

test('a sign-in that failed after a code: it says who is signed in now', async (t) => {
  const met = await ledApp(t);
  const failed = async (reason, before, after) => {
    Object.assign(met, { email: 'firstperson@example.com', now: before });
    met.code = () => {
      met.now = after;
      Object.assign(met.rows[0], { state: 'failed', reason });
    };
    const run = met.command('login', '계정');
    await run.shows('붙여 넣고 Enter');
    run.child.stdin.write('good-code\r');
    assert.equal((await run.ended).code, 1);
    assert.match(run.out, /지금 누구로 로그인되어 있는지 확인하는 중입니다\.\n$/);
    return run.err.replace('<echo off><echo on>', '');
  };
  const other = '뜻한 계정이 아니면 다시 로그인하세요.\n';
  // Both mails look the same once masked.
  assert.equal(
    await failed('LOGIN_FAILED', {}, { email: 'fifthperson@example.com' }),
    '로그인을 확인하지 못했습니다. 다시 하세요.\n하지만 로그인은 이미 되었습니다.\n' +
      `  전: fi***@example.com\n  지금: fi***@example.com\n두 메일은 가린 부분이 다릅니다.\n${other}`,
  );
  // No login was to be seen before, though the mail was: it can also have been unreadable.
  assert.equal(
    await failed('LOGIN_FAILED', { signedIn: false }, {}),
    '로그인을 확인하지 못했습니다. 다시 하세요.\n' +
      '이 계정은 지금 이 메일로 로그인되어 있습니다: fi***@example.com\n뜻한 계정이 맞는지 확인하세요.\n',
  );
  assert.equal(
    await failed('LOGIN_FAILED', { signedIn: false }, { email: 'otherperson@example.com' }),
    '로그인을 확인하지 못했습니다. 다시 하세요.\n하지만 로그인은 이미 되었습니다.\n' +
      `  전: fi***@example.com · 로그인되어 있지 않음\n  지금: ot***@example.com\n${other}`,
  );
  assert.equal(
    await failed('LOGIN_TIMEOUT', { signedIn: false, email: '' }, { email: '' }),
    '10분 안에 로그인을 마치지 못했습니다. 다시 하세요.\n' +
      '그 사이 로그인이 되었을 수도 있습니다. list로 확인하세요.\n',
  );
  assert.equal(
    await failed('LOGIN_TIMEOUT'),
    '10분 안에 로그인을 마치지 못했습니다. 다시 하세요.\n' +
      '이 계정의 메일은 전과 같습니다: fi***@example.com\n그 사이 새로 로그인되었을 수는 있습니다.\n',
  );
});

test('a connection that drops for a moment ends neither the sign-in nor its cancelling', async (t) => {
  const met = await ledApp(t);
  const { look } = met;
  const drop = (times) => {
    met.look = (request) => (times-- > 0 ? void request.socket.destroy() : look());
  };
  met.email = 'firstperson@example.com';
  met.code = () => (met.rows[0].state = 'succeeded');
  const run = met.command('login', '계정');
  await run.shows('붙여 넣고 Enter');
  drop(2);
  run.child.stdin.write('good-code\r');
  assert.equal((await run.ended).code, 0, run.err);
  assert.deepEqual(met.posted, ['start', 'code']);

  met.cancel = () => {
    met.rows[0].state = 'cancelled';
    drop(1);
  };
  const stopped = met.command('login', '계정');
  await stopped.shows('붙여 넣고 Enter');
  stopped.child.stdin.write('\x03');
  assert.equal((await stopped.ended).code, 1);
  assert.match(stopped.err, /<echo on>로그인을 그만두었습니다\.\n$/);
});

test('a code entered in the app’s window while the sign-in is being stopped counts', async (t) => {
  const met = await ledApp(t);
  met.email = 'firstperson@example.com';
  met.cancel = () => {
    Object.assign(met.rows[0], { state: 'stopping', prompt: { codeSent: true } });
    setTimeout(() => (met.rows = [met.row({ state: 'cancelled', prompt: undefined })]), 1000);
  };
  const run = met.command('login', '계정');
  await run.shows('붙여 넣고 Enter');
  run.child.stdin.write('\x03');
  assert.equal((await run.ended).code, 1);
  assert.match(run.err, /명령을 멈췄습니다\.\n이 계정의 메일은 전과 같습니다: fi/);
});

test('Ctrl+C ends it also while the app does not answer', { timeout: 60_000 }, async (t) => {
  const unsure = '로그인이 멈췄는지 확인하지 못했습니다. 앱의 계정 탭에서 확인하세요.\n';
  // An app that never answers would keep it for two minutes, and after one it is killed (`watch`).
  const stop = async (run, says, code = 1) => {
    run.child.stdin.write('\x03');
    assert.equal((await run.ended).code, code);
    assert.ok((run.out + run.err).endsWith(says + (code ? '' : run.err)), run.out + run.err);
  };
  const silent = async (more) => {
    const met = await ledApp(t, more, terminal);
    let asked = false;
    met.silent = () => void (asked = true);
    met.asked = () => until(() => asked);
    return met;
  };
  await Promise.all([
    (async () => {
      const met = await silent();
      const run = met.command('login', '계정');
      await run.shows('붙여 넣고 Enter');
      met.look = met.silent;
      await met.asked();
      await stop(run, unsure);
    })(),
    // It says what runs, and nothing to the cancelling.
    (async () => {
      const met = await silent({ '/accounts/login/cancel': () => met.silent() });
      const run = met.command('login', '계정');
      await run.shows('붙여 넣고 Enter');
      await stop(run, unsure);
    })(),
    // The code was on its way.
    (async () => {
      const met = await silent({ '/accounts/login/code': () => (met.look = met.silent)() });
      const run = met.command('login', '계정');
      await run.shows('붙여 넣고 Enter');
      run.child.stdin.write('good-code\r');
      await met.asked();
      await stop(run, unsure + '그 사이 로그인이 되었을 수도 있습니다.\n');
      assert.doesNotMatch(run.out, /코드를 확인하는 중/);
    })(),
    // The app started it and does not say so.
    (async () => {
      const met = await silent();
      met.start = () => {
        met.rows = [met.row()];
        met.silent();
      };
      const run = met.command('login', '계정');
      await met.asked();
      await stop(run, '로그인을 그만두었습니다.\n');
      assert.deepEqual(met.posted, ['cancel']);
    })(),
    // Nor whether it did.
    (async () => {
      const met = await silent();
      met.start = met.look = met.silent;
      const run = met.command('login', '계정');
      await met.asked();
      await stop(run, '시작되었는지 확인하지 못했습니다. 앱의 계정 탭에서 확인하세요.\n');
    })(),
    // The sign-in is done, and the look at its mail address takes long.
    (async () => {
      const met = await silent();
      met.email = 'firstperson@example.com';
      met.code = () => {
        met.rows[0].state = 'succeeded';
        met.usage = met.silent;
      };
      const run = met.command('login', '계정');
      await run.shows('붙여 넣고 Enter');
      run.child.stdin.write('good-code\r');
      await run.shows('로그인되었습니다. 메일을 확인하는 중입니다.');
      await met.asked();
      await stop(run, '확인하지 못했습니다. list로 확인하세요.\n', 0);
    })(),
  ]);
});

test('stopped before the sign-in, it starts none', { timeout: 60_000 }, async (t) => {
  let asked;
  const met = await ledApp(t, { '/accounts/usage': () => void (asked = true) });
  const run = met.command('login', '계정');
  await until(() => asked);
  await run.shows('지금 로그인된 메일을 확인하는 중입니다.');
  run.child.stdin.write('\x03');
  assert.equal((await run.ended).code, 1);
  assert.match(run.err, /로그인을 그만두었습니다\.\n$/);
  assert.deepEqual(met.posted, []);
});

test('a start whose answer got lost is cancelled only when it is surely its own', async (t) => {
  // By the clock of the command, so with the real one.
  const met = await ledApp(t, {}, terminal);
  const lost = async (other, behind = 0) => {
    met.posted = [];
    met.start = (request) => {
      const startedAt = new Date(Date.now() - behind).toISOString();
      met.rows = other ? [met.row({ startedAt, ...other })] : [];
      request.socket.destroy();
    };
    const { code, err } = await met.command('login', '계정').ended;
    assert.equal(code, 1);
    return err;
  };
  // The app's clock can be a little behind the command's, as between two processes on Windows.
  for (const behind of [0, 30]) {
    const said = await lost({}, behind);
    assert.match(said, /연결이 끊겨 로그인을 시작하지 못했습니다\. 다시 하세요\.\n$/);
    assert.deepEqual(met.posted, ['cancel']);
  }
  for (const other of [
    undefined,
    { startedAt: new Date(Date.now() - 1000).toISOString() },
    { profileId: 'b' },
    { provider: 'codex-cli' },
    { operation: 'logout' },
  ]) {
    assert.match(await lost(other), /시작되었는지 확인하지 못했습니다\. 앱의 계정 탭에서 확인/);
    assert.deepEqual(met.posted, []);
  }
});

test('an app that ends during the sign-in: the end is said to be unsure', async (t) => {
  const met = await ledApp(t);
  const { start } = met;
  let app;
  met.start = (request, server) => {
    app = server;
    return start();
  };
  const run = met.command('login', '계정');
  await run.shows('붙여 넣고 Enter');
  app.close();
  app.closeAllConnections();
  run.child.stdin.write('\x03');
  assert.equal((await run.ended).code, 1);
  assert.match(run.err, /로그인이 멈췄는지 확인하지 못했습니다\. 앱의 계정 탭에서 확인하세요\.\n$/);
});

// The same in a real terminal, where the system would echo what is typed.
const expect = '/usr/bin/expect';
test('a real terminal shows no code', { skip: !existsSync(expect) && 'no expect' }, async () => {
  signIn('claude-cli', 'otherperson', join(data, 'profiles', work));
  const run = watch(
    spawn(
      expect,
      [
        '-c',
        `set timeout 30
        spawn $env(NODE) $env(SCRIPT) login $env(NAME)
        expect "Enter"
        send "\\032"
        send "good-code-for-$env(WHO)\\r"
        expect eof
        exit [lindex [wait] 3]`,
      ],
      {
        env: {
          ...process.env,
          ACCOUNTSWITCH_DATA: data,
          NODE: process.execPath,
          SCRIPT: script,
          NAME: '작업 계정',
          WHO: 'otherperson',
        },
      },
    ),
  );
  const { code, out } = await run.ended;
  assert.equal(code, 0, out);
  assert.match(out, /전과 같은 메일입니다: ot\*\*\*@example\.com/);
});

test('nothing secret was ever printed, and nothing left this computer', () => {
  for (const secret of [token, headers.Cookie.split('=')[1], `:${port}`, '127.0.0.1'])
    assert.ok(!printed.includes(secret));
  assert.doesNotMatch(printed, /person@|good-|wrong-code|cut-code|SECRET-TYPED/);
  assert.doesNotMatch(printed.replaceAll('\r\n', '\n'), /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/);
  assert.doesNotMatch(printed, /\n\s+at |node:|file:|invented\/folder/);
  assert.deepEqual(app.outside(), []);
});
