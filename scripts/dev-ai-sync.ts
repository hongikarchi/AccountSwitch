import { join } from 'node:path';
import type { AiContent } from '../src/core/setup/ai-content.ts';
import {
  placesOf,
  planAiSettings,
  type AiSettingsAction,
  type PlannedRow,
} from '../src/core/setup/ai-settings.ts';
import { parsePrefs, PREFS_FILE, prefsText } from '../src/core/setup/ai-settings-prefs.ts';
import { applyAiSettings } from '../src/core/setup/ai-settings-apply.ts';
import {
  aiWriter,
  backupFolderOf,
  removeOldBackups,
} from '../src/core/setup/install-ai-settings.ts';

// SPEC 3.11, `npm run dev:ai-sync`: a developer's command that applies this repository's
// `setup-content/claude/` (the rule files and the skills) to this PC without a release, with the
// app's own plan and writer, so the installed app then shows those rows as 같음. It never runs an
// install, never reads or writes a credential, and never starts Paseo's CLI.

interface DevSyncOptions {
  content: AiContent;
  platform: string;
  home: string;
  /** Codex CLI is there, found as the app finds it, so its rule file and skills get a copy. */
  codex: boolean;
  /** The installed app's data folder, which holds `ai-settings.json` (SPEC 3.11). */
  dataFolder: string;
  /** Undefined when the file cannot be read. */
  read: (path: string) => Buffer | undefined;
  /** Makes the folders, and replaces the file in one step. */
  write: (path: string, data: Buffer | string) => void;
  remove: (path: string) => void;
  /** Removes a folder only when nothing is in it. */
  removeEmptyFolder: (path: string) => void;
  listFiles: (folder: string) => string[];
  listFolders: (folder: string) => string[];
  now: Date;
  /** Also replace rows changed on this PC, each backed up first, as the app does. */
  replace: boolean;
  /** Plan only: nothing is written, the saved choices included. */
  dryRun: boolean;
}

/** What the command does with a row. */
type DevSyncVerdict = 'apply' | 'same' | 'skip' | 'changed' | 'out-of-scope';

interface DevSyncRow {
  id: string;
  target: string;
  /** The app's action; undefined for Paseo's rows, whose config is not read here. */
  action?: AiSettingsAction;
  verdict: DevSyncVerdict;
  detail?: string;
  /** Set after a real run, for the rows it wrote. */
  result?: 'done' | 'failed';
}

interface DevSyncResult {
  rows: DevSyncRow[];
  /** Where this run's backups are, when it backed anything up. */
  backupFolder?: string;
}

const APPLIED: AiSettingsAction[] = ['add', 'update', 'fill'];

/** Only the rule files and the skills; `settings` and Paseo's rows stay with the app's button. */
const inScope = (row: PlannedRow) => row.part === 'rules' || row.part === 'skill';

function verdictOf(row: PlannedRow, replace: boolean): DevSyncVerdict {
  if (!inScope(row)) return 'out-of-scope';
  if (APPLIED.includes(row.action)) return 'apply';
  if (row.action === 'replace') return replace ? 'apply' : 'changed';
  return row.action === 'same' ? 'same' : 'skip';
}

export function parseDevSyncArgs(argv: string[]) {
  const known = ['--dry-run', '--replace'];
  const unknown = argv.filter((arg) => !known.includes(arg));
  if (unknown.length) throw new Error(`Unknown option: ${unknown.join(' ')} (known: ${known})`);
  return { dryRun: argv.includes('--dry-run'), replace: argv.includes('--replace') };
}

export async function devAiSync(options: DevSyncOptions): Promise<DevSyncResult> {
  const prefsPath = join(options.dataFolder, PREFS_FILE);
  const prefs = parsePrefs(options.read(prefsPath));
  // The settings files are out of scope: Node is not looked for, and Paseo's CLI is not run, so
  // its rows are planned as missing.
  const planned = planAiSettings(
    options.content,
    {
      platform: options.platform,
      home: options.home,
      read: options.read,
      exists: (path) => options.read(path) !== undefined,
      codex: options.codex,
      node: false,
      paseo: { kind: 'missing' },
    },
    prefs,
  );
  const rows: DevSyncRow[] = planned.map((row) => ({
    id: row.id,
    target: row.target,
    action: row.part === 'paseo' ? undefined : row.action,
    verdict: verdictOf(row, options.replace),
    detail: row.part === 'paseo' ? undefined : row.detail,
  }));
  const chosen = planned.filter((row) => verdictOf(row, options.replace) === 'apply');
  if (options.dryRun || !chosen.length) return { rows };

  const places = placesOf(options.platform, options.home);
  const backupFolder = backupFolderOf(places, options.home, options.now);
  const writer = aiWriter({
    files: {
      read: options.read,
      write: options.write,
      remove: options.remove,
      removeEmptyFolder: options.removeEmptyFolder,
    },
    listFiles: options.listFiles,
    listFolders: options.listFolders,
    places,
    paseo: () => Promise.reject(new Error('Paseo is out of scope for dev:ai-sync')),
    log: () => {},
    backupFolder,
  });
  const outcome = await applyAiSettings(chosen, writer, places, options.home, prefs.written);
  for (const row of rows) {
    if (outcome.done.includes(row.id)) row.result = 'done';
    const failed = outcome.failed.find((failure) => failure.id === row.id);
    if (failed) {
      row.result = 'failed';
      row.detail = failed.message;
    }
  }
  // The hashes of the rule files written, so the app's next plan says 같음 and a later change of
  // the content plans `update`, not `replace`. Read again just before writing, so a save the
  // running engine made meanwhile is kept.
  const recorded = outcome.done.filter((id) => outcome.written[id] !== prefs.written[id]);
  if (recorded.length) {
    const current = parsePrefs(options.read(prefsPath));
    for (const id of recorded) current.written[id] = outcome.written[id];
    options.write(prefsPath, prefsText(current));
  }
  if (!outcome.failed.length) removeOldBackups(options, places, options.home, backupFolder);
  return { rows, backupFolder: outcome.backedUp ? places.show(backupFolder) : undefined };
}

const NOTE: Record<DevSyncVerdict, string> = {
  apply: 'to apply',
  same: '',
  skip: 'left alone',
  changed: 'changed on this PC: skipped (run with --replace to back it up and replace it)',
  'out-of-scope': 'out of scope: use the app (AI 작업 설정)',
};

/** The plan, one row per line: id, the app's action, what this command does with it. */
export function formatDevSync(result: DevSyncResult, dryRun: boolean) {
  const width = Math.max(...result.rows.map((row) => row.id.length));
  const lines = result.rows.map((row) => {
    const note =
      row.result === 'done'
        ? 'applied'
        : row.result === 'failed'
          ? `FAILED: ${row.detail}`
          : row.verdict === 'apply'
            ? dryRun
              ? 'would apply'
              : 'not applied'
            : NOTE[row.verdict];
    return `${row.id.padEnd(width)}  ${(row.action ?? '-').padEnd(7)}  ${note}`.trimEnd();
  });
  if (result.backupFolder) lines.push('', `Backups: ${result.backupFolder}`);
  if (dryRun) lines.push('', 'Dry run: nothing was written.');
  return lines.join('\n');
}
