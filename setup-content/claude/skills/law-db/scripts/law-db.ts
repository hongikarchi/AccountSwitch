// law-db: Korean laws from the 법제처 Open API, kept and searched on this PC.
// Usage: node law-db.ts <command> [...]; `node law-db.ts help` lists the commands (SKILL.md has them too).
// Exit codes: 0 done; 1 failed or not found; 2 usage; 3 the key is missing; 4 the daily call budget is used up.

import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Archive } from './lib/archive.ts';
import type { ArchiveKind, DocumentEntry } from './lib/archive.ts';
import { Aliases, loadAliases } from './lib/aliases.ts';
import { convertAttachment, readTableIndex, tableTexts } from './lib/attachments.ts';
import { BudgetExceeded, DEFAULT_DAILY_LIMIT, fileBudget } from './lib/budget.ts';
import { checkStaleness, entryFor, fetchDocument, identify } from './lib/collect.ts';
import { seoulDate } from './lib/date.ts';
import { createDrfClient, DrfError, redact } from './lib/drf.ts';
import type { DrfClient } from './lib/drf.ts';
import { importNotice } from './lib/notice.ts';
import { probe } from './lib/probe.ts';
import { build, listDocuments, lookup, openDb, search } from './lib/store.ts';
import type { ArticleResult, TierFile } from './lib/store.ts';
import { findSynonyms, SEEDS } from './lib/synonyms.ts';
import { fetchTiers } from './lib/tiers.ts';
import {
  checkDataDir,
  dataPaths,
  defaultDataDir,
  KeyMissing,
  nodeTooOld,
  readKey,
  SKILL_DIR,
} from './lib/setup.ts';
import { matchKey } from './lib/text.ts';

const HELP = `law-db — 법제처 법령을 이 PC에 모아 찾기

  fetch <이름> [--kind law|admrul|ordin] [--region <지자체>] [--allow-regress]
                    법령 하나 받기(현행 + 시행 예정) → 정리. 호출 약 2~4회
  fetch-preset building  건축 관련 법령 묶음(data/building-laws.json) 받기. 약 100회
  check             받아 둔 문서가 법제처보다 뒤처졌는지(문서마다 검색 1회)
  update            check 후 뒤처진 것만 받고 다시 정리
  build             받아 둔 원문으로 데이터베이스 다시 만들기(호출 없음)
  article <조문> [--at YYYY-MM-DD] [--json]
                    조문 찾기: law:건축법/제61조/①, "건축법 제61조 제1항", "건축령 제86조"
  search <낱말> [--in <법령>] [--limit N] [--addenda] [--json]
  list              받아 둔 문서
  tiers <법률>      위임조문 3단비교(법→시행령→시행규칙) 받기. 호출 2회
  tables [<법령>] [--missing-only] [--limit N]
                    별표 첨부(HWP/PDF)를 kordoc으로 글로 바꿔 검색에 넣기
  probe <주제>      이 PC에 없는 관련 법령 찾기. 호출 4회
  notice <파일> --name <고시 제목> --eff YYYYMMDD [--issued YYYYMMDD] [--number <번호>]
                    직접 받은 고시(PDF/HWP) 넣기
  synonyms [--write]  같은 뜻 말 사전 넓히기(법제처 용어 자료). 호출 약 130회
  status            자료 폴더, 문서 수, 오늘 쓴 호출 수

자료 폴더: LAW_DB_DIR, 없으면 ${defaultDataDir()}
하루 호출 한도: LAW_DB_DAILY_LIMIT, 없으면 ${DEFAULT_DAILY_LIMIT} (이 스킬이 스스로 정한 한도)`;

class Usage extends Error {}

const argv = process.argv.slice(2);
const command = argv[0] ?? 'help';
const rest = argv.slice(1);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
function option(name: string): string | null {
  const i = rest.indexOf(name);
  return i >= 0 ? (rest[i + 1] ?? null) : null;
}
const VALUED = new Set([
  '--kind',
  '--region',
  '--at',
  '--in',
  '--limit',
  '--name',
  '--eff',
  '--issued',
  '--number',
]);
const positional = rest.filter(
  (a, i) => !a.startsWith('--') && !(i > 0 && VALUED.has(rest[i - 1])),
);
const words = positional.join(' ').trim();

const P = dataPaths(defaultDataDir());
const archive = new Archive(P.raw);
const aliasData = loadAliases(join(SKILL_DIR, 'data', 'aliases.json'));
const aliases = new Aliases(aliasData);
const resolveLaw = (name: string) => aliases.resolve(name);

let oc = '';
function client(): DrfClient {
  oc = readKey();
  const limit = Number(process.env.LAW_DB_DAILY_LIMIT) || DEFAULT_DAILY_LIMIT;
  return createDrfClient({ oc, budget: fileBudget(P.calls, limit) });
}
const callsToday = () =>
  fileBudget(P.calls, Number(process.env.LAW_DB_DAILY_LIMIT) || DEFAULT_DAILY_LIMIT).used();

function synonyms(): Record<string, string[]> {
  const file = existsSync(P.synonyms) ? P.synonyms : join(SKILL_DIR, 'data', 'synonyms.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as { expand: Record<string, string[]> }).expand;
}

function tierFiles(): TierFile[] {
  if (!existsSync(P.tiers)) return [];
  return readdirSync(P.tiers)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(P.tiers, f), 'utf8')) as TierFile);
}

function rebuild(): boolean {
  const { db, summary } = build({
    archive,
    dbPath: P.db,
    tableText: tableTexts(readTableIndex(P.tableIndex)),
    tiers: tierFiles(),
  });
  db.close();
  console.log(
    `정리: 문서 ${summary.documents} · 판 ${summary.versions} · 단위 ${summary.units} · 검색 ${summary.indexed} · 참조 ${summary.relations}` +
      (summary.tierLinks ? ` · 위임 ${summary.tierLinks}` : '') +
      (summary.tablesMerged ? ` · 별표 첨부 글 ${summary.tablesMerged}` : ''),
  );
  for (const f of summary.failures) console.log(`  ✖ ${f.docId} ${f.file}: ${f.detail}`);
  if (summary.collisions.length)
    console.log(
      `  같은 번호가 두 번 나온 곳 ${summary.collisions.length}건 (뒤의 것에 -2): ${summary.collisions.slice(0, 3).join('; ')}`,
    );
  for (const c of summary.checks.filter((x) => !x.pass)) {
    console.log(`  ✖ 점검 ${c.id}: ${c.detail}`);
    for (const f of c.failures) console.log(`      - ${f}`);
  }
  return summary.failures.length === 0 && summary.checks.every((c) => c.pass);
}

function openRead() {
  if (!existsSync(P.db))
    throw new Usage('아직 받은 법령이 없습니다. 먼저 fetch <법령 이름>을 하세요.');
  return openDb(P.db, false);
}

function reportFetch(entry: DocumentEntry, r: Awaited<ReturnType<typeof fetchDocument>>): boolean {
  if (!r.ok) {
    console.log(`✖ ${entry.name}: ${redact(r.detail ?? '', oc)}`);
    return false;
  }
  for (const x of r.results) {
    const what = x.future
      ? '시행 예정(보관만)'
      : x.regressed
        ? `옛 판: 현재판 ${x.previous} 유지`
        : x.promoted
          ? `현재판 ${x.previous ?? '-'} → ${x.effective}`
          : '현재판';
    console.log(`✓ ${entry.name} 시행 ${x.effective} ${what}${x.saved ? '' : ' (바뀐 것 없음)'}`);
  }
  return true;
}

function printArticle(a: ArticleResult): void {
  const status = {
    'in-force': '시행 중',
    'not-yet': '시행 전',
    repealed: '이 날짜에는 없음(삭제·개정으로 빠짐)',
  }[a.status];
  console.log(`${a.lawName} ${a.label}${a.title ? ` (${a.title})` : ''}`);
  console.log(
    `  ${a.ref} · ${status} · 시행 ${a.effectiveDate}${a.promulgatedDate ? ` · 공포 ${a.promulgatedDate}` : ''}${a.deleted ? ' · 삭제된 조문' : ''}`,
  );
  if (a.sourceUrl) console.log(`  원문: ${a.sourceUrl}`);
  console.log('');
  if (a.bodyMissing)
    console.log(
      `  (본문이 첨부에만 있습니다: ${a.attachment ?? '첨부 없음'}. tables 명령으로 글로 바꿀 수 있습니다)`,
    );
  else console.log(a.text);
  if (a.otherVersions.length)
    console.log(
      `\n  다른 판: ${a.otherVersions.map((v) => `${v.effective}${v.same ? '(같음)' : '(다름)'}`).join(', ')}`,
    );
  const tiers = a.tiers.map((t) => `${t.name} ${t.label}${t.title ? `(${t.title})` : ''}`);
  if (tiers.length) console.log(`  위임받은 하위 조문: ${tiers.join(' · ')}`);
  if (a.delegatedFrom.length)
    console.log(`  위임한 상위 조문: ${a.delegatedFrom.map((d) => d.ref).join(' · ')}`);
  const refs = a.references.map((r) => r.toRef ?? `${r.toDocument} (${r.phrase})`);
  if (refs.length)
    console.log(`  이 조문이 가리키는 곳: ${[...new Set(refs)].slice(0, 15).join(' · ')}`);
  if (a.citedBy.length)
    console.log(
      `  이 조문을 가리키는 곳: ${a.citedBy
        .slice(0, 15)
        .map((c) => c.fromRef)
        .join(' · ')}`,
    );
}

async function main(): Promise<number> {
  if (nodeTooOld())
    throw new Usage(
      `Node ${process.versions.node}는 너무 오래됐습니다. 22.18 이상이 필요합니다. AccountSwitch 설치 탭에서 Node.js를 새로 설치하세요.`,
    );
  checkDataDir(P.root);
  switch (command) {
    case 'help':
    case '--help':
      console.log(HELP);
      return 0;

    case 'status': {
      console.log(`자료 폴더: ${P.root}`);
      console.log(`오늘(${seoulDate()}) 쓴 법제처 호출: ${callsToday()}회`);
      console.log(
        `받아 둔 문서: ${archive.listIndexes().length}개${existsSync(P.db) ? '' : ' (데이터베이스 없음: build)'}`,
      );
      return 0;
    }

    case 'fetch': {
      if (!words) throw new Usage('fetch <법령 이름>');
      const drf = client();
      const kind = (option('--kind') as ArchiveKind | null) ?? undefined;
      const region = option('--region');
      const name = aliases.officialName(words, aliasData);
      const found = await identify(drf, name, { kind, region });
      if (!found.entry) {
        console.log(
          `✖ "${name}"과(와) 이름이 똑같은 문서를 찾지 못했습니다.${found.near.length ? ` 비슷한 이름: ${found.near.join(', ')}` : ''}`,
        );
        if (!region) console.log('  조례라면 --region <지자체 이름>을 붙이세요.');
        return 1;
      }
      const ok = reportFetch(
        found.entry,
        await fetchDocument(drf, archive, found.entry, {
          allowRegress: flags.has('--allow-regress'),
          hits: found.hits,
        }),
      );
      const built = rebuild();
      console.log(`법제처 호출 오늘 ${callsToday()}회`);
      return ok && built ? 0 : 1;
    }

    case 'fetch-preset': {
      if (words !== 'building') throw new Usage('fetch-preset building');
      const drf = client();
      const preset = JSON.parse(
        readFileSync(join(SKILL_DIR, 'data', 'building-laws.json'), 'utf8'),
      ) as {
        laws: { name: string; target: 'law' | 'admrul'; tier: string; category: string }[];
      };
      let failed = 0;
      for (const law of preset.laws) {
        const entry = entryFor(law.target, law.name, null, {
          tier: law.tier,
          category: law.category,
        });
        if (!reportFetch(entry, await fetchDocument(drf, archive, entry))) failed++;
      }
      rebuild();
      console.log(`법제처 호출 오늘 ${callsToday()}회 · 실패 ${failed}건`);
      return failed ? 1 : 0;
    }

    case 'check':
    case 'update': {
      const drf = client();
      const entries = archive
        .listIndexes()
        .map((i) => ({
          docId: i.docId,
          kind: i.kind,
          name: i.name,
          region: i.region,
          tier: i.tier,
          category: i.category,
        }));
      const items = await checkStaleness(drf, archive, entries);
      for (const i of items)
        console.log(
          `${i.state === 'fresh' ? '✓' : '✖'} ${i.docId} 받아 둔 판 ${i.local ?? '-'} · 법제처 ${i.latest ?? '-'} · ${i.state}${i.pending ? ` · 시행 예정 ${i.pending.join(', ')}` : ''}${i.detail ? ` · ${redact(i.detail, oc)}` : ''}`,
        );
      if (command === 'check') return items.every((i) => i.state === 'fresh') ? 0 : 1;
      let failed = 0;
      for (const i of items.filter((x) => x.state === 'stale' || x.state === 'not-collected')) {
        const entry = entries.find((e) => e.docId === i.docId)!;
        if (!reportFetch(entry, await fetchDocument(drf, archive, entry))) failed++;
      }
      const built = rebuild();
      console.log(`법제처 호출 오늘 ${callsToday()}회`);
      return failed || !built ? 1 : 0;
    }

    case 'build':
      return rebuild() ? 0 : 1;

    case 'list': {
      const db = openRead();
      for (const d of listDocuments(db))
        console.log(
          `${d.id}  ${d.kind}  시행 ${d.effective ?? '-'}${Number(d.future) ? `  (시행 예정 판 ${d.future}개)` : ''}`,
        );
      db.close();
      return 0;
    }

    case 'article': {
      if (!words) throw new Usage('article <조문>');
      const at = option('--at');
      if (at && !/^\d{4}-\d{2}-\d{2}$/u.test(at)) throw new Usage('--at은 YYYY-MM-DD');
      const db = openRead();
      const a = lookup(db, words, { day: at ?? undefined, resolveLaw });
      db.close();
      if ('error' in a) {
        console.log(`✖ ${a.error}`);
        return 1;
      }
      if (flags.has('--json')) console.log(JSON.stringify(a, null, 1));
      else printArticle(a);
      return 0;
    }

    case 'search': {
      if (!words) throw new Usage('search <낱말>');
      const db = openRead();
      const inLaw = option('--in');
      let document: string | null = null;
      if (inLaw) {
        const key = matchKey(resolveLaw(inLaw));
        document =
          (listDocuments(db).find((d) => matchKey(d.name) === key)?.id as string | undefined) ??
          null;
        if (!document) throw new Usage(`이 PC에 없는 법령: ${inLaw}`);
      }
      const hits = search(db, words, {
        limit: Number(option('--limit')) || 10,
        addenda: flags.has('--addenda'),
        document,
        expand: synonyms(),
      });
      db.close();
      if (flags.has('--json')) console.log(JSON.stringify(hits, null, 1));
      else {
        if (!hits.length)
          console.log(
            '찾은 조문이 없습니다. 이 PC에 없는 법령일 수 있습니다: probe <주제>로 확인하세요.',
          );
        for (const h of hits)
          console.log(
            `${h.ref}\n  ${h.lawName} ${h.label}${h.title ? ` (${h.title})` : ''}${h.via === 'synonyms' ? ' [같은 뜻 말로 찾음]' : ''}\n  ${h.excerpt}`,
          );
      }
      return hits.length ? 0 : 1;
    }

    case 'tiers': {
      if (!words) throw new Usage('tiers <법률 이름>');
      const name = aliases.officialName(words, aliasData);
      if (/시행령$|시행규칙$/u.test(name.replace(/\s+/gu, '')))
        throw new Usage('3단비교는 법률 이름으로 받습니다 (시행령·시행규칙이 아니라).');
      const t = await fetchTiers(client(), name);
      if (!t) {
        console.log(`✖ ${name}: 법제처에 3단비교가 없습니다`);
        return 1;
      }
      mkdirSync(P.tiers, { recursive: true });
      writeFileSync(
        join(P.tiers, `${matchKey(name)}.json`),
        `${JSON.stringify({ ...t, fetchedAt: new Date().toISOString() }, null, 1)}\n`,
      );
      const known = new Set(archive.listIndexes().map((i) => matchKey(i.name)));
      const missing = new Set<string>();
      for (const node of Object.values(t.articles))
        for (const l of [...(node.시행령 ?? []), ...(node.시행규칙 ?? [])])
          if (!known.has(matchKey(l.law))) missing.add(l.law);
      console.log(`✓ ${name}: 위임 조문 ${Object.keys(t.articles).length}개`);
      if (missing.size)
        console.log(
          `  위임받는데 이 PC에 없는 법령: ${[...missing].join(', ')} (fetch로 받으세요)`,
        );
      rebuild();
      return 0;
    }

    case 'tables': {
      const db = openRead();
      const limit = Number(option('--limit')) || Infinity;
      const index = readTableIndex(P.tableIndex);
      const key = words ? matchKey(resolveLaw(words)) : null;
      const rows = db
        .prepare(
          `SELECT u.ref, u.attachment, u.hash, u.body_missing, d.name FROM units u JOIN versions v ON v.id = u.version_id JOIN documents d ON d.id = u.document_id
           WHERE v.status = 'in-force' AND u.kind = 'table' AND u.attachment IS NOT NULL`,
        )
        .all() as {
        ref: string;
        attachment: string;
        hash: string;
        body_missing: number;
        name: string;
      }[];
      db.close();
      const todo = rows
        .filter((r) => !key || matchKey(r.name) === key)
        .filter((r) => !flags.has('--missing-only') || r.body_missing)
        .filter((r) => index[r.ref]?.hash !== r.hash)
        .slice(0, limit);
      console.log(`별표 첨부 ${todo.length}건을 글로 바꿉니다 (kordoc)`);
      let failed = 0;
      for (const r of todo) {
        try {
          index[r.ref] = await convertAttachment(r, { tables: P.tables, work: P.work });
          console.log(`  ✓ ${r.ref}`);
        } catch (error) {
          failed++;
          console.log(`  ✖ ${r.ref}: ${(error as Error).message}`);
        }
        mkdirSync(P.tables, { recursive: true });
        writeFileSync(P.tableIndex, `${JSON.stringify(index, null, 1)}\n`);
      }
      rebuild();
      return failed ? 1 : 0;
    }

    case 'probe': {
      if (!words) throw new Usage('probe <주제>');
      const local = new Set(archive.listIndexes().map((i) => matchKey(i.name)));
      const hits = await probe(client(), words, local);
      console.log(`"${words}": 이 PC에 없는 관련 문서 ${hits.length}건`);
      for (const h of hits.slice(0, 25))
        console.log(
          `  ${h.name}${h.region ? ` (${h.region})` : ''} [${h.via}] 시행 ${h.effective || '-'}`,
        );
      if (hits.length)
        console.log('  필요하면 fetch <이름>으로 받으세요. 필요 없는지는 사람이 판단합니다.');
      return 0;
    }

    case 'notice': {
      const name = option('--name');
      const eff = option('--eff');
      if (!positional[0] || !name || !eff)
        throw new Usage('notice <파일> --name <고시 제목> --eff YYYYMMDD');
      const { docId, result } = importNotice(
        archive,
        {
          file: positional[0],
          name,
          effective: eff,
          issued: option('--issued') ?? undefined,
          number: option('--number') ?? undefined,
        },
        P.work,
      );
      console.log(
        `✓ ${docId} 시행 ${result.effective}${result.saved ? '' : ' (같은 원본이 이미 있음)'}`,
      );
      return rebuild() ? 0 : 1;
    }

    case 'synonyms': {
      const current = synonyms();
      const added = await findSynonyms(client(), SEEDS, current);
      for (const [k, v] of Object.entries(added)) console.log(`  ${k} + ${v.join(', ')}`);
      console.log(
        `${Object.keys(added).length}개 낱말에 새 말 ${Object.values(added).flat().length}개`,
      );
      if (!flags.has('--write')) {
        console.log('(--write를 붙이면 이 PC의 사전에 합칩니다)');
        return 0;
      }
      for (const [k, v] of Object.entries(added))
        current[k] = [...new Set([...(current[k] ?? []), ...v])];
      mkdirSync(P.root, { recursive: true });
      writeFileSync(
        P.synonyms,
        `${JSON.stringify({ updated: seoulDate(), expand: current }, null, 1)}\n`,
      );
      console.log(`→ ${P.synonyms}`);
      return 0;
    }

    default:
      throw new Usage(`모르는 명령: ${command}\n\n${HELP}`);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  const message = redact((error as Error).message ?? String(error), oc);
  if (error instanceof Usage) {
    console.error(message);
    process.exitCode = 2;
  } else if (error instanceof KeyMissing) {
    console.error(message);
    process.exitCode = 3;
  } else if (error instanceof BudgetExceeded) {
    console.error(message);
    process.exitCode = 4;
  } else if (error instanceof DrfError) {
    console.error(`법제처: ${message}`);
    process.exitCode = 1;
  } else {
    console.error(message);
    process.exitCode = 1;
  }
}
