// Normalisation traps found in real use (an article whose own text is its title only, ordinance
// items, 별표 numbering and the 서식 flag, box-table cells, every 부칙, one number used twice),
// reproduced with made-up answers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeRaw, plainItems } from '../lib/normalize.ts';
import { ADMRUL, DECREE, LAW_V1, ORDINANCE, withDuplicateTable } from './fixtures.ts';

const byRef = (raw: Record<string, unknown>) =>
  new Map(normalizeRaw(raw).units.map((u) => [u.ref, u]));

test('법률: 조·항·호·목 ref와 표기', () => {
  const doc = normalizeRaw(LAW_V1);
  assert.equal(doc.docId, 'law:시험건축법');
  assert.equal(doc.effective, '2025-01-01');
  assert.equal(doc.promulgated, '2024-12-31');
  const u = new Map(doc.units.map((x) => [x.ref, x]));
  for (const ref of [
    'law:시험건축법/제1조',
    'law:시험건축법/제2조',
    'law:시험건축법/제2조/①',
    'law:시험건축법/제2조/①/1',
    'law:시험건축법/제2조/①/2',
    'law:시험건축법/제2조/①/2/가',
    'law:시험건축법/제2조/①/2/나',
    'law:시험건축법/제2조/②',
    'law:시험건축법/제61조/①',
    'law:시험건축법/제61조의2',
  ])
    assert.ok(u.has(ref), ref);
  assert.equal(u.get('law:시험건축법/제2조/①/2/가')!.label, '제2조 제1항 제2호 가목');
  assert.equal(u.get('law:시험건축법/제2조/①/2/가')!.parentRef, 'law:시험건축법/제2조/①/2');
  assert.equal(u.get('law:시험건축법/제61조')!.chapter, '제7장 건축물의 높이');
});

test('함정: 조문 text가 제목뿐이면 하위 항·호를 합친다', () => {
  const u = byRef(LAW_V1);
  const art = u.get('law:시험건축법/제61조')!;
  assert.match(
    art.text,
    /^제61조\(일조 등의 확보를 위한 건축물의 높이 제한\) ① \[시험 문구\] 주거지역/u,
  );
  assert.match(art.text, /② \[시험 문구\] 제1항에도 불구하고/u);
  const para = u.get('law:시험건축법/제2조/①')!;
  assert.match(para.text, /1\. "대지"란/u);
  assert.match(para.text, /가\. \[시험 문구\] 지붕과 기둥/u);
});

test('삭제 조문과 조문 시행일', () => {
  const u = byRef(LAW_V1);
  assert.equal(u.get('law:시험건축법/제62조')!.deleted, true);
  assert.equal(u.get('law:시험건축법/제61조')!.deleted, false);
  assert.equal(u.get('law:시험건축법/제63조')!.artEffective, '2099-12-31');
});

test('별표: 괘선표를 셀로 나누고 여러 줄 셀을 합친다, 서식은 뺀다', () => {
  const doc = normalizeRaw(LAW_V1);
  const tables = doc.units.filter((x) => x.kind === 'table');
  assert.equal(tables.length, 1);
  const t = tables[0];
  assert.equal(t.ref, 'law:시험건축법/별표1');
  assert.equal(t.label, '별표 1');
  assert.match(t.text, /1\. 단독주택 │ 시설면적 100㎡당 1대/u);
  // A fixed-width cut inside a word is joined (heuristic: 다세대 + 주택).
  assert.match(t.text, /2\. 공동주택 \(다세대주택 포함\) │ 세대당 1대 \(시험 문구\)/u);
  assert.equal(t.attachment, 'https://www.law.go.kr/LSW/flDownload.do?flSeq=1');
});

test('부칙: 공포번호 ref와 부칙 안 조', () => {
  const u = byRef(LAW_V1);
  const root = u.get('law:시험건축법/부칙20000')!;
  assert.equal(root.kind, 'addenda');
  assert.equal(root.parentRef, null);
  assert.equal(root.label, '부칙(20000)');
  const art = u.get('law:시험건축법/부칙20000/제2조')!;
  assert.equal(art.title, '경과조치');
  assert.equal(art.parentRef, root.ref);
});

test('자치법규: ordin: ref, 평문 항·호, 가지 조, 별표 순번·서식 구분 함정', () => {
  const doc = normalizeRaw(ORDINANCE);
  assert.equal(doc.docId, 'ordin:시험시/시험시건축조례');
  assert.equal(doc.region, '시험시');
  const u = new Map(doc.units.map((x) => [x.ref, x]));
  assert.ok(u.has('ordin:시험시/시험시건축조례/제1조'));
  assert.equal(u.get('ordin:시험시/시험시건축조례/제2조/①/1')!.text, '1. 공동주택: 2미터 이상');
  assert.equal(u.get('ordin:시험시/시험시건축조례/제2조/①/2')!.text, '2. 판매시설: 3미터 이상');
  assert.ok(u.has('ordin:시험시/시험시건축조례/제2조/②'));
  assert.ok(u.has('ordin:시험시/시험시건축조례/제2조의2'));
  // 서식 in 별표구분, but the title says [별표 1]: a 별표, numbered by its title (1), not its position (2).
  const table = u.get('ordin:시험시/시험시건축조례/별표1')!;
  assert.equal(table.bodyMissing, true);
  assert.equal(table.text, '[별표 1] 시험 주차 기준(제2조의2 관련)');
  assert.ok(u.has('ordin:시험시/시험시건축조례/부칙501'));
});

test('시행령과 행정규칙', () => {
  const dec = byRef(DECREE);
  assert.ok(dec.has('law:시험건축법시행령/제86조/①'));
  const adm = normalizeRaw(ADMRUL);
  assert.equal(adm.docId, 'law:시험조경기준');
  const u = new Map(adm.units.map((x) => [x.ref, x]));
  assert.ok(u.has('law:시험조경기준/제2조/①'));
  assert.match(u.get('law:시험조경기준/제2조')!.text, /15퍼센트/u);
});

test('같은 번호 두 번: 뒤의 것에 -2를 붙여 둘 다 남긴다', () => {
  const doc = normalizeRaw(withDuplicateTable(LAW_V1));
  assert.deepEqual(
    doc.units.filter((x) => x.kind === 'table').map((x) => x.ref),
    ['law:시험건축법/별표1', 'law:시험건축법/별표1-2'],
  );
  assert.equal(doc.collisions.length, 1);
});

test('결정적: 같은 RAW → 같은 단위', () => {
  const a = normalizeRaw(LAW_V1).units.map((x) => `${x.ref}:${x.hash}`);
  const b = normalizeRaw(structuredClone(LAW_V1)).units.map((x) => `${x.ref}:${x.hash}`);
  assert.deepEqual(a, b);
  assert.equal(new Set(a.map((x) => x.split(':').slice(0, -1).join(':'))).size, a.length);
});

/** An ordinance as ELIS sends it: one 부칙 object with parallel arrays, amendment notes inside an article. */
function elisOrdinance() {
  const raw = structuredClone(ORDINANCE) as {
    LawService: Record<string, unknown> & { 조문: { 조: Record<string, unknown>[] } };
  };
  raw.LawService.부칙 = {
    부칙공포일자: ['20000925', '20051010', '20251231'],
    부칙공포번호: ['03785', '04100', '00501'],
    부칙내용: [
      '부칙 <제3785호, 2000.9.25>제1조 (시행일) [시험 문구] 이 조례는 공포한 날부터 시행한다제2조 (경과조치) [시험 문구] 이 조례 시행 전에 신청한 것은 종전 규정에 따른다.',
      '부칙 <제4100호, 2005.10.10> [시험 문구] 이 조례는 공포한 날부터 시행한다.',
      '부칙 <제501호, 2025.12.31> [시험 문구] 이 조례는 2026년 1월 1일부터 시행한다.',
    ],
  };
  raw.LawService.조문.조.push({
    조문번호: '000300',
    조문여부: 'Y',
    조제목: '높이',
    조내용:
      '제3조(높이) ① [시험 문구] 높이는 다음 각 호에 따른다. <개정 2019. 7. 18.> 1. 주거지역: 10미터 2. 상업지역: 20미터 <신설 2011. 3. 2.> ② [시험 문구] 제1항은 시장이 정한다. [전문개정 2011. 1. 1.]',
  });
  return raw;
}

test('자치법규 부칙: 나란한 배열을 부칙 하나씩 짝짓고, 이어 붙은 부칙 조를 나눈다', () => {
  const doc = normalizeRaw(elisOrdinance());
  const addenda = doc.units.filter((u) => u.kind === 'addenda' && !u.parentRef);
  assert.deepEqual(
    addenda.map((u) => [u.ref, u.artEffective]),
    [
      ['ordin:시험시/시험시건축조례/부칙03785', '2000-09-25'],
      ['ordin:시험시/시험시건축조례/부칙04100', '2005-10-10'],
      ['ordin:시험시/시험시건축조례/부칙00501', '2025-12-31'],
    ],
  );
  const u = new Map(doc.units.map((x) => [x.ref, x]));
  assert.equal(u.get('ordin:시험시/시험시건축조례/부칙03785/제2조')!.title, '경과조치');
  assert.ok(u.has('ordin:시험시/시험시건축조례/부칙03785/제1조'));
  assert.doesNotMatch(u.get('ordin:시험시/시험시건축조례/부칙04100')!.text, /03785|경과조치/u);
});

test('평문 호: 개정 표시 안의 날짜(2019. 7. 18.)를 호로 읽지 않는다', () => {
  const doc = normalizeRaw(elisOrdinance());
  const items = doc.units
    .filter((x) => x.ref.startsWith('ordin:시험시/시험시건축조례/제3조/') && x.kind === 'item')
    .map((x) => x.ref);
  assert.deepEqual(items, [
    'ordin:시험시/시험시건축조례/제3조/①/1',
    'ordin:시험시/시험시건축조례/제3조/①/2',
  ]);
  const u = new Map(doc.units.map((x) => [x.ref, x]));
  assert.match(u.get('ordin:시험시/시험시건축조례/제3조/①')!.ownText, /<개정 2019\. 7\. 18\.>$/u);
  assert.equal(
    u.get('ordin:시험시/시험시건축조례/제3조/①/2')!.ownText,
    '2. 상업지역: 20미터 <신설 2011. 3. 2.>',
  );
  // A number out of sequence (5 after 1) belongs to the item before.
  assert.deepEqual(
    plainItems('1. 가 5. 나 2. 다').map((x) => [x.no, x.body]),
    [
      ['1', '가 5. 나'],
      ['2', '다'],
    ],
  );
  assert.deepEqual(
    plainItems('1. 가 1의2. 나 2. 다').map((x) => x.no),
    ['1', '1의2', '2'],
  );
});
