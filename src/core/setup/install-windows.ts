import { z } from 'zod';
import { installFacts } from '../setup-manifest.ts';
import {
  expandPath,
  pathHasFolder,
  powershellPath,
  programInFolder,
  readWindowsSnapshot,
  type WindowsSnapshot,
} from '../system/environment.ts';
import { planExecutionPolicy, POLICY_BLOCKED } from './execution-policy.ts';
import { StepStop, type StepContext, type StepResult } from './install-context.ts';
import type { InstallStep, SetupItem } from './types.ts';

// What Windows itself gets told: the user PATH, a user variable, and the execution policy. Decisions
// are pure functions; the writes run in PowerShell through the runner.

/** Windows refuses a longer environment value. */
const MAX_PATH_VALUE = 32000;

/**
 * Append one entry to the user PATH as it stands in the registry, unexpanded. Every other entry
 * stays exactly as it was. Not changed when already there, written either way, in any letter case.
 */
export function appendPathEntry(
  raw: string | null | undefined,
  entry: string,
  expand: (value: string) => string,
) {
  const current = raw ?? '';
  const expanded = current.split(';').map(expand).join(';');
  if (pathHasFolder(expanded, expand(entry))) return { value: current, changed: false };
  const kept = current.replace(/[;\s]+$/, '');
  const value = kept ? `${kept};${entry}` : entry;
  if (value.length > MAX_PATH_VALUE) throw new Error('USER_PATH_TOO_LONG');
  return { value, changed: true };
}

const SCRIPTS: Record<string, string> = installFacts.userSettings;

const rawPathSchema = z.object({ value: z.string().nullable() });

function powershell(
  context: StepContext,
  script: string,
  label: string,
  extraEnv: Record<string, string> = {},
) {
  const { env, home } = context.deps.check;
  return context.exec(
    {
      program: powershellPath(env, home),
      args: ['-NoProfile', '-NonInteractive', '-Command', script],
      env: { ...context.childEnv(), ...extraEnv },
    },
    // The output of these is PATH and the like, which has no place in a log.
    { label: `PowerShell: ${label}`, quiet: true },
  );
}

const SETTINGS_FAILED = 'Windows 설정을 바꾸지 못했습니다. 로그를 확인해 보세요.';
const failed = () => new StepStop('failed', 'SETTINGS_WRITE_FAILED', SETTINGS_FAILED);

/**
 * Append folders to the user PATH and tell running programs. If the current value cannot be read,
 * nothing is written: writing then could only lose what the user had.
 */
async function addToUserPath(context: StepContext, folders: string[]) {
  const read = await powershell(context, SCRIPTS.readPath, 'read user PATH');
  if (read.code !== 0) throw failed();
  let raw: string | null;
  try {
    raw = rawPathSchema.parse(JSON.parse(read.stdout.slice(read.stdout.indexOf('{')))).value;
  } catch {
    throw failed();
  }
  let value = raw ?? '';
  let changed = false;
  for (const folder of folders) {
    const next = appendPathEntry(value, folder, context.path);
    value = next.value;
    changed ||= next.changed;
  }
  if (!changed) return;
  const write = await powershell(context, SCRIPTS.writePath, 'write user PATH', {
    ACCOUNTSWITCH_VALUE: value,
  });
  if (write.code !== 0) throw failed();
  await broadcast(context);
}

/** A failed broadcast only means open programs learn later, so it does not fail the item. */
async function broadcast(context: StepContext) {
  await powershell(context, SCRIPTS.broadcast, 'WM_SETTINGCHANGE');
}

/** SPEC 3.5 step 4: the item's program is there, but no PATH leads to its folder. */
export async function ensureItemOnPath(context: StepContext, item: SetupItem) {
  const { check } = context.deps;
  const present = (item.install.pathFolders ?? []).filter(({ folder, program }) =>
    programInFolder(context.path(folder), program, check.exists),
  );
  if (!present.length) return;
  const snapshot = await readWindowsSnapshot(check.run, check.env, check.home);
  if (!snapshot) throw failed();
  const off = [...new Set(present.map(({ folder }) => folder))].filter((folder) => {
    const expanded = context.path(folder);
    return (
      !pathHasFolder(snapshot.machinePath, expanded) && !pathHasFolder(snapshot.userPath, expanded)
    );
  });
  if (off.length) await addToUserPath(context, off);
}

/** The `env` item (SPEC 3.5). Sets what is missing; a policy it may not change goes to the user. */
export async function applyEnvironment(
  context: StepContext,
  step: Extract<InstallStep, { kind: 'environment' }>,
): Promise<StepResult> {
  const { check } = context.deps;
  const snapshot: WindowsSnapshot | undefined = await readWindowsSnapshot(
    check.run,
    check.env,
    check.home,
  );
  if (!snapshot)
    throw new StepStop(
      'failed',
      'CHECK_FAILED',
      'Windows 설정을 읽지 못했습니다. 다시 시도해 보세요.',
    );
  if (!/^[A-Za-z]+$/.test(step.executionPolicy)) throw failed();

  const folder = expandPath(step.userPathFolder, check.env, check.home);
  if (!pathHasFolder(snapshot.userPath, folder))
    await addToUserPath(context, [step.userPathFolder]);

  let variableChanged = false;
  for (const [name, value] of Object.entries(step.userVariables)) {
    if (name === 'PYTHONUTF8' && snapshot.pythonUtf8 === value) continue;
    const set = await powershell(context, SCRIPTS.setVariable, `user variable ${name}`, {
      ACCOUNTSWITCH_NAME: name,
      ACCOUNTSWITCH_VALUE: value,
    });
    if (set.code !== 0) throw failed();
    variableChanged = true;
  }
  if (variableChanged) await broadcast(context);

  const spec = context.item.check;
  const allowed = spec.kind === 'environment' ? spec.allowedPolicies : [];
  const plan = planExecutionPolicy(snapshot.executionPolicy, allowed);
  if (plan === 'set') {
    const set = await powershell(context, SCRIPTS.setPolicy, 'execution policy', {
      ACCOUNTSWITCH_VALUE: step.executionPolicy,
    });
    if (set.code !== 0) throw failed();
  }
  if (plan === 'blocked-by-group')
    return {
      ran: true,
      needsUser: { reason: 'POLICY_BLOCKED', message: POLICY_BLOCKED },
    };
  if (plan === 'left-alone')
    return {
      ran: true,
      needsUser: {
        reason: 'POLICY_LEFT_ALONE',
        message:
          '스크립트 실행 설정을 이미 다른 값으로 정해 두셨습니다. 그대로 뒀으니 필요하면 직접 바꾸세요.',
      },
    };
  return { ran: true };
}
