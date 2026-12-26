import { codexEnvironment, subscriptionEnvironment } from '../cli.ts';
import type { CommandRunner } from '../system/command-types.ts';
import { expandPath } from '../system/environment.ts';
import { refreshEnginePath, type CheckDeps } from './check-deps.ts';
import { checkOne, type Context } from './checks.ts';
import { catalogFor } from './manifest.ts';
import type { CheckReport, CheckResult, SetupItem } from './types.ts';

// Runs the checks of checks.ts side by side: which one waits for which, and how many commands at once.

/** At most `limit` commands at once; the rest wait for a slot. */
function limited(run: CommandRunner, limit: number): CommandRunner {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (request) => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await run(request);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** Run every check: items whose dependency must answer first wait for it, the rest run at once. */
export async function runChecks(
  deps: CheckDeps,
  items: SetupItem[] = catalogFor(deps.platform).items,
  { requireCommand = false }: { requireCommand?: boolean } = {},
): Promise<CheckReport> {
  const startedAt = new Date().toISOString();
  const report = (
    pathSource: CheckReport['pathSource'],
    results: CheckResult[],
    supported = true,
  ): CheckReport => ({
    platform: deps.platform,
    supported,
    startedAt,
    finishedAt: new Date().toISOString(),
    pathSource,
    results,
  });
  if (deps.platform !== 'win32' && deps.platform !== 'darwin')
    return report(
      'none',
      items.map((item) => ({
        id: item.id,
        status: 'unsupported',
        pinnedVersion: item.pinnedVersion,
      })),
      false,
    );

  // Windows reads the registry (SPEC 3.5); macOS adds its install folders in memory (SPEC 3.12).
  const { snapshot, refreshed } = await refreshEnginePath(deps);
  const context: Context = {
    deps,
    snapshot,
    run: limited(deps.run, deps.concurrency),
    // Whatever else the engine's environment holds, API keys and account folders stay out of it.
    childEnv: codexEnvironment(subscriptionEnvironment(deps.env as NodeJS.ProcessEnv)),
    path: (template) => expandPath(template, deps.env, deps.home, snapshot?.documents ?? undefined),
    requireCommand,
  };
  const byId = new Map(items.map((item) => [item.id, item]));
  const started = new Map<string, Promise<CheckResult>>();
  const start = (item: SetupItem): Promise<CheckResult> => {
    const known = started.get(item.id);
    if (known) return known;
    const promise = (async (): Promise<CheckResult> => {
      const dependencies = await Promise.all(
        item.dependsOn.flatMap((id) => {
          const dependency = byId.get(id);
          return dependency ? [start(dependency)] : [];
        }),
      );
      const waitingFor = dependencies.filter((d) => d.status === 'missing').map((d) => d.id);
      const base = {
        id: item.id,
        pinnedVersion: item.pinnedVersion,
        ...(waitingFor.length ? { waitingFor } : {}),
      };
      // These need the dependency to run at all, so a known absence saves starting anything.
      const packages =
        item.check.kind === 'pip' || item.check.kind === 'python-packages'
          ? item.check.packages
          : undefined;
      if (packages && waitingFor.includes('python'))
        return { ...base, status: 'missing', missingPackages: packages };
      try {
        return { ...base, ...(await checkOne(context, item)) };
      } catch {
        return { ...base, status: 'error', message: '확인하지 못했습니다. 다시 확인해 보세요.' };
      }
    })();
    started.set(item.id, promise);
    return promise;
  };
  const results = await Promise.all(items.map(start));
  return report(deps.platform !== 'win32' ? 'none' : refreshed ? 'registry' : 'inherited', results);
}
