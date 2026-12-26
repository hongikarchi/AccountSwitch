import { listed, pendingRows, type AiSettingsAction, type AiSettingsRow } from './ai-settings.ts';

// SPEC 3.11, "What the row says": the plan and the result of a run in plain Korean. Words only:
// ai-settings.ts decides, and the reason of one row (`detail`) comes with its plan.

/** What the check, the row's lines and the log call a row. */
export function rowLabel(row: Pick<AiSettingsRow, 'id'>) {
  if (row.id === 'rules:claude') return '전체 규칙';
  if (row.id === 'rules:codex') return 'Codex CLI 규칙';
  if (row.id === 'settings') return 'Claude 설정';
  if (row.id === 'paseo') return 'Paseo 설정';
  if (row.id === 'paseo-plugin') return 'Paseo 플러그인';
  if (row.id === 'agents-skills') return 'Codex CLI 스킬';
  const [kind, name] = row.id.split(':');
  return kind === 'agents-skill' ? `Codex CLI 스킬 ${name}` : `스킬 ${name}`;
}

/** Where the backups of every run go, as the page says it. */
const BACKUP_PLACE = '~/.claude/backups/';

const named = (rows: AiSettingsRow[]) => listed(rows.map(rowLabel));
const counted = (word: string, rows: AiSettingsRow[], names = true) =>
  rows.length ? `${word} ${rows.length}개${names ? `(${named(rows)})` : ''}` : undefined;
const of = (rows: AiSettingsRow[], action: AiSettingsAction) =>
  rows.filter((row) => row.action === action);
/** What a press adds or updates, in the words of SPEC 3.11; a long list of new things has no names. */
const doing = (rows: AiSettingsRow[], names = true) =>
  [
    counted('새로 넣기', of(rows, 'add'), false),
    counted('채워 넣기', of(rows, 'fill'), names),
    counted('새 버전', of(rows, 'update'), names),
  ]
    .filter(Boolean)
    .join(' · ');
const backsUp = (rows: AiSettingsRow[]) =>
  rows.some((row) => ['fill', 'update', 'replace'].includes(row.action));
/** The rows found changed, or not AccountSwitch's: the one thing to know before pressing. */
const changedLine = (rows: AiSettingsRow[], verb: string) => {
  const changed = of(rows, 'replace');
  return changed.length
    ? `고쳐져 있거나 따로 있던 ${changed.length}개(${named(changed)})는 백업한 뒤 새 버전으로 ${verb}.`
    : undefined;
};
/** What the Paseo plugin does: it archives workspaces by itself, so the row says so. */
const pluginLine = (rows: AiSettingsRow[]) => rows.find((row) => row.id === 'paseo-plugin')?.detail;
const sentence = (text: string) => (text ? `${text}.` : undefined);

/**
 * What the row says before 설치 is pressed (SPEC 3.11): what a press would do, and by name the files
 * it found changed and will back up and replace. Undefined with nothing to do.
 */
export function planSummary(rows: AiSettingsRow[]) {
  const pending = pendingRows(rows);
  if (!pending.length) return undefined;
  return [sentence(doing(pending, false)), changedLine(pending, '바꿉니다'), pluginLine(pending)]
    .filter(Boolean)
    .join(' ');
}

/** The tooltip of that line: where what it replaces is kept. */
export function planDetail(rows: AiSettingsRow[]) {
  return backsUp(pendingRows(rows))
    ? `바꾸는 파일은 먼저 ${BACKUP_PLACE} 에 백업합니다.`
    : undefined;
}

/** What the row says after the run: what was put in, what was found changed and replaced, where the backup is. */
export function resultSummary(rows: AiSettingsRow[], done: string[], backup: string | undefined) {
  const written = rows.filter((row) => done.includes(row.id));
  return [
    sentence(doing(written)),
    changedLine(written, '바꿨습니다'),
    pluginLine(written),
    backup ? `백업은 ${backup} 에 있습니다.` : undefined,
  ]
    .filter(Boolean)
    .join(' ');
}
