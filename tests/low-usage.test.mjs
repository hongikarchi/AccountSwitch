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

// The hook of the notice that the Claude account in use runs short (SPEC 3.11, ADR-048), with invented
// accounts in a scratch folder. The file it reads is the app's: low-usage-file.test.mjs.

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
