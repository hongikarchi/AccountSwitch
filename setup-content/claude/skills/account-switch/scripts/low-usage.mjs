#!/usr/bin/env node
// Has the AI tell the user, once, that the Claude account in use on this computer runs short.
// Claude Code runs it as a hook before each prompt (AccountSwitch SPEC 3.11, ADR-048); no agent does.
//
// It leaves a sign of the prompt, so that AccountSwitch reads the use when nothing else has it do so.
// Then it reads the file AccountSwitch keeps while that account is over 90 % of a limit. It asks nobody
// itself, prints context for the AI or nothing, and always ends with 0.
//
// A note per account, limit and refill, in the same folder, says which chat was given the line. It is
// told once the line stands in an answer of that chat. A chat that never says it (a turn cut short, a
// session whose answer a program reads) does not use it up: the next prompt gets it.

import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { dataFolder, shown } from './shared.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Claude Code gives the hook 5 seconds. */
const HOOK_MS = 2000;
/** Older numbers are given with their age. */
const FRESH_MS = 10 * MINUTE;
/** Older ones of the account in use tell nothing. */
const OLD_MS = HOUR;
/** Claude Code ends a command after 10 minutes at most, so an answer still in work writes sooner. */
const QUIET_MS = 15 * MINUTE;
/** A session that keeps no transcript can never be seen saying it. */
const UNKEPT_MS = MINUTE;
const TRIES = 3;
const FOLDER = join(dataFolder(), 'low-usage');
const LIMITS = { fiveHour: '5시간', sevenDay: '7일' };
/** Begins the line, so that it is found again in an answer. */
const MARK = '계정 알림:';

const stat = (file) => statSync(file, { throwIfNoEntry: false });

/** Whether an answer of that chat, since it was given the line, has it. */
function said({ transcript, from }) {
  const bytes = Buffer.alloc(Math.max(0, (stat(transcript)?.size ?? 0) - from));
  if (!bytes.length) return false;
  const file = openSync(transcript, 'r');
  readSync(file, bytes, 0, bytes.length, from);
  closeSync(file);
  return bytes
    .toString('utf8')
    .split('\n')
    .filter((line) => line.includes(MARK) && line.endsWith('}'))
    .map((line) => JSON.parse(line))
    .some(
      ({ type, message }) =>
        type === 'assistant' && message.content.some((part) => part.text?.includes(MARK)),
    );
}

/** Whether this chat is the one to tell this limit now; notes it then. */
function claim(id, { limit, resetsAt }, transcript) {
  // The services give the same refill with small differences.
  const refill = Math.round(Date.parse(resetsAt) / HOUR);
  const notes = readdirSync(FOLDER).map((name) => [name, ...name.split('_')]);
  const [name, , , hour = refill, tries = 0] =
    notes
      .filter(([, who, what, when]) => who === id && what === limit && Math.abs(when - refill) <= 1)
      .sort((a, b) => a[4] - b[4])
      .at(-1) ?? [];
  if (name) {
    const file = join(FOLDER, name);
    const note = JSON.parse(readFileSync(file, 'utf8'));
    if (note.said) return false;
    if (said(note)) {
      writeFileSync(file, JSON.stringify({ said: true }));
      return false;
    }
    if (Number(tries) >= TRIES) return false;
    const written = stat(note.transcript)?.mtimeMs;
    const quiet = Date.now() - Math.max(stat(file).mtimeMs, written ?? 0);
    if (note.transcript !== transcript && quiet < (written ? QUIET_MS : UNKEPT_MS)) return false;
  }
  for (const [old, , , when] of notes)
    if (when < Date.now() / HOUR - 1) rmSync(join(FOLDER, old), { force: true });
  // Of two chats at the same moment one makes the file, and the other fails here and says nothing.
  writeFileSync(
    join(FOLDER, [id, limit, hour, Number(tries) + 1].join('_')),
    JSON.stringify({ transcript, from: stat(transcript)?.size ?? 0 }),
    { flag: 'wx' },
  );
  return true;
}

/** "내일 오후 6:00" */
function moment(iso) {
  const time = new Date(Math.round(Date.parse(iso) / MINUTE) * MINUTE);
  const midnight = (date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(time) - midnight(Date.now())) / (24 * HOUR));
  const day =
    ['오늘', '내일'][days] ?? time.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
  return `${day} ${time.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}`;
}

const percent = (value) => `${Math.round(value)}%`;

/** "3시간 전 ", or nothing for fresh numbers. */
function age(iso, after = '') {
  const ms = Date.now() - Date.parse(iso);
  if (ms < FRESH_MS) return '';
  const [unit, word] = [
    [24 * HOUR, '일'],
    [HOUR, '시간'],
    [MINUTE, '분'],
  ].find(([unit]) => ms >= unit);
  return `${Math.floor(ms / unit)}${word} 전 ${after}`;
}

function lineOf({ name, checkedAt, others }, limits) {
  const computer = shown(hostname().split('.')[0]);
  const used = limits.map(
    ({ limit, usedPercent, resetsAt }) =>
      `${LIMITS[limit]} 한도의 ${percent(usedPercent)}를 썼고 ${moment(resetsAt)}에 다시 채워집니다.`,
  );
  const room = others
    .filter((other) => other.checkedAt)
    .map(({ name, checkedAt, usedPercent }) => {
      const use =
        usedPercent === undefined
          ? '한도가 다시 채워짐'
          : `${age(checkedAt)}${percent(usedPercent)} 사용`;
      return `${shown(name)}(${use})`;
    });
  const unknown = others.filter((other) => !other.checkedAt).map((other) => shown(other.name));
  return [
    `${MARK} ${computer}에서 쓰는 Claude 계정(${shown(name)})은 ${age(checkedAt, '기준으로 ')}${used.join(' ')}`,
    ...(room.length ? [`여유가 있는 계정: ${room.join(', ')}.`] : []),
    ...(unknown.length ? [`사용량을 모르는 계정: ${unknown.join(', ')}.`] : []),
    others.length ? '어느 계정으로 바꿀까요?' : '여유가 확인된 다른 계정은 없습니다.',
  ].join(' ');
}

const contextOf = (
  line,
) => `AccountSwitch says that the Claude account in use on this computer runs short. Do what the prompt asks as usual. Then end your answer with the line below, word for word, as its very last line:

${line}

- Say it once. When an earlier answer of yours has the line, leave it out of this one and of every later one.
- You may put the name the user calls this computer by in place of the one in the line.
- When another agent sent the prompt, write "사용자에게 아래 줄을 그대로 전해 주세요." just before the line, so that it reaches the user.
- When a program reads your answer (it has to be JSON, or one bare value), leave the line out.
- Never switch the account on your own. Only when the user then names one, switch with the account-switch skill, on the computer the line names.
`;

/** The event, as soon as it is whole: nobody promises that standard input is closed after it. */
async function readEvent() {
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    try {
      return JSON.parse(input);
    } catch {
      // The rest is still to come.
    }
  }
}

setTimeout(() => process.exit(0), HOOK_MS).unref();
try {
  // First, as Claude Code is still writing a long prompt.
  const { transcript_path: transcript } = await readEvent();
  // Not recursive: without the app's data folder there is no app to leave it for.
  if (!stat(FOLDER)) mkdirSync(FOLDER);
  writeFileSync(join(FOLDER, 'prompt'), '');
  // Not there: no account runs short, as nearly always.
  const low = JSON.parse(readFileSync(join(FOLDER, 'account.json'), 'utf8'));
  process.kill(low.pid, 0); // Only asks whether the app still runs.
  if (Math.abs(Date.now() - Date.parse(low.checkedAt)) < OLD_MS) {
    const limits = low.limits.filter(
      (limit) => Date.parse(limit.resetsAt) > Date.now() && claim(low.id, limit, transcript),
    );
    if (limits.length) process.stdout.write(contextOf(lineOf(low, limits)));
  }
} catch {
  // The app is off, a file of another form, another chat was faster: the session is never told.
}
// Standard input may still be open.
process.exitCode = 0;
process.stdin.destroy();
