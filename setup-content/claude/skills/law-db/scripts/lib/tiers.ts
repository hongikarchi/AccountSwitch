// A law's delegation table from 법제처 (위임조문 3단비교, target=thdCmp, knd=2): for each article of
// the law, the decree and rule articles that carry it out. A law often only delegates ("대통령령으로
// 정하는 …") while the numbers sit in the decree and the rule; searching alone breaks that chain.
// It exists for laws only (a decree or rule is itself the lower tier). Two calls per law.

import { arr } from './drf.ts';
import type { DrfClient } from './drf.ts';
import { matchKey } from './text.ts';
import type { TierFile, TierLink } from './store.ts';

function artLabel(o: Record<string, unknown>): string {
  const no = parseInt(String(o['조번호'] ?? '0'), 10);
  const branch = String(o['조가지번호'] ?? '');
  return `제${no}조${branch && branch !== '00' && branch !== '0' ? `의${parseInt(branch, 10)}` : ''}`;
}

const cleanTitle = (t: unknown): string | null =>
  String(t ?? '')
    .replace(/^제\d+조(?:의\d+)?\(?/u, '')
    .replace(/\)$/u, '') || null;

/**
 * The detail answer → { article: { 시행령: [...], 시행규칙: [...] } }. One law article comes in
 * several rows, each pointing at other lower articles, so rows are merged, not overwritten; the
 * lower law's name is given in the first row only and carried on to the next rows.
 */
export function parseTiers(law: string, json: Record<string, unknown> | null): TierFile {
  const root = (json?.[Object.keys(json ?? {})[0]] ?? {}) as Record<string, unknown>;
  const rows = arr(
    (root['위임조문삼단비교'] as Record<string, unknown> | undefined)?.['법률조문'],
  ) as Record<string, unknown>[];
  const articles: TierFile['articles'] = {};
  const lastLaw: Record<'시행령' | '시행규칙', string> = { 시행령: '', 시행규칙: '' };
  for (const a of rows) {
    if (!a || a['조문여부'] === 'N') continue;
    const label = artLabel(a);
    if (label === '제0조') continue;
    const node = (articles[label] ??= { title: cleanTitle(a['조제목']) });
    for (const [key, tier] of [
      ['시행령조문', '시행령'],
      ['시행규칙조문', '시행규칙'],
    ] as const) {
      for (const c of (arr(a[key]) as Record<string, unknown>[]).filter(Boolean)) {
        const article = artLabel(c);
        if (article === '제0조') continue;
        const name = String(c['법령명'] ?? '').trim() || lastLaw[tier];
        if (!name) continue;
        lastLaw[tier] = name;
        const item: TierLink = { law: name, article, title: cleanTitle(c['조제목']) };
        const list = (node[tier] ??= []);
        if (!list.some((x) => x.law === item.law && x.article === item.article)) list.push(item);
      }
    }
  }
  for (const [k, v] of Object.entries(articles)) if (!v.시행령 && !v.시행규칙) delete articles[k];
  return { law, articles };
}

/** Fetches the table for one law: a search for its 3단비교 entry, then the detail. Null when there is none. */
export async function fetchTiers(client: DrfClient, law: string): Promise<TierFile | null> {
  const s = await client.get('lawSearch.do', { target: 'thdCmp', query: law, display: '20' });
  const root = (s['thdCmpLawSearch'] ?? s[Object.keys(s)[0]] ?? {}) as Record<string, unknown>;
  const list = arr(root['thdCmp']) as Record<string, unknown>[];
  const hit =
    list.find((x) => matchKey(x['법령명한글'] ?? x['법령명']) === matchKey(law)) ??
    (list.length === 1 ? list[0] : null);
  const mst =
    /MST=(\d+)/u.exec(
      String(hit?.['위임조문_삼단비교상세링크'] ?? hit?.['삼단비교상세링크'] ?? ''),
    )?.[1] ?? String(hit?.['법령일련번호'] ?? '');
  if (!mst) return null;
  const detail = await client.get('lawService.do', { target: 'thdCmp', MST: mst, knd: '2' });
  return parseTiers(law, detail);
}
