// Fetching: the DRF client (headers, retries, refusals, the OC kept out of messages, the call
// budget), the archive (no regression, future versions, corrections, safe paths), the staleness
// check, identifying a document, and fetching current and future text. Every answer comes from a
// fake fetch or a fake client: no network.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Archive, docPath, isSafeSegment } from '../lib/archive.ts';
import { BudgetExceeded, fileBudget, memoryBudget } from '../lib/budget.ts';
import { checkStaleness, fetchDocument, identify } from '../lib/collect.ts';
import { createDrfClient, DrfError, parseSearch, redact } from '../lib/drf.ts';
import type { DrfClient, SearchHit } from '../lib/drf.ts';
import { LAW_FUTURE, LAW_V1, LAW_V2, lawSearchResponse, ORDINANCE } from './fixtures.ts';
import { fakeFetch, hit, LAW, noSleep, ok, ORD, put, tempDir, TODAY } from './helpers.ts';

const SECRET = 'secret-oc-value';
const drf = (f: typeof fetch, extra: Partial<Parameters<typeof createDrfClient>[0]> = {}) =>
  createDrfClient({
    oc: SECRET,
    budget: memoryBudget(),
    fetch: f,
    sleep: noSleep,
    minIntervalMs: 0,
    ...extra,
  });

test('DRF: sends a Referer and a browser User-Agent, retries a 404', async () => {
  let n = 0;
  const { f, calls } = fakeFetch(() =>
    ++n < 3
      ? new Response('', { status: 404 })
      : ok(lawSearchResponse('law', [{ 법령명한글: '건축법' }])),
  );
  const page = await drf(f).search('law', '건축법');
  assert.equal(page.hits[0].name, '건축법');
  assert.equal(calls.length, 3);
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Referer, 'https://www.law.go.kr/');
  assert.match(headers['User-Agent'], /Mozilla/u);
  assert.equal(calls[0].url.searchParams.get('type'), 'JSON');
});

test('DRF: a refusal is AUTH, a 403 is IP, and no message holds the OC', async () => {
  const { f } = fakeFetch(() => new Response('사용자 정보 검증에 실패하였습니다', { status: 200 }));
  await assert.rejects(
    drf(f).search('law', '건축법'),
    (e: unknown) => e instanceof DrfError && e.code === 'AUTH' && !e.message.includes(SECRET),
  );
  const { f: blocked } = fakeFetch(() => new Response('', { status: 403 }));
  await assert.rejects(
    drf(blocked).search('law', 'x'),
    (e: unknown) => e instanceof DrfError && e.code === 'IP',
  );
  const { f: down } = fakeFetch(() => {
    throw new Error(`connect failed https://x/?OC=${SECRET}&a=1 for ${SECRET}`);
  });
  await assert.rejects(
    drf(down, { retries: 0 }).search('law', 'x'),
    (e: unknown) => e instanceof DrfError && !e.message.includes(SECRET),
  );
  assert.equal(redact(`?OC=${SECRET}&target=law`), '?OC=***&target=law');
  assert.equal(redact(`key ${SECRET} here`, SECRET), 'key *** here');
  assert.throws(() => createDrfClient({ oc: '', budget: memoryBudget() }), DrfError);
});

test('DRF: every attempt, retries included, is taken from the budget, which stops the run', async () => {
  const { f, calls } = fakeFetch(() => new Response('', { status: 404 }));
  const budget = memoryBudget(3);
  await assert.rejects(drf(f, { budget }).search('law', 'x'), BudgetExceeded);
  assert.equal(calls.length, 3);
  assert.equal(budget.used(), 3);
});

test('budget: counted per Seoul day in a file', () => {
  const t = tempDir();
  try {
    let now = new Date('2026-10-07T10:00:00Z');
    const b = fileBudget(join(t.dir, 'calls.json'), 2, () => now);
    b.take();
    b.take();
    assert.throws(() => b.take(), BudgetExceeded);
    now = new Date('2026-10-07T15:00:00Z'); // the next day in Seoul
    b.take();
    assert.equal(b.used(), 1);
  } finally {
    t.done();
  }
});

test('DRF: search answers of laws and ordinances; the body search flag', async () => {
  const law = parseSearch(
    'law',
    lawSearchResponse(
      'law',
      [{ 법령명한글: '건축법', 법령ID: '1', 법령일련번호: '2', 시행일자: '20260101' }],
      7,
    ),
  );
  assert.deepEqual([law.total, law.hits[0].mst, law.hits[0].sourceId], [7, '2', '1']);
  const ordin = parseSearch(
    'ordin',
    lawSearchResponse('ordin', {
      자치법규명: '시험시 건축 조례',
      지자체기관명: '시험시',
      자치법규일련번호: '9',
    } as never),
  );
  assert.deepEqual([ordin.hits[0].region, ordin.hits[0].mst], ['시험시', '9']);
  const { f, calls } = fakeFetch(() => ok(lawSearchResponse('law', [])));
  await drf(f).search('law', '승강기', { body: true });
  assert.equal(calls[0].url.searchParams.get('search'), '2');
});

test('archive: one file per date, nothing rewritten, no regression, future kept apart, corrections kept', () => {
  const t = tempDir();
  try {
    const archive = new Archive(join(t.dir, 'raw'));
    const r1 = put(archive, LAW, LAW_V1);
    assert.deepEqual([r1.saved, r1.promoted, r1.previous], [true, true, null]);
    assert.equal(put(archive, LAW, LAW_V1).saved, false);
    const r2 = put(archive, LAW, LAW_V2);
    assert.deepEqual(
      [r2.promoted, r2.previous, archive.readIndex(LAW)!.current],
      [true, '20250101', '20260301'],
    );
    // A plain re-fetch that returns the old version does not move the pointer back.
    const back = put(archive, LAW, LAW_V1);
    assert.deepEqual([back.regressed, back.saved], [true, false]);
    assert.equal(archive.readIndex(LAW)!.current, '20260301');
    const fut = put(archive, LAW, LAW_FUTURE, 'eflaw');
    assert.deepEqual(
      [fut.future, fut.promoted, archive.readIndex(LAW)!.current],
      [true, false, '20260301'],
    );
    assert.equal(archive.promoteDue(LAW, '2026-12-31'), null);
    assert.equal(archive.promoteDue(LAW, '2027-01-01'), '20270101');
    assert.deepEqual(readdirSync(join(t.dir, 'raw', docPath(LAW))).sort(), [
      '20250101.json',
      '20260301.json',
      '20270101.json',
      'index.json',
    ]);
    const meta = {
      effective: '20250101',
      promulgated: '',
      promulgationNo: '',
      sourceId: '',
      mst: '',
      via: 'service' as const,
    };
    const forced = archive.record(LAW, LAW_V1, meta, { allowRegress: true, today: '2027-01-02' });
    assert.deepEqual([forced.regressed, archive.readIndex(LAW)!.current], [false, '20250101']);
    assert.deepEqual(archive.readIndex(LAW)!.rejected, ['20260301', '20270101']);
    const corrected = structuredClone(LAW_V1);
    (corrected.법령 as { 기본정보: Record<string, string> }).기본정보.공포번호 = '20001';
    assert.equal(archive.record(LAW, corrected, meta, { today: TODAY }).saved, true);
    assert.ok(existsSync(join(t.dir, 'raw', docPath(LAW), '20250101.json')));
    assert.ok(
      readdirSync(join(t.dir, 'raw', docPath(LAW))).some((n) =>
        /^20250101\.[0-9a-f]{12}\.json$/u.test(n),
      ),
    );
  } finally {
    t.done();
  }
});

test('archive paths: separators and dots in names are refused; nothing is written outside the root', () => {
  const t = tempDir();
  try {
    const archive = new Archive(join(t.dir, 'raw'));
    assert.throws(
      () => archive.indexPath({ kind: 'ordin', region: '..', name: '../../../evil' }),
      /경로 조각/u,
    );
    assert.throws(() => docPath({ kind: 'law', name: 'A/B 조례', region: null }), /경로 조각/u);
    assert.throws(() => docPath({ kind: 'ordin', name: '조례', region: '시험:시' }), /경로 조각/u);
    assert.throws(() => archive.readBody('../outside.json'), /아카이브 밖/u);
    assert.equal(
      docPath({ kind: 'ordin', name: '시험시 건축 조례', region: '시험시' }),
      'ordin/시험시/시험시건축조례',
    );
    assert.equal(isSafeSegment('피난·방화'), true);
  } finally {
    t.done();
  }
});

function fakeClient(
  hits: Record<string, SearchHit[]>,
  bodies: Record<string, Record<string, unknown>> = {},
): DrfClient & { served: string[] } {
  const served: string[] = [];
  return {
    served,
    async get() {
      return {};
    },
    async search(target, query) {
      const list = hits[`${target}:${query}`] ?? hits[query] ?? [];
      served.push(`search:${target}`);
      return { total: list.length, page: 1, hits: list };
    },
    async service(_target, id) {
      served.push(id.mst ? `service:${id.mst}` : `service-id:${id.sourceId}`);
      return bodies[id.mst ? `service:${id.mst}` : `id:${id.sourceId}`] ?? {};
    },
    async futureLaw(mst, effective) {
      served.push(`eflaw:${mst}:${effective}`);
      return bodies[`eflaw:${mst}:${effective}`] ?? bodies[`eflaw:${mst}`] ?? {};
    },
  };
}

test('identify: a law first, then an administrative rule; ordinances by region; near names when nothing matches', async () => {
  const client = fakeClient({
    'law:시험조경기준': [hit('시험조경기준 해설법', '20250101', 'x')],
    'admrul:시험조경기준': [hit('시험조경기준', '20250601', 'a1')],
    'ordin:시험시 건축 조례': [
      hit('시험시 건축 조례', '20260101', 'o1', '다른시'),
      hit('시험시 건축 조례', '20260101', 'o2', '시험시'),
    ],
  });
  const adm = await identify(client, '시험조경기준');
  assert.deepEqual([adm.entry?.kind, adm.entry?.docId], ['admrul', 'law:시험조경기준']);
  const ord = await identify(client, '시험시 건축 조례', { region: '시험시' });
  assert.deepEqual([ord.entry?.docId, ord.hits?.[0].mst], ['ordin:시험시/시험시건축조례', 'o2']);
  const none = await identify(client, '없는법');
  assert.equal(none.entry, null);
});

test('staleness: fresh, stale, not collected, not found; a future law version not yet archived is stale', async () => {
  const t = tempDir();
  try {
    const archive = new Archive(join(t.dir, 'raw'));
    put(archive, LAW, LAW_V1);
    const client = fakeClient({
      시험건축법: [hit('시험건축법', '20260301', 'm2'), hit('시험 건축법', '20250101', 'm1')],
    });
    const items = await checkStaleness(client, archive, [LAW, ORD], { today: TODAY });
    assert.deepEqual(
      items.map((i) => [i.docId, i.state, i.latest]),
      [
        ['law:시험건축법', 'stale', '20260301'],
        ['ordin:시험시/시험시건축조례', 'not-found', null],
      ],
    );
    put(archive, LAW, LAW_V2);
    assert.equal(
      (await checkStaleness(client, archive, [LAW], { today: TODAY }))[0].state,
      'fresh',
    );
    const withFuture = fakeClient({
      시험건축법: [hit('시험건축법', '20270101', 'm3'), hit('시험건축법', '20260301', 'm2')],
    });
    const before = (await checkStaleness(withFuture, archive, [LAW], { today: TODAY }))[0];
    assert.deepEqual([before.state, before.pending], ['stale', ['20270101']]);
    put(archive, LAW, LAW_FUTURE, 'eflaw');
    assert.equal(
      (await checkStaleness(withFuture, archive, [LAW], { today: TODAY }))[0].state,
      'fresh',
    );
    // An ordinance's future version cannot be fetched, so it is only noted.
    put(archive, ORD, ORDINANCE);
    const ordClient = fakeClient({
      '시험시 건축 조례': [
        hit('시험시 건축 조례', '20270101', 'o2', '시험시'),
        hit('시험시 건축 조례', '20260101', 'o1', '시험시'),
      ],
    });
    const ord = (await checkStaleness(ordClient, archive, [ORD], { today: TODAY }))[0];
    assert.deepEqual([ord.state, ord.pending], ['fresh', ['20270101']]);
  } finally {
    t.done();
  }
});

test('fetch: a law is asked for by effective date through eflaw, current then staged and future versions; another document is refused', async () => {
  const t = tempDir();
  try {
    const archive = new Archive(join(t.dir, 'raw'));
    // As 법제처 answers (2026-12-14): the law search lists the version in force; the eflaw
    // search lists every stage, here a later stage of the same promulgation under the same MST.
    const client = fakeClient(
      {
        'law:시험건축법': [hit('시험건축법', '20260301', 'm2')],
        'eflaw:시험건축법': [
          hit('시험건축법', '20270101', 'm2'),
          hit('시험건축법', '20260301', 'm2'),
        ],
      },
      { 'eflaw:m2:20260301': LAW_V2, 'eflaw:m2:20270101': LAW_FUTURE },
    );
    const r = await fetchDocument(client, archive, LAW, { today: TODAY });
    assert.ok(r.ok, r.detail);
    assert.deepEqual(client.served, [
      'search:law',
      'eflaw:m2:20260301',
      'search:eflaw',
      'eflaw:m2:20270101',
    ]);
    assert.equal(archive.readIndex(LAW)!.current, '20260301');
    assert.deepEqual(
      archive.readIndex(LAW)!.versions.map((v) => v.effective),
      ['20260301', '20270101'],
    );
    // Again: the future version is archived already, so it is not asked for.
    const again = fakeClient(
      {
        'law:시험건축법': [hit('시험건축법', '20260301', 'm2')],
        'eflaw:시험건축법': [hit('시험건축법', '20270101', 'm2')],
      },
      { 'eflaw:m2:20260301': LAW_V2 },
    );
    await fetchDocument(again, archive, LAW, { today: TODAY });
    assert.deepEqual(again.served, ['search:law', 'eflaw:m2:20260301', 'search:eflaw']);
    const wrong = fakeClient(
      { 'law:시험건축법': [hit('시험건축법', '20260301', 'mx')] },
      { 'eflaw:mx': ORDINANCE },
    );
    assert.equal((await fetchDocument(wrong, archive, LAW, { today: TODAY })).ok, false);
  } finally {
    t.done();
  }
});

test('fetch: a law with only future versions in search keeps the future text and no current version', async () => {
  const t = tempDir();
  try {
    const archive = new Archive(join(t.dir, 'raw'));
    const client = fakeClient(
      { 'law:시험건축법': [hit('시험건축법', '20270101', 'm3')] },
      { 'eflaw:m3': LAW_FUTURE },
    );
    const r = await fetchDocument(client, archive, LAW, { today: TODAY });
    assert.equal(r.ok, true);
    assert.equal(archive.readIndex(LAW)!.current, null);
  } finally {
    t.done();
  }
});

test('fetch: the law body request carries target=eflaw, the MST and efYd, never an ID', async () => {
  const t = tempDir();
  try {
    const archive = new Archive(join(t.dir, 'raw'));
    const { f, calls } = fakeFetch((url) =>
      url.pathname.endsWith('lawSearch.do')
        ? ok(
            lawSearchResponse('law', [
              { 법령명한글: '시험건축법', 법령ID: '1', 법령일련번호: 'm2', 시행일자: '20260301' },
            ]),
          )
        : ok(LAW_V2),
    );
    const client = drf(f);
    const r = await fetchDocument(client, archive, LAW, { today: TODAY });
    assert.ok(r.ok, r.detail);
    const service = calls.find((c) => c.url.pathname.endsWith('lawService.do'))!.url.searchParams;
    assert.deepEqual(
      [service.get('target'), service.get('MST'), service.get('efYd'), service.get('ID')],
      ['eflaw', 'm2', '20260301', null],
    );
    assert.equal(calls.filter((c) => c.url.searchParams.get('target') === 'eflaw').length, 2);
    await assert.rejects(client.service('ordin', {}), DrfError);
  } finally {
    t.done();
  }
});
