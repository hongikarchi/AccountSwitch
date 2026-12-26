import type {
  CheckReport,
  CheckResult,
  RunProgress,
  RunRequest,
  SetupCatalog,
  SetupGroup,
  SetupItem,
  SetupMode,
  UpdateNews,
} from '../../core/setup/types.ts';

// The rules of the 설치 tab with no React in them, so they can be tested without a page: what gets
// checked, what may be installed. Everything is derived from the catalog; no item id is named here
// (SPEC 3.3). What the tab says is in setup-sentences.ts, which reads these rules and never the
// other way round.

type InstallAction =
  | { kind: 'none' }
  | { kind: 'manual'; message: string; url?: string }
  /** `warning`: shown and confirmed first, because another version was found. */
  | { kind: 'install'; warning?: string }
  /** Removal is confirmed, then sent in `replace`. */
  | { kind: 'clean-up' };

export function isRunActive(run: RunProgress | null | undefined): run is RunProgress {
  return run?.phase === 'running' || run?.phase === 'waiting';
}

export function manualStep(item: SetupItem) {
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

export const isOptional = (groups: SetupGroup[], id: string) =>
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
export const isCleanUp = (item: SetupItem) =>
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

/** The cards ticked when the program screen opens (SPEC 3.2): only groups that say so. */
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

/** Whether something this item depends on sits in an optional group that is not picked. */
export function needsClosedGroup(
  catalog: SetupCatalog,
  item: SetupItem,
  openGroups: ReadonlySet<string>,
) {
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

export interface InstallPlan {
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
export function installAllGroups(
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

export function runRequest(
  items: string[],
  mode: SetupMode,
  confirmations: Confirmation[],
  update = false,
): RunRequest {
  const replace = confirmations.filter((entry) => entry.replace).map((entry) => entry.id);
  return { items, mode, ...(replace.length ? { replace } : {}), ...(update ? { update } : {}) };
}

export function labels(catalog: SetupCatalog, ids: string[]) {
  return ids.map((id) => catalog.items.find((item) => item.id === id)?.label ?? id);
}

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

export function groupsOfRun(catalog: SetupCatalog, run: RunProgress) {
  const ids = new Set(run.items.map((entry) => entry.id));
  return catalog.items.filter((item) => ids.has(item.id)).map((item) => item.group as string);
}

/**
 * Whether a group's rows count on the checklist: always, for the base group and the terminals, and
 * for every group of a catalog with nothing to pick.
 */
export function isListed(catalog: SetupCatalog, id: string, openGroups: ReadonlySet<string>) {
  const group = catalog.groups.find((entry) => entry.id === id);
  return !group?.optional || !!group.cli || openGroups.has(id) || !hasPrograms(catalog);
}
