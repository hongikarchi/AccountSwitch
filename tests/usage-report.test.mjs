import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  listen,
  signIn,
  standInForProviders,
  startReceiver,
  useScratchHome,
} from './usage-report-helpers.mjs';

// 사용량 보내기 (SPEC 2.7, ADR-044): a scratch home and data folder, invented accounts, stand-ins
// for the providers and for the receiving server. No real login is read, and nothing leaves this
// computer.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-report-')));
const home = useScratchHome(root);
const providers = standInForProviders({ first: [42.4, 61], second: [100, 88], third: [7, 23] });
const FAKE_SECURITY = resolve('tests/fake-security.mjs');
process.env.FAKE_KEYCHAIN_FILE = join(root, 'keychain.json');
const { startServer } = await import('../src/server/server.ts');
const { SecretStore } = await import('../src/core/secret-store.ts');
const { UsageSender } = await import('../src/core/usage-report/usage-sender.ts');
const { sentName, usageReport } = await import('../src/core/usage-report/usage-report.ts');
const { codeUsed, needsReconnect, parseReport, problemText, sentText } =
  await import('../src/ui/accounts/usage-report-logic.ts');
const { errors } = await import('../src/ui/shared/gateway.ts');

const closing = [];
test.after(async () => {
  for (const close of closing) await close();
  providers.restore();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});
const receiverFor = async () => {
  const receiver = await startReceiver();
  closing.push(receiver.close);
  return receiver;
};
const keychain = () =>
  existsSync(process.env.FAKE_KEYCHAIN_FILE)
    ? Object.keys(JSON.parse(readFileSync(process.env.FAKE_KEYCHAIN_FILE, 'utf8'))).length
    : 0;

const MINUTE = 60_000;
const START = Date.parse('2030-01-01T09:00:00.000Z');
const ID = '11111111-2222-4333-8444-555555555555';
/** Every field a row and a profile can have, each with a value that must not get out. */
const data = () => ({
  version: 2,
  profiles: [
    { id: ID, provider: 'claude-cli', label: '개인 계정', extra: 'LEAK-profile' },
    { id: 'codex-row', provider: 'codex-cli', label: '작업' },
  ],
  active: { 'claude-cli': ID, 'codex-cli': 'default' },
  defaultLabels: { 'claude-cli': '회사 계정', 'codex-cli': 'leak@example.com' },
  order: { 'claude-cli': [ID, 'default'] },
});
const rows = () => [
  {
    provider: 'claude-cli',
    id: 'default',
    signedIn: true,
    email: 'leak-mail@example.com',
    plan: 'LEAK-plan',
    loginEndsAt: '2030-01-14T03:04:05.678Z',
    session: { percent: 42.4, resetsAt: '2030-01-01T11:59:59.700Z', extra: 'LEAK-window' },
    weekly: { percent: 130.2, resetsAt: null },
    models: [{ name: 'LEAK-model', percent: 1, resetsAt: null }],
    limitReached: true,
    checkedAt: '2030-01-01T08:59:00.000Z',
    state: 'ok',
    token: 'LEAK-token',
  },
  {
    provider: 'claude-cli',
    id: ID,
    signedIn: true,
    limitReached: false,
    state: 'token-expired',
    error: 'LOGIN_EXPIRED',
  },
  {
    provider: 'codex-cli',
    id: 'default',
    signedIn: true,
    session: { percent: 5, resetsAt: '2030-01-01T10:00:20.000Z', windowSeconds: 18_000 },
    weekly: { percent: 6, resetsAt: '2030-01-03T10:00:31.000Z', windowSeconds: 604_800 },
    limitReached: false,
    checkedAt: '2030-01-01T08:58:00.000Z',
    state: 'ok',
  },
  {
    provider: 'codex-cli',
    id: 'codex-row',
    signedIn: false,
    limitReached: false,
    state: 'signed-out',
  },
];

test('the report holds the settled keys and nothing else of an account', () => {
  const report = usageReport(data(), rows(), START);
  assert.deepEqual(report, {
    version: 1,
    sentAt: '2030-01-01T09:00:00.000Z',
    accounts: [
      {
        name: '개인 계정',
        service: 'claude',
        active: true,
        needsSignIn: true,
        checkedAt: null,
        fiveHour: null,
        sevenDay: null,
        signInEndsAt: null,
      },
      {
        name: '회사 계정',
        service: 'claude',
        active: false,
        needsSignIn: false,
        checkedAt: '2030-01-01T08:59:00.000Z',
        fiveHour: { usedPercent: 42, resetsAt: '2030-01-01T12:00:00.000Z' },
        sevenDay: { usedPercent: 130, resetsAt: null },
        signInEndsAt: '2030-01-14T03:04:05.678Z',
      },
      {
        // The name was a mail address: the service and the place in its list instead.
        name: 'ChatGPT 1',
        service: 'codex',
        active: true,
        needsSignIn: false,
        checkedAt: '2030-01-01T08:58:00.000Z',
        fiveHour: { usedPercent: 5, resetsAt: '2030-01-01T10:00:00.000Z' },
        sevenDay: { usedPercent: 6, resetsAt: '2030-01-03T10:01:00.000Z' },
        signInEndsAt: null,
      },
      {
        name: '작업',
        service: 'codex',
        active: false,
        needsSignIn: true,
        checkedAt: null,
        fiveHour: null,
        sevenDay: null,
        signInEndsAt: null,
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(report), /leak|11111111|codex-row|token|@/i);
});

test('a limit that is not one of five hours, an ended sign-in, a removed and a new account', () => {
  const [claude, , codex] = rows();
  const profiles = { ...data(), removedDefaults: { 'claude-cli': true } };
  const use = [
    claude,
    {
      ...codex,
      session: { ...codex.session, windowSeconds: 3600 },
      weekly: { percent: -3, resetsAt: null },
    },
  ];
  // The first Claude account was removed, and the second one has no row yet.
  assert.deepEqual(
    usageReport(profiles, use, START).accounts.map((account) => [
      account.name,
      account.fiveHour,
      account.sevenDay.usedPercent,
    ]),
    [['ChatGPT 1', null, 0]],
  );
  const late = usageReport(data(), rows(), Date.parse('2030-01-15T00:00:00Z'));
  assert.equal(late.accounts[1].needsSignIn, true);
});

test('names: an at-sign or nothing to see is replaced, invisible characters go', () => {
  for (const name of [
    'a@b',
    'a＠example.com',
    'a﹫b',
    'a\u200b@b',
    ' ',
    '\u200b\u2060',
    '\u3164',
    '\u2800',
    '\u0301',
    '\ue000',
    '\ud800',
  ])
    assert.equal(sentName(name), undefined, JSON.stringify(name));
  assert.equal(sentName('회사\u202e 계정\n'), '회사 계정');
  assert.equal(sentName(' 👩🏽 팀 '), '👩🏽 팀');
  const labels = { 'claude-cli': 'someone@example.com', 'codex-cli': '\u200b' };
  const report = usageReport({ ...data(), defaultLabels: labels }, rows(), START);
  assert.deepEqual(
    report.accounts.map(({ name }) => name),
    ['개인 계정', 'Claude 2', 'ChatGPT 1', '작업'],
  );
});

/** A sender with invented rows and a clock of its own; `connect` as the page does it. */
async function senderFor({ receiver, directory = mkdtempSync(join(root, 'data-')), ...more } = {}) {
  receiver ??= await receiverFor();
  const now = { ms: START };
  const use = { rows: rows(), looks: 0, before: async () => {} };
  const store = { platform: 'darwin', security: FAKE_SECURITY };
  const make = () => {
    const sender = new UsageSender({
      directory,
      secrets: new SecretStore({ directory, ...store }),
      profiles: { list: data },
      usage: {
        all: async (...asked) => {
          use.asked = asked;
          use.looks++;
          await use.before();
          return use.rows;
        },
      },
      now: () => now.ms,
      localHttp: true,
      ...more,
    });
    closing.push(() => sender.close());
    return sender;
  };
  const sender = make();
  const reports = () => receiver.calls.filter(({ url }) => url === '/api/report_usage');
  const connect = async (it = sender, to = receiver) => {
    const status = await it.connect({
      address: to.address,
      code: to.code(),
      computer: '작업용 컴퓨터',
    });
    for (let left = 200; it.looking && left; left--) await sleep(20);
    return status;
  };
  /** A look this many minutes later. */
  const after = async (minutes, it = sender) => {
    now.ms += minutes * MINUTE;
    await it.tick();
    return reports().length;
  };
  return { sender, make, receiver, directory, now, use, reports, connect, after };
}

test('off: no look, no call, no file', async () => {
  const { sender, receiver, directory, use, after } = await senderFor();
  assert.deepEqual(sender.status(), { connected: false });
  assert.equal(await after(600), 0);
  assert.equal(use.looks, 0);
  assert.equal(receiver.calls.length, 0);
  assert.deepEqual(readdirSync(directory), []);
});

test('connecting sends the code as typed, the name and at once a report', async () => {
  const { sender, receiver, connect, reports } = await senderFor();
  assert.deepEqual(await connect(), {
    connected: true,
    computer: '작업용 컴퓨터',
    sentAt: undefined,
    problem: undefined,
  });
  const [first, second] = receiver.calls;
  assert.equal(first.url, '/api/connect_computer');
  assert.equal(first.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(first.text), {
    version: 1,
    code: 'ABCD-EFGH',
    computer: '작업용 컴퓨터',
  });
  assert.equal(second.url, '/api/report_usage');
  assert.equal(second.headers.authorization, 'Bearer invented-key-1');
  assert.equal(reports().length, 1);
  assert.deepEqual([...receiver.states.values()][0].report, usageReport(data(), rows(), START));
  assert.equal(sender.status().sentAt, '2030-01-01T09:00:00.000Z');
});

test('at most every five minutes, only a change, otherwise once an hour', async () => {
  const { use, connect, after, make } = await senderFor();
  await connect();
  use.rows[0].session.percent = 50;
  assert.equal(await after(4), 1, 'not before its turn');
  assert.equal(use.looks, 1, 'and nothing is read before it');
  assert.equal(await after(1), 2);
  assert.deepEqual(use.asked, [false, 60 * MINUTE], 'accounts not in use: once an hour');
  // Read again, and the reset time wobbles within its minute: no change.
  use.rows[0].checkedAt = '2030-01-01T09:05:00.000Z';
  use.rows[0].session.resetsAt = '2030-01-01T12:00:00.300Z';
  assert.equal(await after(5), 2);
  // The same after the app was started again.
  const again = make();
  assert.equal(await after(50, again), 2);
  assert.equal(await after(5, again), 3, 'an hour after the last one');
  use.rows[0].session.resetsAt = '2030-01-01T17:00:00.000Z';
  assert.equal(await after(5, again), 4);
});

test('a clock that is put back holds nothing up, also after a restart', async () => {
  const NINE_HOURS = 9 * 60;
  for (const restart of [false, true]) {
    for (const changed of [false, true]) {
      const { sender, use, now, connect, after, make } = await senderFor();
      now.ms += NINE_HOURS * MINUTE;
      await connect();
      if (changed) use.rows[0].session.percent = 50;
      const it = restart ? make() : sender;
      assert.equal(await after(-NINE_HOURS, it), 2, `restart ${restart}, changed ${changed}`);
      assert.equal(await after(4, it), 2, 'and its turns are kept from then on');
    }
    const { sender, receiver, use, connect, after, make } = await senderFor();
    await connect();
    use.rows[0].session.percent = 50;
    receiver.answer = [429, undefined, { 'Retry-After': '36000' }];
    assert.equal(await after(5), 2);
    receiver.answer = undefined;
    assert.equal(await after(-NINE_HOURS, restart ? make() : sender), 3);
  }
});

test('two looks never overlap', async () => {
  const { sender, use, connect, now, reports } = await senderFor();
  await connect();
  const gate = Promise.withResolvers();
  use.before = () => gate.promise;
  use.rows[0].session.percent = 50;
  now.ms += 5 * MINUTE;
  const looks = [sender.tick(), sender.tick()];
  gate.resolve();
  await Promise.all(looks);
  assert.equal(use.looks, 2);
  assert.equal(reports().length, 2);
});

test('refused content (400, 413) is not sent again, also after a restart; a change is', async () => {
  for (const status of [400, 413]) {
    const { sender, receiver, use, connect, after, make } = await senderFor();
    await connect();
    receiver.answer = [status];
    use.rows[0].session.percent = 50;
    assert.equal(await after(5), 2);
    assert.equal(sender.status().problem, 'REFUSED');
    receiver.answer = undefined;
    assert.equal(await after(5), 2);
    assert.equal(await after(120, make()), 2);
    use.rows[0].session.percent = 51;
    assert.equal(await after(5), 3);
    assert.equal(sender.status().problem, undefined);
    // Back to what was refused: still not, and the page says why nothing goes.
    use.rows[0].session.percent = 50;
    assert.equal(await after(120), 3);
    assert.equal(sender.status().problem, 'REFUSED');
  }
});

test('an unknown key (401) ends the sending until the user connects again', async () => {
  const { sender, receiver, use, connect, after, make } = await senderFor();
  await connect();
  receiver.states.clear();
  use.rows[0].session.percent = 50;
  assert.equal(await after(5), 2);
  assert.equal(sender.status().problem, 'CUT_OFF');
  const { looks } = use;
  assert.equal(await after(120), 2);
  assert.equal(await after(120, make()), 2);
  assert.equal(use.looks, looks, 'nothing is read for it either');
  const before = keychain();
  await connect();
  assert.equal(sender.status().problem, undefined);
  assert.equal(receiver.states.size, 1);
  assert.equal(keychain(), before, 'the earlier connection left nothing behind');
});

test('a redirect is never followed, with the code or with the key', async () => {
  const elsewhere = [];
  const other = createServer((request, response) => {
    elsewhere.push(request.url);
    response.end();
  });
  await listen(other);
  closing.push(() => new Promise((done) => other.close(done)));
  const Location = `http://127.0.0.1:${other.address().port}/api/report_usage`;
  for (const status of [301, 302, 303, 307, 308]) {
    const { sender, receiver, use, connect, after } = await senderFor();
    receiver.answer = [status, undefined, { Location }];
    await assert.rejects(connect(), { code: 'REPORT_ADDRESS_MOVED' });
    receiver.answer = undefined;
    await connect();
    receiver.answer = [status, undefined, { Location }];
    use.rows[0].session.percent = 50;
    assert.equal(await after(5), 2);
    assert.equal(sender.status().problem, 'MOVED');
    receiver.answer = undefined;
    assert.equal(await after(120), 2);
  }
  assert.deepEqual(elsewhere, []);
});

test('429 waits as long as it is told, in seconds or until a time', async () => {
  const { sender, receiver, use, connect, after, now, make } = await senderFor();
  await connect();
  use.rows[0].session.percent = 50;
  receiver.answer = [429, undefined, { 'Retry-After': '1200' }];
  assert.equal(await after(5), 2);
  assert.equal(sender.status().problem, 'UNSENT');
  assert.equal(await after(19), 2);
  assert.equal(await after(0, make()), 2, 'also after a restart');
  receiver.answer = [
    429,
    undefined,
    { 'Retry-After': new Date(now.ms + 31 * MINUTE).toUTCString() },
  ];
  assert.equal(await after(1), 3);
  assert.equal(await after(29), 3);
  // Without a time, or with one that is over: the next turn. Never for longer than a day.
  receiver.answer = [429];
  assert.equal(await after(1), 4);
  receiver.answer = [429, undefined, { 'Retry-After': '9'.repeat(400) }];
  assert.equal(await after(5), 5);
  receiver.answer = undefined;
  assert.equal(await after(24 * 60 - 1), 5);
  assert.equal(await after(1), 6);
  assert.equal(sender.status().problem, undefined);
});

test('a server error, another answer or none: again at the next turn', async () => {
  for (const status of [500, 503, 404, 200]) {
    const { sender, receiver, use, connect, after } = await senderFor();
    await connect();
    use.rows[0].session.percent = 50;
    receiver.answer = [status];
    assert.equal(await after(5), 2);
    assert.equal(sender.status().problem, 'UNSENT');
    assert.equal(sender.status().sentAt, '2030-01-01T09:00:00.000Z');
    assert.equal(await after(1), 2);
    receiver.answer = undefined;
    // Also when the numbers are by then what they were.
    use.rows[0].session.percent = 42.4;
    assert.equal(await after(4), 3);
    assert.equal(sender.status().problem, undefined);
  }
  const { sender, receiver, use, connect, after } = await senderFor();
  await connect();
  await receiver.close();
  use.rows[0].session.percent = 50;
  await after(5);
  assert.equal(sender.status().problem, 'UNSENT');
});

test('connecting: what is refused changes nothing', async () => {
  const { sender, receiver, directory, connect } = await senderFor();
  const attempt = (more) =>
    sender.connect({ address: receiver.address, code: 'NOPE-NOPE', computer: '집', ...more });
  const port = new URL(receiver.address).port;
  for (const address of [
    '',
    'example.com',
    'http://example.com',
    `http://localhost:${port}`,
    `http://user:pass@127.0.0.1:${port}`,
    'https://user@example.com',
    'ftp://example.com',
    'file:///C:/x',
  ])
    await assert.rejects(attempt({ address }), { code: 'REPORT_ADDRESS_INVALID' }, address);
  for (const computer of ['', ' \u200b', 'me@example.com', 'me＠home', '가'.repeat(41)])
    await assert.rejects(attempt({ computer }), { code: 'REPORT_COMPUTER_INVALID' }, computer);
  assert.equal(receiver.calls.length, 0, 'refused here, before the code is spent');

  const items = keychain();
  await assert.rejects(attempt(), { code: 'REPORT_CODE_REFUSED' });
  receiver.code('OLDC-ODE1', -1);
  await assert.rejects(attempt({ code: 'OLDC-ODE1' }), { code: 'REPORT_CODE_REFUSED' });
  for (const [answer, code] of [
    [[429, undefined, { 'Retry-After': '60' }], 'REPORT_TOO_MANY_TRIES'],
    [[404], 'REPORT_NO_RECEIVER'],
    [[500], 'REPORT_NO_RECEIVER'],
    [[200, { key: 'two\nlines' }], 'REPORT_NO_RECEIVER'],
    [[200, { other: 1 }], 'REPORT_NO_RECEIVER'],
    [[200], 'REPORT_NO_RECEIVER'],
  ]) {
    receiver.answer = answer;
    await assert.rejects(attempt(), { code }, code);
  }
  receiver.answer = undefined;
  assert.deepEqual(sender.status(), { connected: false });
  assert.deepEqual(readdirSync(directory), []);
  assert.equal(keychain(), items, 'no key is left in the keychain');

  // 40 characters of two UTF-16 units each still fit, and only the origin of the address is used.
  const status = await sender.connect({
    address: `${receiver.address}/some/page?x=1#y`,
    code: receiver.code('Abcd-1234'),
    computer: '🖥'.repeat(40),
  });
  assert.equal(status.connected, true);
  assert.equal(receiver.calls.at(-1).url, '/api/connect_computer');
  // Somebody who is connected and mistypes a code stays connected.
  await assert.rejects(attempt(), { code: 'REPORT_CODE_REFUSED' });
  assert.equal(sender.status().connected, true);
  await connect();
});

test('connecting again disconnects the earlier connection at its own address', async () => {
  for (const answer of [undefined, [401], [500], 'closed']) {
    const { sender, receiver, connect } = await senderFor();
    const items = keychain();
    await connect();
    receiver.answer = answer === 'closed' ? undefined : answer;
    if (answer === 'closed') await receiver.close();
    const other = await receiverFor();
    await connect(sender, other);
    if (answer !== 'closed') {
      const call = receiver.calls.at(-1);
      assert.equal(call.url, '/api/disconnect_computer');
      assert.equal(call.headers.authorization, 'Bearer invented-key-1');
    }
    if (!answer) assert.equal(receiver.states.size, 0);
    assert.ok([...other.states.values()][0].report);
    assert.equal(sender.status().problem, undefined);
    assert.equal(keychain(), items + 1, 'and its key is gone here');
  }
  // One that does not answer holds up neither the user nor 연결 끊기.
  const { sender, receiver, connect } = await senderFor();
  await connect();
  receiver.answer = 'hold';
  const other = await receiverFor();
  const begun = Date.now();
  await sender.connect({ address: other.address, code: other.code(), computer: '집' });
  while (receiver.calls.length < 3) await sleep(10);
  assert.deepEqual(await sender.disconnect(), { connected: false, told: true });
  assert.ok(Date.now() - begun < 5000);
  assert.equal(other.states.size, 0);
});

test('without the switch of the tests http is refused, on this computer too', async () => {
  const { sender, receiver } = await senderFor({ localHttp: undefined });
  await assert.rejects(
    sender.connect({ address: receiver.address, code: receiver.code(), computer: '집' }),
    { code: 'REPORT_ADDRESS_INVALID' },
  );
  assert.equal(receiver.calls.length, 0);
});

test('a system that cannot protect the key: the code is not spent', async () => {
  const { sender, receiver, directory } = await senderFor();
  process.env.FAKE_KEYCHAIN_DENY = '1';
  try {
    await assert.rejects(
      sender.connect({ address: receiver.address, code: receiver.code(), computer: '집' }),
      { code: 'SECRET_STORE_UNAVAILABLE' },
    );
  } finally {
    delete process.env.FAKE_KEYCHAIN_DENY;
  }
  assert.equal(receiver.calls.length, 0);
  assert.deepEqual(readdirSync(directory), []);
});

test('연결 끊기 deletes the key here whatever the answer is', async () => {
  for (const [answer, told] of [
    [undefined, true],
    [[401], true],
    [[500], false],
    [[302, undefined, { Location: 'https://example.com/' }], false],
  ]) {
    const { sender, receiver, directory, connect, after } = await senderFor();
    const items = keychain();
    await connect();
    assert.equal(keychain(), items + 1);
    receiver.answer = answer;
    assert.deepEqual(await sender.disconnect(), { connected: false, told });
    const call = receiver.calls.at(-1);
    assert.equal(call.url, '/api/disconnect_computer');
    assert.equal(call.headers.authorization, 'Bearer invented-key-1');
    assert.equal(call.headers['content-type'], undefined);
    assert.equal(call.text, '');
    if (!answer) assert.equal(receiver.states.size, 0);
    assert.deepEqual(sender.status(), { connected: false });
    assert.deepEqual(readdirSync(directory), []);
    assert.equal(keychain(), items);
    assert.equal(await after(120), 1, 'nothing more is sent');
  }
  const { sender, receiver, connect } = await senderFor();
  await connect();
  await receiver.close();
  assert.deepEqual(await sender.disconnect(), { connected: false, told: false });
  assert.deepEqual(await sender.disconnect(), { connected: false, told: true });
});

test('연결 끊기 while a report is on its way: it does not come back', async () => {
  const { sender, receiver, directory, use, now, connect, reports } = await senderFor();
  await connect();
  use.rows[0].session.percent = 50;
  now.ms += 5 * MINUTE;
  receiver.answer = 'hold';
  const report = sender.tick();
  while (receiver.calls.length < 3) await sleep(10);
  receiver.answer = undefined;
  const begun = Date.now();
  assert.deepEqual(await sender.disconnect(), { connected: false, told: true });
  assert.ok(Date.now() - begun < 5000, 'the running report is given up');
  await report;
  assert.deepEqual(readdirSync(directory), []);
  // And while the numbers are still being read.
  await connect();
  const gate = Promise.withResolvers();
  use.before = () => gate.promise;
  now.ms += 60 * MINUTE;
  const look = sender.tick();
  await sender.disconnect();
  const calls = receiver.calls.length;
  gate.resolve();
  await look;
  assert.equal(receiver.calls.length, calls);
  assert.deepEqual(readdirSync(directory), []);
  // Connected anew meanwhile: the next look sends, without a wait left over from the one given up.
  const second = Promise.withResolvers();
  use.before = () => second.promise;
  const { looks } = use;
  const again = () =>
    sender.connect({ address: receiver.address, code: receiver.code(), computer: '집' });
  await again();
  while (use.looks === looks) await sleep(10);
  await sender.disconnect();
  await again();
  const sent = reports().length;
  second.resolve();
  while (sender.looking) await sleep(10);
  await sender.tick();
  assert.equal(reports().length, sent + 1);
});

test('연결 끊기 while the key is being opened: nothing is read or sent any more', async () => {
  // The first opening is before the numbers are read, the second before they are sent.
  for (const held of [1, 2]) {
    const directory = mkdtempSync(join(root, 'opening-'));
    const secrets = new SecretStore({ directory, platform: 'darwin', security: FAKE_SECURITY });
    const { sender, use, now, connect, reports } = await senderFor({ directory, secrets });
    await connect();
    const reached = Promise.withResolvers();
    const gate = Promise.withResolvers();
    let opened = 0;
    secrets.openApart = async (sealed) => {
      if (++opened === held) {
        reached.resolve();
        await gate.promise;
      }
      return SecretStore.prototype.openApart.call(secrets, sealed);
    };
    use.rows[0].session.percent = 50;
    now.ms += 5 * MINUTE;
    const look = sender.tick();
    await reached.promise;
    const { looks } = use;
    const gone = sender.disconnect();
    gate.resolve();
    assert.deepEqual(await gone, { connected: false, told: true });
    await look;
    assert.equal(use.looks, looks);
    assert.equal(reports().length, 1);
    assert.deepEqual(readdirSync(directory), []);
  }
});

test('a call without an answer is given up after 15 seconds', async (t) => {
  const { sender, receiver, use, now, connect } = await senderFor();
  await connect();
  use.rows[0].session.percent = 50;
  now.ms += 5 * MINUTE;
  receiver.answer = 'hold';
  const limit = new AbortController();
  const asked = t.mock.method(AbortSignal, 'timeout', () => limit.signal);
  const report = sender.tick();
  while (receiver.calls.length < 3) await sleep(10);
  assert.deepEqual(asked.mock.calls.at(-1)?.arguments, [15_000]);
  limit.abort();
  await report;
  assert.equal(sender.status().problem, 'UNSENT');
});

test('quitting gives up a running report at once and tells of no problem', async () => {
  const { sender, receiver, use, now, connect, make } = await senderFor();
  await connect();
  use.rows[0].session.percent = 50;
  now.ms += 5 * MINUTE;
  receiver.answer = 'hold';
  const report = sender.tick();
  while (receiver.calls.length < 3) await sleep(10);
  const begun = Date.now();
  await sender.close();
  await report;
  assert.ok(Date.now() - begun < 5000);
  assert.equal(make().status().problem, undefined);
  receiver.answer = undefined;
  now.ms += 60 * MINUTE;
  await sender.tick();
  assert.equal(receiver.calls.length, 3);
});

test('a key that cannot be opened, or a changed file: nothing is sent', async (t) => {
  const { directory, receiver, use, connect, after, make } = await senderFor();
  await connect();
  const file = join(directory, 'usage-report.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const { value } = saved.sealed;
  const changed = (value.startsWith('A') ? 'B' : 'A') + value.slice(1);
  writeFileSync(file, JSON.stringify({ ...saved, sealed: { ...saved.sealed, value: changed } }));
  use.rows[0].session.percent = 50;
  const next = make();
  const { looks } = use;
  const opening = t.mock.method(SecretStore.prototype, 'openApart').mock;
  assert.equal(await after(5, next), 1);
  assert.equal(next.status().problem, 'LOCKED');
  assert.equal(await after(4, next), 1);
  assert.equal(opening.callCount(), 1, 'not tried again before the next turn');
  assert.equal(await after(1, next), 1);
  assert.equal(opening.callCount(), 2);
  assert.equal(use.looks, looks, 'numbers that cannot be sent are not read');
  assert.deepEqual(await next.disconnect(), { connected: false, told: false });
  assert.equal(receiver.calls.length, 2);
  writeFileSync(file, '{ not json');
  assert.deepEqual(make().status(), { connected: false });
});

test('a store key gone from the keychain: connecting again and 연결 끊기 still work', async () => {
  const { receiver, directory, use, connect, after, make } = await senderFor();
  // A running app remembers the opened key: each time the app was started again since.
  const restarted = () => {
    writeFileSync(process.env.FAKE_KEYCHAIN_FILE, '{}');
    return make();
  };
  await connect();
  use.rows[0].session.percent = 50;
  const items = readFileSync(process.env.FAKE_KEYCHAIN_FILE);
  const locked = restarted();
  assert.equal(await after(5, locked), 1);
  assert.equal(locked.status().problem, 'LOCKED');
  // Only locked for a while: the next turn sends.
  writeFileSync(process.env.FAKE_KEYCHAIN_FILE, items);
  assert.equal(await after(5, locked), 2);
  assert.equal(locked.status().problem, undefined);
  use.rows[0].session.percent = 51;
  const second = restarted();
  assert.equal(await after(5, second), 2);
  assert.equal(second.status().problem, 'LOCKED');
  await connect(second);
  assert.equal(second.status().problem, undefined);
  assert.equal(await after(0, second), 3);
  assert.deepEqual(await restarted().disconnect(), { connected: false, told: false });
  assert.deepEqual(readdirSync(directory), []);
  assert.equal(receiver.calls.length, 5, 'two connections, and three reports in all');
});

const script = (path, args, env) =>
  new Promise((done) =>
    execFile(
      process.execPath,
      [resolve('setup-content/claude/skills', path), ...args],
      { env: { ...process.env, ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY, ...env } },
      (error, out, err) => done({ code: error?.code ?? 0, out, err }),
    ),
  );

test('beside the 키 store: neither sees nor opens the other', async () => {
  const { sender, directory, connect } = await senderFor();
  const store = new SecretStore({ directory, platform: 'darwin', security: FAKE_SECURITY });
  await store.save({ name: 'MY_KEY', kind: 'key', value: 'an-invented-value' });
  await connect();
  const list = JSON.stringify(await store.list());
  assert.doesNotMatch(list, /invented-key|usage|report|apart/i);
  const env = { ACCOUNTSWITCH_DATA: directory };
  const told = await script('secret-store/scripts/secret.mjs', ['list'], env);
  assert.doesNotMatch(told.out + told.err, /invented-key|apart|usage-report/i);
  for (const name of ['apart', 'APART', 'usage-report', 'USAGE_REPORT'])
    assert.notEqual((await script('secret-store/scripts/secret.mjs', ['get', name], env)).code, 0);
  // What it is sealed as is fixed: with another name every connected computer would lose its key.
  const { sealed } = JSON.parse(readFileSync(join(directory, 'usage-report.json'), 'utf8'));
  const { [`accountswitch-secret-store/${sealed.key.account}`]: key } = JSON.parse(
    readFileSync(process.env.FAKE_KEYCHAIN_FILE, 'utf8'),
  );
  const raw = Buffer.from(sealed.value, 'base64');
  const opening = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), raw.subarray(0, 12));
  opening.setAAD(Buffer.from('accountswitch-secret-v1\0apart\0value'));
  opening.setAuthTag(raw.subarray(12, 28));
  const text = opening.update(raw.subarray(28), undefined, 'utf8') + opening.final('utf8');
  assert.deepEqual(Object.keys(JSON.parse(text)), ['address', 'key']);
  // Its sealed value put into the store as an entry opens as nothing.
  const file = join(directory, 'secrets.json');
  const before = readFileSync(file, 'utf8');
  const entry = { name: 'MY_KEY', kind: 'key', updatedAt: '', fields: { value: sealed.value } };
  writeFileSync(file, JSON.stringify({ version: 1, key: sealed.key, entries: [entry] }));
  assert.equal(
    (await new SecretStore({ directory, platform: 'darwin', security: FAKE_SECURITY }).list())
      .error,
    'SECRET_STORE_LOCKED',
  );
  writeFileSync(file, before);
  // Emptying one leaves the other.
  await store.remove('MY_KEY');
  assert.equal(sender.status().connected, true);
  await store.save({ name: 'MY_KEY', kind: 'key', value: 'an-invented-value' });
  assert.deepEqual(await sender.disconnect(), { connected: false, told: true });
  assert.equal((await store.list()).error, undefined);
});

test(
  'Windows: the real DPAPI seals the key',
  { skip: process.platform !== 'win32' && 'Windows only' },
  async () => {
    const directory = mkdtempSync(join(root, 'dpapi-'));
    const { sender, make, receiver, use, connect, after } = await senderFor({
      directory,
      secrets: new SecretStore({ directory }),
    });
    await connect();
    const text = readFileSync(join(directory, 'usage-report.json'), 'utf8');
    assert.equal(JSON.parse(text).sealed.key.protection, 'dpapi-user');
    assert.doesNotMatch(text, /invented-key|127\.0\.0\.1|ABCD-EFGH/);
    use.rows[0].session.percent = 50;
    assert.equal(await after(5, make()), 2);
    assert.equal(sender.status().problem, undefined);
    assert.equal(receiver.states.size, 1);
  },
);

test('through the app: the numbers of the app, and no key, code or address anywhere', async () => {
  const directory = join(root, 'app');
  mkdirSync(directory);
  signIn(home, 'claude-cli', 'first', undefined, {
    refreshTokenExpiresAt: Date.parse('2099-03-04T12:00:00Z'),
  });
  signIn(home, 'codex-cli', 'third');
  const receiver = await receiverFor();
  const logged = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  for (const name of Object.keys(original))
    console[name] = (...parts) => logged.push(inspect(parts, { depth: null }));
  // Logins in files, never in the macOS keychain, as when the app is made on Windows.
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const app = await startServer({
    directory,
    secretStore: { platform: 'darwin', security: FAKE_SECURITY },
    usageReport: { localHttp: true },
  });
  Object.defineProperty(process, 'platform', real);
  const answers = [];
  try {
    const { origin } = new URL(app.url);
    const headers = { 'Content-Type': 'application/json', Origin: origin };
    const page = async (path, input) => {
      const answer = await fetch(`${origin}/api/v1${path}`, {
        headers,
        ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}),
      });
      headers.Cookie ??= answer.headers.get('set-cookie')?.split(';')[0];
      const text = await answer.text();
      answers.push(text);
      return { status: answer.status, body: JSON.parse(text) };
    };
    const token = new URL(app.launchUrl).hash.slice(1);
    assert.equal((await fetch(`${origin}/api/v1/usage-report`)).status, 401);
    await page('/session', { token });
    const { body: second } = await page('/accounts', {
      provider: 'claude-cli',
      label: '개인 계정',
    });
    signIn(home, 'claude-cli', 'second', join(directory, 'profiles', second.id));
    assert.deepEqual((await page('/usage-report')).body, { connected: false });
    assert.equal(providers.seen.reads, 0, 'nothing is read while it is off');

    const input = { address: receiver.address, code: 'WRONG-CODE', computer: '작업용 컴퓨터' };
    const wrong = await page('/usage-report/connect', input);
    assert.deepEqual([wrong.status, wrong.body.code], [409, 'REPORT_CODE_REFUSED']);
    const closed = await receiverFor();
    await closed.close();
    const none = await page('/usage-report/connect', { ...input, address: closed.address });
    assert.deepEqual([none.status, none.body.code], [409, 'REPORT_NO_RECEIVER']);
    assert.deepEqual(logged, [], 'a failed call is not logged: its error names the address');
    const extra = await page('/usage-report/connect', { ...input, other: 1 });
    assert.equal(extra.status, 400);
    const connected = await page('/usage-report/connect', { ...input, code: receiver.code() });
    assert.deepEqual(connected.body, { connected: true, computer: '작업용 컴퓨터' });
    let status;
    for (let left = 200; !status?.sentAt && left; left--) {
      await sleep(25);
      ({ body: status } = await page('/usage-report'));
    }
    assert.deepEqual(Object.keys(status).sort(), ['computer', 'connected', 'sentAt']);
    assert.equal(providers.seen.reads, 3);

    // The same numbers as the 계정 tab, without another read, and as the command of 2.6 lists them.
    const { body: usage } = await page('/accounts/usage');
    assert.equal(providers.seen.reads, 3);
    const { report } = [...receiver.states.values()][0];
    assert.deepEqual(
      report.accounts.map(({ fiveHour, sevenDay }) => [fiveHour.usedPercent, sevenDay.usedPercent]),
      usage.accounts.map((row) => [
        Math.round(row.session.percent),
        Math.round(row.weekly.percent),
      ]),
    );
    writeFileSync(
      join(directory, 'launch.json'),
      JSON.stringify({ url: app.launchUrl, pid: process.pid }),
    );
    const listed = await script('account-switch/scripts/account.mjs', ['list', '--json'], {
      ACCOUNTSWITCH_DATA: directory,
    });
    assert.equal(listed.code, 0, listed.err);
    const near = (limit) => ({
      ...limit,
      resetsAt: Math.round(Date.parse(limit.resetsAt) / MINUTE),
    });
    const minutes = (accounts) =>
      accounts.map((row) => ({
        ...row,
        fiveHour: near(row.fiveHour),
        sevenDay: near(row.sevenDay),
        signInEndsAt: row.signInEndsAt && Date.parse(row.signInEndsAt),
        checkedAt: Date.parse(row.checkedAt),
      }));
    assert.deepEqual(minutes(report.accounts), minutes(JSON.parse(listed.out).accounts));

    const file = readFileSync(join(directory, 'usage-report.json'), 'utf8');
    assert.doesNotMatch((await page('/secrets')).status + JSON.stringify(answers), /apart/);
    const gone = await page('/usage-report/disconnect', {});
    assert.deepEqual(gone.body, { connected: false, told: true });
    assert.equal(existsSync(join(directory, 'usage-report.json')), false);
    for (const [where, text] of Object.entries({
      file,
      answers: answers.join(),
      logged: logged.join(),
    })) {
      assert.ok(!text.includes('invented-key'), `the key in ${where}`);
      assert.ok(!text.includes('ABCD-EFGH'), `the code in ${where}`);
      assert.ok(!text.includes(receiver.address), `the address in ${where}`);
    }
    assert.doesNotMatch(
      receiver.calls.map(({ url, text }) => url + text).join(),
      /token|example\.com|first|second|third|profiles/,
    );
  } finally {
    await app.close();
    Object.assign(console, original);
  }
  assert.deepEqual(providers.seen.outside, []);
});

test('the page: what the row says', (t) => {
  // What a system calls the halves of the day differs from one version of Node to the next.
  t.mock.method(Date.prototype, 'toLocaleTimeString', () => 'AM');
  const now = new Date(2030, 0, 2, 9, 0);
  const at = (day, hour) => new Date(2030, 0, day, hour, 5).toISOString();
  const row = (more) => parseReport({ connected: true, computer: '작업용 컴퓨터', ...more });
  assert.equal(sentText(row(), now), '작업용 컴퓨터');
  assert.equal(sentText(row({ sentAt: at(2, 8) }), now), '작업용 컴퓨터 · 오전 08:05 보냄');
  assert.equal(
    sentText(row({ sentAt: at(1, 18) }), now),
    '작업용 컴퓨터 · 1월 1일 오후 06:05 보냄',
  );
  assert.equal(problemText(row()), '');
  for (const problem of ['CUT_OFF', 'MOVED', 'LOCKED']) {
    assert.match(problemText(row({ problem })), /다시 연결하세요\.$/);
    assert.equal(needsReconnect(row({ problem })), true);
  }
  for (const problem of ['REFUSED', 'UNSENT']) {
    assert.match(problemText(row({ problem })), /다시 보냅니다\.$/);
    assert.equal(needsReconnect(row({ problem })), false);
  }
  assert.match(problemText(parseReport({ connected: false, told: false })), /보일 수 있습니다\.$/);
  assert.equal(problemText(parseReport({ connected: false, told: true })), '');
  for (const code of [
    'REPORT_ADDRESS_INVALID',
    'REPORT_COMPUTER_INVALID',
    'REPORT_CODE_REFUSED',
    'REPORT_TOO_MANY_TRIES',
    'REPORT_ADDRESS_MOVED',
    'REPORT_NO_RECEIVER',
  ])
    assert.match(errors[code], /[가-힣].*\.$/);
});

test('the page: a code is kept until it was sent', () => {
  const after = (code) => codeUsed(Object.assign(new Error('-'), code && { code }));
  for (const code of ['REPORT_CODE_REFUSED', 'REPORT_TOO_MANY_TRIES', 'REPORT_ADDRESS_MOVED'])
    assert.equal(after(code), true, code);
  for (const code of [
    'REPORT_ADDRESS_INVALID',
    'REPORT_COMPUTER_INVALID',
    'REPORT_NO_RECEIVER',
    'SECRET_STORE_UNAVAILABLE',
    undefined,
  ])
    assert.equal(after(code), false, code);
});

/** The page's parts, built as the page is. `react` may stand in for the real one. */
async function pageParts(react = React) {
  const { outputFiles } = await build({
    entryPoints: ['src/ui/accounts/usage-report.tsx'],
    bundle: true,
    packages: 'external',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
  });
  const require = createRequire(import.meta.url);
  const module = { exports: {} };
  new Function('module', 'require', outputFiles[0].text)(module, (name) =>
    name === 'react' ? react : require(name),
  );
  return module.exports;
}

test('the page: where the code comes from, and Enter twice disconnects nothing', async () => {
  const { ConfirmDisconnect, ConnectForm } = await pageParts();
  const drawn = (part) => renderToStaticMarkup(React.createElement(part, { busy: false }));
  assert.match(drawn(ConnectForm), /받는 화면에서 본인이 만든 코드만 넣으세요\./);
  assert.equal(drawn(ConfirmDisconnect).match(/autofocus/gi).length, 1);
  assert.match(drawn(ConfirmDisconnect), /<button[^>]*autofocus[^>]*>취소</i);
});

test('the page: the code field is emptied only after the code was sent', async (t) => {
  for (const [code, kept] of [
    ['REPORT_ADDRESS_INVALID', true],
    ['REPORT_CODE_REFUSED', false],
  ]) {
    // What React does for one part without a browser: it remembers the state and draws it again.
    const state = [];
    let at;
    const useState = (first) => {
      const place = at++;
      state[place] ??= first;
      return [state[place], (next) => (state[place] = next)];
    };
    const { ConnectForm } = await pageParts({ ...React, useState });
    const form = () => {
      at = 0;
      return ConnectForm({});
    };
    const inputs = (part) =>
      part?.type === 'input'
        ? [part]
        : [part?.props?.children].flat(Infinity).flatMap((it) => (it ? inputs(it) : []));
    const field = () => inputs(form()).find(({ props }) => props.placeholder === 'ABCD-EFGH').props;
    field().onChange({ target: { value: 'TEST-0001' } });
    t.mock.method(globalThis, 'fetch', async () => Response.json({ code }, { status: 409 }));
    form().props.onSubmit({ preventDefault() {} });
    while (!renderToStaticMarkup(form()).includes(errors[code])) await sleep(5);
    assert.equal(field().value, kept ? 'TEST-0001' : '', code);
  }
});
