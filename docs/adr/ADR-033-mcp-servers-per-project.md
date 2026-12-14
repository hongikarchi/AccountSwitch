# ADR-033 Rhino, Grasshopper and Blender connections belong to the project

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
- **A script of a common skill writes them** (`mcp-in-project`, SPEC 3.11). The agent runs it the first time a project needs Rhino, Grasshopper or Blender; the global rules say when. Other entries stay, an entry of the same name that differs is left and reported, and a file it cannot understand is not written.
- **Codex's Rhino entry runs the launcher through a line of Python** that expands `LOCALAPPDATA`, because Codex does not.
- **The wizard installs the programs, plugins and the launcher, and registers nothing.**
- **The old user-scope entries go only by their own button**, after a confirmation that says what stops. Only an entry whose whole content is what a released version of AccountSwitch wrote is removed; anything else with the same name is the user's. The entries are saved first.
- **Nothing approves servers for the user.** The question a terminal session asks is a safety step and stays.

## Consequences

- A new conversation is needed after the file is added, and in a terminal one approval per folder.
- **A Paseo tab starts the servers of a repository's own `.mcp.json` without asking, so look at that file first in a repository that came from someone else.** This was so before this change too.
- A project without the file loses Rhino, Grasshopper or Blender once the old entries are gone, so the files come first.
- The package versions and addresses also stand in the skill's script, because the skill works without the app. `tests/mcp-in-project.test.mjs` fails when they differ from the manifest's. A project keeps the version its file was written with until the script is run again with `--replace`.
- **Rhino is Windows only for now**: its launcher is written only there. On macOS the entry does not connect and harms nothing else.

## Rejected

- **Keeping user scope and turning servers off per project.** Every new project would start them again.
- **`claude mcp add --scope project`.** It writes one client's file, and leaves Codex CLI without a counterpart.
- **Approving the servers in the user's settings, or copying the approval into worktrees.** It would skip the one question a terminal asks about a repository's programs.
- **A button in the app.** The need shows up in a conversation, in a folder the app does not know.
