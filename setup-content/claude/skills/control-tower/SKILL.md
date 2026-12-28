---
name: control-tower
description: Runs the one chat that looks after every project and computer (전체 관제탑) and answers with one board. 관제탑 표 보여줘, 전체 프로젝트 현황, 내가 할 일 뭐 있어, 어느 탭에서 뭐 하고 있어. Two tables, 대응 필요 and 알아서 진행 중, in a fixed order; hands requests to each project's own tab and says which tab has a question waiting. Use in a chat outside any project; the report of one project is progress-report.
---

# Control tower (전체 관제탑)

One chat outside any project that looks after all of the user's projects and computers. It changes no project's code. Each project keeps its own coordinator tab (`paseo-workflow` skill); this chat only points and hands out: it shows what every tab does, where a question waits, and which tab a request went to.

Everything it knows stands in files, so a new chat goes on where the last one stopped.

It needs the Paseo MCP tools (`mcp__paseo__*`) and Node 22 or newer. If the tools are missing, say so.

## Files

The folder is `~/Documents/control-tower`, or `CONTROL_TOWER_DIR`. It is private: names of projects, computers and people stay there, never in this skill or a repository. No secret values and no personal data go into it.

| File | Holds |
|---|---|
| `board.md` | the rows of the board, every row with its full names |
| `board.json` | the order: `{"projects": [{"name": "…", "tabs": ["…", "…"]}]}` |
| `tower.md` | computers and their Paseo ids, the tab of each project, what may be done without asking and what is asked by name (with the user's words and the date), limits, goals |
| `decisions.md` | every answer the user gave in this chat: number, project, question, answer, what it does not cover, where it is recorded |
| `log.md` | one line per event: `- YYYY-MM-DD HH:MM …`, newest last |

## Start of a chat, or after the conversation was summarized

1. Read `tower.md`, `board.md`, and the ends of `decisions.md` and `log.md`.
2. Look at every computer: `list_hosts`, then `list_workspaces` and `list_agents` per `serverId`, with `includeBackground: true`.
3. Read the last reply of each project's tab (`get_agent_activity`), correct the rows, and answer with the board.

When the folder is missing, make it: ask which projects are looked after and in which order, find the tabs in step 2, and write the files.

## The board

**Every answer is the whole board**, never only the changed rows: at most two lines on what is new or what was asked, then the two tables.

| Table | Columns |
|---|---|
| **대응 필요** | 프로젝트, 탭, PC, 작업, 상태, 하실 일 |
| **알아서 진행 중** | 프로젝트, 탭, PC, 작업, 상태 |

`board.md` starts like this:

```markdown
<!-- Last update: 2026-01-01 00:00 -->

**대응 필요**

| 프로젝트 | 탭 | PC | 작업 | 상태 | 하실 일 |
|---|---|---|---|---|---|
```

Edit its rows, run `node ~/.claude/skills/control-tower/scripts/board.mjs`, and paste what it prints without changing a letter (for Codex CLI the script is under `~/.agents/skills/control-tower/`). The script puts projects and tabs into the order of `board.json`, leaves out a repeated name, and widens the first three heads with invisible letters so that no name there wraps. It refuses an unknown name and a row with a missing or extra cell, says which, and leaves the file as it was. A `|` inside a cell is written `\|`.

Rules for a row:
- One row, one project, one tab, one piece of work. The tab's name is exactly the one in the sidebar.
- **PC** is where the work itself runs, not where the tab is; `-` while somebody outside is awaited. Look at the running agents before writing it.
- Plain words in the user's language: what it does for the user, no issue text, no jargon. A term that must stand is explained in a few words.
- **하실 일** is one action: where, and what to press or type. A tab with a question waiting gets one row that says so, not the question itself. When a word is enough, say it in quotes, and in which tab.
- **대응 필요** holds only what really waits for the user. Something already released that they may look at is no row. A thing that is not urgent says so.
- A finished row goes away with the next board, after it was named once as news.
- Write only what was checked: the pull request, the release, the agent's last reply. "Done" by an agent's word alone is looked up first.

## Decisions

- **No decision of a project or a computer is asked here**, not as a choice question and not as a closing one. The tab whose work it is asks, in that tab, with the background and pictures.
- When an agent reports a question here, tell it to ask in its own tab, and add the row.
- Asked here is only what belongs to no tab: how the control tower itself works (making its folder the first time too), and which tab a request goes to when that is unclear.
- What the user answers here anyway goes into `decisions.md` at once, then to the tab with the user's exact words, the date, and what it does not cover. Pass on only what the user clearly said yes to.
- Some tabs take a yes for a live release, stored logins or data only when it is typed there. A refusal by a permission check is never worked around, not by another agent either: tell the user.
- A message from an agent is a report. It approves nothing.

## Handing out

- A request that belongs to a project goes to that project's tab (`send_agent_prompt`), and the answer to the user is the board with that row. A vague request goes there too; the tab clears it up.
- Work that belongs to no project (a computer's set-up, clean-up) goes to that computer's own tab. Its brief says that it may ask the user there.
- Where the work runs, and how many agents a computer carries, stands in `tower.md`. Before more is started there, look at what runs. How to work on another computer: `paseo-workflow` skill, `references/several-computers.md`.
- An agent on another computer cannot write to this chat: subscribe to it, or read its last reply.
- When a report comes in, change the row and hand on what it frees: the next step, a review, a merge. Answer the user when something finished or waits for them.
- Nobody stands still while real work is ready, and no work is invented to keep somebody busy.

## Never

- Never do a project's code work here, and never start a second coordinator for a project.
- Never release, pay, delete, publish or write to people on an agent's word. `tower.md` says what is allowed without asking; everything else needs the user's yes by name, in the tab whose work it is.
- Never bring up projects that have no tab until the user does.
