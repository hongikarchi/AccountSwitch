import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { DomainError } from '../errors.ts';
import { nodeThere } from './ai-settings-pc.ts';
import { realCheckDeps, refreshEnginePath, refreshMacPath, type CheckDeps } from './check-deps.ts';
import { checkInOwnProcess } from './check-process.ts';
import { stuckClaudeUpdate } from './claude-update.ts';
import { hooksOn, NEWS_CLAUDE, setHooks } from './hook-switch.ts';
import {
  buildInstallDeps,
  realInstallFiles,
  STOP_GRACE_MS,
  type InstallOverrides,
} from './install-deps.ts';
import { fetchBytes } from './install-download.ts';
import { readLogTail, SetupLog } from './install-log.ts';
import { catalog, catalogFor } from './manifest.ts';
import { LOW_USAGE_NOTICE, QUESTION_NEWS, type OwnHooks } from './own-hooks.ts';
import { runChecks } from './run-checks.ts';
import { setRunMarker } from './run-marker.ts';
import { SetupRunner } from './runner.ts';
import { readSetupState, recordCheck, shouldAutoOpen } from './state.ts';
import type { CheckReport, RunProgress, RunRequest, SetupOverview, UpdateNews } from './types.ts';
import { UpdateFinder, type Known } from './updates.ts';
import { isNewer } from './versions.ts';

// What /api/v1/setup answers from. Nothing here starts a program until a route asks.

/** After the grace period, how long a closing engine still waits for the run to end (SPEC 3.4). */
const CLOSE_MARGIN_MS = 2000;
/** Per lookup of a newest version (SPEC 3.13). */
const LOOKUP_MS = 5000;
export const CLOSE_WAIT_MS = STOP_GRACE_MS + CLOSE_MARGIN_MS;

/**
 * After a run the engine is idle, and an idle V8 keeps what the run left (SPEC 3.4, ADR-054). Only
 * this kind of collection also gives the emptied pages back to the system.
 */
function giveMemoryBack() {
  setFlagsFromString('--expose-gc');
  runInNewContext('gc')({ type: 'major', execution: 'sync', flavor: 'last-resort' });
}

/** What the Rust engine keeps from one setup process to the next (ADR-059). */
export interface SetupMemory {
  last: CheckReport | null;
  unconfirmed: string[];
  newest: [string, Known][];
}

export class SetupService {
  private deps: CheckDeps;
  private directory: string;
  private installOverrides: InstallOverrides;
  private checkProgram: string[] | undefined;
  private installer: SetupRunner | undefined;
  private last: CheckReport | null = null;
  private running: Promise<CheckReport> | undefined;
  /** Settled once the process of every check is gone (SPEC 3.4). */
  private checkEnded: Promise<void> | undefined;
  private pathReady: Promise<unknown> | undefined;
  private closing = false;
  private finder = new UpdateFinder();
  /** The runner's (SPEC 3.4). */
  private unconfirmed = new Set<string>();
  /** Aborted when the engine closes: stops the lookups and the process of a check. */
  private stopping = new AbortController();

  /** `checkProgram` runs a check in a process of its own; without it, it runs in this one. */
  constructor(
    directory: string,
    exclusive: CheckDeps['exclusive'],
    overrides: Partial<CheckDeps> = {},
    installOverrides: InstallOverrides = {},
    checkProgram?: string[],
  ) {
    this.directory = directory;
    this.deps = realCheckDeps({ exclusive, dataDirectory: directory, ...overrides });
    this.installOverrides = installOverrides;
    this.checkProgram = checkProgram;
    // SPEC 3.12: from the start, so the account features find a `codex` that asks for `node`.
    if (this.deps.platform === 'darwin') refreshMacPath(this.deps);
    // One service per engine, and a second engine attaches before it gets here: a marker found now
    // was left by an engine that went down during a run.
    try {
      setRunMarker(directory, false);
    } catch {
      // It only costs one question when quitting.
    }
  }

  /** Made when the first run starts, so asking about runs can never reach anything real. */
  private runner() {
    return (this.installer ??= new SetupRunner(
      buildInstallDeps(this.deps, this.directory, this.installOverrides),
      this.unconfirmed,
    ));
  }

  memory(): SetupMemory {
    return {
      last: this.last,
      unconfirmed: [...this.unconfirmed],
      newest: [...this.finder.known],
    };
  }

  /** Goes on where an earlier process of the same engine ended; a first one gets nothing. */
  remember({ last = null, unconfirmed = [], newest = [] }: Partial<SetupMemory>) {
    this.last = last;
    for (const id of unconfirmed) this.unconfirmed.add(id);
    for (const [key, known] of newest) this.finder.known.set(key, known);
  }

  startRun(request: RunRequest): RunProgress {
    if (this.closing) throw new DomainError('SETUP_RUN_ACTIVE');
    const runner = this.runner();
    const run = runner.start(request);
    void runner.settled().then(giveMemoryBack);
    return run;
  }

  runProgress() {
    return this.installer?.progress() ?? null;
  }

  /**
   * SPEC 3.10: no Claude Code resolves only because an update stopped midway, so the 계정 tab
   * offers 고치기.
   */
  claudeUpdateStuck() {
    const { deps } = this;
    return (
      deps.platform === 'win32' &&
      !deps.executable('claude-cli') &&
      !!stuckClaudeUpdate(deps.home, deps)
    );
  }

  /** The existing runner; before the first run there is nothing to skip, retry or cancel. */
  private existing(id: string) {
    if (this.installer) return this.installer;
    if (!catalog.items.some((item) => item.id === id)) throw new DomainError('INVALID_INPUT');
    throw new DomainError('SETUP_RUN_NOT_WAITING');
  }

  skipItem(id: string): RunProgress {
    return this.existing(id).skip(id);
  }

  retryItem(id: string): RunProgress {
    return this.existing(id).retry(id);
  }

  cancelRun(): RunProgress {
    if (!this.installer) throw new DomainError('SETUP_RUN_NOT_ACTIVE');
    return this.installer.cancel();
  }

  /** Today's log; there may be one from before this engine started. */
  log() {
    const { files = realInstallFiles, now } = this.installOverrides;
    return readLogTail(files, this.directory, now?.() ?? new Date());
  }

  private hookDeps() {
    const { files = realInstallFiles, now = () => new Date() } = this.installOverrides;
    const { platform, home, listFolders } = this.deps;
    return { files, now, platform, home, listFolders, directory: this.directory };
  }
  private setHooks(ours: OwnHooks, on: boolean) {
    // A run may be writing the same files.
    if (this.closing || this.installer?.active()) throw new DomainError('SETUP_RUN_ACTIVE');
    setHooks(this.hookDeps(), ours, on);
    return { on: hooksOn(this.hookDeps(), ours) };
  }

  /** The switch for waiting questions (SPEC 3.11), as the file has it. */
  questionNews() {
    return { on: hooksOn(this.hookDeps(), QUESTION_NEWS) };
  }

  async setQuestionNews(on: boolean) {
    if (on) {
      const claude = catalogFor(this.deps.platform).items.filter((item) => item.id === 'claude');
      const [found] = (await runChecks(this.deps, claude)).results;
      if (!found?.foundVersion || isNewer(NEWS_CLAUDE, found.foundVersion))
        throw new DomainError('QUESTION_NEWS_CLAUDE_OLD');
    }
    return this.setHooks(QUESTION_NEWS, on);
  }

  /** The switch for the notice about a short account (SPEC 3.11), as the file has it. */
  lowUsageNotice() {
    return { on: hooksOn(this.hookDeps(), LOW_USAGE_NOTICE) };
  }

  setLowUsageNotice(on: boolean) {
    if (on && !nodeThere(this.deps)) throw new DomainError('HOOKS_NODE_MISSING');
    return this.setHooks(LOW_USAGE_NOTICE, on);
  }

  /** The engine is closing: a check's process goes with it, and a run is stopped gently. */
  async close() {
    this.closing = true;
    this.stopping.abort();
    await Promise.all([this.checkEnded, this.closeRun()]);
  }

  /** Waits for the run no longer than SPEC 3.4 allows. */
  private async closeRun() {
    if (!this.installer) return;
    this.installer.stop();
    const grace = this.installOverrides.stopGraceMs ?? STOP_GRACE_MS;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, grace + CLOSE_MARGIN_MS);
    });
    await Promise.race([this.installer.settled(), late]);
    clearTimeout(timer);
    // A run still not over is cut off with the engine.
    try {
      setRunMarker(this.directory, false);
    } catch {
      // The next engine removes it.
    }
  }

  async overview(): Promise<SetupOverview> {
    const { platform } = this.deps;
    // macOS has the 설치 tab with the items of its own catalog (SPEC 3.11).
    const supported = platform === 'win32' || platform === 'darwin';
    // Once per engine, so the auto-open rule does not trust a PATH from before an install.
    if (platform === 'win32') await (this.pathReady ??= refreshEnginePath(this.deps));
    const { file, state } = readSetupState(this.directory);
    return {
      platform,
      supported,
      catalog: catalogFor(platform),
      lastCheck: this.last,
      state,
      stateFile: file,
      runActive: this.installer?.active() ?? false,
      autoOpen: shouldAutoOpen({
        platform,
        stateFileExists: file !== 'missing',
        claudeInstalled: !!this.deps.executable('claude-cli'),
      }),
    };
  }

  private runCheck() {
    if (!this.checkProgram) return runChecks(this.deps);
    const { report, ended } = checkInOwnProcess(this.checkProgram, this.deps, this.stopping.signal);
    const before = this.checkEnded;
    this.checkEnded = ended.then(() => before);
    return report;
  }

  /**
   * Run every check; a second request while one runs gets the same answer. `record`: the user chose
   * 점검만, so the results go to setup-state.json. Only then does a check write anything, and only
   * that file, in AccountSwitch's own data folder.
   */
  async check({ record = false }: { record?: boolean } = {}) {
    this.running ??= this.runCheck().finally(() => {
      this.running = undefined;
    });
    const report = await this.running;
    this.keepCheck(report, record);
    return report;
  }

  /** Also one that the Rust engine did, which lets nobody else write the file (ADR-061). */
  keepCheck(report: CheckReport, record: boolean) {
    this.last = report;
    if (record && report.supported) recordCheck(this.directory, report);
  }

  /**
   * Installed programs of the last check with a newer version (SPEC 3.13). Never part of a check, and
   * never an error: a lookup that fails shows nothing.
   */
  async updates({ fresh = false }: { fresh?: boolean } = {}): Promise<UpdateNews[]> {
    const report = this.last;
    if (!report?.supported) return [];
    const {
      files,
      fetch: fetcher,
      now,
    } = buildInstallDeps(this.deps, this.directory, this.installOverrides);
    const log = new SetupLog(files, this.directory, now);
    return this.finder.find(catalogFor(this.deps.platform).items, report, this.deps, {
      read: (url) =>
        fetchBytes(url, { fetcher, cancel: this.stopping.signal, timeoutMs: LOOKUP_MS }),
      now: () => now().getTime(),
      fresh,
      failed: (id, error) =>
        log.line(
          `${id}: 새 버전 확인 실패 (${(error as { reason?: string }).reason ?? 'LATEST_UNKNOWN'})`,
        ),
    });
  }
}
