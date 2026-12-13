// A notice (고시) the user obtained, imported by hand. 법제처's API does not carry local
// governments' notices, so a notice the review depends on would otherwise exist only as a file.
// kordoc turns the PDF or HWP into text; the text is stored in the archive as kind `notice` with the
// original's MD5, so a changed original shows. Nothing is read or corrected by hand: the original
// file stays the authority and this is a searchable copy. Drawings in a notice are not text and are
// not imported.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Archive, RecordResult } from './archive.ts';
import { kordoc } from './attachments.ts';
import type { Converter } from './attachments.ts';
import { entryFor } from './collect.ts';

export interface NoticeInput {
  file: string;
  name: string;
  /** YYYYMMDD or YYYY-MM-DD */
  effective: string;
  issued?: string;
  number?: string;
}

export function noticeBody(input: NoticeInput, text: string, md5: string): Record<string, unknown> {
  return {
    NoticeImport: {
      고시기본정보: {
        고시명: input.name,
        시행일자: input.effective.replace(/-/gu, ''),
        발령일자: (input.issued ?? '').replace(/-/gu, ''),
        발령번호: input.number ?? '',
        원본MD5: md5,
      },
      본문: text,
    },
  };
}

export function importNotice(
  archive: Archive,
  input: NoticeInput,
  work: string,
  convert: Converter = kordoc,
): { docId: string; result: RecordResult } {
  if (!/^\d{4}-?\d{2}-?\d{2}$/u.test(input.effective))
    throw new Error('--eff는 YYYYMMDD 형식으로 주세요');
  const bytes = readFileSync(input.file);
  const md5 = createHash('md5').update(bytes).digest('hex');
  mkdirSync(work, { recursive: true });
  const box = mkdtempSync(join(work, 'notice-'));
  try {
    const output = join(box, 'output.md');
    convert(input.file, output);
    const text = readFileSync(output, 'utf8');
    const entry = entryFor('notice', input.name);
    const body = noticeBody(input, text, md5);
    const result = archive.record(entry, body, {
      effective: input.effective,
      promulgated: input.issued ?? '',
      promulgationNo: input.number ?? '',
      sourceId: md5,
      mst: '',
      via: 'import',
    });
    return { docId: entry.docId, result };
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}
