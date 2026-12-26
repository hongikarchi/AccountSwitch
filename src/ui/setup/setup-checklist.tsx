import { type ReactNode } from 'react';
import type {
  CheckReport,
  RunProgress,
  SetupItem,
  SetupMode,
  SetupOverview,
  UpdateNews,
} from '../../core/setup/types.ts';
import { api } from '../shared/gateway.ts';
import {
  actionFor,
  canStart,
  cardGroups,
  groupItems,
  hasOwnRow,
  hasPrograms,
  inCatalogOrder,
  installAll,
  installPlan,
  isOnList,
  isOwnRowGroup,
  pluginRow,
  resultsById,
  usingGroups,
  newsById,
  updatable,
  type Confirmation,
} from './setup-logic.ts';
import {
  checkSummary,
  runAnnouncement,
  runOutcome,
  runSummary,
  stepFromCheck,
  stepFromGroup,
  stepFromRun,
  foldSettled,
  foldView,
  isSettled,
} from './setup-sentences.ts';
import { ConfirmPanel, GroupLabel, StepRow, SummaryBar } from './setup-stepper.tsx';
import { IconButton } from '../shared/icon.tsx';
import { HookSwitches } from './hook-switches.tsx';
import { PageHead, SetupScreen } from './setup-screens.tsx';

interface ChecklistProps {
  overview: SetupOverview;
  report: CheckReport | null;
  updates: UpdateNews[];
  mode: SetupMode | null;
  run: RunProgress | null;
  lastRun: RunProgress | null;
  checking: boolean;
  busy: boolean;
  actionError: string;
  checkError: string;
  connectionLost: number;
  confirming: { items: string[]; mode: SetupMode; entries: Confirmation[] } | null;
  openGroups: ReadonlySet<string>;
  folds: ReadonlySet<string>;
  setFolds: (next: ReadonlySet<string>) => void;
  unfolded: ReadonlySet<string>;
  setUnfolded: (next: ReadonlySet<string>) => void;
  logButton: ReactNode;
  logPanel: ReactNode;
  act: (send: () => Promise<unknown>) => Promise<void>;
  runCheck: (record?: boolean, again?: boolean) => Promise<void>;
  choose: (mode: SetupMode) => void;
  backToFirst: () => void;
  requestRun: (items: string[], mode: SetupMode) => void;
  startRun: (
    items: string[],
    mode: SetupMode,
    confirmed?: Confirmation[],
    update?: boolean,
  ) => Promise<void>;
  setConfirming: (next: null) => void;
}

/**
 * The checklist of both modes and, on the same rows, the run. A plain function that SetupTab calls,
 * not a component: as one it would be mounted anew when the tab moves between it and the other
 * screens, and its scroll area with it. So it uses no hooks; what it needs of the tab is handed in.
 */
export function checklist({
  overview,
  report,
  updates,
  mode,
  run,
  lastRun,
  checking,
  busy,
  actionError,
  checkError,
  connectionLost,
  confirming,
  openGroups,
  folds,
  setFolds,
  unfolded,
  setUnfolded,
  logButton,
  logPanel,
  act,
  runCheck,
  choose,
  backToFirst,
  requestRun,
  startRun,
  setConfirming,
}: ChecklistProps) {
  const { catalog } = overview;
  const results = resultsById(report);
  const news = newsById(report, updates);
  const toUpdate = updatable(catalog, news);
  const what = run?.update ? '업데이트' : '설치';
  const lastItems = new Map((lastRun?.items ?? []).map((entry) => [entry.id, entry]));
  // A catalog with nothing to pick: 점검만, no 처음으로, and the panel is the screen (SPEC 3.11).
  const picks = hasPrograms(catalog);
  const auto = mode === 'auto' && picks;
  const listMode = auto ? 'auto' : 'check';
  const outcome = lastRun ? runOutcome(lastRun) : undefined;
  // 전체 설치 (SPEC 3.2): the recommended list of the groups in use, or the cards when none is.
  const everything = installAll(catalog, report, openGroups);
  const startable = everything.needsChoice || canStart(catalog, everything.items);
  // A run in progress shows on these rows (SPEC 3.2): its items take their run state in place.
  const inRun = new Map((run?.items ?? []).map((entry) => [entry.id, entry]));
  const waiting = run?.phase === 'waiting';
  const runActions = (id: string) =>
    run && waiting && !run.cancelling && inRun.get(id)?.status === 'failed' ? (
      <>
        <button
          type="button"
          disabled={busy}
          onClick={() => void act(() => api('/setup/run/retry', 'POST', { item: id }))}
        >
          다시 시도
        </button>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => void act(() => api('/setup/run/skip', 'POST', { item: id }))}
        >
          건너뛰기
        </button>
        {logButton}
      </>
    ) : undefined;
  /**
   * One item's row. `nested`: it sits inside an unfolded row, so its description shows. Its 설치
   * runs it at once with the dependencies it misses (SPEC 3.2); AI 작업 설정 is such a row too,
   * and that one press is all it takes (SPEC 3.11).
   */
  const row = (item: SetupItem, nested = false) => {
    const progress = inRun.get(item.id);
    if (progress)
      return (
        <StepRow
          key={item.id}
          view={stepFromRun(item, progress, run?.update)}
          describe={nested}
          actions={runActions(item.id)}
        />
      );
    const result = results.get(item.id);
    const action = actionFor(item, result, listMode);
    const canInstall = action.kind === 'install' || action.kind === 'clean-up';
    const plan = canInstall ? installPlan(catalog, report, [item.id]) : undefined;
    const last = lastItems.get(item.id);
    const fresh = news.get(item.id);
    const view = stepFromCheck(catalog, item, result, {
      mode: listMode,
      ...(plan ? { plan } : {}),
      ...(last ? { lastRun: last, updated: lastRun?.update } : {}),
      ...(fresh ? { news: fresh } : {}),
    });
    const verb =
      action.kind === 'clean-up'
        ? item.check.kind === 'window-control'
          ? '제거'
          : '정리'
        : '설치';
    const control = plan ? (
      <button
        type="button"
        aria-label={`${item.label} ${verb}`}
        disabled={busy || checking || !!run || plan.blockedBy.length > 0}
        onClick={() => requestRun(plan.items, listMode)}
      >
        {verb}
      </button>
    ) : fresh?.ours ? (
      <button
        type="button"
        aria-label={`${item.label} 업데이트`}
        disabled={busy || checking || !!run}
        onClick={() => void startRun([item.id], listMode, [], true)}
      >
        업데이트
      </button>
    ) : undefined;
    return (
      <StepRow key={item.id} view={view} describe={nested} control={control}>
        {hasOwnRow(item) ? <HookSwitches disabled={busy || !!run} /> : null}
      </StepRow>
    );
  };
  const nestedRow = (item: SetupItem) => row(item, true);

  // A group whose items run from their own rows lists them after the programs (SPEC 3.11).
  const ownRows = catalog.items.filter((item) => isOwnRowGroup(catalog, item.group));
  const listed = catalog.items.filter((item) => {
    const group = catalog.groups.find((entry) => entry.id === item.group);
    return (
      (!group?.optional || group.cli) &&
      !ownRows.includes(item) &&
      isOnList(item, results.get(item.id), inRun.has(item.id) || lastItems.has(item.id))
    );
  });
  const programs = cardGroups(catalog).filter((group) => !group.cli);
  const lastByItem = new Map((lastRun?.items ?? []).map((entry) => [entry.id, entry]));

  // Rows with nothing left to say fold into one row per list (SPEC 3.2, #35). Rows of the run
  // and of the last run stay where they are, so a run never moves a row.
  const itemSettled = (item: SetupItem) =>
    !inRun.has(item.id) &&
    !lastItems.has(item.id) &&
    !hasOwnRow(item) &&
    !news.has(item.id) &&
    isSettled(stepFromCheck(catalog, item, results.get(item.id), { mode: listMode }));
  const groupStep = (group: (typeof programs)[number]) =>
    stepFromGroup(catalog, group, report, lastByItem, listMode, openGroups, news);
  const groupSettled = (group: (typeof programs)[number]) => {
    const plugin = pluginRow(catalog, group.id);
    if (plugin) return itemSettled(plugin);
    const step = groupStep(group);
    return (
      !step.attention &&
      !step.install.length &&
      step.items.every((item) => !inRun.has(item.id) && !lastItems.has(item.id)) &&
      isSettled(step.view)
    );
  };
  const foldRow = (id: string, rows: ReactNode[]) => {
    const open = folds.has(id);
    return (
      <StepRow
        key={id}
        view={foldView(id, rows.length)}
        fold={{
          open,
          toggle: () => {
            const next = new Set(folds);
            if (open) next.delete(id);
            else next.add(id);
            setFolds(next);
          },
        }}
      >
        {open ? <ol className="step-list step-sublist">{rows}</ol> : null}
      </StepRow>
    );
  };
  const programRow = (group: (typeof programs)[number], nested = false) => {
    const plugin = pluginRow(catalog, group.id);
    if (plugin) return row(plugin, nested);
    const step = groupStep(group);
    // Its items in the run: unfolded, and the row's own node follows them.
    const runs = step.items
      .map((item) => inRun.get(item.id)?.status)
      .filter((status) => status !== undefined);
    const view = !runs.length
      ? step.view
      : runs.includes('failed')
        ? { ...step.view, node: 'failed' as const }
        : runs.some((status) => status === 'running' || status === 'pending')
          ? { ...step.view, node: 'running' as const, meta: `${what} 중` }
          : step.view;
    const open = step.attention || unfolded.has(group.id) || runs.length > 0;
    return (
      <StepRow
        key={group.id}
        view={view}
        describe={open || nested}
        control={
          step.install.length ? (
            <button
              type="button"
              aria-label={`${group.label} 설치`}
              disabled={busy || checking || !!run}
              onClick={() => requestRun(step.install, listMode)}
            >
              설치
            </button>
          ) : undefined
        }
        fold={
          step.attention || runs.length
            ? undefined
            : {
                open,
                toggle: () => {
                  const next = new Set(unfolded);
                  if (open) next.delete(group.id);
                  else next.add(group.id);
                  setUnfolded(next);
                },
              }
        }
      >
        {open ? (
          <ol className="step-list step-sublist">
            {groupItems(catalog, group.id, usingGroups(catalog, report, openGroups)).map(nestedRow)}
          </ol>
        ) : null}
      </StepRow>
    );
  };
  const baseFold = foldSettled(listed, itemSettled);
  const programFold = foldSettled(programs, groupSettled);

  const foot = run ? (
    <SummaryBar
      line={runSummary(run)}
      detail={
        run.cancelling
          ? '취소하는 중입니다. 지금 하던 작업이 끝나면 멈춥니다.'
          : connectionLost
            ? '연결이 끊겼습니다. 다시 연결하는 중입니다.'
            : undefined
      }
      error={actionError}
    >
      {logButton}
      <button
        type="button"
        disabled={busy || run.cancelling}
        onClick={() => void act(() => api('/setup/cancel', 'POST', {}))}
      >
        {run.cancelling ? '취소 중…' : '취소'}
      </button>
    </SummaryBar>
  ) : (
    <SummaryBar
      line={checking && !report ? '확인 중…' : checkSummary(catalog, report, openGroups)}
      checking={checking}
      error={actionError || checkError}
    >
      {lastRun ? logButton : null}
      <IconButton
        name="refresh"
        label="다시 확인"
        busy={checking}
        disabled={checking}
        onClick={() => void runCheck(false, true)}
      />
      {/* Two or more: with one, its row's own button is enough (SPEC 3.13). */}
      {toUpdate.length > 1 ? (
        <button
          type="button"
          disabled={busy || checking || !!confirming}
          onClick={() => void startRun(toUpdate, listMode, [], true)}
        >
          모두 업데이트
        </button>
      ) : null}
      {/* SPEC 3.2: one run of everything missing on the checklist. */}
      {picks ? (
        <button
          type="button"
          className="primary-button"
          disabled={!report || !startable || busy || checking || !!confirming}
          onClick={() =>
            everything.needsChoice
              ? choose('auto')
              : requestRun(inCatalogOrder(catalog, everything.items), listMode)
          }
        >
          전체 설치
        </button>
      ) : null}
    </SummaryBar>
  );

  return (
    <SetupScreen foot={foot}>
      <PageHead
        title={
          run
            ? waiting
              ? `${what} 멈춤`
              : `${what} 중`
            : (outcome?.title ?? (auto ? '필요한 것 설치' : '점검 결과'))
        }
        detail={run ? (waiting ? undefined : `다른 탭을 봐도 ${what} 계속`) : outcome?.detail}
        {...(run || !picks ? {} : { back: backToFirst })}
      />
      {run ? (
        <p className="sr-only" aria-live="polite">
          {runAnnouncement(catalog, run)}
        </p>
      ) : null}
      <div className="stepper" {...(run ? { 'data-live': 'true' } : {})}>
        {listed.length ? (
          <section className="step-section">
            <GroupLabel
              label={catalog.groups.find((group) => !group.optional)?.label ?? ''}
              count={listed.length}
            />
            <ol className="step-list">
              {baseFold.shown.map((item) => row(item))}
              {baseFold.folded.length
                ? foldRow('installed-base', baseFold.folded.map(nestedRow))
                : null}
            </ol>
          </section>
        ) : null}
        {programs.length || ownRows.length ? (
          <section className="step-section">
            <GroupLabel
              label={picks ? '필요하면 더 고르세요' : '필요하면 고르세요'}
              count={programs.length + ownRows.length}
            />
            <ol className="step-list">
              {programFold.shown.map((group) => programRow(group))}
              {ownRows.map((item) => row(item))}
              {programFold.folded.length
                ? foldRow(
                    'installed-programs',
                    programFold.folded.map((group) => programRow(group, true)),
                  )
                : null}
            </ol>
          </section>
        ) : null}
      </div>
      {confirming && !run ? (
        <ConfirmPanel
          entries={confirming.entries}
          busy={busy}
          confirm={() => void startRun(confirming.items, confirming.mode, confirming.entries)}
          cancel={() => setConfirming(null)}
        />
      ) : null}
      {logPanel}
    </SetupScreen>
  );
}
