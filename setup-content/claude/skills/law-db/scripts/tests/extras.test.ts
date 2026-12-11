// Delegation tables, attachments, notices, synonyms, the data folder, the key and the command line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Archive } from '../lib/archive.ts';
import { convertAttachment, markdownText, tableTexts } from '../lib/attachments.ts';
import { memoryBudget } from '../lib/budget.ts';
import { createDrfClient } from '../lib/drf.ts';
import { normalizeRaw } from '../lib/normalize.ts';
import { importNotice } from '../lib/notice.ts';
import { checkDataDir, defaultDataDir, nodeTooOld, readKey, SKILL_DIR } from '../lib/setup.ts';
import { relevant, termsOf } from '../lib/synonyms.ts';
import { fetchTiers, parseTiers } from '../lib/tiers.ts';
import { fakeFetch, noSleep, ok, tempDir } from './helpers.ts';

const THD = {
  ThdCmpService: {
    위임조문삼단비교: {
      법률조문: [
        {
          조번호: '0061',
          조가지번호: '00',
          조제목: '제61조(일조 등의 확보)',
          시행령조문: { 법령명: '시험건축법 시행령', 조번호: '0086', 조제목: '제86조(높이 제한)' },
        },
        // The next row of the same article: the decree's name is left out and carried on.
        {
          조번호: '0061',
          조가지번호: '00',
          시행령조문: [{ 조번호: '0087', 조제목: '제87조(예외)' }],
          시행규칙조문: { 법령명: '시험건축법 시행규칙', 조번호: '0010' },
        },
        { 조번호: '0062', 조가지번호: '02', 조제목: '제62조의2(위임 없음)' },
        { 조문여부: 'N', 조번호: '0001' },
      ],
    },
  },
};

test('delegation table: rows of one article merge; the lower law name carries on; articles without links drop', () => {
  const t = parseTiers('시험건축법', THD);
  assert.deepEqual(Object.keys(t.articles), ['제61조']);
  assert.deepEqual(
    t.articles['제61조'].시행령?.map((l) => `${l.law} ${l.article}`),
    ['시험건축법 시행령 제86조', '시험건축법 시행령 제87조'],
  );
  assert.deepEqual(
    t.articles['제61조'].시행규칙?.map((l) => l.article),
    ['제10조'],
  );
  assert.equal(t.articles['제61조'].title, '일조 등의 확보');
});

test('delegation table: found through its search entry and fetched by MST with knd=2', async () => {
  const { f, calls } = fakeFetch((url) =>
    url.pathname.endsWith('lawSearch.do')
      ? ok({
          thdCmpLawSearch: {
            thdCmp: [
              {
                법령명한글: '시험건축법',
                위임조문_삼단비교상세링크: '/DRF/lawService.do?target=thdCmp&MST=777&knd=2',
              },
            ],
          },
        })
      : ok(THD),
  );
  const client = createDrfClient({
    oc: 'x1',
    budget: memoryBudget(),
    fetch: f,
    sleep: noSleep,
    minIntervalMs: 0,
  });
  const t = await fetchTiers(client, '시험건축법');
  assert.ok(t && t.articles['제61조']);
  assert.deepEqual(
    [calls[1].url.searchParams.get('MST'), calls[1].url.searchParams.get('knd')],
    ['777', '2'],
  );
});

test('attachments: downloaded into a fresh folder, converted, kept as Markdown, the download removed; only law.go.kr', async () => {
  const t = tempDir();
  try {
    const { f } = fakeFetch(
      () =>
        new Response(Buffer.concat([Buffer.from('%PDF-1.4 '), Buffer.alloc(2000, 32)]), {
          status: 200,
        }),
    );
    let seen = '';
    const convert = (input: string, output: string) => {
      seen = input;
      writeFileSync(output, '| 용도 | 기준 |\n| --- | --- |\n| 위락시설 | 80제곱미터당 1대 |\n');
    };
    const dirs = { tables: join(t.dir, 'tables'), work: join(t.dir, 'work') };
    const unit = {
      ref: 'ordin:시험시/시험시건축조례/별표1',
      attachment: 'https://www.law.go.kr/flDownload.do?flSeq=999',
      hash: 'h',
    };
    const entry = await convertAttachment(unit, dirs, { fetch: f, convert });
    assert.match(seen, /input\.pdf$/u);
    assert.ok(existsSync(entry.file));
    assert.deepEqual(readdirSync(dirs.work), []);
    assert.equal(
      tableTexts({ [unit.ref]: entry }).get(unit.ref),
      '용도 기준 위락시설 80제곱미터당 1대',
    );
    await assert.rejects(
      convertAttachment({ ...unit, attachment: 'https://example.com/x.hwp' }, dirs, {
        fetch: f,
        convert,
      }),
      /법제처 주소가 아닌/u,
    );
    assert.equal(markdownText('![x](y.png)\n<table><tr><td>가</td></tr></table>'), '가');
  } finally {
    t.done();
  }
});

test('notice: imported through the converter as articles, with the original MD5; the same file again changes nothing', () => {
  const t = tempDir();
  try {
    const archive = new Archive(join(t.dir, 'raw'));
    const file = join(t.dir, 'notice.pdf');
    writeFileSync(file, 'made-up original');
    const convert = (_: string, output: string) =>
      writeFileSync(
        output,
        '# 시험 고시\n\n제1조(목적) [시험 문구] 이 고시는 시험용이다.\n\n제2조(높이) ① [시험 문구] 높이는 20미터 이하로 한다. ② [시험 문구] 예외는 없다.\n',
      );
    const input = { file, name: '시험구 고시 제1호', effective: '20260101' };
    const r = importNotice(archive, input, join(t.dir, 'work'), convert);
    assert.equal(r.docId, 'law:시험구고시제1호');
    assert.equal(importNotice(archive, input, join(t.dir, 'work'), convert).result.saved, false);
    const index = archive.readIndex({ kind: 'notice', name: input.name, region: null })!;
    const doc = normalizeRaw(archive.readBody(index.versions[0].file), { docId: r.docId });
    assert.deepEqual(
      doc.units.map((u) => u.ref),
      [
        'law:시험구고시제1호/제1조',
        'law:시험구고시제1호/제2조',
        'law:시험구고시제1호/제2조/①',
        'law:시험구고시제1호/제2조/②',
      ],
    );
    assert.equal(index.sourceId.length, 32);
  } finally {
    t.done();
  }
});

test('notice without articles: numbered items, else one unit', () => {
  const body = (text: string) => ({
    NoticeImport: { 고시기본정보: { 고시명: '시험 지침', 시행일자: '20260101' }, 본문: text },
  });
  assert.deepEqual(
    normalizeRaw(body('1. [시험 문구] 가 2. [시험 문구] 나')).units.map((u) => u.ref),
    ['law:시험지침/1', 'law:시험지침/2'],
  );
  assert.deepEqual(
    normalizeRaw(body('[시험 문구] 한 덩어리 글')).units.map((u) => u.ref),
    ['law:시험지침/전문'],
  );
});

test('synonyms: only terms that start or end with the seed and are close in length', () => {
  assert.ok(relevant('용적률', '허용용적률'));
  assert.ok(!relevant('맹지', '연맹지원단'));
  assert.ok(!relevant('리모델링', '연안오염총량관리모델링'));
  assert.deepEqual(
    termsOf({ DlytrmSearch: { 일상용어: [{ 용어명: '주차장' }, { 일상용어명: '주차면' }] } }),
    ['주차장', '주차면'],
  );
});

test('data folder: LAW_DB_DIR first, per-user defaults, never inside the skill', () => {
  assert.equal(
    defaultDataDir({ LAW_DB_DIR: join(SKILL_DIR, '..', 'x') }, 'win32'),
    join(SKILL_DIR, '..', 'x'),
  );
  assert.equal(
    defaultDataDir({ LOCALAPPDATA: join('L', 'App') }, 'win32'),
    join('L', 'App', 'law-db'),
  );
  assert.match(defaultDataDir({}, 'darwin'), /Application Support[\\/]law-db$/u);
  assert.throws(() => checkDataDir(join(SKILL_DIR, 'data')), /스킬 폴더 안/u);
  assert.throws(() => checkDataDir(SKILL_DIR), /스킬 폴더 안/u);
  checkDataDir(join(SKILL_DIR, '..', 'law-db-data'));
  assert.equal(nodeTooOld('22.17.0'), true);
  assert.equal(nodeTooOld('22.18.0'), false);
  assert.equal(nodeTooOld('24.1.0'), false);
});

test('key: taken from LAW_OC when set', () => {
  assert.equal(readKey({ LAW_OC: 'from-env' }), 'from-env');
});

test('command line: help, usage mistakes, and a lookup before anything was fetched', () => {
  const t = tempDir();
  try {
    const cli = join(SKILL_DIR, 'scripts', 'law-db.ts');
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], {
        encoding: 'utf8',
        env: { ...process.env, LAW_DB_DIR: t.dir, LAW_OC: '' },
      });
    const help = run('help');
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /article <조문>/u);
    assert.equal(run('nope').status, 2);
    const early = run('article', '건축법 제1조');
    assert.equal(early.status, 2);
    assert.match(early.stderr, /fetch/u);
    const status = run('status');
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /받아 둔 문서: 0개/u);
    assert.equal(run('status').stdout.includes('LAW_OC'), false);
  } finally {
    t.done();
  }
});
