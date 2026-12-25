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
const TOO_OLD =
  'AccountSwitch의 답을 읽지 못했습니다. AccountSwitch를 최신 버전으로 업데이트한 뒤 다시 하세요.';
const NO_ANSWER =
  'AccountSwitch가 2분 동안 답하지 않았습니다. 잠시 뒤 list로 어떻게 되었는지 확인하세요.';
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

/** Ends the command with one message; `reason` is the app's own code, when it gave one. */
class Exit extends Error {
  constructor(code, message, reason) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}
const say = (text) => process.stdout.write(text + '\n');

/** Text of the app or a CLI with nothing in it that a terminal acts on. */
const plain = (text) =>
  stripVTControlCharacters(String(text)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
/** The same with mail addresses masked: "so***@example.com". */
const shown = (text) =>
  plain(text).replace(
    /([^\s@]+)@(?=[^\s@])/gu,
    (_, name) => `${name.slice(0, name.length > 3 ? 2 : 1)}***@`,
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
  } catch {
    throw new Exit(3, NOT_RUNNING);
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
  const out = await new Promise((resolve) =>
    // netstat lists every connection of the computer, which can pass the usual 1 MiB.
    execFile(
      program,
      args,
      { windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => resolve(error ? '' : stdout),
    ),
  );
  // netstat's word for the state is translated; a listener is the line with no other end.
  const line = windows
    ? new RegExp(`^\\s*TCP\\s+127\\.0\\.0\\.1:${port}\\s+0\\.0\\.0\\.0:0\\s.*\\s${pid}\\s*$`, 'm')
    : new RegExp(`^${pid}$`, 'm');
  return line.test(out);
}

/** The app's API, signed in as its window is. */
async function openApp() {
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
  const send = (path, data, cookie) =>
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
          timeout: 120_000,
        },
        async (answer) => {
          try {
            let text = '';
            for await (const chunk of answer.setEncoding('utf8')) text += chunk;
            resolve({ status: answer.statusCode, headers: answer.headers, body: JSON.parse(text) });
          } catch {
            reject(new Exit(3, TOO_OLD));
          }
        },
      );
      asked.on('timeout', () => asked.destroy(new Exit(1, NO_ANSWER)));
      asked.on('error', (error) =>
        reject(error instanceof Exit ? error : new Exit(3, NOT_RUNNING)),
      );
      asked.end(data && JSON.stringify(data));
    });
  const session = await send('/session', { token });
  const cookie = session.headers['set-cookie']?.[0].split(';')[0];
  if (session.status !== 200 || !cookie) throw new Exit(3, NOT_RUNNING);
  return async (path, data) => {
    const { status, body } = await send(path, data, cookie);
    if (status === 200 || status === 202) return body;
    const code = /^[A-Z_]+$/.test(body?.code) ? body.code : '';
    if (!code || code === 'NOT_FOUND') throw new Exit(3, TOO_OLD);
    throw new Exit(1, REFUSALS[code] ?? `AccountSwitch가 거절했습니다 (${code}).`, code);
  };
}

/** Every account of the 계정 tab: the CLI's own login, unless it was removed, and the added ones. */
async function accountsOf(api) {
  const data = await api('/accounts');
  if (!Array.isArray(data?.profiles) || !data.active) throw new Exit(3, TOO_OLD);
  return Object.keys(NAMES).flatMap((provider) =>
    [
      ...(data.removedDefaults?.[provider]
        ? []
        : [{ provider, id: 'default', label: data.defaultLabels?.[provider] ?? '기본 계정' }]),
      ...data.profiles.filter((row) => row.provider === provider),
    ].map((row) => ({ ...row, active: data.active[provider] === row.id })),
  );
}
async function usageOf(api) {
  const usage = await api('/accounts/usage');
  if (!Array.isArray(usage?.accounts) || !usage.settings) throw new Exit(3, TOO_OLD);
  return usage;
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
  say([...lines, autoLine(usage.settings)].join('\n'));
}

// --- use, auto

async function use(name, service) {
  const api = await openApp();
  const { provider, id, label, active } = pick(await accountsOf(api), name, service);
  const title = `${NAMES[provider]} 계정 '${shown(label)}'`;
  if (active) return say(`이미 사용 중인 계정입니다: ${title}`);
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
      ? `\n2. 그 페이지에 이 코드를 넣으세요: ${plain(prompt.code)}\n\n승인하면 저절로 끝납니다. 그만두려면 Ctrl+C를 누르세요.`
      : '\n2. 승인한 뒤 나온 코드를 여기에 붙여 넣고 Enter를 누르세요. 넣은 코드는 화면에 보이지 않습니다.\n\n그만두려면 Ctrl+C를 누르세요.',
  );
}

async function login(name, service) {
  // A pipe or a file on either side is a program's: it could feed a code in or keep one.
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Exit(
      2,
      '다시 로그인은 사람이 보는 터미널에서만 됩니다. 터미널 창을 열고 거기서 이 명령을 실행하세요.',
    );
  const api = await openApp();
  const { provider, id, label } = pick(await accountsOf(api), name, service);
  const who = async () =>
    (await usageOf(api)).accounts.find((row) => row.provider === provider && row.id === id);
  const before = (await who())?.email;

  const stop = new AbortController();
  const abort = () => stop.abort();
  // SIGBREAK is Ctrl+Break on Windows, which the terminal does not hand over as a key.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
  for (const signal of signals) process.on(signal, abort);
  // From here to the end the terminal shows nothing that is typed. A terminal that is closed
  // fails on both sides, and the sign-in is still cancelled.
  let typed;
  const keys = createInterface({
    input: process.stdin,
    output: new Writable({ write: (_chunk, _encoding, done) => done() }),
    terminal: true,
    historySize: 0,
  });
  // Enter after a code pasted with its line end is an empty line, not another code.
  keys.on('line', (line) => (typed = line.trim() || typed));
  for (const event of ['SIGINT', 'close', 'error']) keys.on(event, abort);
  for (const stream of [process.stdin, process.stdout, process.stderr]) stream.on('error', abort);

  let job, end;
  try {
    job = await api('/accounts/login', { provider, id });
    if (!job?.id) throw new Exit(3, TOO_OLD);
    say(`${NAMES[provider]} 계정 '${shown(label)}'에 다시 로그인합니다.`);
    if (before) say(`지금까지 이 계정의 메일: ${shown(before)}`);
    let asked = false;
    let missed = 0;
    while (!end && !stop.signal.aborted) {
      // A connection can drop once while the computer sleeps; the app being gone lasts.
      const rows = await api('/accounts/login').catch((error) => {
        if (++missed === 5) throw error;
      });
      if (rows) {
        missed = 0;
        const now = rows.find((row) => row.id === job.id);
        if (!now) end = { state: 'unknown' };
        else if (!['running', 'stopping'].includes(now.state)) end = now;
        else if (!asked && now.prompt?.url && (now.prompt.needsCode || now.prompt.code)) {
          steps(provider, now.prompt);
          asked = true;
          typed = undefined;
        } else if (typed && now.prompt?.needsCode && !now.prompt.codeSent) {
          const code = typed;
          typed = undefined;
          await api('/accounts/login/code', { provider, code }).then(
            () => say('코드를 확인하는 중입니다.'),
            (error) => {
              if (error.reason === 'INVALID_INPUT') say('코드가 아닙니다. 다시 붙여 넣으세요.');
              else if (error.reason !== 'LOGIN_NOT_WAITING') throw error;
            },
          );
        }
      }
      if (!end) await sleep(1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    // The app cancels by service, so only while the one running is the one started here.
    if (job?.id && !end) {
      const rows = await api('/accounts/login').catch(() => []);
      const now = rows.find((row) => row.id === job.id);
      if (now?.state === 'running') await api('/accounts/login/cancel', { provider });
      else if (now?.state === 'succeeded') end = now;
    }
    keys.close();
    for (const signal of signals) process.off(signal, abort);
  }

  if (!end) throw new Exit(1, '로그인을 그만두었습니다.');
  if (end.state === 'cancelled') throw new Exit(1, '이 로그인은 앱에서 취소되었습니다.');
  if (end.state !== 'succeeded')
    throw new Exit(
      1,
      FAILURES[end.reason] ?? '로그인이 어떻게 끝났는지 알 수 없습니다. list로 확인하세요.',
    );
  const after = await who().catch(() => undefined);
  const now = [after?.email, after?.plan].filter(Boolean).map(shown).join(' · ');
  if (!after?.email)
    say('로그인했습니다. 어느 메일로 로그인했는지는 확인하지 못했습니다. list로 확인하세요.');
  else if (!before) say(`로그인했습니다: ${now}\n뜻한 계정이 맞는지 확인하세요.`);
  else if (before.toLowerCase() === after.email.toLowerCase())
    say(`로그인했습니다. 전과 같은 메일입니다: ${now}`);
  else
    say(
      `로그인했지만 전과 다른 메일입니다.\n  전: ${shown(before)}\n  지금: ${now}\n뜻한 계정이 아니면 다시 로그인하세요.`,
    );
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

try {
  await main(process.argv.slice(2));
} catch (error) {
  // Anything else is an answer of an unexpected shape; its text could hold a part of it.
  const { code, message } = error instanceof Exit ? error : new Exit(3, TOO_OLD);
  process.stderr.write(message + '\n');
  process.exitCode = code;
}
