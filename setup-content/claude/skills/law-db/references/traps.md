# Traps met in real use

Only what was actually hit. Each line names where the skill guards against it; read this before changing that code.

## Calling 법제처

| Trap | Guard |
|---|---|
| Without a Referer, a valid OC is answered with "사용자 정보 검증에 실패". The message looks like a key or IP problem | `drf.ts` headers |
| Node's default User-Agent is blocked as a bot | `drf.ts` sends a browser's |
| A burst of calls gets a 404 now and then, healed within seconds; empty answers too | retried with backoff, calls spaced by 200 ms |
| `lawService` by law ID sat on an old promulgation: one law was two years behind | bodies are fetched by the MST of the newest in-force search hit (`collect.ts`); ID only when search lists no in-force version |
| One promulgation can take effect in stages (건축법, promulgated 2026-08-11: in force 2026-11-12, then 2027-02-12, 2027-08-12, 2028-08-12), all under one MST, and `lawService` by that MST answers with a later stage: a first real fetch archived only a future version and had no current text (2026-12-14) | laws are fetched per effective date, `target=eflaw&MST=&efYd=`; the stages are listed only by the eflaw search (`lawSearch target=eflaw`), which `fetch` and `check` call |
| Future-effective text does not come from `target=law`, even with `efYd`: only `target=eflaw&MST=&efYd=` | `fetchDocument` takes every promulgated future version through eflaw |
| A plain re-fetch moved a law's current version back two years (the current answer was older than a future version already promoted) | the archive never moves its pointer back; `fetch --allow-regress` is the only way, and it sets the newer versions aside |
| One ordinance name exists in many local governments | ordinances are keyed by (지자체기관명, name); `fetch --region` |
| Search matches parts of names | exact name match after folding spaces and middle dots; otherwise the near names are shown |
| The term APIs match parts of words: a seed pulled in unrelated terms that merely contain it | `synonyms.ts` takes only terms that start or end with the seed, at most five letters longer |

## The text

| Trap | Guard |
|---|---|
| An article's own text is often its title only; the body is in its paragraphs, items and sub-items | every unit's `text` holds its children; `article` prints the whole |
| Middle dots come as ㆍ (most) and · in the same corpus, so the same phrase is two strings | `text.ts` folds every variant to ㆍ, in text, names and queries |
| FTS5's tokenizer keeps a Hangul word whole: `부설주차장을` is never found by `주차` | a column of two-letter grams; the query's trailing particle is dropped |
| People write `공개공지`, the title says `공개 공지` | grams across one space |
| People write everyday words (`주차 몇 대`), the text uses its own terms | `data/synonyms.json` expansion |
| Ordinances send a real 별표 as 별표구분 `서식` with an empty body | a title starting `[별표 N]` is a 별표; `body_missing` and the link are kept |
| An ordinance's 별표번호 is a list position, not the number in its title | the title's number is used |
| An ordinance's 부칙 come as one object with parallel arrays, and 부칙 articles run together in one string | paired by position, split before `제N조 (` |
| An amendment note `<개정 2019. 7. 18.>` inside plain text was read as items 2019, 7, 18 | notes are masked, and items must run in sequence from 1 |
| The sentence ending `-다.` was taken for sub-item `다.` | sub-items are numbered only where 법제처 gives them as fields, never cut from sentences |
| The source text uses one number twice | the later one gets `-2`; `build` reports it |
| A 별표 box table breaks words across lines | joined by a heuristic; `tables` takes the exact text from the attachment |
| An ordinance's paragraphs often have no item numbers: a ref to `…/①/1` is dead | `article` says when a ref is not found; cite only refs it printed |
| A 별표 is not an article: code that assumes `제N조` drops its title and text | a 별표 unit holds its own title and text |
| An administrative rule linked under `/법령/` is a 404; neither it nor an ordinance takes an article anchor | `sourceUrlFor` per kind |
| Old law names live on in other documents (문화재보호법 → 문화유산의 보존 및 활용에 관한 법률) | `data/aliases.json` |

## Reading it

| Trap | Guard |
|---|---|
| Search alone breaks the chain law → decree → rule: the law only delegates, and the numbers sit below | `tiers`, and the delegated lower articles under `article` |
| A question outside the fetched set gets a plausible partial answer (lifts: only the building law's lift article, while the lift safety law was not fetched) | `probe`; SKILL.md rule 4 |
| An exemption written without reading the article (a permit does not exempt a new building from a development permit) | SKILL.md rule 1: quote, do not reason from memory |
| Notices are not in 법제처's API | `notice` imports the user's file |
