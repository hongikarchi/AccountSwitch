// Fetching: find a document by name, check whether the archive is behind 법제처 (search calls
// only), fetch the current text (never moving the pointer back), and fetch future-effective text.

import { BudgetExceeded } from './budget.ts';
import { seoulDay } from './date.ts';
import { matchKey } from './text.ts';
import { rawMeta } from './meta.ts';
import { docId } from './ref.ts';
import { safeSegment } from './archive.ts';
import type { Archive, ArchiveKind, DocumentEntry, RecordResult } from './archive.ts';
import type { DrfClient, DrfTarget, SearchHit } from './drf.ts';

export function targetOf(kind: ArchiveKind): DrfTarget {
  return kind === 'ordin' ? 'ordin' : kind === 'admrul' ? 'admrul' : 'law';
}

/** Search hits that are this document (same name; for an ordinance the same local government), newest first. */
export function candidates(
  entry: Pick<DocumentEntry, 'kind' | 'name' | 'region'>,
  hits: SearchHit[],
): SearchHit[] {
  const key = matchKey(entry.name);
  return hits
    .filter((h) => matchKey(h.name) === key)
    .filter(
      (h) =>
        entry.kind !== 'ordin' || !entry.region || matchKey(h.region) === matchKey(entry.region),
    )
    .sort((a, b) => b.effective.localeCompare(a.effective));
}

export async function findLatest(client: DrfClient, entry: DocumentEntry): Promise<SearchHit[]> {
  const page = await client.search(targetOf(entry.kind), entry.name, { display: 100 });
  return candidates(entry, page.hits);
}

export function entryFor(
  kind: ArchiveKind,
  name: string,
  region: string | null = null,
  extra: { tier?: string | null; category?: string | null } = {},
): DocumentEntry {
  safeSegment(name, '문서명');
  if (kind === 'ordin') safeSegment(region, '지자체명');
  return {
    docId: kind === 'ordin' ? docId('ordin', name, region) : docId('law', name),
    kind,
    name: name.trim(),
    region: kind === 'ordin' ? region : null,
    tier: extra.tier ?? null,
    category: extra.category ?? null,
  };
}

export interface Identified {
  entry: DocumentEntry | null;
  /** Names that came close, when nothing matched exactly. */
  near: string[];
  hits?: SearchHit[];
}

/**
 * Finds which document a name is: a law first, then an administrative rule, then (with a region)
 * an ordinance. Exact name match only (spaces and middle dots ignored); otherwise the close names
 * are returned for a person to choose. One to three search calls.
 */
export async function identify(
  client: DrfClient,
  name: string,
  options: { kind?: ArchiveKind; region?: string | null } = {},
): Promise<Identified> {
  const order: ArchiveKind[] = options.kind
    ? [options.kind]
    : options.region
      ? ['ordin']
      : ['law', 'admrul'];
  const near = new Set<string>();
  for (const kind of order) {
    const page = await client.search(targetOf(kind), name, { display: 100 });
    const probe = { kind, name, region: options.region ?? null };
    const hits = candidates(probe, page.hits);
    if (hits.length)
      return {
        entry: entryFor(kind, hits[0].name, kind === 'ordin' ? hits[0].region : null),
        near: [],
        hits,
      };
    for (const h of page.hits.slice(0, 8)) near.add(h.region ? `${h.region} ${h.name}` : h.name);
  }
  return { entry: null, near: [...near] };
}

export interface CheckItem {
  docId: string;
  local: string | null;
  latest: string | null;
  state: 'fresh' | 'stale' | 'not-collected' | 'not-found' | 'error';
  /** Promulgated versions that take effect after the reference day (from search). */
  pending?: string[];
  detail?: string;
}

/**
 * Per document, compares the newest effective date in 법제처's search with the archive. No bodies.
 *  - The newest date up to the reference day is later than the pointer: stale.
 *  - A future version of a law that is not archived: stale (fetch takes it through eflaw).
 *    Ordinances and administrative rules have no route to future text, so it is only noted.
 */
export async function checkStaleness(
  client: DrfClient,
  archive: Archive,
  entries: DocumentEntry[],
  options: { today?: string } = {},
): Promise<CheckItem[]> {
  const day = (options.today ?? seoulDay()).replace(/-/gu, '');
  const items: CheckItem[] = [];
  for (const entry of entries) {
    if (entry.kind === 'notice') continue;
    const index = archive.readIndex(entry);
    const local = index?.current ?? null;
    try {
      const hits = await findLatest(client, entry);
      // Staged and future versions of a law are listed only by the eflaw search.
      if (entry.kind === 'law')
        hits.push(
          ...candidates(entry, (await client.search('eflaw', entry.name, { display: 100 })).hits),
        );
      hits.sort((x, y) => y.effective.localeCompare(x.effective));
      const hit = hits[0];
      if (!hit) {
        items.push({ docId: entry.docId, local, latest: null, state: 'not-found' });
        continue;
      }
      const inForce = hits.find((h) => h.effective <= day);
      const pending = [
        ...new Set(hits.filter((h) => h.effective > day).map((h) => h.effective)),
      ].sort();
      const pendingField = pending.length ? { pending } : {};
      if (!local) {
        items.push({
          docId: entry.docId,
          local,
          latest: hit.effective,
          state: 'not-collected',
          ...pendingField,
        });
        continue;
      }
      const archived = new Set(index?.versions.map((v) => v.effective) ?? []);
      const missingFuture = entry.kind === 'law' ? pending.filter((e) => !archived.has(e)) : [];
      const behind = inForce !== undefined && inForce.effective > local;
      items.push({
        docId: entry.docId,
        local,
        latest: hit.effective,
        state: behind || missingFuture.length ? 'stale' : 'fresh',
        ...pendingField,
        ...(missingFuture.length && !behind
          ? { detail: `시행 예정 판을 아직 받지 않음: ${missingFuture.join(', ')}` }
          : {}),
      });
    } catch (error) {
      if (error instanceof BudgetExceeded) throw error;
      items.push({
        docId: entry.docId,
        local,
        latest: null,
        state: 'error',
        detail: (error as Error).message,
      });
    }
  }
  return items;
}

export interface FetchItem {
  docId: string;
  ok: boolean;
  results: RecordResult[];
  detail?: string;
}

/**
 * Fetches the current text and, for a law, every promulgated future version not yet archived.
 *  - Current: by the MST of the newest hit in force on the reference day (lawService by ID can sit
 *    on an old promulgation). When search lists only a future version, its MST gives future text,
 *    so the current text is then asked for by law ID, and the regression guard keeps the pointer.
 *  - Future: target=eflaw with MST and efYd; archived only, promoted when its day comes.
 */
export async function fetchDocument(
  client: DrfClient,
  archive: Archive,
  entry: DocumentEntry,
  options: { allowRegress?: boolean; today?: string; hits?: SearchHit[] } = {},
): Promise<FetchItem> {
  const results: RecordResult[] = [];
  try {
    const day = (options.today ?? seoulDay()).replace(/-/gu, '');
    const list = options.hits ?? (await findLatest(client, entry));
    if (!list.length)
      return {
        docId: entry.docId,
        ok: false,
        results,
        detail: '법제처 검색에 같은 이름이 없습니다',
      };
    const target = targetOf(entry.kind);
    const keep = (
      body: Record<string, unknown>,
      mst: string,
      sourceId: string,
      via: 'service' | 'eflaw',
    ) => {
      const meta = rawMeta(body);
      if (!meta.effective) throw new Error('본문에 시행일자가 없습니다');
      if (matchKey(meta.name) !== matchKey(entry.name))
        throw new Error(`다른 문서가 왔습니다: ${meta.name}`);
      const r = archive.record(
        entry,
        body,
        {
          effective: meta.effective,
          promulgated: meta.promulgated,
          promulgationNo: meta.promulgationNo,
          sourceId: meta.sourceId || sourceId,
          mst,
          via,
        },
        { allowRegress: options.allowRegress, today: day },
      );
      results.push(r);
      return r;
    };
    const inForce = list.find((h) => h.effective <= day);
    if (entry.kind === 'law') {
      // One promulgation can take effect in stages, all under one MST: lawService by MST answers
      // with a later stage's text. Each version is asked for by its effective date (eflaw + efYd).
      if (inForce)
        keep(
          await client.futureLaw(inForce.mst, inForce.effective),
          inForce.mst,
          inForce.sourceId,
          'eflaw',
        );
      const archived = new Set(archive.readIndex(entry)?.versions.map((v) => v.effective) ?? []);
      const staged = candidates(
        entry,
        (await client.search('eflaw', entry.name, { display: 100 })).hits,
      );
      const seen = new Set<string>();
      for (const h of [...list, ...staged].filter((x) => x.effective > day)) {
        if (archived.has(h.effective) || seen.has(h.effective)) continue;
        seen.add(h.effective);
        keep(await client.futureLaw(h.mst, h.effective), h.mst, h.sourceId, 'eflaw');
      }
      if (!inForce && !results.length) throw new Error('법제처 검색에 시행 중인 판이 없습니다');
    } else {
      const first = inForce ?? list[list.length - 1];
      keep(
        await client.service(target, { sourceId: first.sourceId, mst: first.mst }),
        first.mst,
        first.sourceId,
        'service',
      );
    }
    archive.promoteDue(entry, day);
    return { docId: entry.docId, ok: true, results };
  } catch (error) {
    if (error instanceof BudgetExceeded) throw error;
    return { docId: entry.docId, ok: false, results, detail: (error as Error).message };
  }
}
