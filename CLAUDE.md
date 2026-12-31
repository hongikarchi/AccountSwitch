# Working notes

AccountSwitch is a desktop app for Windows (C# WinForms and WebView2, `src/desktop/shell/`) and macOS (Swift, `src/desktop/mac/`). It manages several Claude Code and Codex CLI subscription accounts, sets up a PC for modeling with Claude Code, keeps keys for skills, and ships shared skills and rules (`setup-content/`). Both run the same local server, the engine, and the same React page (`src/ui/`). Two engines are installed side by side (SPEC 2.7, ADR-060): the Rust one (`src/engine/`) does everything; the Node one (`src/server/`, `src/core/`) is only the way back when that one does not run. While both are there, a change of what the engine does is made in both.

| Need | Read |
|---|---|
| How it behaves | `docs/SPEC.md`, the index: find the section's number there and read only its file in `docs/spec/` |
| How it looks | `docs/DESIGN.md` |
| How to test safely, what to check, how a release is made | `docs/PLAN.md` |
| What to do next | GitHub issues: `gh issue list` |
| Why a decision was made | `docs/adr/` |

`README.md` introduces the app to someone who meets it for the first time; facts of behavior live in SPEC.

## Language

- Text people read (README, every UI string, issues) is plain, intuitive Korean. Documents for agents and code comments are in English.
- Write Korean directly in tool input, and with the Write tool rather than a Bash heredoc: Unicode escapes and heredocs have produced wrong characters.

## Rules

- A behavior change updates SPEC before code. Look and feel goes to DESIGN, how to verify and release to PLAN, reasons to `docs/adr/`.
- Work is tracked in GitHub issues, not in a file. They are public like the code.
- **Account switching must not break.** `src/core/accounts/`, and in `src/engine/src/` the folder `accounts/`, `login_lock.rs`, `whole_file.rs`, `json.rs` and `https.rs`, change only with tests that cover the change, run on both engines. The setup wizard never reads or writes credentials. The 키 store (`src/engine/src/keys/`, `src/core/secret-store.ts`, SPEC 8, ADR-026) is separate from both and never holds Claude, Codex, GitHub or AccountSwitch logins.
- Every write of the setup wizard to `~/.claude.json` (also through `claude mcp remove`) runs inside the lock of an account switch (`DefaultLogin.exclusive('claude-cli', …)`, in the Rust engine `login_lock.rs`), so that it cannot interleave with an account switch (SPEC 3.7).
- Installs run only after the user presses a button, and only the items that button names (SPEC 3.2).
- Pinned versions live only in the setup manifest (`setup-manifest/pins.jsonc`, SPEC 3.3, ADR-063), and what the setup shows, looks for and installs only in the files beside it; they and SPEC change together.
- **Public repository.** No personal paths, names, e-mail addresses, client or project names, or keys in code, docs, tests, commit messages or issues. Design references are linked by URL; other people's images are never committed. A common skill is tried on a real project's data only on the PC: no value of it (heights, areas, dates, counts of one building or lot) goes into fixtures, tests, examples or docs. Invent those numbers, and before the pull request compare the added ones with the data used. Say what a trial showed in general words (about a metre off, most heights found), never its counts or the place.
- Do not start or end Rhino or Blender by process name: a killed Rhino leaves `.rhl` lock files that make files open read-only (ADR-003).
- **Merging and releasing** (user, 2026-12-14: merge finished work to `main` and release from time to time, without asking each time). A pushed tag `vX.Y.Z` releases to every installed copy through auto-update.
  - Only the coordinator tab merges and tags. A task's agent opens its pull request and stops there.
  - Release when finished work has gathered, or at once for a fix people are waiting for; not for every merge, and not while a task that belongs to it is half done. Every check has passed on what is released (PLAN 3).
  - Ask first when the release changes account switching or stored logins and keys, removes something people use, starts something without a press, or holds a choice the user has not made.
  - Afterwards tell the user what changed and what to do, such as updating the app.
- **Checks before a pull request** (user, 2026-12-31: no longer all tests every time; what is left out and where it is checked instead: PLAN 1): `npm run test:changed`, `npm run typecheck`, `npm run format:check`, `npm run check:structure`; for shell changes also `npm run build:desktop`; for changes of `src/engine` its `check` commands in `structure.json`. An exception in `structure.json` is the user's decision.

## Workspaces (Paseo)

The `paseo-workflow` skill (`setup-content/claude/skills/paseo-workflow/`) holds the way of working and the names. This project's own values:

- Branch prefix `accountswitch` (user, 2026-11-26); task branches are `accountswitch_<task>`. Work is tracked in GitHub issues.
- Direct flow (user, 2026-12-09, #77, ADR-015): task branches start from `origin/main` and their pull requests target `main`.
- The coordinator tab works in the main checkout, which stays on `main`: it changes no code there, never stashes, resets or switches branches, and only fast-forwards it when clean. Every task has its own worktree; an agent already in one works in place.
- After a pull request that changes `setup-content/claude/` merges, the coordinator fast-forwards `main` and runs `npm run dev:ai-sync` there, so that this PC's skills and rules match `main` without a release (SPEC 3.11, "Developer command").
- Archiving a workspace backs up what git does not keep, with this repository's own copy of the skill's script (`paseo.json` `worktree.teardown`), into the folder each PC sets with `git config paseo-workflow.backupDir`; on the user's PCs `%USERPROFILE%\Desktop\AccountSwitch-backup`.

## Environment

Windows 11, Node 24.15+, Rust (PLAN 2 has a way without the Visual Studio Build Tools), .NET SDK (the shell targets .NET Framework 4.8), `dotnet tool restore` for `vpk`.

- Run from source: `npm start` (the page in the browser, with the Node engine). Desktop window: `npm run build:desktop`, then `release\app\AccountSwitch.exe`.
- A dev build and the installed copy share the data folder `%LOCALAPPDATA%\AccountSwitch` unless `ACCOUNTSWITCH_DATA` is set, and **switching accounts in a dev build changes the real `~/.claude` and `~/.codex` logins.** Use a scratch `ACCOUNTSWITCH_DATA`, and press 사용 only when the test needs it.
- Only one server runs per data folder; a second start attaches to the first.
- `winget` can be missing from PATH even when installed: `%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe`.
- Codex CLI on Windows finds its folder without `USERPROFILE`, so a trial with a scratch home still writes the real `~/.codex`: set `CODEX_HOME` too. Claude Code follows `USERPROFILE` and `CLAUDE_CONFIG_DIR`.
