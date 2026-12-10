# Documents

The documents a project keeps when agents work in it, and what goes into each. A session starts knowing nothing but these files, so each fact has one file where it lives and the others point there (global rules, "Docs").

## The set

| File | Holds | Written for |
|---|---|---|
| `AGENTS.md` | the working notes: what the project is in one or two sentences, a table of which document to read for what, the rules, the environment. Short, because every session reads all of it | agents |
| `CLAUDE.md` | one line, `@AGENTS.md` (below) | Claude Code |
| `README.md` | what the project is and how to run it | people |
| `docs/SPEC.md` | how it behaves | agents |
| `docs/DESIGN.md` | how it looks: where the values come from and how they are used. Only in a project with screens | agents |
| `docs/PLAN.md` | the order of the work, the milestones, how each is verified | agents |
| `docs/adr/ADR-NNN-title.md` | one decision each: its status and date, the context, the decision, the consequences | agents |
| `SKILLS.md` | which common skills the project uses and the values each needs here (a config's path, a folder). A skill reads its row first and writes a missing value there once asked | agents |
| `structure.json` | the project's parts, their templates and its exceptions (`structure.md`) | the checker |
| `.gitignore` | the scratch folder, what an install or build makes again, files with secrets (`.env`), heavy outputs | git |
| `paseo.json`, `.worktreeinclude` | how Paseo sets up, names and backs up a worktree. Written by the `paseo-workflow` skill's setup (its section 1), not here | Paseo |
| `SLACK.md`, `CALENDAR.md` | only in a project that uses them; their skills say what goes in | their skills |

Templates: `templates/general/files/` for every project, and a template's own `files/` for what only it has (web: `docs/DESIGN.md`, a README with the run commands). `init` writes them and never writes over a file that is there.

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
- **Docs first.** A change of behaviour is written into SPEC before the code. Look goes to DESIGN, order and verification to PLAN, the reason for a decision to an ADR.
- **No status in files.** When the project tracks work in issues, no file holds a task list or a status (`TODO.md`, a "done so far" section): PLAN holds the order and how to verify, the issues hold what is open (global rules, "Work tracking"). The checker warns about files named like a task list.
- **ADRs.** The next free three-digit number, never reused. A decision that is replaced keeps its file; its status line names the ADR that replaced it.
- **A value has one home.** A command lives in the project's own manifest (`package.json` scripts, `pyproject.toml`), a version in the lockfile, an exception in `structure.json`. Documents name the place instead of repeating the value.
- **Nothing of this goes into the assistant's memory.** It travels with the repository.

## What a template writes

`init` fills the project's name and today's date and leaves each document saying plainly what is not written yet ("Nothing is specified yet", "Design system: not set") instead of filler. Replace those lines as the content comes; do not add sections ahead of their content.
