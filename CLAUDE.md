# Working notes

AccountSwitch is a desktop app for Windows (C# WinForms + WebView2 shell, `src/desktop/shell/`) and macOS (Swift, `src/desktop/mac/`). Both run the same local server, the engine, and the same React page (`src/ui/`). Two engines are installed side by side (SPEC 2.7, ADR-060): the Rust one (`src/engine/`, `AccountSwitch-engine`) runs all day; the Node one (`src/server/` and `src/core/`, `AccountSwitch-setup`) does the setup when it is needed and is the way back. While both are there, a change of what the accounts, connections or keys do is made in both. Today it manages several Claude Code and Codex CLI subscription accounts. Version 0.3 adds a setup wizard that prepares a fresh Windows PC for modeling with Claude Code, a launcher that opens Claude Code or Codex CLI in a folder, and a black-and-white redesign.

`README.md` introduces the app to someone who meets it for the first time; a fact of behavior lives in SPEC, and README links to it. For the current work read only the document you need:

| Need | Read |
|---|---|
| How it behaves | `docs/SPEC.md`, the index: find the section's number there and read only its file in `docs/spec/` |
| How it looks | `docs/DESIGN.md` |
| How to test safely, what to check, how a release is made | `docs/PLAN.md` |
| What to do next | GitHub issues: `gh issue list` |
| Why a decision was made | `docs/adr/` |

## Language

- Talk to the user in Korean.
- Human-facing text (README, every UI string) is plain, intuitive Korean. Explain jargon or avoid it.
- Agent-facing documents (this file, SPEC, PLAN, DESIGN, ADR) and code comments are in English. GitHub issues are read by the user, so they are in plain Korean.
- Write Korean directly in tool input. Unicode escapes have produced wrong characters.

## Rules

- The user's current request comes first.
- **Docs first.** A behavior change updates SPEC before code. Look and feel goes to DESIGN, how to verify and release to PLAN, reasons to `docs/adr/`.
- **Work is tracked in GitHub issues**, not in a file. Open an issue for new work, tick its checklist and comment as it goes, and close it from the commit or PR that finishes it (`Closes #N`). Issues are public like the code.
- **Never break account switching.** In `src/core/accounts/`, `default-login.ts`, `account-profiles.ts`, `token-refresh.ts`, `keychain.ts` and `restore.ts`, and in `src/engine/src/` the folder `accounts/`, `login_lock.rs`, `whole_file.rs`, `json.rs` and `https.rs`, change only with tests that cover the change, run on both engines. The setup wizard never reads or writes credentials. The 키 store (`src/engine/src/keys/` and `src/core/secret-store.ts`, SPEC 8, ADR-026) is separate from both and never holds Claude, Codex, GitHub or AccountSwitch logins.
- Every write to `~/.claude.json` made by the setup wizard (for example `claude mcp remove`) runs inside `DefaultLogin.exclusive('claude-cli', …)` so it cannot interleave with an account switch (SPEC 3.7).
- Installs never start on their own. They run only after the user presses a button, and only the items that button names (SPEC 3.2).
- Pinned versions live in one place, the setup manifest (SPEC 3.3). Change the manifest and SPEC together.
- **Public repository.** No personal paths, names, e-mail addresses, client or project names, or keys in code, docs, tests, commit messages, or issues. Design references are linked by URL; never commit other people's images. A common skill is tried on a real project's data only on the PC: no value of it (heights, areas, dates, counts of one building or lot) goes into fixtures, tests, examples or docs; invent those numbers, and before the pull request compare the added numbers with the data used. Write what a trial showed in general words (about a metre off, most heights found), never its counts or the place.
- Do not launch or kill Rhino or Blender by process name while testing. A killed Rhino leaves `.rhl` lock files that make files open read-only (ADR-003).
- **Merging and releasing** (user, 2026-12-14: merge finished work to `main` and release from time to time, without asking each time). Pushing a tag `vX.Y.Z` releases to every installed copy through auto-update.
  - Only the coordinator tab merges and tags. A task's agent opens its pull request and stops there.
  - Release when finished work has gathered, or at once for a fix people are waiting for; not for every merge, and not while a task that belongs to it is half done. The whole set of checks has passed on what is released (PLAN 3).
  - Ask first when the release changes account switching or stored logins and keys, removes something people use, starts something without a press, or holds a choice the user has not made.
  - Afterwards tell the user what changed and what to do, such as updating the app.
- Before reporting work done: `npm run test:changed` (the tests the changed files can break; what a pull request leaves out and where that is checked: PLAN 1; user, 2026-12-31), `npm run typecheck`, `npm run format:check`, `npm run check:structure` (folders and names: the `code-manager` skill's rules, this repository's exceptions in `structure.json`, each the user's decision); for shell changes also `npm run build:desktop`; for changes of `src/engine` its `check` commands in `structure.json`.

## Workspaces (Paseo)

This project's branch prefix is `accountswitch` (user, 2026-11-26). Work is tracked in GitHub issues (Rules). Names of workspaces, tabs, commits and pull requests follow the naming table in `setup-content/claude/skills/paseo-workflow/SKILL.md`; `paseo.json` `metadataGeneration` tells Paseo the same rule (ADR-014, ADR-018, ADR-028).

- Branches: this project uses the **direct flow** (user, 2026-12-09, #77, ADR-015). Task branches are `accountswitch_<task>` (lowercase letters, digits, hyphens), and their PRs target `main`. There is no integration branch. Merging to `main` releases nothing: a release is a tag `vX.Y.Z` pushed from `main` (Rules, Merging and releasing).
- The coordinator tab works in the main checkout, which stays on `main`. It talks with the user, writes issues, and merges. It changes no code there, and never stashes, resets, or switches branches there; it updates only with a fast-forward pull when clean.
- Each task gets its own Paseo workspace on a new worktree, branched off `origin/main`, on a branch `accountswitch_<task>`, with its own agent. Its PR targets `main`.
- An agent that is already in a worktree works in place and opens its PR from it. It does not make another worktree and does not touch the main checkout.
- `paseo.json` holds the worktree install command, the naming instructions, and the teardown backup. `.worktreeinclude` lists gitignored local files to copy into new worktrees; Paseo's built-in `worktree-include` plugin copies them when Paseo's plugin switch (`pluginsEnabled`) is on (#44).
- After a PR that changes `setup-content/claude/` merges, the coordinator fast-forwards `main` and runs `npm run dev:ai-sync` in the main checkout, so this PC's skills and rules match `main` without a release (SPEC 3.11, "Developer command"). When to release is in Rules.
- Archiving a workspace backs up what git does not keep. `paseo.json` `worktree.teardown` runs this repository's own copy of the skill's script, `setup-content/claude/skills/paseo-workflow/scripts/worktree-backup.mjs`; what it copies, what it leaves out, and what to do when it fails are in the skill's `references/archive.md`. The backup folder is set per PC with `git config paseo-workflow.backupDir`; on the user's PCs it is `%USERPROFILE%\Desktop\AccountSwitch-backup`. A worktree made before #75 has no teardown: run the script by hand before archiving it.

## Environment

Windows 11, Node 24.15+, Rust (PLAN 2 has a way without the Visual Studio Build Tools), .NET SDK (the shell targets .NET Framework 4.8), `dotnet tool restore` for `vpk`.

- Run from source: `npm start` (opens the page in the browser, with the Node engine). Desktop window: `npm run build:desktop`, then `release\app\AccountSwitch.exe`.
- A dev build and the installed copy share the data folder `%LOCALAPPDATA%\AccountSwitch` unless `ACCOUNTSWITCH_DATA` is set, and **switching accounts in a dev build changes the real `~/.claude` and `~/.codex` logins.** Use a scratch `ACCOUNTSWITCH_DATA` and do not press 사용 unless the test needs it.
- Only one server runs per data folder; a second start attaches to the first.
- `winget` can be missing from PATH even when installed. Call `%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe`.
- Codex CLI on Windows finds its folder without `USERPROFILE`: a trial with a scratch home still writes the real `~/.codex`. Set `CODEX_HOME` to a scratch folder (measured 2026-12-14). Claude Code follows `USERPROFILE` and `CLAUDE_CONFIG_DIR`.
- Bash heredocs break on Korean text or quotes. Write files with the Write tool.
