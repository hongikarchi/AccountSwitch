// What exists outside the local set. A topic asked of the local database gets a partial answer
// when the governing law was never fetched (asking about lifts found only the building law's lift
// article, while the lift safety law itself was not in the set): a plausible partial answer is more
// dangerous than none. So: law names, law bodies (search=2), administrative rules and ordinances
// at 법제처, minus what is here. Four search calls. (The ladder follows korean-law-mcp (MIT).)

import type { DrfClient, DrfTarget } from './drf.ts';
import { matchKey } from './text.ts';

export interface ProbeHit {
  name: string;
  via: string;
  region: string | null;
  effective: string;
}

export async function probe(
  client: DrfClient,
  topic: string,
  local: Set<string>,
): Promise<ProbeHit[]> {
  const found = new Map<string, ProbeHit>();
  const steps: [DrfTarget, string, boolean][] = [
    ['law', '법령(이름)', false],
    ['law', '법령(본문)', true],
    ['admrul', '행정규칙', false],
    ['ordin', '자치법규', false],
  ];
  for (const [target, via, body] of steps) {
    const page = await client.search(target, topic, { display: 20, body });
    for (const h of page.hits) {
      const key = matchKey(`${h.region ?? ''}${h.name}`);
      if (!key || found.has(key) || local.has(matchKey(h.name))) continue;
      found.set(key, { name: h.name, via, region: h.region, effective: h.effective });
    }
  }
  return [...found.values()];
}
