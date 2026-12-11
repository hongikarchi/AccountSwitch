// The raw archive. Each 법제처 answer is kept as it came, one file per document and effective date,
// never deleted or overwritten:
//
//   <root>/<kind>/<doc path>/<effective YYYYMMDD>.json   the body answer as it came
//   <root>/<kind>/<doc path>/index.json                   the current-version pointer and the version list
//
// kind ∈ law | ordin | admrul | notice. The doc path is <doc key>, or <region>/<doc key> for an
// ordinance. Older versions stay so "what changed when" can be answered later.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { seoulDay } from './date.ts';
import { docKey } from './text.ts';

export type ArchiveKind = 'law' | 'ordin' | 'admrul' | 'notice';

export interface ArchivedVersion {
  /** YYYYMMDD */
  effective: string;
  promulgated: string;
  promulgationNo: string;
  hash: string;
  /** Relative to the archive root */
  file: string;
  fetchedAt: string;
  via: 'service' | 'eflaw' | 'import';
}

export interface ArchiveIndex {
  docId: string;
  kind: ArchiveKind;
  name: string;
  region: string | null;
  tier: string | null;
  category: string | null;
  sourceId: string;
  mst: string;
  /** Effective date of the version in force. Future versions are only in `versions`. */
  current: string | null;
  versions: ArchivedVersion[];
  /**
   * Newer effective dates set aside by `fetch --allow-regress`. Their text stays in `versions` but
   * they are skipped by promotion and the regression check, until fetched again with the same flag.
   */
  rejected?: string[];
}

export interface DocumentEntry {
  docId: string;
  kind: ArchiveKind;
  name: string;
  region: string | null;
  tier: string | null;
  category: string | null;
}

export interface RecordResult {
  saved: boolean;
  /** The new effective date is earlier than the current one: the pointer stayed (no regression). */
  regressed: boolean;
  /** Takes effect after the reference day: archived only. */
  future: boolean;
  /** The pointer moved. */
  promoted: boolean;
  /** A date set aside by --allow-regress, so not promoted. */
  pinned?: boolean;
  effective: string;
  previous: string | null;
}

export const sha1 = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12);

/** Characters a path segment cannot hold: separators, characters Windows forbids, controls. */
const UNSAFE_SEGMENT = /[/\\:*?"<>|\u0000-\u001f\u007f]/u;

/**
 * Checks that a name from 법제처 (law, ordinance or local government) can be one segment of a
 * file path and of a ref. Throws on an empty name, dots only, a separator or a forbidden character
 * (writing outside the archive, refs that cannot be parsed).
 */
export function safeSegment(name: unknown, what = '이름'): string {
  const key = docKey(name);
  if (!key || /^\.+$/u.test(key) || UNSAFE_SEGMENT.test(key))
    throw new Error(
      `${what}을(를) 경로 조각으로 쓸 수 없습니다: ${JSON.stringify(String(name ?? ''))}`,
    );
  return key;
}

export function isSafeSegment(name: unknown): boolean {
  try {
    safeSegment(name);
    return true;
  } catch {
    return false;
  }
}

export function docPath(entry: Pick<DocumentEntry, 'kind' | 'name' | 'region'>): string {
  return entry.kind === 'ordin'
    ? `${entry.kind}/${safeSegment(entry.region, '지자체명')}/${safeSegment(entry.name, '문서명')}`
    : `${entry.kind}/${safeSegment(entry.name, '문서명')}`;
}

export interface RecordInfo {
  effective: string;
  promulgated: string;
  promulgationNo: string;
  sourceId: string;
  mst: string;
  via: ArchivedVersion['via'];
}

export class Archive {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }

  /** A path relative to the root, made absolute. Throws when it would land outside the root. */
  private inside(rel: string): string {
    const root = resolve(this.root);
    const abs = resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + sep)) throw new Error(`아카이브 밖 경로: ${rel}`);
    return abs;
  }

  indexPath(entry: Pick<DocumentEntry, 'kind' | 'name' | 'region'>): string {
    return this.inside(join(docPath(entry), 'index.json'));
  }

  readIndex(entry: Pick<DocumentEntry, 'kind' | 'name' | 'region'>): ArchiveIndex | null {
    const p = this.indexPath(entry);
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as ArchiveIndex) : null;
  }

  writeIndex(index: ArchiveIndex): void {
    const p = this.indexPath(index);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `${JSON.stringify(index, null, 1)}\n`);
  }

  listIndexes(): ArchiveIndex[] {
    const out: ArchiveIndex[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name === 'index.json')
          out.push(JSON.parse(readFileSync(p, 'utf8')) as ArchiveIndex);
      }
    };
    walk(this.root);
    return out.sort((a, b) => a.docId.localeCompare(b.docId));
  }

  readBody(file: string): Record<string, unknown> {
    return JSON.parse(readFileSync(this.inside(file), 'utf8')) as Record<string, unknown>;
  }

  /**
   * Keeps a fetched body and moves the pointer.
   *  - Same effective date and hash: writes nothing.
   *  - Same date, other content (a correction): kept as <date>.<hash>.json, nothing overwritten.
   *  - An earlier date than the current one: the pointer stays (only allowRegress moves it back).
   *  - A date after the reference day: a future version, listed only.
   */
  record(
    entry: DocumentEntry,
    body: Record<string, unknown>,
    info: RecordInfo,
    options: { allowRegress?: boolean; today?: string; fetchedAt?: string } = {},
  ): RecordResult {
    const effective = info.effective.replace(/-/gu, '');
    if (!/^\d{8}$/u.test(effective))
      throw new Error(`${entry.docId}: 시행일자 형식이 아닙니다 (${info.effective})`);
    const day = (options.today ?? seoulDay()).replace(/-/gu, '');
    const text = JSON.stringify(body);
    const hash = sha1(text);
    const index: ArchiveIndex = this.readIndex(entry) ?? {
      docId: entry.docId,
      kind: entry.kind,
      name: entry.name,
      region: entry.region,
      tier: entry.tier,
      category: entry.category,
      sourceId: info.sourceId,
      mst: info.mst,
      current: null,
      versions: [],
    };
    index.tier = entry.tier ?? index.tier;
    index.category = entry.category ?? index.category;
    const previous = index.current;
    let version = index.versions.find((v) => v.effective === effective && v.hash === hash);
    let saved = false;
    if (!version) {
      const sameDay = index.versions.some((v) => v.effective === effective);
      const rel = `${docPath(entry)}/${sameDay ? `${effective}.${hash}` : effective}.json`;
      const abs = this.inside(rel);
      mkdirSync(dirname(abs), { recursive: true });
      if (!existsSync(abs)) writeFileSync(abs, text);
      version = {
        effective,
        promulgated: info.promulgated,
        promulgationNo: info.promulgationNo,
        hash,
        file: relative(this.root, abs).replace(/\\/gu, '/'),
        fetchedAt: options.fetchedAt ?? new Date().toISOString(),
        via: info.via,
      };
      index.versions = index.versions.filter((v) => v.effective !== effective);
      index.versions.push(version);
      index.versions.sort((a, b) => a.effective.localeCompare(b.effective));
      saved = true;
    }
    const future = effective > day;
    const regressed = !future && previous !== null && effective < previous && !options.allowRegress;
    const rejected = new Set(index.rejected ?? []);
    // A date set aside by --allow-regress is promoted only when fetched again with that flag.
    const pinned = !future && !options.allowRegress && rejected.has(effective);
    let promoted = false;
    if (!future && !regressed && !pinned && previous !== effective) {
      index.current = effective;
      promoted = true;
    }
    if (options.allowRegress && !future) {
      rejected.delete(effective);
      // Newer in-force versions than the one rolled back to are set aside, so nothing promotes them again.
      if (previous !== null && effective < previous)
        for (const v of index.versions)
          if (v.effective > effective && v.effective <= day) rejected.add(v.effective);
    }
    if (rejected.size) index.rejected = [...rejected].sort();
    else delete index.rejected;
    if (info.sourceId) index.sourceId = info.sourceId;
    if (info.mst && !future) index.mst = info.mst;
    this.writeIndex(index);
    return {
      saved,
      regressed,
      future,
      promoted,
      effective,
      previous,
      ...(pinned ? { pinned } : {}),
    };
  }

  /** Promotes a future version whose date has come (run at every fetch and build). */
  promoteDue(
    entry: Pick<DocumentEntry, 'kind' | 'name' | 'region'>,
    day: string = seoulDay(),
  ): string | null {
    const index = this.readIndex(entry);
    if (!index) return null;
    const d = day.replace(/-/gu, '');
    const rejected = new Set(index.rejected ?? []);
    const due = index.versions
      .map((v) => v.effective)
      .filter((e) => e <= d && !rejected.has(e) && (!index.current || e > index.current));
    if (!due.length) return null;
    index.current = due.sort().at(-1)!;
    this.writeIndex(index);
    return index.current;
  }
}
