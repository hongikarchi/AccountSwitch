# Documents

The documents a project keeps when agents work in it, and what goes into each. A session starts knowing nothing but these files, so each fact has one file where it lives and the others point there (global rules, "Docs").

## The set

| File | Holds | Written for |
|---|---|---|
| `AGENTS.md` | the working notes: what the project is in one or two sentences, a table of which document to read for what, the rules, the environment. Short, because every session reads all of it | agents |
| `CLAUDE.md` | one line, `@AGENTS.md` (below) | Claude Code |
| `README.md` | what the project is and how to run it | people |
| `docs/PRD.md` | why the product exists, who uses it with what problem, what success is in measurable words, what it does not do. Only in a product people use (below) | agents |
| `docs/SPEC.md` | how it behaves | agents |
| `docs/DESIGN.md` | how it looks: where the values come from and how they are used. Only in a project with screens | agents |
| `docs/PLAN.md` | the order of the work, the milestones, how each is verified | agents |
| `docs/adr/ADR-NNN-title.md` | one decision each: its status and date, the context, the decision, the consequences | agents |
| `SKILLS.md` | which common skills the project uses and the values each needs here (a config's path, a folder). A skill reads its row first and writes a missing value there once asked | agents |
| `structure.json` | the project's parts, their templates and its exceptions (`structure.md`) | the checker |
| `.gitignore` | the scratch folder, what an install or build makes again, files with secrets (`.env`), heavy outputs | git |
| `paseo.json`, `.worktreeinclude` | how Paseo sets up, names and backs up a worktree. Written by the `paseo-workflow` skill's setup (its section 1), not here | Paseo |
| `.mcp.json`, `.codex/config.toml` | which programs this project's conversations connect to. Their names and places are Claude Code's and Codex CLI's. Rhino, Grasshopper, Blender and ZWCAD are written by the `mcp-in-project` skill | Claude Code, Codex CLI |
| `SLACK.md`, `CALENDAR.md` | only in a project that uses them; their skills say what goes in | their skills |

When explaining the documents to the user, use this split, in the user's language (Korean here):

> PRD는 약속(왜, 누구, 성공, 안 하는 것), SPEC은 동작, PLAN은 순서와 확인 방법, ADR은 결정의 이유, 이슈는 할 일과 진행 상태.

## PRD and SPEC

A PRD is the product's promise; SPEC is its behaviour. One fact, one place: neither repeats the other.

| | `docs/PRD.md` | `docs/SPEC.md` |
|---|---|---|
| Holds | why the product exists; who uses it and with what problem; what success is, each item measurable (a number, a time, a yes or no someone can check); what it does not do | how it behaves: screens, commands, inputs and outputs, limits, errors |
| Never holds | behaviour, screens, how a feature works | why, for whom, success, scope |
| Changes first when | the promise changes: who, why, success, or what is out of scope | the behaviour changes |

- **The test.** A line that names a technology, a screen, a connection method, or how a feature works is not PRD, in any section, success included: the choice of a technology goes to an ADR, its behaviour to SPEC.

- **When a project has one.** A product people use: a tool, an app, a service. A library, a pipeline or an analysis project has none; its working notes and SPEC say what it is for. Whether a project is a product is the user's to say.
- `init --prd` writes it. The `web` template does not imply it: the template is a code layout, and a web tree can also be a dashboard of an analysis or a library's demo page. A project that becomes a product later adds the file with `init . --prd --add`, then copies the PRD row and rule of the template's working notes into its own by hand (`--add` leaves a file that is there as it is).
- `check` does not ask for a PRD.

Templates: `templates/general/files/` for every project, and a template's own `files/` for what only it has (web: `docs/DESIGN.md`, a README with the run commands). `docs/PRD.md` is in the general files but written only with `--prd`. `init` writes them and never writes over a file that is there.

## One set of working notes: `AGENTS.md` and `CLAUDE.md`

Codex and Claude Code each read their own file. Two files with the same rules drift apart, so the notes are one file and the other imports it:

- **The notes are `AGENTS.md`.** `CLAUDE.md` holds the line `@AGENTS.md`, and after it only what is truly for Claude Code alone.
- Where a rule or a skill says "the project's CLAUDE.md", it means these notes: write into `AGENTS.md`.
- A project that only has `CLAUDE.md` has one place and is fine. When Codex joins, the content moves to `AGENTS.md` and the import line stays behind.
- The checker reports both files existing without the import line as an error (`document`).

Why this way round (the tools' documentation, read 2026-12-10):

| Tool | What it does |
|---|---|
| Claude Code | reads `CLAUDE.md`; a line `@path` in it imports that file (relative to the importing file, not inside a code span, no approval needed inside the project). It reads `AGENTS.md` by itself only when there is no `CLAUDE.md` |
| Codex | reads `AGENTS.md` from the project's root down to the working folder, one file per folder. It has no import line. Other file names can be added only in each user's own settings, which do not travel with the repository |
| a symbolic link | not used: Windows needs a setting for it, and Claude Code's edit tools refuse to write through one |

Keep the notes short. Codex stops reading project notes at 32 KiB in total, and every session of either tool pays for every line.

## Rules

- **Languages.** What agents and developers read is in English: the working notes, SPEC, DESIGN, PLAN, ADRs, code comments, commits. What people read is in the user's language: the README, every string a user sees, issues.
- **Docs first.** A change of behaviour is written into SPEC before the code; a change of promise (who, why, success, out of scope) into PRD before SPEC and code. Look goes to DESIGN, order and verification to PLAN, the reason for a decision to an ADR.
- **Stages.** A product people use is built in the order of `stages.md`: promise, behaviour, order, screens, and features only after the user has confirmed the screens.
- **No status in files.** When the project tracks work in issues, no file holds a task list or a status (`TODO.md`, a "done so far" section): PLAN holds the order and how to verify, the issues hold what is open (global rules, "Work tracking"). This covers documents too: a document's approval and status ("approved by the user on <date>", "draft", "final") live in its issue or pull request, never in the file. An ADR's status line is the one exception, as part of the decision record (below). The checker warns about files named like a task list.
- **ADRs.** The next free three-digit number, never reused. A decision that is replaced keeps its file; its status line names the ADR that replaced it.
- **How Claude controls the program.** A program the office builds opens itself to Claude by `ai-access.md`; the project's ADR points there and its SPEC holds the API and the tools.
- **A value has one home.** A command lives in the project's own manifest (`package.json` scripts, `pyproject.toml`), a version in the lockfile, an exception in `structure.json`. Documents name the place instead of repeating the value.
- **Nothing of this goes into the assistant's memory.** It travels with the repository.

## What a template writes

`init` fills the project's name and today's date and leaves each document saying plainly what is not written yet ("Nothing is specified yet", "Design system: not set") instead of filler. Replace those lines as the content comes; do not add sections ahead of their content.
