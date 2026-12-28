import { DomainError } from '../errors.ts';
import { fetchBytes } from './install-download.ts';
import { stopIfInUse } from './install-in-use.ts';
import { runChecks } from './run-checks.ts';
import {
  CANCELLED_MESSAGE,
  createStepContext,
  ELEVATION_HINT,
  INSTALL_FAILED,
  isRunningHere,
  StepStop,
  type StepContext,
  type StepFailure,
} from './install-context.ts';
import type { InstallDeps } from './install-deps.ts';
import { SetupLog } from './install-log.ts';
import { ensureMacItemOnPath } from './install-mac.ts';
import { executeStep } from './install-steps.ts';
import { ensureItemOnPath } from './install-windows.ts';
import { catalog, catalogFor } from './manifest.ts';
import { setRunMarker } from './run-marker.ts';
import { finishSetupState, recordSetupItem } from './state.ts';
import type {
  CheckResult,
  RunItemProgress,
  RunItemStatus,
  RunProgress,
  RunRequest,
  SetupItem,
  SetupStateItem,
  UpdateSpec,
} from './types.ts';
import { isOurs, newestVersion } from './updates.ts';
import { isNewer, plainVersion } from './versions.ts';

// One install run at a time, in catalog order (SPEC 3.4). Installs start only from `start`, which
// only POST /setup/run calls, and only for the items in the request.

const OTHER_VERSION_KEPT = 'OTHER_VERSION_KEPT';
const CHECK_FAILED = '지금 상태를 확인하지 못했습니다. 다시 시도해 보세요.';
/** Per lookup of a newest version (SPEC 3.13). */
const LOOKUP_MS = 30_000;
const NOT_UPDATED: StepFailure = {
  reason: 'NOT_UPDATED',
  message: '업데이트하지 못했습니다. 로그를 확인해 보세요.',
};
const UPDATE_BROKE: StepFailure = {
  reason: 'UPDATE_BROKE',
  message:
    '업데이트가 끝나지 않아서 프로그램이 실행되지 않습니다. 다시 시도하거나, 건너뛴 뒤 설치를 누르세요.',
};

interface Outcome {
  status: Extract<RunItemStatus, 'done' | 'failed' | 'skipped' | 'needs-user'>;
  message?: string;
  reason?: string;
}

interface Run {
  progress: RunProgress;
  replace: Set<string>;
  cancelRequested: boolean;
  /** Fires at once on a cancel: downloads and a wait for the lock stop here. */
  cancel: AbortController;
  /** Fires when the current command outlasted the grace period. */
  kill: AbortController;
  graceTimer?: NodeJS.Timeout;
  /** The engine is closing; `stop` has done its work. */
  stopping: boolean;
  /** While `waiting`: goes on after a skip, a retry or a cancel. */
  resume?: () => void;
  ended: Promise<void>;
  log: SetupLog;
}

/** Validate a request against the catalog; the routes only check its shape. */
function validated(request: RunRequest, own = catalog) {
  const byId = new Map(own.items.map((item) => [item.id, item]));
  if (!request.items.length || request.items.some((id) => !byId.has(id)))
    throw new DomainError('INVALID_INPUT');
  const replace = request.replace ?? [];
  if (
    request.items.some((id) =>
      ['window-control', 'retired-mcp'].includes(byId.get(id)?.check.kind ?? ''),
    ) &&
    request.items.length !== 1
  )
    throw new DomainError('INVALID_INPUT');
  if (
    replace.some(
      (id) =>
        !request.items.includes(id) ||
        !['shared-mcp', 'retired-mcp', 'window-control'].includes(byId.get(id)?.check.kind ?? ''),
    )
  )
    throw new DomainError('INVALID_INPUT');
  // An update is for what has one, and replaces no connections (SPEC 3.13).
  if (request.update && (replace.length || request.items.some((id) => !byId.get(id)?.update)))
    throw new DomainError('INVALID_INPUT');
  const wanted = new Set(request.items);
  return {
    items: own.items.filter((item) => wanted.has(item.id)),
    replace: new Set(replace),
  };
}

/** SPEC 3.5 step 4 and its macOS counterpart. */
async function ensureOnPathHere(context: StepContext, item: SetupItem) {
  if (context.deps.check.platform === 'darwin') ensureMacItemOnPath(context, item);
  else await ensureItemOnPath(context, item);
}

export class SetupRunner {
  private deps: InstallDeps;
  private run: Run | undefined;
  /** An install ran and the item's own command did not then answer: a file alone won't do (SPEC 3.4). */
  private unconfirmed: Set<string>;

  constructor(deps: InstallDeps, unconfirmed = new Set<string>()) {
    this.deps = deps;
    this.unconfirmed = unconfirmed;
  }

  /** The item as this platform has it: macOS installs the same ids another way (SPEC 3.12). */
  private itemOf(id: string) {
    return catalogFor(this.deps.check.platform).items.find((item) => item.id === id) as SetupItem;
  }

  /** Whether a run's phase is `running` or `waiting` (SPEC 3.4). */
  active() {
    const phase = this.run?.progress.phase;
    return phase === 'running' || phase === 'waiting';
  }

  progress(): RunProgress | null {
    return this.run ? structuredClone(this.run.progress) : null;
  }

  /** Resolves when the current run has ended. For tests and for closing the engine. */
  settled() {
    return this.run?.ended ?? Promise.resolve();
  }

  start(request: RunRequest) {
    const { platform } = this.deps.check;
    // macOS has the items of its own catalog only (SPEC 3.11).
    if (platform !== 'win32' && platform !== 'darwin')
      throw new DomainError('UNSUPPORTED_PLATFORM');
    const { items, replace } = validated(request, catalogFor(platform));
    if (this.active()) throw new DomainError('SETUP_RUN_ACTIVE');
    const run: Run = {
      progress: {
        phase: 'running',
        mode: request.mode,
        ...(request.update ? { update: true } : {}),
        cancelling: false,
        items: items.map((item) => ({ id: item.id, status: 'pending' })),
        startedAt: this.deps.now().toISOString(),
      },
      replace,
      cancelRequested: false,
      cancel: new AbortController(),
      kill: new AbortController(),
      stopping: false,
      ended: Promise.resolve(),
      log: new SetupLog(this.deps.files, this.deps.directory, this.deps.now),
    };
    this.run = run;
    run.log.line(
      `--- ${request.update ? '업데이트' : '설치'} 시작 (${request.mode}): ${items.map((item) => item.id).join(', ')}`,
    );
    this.mark(run, true);
    run.ended = this.drive(run);
    return this.progress() as RunProgress;
  }

  skip(id: string) {
    const { run, item } = this.waitingOn(id);
    item.status = 'skipped';
    item.message = '건너뜀';
    item.finishedAt = this.deps.now().toISOString();
    run.log.line(`${id}: 건너뜀`);
    this.record(run, item);
    this.goOn(run);
    return this.progress() as RunProgress;
  }

  retry(id: string) {
    const { run, item } = this.waitingOn(id);
    run.log.line(`${id}: 다시 시도`);
    run.progress.items[run.progress.items.indexOf(item)] = { id, status: 'pending' };
    this.goOn(run);
    return this.progress() as RunProgress;
  }

  /** Stop after the current command; kill what outlasts the grace period (SPEC 3.4). */
  cancel() {
    const run = this.run;
    if (!run || !this.active()) throw new DomainError('SETUP_RUN_NOT_ACTIVE');
    if (!run.cancelRequested) {
      run.cancelRequested = true;
      run.progress.cancelling = true;
      run.log.line('--- 취소 요청');
      run.cancel.abort();
      run.graceTimer = setTimeout(() => run.kill.abort(), this.deps.cancelGraceMs);
      run.graceTimer.unref?.();
      run.resume?.();
    }
    return this.progress() as RunProgress;
  }

  /**
   * The engine is closing: stop like a cancel, with a grace period that fits before the PC program
   * gives up on the engine (SPEC 3.4). The state file is right from here on, even if the engine goes
   * down before the run ends; the current item's own result replaces this if it ends in time.
   */
  stop() {
    const run = this.run;
    if (!run || !this.active() || run.stopping) return;
    run.stopping = true;
    run.cancelRequested = true;
    run.progress.cancelling = true;
    run.log.line('--- 프로그램을 끝내는 중이라 설치 멈춤');
    run.cancel.abort();
    clearTimeout(run.graceTimer);
    run.graceTimer = setTimeout(() => run.kill.abort(), this.deps.stopGraceMs);
    run.graceTimer.unref?.();
    const at = this.deps.now().toISOString();
    for (const item of run.progress.items)
      if (item.status === 'pending' || item.status === 'running')
        this.write(run, item.id, { status: 'cancelled', at });
    run.resume?.();
  }

  private mark(run: Run, active: boolean) {
    try {
      setRunMarker(this.deps.directory, active);
    } catch (error) {
      run.log.line(`setup-running 쓰기 실패: ${(error as Error).message}`);
    }
  }

  private waitingOn(id: string) {
    const run = this.run;
    const item = run?.progress.items.find((entry) => entry.id === id);
    if (!run || !item) {
      if (!catalog.items.some((entry) => entry.id === id)) throw new DomainError('INVALID_INPUT');
      throw new DomainError('SETUP_RUN_NOT_WAITING');
    }
    if (run.progress.phase !== 'waiting' || item.status !== 'failed')
      throw new DomainError('SETUP_RUN_NOT_WAITING');
    return { run, item };
  }

  private goOn(run: Run) {
    run.progress.phase = 'running';
    run.resume?.();
  }

  private async drive(run: Run) {
    // Starts on a later turn, so `start` answers before the first command.
    await Promise.resolve();
    try {
      for (;;) {
        if (run.cancelRequested) break;
        const item = run.progress.items.find((entry) => entry.status === 'pending');
        if (!item) break;
        await this.runItem(run, item);
        if (item.status === 'failed' && !run.cancelRequested) {
          run.progress.phase = 'waiting';
          await new Promise<void>((resolve) => {
            run.resume = resolve;
          });
          run.resume = undefined;
        }
      }
    } finally {
      this.finish(run);
    }
  }

  private finish(run: Run) {
    clearTimeout(run.graceTimer);
    const at = this.deps.now().toISOString();
    if (run.cancelRequested)
      for (const item of run.progress.items)
        if (item.status === 'pending') {
          item.status = 'skipped';
          item.reason = 'CANCELLED';
          item.message = run.progress.update
            ? '취소해서 업데이트하지 않았습니다.'
            : '취소해서 설치하지 않았습니다.';
        }
    run.progress.phase = run.cancelRequested ? 'cancelled' : 'finished';
    run.progress.cancelling = false;
    run.progress.finishedAt = at;
    run.log.line(`--- ${run.progress.update ? '업데이트' : '설치'} 끝 (${run.progress.phase})`);
    try {
      if (!run.progress.update) finishSetupState(this.deps.directory, run.progress.mode, at);
    } catch (error) {
      run.log.line(`setup-state.json 쓰기 실패: ${(error as Error).message}`);
    }
    this.mark(run, false);
  }

  private record(run: Run, item: RunItemProgress) {
    this.write(run, item.id, {
      status: item.status,
      ...(item.foundVersion ? { version: item.foundVersion } : {}),
      at: item.finishedAt ?? this.deps.now().toISOString(),
    });
  }

  private write(run: Run, id: string, entry: SetupStateItem) {
    // The file is about what is installed (SPEC 3.9, 3.13).
    if (run.progress.update) return;
    try {
      recordSetupItem(this.deps.directory, run.progress.mode, id, entry);
    } catch (error) {
      run.log.line(`setup-state.json 쓰기 실패: ${(error as Error).message}`);
    }
  }

  private async runItem(run: Run, progress: RunItemProgress) {
    const item = this.itemOf(progress.id);
    progress.status = 'running';
    progress.startedAt = this.deps.now().toISOString();
    if (item.mayElevate) progress.message = ELEVATION_HINT;
    run.log.line(`${item.id}: 시작`);
    let outcome: Outcome;
    try {
      outcome = await (run.progress.update
        ? this.updateItem(run, item, progress)
        : this.installItem(run, item, progress));
    } catch (error) {
      if (error instanceof StepStop)
        outcome = { status: error.status, reason: error.reason, message: error.userMessage };
      else {
        run.log.line(`${item.id}: 뜻밖의 오류: ${(error as Error).message}`);
        outcome = { status: 'failed', reason: 'INTERNAL', message: INSTALL_FAILED };
      }
    }
    progress.status = outcome.status;
    if (outcome.message) progress.message = outcome.message;
    else delete progress.message;
    if (outcome.reason) progress.reason = outcome.reason;
    else delete progress.reason;
    progress.finishedAt = this.deps.now().toISOString();
    run.log.line(
      `${item.id}: ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ''}${
        outcome.message ? ` ${outcome.message}` : ''
      }`,
    );
    this.record(run, progress);
  }

  /** The item and whatever it needs that is not in this run; PATH is rebuilt first (SPEC 3.5). */
  private async checkFor(run: Run, item: SetupItem) {
    const inRun = new Set(run.progress.items.map((entry) => entry.id));
    const outside = item.dependsOn.filter((id) => !inRun.has(id)).map((id) => this.itemOf(id));
    const report = await runChecks(this.deps.check, [item, ...outside], {
      requireCommand: this.unconfirmed.has(item.id),
    });
    return {
      result: report.results.find((entry) => entry.id === item.id) as CheckResult,
      outside: report.results.filter((entry) => entry.id !== item.id),
    };
  }

  /** What this item still waits for, as labels. */
  private waitingFor(run: Run, item: SetupItem, outside: CheckResult[]) {
    return item.dependsOn
      .filter((id) => {
        const entry = run.progress.items.find((candidate) => candidate.id === id);
        if (!entry) {
          const status = outside.find((result) => result.id === id)?.status;
          return status !== 'installed' && status !== 'version-mismatch';
        }
        if (entry.status === 'done') return false;
        return !(entry.status === 'skipped' && entry.reason === OTHER_VERSION_KEPT);
      })
      .map((id) => this.itemOf(id).label);
  }

  private contextFor(run: Run, item: SetupItem, precheck: CheckResult) {
    return createStepContext(this.deps, item, precheck, {
      replace: run.replace.has(item.id),
      log: run.log,
      cancelSignal: run.cancel.signal,
      killSignal: run.kill.signal,
      deadline: Date.now() + this.deps.itemTimeoutMs,
    });
  }

  /** SPEC 3.13: the newest version over the one that is there, only while nothing uses it. */
  private async updateItem(run: Run, item: SetupItem, progress: RunItemProgress): Promise<Outcome> {
    const spec = item.update as UpdateSpec;
    const [precheck] = (await runChecks(this.deps.check, [item], { requireCommand: true })).results;
    const before = plainVersion(precheck.foundVersion);
    if (precheck.status !== 'installed' || !before)
      return { status: 'failed', reason: 'CHECK_FAILED', message: CHECK_FAILED };
    progress.foundVersion = before;
    if (!isOurs(item, this.deps.check))
      return {
        status: 'needs-user',
        reason: 'OTHER_INSTALL',
        message: '다른 방법으로 설치되어 있습니다. 설치한 방법으로 업데이트하세요.',
      };
    const context = this.contextFor(run, item, precheck);
    let latest: string;
    try {
      latest = await newestVersion(spec, before, (url) =>
        fetchBytes(url, {
          fetcher: this.deps.fetch,
          cancel: context.cancelSignal,
          timeoutMs: Math.min(context.remainingMs(), LOOKUP_MS),
        }),
      );
    } catch (error) {
      if (error instanceof StepStop) throw error;
      return {
        status: 'failed',
        reason: 'LATEST_UNKNOWN',
        message: '새 버전을 알아보지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 보세요.',
      };
    }
    if (!isNewer(latest, before)) return { status: 'done', message: '이미 최신 버전' };
    run.log.line(`${item.id}: ${before} → ${latest}`);
    await stopIfInUse(context, spec);
    context.beforeInstaller = () => stopIfInUse(context, spec);

    let last = NOT_UPDATED;
    for (const step of spec.steps) {
      if (run.cancelRequested)
        return { status: 'failed', reason: 'CANCELLED', message: CANCELLED_MESSAGE };
      const outcome = await executeStep(context, step);
      const [after] = (await runChecks(this.deps.check, [item], { requireCommand: true })).results;
      const now = plainVersion(after.foundVersion);
      if (after.status === 'installed' && now && isNewer(now, before)) {
        progress.foundVersion = now;
        const done = `업데이트했습니다. 전 버전: ${before}`;
        return { status: 'done', message: [done, outcome.note].filter(Boolean).join(' ') };
      }
      if (outcome.stop) return outcome.stop;
      last = after.status === 'missing' ? UPDATE_BROKE : NOT_UPDATED;
    }
    return { status: 'failed', ...last };
  }

  private async installItem(
    run: Run,
    item: SetupItem,
    progress: RunItemProgress,
  ): Promise<Outcome> {
    const { result: precheck, outside } = await this.checkFor(run, item);
    if (precheck.foundVersion) progress.foundVersion = precheck.foundVersion;
    const context = this.contextFor(run, item, precheck);
    if (item.check.kind === 'window-control' && context.replace) {
      if (precheck.status !== 'installed')
        return { status: 'failed', reason: 'CHECK_FAILED', message: CHECK_FAILED };
      return this.runSteps(run, context, item, progress);
    }
    if (precheck.status === 'installed') {
      this.unconfirmed.delete(item.id);
      await this.fixPath(context, item);
      return { status: 'done', message: '이미 설치됨' };
    }
    const waits = this.waitingFor(run, item, outside);
    if (waits.length)
      return {
        status: 'skipped',
        reason: 'WAITING_FOR',
        message: `${waits.join(', ')}이(가) 먼저 있어야 해서 건너뛰었습니다.`,
      };
    if (precheck.status === 'timeout' || precheck.status === 'error')
      return {
        status: 'failed',
        reason: 'CHECK_FAILED',
        message: precheck.message ?? CHECK_FAILED,
      };
    if (precheck.status === 'version-mismatch') {
      const kept = this.keepExisting(run, item, precheck);
      if (kept) return kept;
    }
    return this.runSteps(run, context, item, progress);
  }

  /** SPEC 3.3: what a user already has stays, unless they asked for this very item. */
  private keepExisting(run: Run, item: SetupItem, precheck: CheckResult): Outcome | undefined {
    if (precheck.projectsFirst)
      return { status: 'needs-user', reason: 'PROJECTS_FIRST', message: precheck.message };
    if (item.check.kind === 'shared-mcp' || item.check.kind === 'retired-mcp')
      return run.replace.has(item.id)
        ? undefined
        : {
            status: 'needs-user',
            reason: 'REPLACE_NOT_CONFIRMED',
            message: `${precheck.message} 지우려면 확인하세요.`,
          };
    if (run.progress.mode !== 'auto') return undefined;
    return {
      status: 'skipped',
      reason: OTHER_VERSION_KEPT,
      message: precheck.foundVersion
        ? `이미 다른 버전(${precheck.foundVersion})이 있어서 그대로 뒀습니다.`
        : '이미 다른 버전이 있어서 그대로 뒀습니다.',
    };
  }

  private async runSteps(
    run: Run,
    context: StepContext,
    item: SetupItem,
    progress: RunItemProgress,
  ): Promise<Outcome> {
    let last: StepFailure = { reason: 'INSTALL_FAILED', message: INSTALL_FAILED };
    for (const step of item.install.steps) {
      if (run.cancelRequested)
        return { status: 'failed', reason: 'CANCELLED', message: CANCELLED_MESSAGE };
      let outcome;
      try {
        outcome = await executeStep(context, step);
      } catch (error) {
        // A step that could not start: its fallback may still work. A decline never gets here.
        if (error instanceof StepStop && error.fallback) {
          run.log.line(`${item.id}: ${error.reason}`);
          last = { reason: error.reason, message: error.userMessage };
          continue;
        }
        throw error;
      }
      if (outcome.ran) {
        const after = (await runChecks(this.deps.check, [item], { requireCommand: true }))
          .results[0];
        if (after.foundVersion) progress.foundVersion = after.foundVersion;
        // What a project leans on was left on purpose: the row says what to do there (SPEC 3.3).
        const left = after.projectsFirst ? after.message : '';
        if (item.check.kind === 'window-control' && context.replace) {
          if (after.status === 'missing')
            return {
              status: 'done',
              message: '빠른 연결을 제거했습니다. 이미 열린 창에는 종료할 때까지 남습니다.',
            };
          return {
            status: 'failed',
            reason: 'CONTROL_REMOVE',
            message: '빠른 연결 제거를 확인하지 못했습니다.',
          };
        }
        // Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
        if (item.check.kind === 'retired-mcp' && after.status === 'version-mismatch')
          return {
            status: 'failed',
            reason: 'MCP_FAILED',
            message: '남은 연결이 있습니다. 다시 정리해 주세요.',
          };
        if (after.status === 'installed' || left) {
          this.unconfirmed.delete(item.id);
          await this.fixPath(context, item);
          const message = [outcome.note, await this.restartNote(context, item), left]
            .filter(Boolean)
            .join(' ');
          return { status: 'done', ...(message ? { message } : {}) };
        }
        this.unconfirmed.add(item.id);
        if (outcome.needsUser) return { status: 'needs-user', ...outcome.needsUser };
        if (outcome.stop) return outcome.stop;
        // Not knowing is no reason to run a second installer on top (SPEC 3.4).
        if (after.status === 'timeout' || after.status === 'error')
          return {
            status: 'failed',
            reason: 'CHECK_FAILED',
            message: after.message ?? CHECK_FAILED,
          };
        last =
          after.status === 'version-mismatch'
            ? {
                reason: 'VERSION_MISMATCH',
                message: `설치했지만 다른 버전${after.foundVersion ? `(${after.foundVersion})` : ''}이 먼저 잡힙니다.`,
              }
            : (outcome.failure ?? {
                reason: 'NOT_DETECTED',
                message: '설치가 끝났는데 프로그램을 찾지 못했습니다. 로그를 확인해 보세요.',
              });
      } else if (outcome.failure) {
        run.log.line(`${item.id}: 시작하지 못해서 다음 방법으로 넘어갑니다.`);
        last = outcome.failure;
      }
    }
    return { status: 'failed', ...last };
  }

  /**
   * SPEC 3.3, Paseo: a program that keeps the PATH it started with is told about, never stopped. Not
   * knowing says nothing; the item is installed either way.
   */
  private async restartNote(context: StepContext, item: SetupItem) {
    const watch = item.install.noteIfRunning;
    if (!watch || context.cancelSignal.aborted) return '';
    try {
      return (await isRunningHere(context, watch.image)) ? watch.message : '';
    } catch {
      return '';
    }
  }

  /**
   * A PATH that could not be fixed is logged; the program itself is installed all the same. After a
   * cancel no new write starts; the next run reaches this again through "already installed".
   */
  private async fixPath(context: StepContext, item: SetupItem) {
    if (context.cancelSignal.aborted) return;
    try {
      await ensureOnPathHere(context, item);
    } catch (error) {
      if (error instanceof StepStop && ['CANCELLED', 'TIMEOUT'].includes(error.reason)) return;
      context.log.line(`${item.id}: PATH 추가 실패`);
    }
  }
}
