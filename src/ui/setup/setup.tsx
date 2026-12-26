import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  CheckReport,
  RunProgress,
  SetupMode,
  SetupOverview,
  UpdateNews,
} from '../../core/setup/types.ts';
import { api, errors } from '../shared/gateway.ts';
import {
  canStart,
  groupsOfRun,
  hasPrograms,
  inCatalogOrder,
  initialPicks,
  isRunActive,
  missingItems,
  picksCli,
  runRequest,
  usingGroups,
  type Confirmation,
} from './setup-logic.ts';
import { confirmationsFor } from './setup-sentences.ts';
import { parseLog, parseOverview, parseReport, parseUpdates } from './setup-answers.ts';
import { LogPanel, WarningDialog } from './setup-stepper.tsx';
import { EmptyState } from '../shared/empty-state.tsx';
import { failureMessage, parseRun } from '../shared/engine-answers.ts';
import { checklist } from './setup-checklist.tsx';
import { FirstScreen, ProgramScreen, SetupScreen } from './setup-screens.tsx';
import './setup.css';

// The 설치 tab (SPEC 3): the first screen, the program screen, and the checklist of the two modes,
// which shows a run on its rows. The server owns a run, so this page only ever draws what it
// answers, and comes back to the same place after a reload. Nothing starts a run but the buttons
// that call `startRun`. With a catalog that has nothing to pick (none today), the tab is only the
// checklist, in 점검만 (DESIGN 5.6).

const POLL_MS = 1000;
const message = (error: unknown) => failureMessage(error, errors);

async function fetchRun() {
  return parseRun(await api('/setup/run'));
}

export function SetupTab({ active }: { active: boolean }) {
  const [overview, setOverview] = useState<SetupOverview>();
  const [loadError, setLoadError] = useState('');
  const [mode, setMode] = useState<SetupMode | null>(null);
  const [report, setReport] = useState<CheckReport | null>(null);
  const [updates, setUpdates] = useState<UpdateNews[]>([]);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [run, setRun] = useState<RunProgress | null>(null);
  const [lastRun, setLastRun] = useState<RunProgress | null>(null);
  const [connectionLost, setConnectionLost] = useState(0);
  // Auto mode's program screen, until 다음 is pressed.
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [warning, setWarning] = useState(false);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  // The "설치된 항목 N개" rows the user unfolded, by list (SPEC 3.2, #35).
  const [folds, setFolds] = useState<ReadonlySet<string>>(new Set());
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<{
    items: string[];
    mode: SetupMode;
    entries: Confirmation[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [log, setLog] = useState<{ text?: string; error: string } | null>(null);

  // Read by callbacks that outlive a render: the group choice, the answer being waited for, and
  // whether a run is being followed.
  const groups = useRef(openGroups);
  const checkSeq = useRef(0);
  const following = useRef(false);
  const overviewRef = useRef(overview);
  overviewRef.current = overview;
  const root = useRef<HTMLDivElement>(null);
  // Moves the keyboard to the new screen's title, only after the user's own press.
  const focusTitle = useRef(false);

  const chooseGroups = (next: ReadonlySet<string>) => {
    groups.current = next;
    setOpenGroups(next);
  };

  /** `again`: the user asked to look again, at newer versions too (SPEC 3.13). */
  const runCheck = useCallback(async (record = false, again = false) => {
    const seq = ++checkSeq.current;
    setChecking(true);
    setCheckError('');
    try {
      const next = parseReport(await api('/setup/check', 'POST', record ? { record } : undefined));
      if (seq !== checkSeq.current) return;
      setReport(next);
      // After the rows are there, so the check is no slower; a lookup that fails shows nothing.
      void api(`/setup/updates${again ? '?fresh=1' : ''}`).then(
        (answer) => {
          if (seq === checkSeq.current) setUpdates(parseUpdates(answer));
        },
        () => {
          if (seq === checkSeq.current) setUpdates([]);
        },
      );
    } catch (error) {
      if (seq === checkSeq.current) setCheckError(message(error));
    } finally {
      if (seq === checkSeq.current) setChecking(false);
    }
  }, []);

  /** A run the server has ended, or forgotten: show the result of what is on the PC now. */
  const finishRun = useCallback(
    (ended: RunProgress | null, known = overviewRef.current) => {
      following.current = false;
      setPicking(false);
      setRun(null);
      setLastRun(ended);
      setConfirming(null);
      // The run may have changed the versions; the check it starts now looks again.
      setUpdates([]);
      if (ended && known) {
        const next = new Set(groups.current);
        for (const group of groupsOfRun(known.catalog, ended)) next.add(group);
        groups.current = next;
        setOpenGroups(next);
      }
      if (ended) setMode(ended.mode);
      else setMode((current) => current ?? 'check');
      void runCheck();
    },
    [runCheck],
  );

  const applyRun = useCallback(
    (next: RunProgress | null, wasStarted = false) => {
      setConnectionLost(0);
      if (isRunActive(next)) {
        following.current = true;
        setRun(next);
      } else if (following.current || wasStarted) {
        finishRun(next);
      }
    },
    [finishRun],
  );

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const next = parseOverview(await api('/setup'));
      overviewRef.current = next;
      setOverview(next);
      if (!next.supported) return;
      const current = await fetchRun().catch(() => null);
      if (isRunActive(current)) {
        applyRun(current);
        chooseGroups(new Set(groupsOfRun(next.catalog, current)));
        // The run shows on the checklist, whose other rows need the PC's state (read only).
        setMode(current.mode);
        void runCheck();
      } else if (current) {
        finishRun(current, next);
      } else if (next.stateFile === 'ok' && next.state) {
        // SPEC 3.1: after the first time, the tab is the same checklist with current status.
        setMode(next.state.mode);
        void runCheck();
      } else if (!hasPrograms(next.catalog)) {
        // Nothing to pick: straight to the checklist, with no choice to record.
        setMode('check');
        void runCheck();
      }
    } catch (error) {
      setLoadError(message(error));
    }
  }, [applyRun, finishRun, runCheck]);

  // The panel stays mounted while hidden, so nothing runs until the tab is first opened. Coming
  // back to it picks up a run started in another window.
  const opened = useRef(false);
  useEffect(() => {
    if (!active) return;
    if (!opened.current) {
      opened.current = true;
      void load();
    } else if (overviewRef.current?.supported) {
      void fetchRun()
        .then((current) => {
          if (isRunActive(current)) {
            setMode(current.mode);
            applyRun(current);
          }
        })
        .catch(() => {
          /* The polling, if any, says so. */
        });
    }
  }, [active, applyRun, load]);

  // One request at a time, one second apart, only while a run is active (SPEC 3.4).
  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(() => {
      fetchRun().then(
        (next) => applyRun(next),
        () => setConnectionLost((count) => count + 1),
      );
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [run, connectionLost, applyRun]);

  useEffect(() => {
    if (!focusTitle.current) return;
    focusTitle.current = false;
    root.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [mode, run]);

  const choose = (next: SetupMode) => {
    focusTitle.current = true;
    setMode(next);
    setPicking(next === 'auto');
    setPicked(overview ? initialPicks(overview.catalog) : new Set());
    setLastRun(null);
    setActionError('');
    // 점검만 is recorded, or the wizard would reopen on every start of a PC without Claude Code.
    void runCheck(next === 'check');
  };
  const backToFirst = () => {
    focusTitle.current = true;
    checkSeq.current += 1;
    setChecking(false);
    setMode(null);
    setPicking(false);
    setLastRun(null);
    setReport(null);
    setCheckError('');
    setActionError('');
    setConfirming(null);
    setLog(null);
    chooseGroups(new Set());
  };

  /**
   * The one way into a run: after a press, with the items that button names.
   */
  const startRun = async (
    items: string[],
    runMode: SetupMode,
    confirmed: Confirmation[] = [],
    update = false,
  ) => {
    setBusy(true);
    setActionError('');
    setConfirming(null);
    try {
      await api('/setup/run', 'POST', runRequest(items, runMode, confirmed, update));
      focusTitle.current = true;
      setPicking(false);
      setLastRun(null);
      setLog(null);
      setMode(runMode);
      applyRun(await fetchRun(), true);
    } catch (error) {
      // 409: another window started a run first, so this page follows that one.
      const current = await fetchRun().catch(() => null);
      if (isRunActive(current)) {
        setMode(current.mode);
        applyRun(current);
      } else setActionError(message(error));
    } finally {
      setBusy(false);
    }
  };
  /** Asks first when these items change something the user already has. */
  const requestRun = (items: string[], runMode: SetupMode) => {
    const entries = overview ? confirmationsFor(overview.catalog, report, items, runMode) : [];
    if (entries.length) setConfirming({ items, mode: runMode, entries });
    else void startRun(items, runMode);
  };

  /**
   * 다음: the press that installs what the ticked cards and the base group miss. With neither Claude
   * Code nor Codex CLI, ticked or there, it only warns (SPEC 3.2). With nothing to install, the checklist
   * says where things are.
   */
  const startPicked = () => {
    const { catalog } = overview!;
    if (!picksCli(catalog, usingGroups(catalog, report, picked))) return setWarning(true);
    const missing = missingItems(catalog, report, picked);
    chooseGroups(picked);
    const items = inCatalogOrder(catalog, missing);
    const starts = canStart(catalog, missing);
    // A question to answer first has its panel on the checklist.
    if (!starts || confirmationsFor(catalog, report, items, 'auto').length) {
      focusTitle.current = true;
      setPicking(false);
    }
    if (starts) requestRun(items, 'auto');
  };

  const act = async (send: () => Promise<unknown>) => {
    setBusy(true);
    setActionError('');
    try {
      await send();
      applyRun(await fetchRun());
    } catch (error) {
      setActionError(message(error));
    } finally {
      setBusy(false);
    }
  };

  const loadLog = async () => {
    setLog((current) => ({ text: current?.text, error: '' }));
    try {
      setLog({ text: parseLog(await api('/setup/log')), error: '' });
    } catch (error) {
      setLog({ error: message(error) });
    }
  };

  const logPanel = log ? (
    <LogPanel
      text={log.text}
      error={log.error}
      reload={() => void loadLog()}
      close={() => setLog(null)}
    />
  ) : null;
  const logButton = (
    <button type="button" className="text-button" onClick={() => void loadLog()}>
      로그 보기
    </button>
  );

  const showChecklist = (known: SetupOverview) =>
    checklist({
      overview: known,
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
    });
  const plain = (screen: ReactNode) => <SetupScreen>{screen}</SetupScreen>;
  const content = () => {
    if (loadError)
      return plain(
        <EmptyState size="large" kind="error" title="설치 화면 열기 실패" detail={loadError}>
          <button type="button" onClick={() => void load()}>
            다시 시도
          </button>
        </EmptyState>,
      );
    if (!overview) return plain(<p className="setup-loading">불러오는 중…</p>);
    if (!overview.supported || report?.supported === false)
      return plain(
        <EmptyState
          size="large"
          kind="install"
          title="이 컴퓨터에서는 쓸 수 없음"
          detail="설치 화면은 Windows와 macOS에서 쓸 수 있습니다. 계정 화면은 그대로 쓸 수 있습니다."
        />,
      );
    const picks = hasPrograms(overview.catalog);
    if (!overview.catalog.items.length)
      return plain(
        <EmptyState
          size="large"
          kind="install"
          title="설치할 항목 없음"
          detail="AccountSwitch를 새 버전으로 바꾼 뒤 다시 확인해 보세요."
        >
          <button type="button" onClick={() => void load()}>
            다시 시도
          </button>
        </EmptyState>,
      );
    if (run) return showChecklist(overview);
    // Without anything to pick, the checklist is the whole tab.
    if (!mode && picks) return plain(<FirstScreen choose={choose} platform={overview.platform} />);
    if (checkError && !report)
      return plain(
        <EmptyState size="large" kind="error" title="점검 실패" detail={checkError}>
          <button
            type="button"
            onClick={() => void runCheck(mode === 'check' && !lastRun && picks)}
          >
            다시 시도
          </button>
        </EmptyState>,
      );
    if (mode === 'auto' && picking)
      return (
        <>
          <ProgramScreen
            overview={overview}
            report={report}
            picked={picked}
            setPicked={setPicked}
            checking={checking}
            busy={busy}
            error={actionError || checkError}
            next={startPicked}
            back={backToFirst}
          />
          {warning ? (
            <WarningDialog
              title="Claude Code나 Codex CLI 중 하나는 고르세요"
              close={() => setWarning(false)}
            />
          ) : null}
        </>
      );
    return showChecklist(overview);
  };

  return (
    <div ref={root} className="setup-tab">
      {content()}
    </div>
  );
}
