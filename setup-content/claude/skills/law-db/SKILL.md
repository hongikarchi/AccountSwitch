---
name: law-db
description: Law DB. Fetches Korean laws, decrees, rules, administrative rules (행정규칙) and ordinances (조례) from the 법제처 Open API with the user's LAW_OC key from AccountSwitch's 키 tab, keeps every version on this PC, and lets an agent look up an article by reference on a given date and search the text - abbreviations (국토계획법, 건축령), particles and spacing absorbed, everyday words expanded to law terms. Also future-effective text, the law → decree → rule delegation table, 별표 attachments turned into text, a probe for laws not yet fetched, and a notice (고시) the user obtained imported by hand. No server, no cloud. Use when a task needs the text of a Korean law or ordinance, an article number, what was in force on a date, what changes soon, or for 법령 찾아줘, 조문, 건축법 제61조, 시행령, 조례, 별표, 시행 예정, 개정, 위임, 법규 검토, law-db.
---

# Law DB

Korean law text from 법제처, kept on this PC, found by article or by words. The text is 법제처's: this skill stores and finds it, and never interprets it.

## Before the first run

| Needs | How |
|---|---|
| Node 22.18 or newer | The tool says so when it is older. AccountSwitch's 설치 tab installs Node |
| The key `LAW_OC` | The user enters it in AccountSwitch → 키 (the `secret-store` skill). It is the id the user applied with at open.law.go.kr (for an e-mail, the part before @). The tool reads it itself; never ask for it in chat and never print it. When it is missing the tool exits with code 3 and a Korean message: pass that on |
| This PC's IP registered with 법제처 | A 403 or "사용자 정보 검증에 실패" means the OC or the registered IP is wrong. The user fixes it on open.law.go.kr |

## Commands

```sh
node ~/.claude/skills/law-db/scripts/law-db.ts <command> ...
```

(`~/.agents/skills/law-db/…` with Codex CLI.) `help` lists them in Korean.

| Command | Does | 법제처 calls |
|---|---|---|
| `fetch <name> [--kind law\|admrul\|ordin] [--region <지자체>]` | finds the document by its exact name (an abbreviation works), fetches the current text and every promulgated staged or future version, rebuilds | 3, plus 1 per future version |
| `fetch-preset building` | the building laws in `data/building-laws.json` | about 100 |
| `check` | is anything behind 법제처? | 1 per document, 2 per law |
| `update` | `check`, then fetch only what is behind | 1 per document, plus a fetch per change |
| `article <ref> [--at YYYY-MM-DD] [--json]` | the article, its paragraphs, its status on that day, its other versions, what it cites and what cites it, its delegated lower articles | none |
| `search <words> [--in <law>] [--limit N] [--addenda] [--json]` | the articles in force that hold the words | none |
| `list`, `status`, `build` | what is here; the data folder and today's calls; rebuild from the archive | none |
| `tiers <law>` | 법제처's delegation table (법률 → 시행령 → 시행규칙) for one law, linked into `article` | 2 |
| `tables [<name>] [--missing-only]` | downloads 별표 attachments from law.go.kr and turns them into text with kordoc (through `npx`) | none (law.go.kr downloads) |
| `probe <topic>` | laws, administrative rules and ordinances at 법제처 about a topic that are not here | 4 |
| `notice <file> --name <title> --eff YYYYMMDD` | a notice the user obtained (PDF or HWP), through kordoc | none |
| `synonyms [--write]` | widens the everyday-word dictionary from 법제처's term data | about 130 |

A ref is `law:<law>/제N조[의M][/①][/N][/가]`, `law:<law>/별표N`, `law:<law>/부칙<number>`, or `ordin:<지자체>/<ordinance>/제N조`; a sentence such as `건축법 시행령 제86조 제1항` works too. Stored refs have no spaces and fold middle dots, so the ref printed may differ from the one asked; use the printed one.

Exit codes: 0 done; 1 failed or nothing found; 2 usage; 3 the key is missing; 4 today's call budget is used up.

## How to answer with it

1. Quote the text as `article` prints it, with its ref and its 시행일. Keep the law's words apart from any reading of them.
2. Give the date the answer holds for. A review for a permit asks about the permit's date: use `--at`, and say when a future version changes the article (`다른 판` in the output).
3. A law article that says "대통령령으로 정하는" holds no numbers: follow it down (`tiers`, or the delegated lower articles listed under `article`).
4. When search finds nothing or only a side article, the governing law may not be here: run `probe` before answering "없다". Which of the probe's finds matter is the user's call.
5. When the article cannot be found, say so. Never cite a ref that `article` did not print.

## Limits

- **Measured on 2026-12-14** against 법제처 with 건축법 and 건축법 시행령: `fetch` (5 and 2 versions), `article` with `--at`, `search`, `tiers 건축법` (105 articles), `tables` on one 별표 through kordoc, `check`; 22 calls in all. Ordinances, administrative rules, `probe`, `notice` and `synonyms` have run on made-up answers only.
- **Calls.** 법제처 publishes no per-key daily number (searched 2026-12-11). The tool keeps its own budget per Seoul day, 1,000 by default (`LAW_DB_DAILY_LIMIT`), counting every HTTP attempt including retries, in the data folder. Never fetch every law again to refresh: `update` fetches only what changed.
- **Search** holds the versions in force on the day of the last build. A future version becomes searchable on its day after any `build`, `fetch` or `update`; `article --at` needs no rebuild.
- **Future text** comes only for laws (`target=eflaw`). For ordinances and administrative rules 법제처 offers no route: `check` notes them.
- **별표.** Without `tables`, a 별표 is the box-drawing text 법제처 sends, joined by a heuristic that can misjoin a word across lines; an ordinance's 별표 is often empty with only a link. The attachment's text is exact: prefer it when a number matters.
- **Notices** are copies of a file the user obtained; the file stays the authority, its MD5 is kept. Drawings in a notice are not imported.
- **Delegation** from the text (`대통령령으로 정하는` → the decree) points at a document, not an article; `tiers` gives the articles.
- Repealed documents are not detected; nationwide ordinance discovery is not part of this skill.

## Where things are

| What | Where |
|---|---|
| Data (archive, database, attachment text, delegation tables, call count) | `LAW_DB_DIR`, else `%LOCALAPPDATA%\law-db`, `~/Library/Application Support/law-db` or `~/.local/share/law-db`. Never inside this skill (refused) or a repository |
| The archive | `raw/<kind>/<doc>/<시행일>.json`, as 법제처 sent it, never overwritten; `index.json` beside it holds the version in force. A re-fetch that returns an older version does not move it back; only `fetch --allow-regress` does |
| Abbreviations, everyday words, the building preset | `data/aliases.json`, `data/synonyms.json` (a `synonyms --write` copy in the data folder wins), `data/building-laws.json` |
| Traps met in real use | `references/traps.md` |
| Tests | `scripts/tests/`, made-up answers only, no network: `node --test "scripts/tests/*.test.ts"` |

## Language (code-manager, `references/languages.md`)

TypeScript, run directly by Node. The work is calling a web service and reshaping its answers into records: the thin-server row ("calling other services, checking and reshaping what passes through"). The search is SQLite's own FTS5 through `node:sqlite`, so there is no computing core of its own. A skill reaches a PC as text and the PC has Node from the 설치 tab and no build tools, so nothing is compiled. kordoc is called as a program only for attachments and notices.

## Sources

Ported in 2026-12 (#159) from a private law service the user retired (its collector, normaliser, archive, relations, checks and tests; this skill is now the original) and from the law tools of an older review engine used on real projects (future text through eflaw, fetching by MST, the regression guard, 별표 attachments through kordoc, the delegation table, the synonym builder, the probe, notice import, the traps). Their call rules and normalisation follow chrisryugj/korean-law-mcp (MIT) and legalize-kr; no code of theirs is copied. Law text: 법제처 국가법령정보 Open API terms.
