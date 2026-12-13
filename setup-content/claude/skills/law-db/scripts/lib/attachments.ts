// 별표 attachments → text. Ordinances often send a 별표 with an empty body and only an HWP link,
// and a law's 별표 body is a fixed-width box table whose line breaks cut words. The attached file is
// a real table, so its text (kordoc → Markdown) is exact and replaces the box-table text in search.
//
// The download is an unauthenticated GET on law.go.kr (not the DRF API, no OC). Downloaded files are
// untrusted: each goes into a new empty folder, is converted by kordoc there, and only the Markdown
// is kept. kordoc runs through npx, which needs a shell on Windows; every argument is a path this
// module made, quoted.

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { HEADERS } from './drf.ts';

export const KORDOC = 'kordoc@4';

export interface TableIndexEntry {
  ref: string;
  file: string;
  source: string;
  bytes: number;
  /** hash of the unit the attachment belongs to: a new version re-downloads */
  hash: string;
  fetchedAt: string;
}

export type Converter = (input: string, output: string) => void;

/** kordoc through npx. Throws with kordoc's message when it fails. */
export const kordoc: Converter = (input, output) => {
  const win = process.platform === 'win32';
  const q = (s: string) => (win ? `"${s}"` : s);
  // On Windows npx is a .cmd and needs a shell; the command is one string of paths this module made.
  const r = win
    ? spawnSync(`npx -y ${KORDOC} ${q(input)} -o ${q(output)}`, {
        shell: true,
        encoding: 'utf8',
        timeout: 180_000,
      })
    : spawnSync('npx', ['-y', KORDOC, input, '-o', output], {
        encoding: 'utf8',
        timeout: 180_000,
      });
  if (r.status !== 0 || !existsSync(output))
    throw new Error(
      `kordoc 실패: ${String(r.stderr || r.error?.message || r.status).slice(0, 200)}`,
    );
};

/** Markdown from kordoc → plain text for the index (image lines, table rules and marks dropped). */
export function markdownText(md: string): string {
  return md
    .replace(/^!\[[^\]]*\]\([^)]*\)$/gmu, '')
    .replace(/\|\s*-{3,}[-\s|]*\|/gu, ' ')
    .replace(/<br\s*\/?>/giu, ' ')
    .replace(/<\/?(?:table|tr|td|th|thead|tbody)[^>]*>/giu, ' ')
    .replace(/[|#*`]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/gu, '_').slice(0, 80);

function extensionOf(url: string, contentType: string | null, bytes: Buffer): string {
  if (bytes.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (bytes.subarray(0, 2).toString('latin1') === 'PK') return 'hwpx';
  if (/pdf/iu.test(contentType ?? '') || /pdf/iu.test(url)) return 'pdf';
  return 'hwp';
}

/**
 * Downloads one attachment into a new empty folder under `work`, converts it, stores the Markdown
 * at `<tables>/<doc>/<unit>.md`, and removes the download.
 */
export async function convertAttachment(
  unit: { ref: string; attachment: string; hash: string },
  dirs: { tables: string; work: string },
  options: { fetch?: typeof fetch; convert?: Converter } = {},
): Promise<TableIndexEntry> {
  const doFetch = options.fetch ?? fetch;
  const convert = options.convert ?? kordoc;
  const url = unit.attachment;
  if (!/^https:\/\/(www\.)?law\.go\.kr\//u.test(url))
    throw new Error(`법제처 주소가 아닌 첨부: ${url}`);
  const response = await doFetch(url, { headers: HEADERS, signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`첨부 HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 1000) throw new Error(`첨부를 받지 못함 (${bytes.length}B)`);
  mkdirSync(dirs.work, { recursive: true });
  const box = mkdtempSync(join(dirs.work, 'attachment-'));
  try {
    const input = join(
      box,
      `input.${extensionOf(url, response.headers.get('content-type'), bytes)}`,
    );
    writeFileSync(input, bytes);
    const output = join(box, 'output.md');
    convert(input, output);
    const [docPart, ...rest] = unit.ref.split('/');
    const folder = join(dirs.tables, safeName(docPart.replace(/^(law|ordin):/u, '')));
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${safeName(rest.join('_'))}.md`);
    writeFileSync(file, readFileSync(output, 'utf8'));
    return {
      ref: unit.ref,
      file,
      source: url,
      bytes: bytes.length,
      hash: unit.hash,
      fetchedAt: new Date().toISOString(),
    };
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

export function readTableIndex(file: string): Record<string, TableIndexEntry> {
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, TableIndexEntry>)
    : {};
}

/** ref → text of every converted attachment still on disk. */
export function tableTexts(index: Record<string, TableIndexEntry>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [ref, e] of Object.entries(index))
    if (existsSync(e.file) && statSync(e.file).size > 0)
      out.set(ref, markdownText(readFileSync(e.file, 'utf8')));
  return out;
}
