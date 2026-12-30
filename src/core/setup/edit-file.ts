import { createHash } from 'node:crypto';
import type { InstallFiles } from './install-deps.ts';

// Changing a file that is not all ours: read it only when it can be written back whole, change only
// our part, and keep a backup from before the first change.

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
 * Whether decoding and encoding again gives the same bytes. When it does not (UTF-16, CP949), a write
 * would destroy the rest. A NUL byte counts too, because UTF-16 without a byte order mark can pass
 * that test.
 */
export const isPlainText = (bytes: Buffer) =>
  !bytes.includes(0) && Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes);

/** A JSON file that a person may have written; undefined when it is no JSON or no plain text. */
export function parseJson(bytes: Buffer): unknown {
  if (!isPlainText(bytes)) return undefined;
  try {
    return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

/**
 * A file this code may rewrite. `missing` is only a file that does not exist; `read-error` could be
 * anything, and must not be taken for an empty file. `not-text`: see isPlainText.
 */
export function readForEdit(files: InstallFiles, path: string) {
  let bytes: Buffer | undefined;
  try {
    bytes = files.read(path);
  } catch {
    return { state: 'read-error' as const };
  }
  if (!bytes) return { state: 'missing' as const };
  if (!isPlainText(bytes)) return { state: 'not-text' as const };
  return { state: 'text' as const, text: bytes.toString('utf8') };
}

/** Only a change gets here. The backup is of the file before the first change, so it is kept after. */
export function writeWithBackup(files: InstallFiles, path: string, text: string) {
  const backup = path + BACKUP_SUFFIX;
  if (!files.read(backup)) files.copy(path, backup);
  files.write(path, text);
}

/** JSON for the place of `bytes`, with the indentation, the line ends and the byte order mark of those. */
export function jsonLike(bytes: Buffer | undefined, value: unknown) {
  const source = bytes?.toString('utf8') ?? '';
  const indent = /^([ \t]+)"/m.exec(source)?.[1] ?? '  ';
  const text = JSON.stringify(value, null, indent) + '\n';
  const mark = source.startsWith('\uFEFF') ? '\uFEFF' : '';
  return mark + (source.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text);
}

export function sha256Hex(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}
