import type {
  AutoOpen,
  CheckReport,
  CheckResult,
  RunItemProgress,
  RunProgress,
  RunRequest,
  SetupCatalog,
  SetupGroup,
  SetupItem,
  SetupMode,
  SetupOverview,
  UpdateNews,
} from '../../core/setup/types.ts';

// The rules of the 설치 tab with no React in them, so they can be tested without a page: what gets
// checked, what may be installed, what a row says. Everything is derived from the catalog; no item
// id is named here (SPEC 3.3).

export const ELEVATION_NOTE =
  "권한 확인 창이 뜨면 '예'를 누르세요. 창이 안 보이면 작업 표시줄을 확인하세요.";
const ELEVATION_DECLINED_MESSAGE = "권한 확인에서 '아니요'를 눌렀습니다.";
const FAILED_MESSAGE = '설치하지 못했습니다.';
const REQUEST_FAILED_MESSAGE = '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.';

/** The stepper's circle. DESIGN 5.6 has the first five; the others are the check states it adds. */
export type NodeState =
  | 'done'
  | 'running'
  | 'pending'
  | 'failed'
  | 'needs-user'
  | 'mismatch'
  | 'unknown'
  | 'skipped';

interface StepNote {
  text: string;
  /** What only some want to know about it: its tooltip. */
  more?: string;
  tone: 'muted' | 'danger';
}

/** The word a circle stands for: its tooltip and its accessible label. */
const STATE_WORDS: Record<NodeState, string> = {
  done: '설치됨',
  running: '설치 중',
  pending: '없음',
  failed: '실패',
  'needs-user': '직접 해야 함',
  mismatch: '버전 다름',
  unknown: '확인하지 못함',
  skipped: '건너뜀',
};

/** What one row shows, whichever screen it is on. */
export interface StepView {
  id: string;
  label: string;
  description: string;
  node: NodeState;
  /** The line above the title; empty when the circle says all there is to say (DESIGN 5.6). */
  meta: string;
  /** The state in a word, for the circle's tooltip and for a screen reader. */
  state: string;
  notes: StepNote[];
  /** Advice that asks for nothing, behind a "?" (DESIGN 5.5). */
  hints: string[];
  /** Conditions of an item that has several, shown while not all of them hold. */
  parts: { label: string; ok: boolean }[];
  /** A step the user has to do; its URL opens outside the app. */
  manual?: { message: string; url?: string };
  /** The elevation sentence of SPEC 3.6 is showing. */
  elevating: boolean;
  /** A newer version is there, so the row does not fold (SPEC 3.13). */
  hasNews?: boolean;
}

type InstallAction =
  | { kind: 'none' }
  | { kind: 'manual'; message: string; url?: string }
  /** `warning`: shown and confirmed first, because another version was found. */
  | { kind: 'install'; warning?: string }
  /** Removal is confirmed, then sent in `replace`. */
  | { kind: 'clean-up' };

/** The state is not known, which is not the same as missing. */
function isUnknown(status: CheckResult['status'] | undefined) {
  return status === 'timeout' || status === 'error' || status === 'unsupported';
}

export function isRunActive(run: RunProgress | null | undefined): run is RunProgress {
  return run?.phase === 'running' || run?.phase === 'waiting';
}

function manualStep(item: SetupItem) {
  for (const step of item.install.steps) if (step.kind === 'manual') return step;
  return undefined;
}

export function resultsById(report: CheckReport | null | undefined) {
  return new Map((report?.results ?? []).map((result) => [result.id, result]));
}

/**
 * What can be done about a row. An install offered here is the only way into a run, and it never
 * covers an existing program unless the catalog says how: auto mode leaves a user's install alone
 * (SPEC 3.3), and a state nobody could check gets 다시 확인, not an install. The runner keeps another
 * version in auto mode whatever is asked, so offering it there would be a button that does nothing.
 */
export function actionFor(
  item: SetupItem,
  result: CheckResult | undefined,
  mode: SetupMode = 'check',
): InstallAction {
  if (item.check.kind === 'window-control' && result?.status === 'installed')
    return { kind: 'clean-up' };
  if (isCleanUp(item))
    return {
      kind: result?.status === 'version-mismatch' && !result.projectsFirst ? 'clean-up' : 'none',
    };
  if (result?.status === 'missing') {
    if (item.install.automatic) return { kind: 'install' };
    const step = manualStep(item);
    return step ? { kind: 'manual', message: step.message, url: step.url } : { kind: 'none' };
  }
  if (result?.status === 'version-mismatch') {
    if (item.install.warnIfOtherVersion && mode === 'check')
      return { kind: 'install', warning: item.install.warnIfOtherVersion };
  }
  return { kind: 'none' };
}

const isOptional = (groups: SetupGroup[], id: string) =>
  groups.find((group) => group.id === id)?.optional ?? false;

/**
 * An item listed as its own row (SPEC 3.11, AI 작업 설정): never a card and never part of a group's
 * button. 전체 설치 and auto mode's 다음 run it last (`missingItems`). Known by its check, so no
 * item id is named here.
 */
export const hasOwnRow = (item: SetupItem) => item.check.kind === 'ai-settings';

/**
 * An item that only removes what an earlier version left (SPEC 3.2): its own press and question, and
 * never part of 전체 설치 or of the count.
 */
const isCleanUp = (item: SetupItem) =>
  // Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
  item.check.kind === 'retired-mcp' || item.check.kind === 'shared-mcp';

/** Its row shows only with something to remove, or in the run that removes it and until the next. */
export function isOnList(item: SetupItem, result: CheckResult | undefined, inARun: boolean) {
  return !isCleanUp(item) || inARun || (!!result && result.status !== 'installed');
}

/** A group whose items all run from their own rows: listed as those rows, not as a program. */
export function isOwnRowGroup(catalog: SetupCatalog, id: string) {
  const items = catalog.items.filter((item) => item.group === id);
  return items.length > 0 && items.every(hasOwnRow);
}

/** The cards of the program screen: the optional groups, but none that runs from its own rows. */
export function cardGroups(catalog: SetupCatalog) {
  return catalog.groups.filter((group) => group.optional && !isOwnRowGroup(catalog, group.id));
}

/** Each Claude plugin has a card but runs from one ordinary checklist row (SPEC 3.2). */
export function pluginRow(catalog: SetupCatalog, group: string) {
  return catalog.items.find((item) => item.group === group && item.check.kind === 'claude-plugin');
}

export function cardRequirement(catalog: SetupCatalog, group: string, using: ReadonlySet<string>) {
  const plugin = pluginRow(catalog, group);
  if (plugin && needsClosedGroup(catalog, plugin, using))
    return labels(catalog, plugin.dependsOn).join(', ');
}

export function toggleCard(
  catalog: SetupCatalog,
  report: CheckReport | null,
  picked: ReadonlySet<string>,
  group: string,
  on: boolean,
) {
  const after = new Set(picked);
  if (on) after.add(group);
  else after.delete(group);
  const using = usingGroups(catalog, report, after);
  for (const id of after) if (cardRequirement(catalog, id, using)) after.delete(id);
  return after;
}

/** The cards ticked when the program screen opens (SPEC 3.2): only groups that say so, Paseo. */
export function initialPicks(catalog: SetupCatalog): ReadonlySet<string> {
  return new Set(
    cardGroups(catalog)
      .filter((group) => group.defaultPicked)
      .map((group) => group.id),
  );
}

/**
 * Whether this catalog has a terminal program to pick. The engine sends only its own platform's
 * items (SPEC 1); one without any has no first screen and no cards, only the checklist.
 */
export function hasPrograms(catalog: SetupCatalog) {
  return catalog.groups.some((group) => group.cli);
}

/** The items on screen: every always-offered group, plus the optional groups the user ticked. */
export function visibleItems(catalog: SetupCatalog, openGroups: ReadonlySet<string>) {
  return catalog.items.filter(
    (item) => !isOptional(catalog.groups, item.group) || openGroups.has(item.group),
  );
}

/**
 * What auto mode's 다음 runs: what is missing, in the groups on screen. 버전 다름 and unknown stay
 * out. A missing item only the user can install goes along: the run reports it as `needs-user`, and
 * what depends on it then says what it waits for (SPEC 3.4). An item that needs a group the user did
 * not pick stays out too (SPEC 3.2).
 *
 * AI 작업 설정 comes along whatever is picked (ADR-032): when it is missing, and also when it is
 * installed but the run adds an item of an optional group, since a program that arrives in the run
 * can give it new parts. The runner checks it at its turn and changes nothing without need.
 */
export function missingItems(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  openGroups: ReadonlySet<string>,
) {
  const results = resultsById(report);
  const using = usingGroups(catalog, report, openGroups);
  const programs = visibleItems(catalog, openGroups).filter(
    (item) =>
      item.check.kind !== 'window-control' &&
      !isCleanUp(item) &&
      !hasOwnRow(item) &&
      results.get(item.id)?.status === 'missing' &&
      !needsClosedGroup(catalog, item, using),
  );
  const addsProgram = programs.some(
    (item) => item.install.automatic && isOptional(catalog.groups, item.group),
  );
  const ownRows = catalog.items.filter((item) => {
    const status = results.get(item.id)?.status;
    return hasOwnRow(item) && (status === 'missing' || (status === 'installed' && addsProgram));
  });
  return new Set([...programs, ...ownRows].map((item) => item.id));
}

const isThere = (status: CheckResult['status'] | undefined) =>
  status === 'installed' || status === 'version-mismatch';

/** The groups in use: the ones picked, and the terminal programs that are already installed. */
export function usingGroups(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  picked: ReadonlySet<string> = new Set(),
) {
  const results = resultsById(report);
  const using = new Set(picked);
  for (const group of catalog.groups) {
    const items = catalog.items.filter((item) => item.group === group.id);
    if (group.cli && items.some((item) => isThere(results.get(item.id)?.status)))
      using.add(group.id);
  }
  return using;
}

/** What a group holds that applies: a connection to a terminal program not in use does not. */
export function groupItems(catalog: SetupCatalog, group: string, using: ReadonlySet<string>) {
  return catalog.items.filter(
    (item) => item.group === group && !needsClosedGroup(catalog, item, using),
  );
}

/** A card with nothing left to do (SPEC 3.2). An unknown state is not "there". */
export function cardDone(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  group: string,
  picked: ReadonlySet<string>,
) {
  if (!report) return false;
  const results = resultsById(report);
  const using = usingGroups(catalog, report, picked);
  const items = groupItems(catalog, group, using);
  return (
    items.length > 0 &&
    items.every(
      (item) => item.check.kind === 'window-control' || isThere(results.get(item.id)?.status),
    )
  );
}

/** A finished card shows a disabled plugin's note or ZWCAD's release beside the check. */
export function cardFound(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  group: string,
) {
  const plugin = pluginRow(catalog, group);
  if (plugin) return resultsById(report).get(plugin.id)?.message;
  const item = catalog.items.find((entry) => entry.group === group && entry.check.kind === 'zwcad');
  return item && resultsById(report).get(item.id)?.foundVersion;
}

/** A program of the cards as one row of the checklist: what it shows and what its button runs. */
export function stepFromGroup(
  catalog: SetupCatalog,
  group: SetupGroup,
  report: CheckReport | null | undefined,
  lastRun: ReadonlyMap<string, RunItemProgress>,
  mode: SetupMode,
  picked: ReadonlySet<string> = new Set(),
  news?: ReadonlyMap<string, UpdateNews>,
) {
  const results = resultsById(report);
  const items = groupItems(catalog, group.id, usingGroups(catalog, report, picked));
  const status = (item: SetupItem) => results.get(item.id)?.status;
  const missing = items.filter(
    (item) => item.check.kind !== 'window-control' && status(item) === 'missing',
  );
  const failed = items.some(
    (item) => lastRun.get(item.id)?.status === 'failed' && status(item) !== 'installed',
  );
  const other = items.some((item) => status(item) === 'version-mismatch');
  const unknown = items.some((item) => isUnknown(status(item)));
  // Installed, with something to say all the same: what was found of ZWCAD (SPEC 3.3).
  const said = items.some(
    (item) => status(item) === 'installed' && !!results.get(item.id)?.message,
  );
  const manual = items
    .map((item) => actionFor(item, results.get(item.id), mode))
    .find((action) => action.kind === 'manual');
  const node: NodeState = !report
    ? 'pending'
    : failed
      ? 'failed'
      : items.every((item) => status(item) === 'installed')
        ? 'done'
        : unknown
          ? 'unknown'
          : manual
            ? 'needs-user'
            : items.some((item) => status(item) === 'missing')
              ? 'pending'
              : 'mismatch';
  const view: StepView = {
    id: group.id,
    label: group.label,
    description: group.description,
    node,
    meta: groupCount(catalog, report, group.id, picked),
    state: STATE_WORDS[node],
    notes: [],
    hints: [],
    parts: [],
    elevating: false,
    ...(manual ? { manual: { message: manual.message, url: manual.url } } : {}),
  };
  return {
    view,
    items,
    /**
     * Everything missing, an item only the user can install included (the run reports that one),
     * with the dependencies they miss outside the group (SPEC 3.2).
     */
    install: missing.some((item) => item.install.automatic)
      ? installPlan(
          catalog,
          report,
          missing.map((item) => item.id),
        ).items
      : [],
    attention: failed || other || unknown || said || items.some((item) => news?.has(item.id)),
  };
}

/** Whether something this item depends on sits in an optional group that is not picked. */
function needsClosedGroup(catalog: SetupCatalog, item: SetupItem, openGroups: ReadonlySet<string>) {
  return item.dependsOn.some((id) => {
    const group = catalog.items.find((entry) => entry.id === id)?.group;
    return (
      !!group && group !== item.group && isOptional(catalog.groups, group) && !openGroups.has(group)
    );
  });
}

/** Auto mode needs one of the terminal programs: without one there is nothing to use (SPEC 3.2). */
export function picksCli(catalog: SetupCatalog, picked: ReadonlySet<string>) {
  return catalog.groups.some((group) => group.cli && picked.has(group.id));
}

/** Items in catalog order. A run of only things the user must do installs nothing. */
export function inCatalogOrder(catalog: SetupCatalog, ids: ReadonlySet<string>) {
  return catalog.items.filter((item) => ids.has(item.id)).map((item) => item.id);
}
export function canStart(catalog: SetupCatalog, ids: ReadonlySet<string>) {
  return catalog.items.some((item) => ids.has(item.id) && item.install.automatic);
}

interface InstallPlan {
  /** What the run gets: the items asked for and the dependencies they miss, in catalog order. */
  items: string[];
  /** The dependencies that came along, which the row names. */
  extra: string[];
  /**
   * Missing dependencies only the user can install, and dependencies whose state is unknown. The
   * runner would skip what waits for them (SPEC 3.4).
   */
  blockedBy: string[];
}

/**
 * What a 설치 button runs (SPEC 3.2): the items and every dependency they miss, followed down the
 * `dependsOn` chain. A dependency that is there, or of another version, the runner accepts.
 */
export function installPlan(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  ids: readonly string[],
): InstallPlan {
  const results = resultsById(report);
  const take = new Set(ids);
  const blocked = new Set<string>();
  const find = (id: string) => catalog.items.find((entry) => entry.id === id);
  const single = ids.length === 1 ? find(ids[0]) : undefined;
  if (single?.check.kind === 'window-control') {
    const removing = results.get(single.id)?.status === 'installed';
    return {
      items: [single.id],
      extra: [],
      blockedBy: removing
        ? []
        : single.dependsOn.filter((id) => results.get(id)?.status !== 'installed'),
    };
  }
  const visit = (id: string) => {
    for (const dep of find(id)?.dependsOn ?? []) {
      if (take.has(dep) || blocked.has(dep)) continue;
      const status = results.get(dep)?.status;
      if (status === 'missing' && find(dep)?.install.automatic) {
        take.add(dep);
        visit(dep);
      } else if (!isThere(status)) blocked.add(dep);
    }
  };
  for (const id of ids) visit(id);
  const items = inCatalogOrder(catalog, take);
  return {
    items,
    extra: items.filter((id) => !ids.includes(id)),
    blockedBy: inCatalogOrder(catalog, blocked),
  };
}

/**
 * The groups 전체 설치 serves (SPEC 3.2): the ones ticked on the cards, and every optional group
 * with an item already there, so a program the user has keeps its plugins after a restart, when
 * the session's picks are gone. Kept apart from `usingGroups`, which also decides the cards.
 */
function installAllGroups(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  picked: ReadonlySet<string>,
) {
  const results = resultsById(report);
  const using = usingGroups(catalog, report, picked);
  for (const item of catalog.items)
    if (!hasOwnRow(item) && isThere(results.get(item.id)?.status)) using.add(item.group as string);
  return using;
}

interface InstallAll {
  /** No terminal program is in use: 전체 설치 sends the user to the cards instead of guessing. */
  needsChoice: boolean;
  items: Set<string>;
}

/**
 * What 전체 설치 runs (SPEC 3.2): the recommended list, which is what auto mode's 다음 runs for the
 * groups in use, AI 작업 설정 included. Nothing of a program the user did not choose. An item
 * only the user can install goes along and ends `needs-user`.
 */
export function installAll(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  picked: ReadonlySet<string>,
): InstallAll {
  const groups = installAllGroups(catalog, report, picked);
  if (!picksCli(catalog, groups)) return { needsChoice: true, items: new Set() };
  return { needsChoice: false, items: missingItems(catalog, report, groups) };
}

export interface Confirmation {
  id: string;
  label: string;
  text: string;
  replace: boolean;
}

/** What has to be agreed to before these items run (SPEC 3.3). Empty: nothing to ask. */
export function confirmationsFor(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  ids: readonly string[],
  mode: SetupMode = 'check',
): Confirmation[] {
  const results = resultsById(report);
  return catalog.items.flatMap((item): Confirmation[] => {
    if (!ids.includes(item.id)) return [];
    const action = actionFor(item, results.get(item.id), mode);
    if (action.kind === 'clean-up' && item.check.kind === 'window-control')
      return [
        {
          id: item.id,
          label: item.label,
          text: '이 프로그램의 빠른 연결만 제거합니다. 기존 연결은 유지됩니다.',
          replace: true,
        },
      ];
    if (action.kind === 'clean-up') {
      const what = results.get(item.id)?.message ?? '';
      // Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
      const text =
        item.check.kind === 'retired-mcp'
          ? `${what} Rhino와 Blender를 닫아 주세요. 백업한 뒤 지웁니다. 빠른 연결은 유지됩니다.`
          : `${what} 프로젝트에 남은 이전 연결은 해당 프로젝트에서 AI에게 지워 달라고 하세요.`;
      return [{ id: item.id, label: item.label, text, replace: true }];
    }
    if (action.kind === 'install' && action.warning)
      return [{ id: item.id, label: item.label, text: action.warning, replace: false }];
    return [];
  });
}

export function runRequest(
  items: string[],
  mode: SetupMode,
  confirmations: Confirmation[],
  update = false,
): RunRequest {
  const replace = confirmations.filter((entry) => entry.replace).map((entry) => entry.id);
  return { items, mode, ...(replace.length ? { replace } : {}), ...(update ? { update } : {}) };
}

/** "오후 05:59", the form the 계정 tab uses for times. */
export function clock(value: string | undefined) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const hour = date.getHours();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${hour < 12 ? '오전' : '오후'} ${two(hour % 12 || 12)}:${two(date.getMinutes())}`;
}

const line = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');

function labels(catalog: SetupCatalog, ids: string[]) {
  return ids.map((id) => catalog.items.find((item) => item.id === id)?.label ?? id);
}

function isPartial(item: SetupItem, result: CheckResult) {
  if (result.parts?.some((part) => part.ok)) return true;
  const total = item.check.kind === 'pip' ? item.check.packages.length : 0;
  return !!result.missingPackages?.length && result.missingPackages.length < total;
}

function checkMeta(item: SetupItem, result: CheckResult) {
  const found = result.foundVersion;
  switch (result.status) {
    case 'installed':
      return found ?? '';
    case 'missing':
      return isPartial(item, result) ? '일부 없음' : '';
    case 'version-mismatch': {
      if (isCleanUp(item)) return '';
      const pin = result.pinnedVersion;
      return line(
        '버전 다름',
        found && `찾은 버전 ${found}`,
        pin && pin !== 'latest' ? `필요한 버전 ${pin}` : undefined,
      );
    }
    default:
      return line('확인하지 못함', found && `찾은 버전 ${found}`);
  }
}

const OTHER_INSTALL = '다른 방법으로 설치되어 있습니다. 설치한 방법으로 업데이트하세요.';

/**
 * The news that still holds for this report (SPEC 3.13): the lookup comes after the check, and the
 * program may have changed since.
 */
export function newsById(report: CheckReport | null | undefined, updates: UpdateNews[]) {
  const results = resultsById(report);
  return new Map(
    updates
      .filter((news) => results.get(news.id)?.status === 'installed')
      .map((news) => [news.id, news]),
  );
}

/** What 모두 업데이트 runs, in catalog order: the rows with the button (SPEC 3.13). */
export const updatable = (catalog: SetupCatalog, news: ReadonlyMap<string, UpdateNews>) =>
  catalog.items.filter((item) => news.get(item.id)?.ours).map((item) => item.id);

/** A row from the check results, with what the last run said about it while it is not installed. */
export function stepFromCheck(
  catalog: SetupCatalog,
  item: SetupItem,
  result: CheckResult | undefined,
  options: {
    mode?: SetupMode;
    /** What the row's 설치 would run, when it has one (`installPlan`). */
    plan?: Pick<InstallPlan, 'extra' | 'blockedBy'>;
    lastRun?: RunItemProgress;
    /** Its newer version (`newsById`). */
    news?: UpdateNews;
    /** The last run updated (SPEC 3.13): how it ended is said of an installed item too. */
    updated?: boolean;
  } = {},
): StepView {
  const base = { id: item.id, label: item.label, description: item.description, elevating: false };
  if (!result) {
    const meta = '확인 중';
    return { ...base, node: 'pending', meta, state: meta, notes: [], hints: [], parts: [] };
  }
  const action = actionFor(item, result, options.mode ?? 'check');
  const notes: StepNote[] = [];
  const hints: string[] = [];
  let node: NodeState =
    result.status === 'installed'
      ? 'done'
      : result.status === 'version-mismatch'
        ? result.projectsFirst
          ? 'needs-user'
          : 'mismatch'
        : isUnknown(result.status)
          ? 'unknown'
          : action.kind === 'manual'
            ? 'needs-user'
            : 'pending';
  // What the last run said when it finished this item stays until the next run (SPEC 3.2): the
  // result of AI 작업 설정 is read after the run, not during it. It replaces the check's line.
  const finished =
    options.lastRun?.status === 'done' &&
    !(item.check.kind === 'claude-plugin' && result.message) &&
    (result.status === 'installed' || item.check.kind === 'window-control')
      ? options.lastRun.message
      : undefined;
  if (finished ?? result.message)
    notes.push({
      text: (finished ?? result.message) as string,
      tone: 'muted',
      ...(result.detail && !finished ? { more: result.detail } : {}),
    });
  const { news, updated, lastRun } = options;
  if (updated && result.status === 'installed' && lastRun?.message)
    if (lastRun.status !== 'done')
      notes.push({ text: lastRun.message, tone: lastRun.status === 'failed' ? 'danger' : 'muted' });
  if (news && !news.ours) notes.push({ text: OTHER_INSTALL, tone: 'muted' });
  if (result.notOnPath) hints.push('설치되어 있지만 새 터미널에서 바로 실행되지 않을 수 있습니다.');
  if (result.status !== 'installed') {
    if (result.missingPackages?.length)
      notes.push({
        text: `패키지 ${result.missingPackages.length}개 없음`,
        tone: 'muted',
        more: result.missingPackages.join(', '),
      });
    const waiting = result.waitingFor ?? [];
    const plan = options.plan;
    // With a 설치 button, the plan says what comes along and what has to be there first.
    const first = plan ? plan.blockedBy : waiting;
    if (first.length)
      notes.push({ text: `먼저 필요: ${labels(catalog, first).join(', ')}`, tone: 'muted' });
    else if (plan?.extra.length)
      notes.push({
        text: `설치하면 ${labels(catalog, plan.extra).join(', ')}도 함께 설치합니다.`,
        tone: 'muted',
      });
    const last = options.lastRun;
    if (last?.status === 'failed') {
      node = 'failed';
      notes.push({ text: runFailure(last), tone: 'danger' });
    } else if (last?.status === 'needs-user') {
      node = 'needs-user';
      if (last.message && last.message !== (action.kind === 'manual' ? action.message : ''))
        notes.push({ text: last.message, tone: 'muted' });
    } else if (last?.status === 'skipped' && last.message && !waiting.length) {
      // With a dependency still missing, the line above already says what it waits for.
      notes.push({ text: last.message, tone: 'muted' });
    }
    if (result.status === 'version-mismatch' && action.kind === 'none' && !result.projectsFirst)
      hints.push('이미 있는 프로그램은 그대로 둡니다.');
  }
  return {
    ...base,
    ...(news ? { hasNews: true } : {}),
    node,
    meta: news ? line(news.installed, `새 버전 ${news.latest}`) : checkMeta(item, result),
    state: node === 'mismatch' && isCleanUp(item) ? '정리할 수 있음' : STATE_WORDS[node],
    notes,
    hints,
    parts:
      result.parts && !result.parts.every((part) => part.ok)
        ? result.parts.map(({ label, ok }) => ({ label, ok }))
        : [],
    ...(action.kind === 'manual' ? { manual: { message: action.message, url: action.url } } : {}),
  };
}

function runFailure(progress: RunItemProgress) {
  return (
    progress.message ??
    (progress.reason === 'ELEVATION_DECLINED' ? ELEVATION_DECLINED_MESSAGE : FAILED_MESSAGE)
  );
}

/** A row of the run screen. An id the catalog does not know still gets a row. */
export function stepFromRun(
  item: SetupItem | undefined,
  progress: RunItemProgress,
  update = false,
): StepView {
  const doing = update ? '업데이트 중' : STATE_WORDS.running;
  const base = {
    id: progress.id,
    label: item?.label ?? progress.id,
    description: item?.description ?? '',
    elevating: false,
    parts: [],
    hints: [],
  };
  const note = (tone: StepNote['tone'], text: string | undefined): StepNote[] =>
    text ? [{ text, tone }] : [];
  switch (progress.status) {
    case 'done':
      return {
        ...base,
        node: 'done',
        state: '완료',
        meta: line('완료', progress.foundVersion, clock(progress.finishedAt)),
        notes: note('muted', progress.message),
      };
    case 'running':
      return {
        ...base,
        node: 'running',
        state: doing,
        meta: line(doing, clock(progress.startedAt) && `${clock(progress.startedAt)} 시작`),
        // The permission sentence has its own place.
        notes: note('muted', progress.message === ELEVATION_NOTE ? undefined : progress.message),
        elevating: !!item?.mayElevate,
      };
    case 'failed':
      return {
        ...base,
        node: 'failed',
        state: STATE_WORDS.failed,
        meta: line('실패', clock(progress.finishedAt)),
        notes: note('danger', runFailure(progress)),
      };
    case 'skipped':
      return {
        ...base,
        node: 'skipped',
        meta: '건너뜀',
        state: '건너뜀',
        notes: note('muted', progress.message),
      };
    case 'needs-user': {
      // An item that installs by itself shows its link only when it ended on that step.
      const step =
        item && (!item.install.automatic || progress.reason === 'MANUAL')
          ? manualStep(item)
          : undefined;
      return {
        ...base,
        node: 'needs-user',
        state: STATE_WORDS['needs-user'],
        meta: '직접 해야 함',
        notes: note('muted', progress.message === step?.message ? undefined : progress.message),
        ...(step ? { manual: { message: step.message, url: step.url } } : {}),
      };
    }
    default:
      return { ...base, node: 'pending', meta: '', state: '기다리는 중', notes: [] };
  }
}

/** A row with nothing left to say: installed, with no note, no advice and no unmet part (SPEC 3.2, #35). */
export function isSettled(view: StepView) {
  return (
    view.node === 'done' &&
    !view.hasNews &&
    !view.notes.length &&
    !view.hints.length &&
    !view.parts.length &&
    !view.manual
  );
}

/**
 * Splits a list's rows into those shown and those folded into "설치된 항목 N개". One settled row
 * alone stays shown, because a fold row would only replace it.
 */
export function foldSettled<Row>(rows: Row[], settled: (row: Row) => boolean) {
  const folded = rows.filter(settled);
  if (folded.length < 2) return { shown: rows, folded: [] as Row[] };
  return { shown: rows.filter((row) => !folded.includes(row)), folded };
}

/** The fold row of a list (DESIGN 5.6). Its names show only once it is unfolded (#63). */
export function foldView(id: string, count: number): StepView {
  return {
    id,
    label: `설치된 항목 ${count}개`,
    description: '',
    node: 'done',
    meta: '',
    state: '모두 설치됨',
    notes: [],
    hints: [],
    parts: [],
    elevating: false,
  };
}

export function groupsOfRun(catalog: SetupCatalog, run: RunProgress) {
  const ids = new Set(run.items.map((entry) => entry.id));
  return catalog.items.filter((item) => ids.has(item.id)).map((item) => item.group as string);
}

function summaryLine(total: number, done: number) {
  return `${total}개 중 ${done}개 완료`;
}

export function checkSummary(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  openGroups: ReadonlySet<string>,
) {
  const results = resultsById(report);
  // The same set 전체 설치 covers (SPEC 3.2): "완료" only when it has nothing left to install.
  // Before a terminal program is in use, the base items and both terminal programs, as listed.
  const using = installAllGroups(catalog, report, openGroups);
  const chosen = hasPrograms(catalog) && picksCli(catalog, using);
  const counted = (item: SetupItem) =>
    chosen
      ? !isOptional(catalog.groups, item.group) || hasOwnRow(item) || using.has(item.group)
      : isListed(catalog, item.group, openGroups);
  const items = catalog.items.filter(
    (item) =>
      counted(item) &&
      item.check.kind !== 'window-control' &&
      !isCleanUp(item) &&
      !needsClosedGroup(catalog, item, using),
  );
  const done = items.filter((item) => results.get(item.id)?.status === 'installed').length;
  return summaryLine(items.length, done);
}

/**
 * Whether a group's rows count on the checklist: always, for the base group and the terminals, and
 * for every group of a catalog with nothing to pick.
 */
export function isListed(catalog: SetupCatalog, id: string, openGroups: ReadonlySet<string>) {
  const group = catalog.groups.find((entry) => entry.id === id);
  return !group?.optional || !!group.cli || openGroups.has(id) || !hasPrograms(catalog);
}

export function groupCount(
  catalog: SetupCatalog,
  report: CheckReport | null | undefined,
  group: string,
  picked: ReadonlySet<string> = new Set(),
) {
  const results = resultsById(report);
  const items = groupItems(catalog, group, usingGroups(catalog, report, picked));
  const installed = items.filter((item) => results.get(item.id)?.status === 'installed').length;
  return report ? `${items.length}개 중 ${installed}개 설치됨` : `${items.length}개`;
}

export function runSummary(run: RunProgress) {
  const done = run.items.filter((entry) => entry.status === 'done').length;
  return summaryLine(run.items.length, done);
}

/** How a run that is over went, in one line. */
export function runOutcome(run: RunProgress) {
  const count = (status: RunItemProgress['status']) =>
    run.items.filter((entry) => entry.status === status).length;
  const parts: [number, string][] = [
    [count('done'), '완료'],
    [count('failed'), '실패'],
    [count('skipped'), '건너뜀'],
    [count('needs-user'), '직접 해야 할 일'],
    [count('pending') + count('running'), '시작하지 않음'],
  ];
  return {
    title: `${run.update ? '업데이트' : '설치'} ${run.phase === 'cancelled' ? '취소됨' : '완료'}`,
    detail: line(...parts.filter(([n]) => n > 0).map(([n, name]) => `${name} ${n}개`)),
  };
}

/** The sentence a screen reader hears while a run goes on. */
export function runAnnouncement(catalog: SetupCatalog, run: RunProgress) {
  const name = (entry: RunItemProgress) =>
    catalog.items.find((item) => item.id === entry.id)?.label ?? entry.id;
  const what = run.update ? '업데이트' : '설치';
  if (run.cancelling) return '취소하는 중입니다.';
  const failed = run.items.find((entry) => entry.status === 'failed');
  if (failed) return `${name(failed)} ${what}에 실패했습니다. ${runFailure(failed)}`;
  const running = run.items.find((entry) => entry.status === 'running');
  if (!running) return runSummary(run);
  const item = catalog.items.find((entry) => entry.id === running.id);
  return `${name(running)} ${what}하는 중. ${item?.mayElevate ? ELEVATION_NOTE : ''}`.trim();
}

/** A failure's sentence: the page's own Korean for a known code, never a bare code. */
export function failureMessage(error: unknown, known: Record<string, string>) {
  if (!(error instanceof Error)) return REQUEST_FAILED_MESSAGE;
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code === 'string' && !(code in known)) return REQUEST_FAILED_MESSAGE;
  return error.message || REQUEST_FAILED_MESSAGE;
}

// The page trusts the shape of src/core/setup/types.ts, but an answer that is not that shape at all
// must end in the error state, not in a crash inside a render.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function parseOverview(value: unknown): SetupOverview {
  const catalog = isRecord(value) ? value.catalog : undefined;
  if (!isRecord(catalog) || !Array.isArray(catalog.items) || !Array.isArray(catalog.groups))
    throw new Error(REQUEST_FAILED_MESSAGE);
  return value as unknown as SetupOverview;
}
export function parseReport(value: unknown): CheckReport {
  if (!isRecord(value) || !Array.isArray(value.results)) throw new Error(REQUEST_FAILED_MESSAGE);
  return value as unknown as CheckReport;
}
/** Anything unexpected is no news: a lookup never shows an error (SPEC 3.13). */
export function parseUpdates(value: unknown): UpdateNews[] {
  const updates = isRecord(value) ? value.updates : undefined;
  return Array.isArray(updates)
    ? updates.filter(
        (news): news is UpdateNews =>
          isRecord(news) &&
          [news.id, news.installed, news.latest].every((v) => typeof v === 'string'),
      )
    : [];
}
export function parseRun(value: unknown): RunProgress | null {
  const run = isRecord(value) ? value.run : undefined;
  if (run === null) return null;
  if (!isRecord(run) || !Array.isArray(run.items)) throw new Error(REQUEST_FAILED_MESSAGE);
  return run as unknown as RunProgress;
}
export function parseLog(value: unknown): string {
  if (!isRecord(value) || typeof value.text !== 'string') throw new Error(REQUEST_FAILED_MESSAGE);
  return value.text;
}
export function autoOpens(value: unknown) {
  const autoOpen = isRecord(value) ? value.autoOpen : undefined;
  return isRecord(autoOpen) && (autoOpen as unknown as AutoOpen).open === true;
}
