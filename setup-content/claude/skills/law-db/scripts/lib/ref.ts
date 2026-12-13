// Article references (refs).
//
//   laws and administrative rules: law:<doc key>/제N조[의M][/①][/N[의M]][/가]
//                                  law:<doc key>/별표N[의M]      law:<doc key>/부칙<promulgation no>[/제N조]
//   ordinances:                    ordin:<local government>/<doc key>/제N조[/①]  (별표, 부칙 the same way)
//
// The doc key is the official name without spaces, middle dots folded to ㆍ (text.ts docKey).
// Abbreviations resolve to the official key (aliases.ts). A stored ref is always in this form, so
// it may differ from the ref that was asked for.

import { docKey, normalizeChars } from './text.ts';

export type RefScheme = 'law' | 'ordin';

export interface ParsedRef {
  scheme: RefScheme;
  /** The local government key of an ordinance; null for a law. */
  region: string | null;
  doc: string;
  /** Path inside the document: ['제61조', '①', '2', '가']. May be empty (the whole document). */
  path: string[];
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

/** Paragraph number (from 1) → ①; above 20 → <N>. */
export function paraMark(no: number): string {
  return no >= 1 && no <= 20 ? CIRCLED[no - 1] : `<${no}>`;
}

/** ① → 1, <21> → 21, else null. */
export function paraNumber(mark: string): number | null {
  const i = CIRCLED.indexOf(mark);
  if (i >= 0) return i + 1;
  const m = /^<(\d+)>$/.exec(mark);
  return m ? Number(m[1]) : null;
}

/** Document id: `law:<doc key>` or `ordin:<region>/<doc key>`. */
export function docId(scheme: RefScheme, doc: string, region: string | null = null): string {
  return scheme === 'ordin' ? `ordin:${docKey(region)}/${docKey(doc)}` : `law:${docKey(doc)}`;
}

export function buildRef(
  scheme: RefScheme,
  doc: string,
  path: string[],
  region: string | null = null,
): string {
  return [docId(scheme, doc, region), ...path].join('/');
}

/** One path segment in stored form: no spaces (`제 61 조` → `제61조`, `별표 1` → `별표1`). */
function canonicalSegment(seg: string): string {
  return normalizeChars(seg).replace(/\s+/gu, '');
}

/**
 * A ref as typed → its stored form. Absorbs spacing and middle-dot differences in the name, and
 * (with `resolveLaw`) abbreviations. Also accepts a sentence-like form for one article:
 * `건축법 제61조 제1항 제2호 가목` → law:건축법/제61조/①/2/가. Null when it is neither.
 */
export function parseRef(
  input: string,
  resolveLaw: (name: string) => string = docKey,
): ParsedRef | null {
  const raw = normalizeChars(input).trim();
  const m = /^(law|ordin):(.+)$/u.exec(raw);
  if (!m) return parseSpoken(raw, resolveLaw);
  const scheme = m[1] as RefScheme;
  const parts = m[2].split('/').map((p) => p.trim());
  if (parts.some((p) => !p)) return null;
  if (scheme === 'ordin') {
    if (parts.length < 2) return null;
    const [region, doc, ...path] = parts;
    return { scheme, region: docKey(region), doc: docKey(doc), path: path.map(canonicalSegment) };
  }
  const [doc, ...path] = parts;
  return { scheme, region: null, doc: resolveLaw(doc), path: path.map(canonicalSegment) };
}

/** `건축법 시행령 제86조 제1항` / `건축법 제61조의2` / `주차장법 시행령 별표 1` → a law ref. */
function parseSpoken(raw: string, resolveLaw: (name: string) => string): ParsedRef | null {
  const m =
    /^(.+?)\s*(제\s*\d+\s*조(?:\s*의\s*\d+)?|별표\s*\d+(?:\s*의\s*\d+)?)\s*(?:제\s*(\d+)\s*항)?\s*(?:제\s*(\d+(?:\s*의\s*\d+)?)\s*호)?\s*(?:([가-힣])\s*목)?$/u.exec(
      raw,
    );
  if (!m) return null;
  const path = [canonicalSegment(m[2])];
  if (m[3]) path.push(paraMark(Number(m[3])));
  if (m[4]) path.push(canonicalSegment(m[4]));
  if (m[5]) path.push(m[5]);
  return { scheme: 'law', region: null, doc: resolveLaw(m[1]), path };
}

export function formatRef(p: ParsedRef): string {
  return buildRef(p.scheme, p.doc, p.path, p.region);
}

/**
 * A human label: ['제61조','①'] → '제61조 제1항', ['제61조','①','2','가'] → '제61조 제1항 제2호 가목',
 * ['별표1'] → '별표 1', ['부칙20240101'] → '부칙(20240101)'.
 */
export function articleLabel(path: string[]): string {
  const out: string[] = [];
  for (const [i, seg] of path.entries()) {
    let m: RegExpExecArray | null;
    if (i === 0 && (m = /^(별표|별도)(\d+(?:의\d+)?)(-\d+)?$/u.exec(seg))) {
      out.push(`${m[1]} ${m[2]}${m[3] ?? ''}`);
    } else if (i === 0 && (m = /^부칙(.+)$/u.exec(seg))) {
      out.push(`부칙(${m[1]})`);
    } else if (/^제\d+조(?:의\d+)?(-\d+)?$/u.test(seg)) {
      out.push(seg);
    } else if (paraNumber(seg.replace(/-\d+$/u, '')) !== null) {
      out.push(`제${paraNumber(seg.replace(/-\d+$/u, ''))}항`);
    } else if ((m = /^(\d+(?:의\d+)?)(-\d+)?$/u.exec(seg))) {
      out.push(`제${m[1]}호`);
    } else if ((m = /^([가-힣](?:의\d+)?)(-\d+)?$/u.exec(seg))) {
      out.push(`${m[1]}목`);
    } else {
      out.push(seg);
    }
  }
  return out.join(' ');
}

export type SourceKind = 'law' | 'admrul' | 'ordin' | 'notice';

/**
 * The 법제처 page of a document. Laws link down to the article; administrative rules and
 * ordinances to the document only (their pages take no article anchor, and an administrative
 * rule under /법령/ is a 404). A notice imported by hand has no 법제처 page.
 */
export function sourceUrlFor(kind: SourceKind, name: string, path: string[]): string | null {
  const plain = name.replace(/\s+/gu, '');
  if (kind === 'notice') return null;
  if (kind === 'admrul') return encodeURI(`https://www.law.go.kr/행정규칙/${plain}`);
  if (kind === 'ordin') return encodeURI(`https://www.law.go.kr/자치법규/${plain}`);
  const article = /^제\d+조(?:의\d+)?$/u.test(path[0] ?? '') ? `/${path[0]}` : '';
  return encodeURI(`https://www.law.go.kr/법령/${plain}${article}`);
}
