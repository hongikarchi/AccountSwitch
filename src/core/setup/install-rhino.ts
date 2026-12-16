import { StepStop, type InstallFiles } from './install-deps.ts';
import type { StepContext, StepResult } from './install-steps.ts';
import { isProgramRunning } from './install-windows.ts';
import { setReadOnlyWarning } from './rhino-xml.ts';
import type { CheckSpec } from './types.ts';

export { setReadOnlyWarning };

const occurrences = (text: string, part: string) => text.split(part).length - 1;

/**
 * A marked block (the shell profile of install-mac): only the text between the two markers is ever written or replaced. Markers that are not
 * exactly one pair in order leave the file alone, because their meaning is then a guess.
 */
export function applyMarkedBlock(
  current: string | undefined,
  start: string,
  end: string,
  body: string,
): { text: string; changed: boolean; problem?: undefined } | { problem: 'markers' } {
  const source = current ?? '';
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.replace(/\r?\n/g, newline);
  const starts = occurrences(source, start);
  const ends = occurrences(source, end);
  if (starts === 0 && ends === 0) {
    const gap = !source ? '' : source.endsWith('\n') ? newline : newline + newline;
    return {
      text: `${source}${gap}${start}${newline}${lines}${newline}${end}${newline}`,
      changed: true,
    };
  }
  const startAt = source.indexOf(start);
  const endAt = source.indexOf(end);
  if (starts !== 1 || ends !== 1 || endAt < startAt) return { problem: 'markers' };
  const text =
    source.slice(0, startAt + start.length) + newline + lines + newline + source.slice(endAt);
  return { text, changed: text !== source };
}

const BACKUP_SUFFIX = '.accountswitch-bak';

/**
 * A file this code may rewrite. `missing` is only a file that does not exist; `read-error` could be
 * anything, and must not be taken for an empty file. `not-text`: decoding and encoding again would
 * not give the same bytes (UTF-16, CP949), so a write would destroy the rest. A NUL byte counts too,
 * because UTF-16 without a byte order mark can pass that test.
 */
export function readForEdit(files: InstallFiles, path: string) {
  let bytes: Buffer | undefined;
  try {
    bytes = files.read(path);
  } catch {
    return { state: 'read-error' as const };
  }
  if (!bytes) return { state: 'missing' as const };
  const text = bytes.toString('utf8');
  if (bytes.includes(0) || !Buffer.from(text, 'utf8').equals(bytes))
    return { state: 'not-text' as const };
  return { state: 'text' as const, text };
}

/** Only a change gets here. The backup is of the file before the first change, so it is kept after. */
export function writeWithBackup(files: InstallFiles, path: string, text: string) {
  const backup = path + BACKUP_SUFFIX;
  if (!files.read(backup)) files.copy(path, backup);
  files.write(path, text);
}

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
