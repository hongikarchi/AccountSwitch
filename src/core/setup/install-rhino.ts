import { readForEdit, writeWithBackup } from './edit-file.ts';
import {
  isProgramRunning,
  StepStop,
  type StepContext,
  type StepResult,
} from './install-context.ts';
import { setReadOnlyWarning } from './rhino-xml.ts';
import type { CheckSpec } from './types.ts';

/** SPEC 3.8. A missing settings file leaves Rhino's default warning on. */
function applySettingsFile(context: StepContext, path: string) {
  const { files } = context.deps;
  const file = readForEdit(files, path);
  if (file.state === 'missing') return 'done' as const;
  if (file.state === 'read-error') return 'read-error' as const;
  if (file.state === 'not-text') return 'unreadable' as const;
  const warning = setReadOnlyWarning(file.text);
  if (warning.problem) return 'unreadable' as const;
  if (!warning.changed) return 'done' as const;
  try {
    writeWithBackup(files, path, warning.xml);
  } catch {
    return 'read-error' as const;
  }
  context.log.line('Rhino 읽기 전용 경고를 켰습니다.');
  return 'done' as const;
}

export async function applyRhinoSettings(context: StepContext): Promise<StepResult> {
  const spec: Extract<CheckSpec, { kind: 'rhino-settings' }> | undefined =
    context.item.check.kind === 'rhino-settings' ? context.item.check : undefined;
  if (!spec) throw new StepStop('failed', 'INSTALL_FAILED', '설정할 수 없는 항목입니다.');

  const running = await isProgramRunning(context, 'Rhino.exe');
  // Not knowing is treated as running: Rhino would undo the change when it exits.
  if (running !== false)
    throw new StepStop(
      'needs-user',
      running ? 'RHINO_RUNNING' : 'RHINO_STATE_UNKNOWN',
      'Rhino를 닫고 다시 시도하세요',
    );

  const warning = applySettingsFile(context, context.path(spec.settingsFile));
  if (warning === 'done') return { ran: true };
  const message =
    warning === 'unreadable'
      ? 'Rhino 설정 파일의 모양이 예상과 달라서 그대로 뒀습니다.'
      : 'Rhino 설정 파일을 읽거나 쓰지 못해서 그대로 뒀습니다. 다시 시도해 보세요.';
  return { ran: true, needsUser: { reason: 'SETTINGS_PARTS_OPEN', message } };
}
