// The control-tower skill's board (#457), with made-up projects.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const skill = new URL('../setup-content/claude/skills/control-tower/', import.meta.url);
const { printBoard } = await import(new URL('scripts/board.mjs', skill));

const order = {
  projects: [
    { name: '가게', tabs: ['가게 DEV', '가게 CS'] },
    { name: '여행', tabs: ['여행 관제탑'] },
  ],
};
const board = (...rows) =>
  [
    '<!-- Last update: 2026-01-01 00:00 -->',
    '',
    '**대응 필요**',
    '',
    '| 프로젝트 | 탭 | PC | 작업 | 상태 | 하실 일 |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
const a = '| 가게 | 가게 DEV | 노트북 | 첫째 | 끝 | 보기 |';
const b = '| 가게 | 가게 DEV | 노트북 | 둘째 | 끝 | 보기 |';
const cs = '| 가게 | 가게 CS | 노트북 | 셋째 | 끝 | 보기 |';
const trip = '| 여행 | 여행 관제탑 | 데스크톱 | 넷째 | 끝 | 보기 |';

test('rows stand by project, then by tab, and a repeated name is left out', () => {
  const { shown } = printBoard(board(trip, a, cs, b), order, '2026-12-29 02:00');
  const rows = shown.split('\n').slice(4);
  assert.deepEqual(rows, [
    '| **가게** | 가게 DEV | 노트북 | 첫째 | 끝 | 보기 |',
    '|  |  | 노트북 | 둘째 | 끝 | 보기 |',
    '|  | 가게 CS | 노트북 | 셋째 | 끝 | 보기 |',
    '| **여행** | 여행 관제탑 | 데스크톱 | 넷째 | 끝 | 보기 |',
  ]);
});

test('the file keeps every name and gets the time', () => {
  const { saved } = printBoard(board(trip, a, b), order, '2026-12-29 02:00');
  assert.equal(saved, board(a, b, trip).replace('2026-01-01 00:00', '2026-12-29 02:00'));
});

test('the first three heads are as wide as their longest name', () => {
  const { shown } = printBoard(board(a, trip), order, '2026-12-29 02:00');
  const heads = shown
    .split('\n')[2]
    .split('|')
    .map((h) => h.trim());
  assert.equal([...heads[2]].filter((c) => c === '\u3164').length, 5);
  assert.equal(heads[4], '작업');
});

test('an unknown name or a row with a missing cell is refused', () => {
  const now = '2026-12-29 02:00';
  assert.throws(
    () => printBoard(board(a.replace('가게 DEV', '가게 LAW')), order, now),
    /no tab "가게 LAW"/,
  );
  assert.throws(
    () => printBoard(board(a.replace('| 가게 |', '| 시장 |')), order, now),
    /no project "시장"/,
  );
  assert.throws(() => printBoard(board(a.replace(' 끝 |', '')), order, now), /needs 6 cells/);
});

test('a row too short for the first three heads is refused by name too', () => {
  assert.throws(() => printBoard(board('| 가게 |'), order, ''), /needs 6 cells.*\| 가게 \|/);
});

test('a \\| inside a cell stays, a bare one is refused, also without the last bar of the row', () => {
  const piped = a.replace('첫째', 'a \\| b');
  const { saved, shown } = printBoard(board(piped), order, '2026-01-01 00:00');
  assert.equal(saved, board(piped));
  assert.match(shown, /\| a \\\| b \| 끝 \| 보기 \|$/);
  const bare = a.replace('첫째', 'a | b');
  assert.throws(() => printBoard(board(bare), order, ''), /needs 6 cells/);
  assert.throws(() => printBoard(board(bare.slice(0, -2)), order, ''), /needs 6 cells/);
  assert.equal(printBoard(board(a.slice(0, -2)), order, '2026-01-01 00:00').saved, board(a));
});

test('Windows line ends give the same board', () => {
  const text = board(trip, a);
  assert.deepEqual(
    printBoard(text.replaceAll('\n', '\r\n'), order, '2026-12-29 02:00'),
    printBoard(text, order, '2026-12-29 02:00'),
  );
});

test('an empty table and rows already in order stay as they are, however the line under the heads is drawn', () => {
  for (const rows of [[], [a, b, cs, trip]])
    for (const rule of ['|---|---|---|---|---|---|', '| --- | :--- | --- | --- | --- | --- |']) {
      const text = board(...rows).replace('|---|---|---|---|---|---|', rule);
      const { saved, shown } = printBoard(text, order, '2026-01-01 00:00');
      assert.equal(saved, text);
      assert.equal(shown.split('\n').length, 4 + rows.length);
    }
});

/** A control tower's folder and a copy of the skill, under a folder name with a space and Korean. */
function onDisk(t, text) {
  const root = mkdtempSync(join(tmpdir(), 'control-tower-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '내 관제탑');
  mkdirSync(dir);
  writeFileSync(join(dir, 'board.json'), JSON.stringify(order));
  writeFileSync(join(dir, 'board.md'), text);
  cpSync(fileURLToPath(skill), join(dir, 'skill'), { recursive: true });
  return {
    root,
    dir,
    script: join(dir, 'skill', 'scripts', 'board.mjs'),
    env: { ...process.env, CONTROL_TOWER_DIR: dir },
    read: () => readFileSync(join(dir, 'board.md'), 'utf8'),
  };
}

test('started as a program, by its path and through a linked folder, it prints and saves', (t) => {
  const { root, dir, script, env, read } = onDisk(t, board(trip, a));
  const link = join(root, 'link');
  symlinkSync(join(dir, 'skill'), link, 'junction');
  for (const path of [script, join(link, 'scripts', 'board.mjs')]) {
    writeFileSync(join(dir, 'board.md'), board(trip, a));
    const run = spawnSync(process.execPath, [path], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^\*\*대응 필요\*\*\n[^]*\*\*가게\*\*[^]*\*\*여행\*\*/);
    assert.doesNotMatch(read(), /2026-01-01 00:00/);
    assert.ok(read().indexOf(a) < read().indexOf(trip));
  }
  assert.deepEqual(readdirSync(dir).sort(), ['board.json', 'board.md', 'skill']);
});

test('a refused board ends with 1 and leaves the file as it was', (t) => {
  const text = board(a.replace('| 가게 |', '| 시장 |'));
  const { script, env, read } = onDisk(t, text);
  const run = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no project "시장"/);
  assert.equal(run.stdout, '');
  assert.equal(read(), text);
});

// `ulimit -f` lets no file grow past the limit, as a full disk does.
test(
  'a write that stops halfway leaves board.md whole',
  { skip: process.platform === 'win32' },
  (t) => {
    const text = board(...Array(400).fill(a));
    const { script, env, read } = onDisk(t, text);
    const run = spawnSync('sh', ['-c', 'ulimit -f 8; "$0" "$1"', process.execPath, script], {
      env,
      encoding: 'utf8',
    });
    assert.notEqual(run.status, 0);
    assert.equal(read(), text);
  },
);
