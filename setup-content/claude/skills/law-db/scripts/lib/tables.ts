// 별표 (table) parsing. 법제처's 별표내용 holds a fixed-width box-drawing table as (nested) arrays of
// lines. Lines are cut at the column bars (│┃|) into cells, and cells that run over several lines
// are joined into logical rows. This is a fallback: when a 별표 has an attachment, the text kordoc
// takes from it is exact (attachments.ts), and search uses that instead.

import { normalizeChars, normalizeText } from './text.ts';

export function flatLines(content: unknown, out: string[] = []): string[] {
  if (Array.isArray(content)) for (const x of content) flatLines(x, out);
  else if (content != null) out.push(...String(content).split(/\r?\n/u));
  return out;
}

const BORDER = /^[─━│┃|╋┏┓┗┛┠┣┫┨┯┰┷┸┿╂┌┐└┘├┤┼┬┴╔╗╚╝╠╣╦╩╬═║\s]*$/u;
const NEW_ITEM = /^(?:[0-9]+(?:의[0-9]+)?[.．)]|[가-힣][.．)]|[①-⑳]|[a-zA-Z][.)])\s/u;

/** Drops border lines and cuts each line into columns. Cells are folded, spaces kept. */
export function parseRows(content: unknown): string[][] {
  const out: string[][] = [];
  for (const line of flatLines(content)) {
    const t = line.trim();
    if (!t || BORDER.test(t)) continue;
    const cols = t
      .replace(/^[┃│|]|[┃│|]$/gu, '')
      .split(/[┃│|]/u)
      .map((c) => normalizeChars(c).trim());
    if (cols.some(Boolean)) out.push(cols);
  }
  return out;
}

/**
 * Joins cells that run over several lines into logical rows. When the earlier line ends and the
 * next begins with Hangul they are joined without a space (the fixed width cut a word), otherwise
 * with one. A heuristic: it can be wrong.
 */
export function mergeRows(rows: string[][]): string[][] {
  const cells: string[][] = [];
  for (const cols of rows) {
    const prev = cells[cells.length - 1];
    const isNew =
      !prev ||
      prev.length !== cols.length ||
      cols.length < 2 ||
      NEW_ITEM.test(cols[0] + ' ') ||
      /^[가-힣]\.$/u.test(cols[0]);
    if (isNew) {
      cells.push([...cols]);
      continue;
    }
    cols.forEach((v, i) => {
      if (!v) return;
      const p = prev[i];
      if (!p) {
        prev[i] = v;
        return;
      }
      prev[i] = p + (/[가-힣]$/u.test(p) && /^[가-힣]/u.test(v) ? '' : ' ') + v;
    });
  }
  return cells;
}

/** Plain text for search and display: cells joined by ' │ ', one row per line. */
export function tableText(content: unknown): string {
  const cells = mergeRows(parseRows(content));
  if (cells.length && cells.some((r) => r.length > 1))
    return cells.map((r) => r.filter(Boolean).join(' │ ')).join('\n');
  return normalizeText(flatLines(content).join(' '));
}
