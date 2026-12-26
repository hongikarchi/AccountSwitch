import {
  PASEO_PLUGIN,
  pendingRows,
  SKILL_MANIFEST,
  type Places,
  type PlannedRow,
  type StaleFile,
} from './ai-settings.ts';
import { rowLabel } from './ai-settings-text.ts';
import { sha256Hex } from './install-download.ts';

// SPEC 3.11: applying the plan of ai-settings.ts. What is replaced is backed up before it is
// written. Files and Paseo are reached only through the `AiWriter` given.

/** Where a target goes inside the backup folder: `claude/…`, `codex/…`, `agents/…`, `paseo/…`. */
function backupName(home: string, path: string, { paseoFolder, join }: Places) {
  if (path.startsWith(paseoFolder)) return join('paseo', path.slice(paseoFolder.length));
  const inside = path.slice(home.length).replace(/^[\\/]+/, '');
  const [first, ...rest] = inside.split(/[\\/]/);
  return join(first.replace(/^\./, ''), ...rest);
}

export interface AiWriter {
  read: (path: string) => Buffer | undefined;
  write: (path: string, data: string) => void;
  copy: (from: string, to: string) => void;
  remove: (path: string) => void;
  /** Removes a folder only when nothing is in it. */
  removeEmptyFolder: (path: string) => void;
  /** Every file under a folder, by its path relative to it with `/`. */
  filesUnder: (folder: string) => string[];
  /** Runs Paseo's CLI with these arguments; the exit code tells. */
  paseo: (args: string[]) => Promise<{ code: number | null }>;
  log: (line: string) => void;
  backupFolder: string;
}

interface AiOutcome {
  written: Record<string, string>;
  done: string[];
  failed: { id: string; message: string }[];
  backedUp: boolean;
}

/** Removes what `staleFiles` found, then the folders that left empty, never the skill folder. */
function removeStale(folder: string, stale: StaleFile[], writer: AiWriter, places: Places) {
  for (const { relative, hashes } of stale) {
    const parts = relative.split('/');
    const path = places.join(folder, ...parts);
    // Read again: the plan may be older than a change someone made meanwhile.
    const bytes = writer.read(path);
    if (!bytes || !hashes.includes(sha256Hex(bytes))) continue;
    writer.remove(path);
    writer.log(`지움: ${places.show(path)}`);
    for (let depth = parts.length - 1; depth > 0; depth--)
      writer.removeEmptyFolder(places.join(folder, ...parts.slice(0, depth)));
  }
}

/** Back up, then write, every row still to do. A row whose backup fails writes nothing. */
export async function applyAiSettings(
  rows: PlannedRow[],
  writer: AiWriter,
  places: Places,
  home: string,
  previous: Record<string, string>,
): Promise<AiOutcome> {
  const outcome: AiOutcome = { written: { ...previous }, done: [], failed: [], backedUp: false };
  const backup = (path: string) => {
    const to = places.join(writer.backupFolder, backupName(home, path, places));
    writer.copy(path, to);
    outcome.backedUp = true;
  };
  const setPaseo = async (path: string, value: unknown) => {
    const result = await writer.paseo(['daemon', 'config', 'set', path, JSON.stringify(value)]);
    if (result.code !== 0) throw new Error(`paseo daemon config set ${path}`);
  };
  for (const row of pendingRows(rows)) {
    const { apply } = row;
    if (!apply) continue;
    try {
      if (apply.kind === 'file') {
        if (writer.read(apply.path) !== undefined) backup(apply.path);
        writer.write(apply.path, apply.text);
        if (apply.hash) outcome.written[row.id] = apply.hash;
      } else if (apply.kind === 'skill' || apply.kind === 'withdraw') {
        // Every file found in the folder, the user's own included; none when it is not there.
        for (const folder of [
          apply.kind === 'skill' ? apply.folder : undefined,
          apply.former?.folder,
        ]) {
          if (!folder) continue;
          for (const relative of writer.filesUnder(folder))
            backup(places.join(folder, ...relative.split('/')));
        }
        if (apply.kind === 'skill') {
          const hashes: Record<string, string> = {};
          for (const [relative, text] of apply.files) {
            writer.write(places.join(apply.folder, ...relative.split('/')), text);
            hashes[relative] = sha256Hex(text);
          }
          // Before the manifest, so one that fails is still named there and tried again.
          removeStale(apply.folder, apply.stale, writer, places);
          writer.write(
            places.join(apply.folder, SKILL_MANIFEST),
            JSON.stringify({ version: 1, files: hashes }, null, 2) + '\n',
          );
        }
        if (apply.former) {
          removeStale(apply.former.folder, apply.former.stale, writer, places);
          writer.removeEmptyFolder(apply.former.folder);
        }
      } else if (apply.kind === 'paseo-plugin') {
        for (const [relative, text] of apply.files) {
          const path = places.join(apply.folder, relative);
          if (writer.read(path) !== undefined) backup(path);
          writer.write(path, text);
        }
        const told = await writer.paseo(
          apply.register ? ['plugin', 'install', apply.folder] : ['plugin', 'reload', PASEO_PLUGIN],
        );
        // Paseo is closed, or its plugins are off: it reads the config and the files when it starts.
        if (told.code !== 0) {
          writer.log('Paseo 플러그인은 Paseo를 다음에 켤 때 적용됩니다.');
          if (apply.register) await setPaseo('plugins', apply.register);
        }
      } else {
        if (writer.read(places.paseoConfig) !== undefined) backup(places.paseoConfig);
        for (const { path, value } of apply.sets) await setPaseo(path, value);
        // A daemon that is not running reads the file when it starts; that is no failure.
        const reloaded = await writer.paseo(['reload']);
        if (reloaded.code !== 0) writer.log('Paseo가 켜져 있지 않아서 다음에 켤 때 적용됩니다.');
      }
      outcome.done.push(row.id);
      writer.log(`${rowLabel(row)}: ${row.action} (${row.target})`);
    } catch (error) {
      const message = `${rowLabel(row)}을(를) 넣지 못했습니다.`;
      writer.log(`${message} ${(error as Error).message}`);
      outcome.failed.push({ id: row.id, message });
    }
  }
  return outcome;
}
