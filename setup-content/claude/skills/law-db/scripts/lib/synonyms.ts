// Widens the query-expansion dictionary from 법제처's term data (everyday terms `dlytrm`, law terms
// `lstrm`). Their search matches parts of words, so a seed pulls in unrelated terms; only terms
// that start or end with the seed, and are at most five letters longer, are taken, the closest
// six per seed. Seeds are building terms of three letters or more: two-letter common nouns pulled
// in unrelated families of terms. Two calls per seed.

import type { DrfClient } from './drf.ts';
import { arr } from './drf.ts';
import { matchKey } from './text.ts';

export const SEEDS = [
  '건축면적',
  '연면적',
  '용적률',
  '건폐율',
  '높이제한',
  '가로구역',
  '일조권',
  '이격거리',
  '대지면적',
  '근린생활시설',
  '판매시설',
  '업무시설',
  '공동주택',
  '다중이용업소',
  '다중생활시설',
  '노유자시설',
  '위락시설',
  '숙박시설',
  '오피스텔',
  '용도변경',
  '부속용도',
  '직통계단',
  '피난계단',
  '특별피난계단',
  '방화구획',
  '내화구조',
  '피난안전구역',
  '비상용승강기',
  '피난용승강기',
  '옥외피난계단',
  '제연설비',
  '스프링클러',
  '방화문',
  '마감재료',
  '부설주차장',
  '기계식주차장',
  '주차단위구획',
  '장애인전용주차구역',
  '교통영향평가',
  '대지안의공지',
  '공개공지',
  '건축선',
  '건축한계선',
  '대지경계선',
  '조경면적',
  '생태면적률',
  '지구단위계획',
  '도시관리계획',
  '개발진흥지구',
  '용도지역',
  '용도지구',
  '토지거래허가',
  '대수선',
  '리모델링',
  '가설건축물',
  '사용승인',
  '착공신고',
  '건축위원회',
  '해체계획서',
  '빗물이용시설',
  '에너지절약계획서',
  '녹색건축인증',
  '정화조',
  '오수처리시설',
  '결로방지',
];

const MAX_PER_SEED = 6;

export function relevant(seed: string, term: string): boolean {
  const t = matchKey(term);
  const s = matchKey(seed);
  if (!t || t === s || t.length > s.length + 5) return false;
  return t.startsWith(s) || t.endsWith(s);
}

export function termsOf(json: Record<string, unknown> | null): string[] {
  if (!json) return [];
  const root = (json[Object.keys(json)[0]] ?? {}) as Record<string, unknown>;
  const list = arr(
    (root['일상용어'] ?? root['lstrm'] ?? root['법령용어'] ?? root['dlytrm'] ?? []) as
      | Record<string, unknown>[]
      | Record<string, unknown>,
  );
  return list
    .map((x) => String(x['용어명'] ?? x['일상용어명'] ?? x['법령용어명'] ?? ''))
    .filter(Boolean);
}

export async function findSynonyms(
  client: DrfClient,
  seeds: string[],
  existing: Record<string, string[]>,
): Promise<Record<string, string[]>> {
  const added: Record<string, string[]> = {};
  for (const seed of seeds) {
    const found = new Set<string>();
    for (const target of ['dlytrm', 'lstrm'])
      for (const t of termsOf(
        await client.get('lawSearch.do', { target, query: seed, display: '20' }),
      ))
        if (relevant(seed, t)) found.add(t.trim());
    const have = new Set(existing[seed] ?? []);
    const fresh = [...found]
      .sort((a, b) => matchKey(a).length - matchKey(b).length || a.localeCompare(b))
      .slice(0, MAX_PER_SEED)
      .filter((t) => !have.has(t));
    if (fresh.length) added[seed] = fresh;
  }
  return added;
}
