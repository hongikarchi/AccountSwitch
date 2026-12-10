import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog } from '../src/core/setup/manifest.ts';
import { existsSync, readFileSync } from 'node:fs';
import {
  actionFor,
  cardGroups,
  checkSummary,
  installAll,
  installPlan,
  isSettled,
  missingItems,
  hasOwnRow,
  hasPrograms,
  isListed,
  isOwnRowGroup,
  stepFromCheck,
} from '../src/ui/setup-logic.ts';

// The catalog as the engine sends it on each platform (SPEC 1, 3.11). The item is added here while
// the manifest does not have it yet, so these tests hold before and after it does.
const aiGroup = {
  id: 'ai',
  label: 'AI 작업 설정',
  description: 'Claude·GPT·Paseo로 일하는 규칙과 스킬을 넣어요.',
  optional: true,
};
const aiItem = {
  id: 'ai-settings',
  label: 'AI 작업 설정',
  description: 'Claude·GPT·Paseo로 일하는 규칙과 스킬을 넣어요.',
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
    ['Claude Code', 'GPT', 'Paseo', 'Rhino', 'Blender', 'Slack'],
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

test('on Windows the AI row counts like Rhino: once it has been part of a run', () => {
  const state = report(windows, { [panelItem.id]: { status: 'missing' } });
  assert.equal(isListed(windows, panelItem.group, none), false);
  assert.equal(
    checkSummary(windows, state, none),
    checkSummary(withoutPanel, report(withoutPanel), none),
  );
  assert.equal(isListed(windows, panelItem.group, new Set([panelItem.group])), true);
});

test('the AI item is never checked for an auto-mode run, even with its group open', () => {
  const state = report(windows, {
    git: { status: 'missing' },
    [panelItem.id]: { status: 'missing' },
  });
  const open = new Set(['claude', panelItem.group]);
  assert.deepEqual([...missingItems(windows, state, open)], ['git']);
  assert.deepEqual(
    [...missingItems(mac, report(mac, { [panelItem.id]: { status: 'missing' } }), none)],
    [],
  );
  // Missing, its row offers 설치, and 전체 설치 still leaves it to that button (SPEC 3.2).
  assert.equal(actionFor(panelItem, { id: panelItem.id, status: 'missing' }).kind, 'install');
  assert.equal(installAll(windows, state, open).items.has(panelItem.id), false);
});

// --- One press, no choices (#114, SPEC 3.11, ADR-024)

const BEFORE =
  '설치를 누르면: 새로 넣기 3개 · 바꾸기 1개(전체 규칙). 바꾸는 파일은 먼저 ~/.claude/backups/ 에 백업해요.';
const AFTER =
  '새로 넣기 3개 · 바꾸기 1개(전체 규칙). 바꾸기 전의 파일은 ~/.claude/backups/accountswitch-ai-settings-x 에 백업했어요.';
const KEPT = '직접 고쳤거나 따로 넣은 1개(스킬 demo)는 그대로 둬요.';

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

test('after the run the row keeps the result until the next run, then says what is left alone', () => {
  const installed = { id: panelItem.id, status: 'installed', message: KEPT, parts: [] };
  const done = { id: panelItem.id, status: 'done', message: `${AFTER} ${KEPT}` };
  const after = stepFromCheck(windows, panelItem, installed, { lastRun: done });
  assert.equal(after.node, 'done');
  // The run's own line, once: it already says what was left alone.
  assert.deepEqual(after.notes, [{ text: `${AFTER} ${KEPT}`, tone: 'muted' }]);
  // Later, with no run to speak of, the check's line.
  const later = stepFromCheck(windows, panelItem, installed);
  assert.deepEqual(later.notes, [{ text: KEPT, tone: 'muted' }]);
  // Nothing kept and nothing to do: a plain installed row.
  const plain = stepFromCheck(windows, panelItem, { id: panelItem.id, status: 'installed' });
  assert.equal(isSettled(plain), true);
  // A run that ended without a line adds none.
  const quiet = stepFromCheck(windows, panelItem, installed, {
    lastRun: { id: panelItem.id, status: 'done' },
  });
  assert.deepEqual(quiet.notes, [{ text: KEPT, tone: 'muted' }]);
});

test('a finished run’s line shows on any installed row, and never on one that is not installed', () => {
  const git = windows.items.find((item) => item.id === 'git');
  const done = { id: 'git', status: 'done', message: '새 터미널에서 쓸 수 있어요.' };
  const shown = stepFromCheck(windows, git, { id: 'git', status: 'installed' }, { lastRun: done });
  assert.deepEqual(shown.notes, [{ text: done.message, tone: 'muted' }]);
  const missing = stepFromCheck(windows, git, { id: 'git', status: 'missing' }, { lastRun: done });
  assert.deepEqual(missing.notes, []);
});

test('the page has no panel, no mode and no plan route left', () => {
  for (const gone of ['ai-settings.tsx', 'ai-settings-logic.ts'])
    assert.equal(existsSync(new URL(`../src/ui/${gone}`, import.meta.url)), false, gone);
  const page = readFileSync(new URL('../src/ui/setup.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(
    page,
    /setup\/ai-settings|AiSettingsPanel|채워 넣기|바꾸기|내 것 유지|설정 보기/,
  );
  const server = readFileSync(new URL('../src/server/server.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(server, /setup\/ai-settings/);
});
