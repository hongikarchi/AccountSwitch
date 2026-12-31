import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog } from '../src/core/setup/manifest.ts';
import {
  cardGroups,
  cardRequirement,
  actionFor,
  canStart,
  cardDone,
  inCatalogOrder,
  initialPicks,
  installAll,
  installPlan,
  missingItems,
  isOnList,
  isRunActive,
  picksCli,
  pluginRow,
  runRequest,
  toggleCard,
  usingGroups,
  visibleItems,
} from '../src/ui/setup/setup-logic.ts';
import {
  cardFound,
  ELEVATION_NOTE,
  checkSummary,
  clock,
  confirmationsFor,
  foldSettled,
  foldView,
  isSettled,
  groupCount,
  runAnnouncement,
  runOutcome,
  runSummary,
  stepFromCheck,
  stepFromGroup,
  stepFromRun,
} from '../src/ui/setup/setup-sentences.ts';
import { autoOpens, parseOverview, parseReport } from '../src/ui/setup/setup-answers.ts';
import { failureMessage, parseRun } from '../src/ui/shared/engine-answers.ts';

const item = (id) => catalog.items.find((entry) => entry.id === id);
/** A check report where everything is installed, except what `overrides` says. */
function report(overrides = {}) {
  return {
    platform: 'win32',
    supported: true,
    startedAt: '2026-11-06T00:00:00.000Z',
    finishedAt: '2026-11-06T00:00:01.000Z',
    pathSource: 'registry',
    results: catalog.items.map((entry) => ({
      id: entry.id,
      pinnedVersion: entry.pinnedVersion,
      status: 'installed',
      ...overrides[entry.id],
    })),
  };
}
const missing = { status: 'missing' };
const none = new Set();
/** Every item of these groups missing, as on a PC that never had them. */
const without = (...groups) =>
  Object.fromEntries(
    catalog.items
      .filter((entry) => groups.includes(entry.group))
      .map((entry) => [entry.id, missing]),
  );

test('auto mode takes what is missing and nothing else', () => {
  const checked = missingItems(
    catalog,
    report({
      git: missing,
      node: { status: 'version-mismatch', foundVersion: '22.1.0' },
      uv: { status: 'timeout' },
      python: { status: 'error' },
    }),
    none,
  );
  assert.deepEqual([...checked], ['git']);
});

test('optional groups stay out until the user ticks the group', () => {
  const state = report({ git: missing, 'rhino-settings': missing, blender: missing });
  const first = missingItems(catalog, state, none);
  assert.deepEqual([...first], ['git']);
  assert.ok(visibleItems(catalog, none).every((entry) => entry.group === 'base'));

  const on = missingItems(catalog, state, new Set(['blender']));
  assert.deepEqual(inCatalogOrder(catalog, on), ['git', 'blender', 'ai-settings']);
});

test('ticking a group does not take what is already there or of another version', () => {
  const state = report({
    blender: { status: 'version-mismatch', foundVersion: '4.5.0' },
    'blender-control': missing,
  });
  const on = missingItems(catalog, state, new Set(['blender']));
  assert.deepEqual(inCatalogOrder(catalog, on), []);
});

test('the items go in catalog order, and only they go', () => {
  const checked = new Set(['codex', 'git']);
  assert.deepEqual(runRequest(inCatalogOrder(catalog, checked), 'auto', []), {
    items: ['git', 'codex'],
    mode: 'auto',
  });
});

test('a run of only what the user must do cannot start', () => {
  assert.equal(canStart(catalog, new Set(['rhino'])), false);
  assert.equal(canStart(catalog, new Set(['rhino', 'rhino-settings'])), true);
  assert.equal(canStart(catalog, none), false);
});

test('an existing install is offered only where the catalog says how', () => {
  const mismatch = { id: 'x', pinnedVersion: null, status: 'version-mismatch' };
  assert.deepEqual(actionFor(item('node'), mismatch), { kind: 'none' });
  assert.deepEqual(actionFor(item('rhino-settings'), mismatch), { kind: 'none' });
  assert.deepEqual(actionFor(item('shared-mcp'), mismatch), { kind: 'clean-up' });
  assert.equal(actionFor(item('blender'), mismatch).kind, 'install');
  assert.equal(
    actionFor(item('blender'), mismatch).warning,
    item('blender').install.warnIfOtherVersion,
  );
});

test('a state nobody could check is unknown, not missing', () => {
  for (const status of ['timeout', 'error']) {
    const result = { id: 'git', pinnedVersion: 'latest', status, message: '답이 없습니다.' };
    assert.deepEqual(actionFor(item('git'), result), { kind: 'none' });
    const view = stepFromCheck(catalog, item('git'), result);
    assert.equal(view.node, 'unknown');
    assert.equal(view.meta, '확인하지 못함');
    assert.deepEqual(view.notes, [{ text: '답이 없습니다.', tone: 'muted' }]);
  }
});

test('a missing Blender has no warning; another version has to be agreed to', () => {
  assert.deepEqual(actionFor(item('blender'), { status: 'missing' }), { kind: 'install' });
  assert.deepEqual(confirmationsFor(catalog, report({ blender: missing }), ['blender']), []);
  const asked = confirmationsFor(
    catalog,
    report({ blender: { status: 'version-mismatch', foundVersion: '4.5.0' } }),
    ['blender'],
  );
  assert.equal(asked.length, 1);
  assert.equal(asked[0].text, item('blender').install.warnIfOtherVersion);
  assert.equal(asked[0].replace, false);
  assert.deepEqual(runRequest(['blender'], 'check', asked), { items: ['blender'], mode: 'check' });
  // Auto mode keeps another version whatever is asked, so it offers nothing and asks nothing.
  const other = { status: 'version-mismatch', foundVersion: '4.5.0' };
  assert.deepEqual(actionFor(item('blender'), other, 'auto'), { kind: 'none' });
  assert.deepEqual(confirmationsFor(catalog, report({ blender: other }), ['blender'], 'auto'), []);
});

test('a row says what the check found', () => {
  const row = (id, result) =>
    stepFromCheck(catalog, item(id), { id, pinnedVersion: item(id).pinnedVersion, ...result });
  assert.equal(row('git', { status: 'installed', foundVersion: '2.56.0' }).meta, '2.56.0');
  // The circle says the rest; its word is the tooltip and the accessible label (#217).
  assert.equal(row('git', { status: 'installed' }).meta, '');
  assert.equal(row('git', { status: 'installed' }).state, '설치됨');
  assert.equal(row('git', { status: 'installed', foundVersion: '2.56.0' }).node, 'done');
  assert.equal(row('git', { status: 'missing' }).meta, '');
  assert.equal(row('git', { status: 'missing' }).state, '없음');
  assert.equal(row('git', { status: 'missing' }).node, 'pending');
  const other = row('node', { status: 'version-mismatch', foundVersion: '20.18.0' });
  assert.equal(other.node, 'mismatch');
  // Node installs the newest LTS, so there is no one version to name.
  assert.equal(other.meta, '버전 다름 · 찾은 버전 20.18.0');
  const pinned = row('blender', { status: 'version-mismatch', foundVersion: '5.1.0' });
  assert.equal(pinned.meta, '버전 다름 · 찾은 버전 5.1.0 · 필요한 버전 5.3.1');
  assert.equal(stepFromCheck(catalog, item('git'), undefined).meta, '확인 중');
});

test('a row says in Korean which packages, parts and programs are missing', () => {
  const packages = stepFromCheck(catalog, item('py-packages'), {
    id: 'py-packages',
    pinnedVersion: 'latest',
    status: 'missing',
    missingPackages: ['pyproj', 'rtree'],
  });
  assert.equal(packages.meta, '일부 없음');
  assert.deepEqual(packages.notes, [
    { text: '패키지 2개 없음', tone: 'muted', more: 'pyproj, rtree' },
  ]);
  const runtime = stepFromCheck(catalog, item('py-packages'), {
    id: 'py-packages',
    pinnedVersion: 'latest',
    status: 'missing',
    message: '실행 파일이 없습니다.',
  });
  assert.equal(runtime.meta, '일부 없음');
  assert.deepEqual(runtime.notes, [{ text: '실행 파일이 없습니다.', tone: 'muted' }]);

  const parts = stepFromCheck(catalog, item('env'), {
    id: 'env',
    pinnedVersion: null,
    status: 'missing',
    parts: [
      { id: 'a', label: '프로그램 경로', ok: true },
      { id: 'b', label: '한글 깨짐 방지', ok: false },
    ],
  });
  assert.equal(parts.meta, '일부 없음');
  assert.deepEqual(parts.parts, [
    { label: '프로그램 경로', ok: true },
    { label: '한글 깨짐 방지', ok: false },
  ]);

  const result = { id: 'codex', pinnedVersion: 'latest', status: 'missing', waitingFor: ['node'] };
  const waiting = stepFromCheck(catalog, item('codex'), result);
  assert.deepEqual(waiting.notes, [{ text: '먼저 필요: Node.js', tone: 'muted' }]);
  const coming = stepFromCheck(catalog, item('codex'), result, {
    plan: { extra: ['node'], blockedBy: [] },
  });
  assert.deepEqual(coming.notes, [{ text: '설치하면 Node.js도 함께 설치합니다.', tone: 'muted' }]);
});

test('what only the user can install is never promised to follow by itself', () => {
  const view = stepFromCheck(
    catalog,
    item('rhino-settings'),
    { id: 'rhino-settings', pinnedVersion: null, status: 'missing', waitingFor: ['rhino'] },
    { plan: installPlan(catalog, report({ rhino: missing }), ['rhino-settings']) },
  );
  assert.deepEqual(view.notes, [{ text: '먼저 필요: Rhino 8', tone: 'muted' }]);
});

test('버전 다름 with nothing to offer says the program is left alone', () => {
  const view = stepFromCheck(catalog, item('node'), {
    id: 'node',
    pinnedVersion: '24.22.1',
    status: 'version-mismatch',
    foundVersion: '22.1.0',
  });
  assert.deepEqual(view.notes, []);
  assert.deepEqual(view.hints, ['이미 있는 프로그램은 그대로 둡니다.']);
  assert.equal(view.state, '버전 다름');
  const offered = stepFromCheck(catalog, item('blender'), {
    id: 'blender',
    pinnedVersion: '5.2.3',
    status: 'version-mismatch',
    foundVersion: '4.5.2',
  });
  assert.deepEqual(offered.notes, []);
});

test('Rhino missing is the user’s step, with the link of its manual step', () => {
  const view = stepFromCheck(catalog, item('rhino'), {
    id: 'rhino',
    pinnedVersion: '8',
    status: 'missing',
  });
  assert.equal(view.node, 'needs-user');
  assert.deepEqual(view.manual, {
    message: 'Rhino 8을 먼저 설치하세요',
    url: 'https://www.rhino3d.com/download/',
  });
});

test('after a run a row keeps what the run said until it is installed', () => {
  const result = { id: 'git', pinnedVersion: 'latest', status: 'missing' };
  const failed = stepFromCheck(catalog, item('git'), result, {
    lastRun: { id: 'git', status: 'failed', message: '내려받지 못했습니다.' },
  });
  assert.equal(failed.node, 'failed');
  assert.deepEqual(failed.notes, [{ text: '내려받지 못했습니다.', tone: 'danger' }]);
  const fixed = stepFromCheck(
    catalog,
    item('git'),
    { ...result, status: 'installed' },
    {
      lastRun: { id: 'git', status: 'failed', message: '내려받지 못했습니다.' },
    },
  );
  assert.equal(fixed.node, 'done');
  assert.deepEqual(fixed.notes, []);
});

test('the run screen shows the elevation sentence only while such an item runs', () => {
  assert.equal(
    ELEVATION_NOTE,
    "권한 확인 창이 뜨면 '예'를 누르세요. 창이 안 보이면 작업 표시줄을 확인하세요.",
  );
  assert.equal(stepFromRun(item('node'), { id: 'node', status: 'running' }).elevating, true);
  // The runner says the same sentence, which has its own place on the row.
  const said = { id: 'node', status: 'running', message: ELEVATION_NOTE };
  assert.deepEqual(stepFromRun(item('node'), said).notes, []);
  assert.equal(stepFromRun(item('uv'), { id: 'uv', status: 'running' }).elevating, false);
  assert.equal(stepFromRun(item('node'), { id: 'node', status: 'pending' }).elevating, false);
  assert.equal(stepFromRun(item('node'), { id: 'node', status: 'done' }).elevating, false);
});

test('a failed run row shows the reason in the server’s words', () => {
  const declined = stepFromRun(item('node'), {
    id: 'node',
    status: 'failed',
    reason: 'ELEVATION_DECLINED',
    message: "권한 확인에서 '아니요'를 눌렀습니다.",
  });
  assert.equal(declined.node, 'failed');
  assert.deepEqual(declined.notes, [
    { text: "권한 확인에서 '아니요'를 눌렀습니다.", tone: 'danger' },
  ]);
  const silent = stepFromRun(item('node'), {
    id: 'node',
    status: 'failed',
    reason: 'ELEVATION_DECLINED',
  });
  assert.equal(silent.notes[0].text, "권한 확인에서 '아니요'를 눌렀습니다.");
  assert.equal(stepFromRun(item('git'), { id: 'git', status: 'failed' }).notes[0].tone, 'danger');
});

test('needs-user shows one action: the link, or the server’s sentence', () => {
  const rhino = stepFromRun(item('rhino'), {
    id: 'rhino',
    status: 'needs-user',
    message: 'Rhino 8을 먼저 설치하세요',
  });
  assert.equal(rhino.node, 'needs-user');
  assert.equal(rhino.manual.url, 'https://www.rhino3d.com/download/');
  assert.deepEqual(rhino.notes, []);
  const closing = stepFromRun(item('rhino-settings'), {
    id: 'rhino-settings',
    status: 'needs-user',
    message: 'Rhino를 닫고 다시 시도하세요',
  });
  assert.equal(closing.manual, undefined);
  assert.deepEqual(closing.notes, [{ text: 'Rhino를 닫고 다시 시도하세요', tone: 'muted' }]);
});

test('a run item the catalog does not know still gets a row', () => {
  const view = stepFromRun(undefined, { id: 'new-item', status: 'done' });
  assert.equal(view.label, 'new-item');
});

test('counts', () => {
  // Everything else there, so every program group is in use and counts (SPEC 3.2).
  const state = report({ git: missing, node: missing });
  assert.equal(checkSummary(catalog, state, none), '23개 중 21개 완료');
  // Nothing in use yet: the base items and both terminal programs, as listed.
  const fresh = report(without('claude', 'codex', 'paseo', 'rhino', 'blender'));
  assert.equal(checkSummary(catalog, fresh, none), '11개 중 9개 완료');
  assert.equal(groupCount(catalog, report({ rhino: missing }), 'rhino'), '3개 중 2개 설치됨');
  assert.equal(groupCount(catalog, null, 'rhino'), '3개');
  const run = {
    phase: 'finished',
    mode: 'auto',
    cancelling: false,
    startedAt: '',
    items: [
      { id: 'git', status: 'done' },
      { id: 'node', status: 'failed' },
      { id: 'uv', status: 'skipped' },
      { id: 'rhino', status: 'needs-user' },
      { id: 'codex', status: 'pending' },
    ],
  };
  assert.equal(runSummary(run), '5개 중 1개 완료');
  assert.deepEqual(runOutcome(run), {
    title: '설치 완료',
    detail: '완료 1개 · 실패 1개 · 건너뜀 1개 · 직접 해야 할 일 1개 · 시작하지 않음 1개',
  });
  assert.equal(runOutcome({ ...run, phase: 'cancelled' }).title, '설치 취소됨');
});

test('a run is active while running or waiting, and over otherwise', () => {
  assert.equal(isRunActive({ phase: 'running' }), true);
  assert.equal(isRunActive({ phase: 'waiting' }), true);
  assert.equal(isRunActive({ phase: 'finished' }), false);
  assert.equal(isRunActive({ phase: 'cancelled' }), false);
  assert.equal(isRunActive(null), false);
});

test('progress is announced in words', () => {
  const run = (status, id = 'node') => ({
    phase: 'running',
    mode: 'auto',
    cancelling: false,
    startedAt: '',
    items: [{ id, status }],
  });
  assert.equal(runAnnouncement(catalog, run('running')), `Node.js 설치하는 중. ${ELEVATION_NOTE}`);
  assert.equal(runAnnouncement(catalog, run('running', 'uv')), 'uv 설치하는 중.');
  assert.match(runAnnouncement(catalog, run('failed')), /Node\.js 설치에 실패했습니다/);
  assert.equal(
    runAnnouncement(catalog, { ...run('running'), cancelling: true }),
    '취소하는 중입니다.',
  );
});

test('a time is shown the way the 계정 tab shows it', () => {
  assert.equal(clock(new Date(2026, 10, 6, 17, 9).toISOString()), '오후 05:09');
  assert.equal(clock(new Date(2026, 10, 6, 0, 30).toISOString()), '오전 12:30');
  assert.equal(clock(undefined), '');
  assert.equal(clock('not a date'), '');
});

test('the wizard opens by itself only when the engine says so', () => {
  assert.equal(autoOpens({ autoOpen: { open: true } }), true);
  assert.equal(autoOpens({ autoOpen: { open: false } }), false);
  assert.equal(autoOpens({}), false);
  assert.equal(autoOpens(undefined), false);
  assert.equal(autoOpens('open'), false);
});

test('an answer of the wrong shape is an error, not a crash in a render', () => {
  assert.throws(() => parseOverview({}));
  assert.throws(() => parseOverview({ catalog: { items: [] } }));
  assert.throws(() => parseReport({ results: 'none' }));
  assert.throws(() => parseRun({}));
  assert.throws(() => parseRun({ run: { phase: 'running' } }));
  assert.equal(parseRun({ run: null }), null);
  assert.equal(parseOverview({ catalog }).catalog, catalog);
});

test('a failure is told in Korean, never as a bare code', () => {
  const known = { NETWORK_UNAVAILABLE: '연결하지 못했습니다.' };
  const coded = (code, text) => Object.assign(new Error(text), { code });
  assert.equal(
    failureMessage(coded('NETWORK_UNAVAILABLE', '연결하지 못했습니다.'), known),
    '연결하지 못했습니다.',
  );
  assert.doesNotMatch(
    failureMessage(coded('SETUP_RUN_ACTIVE', 'SETUP_RUN_ACTIVE'), known),
    /SETUP_RUN/,
  );
  assert.equal(failureMessage(new Error('네트워크 오류'), known), '네트워크 오류');
  assert.match(failureMessage('what', known), /다시 시도/);
});

test('the cards are the optional groups in order, and the base group comes along', () => {
  // The AI work settings are optional too, but a panel of their own, not a card (SPEC 3.11).
  assert.deepEqual(
    cardGroups(catalog).map((group) => group.label),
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
  assert.equal(catalog.items.find((item) => item.id === 'py-packages').group, 'base');
  const state = report({
    git: missing,
    claude: missing,
    codex: missing,
    blender: missing,
    'rhino-settings': missing,
  });
  const items = (picked) => inCatalogOrder(catalog, missingItems(catalog, state, new Set(picked)));
  assert.deepEqual(items(['claude']), ['git', 'claude', 'ai-settings']);
  assert.deepEqual(items(['codex']), ['git', 'codex', 'ai-settings']);
  assert.deepEqual(items(['claude', 'blender']), ['git', 'claude', 'blender', 'ai-settings']);
  assert.deepEqual(items(['claude', 'codex', 'rhino', 'blender']), [
    'git',
    'claude',
    'codex',
    'rhino-settings',
    'blender',
    'ai-settings',
  ]);
});

test('Claude plugin cards need Claude Code and can be picked independently (#337)', () => {
  const fresh = report(without('claude', 'figma', 'kordoc'));
  const ready = report(without('figma', 'kordoc'));
  const claude = new Set(['claude']);
  assert.deepEqual([...installAll(catalog, ready, none).items], []);
  for (const id of ['figma', 'kordoc']) {
    assert.equal(initialPicks(catalog).has(id), false);
    assert.equal(cardDone(catalog, fresh, id, none), false);
    assert.equal(cardRequirement(catalog, id, usingGroups(catalog, fresh)), 'Claude Code');
    assert.equal(cardRequirement(catalog, id, usingGroups(catalog, ready)), undefined);
    const picked = toggleCard(catalog, fresh, claude, id, true);
    assert.deepEqual([...missingItems(catalog, fresh, picked)], ['claude', id, 'ai-settings']);
    assert.deepEqual(toggleCard(catalog, fresh, picked, 'claude', false), none);
    assert.deepEqual(installPlan(catalog, fresh, [pluginRow(catalog, id).id]).items, [
      'claude',
      id,
    ]);
  }
});

test('a disabled plugin stays installed with its note on the card and checklist (#337)', () => {
  const message = '꺼짐';
  const state = report({ figma: { message }, kordoc: missing });
  assert.equal(cardDone(catalog, state, 'figma', none), true);
  assert.equal(cardFound(catalog, state, 'figma'), message);
  const result = state.results.find((entry) => entry.id === 'figma');
  const view = stepFromCheck(catalog, item('figma'), result);
  assert.equal(view.notes[0].text, message);
  assert.equal(isSettled(view), false);
  assert.deepEqual([...installAll(catalog, state, none).items], []);
});

test('an item that needs a program of another group applies only with that program in use', () => {
  const needs = (program) => ({
    ...item('blender'),
    id: `x-${program}`,
    dependsOn: [program],
  });
  const items = [...catalog.items, needs('claude'), needs('codex')];
  const own = { ...catalog, items };
  const results = items.map((entry) => ({
    id: entry.id,
    status: /^(x-|claude$|codex$)/.test(entry.id) ? 'missing' : 'installed',
  }));
  const taken = (...picked) => [...missingItems(own, { results }, new Set(picked))];
  assert.deepEqual(taken('codex', 'blender'), ['codex', 'x-codex', 'ai-settings']);
  assert.deepEqual(taken('claude', 'blender'), ['claude', 'x-claude', 'ai-settings']);
  assert.deepEqual(taken('blender'), []);
});

test('connections left for every project: a row with its own question, outside 전체 설치 and the count', () => {
  const message = 'Rhino·Blender 공통 연결을 지웁니다.';
  const left = report({ 'shared-mcp': { status: 'version-mismatch', message } });
  const row = left.results.find((entry) => entry.id === 'shared-mcp');
  const entry = item('shared-mcp');

  const view = stepFromCheck(catalog, entry, row, { mode: 'auto' });
  assert.deepEqual(view.notes, [{ text: message, tone: 'muted' }]);
  assert.deepEqual(
    [view.node, view.meta, view.state, view.hints],
    ['mismatch', '', '정리할 수 있음', []],
  );

  // Only projects to see to first (#250): the row says so and has no button.
  const first = { ...row, projectsFirst: true };
  const told = stepFromCheck(catalog, entry, first, { mode: 'check' });
  assert.deepEqual([told.node, told.meta, told.hints], ['needs-user', '', []]);
  assert.deepEqual(actionFor(entry, first), { kind: 'none' });
  assert.equal(isOnList(entry, first, false), true);

  // 전체 설치 and 다음 never take it, and the count does not speak of it.
  assert.equal(installAll(catalog, left, none).items.size, 0);
  assert.equal(missingItems(catalog, left, new Set(['rhino', 'blender'])).size, 0);
  assert.equal(checkSummary(catalog, left, none), checkSummary(catalog, report(), none));

  // The question repeats what will be removed, and only its yes sends `replace`.
  const [asked] = confirmationsFor(catalog, left, ['shared-mcp']);
  assert.ok(asked.text.startsWith(message));
  assert.match(asked.text, /이전 연결.*지워/);
  assert.deepEqual(runRequest(['shared-mcp'], 'check', [asked]), {
    items: ['shared-mcp'],
    mode: 'check',
    replace: ['shared-mcp'],
  });

  // With nothing to remove there is no row, but the run that removed it keeps its result on screen.
  assert.equal(isOnList(entry, row, false), true);
  assert.equal(isOnList(entry, { ...row, status: 'timeout' }, false), true);
  assert.equal(isOnList(entry, { ...row, status: 'installed' }, false), false);
  assert.equal(isOnList(entry, { ...row, status: 'installed' }, true), true);
  assert.equal(isOnList(entry, undefined, false), false);
  assert.equal(isOnList(item('git'), undefined, false), true);
});

test('retired modeling plugins get a separate confirmed 정리, never a recommended install', () => {
  const id = 'retired-mcp';
  const entry = item(id);
  const row = { id, status: 'version-mismatch', message: '이전 Blender 연결이 있습니다.' };
  const state = report({ [id]: row });
  assert.equal(isOnList(entry, { id, status: 'installed' }, false), false);
  assert.equal(isOnList(entry, row, false), true);
  assert.equal(stepFromCheck(catalog, entry, row).state, '정리할 수 있음');
  assert.equal(installAll(catalog, state, none).items.size, 0);
  assert.equal(missingItems(catalog, state, new Set(['rhino', 'blender'])).size, 0);
  assert.equal(checkSummary(catalog, state, none), checkSummary(catalog, report(), none));
  assert.equal(actionFor(entry, missing).kind, 'none');
  for (const mode of ['check', 'auto']) {
    const asked = confirmationsFor(catalog, state, [id], mode);
    assert.equal(asked.length, 1);
    assert.ok(asked[0].text.startsWith(row.message));
    assert.match(asked[0].text, /Rhino와 Blender를 닫.*백업/);
    assert.deepEqual(runRequest([id], mode, asked), { items: [id], mode, replace: [id] });
  }
});

test('다음 needs Claude Code or Codex CLI', () => {
  assert.equal(picksCli(catalog, new Set()), false);
  assert.equal(picksCli(catalog, new Set(['rhino', 'blender'])), false);
  assert.equal(picksCli(catalog, new Set(['claude'])), true);
  assert.equal(picksCli(catalog, new Set(['codex', 'rhino'])), true);
});

test('a terminal program already installed is in use without being picked', () => {
  const state = report({ codex: missing, blender: missing });
  assert.deepEqual([...usingGroups(catalog, state)], ['claude']);
  assert.ok(picksCli(catalog, usingGroups(catalog, state)));
  assert.deepEqual(inCatalogOrder(catalog, missingItems(catalog, state, new Set(['blender']))), [
    'blender',
    'ai-settings',
  ]);
  const nothing = report({ claude: missing, codex: missing });
  assert.ok(!picksCli(catalog, usingGroups(catalog, nothing)));
});

test('a card says 설치됨 when nothing applicable is left, and not for an unknown state', () => {
  const only = report({ codex: missing });
  assert.equal(cardDone(catalog, only, 'rhino', new Set()), true);
  assert.equal(cardDone(catalog, only, 'codex', new Set()), false);
  assert.equal(cardDone(catalog, only, 'claude', new Set()), true);
  assert.equal(cardDone(catalog, null, 'claude', new Set()), false);
  const other = report({ blender: { status: 'version-mismatch', foundVersion: '4.5.0' } });
  assert.equal(cardDone(catalog, other, 'blender', new Set()), true);
  const unknown = report({ blender: { status: 'timeout' } });
  assert.equal(cardDone(catalog, unknown, 'blender', new Set()), false);
});

test('a group row counts what applies and its button runs what is missing', () => {
  const rhino = catalog.groups.find((group) => group.id === 'rhino');
  const state = report({
    codex: missing,
    'rhino-control': missing,
    'rhino-settings': missing,
  });
  const step = stepFromGroup(catalog, rhino, state, new Map(), 'check');
  assert.equal(step.view.meta, '3개 중 1개 설치됨');
  assert.equal(step.view.node, 'pending');
  assert.deepEqual(step.install, ['rhino-settings']);
  assert.equal(step.attention, false);

  const done = report({ codex: missing });
  const finished = stepFromGroup(catalog, rhino, done, new Map(), 'check');
  assert.equal(finished.view.node, 'done');
  assert.deepEqual(finished.install, []);

  // Rhino itself only the user can install: its link shows, and it goes along to be reported.
  const noRhino = stepFromGroup(
    catalog,
    rhino,
    report({ ...{ codex: missing }, rhino: missing, 'rhino-settings': missing }),
    new Map(),
    'check',
  );
  assert.equal(noRhino.view.node, 'needs-user');
  assert.ok(noRhino.view.manual);
  assert.deepEqual(noRhino.install, ['rhino', 'rhino-settings']);

  const onlyManual = stepFromGroup(catalog, rhino, report({ rhino: missing }), new Map(), 'check');
  assert.deepEqual(onlyManual.install, []);

  const other = stepFromGroup(
    catalog,
    rhino,
    report({ 'rhino-control': { status: 'version-mismatch' } }),
    new Map(),
    'check',
  );
  assert.equal(other.attention, true);

  const failed = stepFromGroup(
    catalog,
    rhino,
    report({ 'rhino-settings': missing }),
    new Map([['rhino-settings', { id: 'rhino-settings', status: 'failed' }]]),
    'check',
  );
  assert.equal(failed.view.node, 'failed');
  assert.equal(failed.attention, true);
});

test('installed rows fold into one row, and nothing else does (#35)', () => {
  const view = (id, result) =>
    stepFromCheck(catalog, item(id), { id, pinnedVersion: item(id).pinnedVersion, ...result });
  assert.equal(isSettled(view('git', { status: 'installed' })), true);
  assert.equal(isSettled(view('git', { status: 'missing' })), false);
  assert.equal(
    isSettled(view('node', { status: 'version-mismatch', foundVersion: '20.0.0' })),
    false,
  );
  assert.equal(isSettled(view('git', { status: 'timeout' })), false);
  // Installed, but something is still worth saying.
  assert.equal(isSettled(view('git', { status: 'installed', notOnPath: true })), false);
  const failed = stepFromCheck(
    catalog,
    item('git'),
    { id: 'git', pinnedVersion: item('git').pinnedVersion, status: 'missing' },
    { lastRun: { id: 'git', status: 'failed' } },
  );
  assert.equal(isSettled(failed), false);

  const rows = ['a', 'b', 'c'];
  assert.deepEqual(
    foldSettled(rows, (row) => row !== 'b'),
    { shown: ['b'], folded: ['a', 'c'] },
  );
  // One settled row alone is not worth a fold row.
  assert.deepEqual(
    foldSettled(rows, (row) => row === 'b'),
    { shown: rows, folded: [] },
  );
  assert.deepEqual(
    foldSettled(rows, () => false),
    { shown: rows, folded: [] },
  );

  // The fold row names nothing until it is unfolded (#63).
  const fold = foldView('installed-base', 2);
  assert.equal(fold.label, '설치된 항목 2개');
  assert.equal(fold.description, '');
  assert.equal(fold.node, 'done');
});

test('a row’s 설치 brings the dependencies it misses, down the chain (#63)', () => {
  // The Python packages need Python, and nothing else is missing.
  const plan = installPlan(catalog, report({ python: missing, 'py-packages': missing }), [
    'py-packages',
  ]);
  assert.deepEqual(plan.items, ['python', 'py-packages']);
  assert.deepEqual(plan.extra, ['python']);
  assert.deepEqual(plan.blockedBy, []);
  // Codex CLI needs Node.js; installed or of another version is enough.
  const there = installPlan(
    catalog,
    report({ codex: missing, node: { status: 'version-mismatch' } }),
    ['codex'],
  );
  assert.deepEqual(there, { items: ['codex'], extra: [], blockedBy: [] });
});

test('a row’s 설치 is off when what it needs is the user’s to install or unknown (#63)', () => {
  const noRhino = installPlan(catalog, report({ rhino: missing, 'rhino-settings': missing }), [
    'rhino-settings',
  ]);
  assert.deepEqual(noRhino.blockedBy, ['rhino']);
  assert.deepEqual(noRhino.items, ['rhino-settings']);
  const unknown = installPlan(catalog, report({ node: { status: 'timeout' }, codex: missing }), [
    'codex',
  ]);
  assert.deepEqual(unknown.blockedBy, ['node']);
});

test('the count speaks of what 전체 설치 covers: 완료 only when it has nothing left (#63)', () => {
  // Rhino there with its settings missing.
  const state = report({
    ...without('codex', 'paseo', 'blender'),
    'rhino-settings': missing,
  });
  const all = installAll(catalog, state, none);
  // AI 작업 설정 is checked again at the end of a run that adds to a program (ADR-032).
  assert.deepEqual([...all.items], ['rhino-settings', 'ai-settings']);
  const [total, done] = checkSummary(catalog, state, none).match(/\d+/g).map(Number);
  assert.equal(total - done, 1);
  // Nothing left for 전체 설치: everything counted is done.
  const settled = report(without('codex', 'paseo', 'blender'));
  assert.equal(canStart(catalog, installAll(catalog, settled, none).items), false);
  const [t, d] = checkSummary(catalog, settled, none).match(/\d+/g).map(Number);
  assert.equal(t, d);
});

test('전체 설치 replaces nothing: 버전 다름 rows stay their own press (#63)', () => {
  const other = { status: 'version-mismatch' };
  const state = report({ git: missing, 'shared-mcp': other, blender: other });
  const all = installAll(catalog, state, none);
  assert.deepEqual([...all.items], ['git']);
  const items = inCatalogOrder(catalog, all.items);
  assert.deepEqual(confirmationsFor(catalog, state, items), []);
  assert.equal(runRequest(items, 'check', []).replace, undefined);
});

test('전체 설치 takes what is missing in use and AI 작업 설정 last, and nothing unknown (#63, #216)', () => {
  const state = report({
    git: missing,
    codex: missing,
    rhino: missing,
    'rhino-settings': missing,
    blender: { status: 'version-mismatch' },
    uv: { status: 'timeout' },
    'ai-settings': missing,
  });
  const all = installAll(catalog, state, new Set(['codex']));
  assert.equal(all.needsChoice, false);
  assert.deepEqual(inCatalogOrder(catalog, all.items), [
    'git',
    'codex',
    'rhino',
    'rhino-settings',
    'ai-settings',
  ]);
  assert.equal(canStart(catalog, all.items), true);
  // Only what the user must install: nothing to start.
  const manual = installAll(catalog, report({ rhino: missing }), none);
  assert.deepEqual([...manual.items], ['rhino']);
  assert.equal(canStart(catalog, manual.items), false);
  assert.equal(installAll(catalog, report(), none).items.size, 0);
});

test('전체 설치 never installs Codex CLI when it was not chosen (user, 2026-12-09)', () => {
  // Claude Code chosen, Codex CLI not; Rhino there, Paseo and Blender never chosen.
  const state = report({
    ...without('claude', 'codex', 'paseo', 'blender'),
    'rhino-settings': missing,
  });
  const all = installAll(catalog, state, new Set(['claude']));
  assert.equal(all.needsChoice, false);
  const ids = inCatalogOrder(catalog, all.items);
  assert.ok(ids.includes('claude'));
  assert.ok(ids.includes('rhino-settings'));
  for (const id of ids) {
    const entry = item(id);
    assert.notEqual(entry.group, 'codex', `${id} is Codex CLI's`);
    assert.ok(!entry.dependsOn.includes('codex'), `${id} needs Codex CLI`);
    assert.ok(!['paseo', 'blender'].includes(entry.group), `${id} was not chosen`);
  }
});

test('전체 설치 sends to the cards when no terminal program is in use (#63)', () => {
  // 점검만 on a PC with neither: nothing tells what the user works with.
  const state = report({ ...without('claude', 'codex', 'paseo'), git: missing });
  for (const picked of [none, new Set(['paseo', 'rhino'])]) {
    const all = installAll(catalog, state, picked);
    assert.equal(all.needsChoice, true);
    assert.equal(all.items.size, 0);
  }
});

test('전체 설치 after a restart serves the programs already there (#63)', () => {
  // No picks left in memory; Claude Code and Rhino are there, Codex CLI, Paseo and Blender are not.
  const state = report({
    ...without('codex', 'paseo', 'blender'),
    git: missing,
    'rhino-settings': missing,
    'rhino-control': missing,
  });
  const all = installAll(catalog, state, none);
  assert.equal(all.needsChoice, false);
  assert.deepEqual(inCatalogOrder(catalog, all.items), ['git', 'rhino-settings', 'ai-settings']);
});

test('a group’s 설치 brings what its items miss outside the group (#63)', () => {
  const codex = catalog.groups.find((group) => group.id === 'codex');
  const step = stepFromGroup(
    catalog,
    codex,
    report({ node: missing, codex: missing }),
    new Map(),
    'check',
  );
  assert.deepEqual(step.install, ['node', 'codex']);
});

test('ZWCAD: an installed program with a line of its own shows unfolded; without one it folds', () => {
  const group = catalog.groups.find((entry) => entry.id === 'zwcad');
  const step = (more) =>
    stepFromGroup(
      catalog,
      group,
      report({ zwcad: { status: 'installed', foundVersion: '2023', ...more } }),
      new Map(),
      'check',
    );
  assert.equal(step({}).attention, false);
  const off = step({ message: 'ISAVEBAK' });
  assert.deepEqual([off.attention, off.view.node, off.install], [true, 'done', []]);
  const state = report({ zwcad: { status: 'installed', foundVersion: '2023' } });
  assert.equal(cardFound(catalog, state, 'zwcad'), '2023');
  assert.equal(cardFound(catalog, report({}), 'rhino'), undefined);
  // Nothing installs it: the row of a PC without ZWCAD has a link and no button.
  const none = stepFromGroup(catalog, group, report({ zwcad: missing }), new Map(), 'check');
  assert.deepEqual([none.install, none.view.node], [[], 'needs-user']);
  assert.match(none.view.manual.url, /^https:\/\/www\.zwsoft\.com\//);
});
