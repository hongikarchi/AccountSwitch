// The local database: build from the archive, the checks, lookup by date, search, relations,
// delegation tables and attachment text in search.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Aliases } from '../lib/aliases.ts';
import { build, lookup, search, expandQuery } from '../lib/store.ts';
import type { ArticleResult } from '../lib/store.ts';
import { fixtureArchive, tempDir, TODAY } from './helpers.ts';

const resolveLaw = (n: string) => new Aliases().resolve(n);

function built(extra: Parameters<typeof build>[0] extends infer T ? Partial<T> : never = {}) {
  const t = tempDir();
  const archive = fixtureArchive(t.dir);
  const { db, summary } = build({ archive, dbPath: ':memory:', today: TODAY, ...extra });
  return { t, db, summary, archive };
}

const article = (r: ArticleResult | { error: string }): ArticleResult => {
  if ('error' in r) throw new Error(r.error);
  return r;
};

test('build: every document, version and unit; the checks pass', () => {
  const { t, db, summary } = built();
  try {
    assert.equal(summary.documents, 4);
    assert.equal(summary.versions, 6);
    assert.deepEqual(summary.failures, []);
    for (const c of summary.checks) assert.ok(c.pass, `${c.id}: ${c.failures.join('; ')}`);
    const statuses = db
      .prepare(
        "SELECT effective_date AS e, status FROM versions WHERE document_id = 'law:시험건축법' ORDER BY e",
      )
      .all();
    assert.deepEqual(
      statuses.map((r) => r.status),
      ['repealed', 'in-force', 'not-yet'],
    );
  } finally {
    db.close();
    t.done();
  }
});

test('lookup: the version in force on the day; a later day gives the future text; an earlier day the old text', () => {
  const { t, db } = built();
  try {
    const now = article(lookup(db, 'law:시험건축법/제61조/①', { day: TODAY, resolveLaw }));
    assert.equal(now.status, 'in-force');
    assert.equal(now.versionEffective, '2026-03-01');
    assert.match(now.text, /전용주거지역과 일반주거지역/u);
    const later = article(lookup(db, '시험건축법 제61조 제1항', { day: '2027-01-01', resolveLaw }));
    assert.match(later.text, /개정 예정/u);
    assert.equal(later.status, 'in-force');
    const earlier = article(
      lookup(db, 'law:시험건축법/제61조/①', { day: '2025-06-01', resolveLaw }),
    );
    assert.doesNotMatch(earlier.text, /전용주거지역/u);
    assert.deepEqual(
      now.otherVersions.map((v) => [v.effective, v.same]),
      [
        ['2025-01-01', false],
        ['2027-01-01', false],
      ],
    );
  } finally {
    db.close();
    t.done();
  }
});

test('lookup: an article added later is not yet before its day; an article whose own date is later is not yet', () => {
  const { t, db } = built();
  try {
    const added = article(lookup(db, 'law:시험건축법/제64조', { day: '2025-06-01', resolveLaw }));
    assert.equal(added.status, 'not-yet');
    const own = article(lookup(db, 'law:시험건축법/제63조', { day: TODAY, resolveLaw }));
    assert.deepEqual([own.status, own.effectiveDate], ['not-yet', '2099-12-31']);
    assert.ok('error' in lookup(db, 'law:없는법/제1조', { resolveLaw }));
    assert.ok('error' in lookup(db, 'law:시험건축법/제999조', { day: TODAY, resolveLaw }));
  } finally {
    db.close();
    t.done();
  }
});

test('lookup: the whole article with its paragraphs; children listed; relations both ways', () => {
  const { t, db } = built();
  try {
    const a = article(lookup(db, 'law:시험건축법/제61조', { day: TODAY, resolveLaw }));
    assert.match(a.text, /① .*② /u);
    assert.deepEqual(
      a.children.map((c) => c.ref),
      ['law:시험건축법/제61조/①', 'law:시험건축법/제61조/②'],
    );
    assert.equal(a.sourceUrl, encodeURI('https://www.law.go.kr/법령/시험건축법/제61조'));
    // The decree's 법 제61조제1항 points here.
    assert.ok(
      a.citedBy.some((c) => c.fromRef === 'law:시험건축법시행령/제86조/①'),
      JSON.stringify(a.citedBy),
    );
    // 대통령령으로 정하는 → the decree.
    assert.ok(
      a.references.some((r) => r.type === 'delegates' && r.toDocument === 'law:시험건축법시행령'),
    );
    const adm = article(lookup(db, 'law:시험조경기준/제2조', { day: TODAY, resolveLaw }));
    assert.equal(adm.sourceUrl, encodeURI('https://www.law.go.kr/행정규칙/시험조경기준'));
    const ord = article(
      lookup(db, 'ordin:시험시/시험시 건축 조례/별표1', { day: TODAY, resolveLaw }),
    );
    assert.equal(ord.bodyMissing, true);
    assert.equal(ord.attachment, 'https://www.law.go.kr/flDownload.do?flSeq=999');
  } finally {
    db.close();
    t.done();
  }
});

test('search: words, then grams with particles and spacing, then synonyms; only versions in force', () => {
  const { t, db } = built();
  try {
    assert.equal(search(db, '정북방향')[0]?.ref, 'law:시험건축법/제61조');
    const particle = search(db, '부설주차장을');
    assert.ok(
      particle.some((h) => h.ref === 'law:시험건축법/제61조의2'),
      JSON.stringify(particle),
    );
    assert.ok(search(db, '공개공지').some((h) => h.ref === 'law:시험건축법/제64조'));
    assert.ok(
      !search(db, '개정 예정').some((h) => h.ref.startsWith('law:시험건축법/')),
      'the future version is not indexed',
    );
    assert.deepEqual(search(db, '없는낱말들'), []);
    const expand = { '차 댈 곳': ['부설주차장'] };
    assert.deepEqual(expandQuery('차 댈 곳 필요?', expand), ['부설주차장']);
    const viaSynonym = search(db, '차 댈 곳', { expand });
    assert.ok(
      viaSynonym.some((h) => h.via === 'synonyms' && h.ref === 'law:시험건축법/제61조의2'),
      JSON.stringify(viaSynonym),
    );
    const inDecree = search(db, '높이', { document: 'law:시험건축법시행령' });
    assert.ok(
      inDecree.length > 0 && inDecree.every((h) => h.ref.startsWith('law:시험건축법시행령/')),
    );
  } finally {
    db.close();
    t.done();
  }
});

test('build: attachment text replaces the box-table text in search; delegation tables are linked both ways', () => {
  const tableText = new Map([
    ['ordin:시험시/시험시건축조례/별표1', '위락시설 80제곱미터당 1대 [시험 문구]'],
  ]);
  const tiers = [
    {
      law: '시험건축법',
      articles: {
        제61조: {
          title: '높이',
          시행령: [{ law: '시험건축법 시행령', article: '제86조', title: '높이 제한' }],
        },
      },
    },
  ];
  const { t, db, summary } = built({ tableText, tiers });
  try {
    assert.equal(summary.tablesMerged, 1);
    assert.equal(summary.tierLinks, 1);
    assert.equal(search(db, '위락시설')[0]?.ref, 'ordin:시험시/시험시건축조례/별표1');
    const law = article(lookup(db, 'law:시험건축법/제61조/①', { day: TODAY, resolveLaw }));
    assert.deepEqual(
      law.tiers.map((x) => x.ref),
      ['law:시험건축법시행령/제86조'],
    );
    const dec = article(lookup(db, 'law:시험건축법시행령/제86조', { day: TODAY, resolveLaw }));
    assert.deepEqual(
      dec.delegatedFrom.map((x) => x.ref),
      ['law:시험건축법/제61조'],
    );
  } finally {
    db.close();
    t.done();
  }
});

test('build: a future version is promoted when its day comes, with no fetch', () => {
  const t = tempDir();
  try {
    const archive = fixtureArchive(t.dir);
    const { db } = build({ archive, dbPath: ':memory:', today: '2027-01-02' });
    const row = db
      .prepare("SELECT current_version FROM documents WHERE id = 'law:시험건축법'")
      .get();
    assert.equal(row?.current_version, 'law:시험건축법@2027-01-01');
    assert.ok(search(db, '개정 예정').some((h) => h.ref.startsWith('law:시험건축법/')));
    db.close();
  } finally {
    t.done();
  }
});
