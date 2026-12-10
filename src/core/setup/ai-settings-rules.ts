import type { AiSettingsAction } from './types.ts';

// SPEC 3.11: what the engine and the page share about the AI work settings. No Node imports, so
// the page can import it.

/** The Korean word the plan table shows for each action. */
export const ACTION_LABELS: Record<AiSettingsAction, string> = {
  add: '추가',
  same: '같음',
  fill: '채워 넣기',
  update: '새 버전',
  keep: '내 것 유지',
  replace: '바꾸기',
  skip: '건너뜀',
};
