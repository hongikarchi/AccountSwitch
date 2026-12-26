import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog } from '../src/core/setup/manifest.ts';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import {
  actionFor,
  canStart,
  cardGroups,
  installAll,
  installPlan,
  missingItems,
  hasOwnRow,
  hasPrograms,
  isListed,
  isOwnRowGroup,
} from '../src/ui/setup/setup-logic.ts';
import { checkSummary, isSettled, stepFromCheck } from '../src/ui/setup/setup-sentences.ts';

// The catalog as the engine sends it on each platform (SPEC 1, 3.11). The item is added here while
// the manifest does not have it yet, so these tests hold before and after it does.
const aiGroup = {
  id: 'ai',
  label: 'AI 작업 설정',
  description: 'Claude Code·Codex CLI·Paseo로 일하는 규칙과 스킬을 넣습니다.',
  optional: true,
};
const aiItem = {
  id: 'ai-settings',
  label: 'AI 작업 설정',
  description: 'Claude Code·Codex CLI·Paseo로 일하는 규칙과 스킬을 넣습니다.',
  group: 'ai',
  dependsOn: [],
  check: { kind: 'ai-settings' },
  install: { summary: '', automatic: true, steps: [{ kind: 'ai-settings' }] },
  pinnedVersion: null,
  mayElevate: false,
  platforms: ['win32', 'darwin'],
};
const windows = catalog.items.some(hasOwnRow)
  ? catalog
  : { groups: [...catalog.groups, aiGroup], items: [...catalog.items, aiItem] };
const panelItem = windows.items.find(hasOwnRow);
const mac = {
  groups: windows.groups.filter((group) => group.id === panelItem.group),
  items: windows.items.filter(hasOwnRow),
};
const withoutPanel = {
  groups: windows.groups.filter((group) => group.id !== panelItem.group),
  items: windows.items.filter((item) => !hasOwnRow(item)),
};

function report(list, overrides = {}) {
  return {
    platform: 'win32',
    supported: true,
    startedAt: '2026-11-26T00:00:00.000Z',
    finishedAt: '2026-11-26T00:00:01.000Z',
    pathSource: 'registry',
    results: list.items.map((entry) => ({
      id: entry.id,
      pinnedVersion: entry.pinnedVersion,
      status: 'installed',
      ...overrides[entry.id],
    })),
  };
}
const none = new Set();

test('the AI group is no program card, and its group is known by its item', () => {
  assert.deepEqual(
    cardGroups(windows).map((group) => group.label),
    [
      'Claude Code',
      'Codex CLI',
      'Figma 연결',
      '한글 문서(hwp)',
      'Paseo',
      'ego lite',
      'Design System',
      '알것',
      'Rhino',
      'Blender',
      'ZWCAD',
    ],
  );
  assert.equal(isOwnRowGroup(windows, panelItem.group), true);
  assert.equal(isOwnRowGroup(windows, 'rhino'), false);
  assert.equal(isOwnRowGroup(windows, 'nothing'), false);
});

test('macOS has nothing to pick, so the tab is the checklist with every row counted', () => {
  assert.equal(hasPrograms(windows), true);
  assert.equal(hasPrograms(mac), false);
  assert.equal(isListed(mac, panelItem.group, none), true);
  assert.equal(
    checkSummary(mac, report(mac, { [panelItem.id]: { status: 'missing' } }), none),
    '1개 중 0개 완료',
  );
  assert.equal(checkSummary(mac, report(mac), none), '1개 중 1개 완료');
});

test('on Windows the AI row counts with what 전체 설치 covers (#216)', () => {
  const state = report(windows, { [panelItem.id]: { status: 'missing' } });
  const numbers = (text) => text.match(/\d+/g).map(Number);
  const [total, done] = numbers(checkSummary(windows, state, none));
  const [programs] = numbers(checkSummary(withoutPanel, report(withoutPanel), none));
  assert.deepEqual([total, done], [programs + 1, programs]);
});

test('다음 and 전체 설치 run the AI item last, without it being picked (#216, ADR-032)', () => {
  const state = report(windows, {
    git: { status: 'missing' },
    [panelItem.id]: { status: 'missing' },
  });
  assert.deepEqual([...missingItems(windows, state, new Set(['claude']))], ['git', panelItem.id]);
  assert.deepEqual([...installAll(windows, state, none).items], ['git', panelItem.id]);
  assert.equal(actionFor(panelItem, { id: panelItem.id, status: 'missing' }).kind, 'install');
});

test('a PC that only lacks the newer rules or skills: 전체 설치 is on and runs just that', () => {
  const state = report(windows, { [panelItem.id]: { status: 'missing' } });
  const all = installAll(windows, state, none);
  assert.deepEqual([...all.items], [panelItem.id]);
  assert.equal(canStart(windows, all.items), true);
  // With nothing left at all there is nothing to start.
  assert.equal(installAll(windows, report(windows), none).items.size, 0);
});

test('an installed AI item joins a run that adds a program, and no other', () => {
  const items = (overrides, picked = none) => [
    ...installAll(windows, report(windows, overrides), picked).items,
  ];
  assert.deepEqual(items({ codex: { status: 'missing' } }, new Set(['codex'])), [
    'codex',
    panelItem.id,
  ]);
  assert.deepEqual(items({ git: { status: 'missing' } }), ['git']);
  // A state nobody could check is never run over.
  assert.deepEqual(items({ git: { status: 'missing' }, [panelItem.id]: { status: 'timeout' } }), [
    'git',
  ]);
});

// --- One press, no choices (#114, SPEC 3.11, ADR-024)

const BEFORE =
  '새로 넣기 3개. 고쳐져 있거나 따로 있던 1개(전체 규칙)는 백업한 뒤 새 버전으로 바꿉니다.';
const AFTER =
  '새로 넣기 3개. 고쳐져 있거나 따로 있던 1개(전체 규칙)는 백업한 뒤 새 버전으로 바꿨습니다. 백업은 ~/.claude/backups/accountswitch-ai-settings-x 에 있습니다.';

test('the row’s 설치 runs the item alone and at once: nothing to choose, nothing it waits for', () => {
  const state = report(windows, { [panelItem.id]: { status: 'missing' } });
  assert.deepEqual(installPlan(windows, state, [panelItem.id]), {
    items: [panelItem.id],
    extra: [],
    blockedBy: [],
  });
  // Even on a PC with nothing else: each part that needs a program is skipped in the run.
  const bare = report(
    windows,
    Object.fromEntries(windows.items.map((item) => [item.id, { status: 'missing' }])),
  );
  assert.deepEqual(installPlan(windows, bare, [panelItem.id]).items, [panelItem.id]);
  assert.deepEqual(panelItem.dependsOn, []);
});

test('before the press the row says what a press would do, with its parts in a few lines', () => {
  const result = {
    id: panelItem.id,
    status: 'missing',
    message: BEFORE,
    parts: [
      { id: 'rules:claude', label: '전체 규칙', ok: false },
      { id: 'settings', label: 'Claude 설정', ok: true },
      { id: 'skills', label: '스킬 17개 중 2개 남음', ok: false },
    ],
  };
  const view = stepFromCheck(windows, panelItem, result, {
    plan: installPlan(windows, report(windows, { [panelItem.id]: result }), [panelItem.id]),
  });
  assert.equal(view.node, 'pending');
  assert.equal(view.meta, '일부 없음');
  assert.deepEqual(view.notes, [{ text: BEFORE, tone: 'muted' }]);
  assert.deepEqual(
    view.parts.map((part) => [part.label, part.ok]),
    [
      ['전체 규칙', false],
      ['Claude 설정', true],
      ['스킬 17개 중 2개 남음', false],
    ],
  );
});

test('after the run the row keeps the result until the next run, then is a plain installed row', () => {
  const installed = { id: panelItem.id, status: 'installed', parts: [] };
  const done = { id: panelItem.id, status: 'done', message: AFTER };
  const after = stepFromCheck(windows, panelItem, installed, { lastRun: done });
  assert.equal(after.node, 'done');
  assert.deepEqual(after.notes, [{ text: AFTER, tone: 'muted' }]);
  // Later, with no run to speak of: nothing is left to say.
  const later = stepFromCheck(windows, panelItem, installed);
  assert.deepEqual(later.notes, []);
  assert.equal(isSettled(later), true);
  // A run that ended without a line adds none.
  const quiet = stepFromCheck(windows, panelItem, installed, {
    lastRun: { id: panelItem.id, status: 'done' },
  });
  assert.deepEqual(quiet.notes, []);
});

test('a finished run’s line shows on any installed row, and never on one that is not installed', () => {
  const git = windows.items.find((item) => item.id === 'git');
  const done = { id: 'git', status: 'done', message: '새 터미널에서 쓸 수 있습니다.' };
  const shown = stepFromCheck(windows, git, { id: 'git', status: 'installed' }, { lastRun: done });
  assert.deepEqual(shown.notes, [{ text: done.message, tone: 'muted' }]);
  const missing = stepFromCheck(windows, git, { id: 'git', status: 'missing' }, { lastRun: done });
  assert.deepEqual(missing.notes, []);
});

test('the page has no panel, no mode and no plan route left', () => {
  for (const gone of ['ai-settings.tsx', 'ai-settings-logic.ts'])
    for (const folder of ['', 'setup/'])
      assert.equal(existsSync(new URL(`../src/ui/${folder}${gone}`, import.meta.url)), false, gone);
  const folder = new URL('../src/ui/setup/', import.meta.url);
  const files = readdirSync(folder).filter((name) => /\.tsx?$/.test(name));
  assert.ok(files.includes('setup-checklist.tsx'));
  const page = files.map((name) => readFileSync(new URL(name, folder), 'utf8')).join('\n');
  assert.doesNotMatch(
    page,
    /setup\/ai-settings|AiSettingsPanel|채워 넣기|바꾸기|내 것 유지|설정 보기/,
  );
  const routes = new URL('../src/server/', import.meta.url);
  const server = readdirSync(routes)
    .map((name) => readFileSync(new URL(name, routes), 'utf8'))
    .join('\n');
  assert.doesNotMatch(server, /setup\/ai-settings/);
});
