// The checks and the runs of the setup by the Node engine, in the test's own process, for checks.mjs and
// runs.mjs. Goes with that engine.
import { buildInstallDeps } from '../../../src/core/setup/install-deps.ts';
import { SetupRunner } from '../../../src/core/setup/runner.ts';
import { SetupService } from '../../../src/core/setup/service.ts';

export { runChecks as nodeChecks } from '../../../src/core/setup/run-checks.ts';

export function nodeRunner({ check, overrides }, directory) {
  const runner = new SetupRunner(buildInstallDeps(check, directory, overrides));
  return {
    start: async (request) => runner.start(request),
    skip: async (id) => runner.skip(id),
    retry: async (id) => runner.retry(id),
    cancel: async () => runner.cancel(),
    progress: () => runner.progress(),
    active: () => runner.active(),
    settled: () => runner.settled(),
    stop: async () => runner.stop(),
    close: async () => {
      runner.stop();
      await runner.settled();
    },
  };
}

export function nodeSetup({ check, overrides }, directory) {
  const service = new SetupService(directory, check.exclusive, check, overrides);
  return {
    check: () => service.check(),
    updates: (options) => service.updates(options),
    start: async (request) => service.startRun(request),
    cancel: async () => service.cancelRun(),
    progress: () => service.runProgress(),
    close: () => service.close(),
  };
}
