#!/usr/bin/env node
// The 계정 tab of the AccountSwitch running on this computer, from a terminal (SPEC 2.6, ADR-042).
//
//   node account.mjs list [--json]                 the accounts, their use and their sign-in
//   node account.mjs use <name> [claude|chatgpt]   the 사용 button
//   node account.mjs auto on [80|90|95|99]         the 자동 전환 switch
//   node account.mjs auto off
//   node account.mjs login <name> [claude|chatgpt] 다시 로그인, in a terminal a person looks at
//
// Exit codes: 0 done; 1 refused or not finished; 2 a usage mistake; 3 AccountSwitch is not running,
// is not provably the one of this user, or is too old. Node only, Windows and macOS.
//
// The output never holds a token, a session value, the app's address, a whole mail address or a
// sign-in code. The one exception is Codex's one-time code, which the person has to see.

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const NAMES = { 'claude-cli': 'Claude', 'codex-cli': 'ChatGPT' };
const SERVICES = new Map([
  ['claude', 'claude-cli'],
  ['chatgpt', 'codex-cli'],
  ['codex', 'codex-cli'],
]);

const USAGE = `쓰는 법:
  node account.mjs list [--json]
  node account.mjs use <계정 이름> [claude|chatgpt]
  node account.mjs auto on [80|90|95|99]
  node account.mjs auto off
  node account.mjs login <계정 이름> [claude|chatgpt]
이름에 띄어쓰기가 있으면 따옴표로 묶으세요.`;
const NOT_RUNNING =
  'AccountSwitch가 꺼져 있거나, 이 사용자가 켠 것인지 확인하지 못했습니다. 이 컴퓨터에서 AccountSwitch를 다시 켠 뒤 해 보세요.';
const NOT_READABLE =
  '이 사용자는 AccountSwitch의 데이터 폴더를 읽을 수 없습니다. AccountSwitch를 켠 사용자로 실행하세요.';
const TOO_OLD =
  'AccountSwitch의 답을 읽지 못했습니다. AccountSwitch를 최신 버전으로 업데이트한 뒤 다시 하세요.';
const NO_ANSWER =
  'AccountSwitch가 제때 답하지 않았습니다. 잠시 뒤 list로 어떻게 되었는지 확인하세요.';
const LOST =
  'AccountSwitch와 연결이 끊겼습니다. 앱이 켜져 있는지 본 뒤 list로 어떻게 되었는지 확인하세요.';
const STOPPED = '로그인을 그만두었습니다.';
const BUSY =
  '이 서비스의 로그인이나 로그아웃이 이미 진행 중입니다. 그대로 두었습니다. 끝난 뒤 다시 하세요.';

/** The app's refusals; any other code is shown as it is. */
const REFUSALS = {
  PROFILE_IN_USE: BUSY,
  PROFILE_LOGIN_IN_PROGRESS: BUSY,
  SUBSCRIPTION_LOGIN_REQUIRED: '이 계정은 로그인되어 있지 않습니다. 먼저 다시 로그인하세요.',
  CLI_UNAVAILABLE: 'Claude Code나 Codex CLI를 찾지 못했습니다. 앱의 설치 탭에서 먼저 설치하세요.',
  CLI_LOCK_TIMEOUT: 'Claude Code가 로그인을 갱신하는 중입니다. 잠시 뒤 다시 하세요.',
  KEYCHAIN_UNAVAILABLE:
    '키체인을 읽거나 쓰지 못했습니다. 로그인 키체인이 잠겨 있지 않은지 확인하세요.',
  CODEX_KEYRING:
    'Codex CLI 설정(config.toml의 cli_auth_credentials_store) 때문에 로그인을 바꿀 수 없습니다.',
  DEFAULT_LOGIN_UNREADABLE: '로그인 파일을 읽지 못해 계정을 바꾸지 않았습니다.',
  DEFAULT_LOGIN_LOCKED: '로그인 파일을 쓰지 못했습니다. 그 파일을 연 프로그램을 닫고 다시 하세요.',
};
const FAILURES = {
  LOGIN_FAILED: '로그인을 확인하지 못했습니다. 다시 하세요.',
  LOGIN_TIMEOUT: '10분 안에 로그인을 마치지 못했습니다. 다시 하세요.',
  DEVICE_LOGIN_DISABLED:
    '이 계정은 코드로 로그인하는 방식이 막혀 있습니다. ChatGPT 보안 설정에서 기기 코드 로그인을 켜거나, 앱 화면에서 로그인하세요.',
};

/**
 * Ends the command with one message. `reason` is the app's own code, when it gave one, or 'LOST': the
 * request was on its way, and what the app did with it is not known.
 */
class Exit extends Error {
  constructor(code, message, reason) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}
/** Any other error's text could hold a folder of this computer or a part of an answer. */
const known = (error) => (error instanceof Exit ? error : new Exit(3, TOO_OLD));
const say = (text) => process.stdout.write(text + '\n');

/** Text of the app or a CLI with nothing in it that a terminal acts on. */
const plain = (text) =>
  stripVTControlCharacters(String(text)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
/** The same with mail addresses masked: "so***@example.com". A quoted part is hidden whole. */
const shown = (text) =>
  plain(text).replace(
    /((?:"(?:\\.|[^"\\])*"|[^\s@＠﹫"])+)([@＠﹫])(?=[^\s@＠﹫])/gu,
    (_, name, at) =>
      (name.includes('"') ? '' : name.slice(0, name.length > 3 ? 2 : 1)) + '***' + at,
  );

// --- The running app

function dataFolder() {
  if (process.env.ACCOUNTSWITCH_DATA) return process.env.ACCOUNTSWITCH_DATA;
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'AccountSwitch');
  return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'AccountSwitch');
}

/** Port, token and process of the app, from the file it leaves at each start. */
function launch() {
  let file;
  try {
    file = JSON.parse(readFileSync(join(dataFolder(), 'launch.json'), 'utf8'));
  } catch (error) {
    throw new Exit(3, ['EACCES', 'EPERM'].includes(error.code) ? NOT_READABLE : NOT_RUNNING);
  }
  // Exactly what the app writes: no other host, no name to look up, nothing else in the address.
  const [, port, token] = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/#([\w-]+)$/.exec(file?.url) ?? [];
  if (!token || Number(port) > 65535 || !Number.isInteger(file.pid) || file.pid < 1)
    throw new Exit(3, NOT_RUNNING);
  return { port: Number(port), token, pid: file.pid };
}

/**
 * Whether that process is this user's and is the one listening on the port. After a crash the file
 * stays, and another program, or another user's, can get the port or the process number.
 */
async function listening(pid, port) {
  try {
    process.kill(pid, 0); // Signal 0 only asks; another user's process refuses.
  } catch {
    return false;
  }
  const windows = process.platform === 'win32';
  const [program, args] = windows
    ? [`${process.env.SystemRoot}\\System32\\netstat.exe`, ['-ano', '-p', 'TCP']]
    : [
        '/usr/sbin/lsof',
        ['-nP', '-a', '-p', String(pid), `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-t'],
      ];
  // A missing program is an error in the answer; one that may not run can also throw at once.
  const out = await new Promise((resolve, reject) =>
    // netstat lists every connection of the computer, which can pass the usual 1 MiB.
    execFile(
      program,
      args,
      { windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    ),
  ).catch(() => '');
  // netstat's word for the state is translated; a listener is the line with no other end.
  const line = windows
    ? new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${port}\\s+0\\.0\\.0\\.0:0\\s.*\\s${pid}\\s*$`, 'm')
    : new RegExp(`^${pid}$`, 'm');
  return line.test(out);
}

/** The app's API, signed in as its window is. `signal` gives a request up. */
async function openApp(signal) {
  const { port, token, pid } = launch();
  // An agent of its own uses no proxy, whatever the environment says, and `request` follows no
  // redirect. The check comes after connecting and before the first byte: the process listened
  // before this connection was made and still does, so the other end is that process.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  agent.createConnection = (_options, done) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('error', done);
    socket.once('connect', async () => {
      if (await listening(pid, port)) return done(null, socket);
      socket.destroy();
      done(new Exit(3, NOT_RUNNING));
    });
  };
  const send = (path, data, { cookie, signal, timeout = 120_000 }) =>
    new Promise((resolve, reject) => {
      const asked = request(
        {
          agent,
          host: '127.0.0.1',
          port,
          path: '/api/v1' + path,
          method: data ? 'POST' : 'GET',
          headers: {
            ...(data
              ? { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` }
              : {}),
            ...(cookie ? { Cookie: cookie } : {}),
          },
          signal,
          timeout,
        },
        async (answer) => {
          let text = '';
          try {
            for await (const chunk of answer.setEncoding('utf8')) text += chunk;
          } catch {
            return reject(new Exit(3, LOST, 'LOST'));
          }
          try {
            resolve({ status: answer.statusCode, headers: answer.headers, body: JSON.parse(text) });
          } catch {
            reject(new Exit(3, TOO_OLD));
          }
        },
      );
      asked.on('timeout', () => asked.destroy(new Exit(1, NO_ANSWER, 'LOST')));
      asked.on('error', (error) => {
        if (error instanceof Exit) reject(error);
        else if (signal?.aborted) reject(new Exit(1, STOPPED, asked.socket && 'LOST'));
        // Without a socket nothing was sent: nobody answers there.
        else reject(asked.socket ? new Exit(3, LOST, 'LOST') : new Exit(3, NOT_RUNNING));
      });
      asked.end(data && JSON.stringify(data));
    });
  const session = await send('/session', { token }, { signal });
  const cookie = session.headers['set-cookie']?.[0].split(';')[0];
  if (session.status !== 200 || !cookie) throw new Exit(3, NOT_RUNNING);
  return async (path, data, options) => {
    const { status, body } = await send(path, data, { ...options, cookie });
    if (status === 200 || status === 202) return body;
    const code = /^[A-Z_]+$/.test(body?.code) ? body.code : '';
    if (!code || code === 'NOT_FOUND') throw new Exit(3, TOO_OLD);
    throw new Exit(1, REFUSALS[code] ?? `AccountSwitch가 거절했습니다 (${code}).`, code);
  };
}

/**
 * Every account of the 계정 tab, in its order: the CLI's own login, unless it was removed, and the
 * added ones; those the user never moved come last.
 */
async function accountsOf(api, signal) {
  const data = await api('/accounts', undefined, { signal });
  if (!Array.isArray(data?.profiles) || !data.active) throw new Exit(3, TOO_OLD);
  return Object.keys(NAMES).flatMap((provider) => {
    const order = data.order?.[provider] ?? [];
    const place = ({ id }) => (order.includes(id) ? order.indexOf(id) : order.length);
    return [
      ...(data.removedDefaults?.[provider]
        ? []
        : [{ provider, id: 'default', label: data.defaultLabels?.[provider] ?? '기본 계정' }]),
      ...data.profiles.filter((row) => row.provider === provider),
    ]
      .sort((a, b) => place(a) - place(b))
      .map((row) => ({ ...row, active: data.active[provider] === row.id }));
  });
}
async function usageOf(api, options) {
  const usage = await api('/accounts/usage', undefined, options);
  if (!Array.isArray(usage?.accounts) || !usage.settings) throw new Exit(3, TOO_OLD);
  return usage;
}
/** What the app knows of one account's sign-in; undefined when it does not say in half a minute. */
async function signInOf(api, { provider, id }, signal) {
  const usage = await usageOf(api, { signal, timeout: 30_000 }).catch(() => undefined);
  return usage?.accounts.find((row) => row?.provider === provider && row.id === id);
}

/** The one account of that name, as it is or as `list` shows it. */
function pick(rows, name, provider) {
  const wanted = name.trim().normalize();
  const own = rows.filter((row) => !provider || row.provider === provider);
  const fits = own.filter((row) =>
    [row.label, shown(row.label)].some((label) => label.normalize() === wanted),
  );
  if (fits.length === 1) return fits[0];
  throw new Exit(
    1,
    [
      fits.length
        ? '이 이름으로 보이는 계정이 둘 이상입니다. 이름 뒤에 claude나 chatgpt를 붙이세요. 그래도 같으면 앱에서 이름을 바꾸세요.'
        : '그 이름의 계정이 없습니다. 고를 수 있는 계정:',
      ...(fits.length ? fits : own).map((row) => `  ${shown(row.label)} (${NAMES[row.provider]})`),
    ].join('\n'),
  );
}

// --- list

const day = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' });
const minute = new Intl.DateTimeFormat('ko-KR', {
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const useLine = (label, use) =>
  `    ${label} ${use ? Math.round(use.percent) + '%' : '알 수 없음'}` +
  (use?.resetsAt ? ` (${minute.format(new Date(use.resetsAt))}에 초기화)` : '');

/** ChatGPT says how long its shorter window is; Claude's is 5 hours. */
const hours = (session) => Math.round((session.windowSeconds ?? 18000) / 3600);
const ended = (now) =>
  now.error === 'LOGIN_EXPIRED' || (!!now.loginEndsAt && Date.parse(now.loginEndsAt) < Date.now());

function describe({ provider, label, active, now }) {
  const marks = [active && '사용 중', now.limitReached && '한도'].filter(Boolean);
  const lines = [`  ${shown(label)}${marks.length ? ` [${marks.join(', ')}]` : ''}`];
  if (!now.signedIn) return [...lines, '    로그인되어 있지 않음'];
  const who = [now.email, now.plan].filter(Boolean).map(shown).join(' · ');
  if (who) lines.push('    ' + who);
  // ChatGPT can report a 7-day window alone.
  if (now.session) lines.push(useLine(`${hours(now.session)}시간`, now.session));
  else if (provider === 'claude-cli') lines.push(useLine('5시간'));
  lines.push(useLine('7일', now.weekly));
  if (now.state === 'error') lines.push('    사용량 확인 실패');
  if (now.state !== 'ok' && now.checkedAt)
    lines.push(`    마지막으로 확인한 값 (${minute.format(new Date(now.checkedAt))})`);
  if (ended(now)) lines.push('    로그인이 끝남. 다시 로그인해야 함');
  else if (now.loginEndsAt)
    lines.push(`    로그인 끝나는 날: ${day.format(new Date(now.loginEndsAt))}`);
  return lines;
}

const iso = (time) => (time ? new Date(time).toISOString() : null);
const limit = (use) =>
  use ? { usedPercent: Math.round(use.percent), resetsAt: iso(use.resetsAt) } : null;
/** An account in `list --json`. Other programs read these keys: SPEC 2.6 describes each. */
const record = ({ provider, label, active, now }) => ({
  name: shown(label),
  service: provider === 'codex-cli' ? 'codex' : 'claude',
  active,
  needsSignIn: !now.signedIn || ended(now),
  checkedAt: iso(now.checkedAt),
  fiveHour: now.session && hours(now.session) === 5 ? limit(now.session) : null,
  sevenDay: limit(now.weekly),
  signInEndsAt: iso(now.loginEndsAt),
});

async function list(json) {
  const api = await openApp();
  const accounts = await accountsOf(api);
  const usage = await usageOf(api);
  // One without its use was removed between the two answers.
  const rows = accounts
    .map((row) => ({
      ...row,
      now: usage.accounts.find((one) => one.provider === row.provider && one.id === row.id),
    }))
    .filter((row) => row.now);
  const { autoSwitch, threshold } = usage.settings;
  // Printed at once, so a failure leaves nothing half said. The JSON is ASCII: Windows PowerShell
  // reads a program's output in the system's code page.
  if (json)
    return say(
      JSON.stringify({
        version: 1,
        accounts: rows.map(record),
        autoSwitch: { on: autoSwitch, threshold },
      }).replace(
        /[\u0080-\uffff]/g,
        (unit) => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'),
      ),
    );
  const lines = Object.entries(NAMES).flatMap(([provider, title]) => [
    title,
    ...rows.filter((row) => row.provider === provider).flatMap(describe),
  ]);
  lines.push(autoLine(usage.settings));
  const failure = autoSwitch && usage.autoSwitch?.failure;
  if (failure)
    lines.push(
      `자동 전환 실패 · ${NAMES[failure.provider]}: ${REFUSALS[failure.code] ?? plain(failure.code)}`,
    );
  say(lines.join('\n'));
}

// --- use, auto

async function use(name, service) {
  const api = await openApp();
  const account = pick(await accountsOf(api), name, service);
  const { provider, id, label, active } = account;
  const title = `${NAMES[provider]} 계정 '${shown(label)}'`;
  if (active) return say(`이미 사용 중인 계정입니다: ${title}`);
  // The page shows 로그인 in place of 사용 then.
  const now = await signInOf(api, account);
  if (now?.signedIn && ended(now))
    throw new Exit(1, `로그인이 끝난 계정이라 바꾸지 않았습니다. 먼저 다시 로그인하세요: ${title}`);
  await api('/accounts/select', { provider, id });
  say(`바꿨습니다: ${title}`);
  say(
    provider === 'codex-cli'
      ? '켜져 있는 Codex CLI는 다시 시작하면 이 계정을 씁니다.'
      : process.platform === 'darwin'
        ? '켜져 있는 Claude Code도 30초쯤 뒤부터 이 계정을 씁니다.'
        : '켜져 있는 Claude Code도 다음 메시지부터 이 계정을 씁니다.',
  );
}

const autoLine = ({ autoSwitch, threshold }) =>
  `자동 전환: ${autoSwitch ? `켜짐 (기준 ${Number(threshold)}%)` : '꺼짐'}`;

async function auto(on, threshold) {
  const api = await openApp();
  const answer = await api('/accounts/usage-settings', {
    autoSwitch: on,
    ...(threshold ? { threshold: Number(threshold) } : {}),
  });
  if (!answer?.settings) throw new Exit(3, TOO_OLD);
  say(autoLine(answer.settings));
  if (on) say('사용 중인 계정이 이미 기준을 넘었으면 곧 다른 계정으로 바뀝니다.');
}

// --- login

/** What the person does, as soon as the CLI has given the address (and Codex's code). */
function steps(provider, prompt) {
  say(`\n1. 이 주소를 브라우저에서 열어 로그인하고 승인하세요. 10분 안에 마쳐야 합니다.\n`);
  say(plain(prompt.url));
  say(
    provider === 'codex-cli'
      ? `\n2. 그 페이지에 이 코드를 넣으세요.\n\n${plain(prompt.code)}\n\n승인하면 저절로 끝납니다. 그만두려면 Ctrl+C를 누르세요.`
      : '\n2. 승인한 뒤 나온 코드를 여기에 붙여 넣고 Enter를 누르세요. 넣은 코드는 화면에 보이지 않습니다.\n\n그만두려면 Ctrl+C를 누르세요.',
  );
}

/**
 * The person's terminal, from the start of `login` to its end: nothing typed shows, and `signal`
 * says that they want to stop, or that the terminal was closed.
 */
function quietTerminal() {
  const stop = new AbortController();
  const abort = () => stop.abort();
  // SIGBREAK is Ctrl+Break on Windows, which the terminal does not hand over as a key.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
  for (const signal of signals) process.on(signal, abort);
  const keys = createInterface({
    input: process.stdin,
    output: new Writable({ write: (_chunk, _encoding, done) => done() }),
    terminal: true,
    historySize: 0,
  });
  let typed;
  // Enter after a code pasted with its line end is an empty line, not another code.
  keys.on('line', (line) => (typed = line.trim() || typed));
  for (const event of ['SIGINT', 'close', 'error']) keys.on(event, abort);
  // Ctrl+Z would stop the command and leave the sign-in running behind a terminal that is no use.
  keys.on('SIGTSTP', () => {});
  for (const stream of [process.stdin, process.stdout, process.stderr]) stream.on('error', abort);
  return {
    signal: stop.signal,
    /** The last line typed since the one before, if any. */
    take() {
      const line = typed;
      typed = undefined;
      return line;
    },
    /** Forgets what was typed so far, a line without its Enter too. */
    drop() {
      if (stop.signal.aborted) return;
      for (const name of ['e', 'u']) keys.write(null, { ctrl: true, name });
      typed = undefined;
    },
    close() {
      keys.close();
      for (const signal of signals) process.off(signal, abort);
    },
  };
}

/** For what is asked after Ctrl+C: an app that does not answer must not keep the person waiting. */
const SOON = { timeout: 3000 };

/**
 * Cancels this sign-in and waits for its end, as the CLI can save the login while the app still says
 * that it runs. Undefined when that end could not be seen in about 15 seconds.
 */
async function settle(api, { id, provider }, state) {
  let missed = 0;
  for (const limit = Date.now() + 12_000; Date.now() < limit && missed < 5; await sleep(200)) {
    const rows = await api('/accounts/login', undefined, SOON).catch(() => void missed++);
    if (!rows) continue;
    const now = rows.find((row) => row.id === id);
    if (!now) return { state: 'unknown' };
    state.open ||= !!now.prompt?.codeSent;
    // The app cancels by service, so only while the one running is the one started here.
    if (now.state === 'running')
      await api('/accounts/login/cancel', { provider }, SOON).catch(() => void missed++);
    else if (now.state !== 'stopping') return now;
  }
}

/**
 * How much earlier than the request, in ms, the app's time for its start may look. On Windows each
 * Node process counts on from a system clock that moves in steps of 16 ms, so two of them differ by
 * up to a step.
 */
const CLOCKS_DIFFER = 50;

async function start(api, { provider, id }, signal) {
  const began = Date.now();
  // Ctrl+C leaves the app a moment to answer, as the answer says what to cancel.
  const late = new AbortController();
  signal.addEventListener('abort', () => setTimeout(() => late.abort(), SOON.timeout).unref());
  try {
    const job = await api('/accounts/login', { provider, id }, { signal: late.signal });
    if (!job?.id) throw new Exit(3, TOO_OLD);
    return job;
  } catch (error) {
    if (error.reason !== 'LOST') throw error;
  }
  // The answer got lost, and the app may have started it. Only one for this account that is younger
  // than the request is surely this command's.
  const rows = await api('/accounts/login', undefined, SOON).catch(() => []);
  const job = rows.find(
    (row) =>
      row.provider === provider &&
      row.profileId === id &&
      row.operation === 'login' &&
      Date.parse(row.startedAt) >= began - CLOCKS_DIFFER,
  );
  const end = job && (await settle(api, job, {}));
  throw new Exit(
    1,
    end
      ? signal.aborted
        ? STOPPED
        : 'AccountSwitch와 연결이 끊겨 로그인을 시작하지 못했습니다. 다시 하세요.'
      : 'AccountSwitch와 연결이 끊겨 로그인이 시작되었는지 확인하지 못했습니다. 앱의 계정 탭에서 확인하세요.',
  );
}

/**
 * Leads the person through the sign-in until it ends or they stop. `state.end` is the app's word for
 * the end; `state.open` is true once it can have gone through without this command seeing it.
 */
async function follow(api, { provider, id }, terminal, state) {
  const { signal } = terminal;
  let asked = false;
  let missed = 0;
  for (; !signal.aborted; await sleep(1000, undefined, { signal }).catch(() => {})) {
    // A connection can drop once while the computer sleeps; the app being gone lasts.
    const rows = await api('/accounts/login', undefined, { signal }).catch((error) => {
      if (!signal.aborted && ++missed === 5) throw error;
    });
    if (!rows) continue;
    missed = 0;
    const now = rows.find((row) => row.id === id);
    // Claude's code can also be entered in the app's window.
    state.open ||= !!now?.prompt?.codeSent;
    if (!['running', 'stopping'].includes(now?.state))
      return void (state.end = now ?? { state: 'unknown' });
    if (!asked) {
      if (!now.prompt?.url || !(now.prompt.needsCode || now.prompt.code)) continue;
      steps(provider, now.prompt);
      // What was typed before there was anything to answer is no code.
      terminal.drop();
      asked = true;
      // ChatGPT's code is entered on its page, which this command does not see.
      state.open ||= !now.prompt.needsCode;
      continue;
    }
    // The app takes a code by service too, so the id was looked up just now. It says nothing when the
    // CLI asks again, as after a code cut short, so a later line goes as well.
    const code = now.prompt?.needsCode && terminal.take();
    if (!code || signal.aborted) continue;
    try {
      await api('/accounts/login/code', { provider, code }, { signal });
    } catch (error) {
      if (error.reason === 'INVALID_INPUT') say('코드가 아닙니다. 다시 붙여 넣으세요.');
      else if (!['LOGIN_NOT_WAITING', 'LOST'].includes(error.reason)) throw error;
      if (error.reason !== 'LOST') continue;
    }
    state.open = true;
    if (signal.aborted) return;
    say(
      '코드를 확인하는 중입니다. 30초가 지나도 그대로면 코드를 처음부터 끝까지 다시 복사해 붙여 넣고 Enter를 누르세요.',
    );
  }
}

const mailLine = (row) => [row.email, row.plan].filter(Boolean).map(shown).join(' · ');
const sameMail = (before, after) =>
  !!before?.email && before.email.toLowerCase() === after?.email?.toLowerCase();
/** For two mail addresses that are known and differ. */
function bothMails(before, after) {
  const lines = [
    `  전: ${shown(before.email)}${before.signedIn ? '' : ' · 로그인되어 있지 않음'}`,
    `  지금: ${mailLine(after)}`,
  ];
  if (shown(before.email) === shown(after.email)) lines.push('두 메일은 가린 부분이 다릅니다.');
  return [...lines, '뜻한 계정이 아니면 다시 로그인하세요.'].join('\n');
}

/** Who is signed in after a sign-in that did not end as done, but can have gone through. */
function whoNow(before, after) {
  // Also the app's word for a keychain that it cannot read just now.
  if (after?.signedIn === false)
    return '이 계정의 로그인이 보이지 않습니다. 잠시 뒤 list로 확인하세요.';
  const same = sameMail(before, after);
  if (before?.email && after?.email && !same)
    return `하지만 로그인은 이미 되었습니다.\n${bothMails(before, after)}`;
  // Without a login before, which can also be one that could not be read, only who it is now is sure.
  if (same && before.signedIn)
    return `이 계정의 메일은 전과 같습니다: ${mailLine(after)}\n그 사이 새로 로그인되었을 수는 있습니다.`;
  if (after?.email)
    return `이 계정은 지금 이 메일로 로그인되어 있습니다: ${mailLine(after)}\n뜻한 계정이 맞는지 확인하세요.`;
  return '그 사이 로그인이 되었을 수도 있습니다. list로 확인하세요.';
}

async function login(name, service) {
  // A pipe or a file on either side is a program's: it could feed a code in or keep one.
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Exit(
      2,
      '다시 로그인은 사람이 보는 터미널에서만 됩니다. 터미널 창을 열고 거기서 이 명령을 실행하세요.',
    );
  const terminal = quietTerminal();
  try {
    await signIn(terminal, name, service);
  } finally {
    terminal.close();
  }
}

async function signIn(terminal, name, service) {
  const { signal } = terminal;
  const api = await openApp(signal);
  const account = pick(await accountsOf(api, signal), name, service);
  say('지금 로그인된 메일을 확인하는 중입니다.');
  const before = await signInOf(api, account, signal);
  if (signal.aborted) throw new Exit(1, STOPPED);
  const job = await start(api, account, signal);
  say(`${NAMES[account.provider]} 계정 '${shown(account.label)}'에 다시 로그인합니다.`);
  if (before?.email) say(`지금까지 이 계정의 메일: ${shown(before.email)}`);
  say('로그인 주소를 기다리는 중입니다. 그만두려면 Ctrl+C를 누르세요.');

  const state = {};
  const failure = await follow(api, job, terminal, state).then(() => undefined, known);
  const stopped = !state.end;
  if (stopped) {
    say('그만두는 중입니다.');
    state.end = await settle(api, job, state);
  }
  const { end, open } = state;
  const now = () => signInOf(api, account, signal.aborted ? undefined : signal);
  if (end?.state === 'succeeded') {
    say('로그인되었습니다. 메일을 확인하는 중입니다.');
    const after = await now();
    if (!after?.email) say('어느 메일로 로그인했는지는 확인하지 못했습니다. list로 확인하세요.');
    else if (sameMail(before, after)) say(`전과 같은 메일입니다: ${mailLine(after)}`);
    else if (before?.email) say(`전과 다른 메일입니다.\n${bothMails(before, after)}`);
    else say(`이 메일로 로그인했습니다: ${mailLine(after)}\n뜻한 계정이 맞는지 확인하세요.`);
    return;
  }
  const lines = [failure?.message];
  if (!end)
    lines.push(
      '로그인이 멈췄는지 확인하지 못했습니다. 앱의 계정 탭에서 확인하세요.',
      open && '그 사이 로그인이 되었을 수도 있습니다.',
    );
  else if (stopped) lines.push(!failure && (open ? '명령을 멈췄습니다.' : STOPPED));
  else if (end.state === 'cancelled') lines.push('이 로그인은 앱에서 취소되었습니다.');
  else
    lines.push(
      FAILURES[end.reason] ?? '로그인이 어떻게 끝났는지 알 수 없습니다. list로 확인하세요.',
    );
  if (end && open) {
    say('지금 누구로 로그인되어 있는지 확인하는 중입니다.');
    lines.push(whoNow(before, await now()));
  }
  throw new Exit(failure?.code ?? 1, lines.filter(Boolean).join('\n'));
}

// ---

async function main([command, ...rest]) {
  const [first, second] = rest;
  if (command === 'list' && (!rest.length || (first === '--json' && rest.length === 1)))
    return list(!!first);
  if (command === 'auto' && first === 'off' && rest.length === 1) return auto(false);
  if (
    command === 'auto' &&
    first === 'on' &&
    (rest.length === 1 || (rest.length === 2 && ['80', '90', '95', '99'].includes(second)))
  )
    return auto(true, second);
  const service = SERVICES.get(second?.toLowerCase());
  if (first?.trim() && (rest.length === 1 || (rest.length === 2 && service))) {
    if (command === 'use') return use(first, service);
    if (command === 'login') return login(first, service);
  }
  // Nothing typed is repeated: it could be a code.
  throw new Exit(2, USAGE);
}

function finish(error) {
  const { code, message } = known(error);
  process.exitCode = code;
  process.stderr.write(message + '\n');
}
// A reader that has gone, such as a closed terminal, is no failure of the command.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
process.on('uncaughtException', (error) => {
  finish(error);
  process.stderr.write('', () => process.exit());
});
main(process.argv.slice(2)).catch(finish);
