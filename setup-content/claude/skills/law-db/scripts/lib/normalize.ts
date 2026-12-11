// A 법제처 body answer → unit records. Deterministic, no model: the same answer gives the same units.
// Laws (조문단위, 항, 호, 목), ordinances (paragraphs and items written inside the article's text),
// administrative rules (조문내용 strings), 별표 and 부칙. The traps it guards against are tested
// in tests/normalize.test.ts.

import { createHash } from 'node:crypto';
import { articleLabel, docId as makeDocId, paraMark } from './ref.ts';
import type { RefScheme } from './ref.ts';
import { isoDate, normalizeText } from './text.ts';
import { rawMeta } from './meta.ts';
import type { RawMeta } from './meta.ts';
import { flatLines, mergeRows, parseRows, tableText } from './tables.ts';

export type UnitKind = 'article' | 'para' | 'item' | 'sub' | 'table' | 'addenda';

export interface Unit {
  ref: string;
  kind: UnitKind;
  parentRef: string | null;
  ord: number;
  label: string;
  title: string;
  chapter: string | null;
  /** This unit with all units below it (an article's own text is often its title only). */
  text: string;
  /** This unit's own text (for relations). */
  ownText: string;
  artEffective: string | null;
  deleted: boolean;
  bodyMissing: boolean;
  attachment: string | null;
  hash: string;
}

export interface NormalizedDoc {
  docId: string;
  scheme: RefScheme;
  name: string;
  region: string | null;
  meta: RawMeta;
  /** ISO date */
  effective: string;
  promulgated: string | null;
  promulgationNo: string | null;
  units: Unit[];
  /** Places where the text used one number twice (the later one gets -2). */
  collisions: string[];
}

/** Raise when the rules that make units or relations change: `build` then redoes every document. */
export const NORMALIZER_VERSION = 1;

export const sha = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12);
const arr = <T>(x: T | T[] | null | undefined): T[] =>
  x == null ? [] : Array.isArray(x) ? x : [x];
const clean = normalizeText;
const str = (x: unknown): string => (x == null ? '' : String(x)).trim();

const DELETED =
  /^(?:제\d+조(?:의\d+)?|[①-⑳]|\d+(?:의\d+)?\.|[가-힣]\.)?\s*(?:\([^)]*\)\s*)?삭제\s*(?:<[^>]*>)?\s*$/u;

type NewUnit = Omit<Unit, 'ord' | 'hash' | 'text' | 'label' | 'deleted'> & {
  label?: string;
  deleted?: boolean;
};

export interface Builder {
  docId: string;
  units: Unit[];
  add(u: NewUnit): Unit;
}

export function builder(docId: string): Builder {
  const units: Unit[] = [];
  return {
    docId,
    units,
    add(u) {
      const path = u.ref.slice(docId.length + 1).split('/');
      const unit: Unit = {
        ...u,
        label: u.label ?? articleLabel(path),
        ord: units.length,
        text: u.ownText,
        deleted: u.deleted ?? DELETED.test(u.ownText),
        hash: '',
      };
      units.push(unit);
      return unit;
    },
  };
}

/** Joins the text of lower units upward and hashes. 부칙 are not joined (their lines are as written). */
export function assemble(units: Unit[]): void {
  const children = new Map<string, Unit[]>();
  for (const u of units) {
    if (!u.parentRef) continue;
    const list = children.get(u.parentRef) ?? [];
    list.push(u);
    children.set(u.parentRef, list);
  }
  const memo = new Map<string, string>();
  const full = (u: Unit): string => {
    const hit = memo.get(u.ref);
    if (hit !== undefined) return hit;
    const kids = u.kind === 'addenda' ? [] : (children.get(u.ref) ?? []);
    const text = [u.ownText, ...kids.map(full)].filter(Boolean).join(' ');
    memo.set(u.ref, text);
    return text;
  };
  for (const u of units) {
    u.text = full(u);
    u.hash = sha(u.text);
  }
}

/** Refs must be unique. When the text uses one number twice, the later one gets -2 and both stay. */
export function decollide(units: Unit[]): string[] {
  const seen = new Set<string>();
  const renamed = new Map<string, string>();
  const hits: string[] = [];
  for (const u of units) {
    if (u.parentRef && renamed.has(u.parentRef)) {
      const parent = renamed.get(u.parentRef)!;
      u.ref = parent + u.ref.slice(u.parentRef.length);
      u.parentRef = parent;
    }
    if (!seen.has(u.ref)) {
      seen.add(u.ref);
      continue;
    }
    let i = 2;
    while (seen.has(`${u.ref}-${i}`)) i++;
    const next = `${u.ref}-${i}`;
    hits.push(`${u.ref} → ${next}`);
    renamed.set(u.ref, next);
    u.ref = next;
    seen.add(next);
  }
  return hits;
}

function tableNumber(b: Record<string, unknown>): string {
  const no = String(parseInt(str(b['별표번호']) || '0', 10));
  const branch = str(b['별표가지번호']);
  return branch && branch !== '00' && branch !== '0' ? `${no}의${parseInt(branch, 10)}` : no;
}

function absolute(link: string): string {
  return /^https?:\/\//u.test(link)
    ? link.replace(/^http:/u, 'https:')
    : `https://www.law.go.kr${link}`;
}

function normalizeTables(b: Builder, root: Record<string, unknown>, ordinance: boolean): void {
  const list = arr(
    (root['별표'] as Record<string, unknown> | undefined)?.['별표단위'] ?? root['별표단위'],
  ) as Record<string, unknown>[];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const title = clean(t['별표제목']);
    const gubun = clean(t['별표구분']);
    const content = t['별표내용'];
    const flat = clean(flatLines(content).join(' '));
    // Ordinances (ELIS) send a real 별표 as 별표구분='서식' with an empty body. A title that starts
    // with [별표 N] is a 별표 whatever the 구분 says.
    const isRealTable = /^\s*[[<［]?\s*별[표도]/u.test(title) || /^별[표도]$/u.test(gubun);
    const isForm = !isRealTable && (/서식/u.test(gubun) || /^\s*\[?별지/u.test(`${title} ${flat}`));
    if (isForm) continue;
    const series = /별도/u.test(gubun) ? '별도' : '별표';
    let no = tableNumber(t);
    if (ordinance) {
      // An ordinance's 별표번호 is a list position that differs from the number in the title.
      // People cite the title's number.
      const m = /^\s*[[<［]?\s*별[표도]\s*(\d+)(?:\s*의\s*(\d+))?/u.exec(title);
      if (m) no = m[1] + (m[2] ? `의${m[2]}` : '');
    }
    const rows = parseRows(content);
    const body = mergeRows(rows).length ? tableText(content) : flat;
    const link =
      str(t['별표서식PDF파일링크']) || str(t['별표서식파일링크']) || str(t['별표첨부파일명']);
    b.add({
      ref: `${b.docId}/${series}${no}`,
      kind: 'table',
      parentRef: null,
      title,
      chapter: null,
      ownText: body || title,
      artEffective: null,
      bodyMissing: !body,
      attachment: link ? absolute(link) : null,
    });
  }
}

interface AddendaPart {
  no: unknown;
  date: unknown;
  body: unknown;
  /** The 부칙 articles came run together in one string (ELIS): split before '제N조 ('. */
  joined: boolean;
}

/**
 * A 부칙 object → one part per 부칙. Laws send one object per 부칙; ordinances (ELIS) send one
 * object whose 부칙공포번호, 부칙공포일자 and 부칙내용 are parallel arrays, paired here by position.
 */
function addendaParts(a: Record<string, unknown>): AddendaPart[] {
  const nos = a['부칙공포번호'];
  const dates = a['부칙공포일자'];
  const bodies = a['부칙내용'];
  if (!Array.isArray(nos) && !Array.isArray(dates))
    return [{ no: nos, date: dates, body: bodies, joined: false }];
  const n = Math.max(Array.isArray(nos) ? nos.length : 0, Array.isArray(dates) ? dates.length : 0);
  const at = (x: unknown, i: number) => (Array.isArray(x) ? x[i] : undefined);
  const out: AddendaPart[] = [];
  for (let i = 0; i < n; i++)
    out.push({
      no: at(nos, i),
      date: at(dates, i),
      body: Array.isArray(bodies) && bodies.length === n ? bodies[i] : undefined,
      joined: true,
    });
  return out;
}

/** 부칙: ref = <doc>/부칙<promulgation no>[/제N조], the date when there is no number. All of them: they decide when a change applies. */
function normalizeAddenda(b: Builder, root: Record<string, unknown>): void {
  const list = arr(
    (root['부칙'] as Record<string, unknown> | undefined)?.['부칙단위'] ?? root['부칙'],
  ) as Record<string, unknown>[];
  for (const a of list.flatMap((x) => (x && typeof x === 'object' ? addendaParts(x) : []))) {
    const no = clean(a.no) || clean(a.date);
    if (!no) continue;
    const lines = flatLines(a.body)
      .flatMap((l) => (a.joined ? String(l).split(/(?=제\d+조(?:의\d+)?\s*\()/u) : [l]))
      .map(clean)
      .filter(Boolean);
    if (!lines.length) continue;
    const head = b.add({
      ref: `${b.docId}/부칙${no}`,
      kind: 'addenda',
      parentRef: null,
      title: lines[0].slice(0, 60),
      chapter: null,
      ownText: lines.join(' '),
      artEffective: isoDate(a.date),
      bodyMissing: false,
      attachment: null,
      deleted: false,
    });
    for (const line of lines) {
      const m = /^제(\d+)조(?:의(\d+))?\s*\(([^)]*)\)/u.exec(line);
      if (!m) continue;
      b.add({
        ref: `${head.ref}/제${m[1]}조${m[2] ? `의${m[2]}` : ''}`,
        kind: 'addenda',
        parentRef: head.ref,
        title: m[3],
        chapter: null,
        ownText: line,
        artEffective: head.artEffective,
        bodyMissing: false,
        attachment: null,
        deleted: false,
      });
    }
  }
}

const hoNo = (s: string): string | null => /^(\d+(?:의\d+)?)\./u.exec(s)?.[1] ?? null;
const mokNo = (s: string): string | null => /^([가-힣](?:의\d+)?)\./u.exec(s)?.[1] ?? null;
const paraOf = (s: string): string | null =>
  /^[①-⑳]/u.exec(s)?.[0] ?? (/^<(\d+)>/u.exec(s) ? `<${/^<(\d+)>/u.exec(s)![1]}>` : null);

function normalizeLawBody(b: Builder, root: Record<string, unknown>): void {
  let chapter: string | null = null;
  const articles = arr(
    (root['조문'] as Record<string, unknown> | undefined)?.['조문단위'],
  ) as Record<string, unknown>[];
  for (const u of articles) {
    if (str(u['조문여부']) !== '조문') {
      chapter = clean(u['조문내용']) || chapter;
      continue;
    }
    const branch = str(u['조문가지번호']);
    const art = `제${str(u['조문번호'])}조${branch && branch !== '0' ? `의${branch}` : ''}`;
    const artRef = `${b.docId}/${art}`;
    const title = clean(u['조문제목']);
    const artEffective = isoDate(u['조문시행일자']);
    const base = { title, chapter, artEffective, bodyMissing: false, attachment: null };
    b.add({
      ref: artRef,
      kind: 'article',
      parentRef: null,
      ownText: clean(u['조문내용']),
      ...base,
    });
    for (const h of arr(u['항']) as Record<string, unknown>[]) {
      const ptext = clean(h['항내용']);
      const mark =
        paraOf(ptext) ??
        (str(h['항번호'])
          ? paraMark(parseInt(str(h['항번호']).replace(/\D/gu, '') || '0', 10))
          : null);
      let parent = artRef;
      if (mark && (ptext || arr(h['호']).length)) {
        parent = `${artRef}/${mark}`;
        b.add({ ref: parent, kind: 'para', parentRef: artRef, ownText: ptext, ...base });
      }
      for (const ho of arr(h['호']) as Record<string, unknown>[]) {
        const htext = clean(ho['호내용']);
        const n = hoNo(htext) ?? str(ho['호번호']).replace(/\.$/u, '');
        if (!n) continue;
        const hRef = `${parent}/${n}`;
        b.add({ ref: hRef, kind: 'item', parentRef: parent, ownText: htext, ...base });
        for (const mk of arr(ho['목']) as Record<string, unknown>[]) {
          const mtext = clean(flatLines(mk['목내용']).join(' '));
          const m = mokNo(mtext) ?? str(mk['목번호']).replace(/\.$/u, '');
          if (!m) continue;
          b.add({ ref: `${hRef}/${m}`, kind: 'sub', parentRef: hRef, ownText: mtext, ...base });
        }
      }
    }
  }
}

/** Amendment notes (<개정 2019. 7. 18.>, [전문개정 …], [본조신설 …]): masked so their dates are not read as items. */
const AMENDMENT_NOTE = /<[^<>]*\d{4}\s*\.[^<>]*>|\[[^[\]]*\d{4}\s*\.[^[\]]*\]/gu;

/**
 * Items inside plain text: 'N. ' or 'N의M. '. Amendment notes are skipped (a date '2019. 7. 18.'
 * once became items), and only numbers in sequence from 1 are taken (the same number with 의M, or
 * the next). Text between taken items belongs to the item before.
 */
export function plainItems(text: string): { no: string; start: number; body: string }[] {
  const masked = text.replace(AMENDMENT_NOTE, (s) => s.replace(/\d/gu, '#'));
  const candidates: {
    no: string;
    base: number;
    branch: boolean;
    start: number;
    bodyStart: number;
  }[] = [];
  for (const m of masked.matchAll(/(^|\s)(\d{1,3})(의\d+)?\.\s/gu)) {
    const start = (m.index ?? 0) + m[1].length;
    candidates.push({
      no: m[2] + (m[3] ?? ''),
      base: Number(m[2]),
      branch: Boolean(m[3]),
      start,
      bodyStart: (m.index ?? 0) + m[0].length,
    });
  }
  const accepted: typeof candidates = [];
  for (const c of candidates) {
    const prev = accepted.at(-1);
    const next = prev
      ? c.branch
        ? c.base === prev.base
        : c.base === prev.base + 1
      : c.base === 1 && !c.branch;
    if (next) accepted.push(c);
  }
  return accepted.map((c, i) => ({
    no: c.no,
    start: c.start,
    body: clean(text.slice(c.bodyStart, accepted[i + 1]?.start ?? text.length)),
  }));
}

/** One plain article (ordinance, administrative rule, notice) → paragraphs and items. */
export function splitPlainArticle(
  b: Builder,
  artRef: string,
  title: string,
  chapter: string | null,
  full: string,
): void {
  const head = full.split(/(?=[①-⑳])/u);
  const paras = head.filter((x) => /^[①-⑳]/u.test(x));
  // The article's own text runs to the first paragraph (its title line); all of it when none.
  const own = paras.length ? head[0].trim() : full;
  const base = { title, chapter, artEffective: null, bodyMissing: false, attachment: null };
  const article = b.add({ ref: artRef, kind: 'article', parentRef: null, ownText: own, ...base });
  const items = (parent: string, text: string): string => {
    const found = plainItems(text);
    if (!found.length) return text;
    for (const m of found) {
      if (m.body.length < 2) continue;
      b.add({
        ref: `${parent}/${m.no}`,
        kind: 'item',
        parentRef: parent,
        ownText: `${m.no}. ${m.body}`,
        ...base,
      });
    }
    return text.slice(0, found[0].start).trim();
  };
  if (!paras.length) {
    article.ownText = items(artRef, own);
    return;
  }
  for (const p of paras) {
    const pRef = `${artRef}/${p[0]}`;
    const para = b.add({ ref: pRef, kind: 'para', parentRef: artRef, ownText: clean(p), ...base });
    para.ownText = items(pRef, clean(p));
  }
}

function normalizeOrdinBody(b: Builder, root: Record<string, unknown>): void {
  let chapter: string | null = null;
  for (const u of arr((root['조문'] as Record<string, unknown> | undefined)?.['조']) as Record<
    string,
    unknown
  >[]) {
    const raw6 = Array.isArray(u['조문번호'])
      ? str((u['조문번호'] as unknown[])[0])
      : str(u['조문번호']);
    if (str(u['조문여부']) !== 'Y') {
      chapter = clean(u['조내용']) || chapter;
      continue;
    }
    // Ordinance article numbers are six digits: four for the article, two for its branch.
    const n = parseInt(raw6.slice(0, 4), 10);
    const br = parseInt(raw6.slice(4, 6) || '0', 10);
    if (!n) continue;
    const art = `제${n}조${br ? `의${br}` : ''}`;
    const full = clean(u['조내용']);
    const title = clean(u['조제목']) || /^제\d+조(?:의\d+)?\(([^)]+)\)/u.exec(full)?.[1] || '';
    splitPlainArticle(b, `${b.docId}/${art}`, title, chapter, full);
  }
}

function normalizeAdmrulBody(b: Builder, root: Record<string, unknown>): void {
  for (const t of arr(root['조문내용']).flat() as unknown[]) {
    const full = clean(t);
    const m = /^제(\d+)조(?:의(\d+))?\s*\(([^)]*)\)/u.exec(full);
    if (!m) continue;
    splitPlainArticle(b, `${b.docId}/제${m[1]}조${m[2] ? `의${m[2]}` : ''}`, m[3], null, full);
  }
}

/**
 * A notice's text (from kordoc's Markdown): articles when it is written in 제N조, else its
 * top-level numbered items, else one unit `전문`. Markdown marks are dropped; the text is not
 * corrected by hand, the original file stays the authority.
 */
function normalizeNoticeBody(b: Builder, root: Record<string, unknown>): void {
  const text = clean(
    String(root['본문'] ?? '')
      .replace(/^!\[[^\]]*\]\([^)]*\)$/gmu, ' ')
      .replace(/\|\s*-{3,}[-\s|]*\|/gu, ' ')
      .replace(/<br\s*\/?>/giu, ' ')
      .replace(/<\/?(?:table|tr|td|th|thead|tbody)[^>]*>/giu, ' ')
      .replace(/[|#*`]/gu, ' '),
  );
  const parts = text.split(/(?=제\d+조(?:의\d+)?\s*\()/u);
  const articles = parts.filter((p) => /^제\d+조(?:의\d+)?\s*\(/u.test(p));
  if (articles.length) {
    for (const p of articles) {
      const m = /^제(\d+)조(?:의(\d+))?\s*\(([^)]*)\)/u.exec(p)!;
      splitPlainArticle(
        b,
        `${b.docId}/제${m[1]}조${m[2] ? `의${m[2]}` : ''}`,
        m[3],
        null,
        clean(p),
      );
    }
    return;
  }
  const items = plainItems(text);
  if (items.length >= 2) {
    for (const it of items)
      b.add({
        ref: `${b.docId}/${it.no}`,
        kind: 'article',
        parentRef: null,
        label: `${it.no}.`,
        title: it.body.slice(0, 40),
        chapter: null,
        ownText: `${it.no}. ${it.body}`,
        artEffective: null,
        bodyMissing: false,
        attachment: null,
      });
    return;
  }
  b.add({
    ref: `${b.docId}/전문`,
    kind: 'article',
    parentRef: null,
    label: '전문',
    title: '',
    chapter: null,
    ownText: text,
    artEffective: null,
    bodyMissing: false,
    attachment: null,
  });
}

export interface NormalizeContext {
  /** The stored document id; made from the answer's name when absent. */
  docId?: string;
}

/** One body answer → unit records. */
export function normalizeRaw(
  raw: Record<string, unknown>,
  context: NormalizeContext = {},
): NormalizedDoc {
  const meta = rawMeta(raw);
  const scheme: RefScheme = meta.shape === 'ordin' ? 'ordin' : 'law';
  const docId = context.docId ?? makeDocId(scheme, meta.name, meta.region);
  const b = builder(docId);
  if (meta.shape === 'ordin') normalizeOrdinBody(b, meta.root);
  else if (meta.shape === 'admrul') normalizeAdmrulBody(b, meta.root);
  else if (meta.shape === 'notice') normalizeNoticeBody(b, meta.root);
  else normalizeLawBody(b, meta.root);
  normalizeTables(b, meta.root, meta.shape === 'ordin');
  normalizeAddenda(b, meta.root);
  const collisions = decollide(b.units);
  assemble(b.units);
  const effective = isoDate(meta.effective);
  if (!effective) throw new Error(`${docId}: 시행일자가 없습니다`);
  return {
    docId,
    scheme,
    name: meta.name,
    region: meta.region,
    meta,
    effective,
    promulgated: isoDate(meta.promulgated),
    promulgationNo: meta.promulgationNo || null,
    units: b.units,
    collisions,
  };
}
