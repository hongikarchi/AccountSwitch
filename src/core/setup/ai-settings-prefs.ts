// SPEC 3.11: what the AI work settings remember between presses, in `ai-settings.json` of the data
// folder.

export const PREFS_FILE = 'ai-settings.json';

export interface AiPrefs {
  /** Rule files AccountSwitch wrote, by row id, as `ruleHash` of what was written. */
  written: Record<string, string>;
  /** While the switch for waiting questions is on: the lists it made in `settings.json`. */
  newsMade?: string[];
  /** The user turned the notice about a short account off, so a press does not add it again. */
  lowUsageNotice?: false;
  /** The hook that speaks after a clone was put in once, so one the user took out stays out. */
  cloneHint?: true;
}

export const DEFAULT_PREFS: AiPrefs = { written: {} };

/**
 * `ai-settings.json` of the data folder; anything unreadable counts as nothing saved. A file saved
 * by an earlier version also holds a `branchPrefix` (before #83), a `mode` and the `keep` rows
 * (before #114): none is read, so a saved `replace` behaves like everything else, and the next
 * write drops them (SPEC 3.11).
 */
export function parsePrefs(bytes: Buffer | undefined): AiPrefs {
  if (!bytes) return { written: {} };
  try {
    const value = JSON.parse(bytes.toString('utf8')) as Partial<AiPrefs> | null;
    const { written, newsMade, lowUsageNotice, cloneHint } = value ?? {};
    return {
      written:
        written && typeof written === 'object' && !Array.isArray(written)
          ? Object.fromEntries(
              Object.entries(written).filter(([, hash]) => typeof hash === 'string'),
            )
          : {},
      ...(Array.isArray(newsMade) ? { newsMade } : {}),
      ...(lowUsageNotice === false ? { lowUsageNotice } : {}),
      ...(cloneHint === true ? { cloneHint } : {}),
    };
  } catch {
    return { written: {} };
  }
}

export const prefsText = ({ written, newsMade, lowUsageNotice, cloneHint }: AiPrefs) =>
  JSON.stringify({ version: 1, written, newsMade, lowUsageNotice, cloneHint }, null, 2) + '\n';
