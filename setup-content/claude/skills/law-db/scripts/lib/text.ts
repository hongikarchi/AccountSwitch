// Law text normalisation. Fetching, normalising, indexing and querying all use these rules.
//
// 법제처 text mixes several code points for the same character (middle dots ㆍ/·, dash variants,
// Unicode spaces). Order: NFC, Unicode spaces to ASCII, one dash, one middle dot, § to 제.
// (The order follows the normalisation step of legalize-kr and korean-law-mcp (MIT); no code copied.)

/** The middle dot that dominates law text (U+318D). Every variant is folded into it. */
export const MIDDLE_DOT = 'ㆍ';
const MIDDLE_DOT_VARIANTS = /[·・･‧∙⋅]/gu;
const DASH_VARIANTS = /[‐‑‒–—―﹘﹣－]/gu;
const SPACE_VARIANTS = /[  -​  　]/gu;

/** Character-level folding. Keeps the meaning; does not squeeze spaces (table columns stay aligned). */
export function normalizeChars(input: unknown): string {
  return String(input ?? '')
    .normalize('NFC')
    .replace(SPACE_VARIANTS, ' ')
    .replace(DASH_VARIANTS, '-')
    .replace(MIDDLE_DOT_VARIANTS, MIDDLE_DOT)
    .replace(/§\s*/gu, '제');
}

/** For body text: character folding plus squeezed spaces. */
export function normalizeText(input: unknown): string {
  return normalizeChars(input).replace(/\s+/gu, ' ').trim();
}

/**
 * A law name as the key used in references: no spaces, one middle dot.
 * `건축법 시행령` → `건축법시행령`, `피난·방화` → `피난ㆍ방화`.
 */
export function docKey(name: unknown): string {
  return normalizeChars(name).replace(/\s+/gu, '');
}

/** For comparing names (aliases, search hits): no spaces, middle dots, brackets or full stops. */
export function matchKey(name: unknown): string {
  return normalizeChars(name)
    .replace(/[\s()（）ㆍ.,]/gu, '')
    .toLowerCase();
}

/**
 * Hangul two-letter grams. FTS5's unicode61 tokenizer keeps a Hangul word whole, so `부설주차장을`
 * is never found by `주차`. Two-letter grams inside each word, plus the gram across a single
 * space between two words (last letter + first letter), so `공개 공지` and `공개공지` both match.
 * A trigram tokenizer cannot index words shorter than three letters (주차, 높이, 대지 …).
 */
export function bigrams(input: unknown): string {
  const s = String(input ?? '');
  const out: string[] = [];
  const words: { w: string; at: number }[] = [];
  for (const m of s.matchAll(/[가-힣]{2,}/gu)) {
    const w = m[0];
    words.push({ w, at: m.index ?? 0 });
    for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));
  }
  for (let i = 1; i < words.length; i++) {
    const a = words[i - 1];
    const b = words[i];
    const gapAt = a.at + a.w.length;
    if (b.at - gapAt !== 1 || s.charAt(gapAt) !== ' ') continue;
    out.push(a.w.slice(-1) + b.w.charAt(0));
  }
  return out.join(' ');
}

/** Common one-letter particles at the end of a word. */
const PARTICLE = /[을를이가은는의에로와과도]$/u;

/**
 * Drops one trailing particle from Hangul words of three letters or more: `주차장을` → `주차장`.
 * Requiring the particle's gram (`장을`) would miss text with another particle (`부설주차장은`).
 */
export function stripParticles(query: string): string {
  return query.replace(/[가-힣]{3,}/gu, (w) => (PARTICLE.test(w) ? w.slice(0, -1) : w));
}

/**
 * A query as an FTS expression on the gram column: every gram of the query without particles (AND).
 * No gram across a word whose particle was dropped (the text may hold another particle there).
 * Null when the query has no Hangul gram.
 */
export function bigramQuery(query: string): string | null {
  const out: string[] = [];
  let cut = false;
  for (const w of normalizeText(query).split(' ')) {
    // '|' is not Hangul, so bigrams makes no cross-word gram there.
    if (cut) out.push('|');
    const stripped = stripParticles(w);
    cut = stripped !== w;
    out.push(stripped);
  }
  const grams = [...new Set(bigrams(out.join(' ')).split(' ').filter(Boolean))];
  if (!grams.length) return null;
  return grams.map((g) => `"${g}"`).join(' AND ');
}

/** `20260101`, `2026-01-01` or `2026. 1. 1.` → `2026-01-01`; anything else → null. */
export function isoDate(input: unknown): string | null {
  const s = String(input ?? '').trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return s;
  m = /^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return null;
}
