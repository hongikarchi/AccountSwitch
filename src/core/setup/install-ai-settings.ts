import { join } from 'node:path';
import { loadAiContent } from './ai-content.ts';
import { paseoCli } from '../system/paseo-cli.ts';
import { aiReader, paseoHome } from './ai-settings-pc.ts';
import { pendingRows, placesOf, planAiSettings, type Places } from './ai-settings.ts';
import { parsePrefs, PREFS_FILE, prefsText } from './ai-settings-prefs.ts';
import type { StepContext, StepResult } from './install-context.ts';
import { applyAiSettings, type AiWriter } from './ai-settings-apply.ts';
import { resultSummary } from './ai-settings-text.ts';
import { CLONE_HINT } from './own-hooks.ts';

// SPEC 3.11: apply the AI work settings. One way only (ADR-024): rule files and shipped skills
// become the shipped version, settings files get the keys they lack. Each file is backed up
// before it is replaced; the plan is made here, at the press, so it is never stale.

const stamp = (date: Date) =>
  date
    .toISOString()
    .replace(/\.\d+Z$/, '')
    .replace(/[-:]/g, '')
    .replace('T', '-');

/** Where one run's backups go: `~/.claude/backups/accountswitch-<what>-<time>`. */
export const backupFolderOf = (places: Places, home: string, now: Date, what = 'ai-settings') =>
  places.join(home, '.claude', 'backups', `accountswitch-${what}-${stamp(now)}`);

/**
 * After a run that succeeded: of its kind of backup the very first and the newest three stay, `made`
 * among them, and the others go (SPEC 3.11). Nothing goes when `made` is not there.
 */
export function removeOldBackups(
  disk: { listFolders: (path: string) => string[]; remove: (path: string) => void },
  places: Places,
  home: string,
  made: string,
  what = 'ai-settings',
) {
  const root = places.join(home, '.claude', 'backups');
  const name = new RegExp(`^accountswitch-${what}-\\d{8}-\\d{6}$`);
  // A link is not among the folders listed. The time in the name sorts them, oldest first.
  const found = disk.listFolders(root).filter((folder) => name.test(folder));
  const folders = found.sort().map((folder) => places.join(root, folder));
  if (!folders.includes(made)) return;
  for (const folder of folders.filter((path) => path !== made).slice(1, -2))
    try {
      disk.remove(folder);
    } catch {
      // Held by a program: the next run tries again.
    }
}

/**
 * The writer of a run, from plain file access: shared by the app's step and `npm run dev:ai-sync`
 * (SPEC 3.11). A backup copy is a read and a write, so its folders are made like any write.
 */
export function aiWriter(options: {
  files: {
    read: (path: string) => Buffer | undefined;
    write: (path: string, data: Buffer | string) => void;
    remove: (path: string) => void;
    removeEmptyFolder: (path: string) => void;
  };
  listFiles: (folder: string) => string[];
  listFolders: (folder: string) => string[];
  places: Places;
  paseo: AiWriter['paseo'];
  log: AiWriter['log'];
  backupFolder: string;
}): AiWriter {
  const { files, places } = options;
  const filesUnder = (folder: string, at = ''): string[] => [
    ...options.listFiles(folder).map((name) => at + name),
    ...options
      .listFolders(folder)
      .flatMap((name) => filesUnder(places.join(folder, name), `${at}${name}/`)),
  ];
  return {
    read: (path) => files.read(path),
    write: (path, data) => files.write(path, data),
    copy: (from, to) => {
      const bytes = files.read(from);
      if (bytes) files.write(to, bytes);
    },
    remove: (path) => files.remove(path),
    removeEmptyFolder: (path) => files.removeEmptyFolder(path),
    filesUnder,
    paseo: options.paseo,
    log: options.log,
    backupFolder: options.backupFolder,
  };
}

export async function applyAiSettingsStep(context: StepContext): Promise<StepResult> {
  const { check, files, directory } = context.deps;
  const prefsPath = join(directory, PREFS_FILE);
  const prefs = parsePrefs(files.read(prefsPath));
  const cli = paseoCli(check);
  const exec = (request: { program: string; args: string[]; env?: NodeJS.ProcessEnv }) =>
    context.exec({ ...request, env: { ...context.childEnv(), ...request.env } }, { quiet: true });
  const reader = await aiReader(check, exec);
  const home = paseoHome(check);
  const places = placesOf(check.platform, check.home, home);
  const rows = planAiSettings(loadAiContent(), reader, prefs, home);
  if (!pendingRows(rows).length) return { ran: true };

  const backupFolder = backupFolderOf(places, check.home, context.deps.now());
  const writer = aiWriter({
    files,
    listFiles: check.listFiles,
    listFolders: check.listFolders,
    places,
    paseo: async (args) => (cli ? exec(cli(args)) : { code: 1 }),
    log: (line) => context.log.line(line),
    backupFolder,
  });
  const outcome = await applyAiSettings(rows, writer, places, check.home, prefs.written);
  // From now on that hook is the user's to take out (ADR-050).
  const hinted = files.read(places.settings)?.includes(CLONE_HINT.script.at(-1)!);
  const kept = {
    ...prefs,
    written: outcome.written,
    ...(hinted ? { cloneHint: true as const } : {}),
  };
  files.write(prefsPath, prefsText(kept));
  if (outcome.failed.length)
    return {
      ran: true,
      failure: {
        reason: 'AI_SETTINGS_FAILED',
        message: outcome.failed.map((failed) => failed.message).join(' '),
      },
    };
  const disk = { listFolders: check.listFolders, remove: files.remove };
  removeOldBackups(disk, places, check.home, backupFolder);
  return {
    ran: true,
    // The result the row shows (SPEC 3.11): what was put in, what was replaced, the backup.
    note: resultSummary(
      rows,
      outcome.done,
      outcome.backedUp ? places.show(backupFolder) : undefined,
    ),
  };
}
