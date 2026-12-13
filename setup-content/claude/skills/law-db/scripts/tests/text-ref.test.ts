// Text folding, grams, dates, refs, labels, links and abbreviations.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Aliases, loadAliases } from '../lib/aliases.ts';
import { seoulDate, seoulDay } from '../lib/date.ts';
import { articleLabel, formatRef, parseRef, sourceUrlFor } from '../lib/ref.ts';
import { SKILL_DIR } from '../lib/setup.ts';
import {
  bigramQuery,
  bigrams,
  docKey,
  isoDate,
  matchKey,
  normalizeChars,
  normalizeText,
  stripParticles,
} from '../lib/text.ts';

const aliasData = loadAliases(join(SKILL_DIR, 'data', 'aliases.json'));
const aliases = new Aliases(aliasData);
const canonical = (s: string) => {
  const p = parseRef(s, (n) => aliases.resolve(n));
  return p ? formatRef(p) : null;
};

test('character folding: middle dots, dashes, spaces, §', () => {
  assert.equal(normalizeChars('정신병원·요양병원'), '정신병원ㆍ요양병원');
  assert.equal(normalizeChars('A–B'), 'A-B');
  assert.equal(normalizeChars('§ 34'), '제34');
  assert.equal(normalizeText('  가　나   다 '), '가 나 다');
});

test('document keys and match keys', () => {
  assert.equal(docKey('건축법 시행령'), '건축법시행령');
  assert.equal(
    docKey('건축물의 피난·방화구조 등의 기준에 관한 규칙'),
    '건축물의피난ㆍ방화구조등의기준에관한규칙',
  );
  assert.equal(matchKey('건축물의 피난ㆍ방화구조'), matchKey('건축물의피난·방화구조'));
});

test('Hangul grams: inside words and across one space', () => {
  assert.equal(bigrams('부설주차장을'), '부설 설주 주차 차장 장을');
  assert.ok(bigrams('공개 공지').split(' ').includes('개공'));
  assert.ok(!bigrams('공개, 공지').split(' ').includes('개공'));
  assert.equal(bigramQuery('주차'), '"주차"');
  assert.equal(bigramQuery('a'), null);
});

test('gram query drops a trailing particle so other particles in the text still match', () => {
  assert.equal(stripParticles('주차장을 공개공지를 높이'), '주차장 공개공지 높이');
  assert.equal(bigramQuery('주차장을'), '"주차" AND "차장"');
  assert.ok(!String(bigramQuery('주차장을 설치')).includes('장설'));
  const text = new Set(bigrams('부설주차장은 설치한다').split(' '));
  for (const g of String(bigramQuery('부설주차장을')).match(/[가-힣]{2}/gu) ?? [])
    assert.ok(text.has(g), g);
});

test('dates, and the Seoul day', () => {
  assert.equal(isoDate('20260101'), '2026-01-01');
  assert.equal(isoDate('2026. 1. 2.'), '2026-01-02');
  assert.equal(isoDate(''), null);
  assert.equal(seoulDate(new Date('2026-10-07T14:59:59Z')), '2026-10-07');
  assert.equal(seoulDate(new Date('2026-10-07T15:00:00Z')), '2026-10-08');
  assert.equal(seoulDay(new Date('2026-10-07T23:30:00Z')), '20261008');
});

test('refs: stored form, spacing, abbreviations with 시행령, ordinances untouched', () => {
  assert.equal(canonical('law:건축법 시행령/제86조/①'), 'law:건축법시행령/제86조/①');
  assert.equal(canonical('law:건축법/제 61 조'), 'law:건축법/제61조');
  assert.equal(
    canonical('ordin:시험시/시험시 건축 조례/제5조'),
    'ordin:시험시/시험시건축조례/제5조',
  );
  assert.equal(
    canonical('law:국토계획법 시행령/제84조/①/4'),
    'law:국토의계획및이용에관한법률시행령/제84조/①/4',
  );
  assert.equal(
    canonical('law:장애인등편의법/제4조'),
    'law:장애인ㆍ노인ㆍ임산부등의편의증진보장에관한법률/제4조',
  );
  assert.equal(canonical('law:건축령/제86조'), 'law:건축법시행령/제86조');
  assert.equal(canonical('ordin:시험시/국토계획법/제1조'), 'ordin:시험시/국토계획법/제1조');
  assert.equal(canonical('rule:x/y'), null);
  assert.deepEqual(parseRef('law:건축법/제2조/①/2/가')?.path, ['제2조', '①', '2', '가']);
});

test('refs written as a sentence', () => {
  assert.equal(canonical('건축법 제61조 제1항'), 'law:건축법/제61조/①');
  assert.equal(
    canonical('건축법 시행령 제86조 제1항 제2호 가목'),
    'law:건축법시행령/제86조/①/2/가',
  );
  assert.equal(canonical('건축법 제61조의2'), 'law:건축법/제61조의2');
  assert.equal(canonical('주차장법 시행령 별표 1'), 'law:주차장법시행령/별표1');
  assert.equal(canonical('국토계획법 제76조'), 'law:국토의계획및이용에관한법률/제76조');
  assert.equal(canonical('그냥 문장'), null);
});

test('labels and 법제처 links; an administrative rule never links under /법령/', () => {
  assert.equal(articleLabel(['제61조', '①']), '제61조 제1항');
  assert.equal(articleLabel(['제2조', '①', '2', '가']), '제2조 제1항 제2호 가목');
  assert.equal(articleLabel(['부칙20000', '제2조']), '부칙(20000) 제2조');
  assert.equal(articleLabel(['별표1-2']), '별표 1-2');
  assert.equal(
    sourceUrlFor('law', '건축법 시행령', ['제86조', '①']),
    encodeURI('https://www.law.go.kr/법령/건축법시행령/제86조'),
  );
  assert.equal(
    sourceUrlFor('law', '건축법', ['별표1']),
    encodeURI('https://www.law.go.kr/법령/건축법'),
  );
  assert.equal(
    sourceUrlFor('admrul', '조경기준', ['제2조']),
    encodeURI('https://www.law.go.kr/행정규칙/조경기준'),
  );
  assert.equal(
    sourceUrlFor('ordin', '시험시 건축 조례', ['제2조']),
    encodeURI('https://www.law.go.kr/자치법규/시험시건축조례'),
  );
  assert.equal(sourceUrlFor('notice', '시험 고시', []), null);
});

test('the shipped dictionaries hold laws only and parse', () => {
  for (const full of Object.keys(aliasData.alias)) assert.doesNotMatch(full, /조례/u, full);
  assert.equal(
    aliases.officialName('국토계획법 시행령', aliasData),
    '국토의 계획 및 이용에 관한 법률 시행령',
  );
  assert.equal(aliases.officialName('건축법', aliasData), '건축법');
  const syn = JSON.parse(readFileSync(join(SKILL_DIR, 'data', 'synonyms.json'), 'utf8')) as {
    expand: Record<string, string[]>;
  };
  assert.ok(Object.keys(syn.expand).length > 20);
  const preset = JSON.parse(
    readFileSync(join(SKILL_DIR, 'data', 'building-laws.json'), 'utf8'),
  ) as { laws: { name: string; target: string }[] };
  assert.ok(preset.laws.every((l) => l.target === 'law' || l.target === 'admrul'));
});
