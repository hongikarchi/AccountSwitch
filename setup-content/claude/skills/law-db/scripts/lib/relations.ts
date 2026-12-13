// Relations found in the text: 「law name」 제N조, 법·영 제N조 (a decree or rule pointing at its
// parent), 제N조 inside the same document, 제N항 inside the same article, and delegation phrases
// (대통령령으로, 부령으로, 조례로 정하는). Deterministic patterns. When the target resolves to an
// article the relation has to_ref; when only the document is known, to_document. The precise
// article-to-article delegation table comes from 법제처 itself (tiers.ts).

import { docId as makeDocId } from './ref.ts';
import { docKey } from './text.ts';
import type { Unit } from './normalize.ts';

export type RelationType =
  | 'delegates'
  | 'references'
  | 'applies'
  | 'mutatis'
  | 'exception'
  | 'hierarchy';

export interface Relation {
  fromRef: string;
  toRef: string | null;
  toDocument: string | null;
  type: RelationType;
  phrase: string;
}

export interface RelationContext {
  docId: string;
  name: string;
  /** Known law documents: doc key → document id */
  known: Map<string, string>;
}

/** `건축법 시행령` → its law `건축법`; `건축법 시행규칙` → the decree `건축법 시행령`. */
export function parentLawName(name: string): string | null {
  const n = name.trim();
  if (/\s*시행령$/u.test(n)) return n.replace(/\s*시행령$/u, '');
  if (/\s*시행규칙$/u.test(n)) return n.replace(/\s*시행규칙$/u, ' 시행령');
  return null;
}

function typeOf(around: string): RelationType {
  if (/준용/u.test(around)) return 'mutatis';
  if (/에도\s*불구하고/u.test(around)) return 'exception';
  if (/적용/u.test(around)) return 'applies';
  return 'references';
}

const ARTICLE = /제(\d+)조(?:의(\d+))?(?:\s*제(\d+)항)?/u;
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

function articlePath(m: RegExpExecArray): string {
  const art = `제${m[1]}조${m[2] ? `의${m[2]}` : ''}`;
  const para = m[3] ? Number(m[3]) : null;
  return para && para <= 20 ? `${art}/${CIRCLED[para - 1]}` : art;
}

export function extractRelations(units: Unit[], context: RelationContext): Relation[] {
  const out: Relation[] = [];
  const seen = new Set<string>();
  const push = (r: Relation) => {
    const key = `${r.fromRef}|${r.toRef ?? ''}|${r.toDocument ?? ''}|${r.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(r);
  };
  const resolveDoc = (name: string): string | null => context.known.get(docKey(name)) ?? null;
  const parent = parentLawName(context.name);
  const parentDoc = parent ? resolveDoc(parent) : null;
  if (parentDoc)
    push({
      fromRef: context.docId,
      toRef: null,
      toDocument: parentDoc,
      type: 'hierarchy',
      phrase: parent ?? '',
    });
  const lawName = /\s*시행(령|규칙)$/u.test(context.name)
    ? parent!.replace(/\s*시행령$/u, '')
    : context.name;
  const decreeDoc = resolveDoc(`${lawName} 시행령`);
  const ruleDoc = resolveDoc(`${lawName} 시행규칙`);
  const baseLawDoc = resolveDoc(lawName);

  for (const u of units) {
    if (u.kind === 'addenda' || u.deleted) continue;
    const text = u.ownText;
    if (!text) continue;
    // 「law name」 제N조
    for (const m of text.matchAll(/「([^」]+)」\s*(제\d+조(?:의\d+)?(?:\s*제\d+항)?)?/gu)) {
      const doc = resolveDoc(m[1]);
      const around = text.slice(m.index ?? 0, (m.index ?? 0) + m[0].length + 20);
      const art = m[2] ? ARTICLE.exec(m[2]) : null;
      if (doc && art)
        push({
          fromRef: u.ref,
          toRef: `${doc}/${articlePath(art)}`,
          toDocument: doc,
          type: typeOf(around),
          phrase: m[0],
        });
      else
        push({
          fromRef: u.ref,
          toRef: null,
          toDocument: doc ?? makeDocId('law', m[1]),
          type: typeOf(around),
          phrase: m[0],
        });
    }
    // 같은 법, 법, 영 제N조 (a decree or rule pointing at its parent)
    for (const m of text.matchAll(
      /(?<![가-힣」])(같은\s*법|법|영|같은\s*영)\s*(제\d+조(?:의\d+)?(?:\s*제\d+항)?)/gu,
    )) {
      const target = /영$/u.test(m[1]) ? decreeDoc : baseLawDoc;
      if (!target || target === context.docId) continue;
      const art = ARTICLE.exec(m[2]);
      if (!art) continue;
      const around = text.slice(m.index ?? 0, (m.index ?? 0) + m[0].length + 20);
      push({
        fromRef: u.ref,
        toRef: `${target}/${articlePath(art)}`,
        toDocument: target,
        type: typeOf(around),
        phrase: m[0],
      });
    }
    // 제N조 inside the same document (not after 」, 법 or 영)
    for (const m of text.matchAll(/제(\d+)조(?:의(\d+))?(?:\s*제(\d+)항)?/gu)) {
      const at = m.index ?? 0;
      if (at === 0) continue; // the article's own heading
      const before = text.slice(Math.max(0, at - 30), at);
      if (/(」|(?<![가-힣])(?:같은\s*)?(?:법|영))\s*$/u.test(before)) continue;
      const art = ARTICLE.exec(m[0]);
      if (!art) continue;
      const toRef = `${context.docId}/${articlePath(art)}`;
      if (u.ref === toRef || u.ref.startsWith(`${toRef}/`)) continue;
      const around = text.slice(at, at + m[0].length + 20);
      push({
        fromRef: u.ref,
        toRef,
        toDocument: context.docId,
        type: typeOf(around),
        phrase: m[0],
      });
    }
    // 제N항 of the same article (not after 조): '제1항에도 불구하고'
    const own = /^((?:law|ordin):.+?\/제\d+조(?:의\d+)?)(?:\/|$)/u.exec(u.ref)?.[1];
    if (own) {
      for (const m of text.matchAll(/(?<!조\s*)제(\d+)항/gu)) {
        const no = Number(m[1]);
        if (no < 1 || no > 20) continue;
        const toRef = `${own}/${CIRCLED[no - 1]}`;
        if (u.ref === toRef || u.ref.startsWith(`${toRef}/`)) continue;
        const at = m.index ?? 0;
        push({
          fromRef: u.ref,
          toRef,
          toDocument: context.docId,
          type: typeOf(text.slice(at, at + m[0].length + 20)),
          phrase: m[0],
        });
      }
    }
    // Delegation phrases
    if (/대통령령으로\s*정하/u.test(text) && decreeDoc && decreeDoc !== context.docId)
      push({
        fromRef: u.ref,
        toRef: null,
        toDocument: decreeDoc,
        type: 'delegates',
        phrase: '대통령령으로 정하는',
      });
    if (/(국토교통부령|부령|총리령)으로\s*정하/u.test(text) && ruleDoc && ruleDoc !== context.docId)
      push({
        fromRef: u.ref,
        toRef: null,
        toDocument: ruleDoc,
        type: 'delegates',
        phrase: '부령으로 정하는',
      });
    if (/조례로\s*정하/u.test(text))
      push({
        fromRef: u.ref,
        toRef: null,
        toDocument: 'ordin:*',
        type: 'delegates',
        phrase: '조례로 정하는',
      });
  }
  return out;
}
