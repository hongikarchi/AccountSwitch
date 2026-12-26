import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { AccountProfiles } from '../src/core/accounts/account-profiles.ts';
import { AccountUsageService } from '../src/core/accounts/account-usage.ts';
import { AutoSwitch } from '../src/core/accounts/auto-switch.ts';
import { LowUsage } from '../src/core/accounts/low-usage.ts';

// The notice that the Claude account in use runs short (SPEC 3.11, ADR-048): the file the app keeps,
// and the hook that reads it, with invented accounts in a scratch folder.

const SCRIPT = resolve('setup-content/claude/skills/account-switch/scripts/low-usage.mjs');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms) => new Date(Date.now() - ms);
const later = (ms) => new Date(Date.now() + ms).toISOString();
const scratch = (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'accountswitch-low-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

// --- The hook

/** The file as the app writes it. */
const LOW = {
  pid: process.pid,
  id: 'default',
  name: '회사 계정',
  checkedAt: ago(MINUTE).toISOString(),
  limits: [{ limit: 'sevenDay', usedPercent: 91.4, resetsAt: later(3 * HOUR) }],
  others: [{ name: '개인 계정', checkedAt: ago(MINUTE).toISOString(), usedPercent: 20 }],
};

function computer(t, over) {
  const data = scratch(t);
  const folder = join(data, 'low-usage');
  mkdirSync(folder);
  const low = (more) =>
    writeFileSync(join(folder, 'account.json'), JSON.stringify({ ...LOW, ...more }));
  low(over);
  const hook = (input) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [SCRIPT], {
        env: { ...process.env, ACCOUNTSWITCH_DATA: data },
      });
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8').on('data', (text) => (out += text));
      child.stderr.on('data', (text) => (err += text));
      child.on('close', (code) => {
        assert.deepEqual([code, err], [0, '']);
        done(out);
      });
      child.stdin.end(input);
    });
  return {
    data,
    low,
    hook,
    /** A chat of this computer, with the transcript Claude Code keeps of it. */
    chat(name) {
      const transcript = join(data, `${name}.jsonl`);
      const write = (type, text) =>
        appendFileSync(
          transcript,
          JSON.stringify({ type, message: { content: [{ type: 'text', text }] } }) + '\n',
        );
      write('user', '안녕');
      return {
        /** What the hook tells the AI at a prompt. */
        prompt: () => hook(JSON.stringify({ transcript_path: transcript, prompt: '다음' })),
        answers: (text) => write('assistant', text),
        write,
        quietFor: (ms) => {
          for (const file of [transcript, ...readdirSync(folder).map((name) => join(folder, name))])
            utimesSync(file, ago(ms), ago(ms));
        },
      };
    },
  };
}
const lineOf = (context) => /^계정 알림: .+$/m.exec(context)?.[0];

test('one chat is told once, with the computer, the account, the limit, the refill and who has room', async (t) => {
  const pc = computer(t);
  const [first, second] = [pc.chat('first'), pc.chat('second')];
  const context = await first.prompt();
  assert.match(
    lineOf(context),
    /^계정 알림: \S+에서 쓰는 Claude 계정\(회사 계정\)은 7일 한도의 91%를 썼고 (오늘|내일) (오전|오후) \d+:\d\d에 다시 채워집니다\. 여유가 있는 계정: 개인 계정\(20% 사용\)\. 어느 계정으로 바꿀까요\?$/,
  );
  // The way to switch stays the skill, and only on the user's word.
  assert.match(context, /Never switch the account on your own\..+account-switch skill/);
  first.answers(`4입니다.\n\n${lineOf(context)}`);
  assert.equal(await second.prompt(), '');
  assert.equal(await first.prompt(), '');
  // The same refill, a little different at each reading, also across the hour.
  for (const off of [-40 * MINUTE, 2000, 40 * MINUTE]) {
    pc.low({ limits: [{ ...LOW.limits[0], usedPercent: 97, resetsAt: later(3 * HOUR + off) }] });
    assert.equal(await second.prompt(), '', String(off));
  }
});

test('the refill is written the Korean way on every Node, at midnight and noon too', async (t) => {
  const times = [
    [0, 0, '오전 12:00'],
    [0, 5, '오전 12:05'],
    [9, 5, '오전 9:05'],
    [12, 0, '오후 12:00'],
    [21, 27, '오후 9:27'],
  ];
  await Promise.all(
    times.map(async ([hour, minute, words]) => {
      const time = new Date();
      time.setDate(time.getDate() + 3);
      time.setHours(hour, minute, 0, 0);
      const pc = computer(t, { limits: [{ ...LOW.limits[0], resetsAt: time.toISOString() }] });
      const line = lineOf(await pc.chat('chat').prompt());
      const day = `${time.getMonth() + 1}월 ${time.getDate()}일`;
      assert.ok(line.includes(` 91%를 썼고 ${day} ${words}에 다시 채워집니다.`), line);
    }),
  );
});

test('another limit, another refill and another account are each told', async (t) => {
  const pc = computer(t);
  const chat = pc.chat('chat');
  const [week] = LOW.limits;
  const short = { limit: 'fiveHour', usedPercent: 100, resetsAt: later(HOUR) };
  for (const over of [
    {},
    { limits: [short, week] },
    { limits: [{ ...week, resetsAt: later(100 * HOUR) }] },
    { id: '11111111-1111-4111-8111-111111111111' },
  ]) {
    pc.low(over);
    const line = lineOf(await chat.prompt());
    assert.ok(line, JSON.stringify(over));
    // Only what is new: the week was said before.
    if (over.limits?.length === 2) assert.match(line, /은 5시간 한도의 100%를 썼고 [^.]+\. 여유/);
    chat.answers(line);
    assert.equal(await chat.prompt(), '');
  }
});

test('of prompts at the same moment one is told', async (t) => {
  const pc = computer(t);
  const chats = Array.from({ length: 6 }, (_, index) => pc.chat(`chat${index}`));
  const told = (await Promise.all(chats.map((chat) => chat.prompt()))).filter(Boolean);
  assert.equal(told.length, 1);
});

test('a line that was never said is given again: to that chat, then to another, three times at most', async (t) => {
  const pc = computer(t);
  const [first, second] = [pc.chat('first'), pc.chat('second')];
  assert.ok(await first.prompt());
  // Its answer is still to come, so nobody else says it too.
  assert.equal(await second.prompt(), '');
  // The turn was cut short. The user quoting the line is no answer.
  first.write('user', '계정 알림: 이라는 게 뭐야?');
  assert.ok(await first.prompt());
  first.quietFor(14 * MINUTE);
  assert.equal(await second.prompt(), '');
  first.quietFor(16 * MINUTE);
  assert.ok(await second.prompt());
  second.quietFor(16 * MINUTE);
  assert.equal(await first.prompt(), '');
});

test('a session that keeps no transcript does not use the notice up', async (t) => {
  const pc = computer(t);
  const chat = pc.chat('chat');
  assert.ok(await pc.hook(JSON.stringify({ transcript_path: join(pc.data, 'none.jsonl') })));
  assert.equal(await chat.prompt(), '');
  chat.quietFor(2 * MINUTE);
  assert.ok(await chat.prompt());
});

test('numbers older than ten minutes come with their age, and an account without numbers apart', async (t) => {
  const read = (ms) => ago(ms).toISOString();
  const pc = computer(t, {
    checkedAt: read(31 * MINUTE),
    others: [
      { name: '예비', checkedAt: read(50 * HOUR) },
      { name: '개인 계정', checkedAt: read(3.5 * HOUR), usedPercent: 20 },
      { name: '새 계정' },
      { name: '팀 계정', checkedAt: read(MINUTE), usedPercent: 30 },
    ],
  });
  const line = lineOf(await pc.chat('chat').prompt());
  assert.match(line, /\(회사 계정\)은 31분 전 기준으로 7일 한도의 91%를 썼고 /);
  assert.match(
    line,
    /여유가 있는 계정: 예비\(한도가 다시 채워짐\), 개인 계정\(3시간 전 20% 사용\), 팀 계정\(30% 사용\)\. 사용량을 모르는 계정: 새 계정\. 어느 계정으로 바꿀까요\?$/,
  );
  const unread = computer(t, { others: [{ name: '새 계정' }] });
  assert.match(
    lineOf(await unread.chat('chat').prompt()),
    /다시 채워집니다\. 사용량을 모르는 계정: 새 계정\. 어느 계정으로 바꿀까요\?$/,
  );
});

test('each prompt leaves a sign, the first one too; without the data folder nothing is made', async (t) => {
  const pc = computer(t);
  const sign = join(pc.data, 'low-usage', 'prompt');
  const chat = pc.chat('chat');
  // No account runs short, and on a computer where the notice was just turned on there is no folder.
  rmSync(join(pc.data, 'low-usage'), { recursive: true });
  for (let i = 0; i < 2; i++) {
    assert.equal(await chat.prompt(), '');
    assert.equal(readFileSync(sign, 'utf8'), '');
    rmSync(sign);
  }
  rmSync(pc.data, { recursive: true });
  assert.equal(await pc.hook('{"prompt":"다음"}'), '');
  assert.equal(existsSync(pc.data), false);
});

test('old numbers, a limit that has refilled, an app that is off and a broken file say nothing', async (t) => {
  const pc = computer(t);
  const chat = pc.chat('chat');
  const { child, pid } = await new Promise((done) => {
    const child = spawn(process.execPath, ['-e', '0']);
    child.on('close', () => done({ child, pid: child.pid }));
  });
  assert.equal(child.exitCode, 0);
  for (const over of [
    { checkedAt: ago(61 * MINUTE).toISOString() },
    { checkedAt: undefined },
    { limits: [{ ...LOW.limits[0], resetsAt: ago(MINUTE).toISOString() }] },
    { limits: 'many' },
    { pid },
  ]) {
    pc.low(over);
    assert.equal(await chat.prompt(), '', JSON.stringify(over));
  }
  writeFileSync(join(pc.data, 'low-usage', 'account.json'), '{ "pid": ');
  assert.equal(await chat.prompt(), '');
  rmSync(join(pc.data, 'low-usage'), { recursive: true });
  assert.equal(await chat.prompt(), '');
  // Nothing of it used the notice up, and an event it cannot read is no error either.
  pc.low();
  for (const input of ['', 'text', '{}']) assert.equal(await pc.hook(input), '', input);
  assert.ok(await chat.prompt());
});

test('mail addresses in names are masked, and without room nothing is asked', async (t) => {
  const pc = computer(t, {
    name: 'someone@example.com',
    others: [{ ...LOW.others[0], name: '팀 other@example.com', usedPercent: 3 }],
  });
  const context = await pc.chat('chat').prompt();
  assert.match(
    lineOf(context),
    /계정\(so\*\*\*@example\.com\)은 .+: 팀 ot\*\*\*@example\.com\(3% 사용\)/,
  );
  assert.doesNotMatch(context, /someone|other@/);
  const alone = computer(t, { others: [] });
  assert.match(
    lineOf(await alone.chat('chat').prompt()),
    /다시 채워집니다\. 여유가 확인된 다른 계정은 없습니다\.$/,
  );
});

// --- The file the app keeps

const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';
const row = (id, session, weekly, more) => ({
  provider: 'claude-cli',
  id,
  signedIn: true,
  email: `${id}@example.com`,
  session: { percent: session, resetsAt: later(HOUR) },
  weekly: { percent: weekly, resetsAt: later(50 * HOUR) },
  limitReached: session >= 100 || weekly >= 100,
  checkedAt: ago(MINUTE).toISOString(),
  state: 'ok',
  ...more,
});

function app(t, rows, { settings, failure } = {}) {
  const directory = scratch(t);
  const file = join(directory, 'low-usage', 'account.json');
  const state = {
    rows,
    active: 'default',
    settings: { autoSwitch: false, threshold: 90, ...settings },
    autoSwitch: { failure },
    on: true,
  };
  const low = new LowUsage({
    directory,
    profiles: {
      selected: () => state.active,
      list: () => ({
        profiles: [
          { provider: 'claude-cli', id: OTHER, label: '개인 계정' },
          { provider: 'claude-cli', id: THIRD, label: '예비' },
          { provider: 'codex-cli', id: 'codex', label: '다른 서비스' },
        ],
      }),
    },
    usage: { cached: () => state.rows, settings: () => state.settings },
    autoSwitch: state.autoSwitch,
    on: () => state.on,
  });
  return {
    state,
    file,
    look: () => {
      low.update();
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
    },
  };
}

test('the file is there while the account in use runs short, and says only what is needed', (t) => {
  const pc = app(t, [row('default', 40, 91), row(OTHER, 20, 10), row(THIRD, 5, 96)]);
  const [current, other] = pc.state.rows;
  assert.deepEqual(pc.look(), {
    pid: process.pid,
    id: 'default',
    name: '기본 계정',
    checkedAt: current.checkedAt,
    limits: [{ limit: 'sevenDay', usedPercent: 91, resetsAt: current.weekly.resetsAt }],
    others: [{ name: '개인 계정', checkedAt: other.checkedAt, usedPercent: 20 }],
  });
  // The same again after the account was changed, and one of an earlier start goes too.
  pc.state.active = OTHER;
  assert.equal(pc.look(), undefined);
  const next = app(t, [row('default', 40, 89.9)]);
  mkdirSync(join(next.file, '..'));
  writeFileSync(next.file, '{}');
  assert.equal(next.look(), undefined);
  // A limit without a refill time could not be told once per refill.
  next.state.rows = [row('default', 40, 95, { weekly: { percent: 95, resetsAt: null } })];
  assert.equal(next.look(), undefined);
  next.state.rows = [row('default', 95, 95, { signedIn: false })];
  assert.equal(next.look(), undefined);
});

test('with the notice off the app makes nothing, and what it had made goes at once', (t) => {
  const pc = app(t, [row('default', 40, 91)]);
  pc.state.on = false;
  assert.equal(pc.look(), undefined);
  assert.equal(existsSync(join(pc.file, '..')), false);
  pc.state.on = true;
  assert.ok(pc.look());
  pc.state.on = false;
  assert.equal(pc.look(), undefined);
});

test('an account has room only when it is signed in and its last numbers are under 80 %', (t) => {
  const others = (more, session = 10) => {
    const rows = [row('default', 95, 10), row(OTHER, session, 10, more), row(THIRD, 5, 60)];
    return app(t, rows)
      .look()
      .others.map(({ name }) => name);
  };
  assert.deepEqual(others(), ['개인 계정', '예비']);
  assert.deepEqual(others({}, 79), ['예비', '개인 계정']);
  assert.deepEqual(others({}, 80), ['예비']);
  for (const more of [
    { signedIn: false },
    { error: 'LOGIN_EXPIRED' },
    { loginEndsAt: ago(MINUTE).toISOString() },
  ])
    assert.deepEqual(others(more), ['예비'], JSON.stringify(more));
});

test('old numbers of another account count until its limit refills, and none at all is said', (t) => {
  const checkedAt = ago(3 * HOUR).toISOString();
  const other = (session, weekly) => {
    const window = ([percent, resetsAt]) => ({ percent, resetsAt });
    const more = { checkedAt, session: window(session), weekly: window(weekly) };
    const rows = [row('default', 95, 10), row(OTHER, 0, 0, more), row(THIRD, 95, 10)];
    return app(t, rows).look().others;
  };
  const [past, next] = [ago(MINUTE).toISOString(), later(HOUR)];
  const name = '개인 계정';
  assert.deepEqual(other([20, next], [10, next]), [{ name, checkedAt, usedPercent: 20 }]);
  // Full by its last numbers, and not refilled since.
  assert.deepEqual(other([20, next], [100, next]), []);
  assert.deepEqual(other([100, past], [40, next]), [{ name, checkedAt, usedPercent: 40 }]);
  assert.deepEqual(other([0, null], [100, past]), [{ name, checkedAt }]);
  // Never read since the app started, or read without an answer.
  const without = { session: undefined, weekly: undefined, checkedAt: undefined, state: 'error' };
  assert.deepEqual(app(t, [row('default', 95, 10), row(OTHER, 0, 0, without)]).look().others, [
    { name },
    { name: '예비' },
  ]);
});

test('with auto switch on it speaks only when auto switch cannot help', (t) => {
  const on = (threshold) => ({ settings: { autoSwitch: true, threshold } });
  // It will switch by itself, now or at its own threshold.
  assert.equal(app(t, [row('default', 95, 10), row(OTHER, 20, 10)], on(90)).look(), undefined);
  assert.equal(app(t, [row('default', 95, 10)], on(99)).look(), undefined);
  // Nowhere to go.
  const full = [row('default', 95, 10), row(OTHER, 85, 10), row(THIRD, 85, 10)];
  assert.deepEqual(app(t, full, on(90)).look().others, []);
  // 75 % is too much for auto switch at 80, and still room for a person who asks for it.
  assert.equal(
    app(t, [row('default', 95, 10), row(OTHER, 75, 10), full[2]], on(80)).look().others.length,
    1,
  );
  // Its last try failed, for this service.
  const rows = [row('default', 95, 10), row(OTHER, 20, 10), full[2]];
  const failed = (provider) => app(t, rows, { ...on(99), failure: { provider } }).look();
  assert.equal(failed('codex-cli'), undefined);
  assert.equal(failed('claude-cli').others.length, 1);
});

test('a folder that cannot be written is no error', (t) => {
  const pc = app(t, [row('default', 95, 10)]);
  writeFileSync(join(pc.file, '..'), 'a file in the place of the folder');
  assert.equal(pc.look(), undefined);
});

// --- The reading a prompt gives cause for (SPEC 2.3), with the app's own parts and a pretend service

function readings(t) {
  const directory = scratch(t);
  const home = join(directory, 'home');
  const profiles = new AccountProfiles(join(directory, 'profiles'), () => false);
  const second = profiles.add('claude-cli', '개인 계정').id;
  const signIn = (folder, token) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: token } }),
    );
  };
  signIn(join(home, '.claude'), 'first');
  signIn(profiles.directory('claude-cli', second), 'second');
  const state = { now: Date.now(), on: true, asked: [], switched: [], answer: undefined };
  const now = () => state.now;
  const usage = new AccountUsageService({
    profiles,
    file: join(directory, 'usage-settings.json'),
    home,
    now,
    fetch: async (_, { headers }) => {
      state.asked.push(headers.Authorization.slice('Bearer '.length));
      return (
        state.answer ??
        Response.json({
          five_hour: { utilization: 40, resets_at: later(HOUR) },
          seven_day: { utilization: 99, resets_at: later(50 * HOUR) },
        })
      );
    },
  });
  const auto = new AutoSwitch({
    usage,
    profiles,
    now,
    switchTo: async (...to) => void state.switched.push(to),
  });
  const low = new LowUsage({
    directory,
    profiles,
    usage,
    autoSwitch: auto,
    on: () => state.on,
    now,
  });
  const sign = join(directory, 'low-usage', 'prompt');
  mkdirSync(join(sign, '..'));
  return {
    state,
    usage,
    sign,
    file: join(directory, 'low-usage', 'account.json'),
    /** Minutes go by, with a prompt before the last of them; how often the service was asked. */
    async after(minutes, prompts = 1) {
      const before = state.asked.length;
      state.now += (minutes - 1) * MINUTE;
      for (let i = 0; i < prompts; i++) {
        writeFileSync(sign, '');
        utimesSync(sign, new Date(state.now), new Date(state.now));
      }
      state.now += MINUTE;
      await auto.tick();
      await low.look();
      return state.asked.length - before;
    },
  };
}

test('a prompt has the account in use read, that one only, once in five minutes and only when prompted', async (t) => {
  const pc = readings(t);
  assert.equal(await pc.after(60, 0), 0);
  assert.equal(await pc.after(1, 5), 1);
  assert.equal(JSON.parse(readFileSync(pc.file, 'utf8')).limits[0].usedPercent, 99);
  assert.equal(await pc.after(1), 0);
  assert.equal(await pc.after(3), 0);
  assert.equal(await pc.after(1), 1);
  assert.equal(await pc.after(60, 0), 0);
  // Read a moment ago for another reason, such as the open window.
  await pc.usage.get('claude-cli', 'default');
  assert.equal(await pc.after(4), 0);
  assert.equal(await pc.after(1), 1);
  assert.deepEqual([...new Set(pc.state.asked)], ['first']);
  // 99 %, and still nothing is switched.
  assert.deepEqual(pc.state.switched, []);
});

test('a failed reading counts, and one the service refused waits as long as it says', async (t) => {
  const pc = readings(t);
  pc.state.answer = new Response('', { status: 500 });
  assert.equal(await pc.after(1), 1);
  assert.equal(await pc.after(4), 0);
  pc.state.answer = new Response('', { status: 429, headers: { 'Retry-After': '1800' } });
  assert.equal(await pc.after(1), 1);
  for (let minutes = 6; minutes < 30; minutes += 6) assert.equal(await pc.after(6), 0);
  assert.equal(await pc.after(6), 1);
});

test('no reading with the notice off, with auto switch on or for a prompt of long ago', async (t) => {
  const pc = readings(t);
  pc.state.on = false;
  assert.equal(await pc.after(10), 0);
  pc.state.on = true;
  // That prompt was seen, so turning the notice on does not bring it back.
  assert.equal(await pc.after(1, 0), 0);
  writeFileSync(pc.sign, '');
  utimesSync(pc.sign, new Date(pc.state.now), new Date(pc.state.now));
  assert.equal(await pc.after(6, 0), 0);
  assert.equal(existsSync(pc.sign), false);
  // Auto switch reads for itself, and a prompt adds nothing to it.
  pc.usage.setSettings({ autoSwitch: true, threshold: 99 });
  const alone = await pc.after(10, 0);
  assert.equal(await pc.after(10), alone);
});
