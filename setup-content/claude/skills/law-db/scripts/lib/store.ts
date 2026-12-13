// The local database: the archive → normalised units → one SQLite file (node:sqlite, FTS5).
// It is rebuilt from the archive whenever asked (`build`), so it can always be deleted.
// Lookup picks the version by date when asked, so a future version needs no rebuild once its day
// comes; the search index holds the versions in force on the day of the build.

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { seoulDate } from './date.ts';
import { bigrams, bigramQuery, docKey, isoDate, matchKey, normalizeText } from './text.ts';
import { normalizeRaw, NORMALIZER_VERSION } from './normalize.ts';
import type { NormalizedDoc, Unit } from './normalize.ts';
import type { Archive, ArchiveIndex, ArchiveKind } from './archive.ts';
import { extractRelations } from './relations.ts';
import { articleLabel, docId as makeDocId, parseRef, sourceUrlFor } from './ref.ts';
import type { ParsedRef, SourceKind } from './ref.ts';

export const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  region TEXT,
  tier TEXT,
  category TEXT,
  current_version TEXT
);
CREATE TABLE versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  promulgated_date TEXT,
  promulgation_no TEXT,
  status TEXT NOT NULL CHECK (status IN ('in-force', 'not-yet', 'repealed')),
  via TEXT,
  fetched_at TEXT
);
CREATE INDEX versions_document ON versions(document_id, effective_date);
CREATE TABLE units (
  version_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  document_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  parent_ref TEXT,
  ord INTEGER NOT NULL,
  label TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  chapter TEXT,
  text TEXT NOT NULL,
  art_effective TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  body_missing INTEGER NOT NULL DEFAULT 0,
  attachment TEXT,
  hash TEXT NOT NULL,
  PRIMARY KEY (version_id, ref)
);
CREATE INDEX units_ref ON units(ref);
CREATE INDEX units_parent ON units(version_id, parent_ref);
CREATE VIRTUAL TABLE units_fts USING fts5(ref UNINDEXED, version_id UNINDEXED, kind UNINDEXED, title, text, bi, tokenize = 'unicode61');
CREATE TABLE relations (from_ref TEXT NOT NULL, to_ref TEXT, to_document TEXT, type TEXT NOT NULL, phrase TEXT);
CREATE INDEX relations_from ON relations(from_ref);
CREATE INDEX relations_to ON relations(to_ref);
CREATE TABLE tiers (law_ref TEXT NOT NULL, tier TEXT NOT NULL, to_ref TEXT NOT NULL, to_name TEXT NOT NULL, to_label TEXT NOT NULL, title TEXT);
CREATE INDEX tiers_law ON tiers(law_ref);
CREATE INDEX tiers_to ON tiers(to_ref);
CREATE TABLE changes (ref TEXT NOT NULL, document_id TEXT NOT NULL, kind TEXT NOT NULL, from_effective TEXT, to_effective TEXT);
CREATE INDEX changes_ref ON changes(ref);
`;

type Status = 'in-force' | 'not-yet' | 'repealed';

/** Status as of the build day: the pointer is in force, later dates not yet, the rest replaced. */
export function versionStatus(index: ArchiveIndex, effective: string, day: string): Status {
  if (effective === index.current) return 'in-force';
  if (effective > day.replace(/-/gu, '')) return 'not-yet';
  return 'repealed';
}

const SEARCHABLE = (u: Unit) =>
  u.kind === 'article' || u.kind === 'table' || (u.kind === 'addenda' && !u.parentRef);

export function documentKind(kind: ArchiveKind, name: string): string {
  if (kind !== 'law') return kind;
  if (/시행령$/u.test(name)) return 'decree';
  if (/시행규칙$/u.test(name)) return 'rule';
  return 'law';
}

/** One law's delegation table (tiers.ts): article → decree and rule articles. */
export interface TierFile {
  law: string;
  articles: Record<string, { title: string | null; 시행령?: TierLink[]; 시행규칙?: TierLink[] }>;
}
export interface TierLink {
  law: string;
  article: string;
  title: string | null;
}

export interface BuildInput {
  archive: Archive;
  dbPath: string;
  today?: string;
  /** Text taken from 별표 attachments (attachments.ts): ref → text. Replaces the box-table text in search. */
  tableText?: Map<string, string>;
  tiers?: TierFile[];
}

export interface BuildSummary {
  documents: number;
  versions: number;
  units: number;
  indexed: number;
  relations: number;
  tierLinks: number;
  tablesMerged: number;
  collisions: string[];
  failures: { docId: string; file: string; detail: string }[];
  checks: GateCheck[];
}

export interface GateCheck {
  id: string;
  pass: boolean;
  detail: string;
  failures: string[];
}

export function openDb(dbPath: string, fresh: boolean): DatabaseSync {
  if (dbPath !== ':memory:') {
    if (fresh && existsSync(dbPath)) rmSync(dbPath);
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (fresh) db.exec(SCHEMA);
  return db;
}

export function build(input: BuildInput): { db: DatabaseSync; summary: BuildSummary } {
  const day = input.today ?? seoulDate();
  const db = openDb(input.dbPath, true);
  const summary: BuildSummary = {
    documents: 0,
    versions: 0,
    units: 0,
    indexed: 0,
    relations: 0,
    tierLinks: 0,
    tablesMerged: 0,
    collisions: [],
    failures: [],
    checks: [],
  };
  const indexes = input.archive.listIndexes();
  for (const index of indexes) input.archive.promoteDue(index, day);
  const fresh = input.archive.listIndexes();
  const known = new Map<string, string>();
  for (const i of fresh) if (i.kind !== 'ordin') known.set(docKey(i.name), i.docId);

  const ins = {
    document: db.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?)'),
    version: db.prepare('INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    unit: db.prepare('INSERT INTO units VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    fts: db.prepare(
      'INSERT INTO units_fts (ref, version_id, kind, title, text, bi) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    relation: db.prepare('INSERT INTO relations VALUES (?, ?, ?, ?, ?)'),
    tier: db.prepare('INSERT INTO tiers VALUES (?, ?, ?, ?, ?, ?)'),
    change: db.prepare('INSERT INTO changes VALUES (?, ?, ?, ?, ?)'),
  };

  db.exec('BEGIN');
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('built', day);
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('normalizer', String(NORMALIZER_VERSION));
  for (const index of fresh) {
    const normalized: {
      v: ArchiveIndex['versions'][number];
      doc: NormalizedDoc;
      status: Status;
    }[] = [];
    for (const v of index.versions) {
      try {
        const doc = normalizeRaw(input.archive.readBody(v.file), { docId: index.docId });
        normalized.push({ v, doc, status: versionStatus(index, v.effective, day) });
      } catch (error) {
        summary.failures.push({
          docId: index.docId,
          file: v.file,
          detail: (error as Error).message,
        });
      }
    }
    if (!normalized.length) continue;
    const current = normalized.find((n) => n.status === 'in-force') ?? null;
    const head = current ?? normalized.at(-1)!;
    const name = head.doc.name || index.name;
    const versionId = (n: { v: { effective: string } }) =>
      `${index.docId}@${isoDate(n.v.effective)}`;
    ins.document.run(
      index.docId,
      documentKind(index.kind, name),
      name,
      index.kind === 'ordin' ? (head.doc.region ?? index.region) : null,
      index.tier,
      index.category,
      current ? versionId(current) : null,
    );
    summary.documents++;
    for (const n of normalized) {
      const vid = versionId(n);
      ins.version.run(
        vid,
        index.docId,
        n.doc.effective,
        n.doc.promulgated,
        n.doc.promulgationNo,
        n.status,
        n.v.via,
        n.v.fetchedAt,
      );
      summary.versions++;
      summary.collisions.push(...n.doc.collisions.map((c) => `${vid}: ${c}`));
      for (const u of n.doc.units) {
        ins.unit.run(
          vid,
          u.ref,
          index.docId,
          u.kind,
          u.parentRef,
          u.ord,
          u.label,
          u.title,
          u.chapter,
          u.text,
          u.artEffective,
          u.deleted ? 1 : 0,
          u.bodyMissing ? 1 : 0,
          u.attachment,
          u.hash,
        );
        summary.units++;
        if (n.status === 'in-force' && SEARCHABLE(u)) {
          let body = u.text;
          const fromAttachment = u.kind === 'table' ? input.tableText?.get(u.ref) : undefined;
          if (fromAttachment) {
            body = fromAttachment;
            summary.tablesMerged++;
          }
          ins.fts.run(u.ref, vid, u.kind, u.title, body, bigrams(`${u.title} ${body}`));
          summary.indexed++;
        }
      }
      if (n.status === 'in-force')
        for (const r of extractRelations(n.doc.units, { docId: index.docId, name, known })) {
          ins.relation.run(r.fromRef, r.toRef, r.toDocument, r.type, r.phrase);
          summary.relations++;
        }
    }
    // Change events: compare unit hashes of neighbouring versions.
    const ordered = [...normalized].sort((a, b) => a.doc.effective.localeCompare(b.doc.effective));
    for (let i = 1; i < ordered.length; i++) {
      const before = new Map(ordered[i - 1].doc.units.map((u) => [u.ref, u.hash]));
      const after = new Map(ordered[i].doc.units.map((u) => [u.ref, u.hash]));
      const from = ordered[i - 1].doc.effective;
      const to = ordered[i].doc.effective;
      for (const [ref, hash] of after) {
        const prev = before.get(ref);
        if (prev === undefined) ins.change.run(ref, index.docId, 'added', from, to);
        else if (prev !== hash) ins.change.run(ref, index.docId, 'revised', from, to);
      }
      for (const ref of before.keys())
        if (!after.has(ref)) ins.change.run(ref, index.docId, 'removed', from, to);
    }
  }
  for (const t of input.tiers ?? []) {
    const lawDoc = makeDocId('law', t.law);
    for (const [article, node] of Object.entries(t.articles))
      for (const tier of ['시행령', '시행규칙'] as const)
        for (const link of node[tier] ?? []) {
          ins.tier.run(
            `${lawDoc}/${article}`,
            tier,
            `${makeDocId('law', link.law)}/${link.article}`,
            link.law,
            link.article,
            link.title,
          );
          summary.tierLinks++;
        }
  }
  db.exec('COMMIT');
  summary.checks = runChecks(db, fresh, day);
  return { db, summary };
}

type Row = Record<string, unknown>;
const all = (db: DatabaseSync, sql: string, ...params: (string | number | null)[]): Row[] =>
  db.prepare(sql).all(...params) as Row[];
const one = (
  db: DatabaseSync,
  sql: string,
  ...params: (string | number | null)[]
): Row | undefined => db.prepare(sql).get(...params) as Row | undefined;

const LIMIT = 30;
const check = (id: string, failures: string[], detail: string): GateCheck => ({
  id,
  pass: failures.length === 0,
  detail,
  failures: failures
    .slice(0, LIMIT)
    .concat(failures.length > LIMIT ? [`… 외 ${failures.length - LIMIT}건`] : []),
});

/** Health checks after a build: pointer and regression, orphans, empty text, index in step, bodies present. */
export function runChecks(db: DatabaseSync, indexes: ArchiveIndex[], day: string): GateCheck[] {
  const checks: GateCheck[] = [];
  {
    const failures: string[] = [];
    for (const r of all(
      db,
      "SELECT document_id, COUNT(*) AS n FROM versions WHERE status = 'in-force' GROUP BY document_id HAVING n > 1",
    ))
      failures.push(`${r.document_id}: 시행 중인 판이 ${r.n}개`);
    for (const r of all(
      db,
      "SELECT document_id, effective_date FROM versions WHERE status = 'in-force' AND effective_date > ?",
      day,
    ))
      failures.push(`${r.document_id}: 시행 중인 판의 시행일이 미래 (${r.effective_date})`);
    const d = day.replace(/-/gu, '');
    for (const index of indexes) {
      if (!index.current) {
        failures.push(`${index.docId}: 시행 중인 판이 없음 (받은 판이 모두 시행 예정)`);
        continue;
      }
      const rejected = new Set(index.rejected ?? []);
      const newest = index.versions
        .map((v) => v.effective)
        .filter((e) => e <= d && !rejected.has(e))
        .sort()
        .at(-1);
      if (newest && newest > index.current)
        failures.push(`${index.docId}: 현재판 ${index.current} < 받아 둔 시행 판 ${newest}`);
    }
    checks.push(check('current-version', failures, '문서마다 시행 중인 판이 하나'));
  }
  {
    const rows = all(
      db,
      'SELECT u.version_id, u.ref, u.parent_ref FROM units u LEFT JOIN units p ON p.version_id = u.version_id AND p.ref = u.parent_ref WHERE u.parent_ref IS NOT NULL AND p.ref IS NULL',
    );
    checks.push(
      check(
        'orphans',
        rows.map((r) => `${r.version_id} ${r.ref} → ${r.parent_ref}`),
        '상위 단위가 없는 단위 없음',
      ),
    );
  }
  {
    const rows = all(
      db,
      "SELECT version_id, ref FROM units WHERE body_missing = 0 AND trim(text) = ''",
    );
    checks.push(
      check(
        'empty-text',
        rows.map((r) => `${r.version_id} ${r.ref}`),
        '빈 본문 없음 (첨부에만 있는 별표 제외)',
      ),
    );
  }
  {
    const expected = Number(
      one(
        db,
        "SELECT COUNT(*) AS n FROM units u JOIN versions v ON v.id = u.version_id WHERE v.status = 'in-force' AND (u.kind IN ('article', 'table') OR (u.kind = 'addenda' AND u.parent_ref IS NULL))",
      )?.n,
    );
    const actual = Number(one(db, 'SELECT COUNT(*) AS n FROM units_fts')?.n);
    checks.push(
      check(
        'index',
        expected === actual ? [] : [`검색 단위 ${expected} ≠ 색인 ${actual}`],
        `검색 색인 ${actual}행`,
      ),
    );
  }
  {
    const bodies = new Set(
      all(
        db,
        "SELECT DISTINCT u.document_id AS id FROM units u JOIN versions v ON v.id = u.version_id WHERE v.status = 'in-force' AND u.kind IN ('article', 'table')",
      ).map((r) => String(r.id)),
    );
    const failures = all(db, 'SELECT id FROM documents')
      .map((r) => String(r.id))
      .filter((id) => !bodies.has(id))
      .map((id) => `${id}: 시행 중인 판에 조문·별표가 없음`);
    checks.push(check('bodies', failures, '문서마다 조문이나 별표가 있음'));
  }
  return checks;
}

// ---------- lookup ----------

export interface ArticleResult {
  ref: string;
  asked: string;
  lawName: string;
  label: string;
  title: string;
  text: string;
  bodyMissing: boolean;
  attachment: string | null;
  deleted: boolean;
  status: Status;
  versionEffective: string;
  effectiveDate: string;
  promulgatedDate: string | null;
  sourceUrl: string | null;
  children: { ref: string; label: string; text: string }[];
  /** Other versions of the same document that hold this ref, by effective date. */
  otherVersions: { effective: string; same: boolean }[];
  references: { toRef: string | null; toDocument: string | null; type: string; phrase: string }[];
  citedBy: { fromRef: string; type: string }[];
  tiers: { tier: string; ref: string; name: string; label: string; title: string | null }[];
  /** For a decree or rule article: the law articles that delegate to it. */
  delegatedFrom: { ref: string; tier: string }[];
}

interface UnitRow {
  version_id: string;
  ref: string;
  label: string;
  title: string;
  text: string;
  art_effective: string | null;
  deleted: number;
  body_missing: number;
  attachment: string | null;
  hash: string;
  effective_date: string;
  promulgated_date: string | null;
  name: string;
  dkind: string;
}

const UNIT_SQL = `SELECT u.version_id, u.ref, u.label, u.title, u.text, u.art_effective, u.deleted, u.body_missing, u.attachment, u.hash,
  v.effective_date, v.promulgated_date, d.name, d.kind AS dkind
  FROM units u JOIN versions v ON v.id = u.version_id JOIN documents d ON d.id = u.document_id WHERE u.ref = ?`;

/** The document id a parsed ref names, matching stored documents loosely when the exact key is not there. */
export function resolveDocument(db: DatabaseSync, p: ParsedRef): string | null {
  const exact = makeDocId(p.scheme, p.doc, p.region);
  if (one(db, 'SELECT 1 AS x FROM documents WHERE id = ?', exact)) return exact;
  const want = matchKey(p.scheme === 'ordin' ? `${p.region}${p.doc}` : p.doc);
  for (const r of all(db, 'SELECT id, name, region FROM documents')) {
    const id = String(r.id);
    if (!id.startsWith(`${p.scheme}:`)) continue;
    const key = matchKey(p.scheme === 'ordin' ? `${r.region ?? ''}${r.name}` : String(r.name));
    if (key === want) return id;
  }
  return null;
}

function sourceKind(dkind: string): SourceKind {
  return dkind === 'ordin' || dkind === 'admrul' || dkind === 'notice' ? dkind : 'law';
}

/**
 * An article (or any unit) as in force on `day`: the newest version of its document on or before
 * that day holds it → in force (not yet, when the article's own effective date is later); only an
 * older version holds it → repealed; only a later version → not yet.
 */
export function lookup(
  db: DatabaseSync,
  asked: string,
  options: { day?: string; resolveLaw?: (name: string) => string } = {},
): ArticleResult | { error: string } {
  const parsed = parseRef(asked, options.resolveLaw);
  if (!parsed)
    return {
      error: `조문 주소 형식이 아닙니다: ${asked} (예: law:건축법/제61조/①, 건축법 제61조 제1항)`,
    };
  const document = resolveDocument(db, parsed);
  if (!document) return { error: `이 PC에 없는 문서입니다: ${parsed.doc}. 먼저 fetch로 받으세요.` };
  const ref = [document, ...parsed.path].join('/');
  const day = options.day ?? seoulDate();
  const head = one(
    db,
    'SELECT id, effective_date FROM versions WHERE document_id = ? AND effective_date <= ? ORDER BY effective_date DESC LIMIT 1',
    document,
    day,
  );
  let row: UnitRow | undefined;
  let status: Status = 'in-force';
  if (head) {
    row = one(db, `${UNIT_SQL} AND u.version_id = ?`, ref, String(head.id)) as UnitRow | undefined;
    if (!row) {
      row = one(
        db,
        `${UNIT_SQL} AND v.effective_date < ? ORDER BY v.effective_date DESC LIMIT 1`,
        ref,
        String(head.effective_date),
      ) as UnitRow | undefined;
      status = 'repealed';
    }
  }
  if (!row) {
    row = one(
      db,
      `${UNIT_SQL} AND v.effective_date > ? ORDER BY v.effective_date ASC LIMIT 1`,
      ref,
      day,
    ) as UnitRow | undefined;
    status = 'not-yet';
  }
  if (!row) return { error: `찾지 못했습니다: ${ref}` };
  const effectiveDate =
    row.art_effective && row.art_effective > row.effective_date
      ? row.art_effective
      : row.effective_date;
  if (status === 'in-force' && effectiveDate > day) status = 'not-yet';
  const children = (
    all(
      db,
      'SELECT ref, label, text FROM units WHERE version_id = ? AND substr(ref, 1, ?) = ? ORDER BY ord',
      row.version_id,
      ref.length + 1,
      `${ref}/`,
    ) as Row[]
  ).map((c) => ({
    ref: String(c.ref),
    label: String(c.label),
    text: String(c.text),
  }));
  const article = /^(.+?\/제\d+조(?:의\d+)?)(?:\/|$)/u.exec(ref)?.[1] ?? ref;
  const mainPath = parsed.path;
  return {
    ref,
    asked,
    lawName: row.name,
    label: row.label || articleLabel(mainPath),
    title: row.title,
    text: row.body_missing ? '' : row.text,
    bodyMissing: row.body_missing === 1,
    attachment: row.attachment,
    deleted: row.deleted === 1,
    status,
    versionEffective: row.effective_date,
    effectiveDate,
    promulgatedDate: row.promulgated_date,
    sourceUrl: sourceUrlFor(sourceKind(row.dkind), row.name, mainPath),
    children,
    otherVersions: (
      all(
        db,
        'SELECT v.effective_date AS e, u.hash AS h FROM units u JOIN versions v ON v.id = u.version_id WHERE u.ref = ? ORDER BY v.effective_date',
        ref,
      ) as Row[]
    )
      .filter((r) => String(r.e) !== row.effective_date)
      .map((r) => ({ effective: String(r.e), same: String(r.h) === row.hash })),
    references: (
      all(
        db,
        'SELECT DISTINCT to_ref, to_document, type, phrase FROM relations WHERE from_ref = ? OR substr(from_ref, 1, ?) = ?',
        ref,
        ref.length + 1,
        `${ref}/`,
      ) as Row[]
    ).map((r) => ({
      toRef: (r.to_ref as string | null) ?? null,
      toDocument: (r.to_document as string | null) ?? null,
      type: String(r.type),
      phrase: String(r.phrase ?? ''),
    })),
    citedBy: (
      all(
        db,
        'SELECT DISTINCT from_ref, type FROM relations WHERE to_ref = ? OR substr(to_ref, 1, ?) = ? ORDER BY from_ref LIMIT 50',
        ref,
        ref.length + 1,
        `${ref}/`,
      ) as Row[]
    ).map((r) => ({
      fromRef: String(r.from_ref),
      type: String(r.type),
    })),
    tiers: (
      all(
        db,
        'SELECT tier, to_ref, to_name, to_label, title FROM tiers WHERE law_ref = ?',
        article,
      ) as Row[]
    ).map((r) => ({
      tier: String(r.tier),
      ref: String(r.to_ref),
      name: String(r.to_name),
      label: String(r.to_label),
      title: (r.title as string | null) ?? null,
    })),
    delegatedFrom: (
      all(db, 'SELECT DISTINCT law_ref, tier FROM tiers WHERE to_ref = ?', article) as Row[]
    ).map((r) => ({ ref: String(r.law_ref), tier: String(r.tier) })),
  };
}

// ---------- search ----------

export interface Hit {
  ref: string;
  lawName: string;
  label: string;
  title: string;
  excerpt: string;
  via: 'words' | 'grams' | 'synonyms';
}

const quote = (t: string) => `"${t.replace(/"/gu, '""')}"`;

/** Words of a query to synonym terms (data/synonyms.json): a key found in the query adds its terms. */
export function expandQuery(query: string, expand: Record<string, string[]>): string[] {
  const q = matchKey(query);
  const out = new Set<string>();
  for (const [key, terms] of Object.entries(expand))
    if (q.includes(matchKey(key))) for (const t of terms) out.add(t);
  return [...out];
}

/**
 * Search of the versions in force at the last build: the words as written first, then the
 * Hangul gram column (particles and spacing), then the synonym terms. Duplicates dropped.
 */
export function search(
  db: DatabaseSync,
  query: string,
  options: {
    limit?: number;
    addenda?: boolean;
    document?: string | null;
    expand?: Record<string, string[]>;
  } = {},
): Hit[] {
  const q = normalizeText(query);
  if (!q) return [];
  const limit = options.limit ?? 10;
  const filters = [
    options.addenda ? '' : " AND f.kind != 'addenda'",
    options.document ? ' AND u.document_id = ?' : '',
  ].join('');
  const sql = `SELECT f.ref AS ref, u.label AS label, u.title AS title, u.text AS text, d.name AS name
    FROM units_fts f JOIN units u ON u.version_id = f.version_id AND u.ref = f.ref JOIN documents d ON d.id = u.document_id
    WHERE units_fts MATCH ?${filters} ORDER BY rank LIMIT ?`;
  const run = (match: string): Row[] => {
    try {
      return options.document
        ? all(db, sql, match, options.document, limit)
        : all(db, sql, match, limit);
    } catch {
      return [];
    }
  };
  const hits: Hit[] = [];
  const seen = new Set<string>();
  const take = (rows: Row[], via: Hit['via']) => {
    for (const r of rows) {
      const ref = String(r.ref);
      if (seen.has(ref) || hits.length >= limit) continue;
      seen.add(ref);
      const text = String(r.text ?? '');
      hits.push({
        ref,
        lawName: String(r.name),
        label: String(r.label),
        title: String(r.title),
        excerpt: excerpt(text, q),
        via,
      });
    }
  };
  const words = q.split(' ').filter(Boolean).map(quote).join(' AND ');
  take(run(`{title text}: (${words})`), 'words');
  if (hits.length < limit) {
    const grams = bigramQuery(q);
    if (grams) take(run(`bi: (${grams})`), 'grams');
  }
  if (hits.length < limit && options.expand) {
    const terms = expandQuery(q, options.expand);
    const ors = terms
      .map((t) => bigramQuery(t))
      .filter((x): x is string => Boolean(x))
      .map((g) => `(${g})`);
    if (ors.length) take(run(`bi: (${ors.join(' OR ')})`), 'synonyms');
  }
  return hits;
}

function excerpt(text: string, query: string, width = 160): string {
  const word = query.split(' ').find((w) => w.length >= 2 && text.includes(w));
  const at = word ? text.indexOf(word) : 0;
  const start = Math.max(0, at - 40);
  const s = text.slice(start, start + width);
  return `${start > 0 ? '…' : ''}${s}${start + width < text.length ? '…' : ''}`;
}

/** Documents in the database, with their version in force. */
export function listDocuments(db: DatabaseSync): Row[] {
  return all(
    db,
    `SELECT d.id, d.kind, d.name, d.region, v.effective_date AS effective,
    (SELECT COUNT(*) FROM versions x WHERE x.document_id = d.id AND x.status = 'not-yet') AS future
    FROM documents d LEFT JOIN versions v ON v.id = d.current_version ORDER BY d.id`,
  );
}
