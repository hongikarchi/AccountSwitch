// Shared by the tests: an archive in a temp folder filled with made-up answers. No network.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Archive } from '../lib/archive.ts';
import type { DocumentEntry } from '../lib/archive.ts';
import { rawMeta } from '../lib/meta.ts';
import { docId } from '../lib/ref.ts';
import type { SearchHit } from '../lib/drf.ts';
import { ADMRUL, DECREE, LAW_FUTURE, LAW_V1, LAW_V2, ORDINANCE } from './fixtures.ts';

export const TODAY = '2026-10-08';

export const LAW: DocumentEntry = {
  docId: docId('law', '시험건축법'),
  kind: 'law',
  name: '시험건축법',
  region: null,
  tier: 'core',
  category: '건축',
};
export const DEC: DocumentEntry = {
  docId: docId('law', '시험건축법 시행령'),
  kind: 'law',
  name: '시험건축법 시행령',
  region: null,
  tier: 'core',
  category: '건축',
};
export const ORD: DocumentEntry = {
  docId: docId('ordin', '시험시 건축 조례', '시험시'),
  kind: 'ordin',
  name: '시험시 건축 조례',
  region: '시험시',
  tier: null,
  category: null,
};
export const ADM: DocumentEntry = {
  docId: docId('law', '시험조경기준'),
  kind: 'admrul',
  name: '시험조경기준',
  region: null,
  tier: 'core',
  category: '건축',
};

export function tempDir(prefix = 'law-db-test-'): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

export function put(
  archive: Archive,
  entry: DocumentEntry,
  raw: Record<string, unknown>,
  via: 'service' | 'eflaw' = 'service',
) {
  const m = rawMeta(raw);
  return archive.record(
    entry,
    raw,
    {
      effective: m.effective,
      promulgated: m.promulgated,
      promulgationNo: m.promulgationNo,
      sourceId: m.sourceId,
      mst: `mst-${m.effective}`,
      via,
    },
    {
      today: TODAY,
      fetchedAt: `${m.effective.slice(0, 4)}-${m.effective.slice(4, 6)}-${m.effective.slice(6, 8)}T00:00:00Z`,
    },
  );
}

/** The law in three versions (replaced, current, future), its decree, the ordinance and the administrative rule. */
export function fixtureArchive(dir: string): Archive {
  const archive = new Archive(join(dir, 'raw'));
  put(archive, LAW, LAW_V1);
  put(archive, LAW, LAW_V2);
  put(archive, LAW, LAW_FUTURE, 'eflaw');
  put(archive, DEC, DECREE);
  put(archive, ORD, ORDINANCE);
  put(archive, ADM, ADMRUL);
  return archive;
}

export const hit = (
  name: string,
  effective: string,
  mst: string,
  region: string | null = null,
  sourceId = 'id',
): SearchHit => ({
  name,
  sourceId,
  mst,
  effective,
  promulgated: '',
  promulgationNo: '',
  region,
  kindLabel: '',
});

export function fakeFetch(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { f, calls };
}

export const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
export const noSleep = async () => {};
