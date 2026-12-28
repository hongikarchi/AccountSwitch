# Handing a task to another computer

For a coordinator that hands a task to an agent on another computer. Everything in `SKILL.md` still holds; this file says only what differs. Measured with Paseo 0.22.4 on 2026-12-24 unless a line says "docs" (Paseo's [connected hosts](https://paseo.sh/docs/server/connected-hosts.md)).

The **hub** is the computer the coordinator runs on. The **other computer** is the one that does the task.

- **One coordinator per project, on one computer.** An agent on the other computer is a task agent or a helper, never a second coordinator.
- **Which computer does which kind of work is personal.** It goes in the user's own notes on the hub (the assistant's memory), never in this skill or a repository. The same goes for computer names and `serverId`s: not in files, commits, issues or pull requests.

## 1. Register it (once)

1. On the other computer, the user opens Paseo's 설정 → 기기 → 기기 페어링, which gives a link. **The link is a secret:** whoever has it can control that computer. Never in chat, an issue or a log, and never ask for it to be pasted.
2. The user gets the link into the hub's clipboard and says so. Pass it on without printing it. The output is thrown away because an error can repeat the link:
   - macOS: `paseo host add "$(pbpaste)" --label <name> >/dev/null 2>&1; echo $?`
   - Windows, in PowerShell: `paseo host add (Get-Clipboard -Raw).Trim() --label <name> *> $null; $LASTEXITCODE` (the clipboard part was tested with harmless text and a read-only command; `host add` itself was not)
3. `mcp__paseo__list_hosts` shows the computer, its `serverId` and whether it is online.

- When `paseo` is not found: Git Bash on Windows does not see `paseo.cmd`, so use PowerShell. The app also carries the command: `%LOCALAPPDATA%\Programs\Paseo\resources\bin\paseo.cmd`, or `/Applications/Paseo.app/Contents/Resources/bin/paseo`.
- The computers saved in the Paseo app are a different list, for the person. `paseo host add` is the one agents use.
- It is one-way: from the other computer the hub is an "Unknown host". It is one hop (docs): no third computer through the other one.

## 2. Before handing out

| Check | How |
|---|---|
| It is online | `list_hosts` |
| The repository has a project there, and its checkout's path | `list_workspaces` with `serverId`, `includeBackground: true` and `limit: 100`; when it has none, below |
| It does not sleep during long work | ask the user |
| `gh` is signed in, Claude Code is current, the backup folder is set (`git config paseo-workflow.backupDir`, a per-PC value: `SKILL.md` section 1, step 3) | the first lines of the brief: the agent checks them there and reports what is missing |
| No `ANTHROPIC_API_KEY` overrides the subscription login | below |
| It has room for one more running agent, the hub too | below |

**No project for the repository there.** Set it up once, so that every task tab stands under its project and none under "프로젝트 없음":
1. When the user knows of a checkout there, take its path. Otherwise have it cloned, by a helper agent, because no file tool reaches another computer: `create_workspace` with `isolation: "managed"`, and a brief to clone the repository where that computer keeps its projects, not inside its own workspace, and to report the path. A private repository needs `gh` signed in there. Close the helper's workspace afterwards (section 5).
2. Register the checkout: one `create_workspace` with `isolation: "local"` and its path.

**"Credit balance is too low"** on a computer whose subscription login is fine means that `ANTHROPIC_API_KEY` is set there. Claude uses the key before the login, so signing in again does not help. Paseo takes the variable over when it starts and passes it to its agents. The agent cannot run there to look, so ask the user: in a terminal inside Paseo on that computer, `Test-Path env:ANTHROPIC_API_KEY` (PowerShell) says only whether it exists, never its value. The user removes the variable and restarts Paseo.

**Limit of running agents.** Each computer's limit is a note on its entry in the hub's host list: `paseo host update <registration id> --meta max-agents=<n>`; `list_hosts` shows it under `metadata`. Before starting an agent, read it and count: `totalCount` of `list_agents` with `serverId`, `statuses: ["running"]` and `includeBackground: true` (the list itself stops at 20, and without the last one the agents of hidden task workspaces are not counted). At the limit, use another computer or wait; never start one more.
- No note means no known limit: ask the user once for a number.
- The hub has no entry for itself, so its own number stands in the user's own notes on the hub (the assistant's memory). The numbers never go into this skill or a repository.
- A job that takes more than half of a computer's processor runs with fewer cores and low priority, whoever starts it.

## 3. Hand it out

`SKILL.md` section 2, with these differences:

- `serverId` on `create_workspace` and `create_agent`, and on every later call about them (`send_agent_prompt`, `get_agent_status`, `get_agent_activity`, `subscribe_agent`). `path` is the checkout's path **on that computer**; `projectId` in its place fails for a worktree on another host (2026-12-26). `isolation: "managed"` is only for work that belongs to no project, and for the cloning helper of section 2.
- `list_profiles` and `list_models` have no `serverId`: they describe the hub. The provider and model must exist on the other computer.
- **Mode and model.** `auto` with a current model ran without permission prompts; an old small model stopped for one.
- You cannot see that computer's files, so the brief gives the agent what you would do in the worktree:
  - copy what `.worktreeinclude` missed (section 2, step 4);
  - check that the install ran. A failed `setup` shows nowhere but in that computer's `~/.paseo/daemon.log`;
  - at the end, list what the backup will copy (section 3, step 3.1). It does not archive.
- You can message the agent, in the middle of its turn too; it cannot message you. Its last reply is its report: ask for everything you need in it, and read it with `get_agent_activity`.
- Make sure you will be told: when `list_agent_subscriptions` does not show the agent, call `subscribe_agent` with `serverId`.

## 4. When it asks for permission

You cannot answer for an agent on another computer. Paseo refuses: "target must be a descendant agent". Only the user can press 허용, and Paseo sends them no notification for it. Tell them the computer and the task's title, and that a hidden task shows in the sidebar only with "Show background" on (`SKILL.md` section 2, step 6). Never work around it, for example with `paseo permit --host` or a helper agent that answers.

## 5. Archive

Check the pull request from the hub as usual (`SKILL.md` section 3, steps 1 and 2). The archive itself must run on the other computer: `archive_workspace`, `archive_agent` and the terminal tools have no `serverId`, and `paseo --host` takes an address or the secret link, never a saved label or `serverId` (docs). `--force` is not used.

**A managed workspace** can be archived by the agent that works in it, with `archive_workspace` and without `force` (2026-12-26, on Windows). An agent can archive its own **worktree workspace** the same way (2026-12-27, on Windows). The hub then hears only "was deleted", not the agent's last words: read its report first with `get_agent_activity`, or ask for the report in one turn and for the archive in the next.

Where the plugin of `SKILL.md` section 3, step 4 is installed there too, the workspace goes by itself after the merge: `list_workspaces` with `serverId`, `includeBackground: true` and `limit: 100` no longer shows it. For what that step leaves, and for every other archive, use a **helper agent** there:

1. The task agent must be idle.
2. Create the helper with `serverId` in **another** workspace on that computer: the project's main checkout (section 2).
3. Its brief: the workspace ID and worktree path to archive; follow `SKILL.md` section 3, step 3; no `force`; report `removedDirectory`; "you are a helper, not the coordinator: rename nothing, change no code".
4. Reuse the same helper for the next archive. The user closes its tab when it is no longer needed.

On Windows a folder stayed behind once after the archive (git said "Invalid argument"). Section 3, step 3.4 says how to check and remove it.
