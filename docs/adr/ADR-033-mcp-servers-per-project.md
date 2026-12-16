# ADR-033 Rhino, Grasshopper and Blender connections belong to the project

Superseded for modeling MCP by [ADR-039](ADR-039-retire-modeling-mcp.md).

Status: accepted, 2026-12-14 (#244; SPEC 3.2, 3.3, 3.7, 3.8, 3.11). Amends ADR-003 (both servers stay, but no longer at user scope) and ADR-006 (the wizard no longer registers MCP servers; its one write to `~/.claude.json` is removing its own old entries).

## Context

The wizard registered `rhino`, `cordyceps` and `blender` at user scope, so every session in every project started them. Measured on the development PC with a scratch `CLAUDE_CONFIG_DIR` (Claude Code 2.1.345, private bytes of one `claude -p` session's child processes):

| Session | Child processes | Their memory |
|---|---|---|
| three user-scope servers | 13 | about 410 MB |
| none registered | 0 | 0 |
| a project file with `rhino` and `cordyceps` | 7 | about 240 MB |

Claude Code itself took about 170 MB in all three.

## Findings

From https://code.claude.com/docs/en/mcp, https://code.claude.com/docs/en/permissions, https://developers.openai.com/codex/mcp, and scratch runs of both CLIs (Codex CLI 0.170.0) on Windows:

- **`.mcp.json` at the project's root** is read from the folder the session starts in. In a git worktree that is the worktree's own copy, so work already running elsewhere gets it when its branch does (measured with a file that only one branch had).
- **Variables.** Claude Code expands `${LOCALAPPDATA}` in `args`, so the launcher's path can be committed without a name in it (measured).
- **Approval in a terminal.** Claude Code asks once before it starts a project's servers (documented). On Windows it keeps the answer in that folder, so each new worktree asks again (measured: an approval in the main checkout left its worktree pending). Elsewhere the documentation says it is kept for the repository.
- **No approval in Paseo.** A session started with `-p` or the Agent SDK, which is what a Paseo tab is, shows no prompt and starts the servers (documented; measured with `-p`; Paseo passes the `project` setting source).
- **Same name twice.** The project's entry wins over the user's once it may load, and `claude mcp list` warns about the conflict. While it waits for approval, the user's entry is the one that runs (measured).
- **Codex CLI** reads `.codex/config.toml` of a trusted project. Trusting the main checkout covers its worktrees (measured). It asks for trust in the project, not for each server; a session started with full access records the trust by itself (measured with `codex app-server`). It does not expand variables in `args`.

## Decision

- **A project that uses the programs carries the connection**, in two committed files: `.mcp.json` for Claude Code and `.codex/config.toml` for Codex CLI. They hold only the servers asked for.
- **A script of a common skill writes them** (`app-control`, SPEC 3.11). The agent runs it the first time a project needs fallback MCP for Rhino, Grasshopper or Blender (#307); the global rules say when. Other entries stay, an entry of the same name that differs is left and reported, and a file it cannot understand is not written.
- **Codex's Rhino entry runs the launcher through a line of Python** that expands `LOCALAPPDATA`, because Codex does not.
- **The wizard installs the programs, plugins and the launcher, and registers nothing.**
- **The old user-scope entries go only by their own button**, after a confirmation that says what stops. Only an entry whose whole content is what a released version of AccountSwitch wrote is removed; anything else with the same name is the user's. The entries are saved first.
- **Nothing approves servers for the user.** The question a terminal session asks is a safety step and stays.

## Consequences

- A new conversation is needed after the file is added, and in a terminal one approval per folder.
- **A Paseo tab starts the servers of a repository's own `.mcp.json` without asking, so look at that file first in a repository that came from someone else.** This was so before this change too.
- A project without the file loses Rhino, Grasshopper or Blender once the old entries are gone, so the files come first.
- The package versions and addresses also stand in the skill's script, because the skill works without the app. `tests/app-control.test.mjs` fails when they differ from the manifest's. A project keeps the version its file was written with until the script is run again with `--replace`.
- **Rhino is Windows only for now**: its launcher is written only there. On macOS the entry does not connect and harms nothing else.

## Note, 2026-12-14 (#250): project files that name a server without its command

After 정리 of 0.3.28, Codex CLI refused to start in a project whose `.codex/config.toml` held only `[mcp_servers.rhino.env]`. Codex CLI merges the project's file into the user's, entry by entry, so the project had been leaning on the user's command; Claude Code does not merge, and only skips such an entry with a warning. Measured in a scratch `CODEX_HOME` (Codex CLI 0.177.4): an `env` table, a tool approval, `enabled = false` and a bare header all give `invalid transport`, in the project's subfolders too, and all load while the user's file has the command. An untrusted project's file is not read.

- The skill's script fills in the command and keeps the rest. It needs no `--replace`, because nothing of the user's is written over.
- 정리 keeps a Codex entry while a project Codex CLI lists leans on it, and the row names the project. It also finds projects already left without it. It does not repair them itself: a project's files are changed in that project's conversation, where the user sees the change and commits it.
- Rejected: leaving every Codex entry in place (each Codex session would go on starting the servers), and searching the disk for project files (slow, and it would read folders the user never gave Codex CLI).

## Rejected

- **Keeping user scope and turning servers off per project.** Every new project would start them again.
- **`claude mcp add --scope project`.** It writes one client's file, and leaves Codex CLI without a counterpart.
- **Approving the servers in the user's settings, or copying the approval into worktrees.** It would skip the one question a terminal asks about a repository's programs.
- **A button in the app.** The need shows up in a conversation, in a folder the app does not know.
