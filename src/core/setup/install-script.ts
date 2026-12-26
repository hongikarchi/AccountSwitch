import { join } from 'node:path';
import { powershellPath } from '../system/environment.ts';
import { cleanUp, judge, type StepContext } from './install-context.ts';
import { downloadsFolder, fetchBytes } from './install-download.ts';
import type { InstallStep } from './types.ts';

// The steps that run a publisher's own install script, on Windows and on macOS (SPEC 3.3, 3.12).

type Step<Kind extends InstallStep['kind']> = Extract<InstallStep, { kind: Kind }>;

/** Save the script through the host list, run what was saved, and remove it however that ended. */
async function runSaved(
  context: StepContext,
  step: Step<'powershell-script' | 'shell-script'>,
  extension: 'ps1' | 'sh',
  shell: string,
  request: (file: string) => Parameters<StepContext['exec']>[0],
) {
  const { fetch: fetcher, files, directory } = context.deps;
  const bytes = await fetchBytes(step.url, {
    fetcher,
    cancel: context.cancelSignal,
    timeoutMs: context.remainingMs(),
  });
  const file = join(downloadsFolder(directory), `${context.item.id}-install.${extension}`);
  files.write(file, bytes);
  const run = async () =>
    judge(await context.exec(request(file), { label: `${shell}: ${step.url}` }));
  try {
    return await (step.insideClaudeLock ? context.claudeLock(run) : run());
  } finally {
    cleanUp(files, context.log, file);
  }
}

export function runPowershellScript(context: StepContext, step: Step<'powershell-script'>) {
  const { env, home } = context.deps.check;
  return runSaved(context, step, 'ps1', 'PowerShell', (file) => ({
    program: powershellPath(env, home),
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      'iex (Get-Content -Raw -Encoding UTF8 -LiteralPath $env:ACCOUNTSWITCH_SCRIPT)',
    ],
    env: { ...context.childEnv(), ACCOUNTSWITCH_SCRIPT: file },
  }));
}

export function runShellScript(context: StepContext, step: Step<'shell-script'>) {
  return runSaved(context, step, 'sh', step.shell, (file) => ({
    program: step.shell,
    args: [file],
    env: { ...context.childEnv(), ...step.env },
    cwd: context.deps.check.home,
  }));
}
