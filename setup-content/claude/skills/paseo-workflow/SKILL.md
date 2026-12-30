---
name: paseo-workflow
description: Runs a project the Paseo way. Paseo 방식으로 세팅해줘, 작업 탭 만들어줘, 이거 맡겨. Uses one coordinator tab in the main checkout plus one hidden Paseo worktree workspace (and agent) per task. Use when the user asks to set up or use this workflow in a project, to hand a task to a new tab, or to archive finished task tabs.
---

# Paseo workflow

One task, one workspace. The coordinator tab talks to the user, writes issues, hands out tasks, merges, deploys, and cleans up. It changes no code. Each task runs in its own Paseo workspace on a new git worktree and branch, with its own agent. That workspace is normally hidden from the user's sidebar, and the user talks to the coordinator only.

Requires the Paseo MCP tools (`mcp__paseo__*`). If they are missing, say so and stop.

| Need | Read |
|---|---|
| Set up a project, or fill in its `paseo.json` | `references/setup.md` |
| An archive that did not go as usual, or what the backup copies | `references/archive.md` |
| An agent on another computer; how many agents a computer carries | `references/several-computers.md` |

## Names

**The prefix is per project.** No PC-wide prefix exists. Below, `<prefix>` means the one in use, and `<task>` is a short English name of the task in lowercase letters, digits, and hyphens.

| Project | Its prefix |
|---|---|
| Its CLAUDE.md names a prefix | that one. Never ask again, and never change it on your own |
| Being set up now (section 1) | asked once, then written in its CLAUDE.md and `paseo.json` |
| Never set up | the repository's name, without asking |

**The repository's name as a prefix:** the name `gh repo view --json name` prints, or without a remote the main checkout's folder name, in lowercase, with every run of other characters turned into one hyphen and hyphens trimmed from both ends (`My_App.v2` becomes `my-app-v2`).

**Changing a prefix** edits only that project's CLAUDE.md and `paseo.json`. Branches that already exist keep their names, an integration branch included; the project's CLAUDE.md then names that branch as it is.

**The flow is per project too:** how task branches reach the default branch (`main` or whatever `gh repo view --json defaultBranchRef` names). It is chosen at setup (section 1) and written in the project's CLAUDE.md.

| Flow | Task branches start from and merge into | Fits |
|---|---|---|
| **Direct** (recommended) | the default branch | one person or one team; fast work such as reports |
| **Integration** | `<prefix>_develop`, which reaches the default branch through its own PR | the default branch is shared with another party, a merge to it publishes or deploys at once, or changes are batched into one release |

**Which flow a project uses:** what its CLAUDE.md says. One that names no flow but has a `<prefix>_develop` branch (in its CLAUDE.md, or printed by `git ls-remote --heads origin <prefix>_develop`) keeps the integration flow. A project with neither has not been set up: ask (section 1).

Below, **the base branch** is the default branch in the direct flow and `<prefix>_develop` in the integration flow. New workspaces branch off `origin/<base branch>`, task PRs target it, and the coordinator's checkout sits on it.

This table is the one place for names.

| What | Name | Set by |
|---|---|---|
| Integration branch (integration flow only) | `<prefix>_develop` | setup |
| Task branch | `<prefix>_<task>` | the coordinator (`branchName`) |
| Task workspace title | `#<issue> <short task>` in the user's language; without an issue, the short task alone | the coordinator (`title`) |
| Worktree slug | the same as its branch (the folder becomes `<prefix>-<task>`) | the coordinator (`worktreeSlug`) |
| Coordinator's workspace title | the name of the branch its checkout sits on (the base branch) | the agent in the main checkout, at setup and first thing in every conversation there, when it differs (`rename_workspace`) |
| Task tab (agent) title | the same as its workspace title | the coordinator (`title`) |
| Coordinator tab title | `<project> 관제탑`, in the user's language | the agent in the main checkout, at setup and first thing in every conversation there, when it differs (`update_agent`) |
| Coordinator workspace pinned to the top of the sidebar | — | the user, by hand in the app, once per project. An agent has no way to pin |
| Commit message | English, saying what changed | whoever commits |
| Pull request title | the user's language, saying what changed | whoever opens it |

No random name (such as `splendid-pelican`) stays, and no first message copied as a title. A task workspace's title is not its branch name, which Paseo already shows under it. Example: branch `<prefix>_mac-setup`, title `#31 Mac 설치 탭: 기본 프로그램`.

**What Paseo names by itself** (measured with Paseo 0.18.1). A workspace the user makes in the app with its first message is named by Paseo from that message, following the project's `paseo.json` `metadataGeneration`:

| Name | What Paseo does | Who finishes it |
|---|---|---|
| Workspace title | set by the rule, a few seconds after the first message. It can only carry an issue number the first message names | the task agent, only when it does not follow the table (`rename_workspace`) |
| Branch | stays random: a name Paseo generates may hold only lowercase letters, digits, `-`, and `/`, so it refuses `_` | the task agent renames it (global CLAUDE.md, Branches) |
| Worktree folder | stays random | nobody; nothing depends on it |
| Tab title | stays the first message | the task agent sets it (`update_agent`) |

A new conversation in the main checkout gets the same two titles from Paseo; the agent there sets both back to the coordinator's names (global CLAUDE.md, Branches, says when).

A workspace made with `paseo run` from a terminal gets no name from Paseo at all. Renaming a branch is safe: the workspace keeps its base branch. Do not install a plugin to change folder names.

## 1. Set up a project (once per repo)

The user says "Paseo 방식으로 세팅해줘", or the first request of a conversation comes in the main checkout of a repo with no `paseo.json` (global CLAUDE.md). In the second case, set up first and then do that request. The steps are in `references/setup.md`: ask in one batch for what the project's CLAUDE.md does not record (prefix, flow, work tracking, backup folder), then one small PR with the CLAUDE.md rule, `paseo.json` and `.worktreeinclude`.

A `paseo.json` that lacks `worktree.setup` or `worktree.teardown` is filled in as the same file says, without asking.

## 2. Hand out a task

To an agent on another computer (`serverId`): read `references/several-computers.md` first.

1. Make sure there is an issue or task record in the project's format.
2. Update the coordinator's checkout only with a fast-forward pull, and only if it is clean.
3. Create the workspace:
   - `mcp__paseo__create_workspace`
   - `isolation: "worktree"`, `mode: "branch-off"`
   - `baseBranch`: `"origin/<base branch>"` (Names)
   - `branchName` and `worktreeSlug`: `<prefix>_<task>` (Names)
   - `title`: `#<issue> <short task>` in the user's language (Names), the same text as the agent's title in step 5
   - `path`: the main checkout
   - `background: true`, which hides it and cannot be changed later. `false` only when the user has to work or look in that tab themself, or has asked to see it
4. Check that `.worktreeinclude` copied the gitignored files into the worktree. Copy any that are missing from the main checkout by hand. Never copy secrets you have not been asked to copy.
5. Look at this computer's limit of running agents (`references/several-computers.md`, section 2), then create the agent with `mcp__paseo__create_agent`:
   - `workspaceId` from step 3
   - `background: false`, in a hidden workspace too: Paseo leaves a hidden agent out of its workspace's status, and the plugin may then never archive that workspace (section 3, step 4)
   - **The model setting that fits the task.** Call `mcp__paseo__list_profiles`, pick the profile whose `notes` fit this task and copy it: `provider: "<provider>/<model>"`, `settings.modeId`, `settings.thinkingOptionId`, and, when the profile has them, `systemPrompt` as `settings.systemPrompt` and `options` as `settings.features`. When no profile fits, use the one for everyday work. When there are no profiles, use `claude/<model>` with the current default model from `mcp__paseo__list_models` and the `settings.modeId` that matches the user's usual mode.
   - `title` from the naming table
   - a self-contained brief: the issue number, "work in place, no new worktree, don't touch the main checkout", for a hidden workspace "nobody sees this tab: never ask the user here (no AskUserQuestion); end your turn with the question, or with what the user has to do, and the coordinator gets it answered; do this before you merge or turn on auto-merge, because a merged task may be archived at once", the files and rules that matter, how to verify (only the checks that cover the changed files; the full set runs once, in CI, as global CLAUDE.md "Checks and merging" says), PR and merge rules (merge only when every check on the latest commit passes; wait for CI with auto-merge or `gh pr checks <n> --watch`, never by ending the turn), what to update in the issue, and "reply at the end in the user's language, short".
6. Tell the user the task's title and its model setting, and later its pull request; name a tab only when it is a visible one. Stay subscribed (Notes). When the agent's turn ends with a question or something the user has to do, bring it to the user and pass the answer on with `send_agent_prompt`; a permission prompt likewise, with `respond_to_permission`. A user who wants to look at the work, such as its Changes panel, turns on "Show background" (백그라운드 표시) in the sidebar's "Display preferences" (표시 설정).

Before handing out two tasks that may claim the same files or sequential numbers (ADRs, migrations, error codes, local ports), assign them up front.

## 3. When a task agent finishes

1. Verify; don't relay. Check that the PR merged, that every check on its final commit passed (`gh pr view <n> --json statusCheckRollup`), and that the deploy or health check succeeded where relevant. Read the results; do not run the tests again yourself unless the repository has no CI and the agent did not report its own run. If the agent's last reply says it is waiting for CI, it is not finished: send it a message to wait with `gh pr checks <n> --watch` and merge.
2. Report to the user in plain words: what changed, what they should check, and anything the agent chose for them.
3. **Archive, with the backup.** Archiving deletes the worktree for good, gitignored files included: a user lost renders and an uploaded drawing this way. So the backup runs as Paseo's teardown and is never skipped. When the worktree's `paseo.json` has no teardown, or Paseo made the worktree from a fork's pull request, back up by hand first (`references/archive.md`, By hand). If the user said they want to look at the work first (section 2, step 6), wait for their word, with the merge too: after it the plugin may archive at once (step 4). A workspace on another computer: `references/several-computers.md`, section 5.
   1. See what will be copied: `node "$HOME/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs" --worktree <worktree> --list`. If it says no backup folder is set on this PC, ask the user and set it (`references/setup.md`, step 3).
   2. Archive the workspace (`mcp__paseo__archive_workspace`, without `force`). Paseo looks first: when an agent is running there or `git status` shows anything, it answers "Archive blocked" and changes nothing. When only untracked files are in the way, run the script with `--clear`, which deletes them after they arrived in the backup, and archive again. Changed tracked files are the user's to decide.
   3. Read the answer:
      - `removedDirectory: true`: done. The local branch stays; Paseo never deletes it.
      - `removedDirectory: false`: the tab is gone, the folder and everything in it is still there, and `directoryLeftBehind.reason` says why, with what the script wrote when the teardown failed. Fix that.
   4. A worktree that was left is removed by hand only after `worktree-backup.mjs --worktree <worktree> --verify` exits 0. What to do for each exit code: `references/archive.md`. When it names a secret file, tell the user the name and ask; never copy or open it.
   5. Tell the user what was copied and where, and what was left and why. Say so when there was nothing to copy.
4. **When the workspace is already gone.** The plugin `accountswitch-archive-merged` archives a task's workspace by itself, without `force`, once its PR is merged, its `paseo.json` runs the backup, no agent is running there, and nothing is uncommitted or unpushed. It leaves every other workspace to you, also one whose PR merged while Paseo was closed. Never turn on Paseo's own switch for this, `daemon.autoArchiveAfterMerge`: it deletes the ignored files of a worktree without a teardown. Steps 1 and 2 stay yours, and then:
   - Find the backup, `<backup folder>/<task branch>/<YYYY-MM-DD>/`, and tell the user what is in it.
   - In the main checkout, after the fast-forward pull: `git branch -d <branch>`, never `-D`.
   - Compare `git worktree list` with `list_workspaces`, called with the project's `projectId`, `includeBackground: true` and `limit: 100`. Otherwise hidden workspaces or those past the limit are missing, and a task still at work looks like a folder that stayed behind. When it answers `hasMore: true`, remove nothing.
     - A worktree without a workspace is a folder that stayed behind. When a backup fails the tab goes and the folder stays, and only a Paseo notification says so. Go on with step 3.4.
     - A task workspace whose PR is merged (`gh pr list --state merged --head <branch>`) was left to you, unless the user wants to look at it first or restored it. Nobody else sees a hidden one. Go on with step 3.

   No tab lives on through several PRs: its PR merges and it goes. The next piece of work is a new task (section 2).

## Notes

- **Who gets notified** is a subscription. `create_agent` subscribes you to the agent it makes; keep that for your own task agents, because you verify their work and Paseo sends the user no notification from them. `send_agent_prompt` never changes a subscription.
  A new coordinator conversation takes over the project's tasks that an earlier one handed out: find their agents with `list_agents` (`includeBackground: true`, `limit: 100`) and `subscribe_agent` to them. Their permission prompts only the user can answer (section 2, step 6, says how to get there).
  For another project's coordinator or any other agent that is not your task's: only send, never `subscribe_agent`, and create with `detached: true` (it then does not subscribe). Otherwise Paseo reports every later finish and question from that tab, and you cannot answer those: it refuses `respond_to_permission` for agents that are not your descendants. `unsubscribe_agent` ends one that exists.
  The receiver replies only if the sender asked for a reply, with its own `send_agent_prompt`.
- The coordinator's branch is the base branch work starts from. In the integration flow that is not the production branch: production-only hotfixes get their own workspace branched from the production branch. In the direct flow every task, a hotfix included, starts from the default branch.
- Paseo tab names are Paseo's own: `/rename` does not change them. Use `mcp__paseo__update_agent` with `name`.
- Paseo's browser (`mcp__paseo__browser_*`) is the fallback browser of the global rules (Browser). Known limits: a page a site opens with `window.open` (a sign-in popup) does not show, so open its address in the tab; downloads go only to the user's 다운로드 folder; confirm and prompt dialogs are dismissed; an upload must lie inside the workspace; it lives in the Paseo desktop app. Not known: signing in with Google, passkeys, extensions, and whether a sign-in survives across workspaces or a restart.
- Idle long-lived role tabs (FRONT, BACK, and so on) are not needed in this workflow. Close them once they have no open PR or worktree.
