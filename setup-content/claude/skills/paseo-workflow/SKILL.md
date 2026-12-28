---
name: paseo-workflow
description: Runs a project the Paseo way. Paseo 방식으로 세팅해줘, 작업 탭 만들어줘, 이거 맡겨. Uses one coordinator tab in the main checkout plus one hidden Paseo worktree workspace (and agent) per task. Use when the user asks to set up or use this workflow in a project, to hand a task to a new tab, or to archive finished task tabs.
---

# Paseo workflow

One task, one workspace. The coordinator tab talks to the user, writes issues, hands out tasks, merges, deploys, and cleans up. It changes no code. Each task runs in its own Paseo workspace on a new git worktree and branch, with its own agent. That workspace is normally hidden from the user's sidebar, and the user talks to the coordinator only.

Requires the Paseo MCP tools (`mcp__paseo__*`). If they are missing, say so and stop.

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

**Which flow a project uses:** what its CLAUDE.md says. A project whose CLAUDE.md names no flow but has a `<prefix>_develop` branch (named in its CLAUDE.md, or `git ls-remote --heads origin <prefix>_develop` prints it) was set up before the choice existed and keeps the integration flow. A project with neither has not been set up: ask (section 1).

Below, **the base branch** is the default branch in the direct flow and `<prefix>_develop` in the integration flow. New workspaces branch off `origin/<base branch>`, task PRs target it, and the coordinator's checkout sits on it.

This table is the one place for names. Other files point here. One line per name, so a line can be changed on its own.

| What | Name | Set by |
|---|---|---|
| Integration branch (integration flow only) | `<prefix>_develop` | setup |
| Task branch | `<prefix>_<task>` | the coordinator (`branchName`) |
| Task workspace title | `#<issue> <short task>` in the user's language; without an issue, the short task alone | the coordinator (`title`) |
| Worktree slug | the same as its branch (the folder becomes `<prefix>-<task>`) | the coordinator (`worktreeSlug`) |
| Coordinator's workspace title | the name of the branch its checkout sits on (the base branch) | the agent in the main checkout, at setup and first thing in every conversation there, when it differs (`rename_workspace`) |
| Task tab (agent) title | the same as its workspace title | the coordinator (`title`) |
| Coordinator tab title | `<project> 관제탑`, in the user's language | the agent in the main checkout, at setup and first thing in every conversation there, when it differs (`update_agent`) |
| Coordinator workspace pinned to the top of the sidebar | — | the user, by hand in the app, once per project. Paseo gives an agent no way to pin (no tool, CLI command or stored field), so the agent never tries |
| Commit message | English, saying what changed | whoever commits |
| Pull request title | the user's language, saying what changed | whoever opens it |

Never leave a random name (such as `splendid-pelican`), and never leave the first message copied as a title. A task workspace's title is not its branch name: Paseo already shows the branch under the title, so a title that repeats it says nothing about the task. Example: branch `<prefix>_mac-setup`, title `#31 Mac 설치 탭: 기본 프로그램`.

**What Paseo names by itself** (measured with Paseo 0.18.1). A workspace the user makes in the app with its first message is named by Paseo from that message, following the project's `paseo.json` `metadataGeneration` (section 1):

| Name | What Paseo does | Who finishes it |
|---|---|---|
| Workspace title | set by the rule, a few seconds after the first message. It can only carry an issue number the first message names | the task agent, only when it does not follow the table (`rename_workspace`) |
| Branch | stays random: a name Paseo generates may hold only lowercase letters, digits, `-`, and `/`, so it refuses `_` | the task agent renames it (global CLAUDE.md, Branches) |
| Worktree folder | stays random | nobody; nothing depends on it |
| Tab title | stays the first message | the task agent sets it (`update_agent`) |

A new conversation in the main checkout gets the same from Paseo: a workspace title made from its first message and the first message as its tab title. The agent there sets both back to the coordinator's names (table above; global CLAUDE.md, Branches, says when).

A workspace made with `paseo run` from a terminal gets no name from Paseo at all. Paseo follows a renamed branch: the workspace keeps its base branch, so the Changes panel still works. Do not install a plugin to change folder names.

## 1. Set up a project (once per repo)

The user says "Paseo 방식으로 세팅해줘", or the first request of a conversation comes in the main checkout of a repo with no `paseo.json` (global CLAUDE.md). In the second case, set up first and then do that request. Do the whole setup in one go, without trial and error.

1. **Read** the project's CLAUDE.md, default branch (`gh repo view --json defaultBranchRef`), install command (lockfile and package manager, plus tool restores such as `dotnet tool restore`), CI, and any worktree-cleanup hooks.
2. **Ask**, in one batch of choice questions (AskUserQuestion), only what the project's CLAUDE.md does not already record:
   - **Branch prefix.** Offer the repository's name first, as the recommendation (Names says how to write it). When the project is shared with other people (the repository belongs to an organization, or the user says so), also offer the firm's name: the organization's name, or the one the user has given. The user can type another. Lowercase letters, digits, and hyphens, starting with a letter or digit. It is asked once: it goes into the project's CLAUDE.md and `paseo.json` (step 7).
   - **Flow** (Names). Ask in the user's language, with the direct flow first and recommended. In Korean: "작업을 main에 어떻게 합칠까요?" with the options "바로 main (추천)": "작업마다 main으로 바로 합쳐요. 혼자나 한 팀이 하는 일, 빨리 돌아가야 하는 일에 맞아요." and "develop 거치기": "작업을 `<접두어>_develop`에 모았다가 main으로 보내요. main을 다른 곳과 함께 쓰거나, main에 합치면 바로 공개·배포되거나, 여러 변경을 모아 한 번에 내보낼 때 맞아요." Use the real default branch's name in place of main.
   - **Work tracking.** Whether tasks are tracked in GitHub issues (recommended when the repository is on GitHub).
   - **Backup folder.** Suggest `<Desktop>\<repo name>-backup`; the user can type another. It holds outputs git does not keep: renders, reference images, drawings such as DWG, uploads. It can be on a network share. Archiving a workspace deletes these files (section 3).
3. **Backup folder on this PC.** It is a per-PC value, so it is not committed: `git config paseo-workflow.backupDir "<folder>"` in the main checkout. `%USERPROFILE%` and a leading `~` are expanded when it is used. Every worktree of the repository reads it.
4. **Branches on GitHub.**
   - **Integration branch, integration flow only.** If `git ls-remote --heads origin <prefix>_develop` prints nothing, create it from the default branch and push it: `git fetch origin`, then `git push origin origin/<default>:refs/heads/<prefix>_develop`. The direct flow creates no branch.
   - **Merged branches go by themselves:** `gh repo edit --delete-branch-on-merge`. In the integration flow only when `<prefix>_develop` is protected against deletion, because GitHub would delete it too when its own PR merges. It is protected when `gh api repos/{owner}/{repo}/branches/<prefix>_develop/protection --jq .allow_deletions.enabled` prints `false`, or `gh api repos/{owner}/{repo}/rules/branches/<prefix>_develop --jq '.[].type'` lists `deletion`. Otherwise leave the setting as it is.
5. **Main checkout.** If `git status --porcelain` is empty, `git fetch` and `git switch <base branch>` (it tracks the remote branch). If it is not clean, do not switch; tell the user which files are in the way. Set the coordinator's workspace title and tab title (Names).
6. **Plugins.** `.worktreeinclude` is read by Paseo's built-in `worktree-include` plugin, which runs only when Paseo's "Enable plugins" switch is on. Check with `paseo daemon config get pluginsEnabled` (`"value": true`). If it is off, tell the user; AccountSwitch's AI 작업 설정 turns it on. The same press installs the plugin `accountswitch-archive-merged`, which archives merged task workspaces (section 3, step 4). Never turn on Paseo's own switch for that, `daemon.autoArchiveAfterMerge`: it deletes the ignored files of a worktree without a teardown.
7. **One small PR from a worktree** (section 2, steps 3 and 5, task `paseo-setup`), targeting the base branch, with:
   - **CLAUDE.md:** a short "Workspaces (Paseo)" rule in the project's style:
     - the prefix, the flow by name (direct or integration) and its base branch, and task branches `<prefix>_<task>`; in the integration flow, also that `<prefix>_develop` reaches the default branch through a PR; for other names, a pointer to this skill's naming table;
     - whether work is tracked in GitHub issues;
     - the coordinator works in the main checkout on the base branch, changes no code there, and never stashes, resets, or switches branches there;
     - each task gets a Paseo workspace on a new worktree branched off `origin/<base branch>`, and its PR targets the base branch; an agent already in a worktree works in place and opens its PR from it;
     - archiving a workspace backs up what git does not keep (`paseo.json` teardown), into the folder each PC sets with `git config paseo-workflow.backupDir`. Name the usual folder only in a form without a personal path, such as `%USERPROFILE%\Desktop\<repo name>-backup`.
   - **`paseo.json`** at the repo root. Fill in the install command, the prefix, and the user's language:
     ```json
     {
       "worktree": {
         "setup": "npm ci",
         "teardown": "node -e \"import(require('url').pathToFileURL(require('os').homedir()+'/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs'))\"",
         "teardownTimeoutMs": 300000
       },
       "metadataGeneration": {
         "title": {
           "instructions": "The title says what the task is, in <the user's language>, in a few words, and is never the branch name. When the message names a GitHub issue number, start with it: #<issue number> <short task>. Otherwise the short task alone. Example: #31 <a short task in the user's language>."
         },
         "branchName": {
           "instructions": "<prefix>_<task>, where <task> is a short English name of the task in lowercase letters, digits and hyphens. Example: <prefix>_fix-login-button."
         },
         "commitMessage": {
           "instructions": "English. One short line in the imperative saying what changed. Add a body only when the reason is not obvious."
         },
         "pullRequest": {
           "instructions": "Title in <the user's language>, saying what changed. Body in plain <the user's language>: what changed and how it was checked."
         }
       }
     }
     ```
     `setup` is always there: a project with nothing to install gets `"exit 0"`. Without it Paseo keeps asking the user to set up worktree scripts. Several `setup` commands go in an array (`["npm ci", "dotnet tool restore"]`), never joined with `&&` (Windows PowerShell refuses it) or by line breaks (a failed first command is hidden). A failed setup is recorded in `~/.paseo/daemon.log`.
     `setup` and `metadataGeneration` take effect for workspaces made after the merge (Paseo reads them from the base branch's committed file). `teardown` is read from the worktree's own `paseo.json` when it is archived, so a worktree made before the merge has none (section 3, by hand). The teardown line is written so that it runs the same in Windows PowerShell, where Paseo runs these commands on Windows, and in bash.
   - **`.worktreeinclude`** at the repo root, gitignore syntax, listing `.env*` and `.claude/settings.local.json` plus other gitignored local files the project needs. It copies only gitignored files that exist in the main checkout, and only after the main checkout has the file.
   - **Cleanup hooks:** if the repo has its own worktree-cleanup hook, make it skip `${PASEO_HOME:-~/.paseo}/worktrees`. Paseo removes those on archive.
8. Merge the PR when its checks pass, then fast-forward the main checkout (`git pull --ff-only`) and archive the setup workspace (section 3).

**A `paseo.json` without `worktree.setup` or `worktree.teardown`** (global CLAUDE.md says when to look). The coordinator fills in only what is missing, as in step 7, with one small PR of its own (task `paseo-setup`), and changes no value that is there. Read the install command from the project (lockfile, CI) and do not ask; ask only when it cannot be read. Tell the user in one line. Worktrees that exist already get no teardown from it (section 3, by hand).

Nothing here goes into the assistant's memory: the prefix and the rules are in the project's CLAUDE.md and `paseo.json`, and the backup folder is in the repository's git config.

## 2. Hand out a task

To an agent on another computer (Paseo's connected hosts, `serverId`): read `references/several-computers.md` first. It covers registering, handing out, permission prompts and archiving there.

1. Make sure there is an issue or task record in the project's format.
2. Update the coordinator's checkout only with a fast-forward pull, and only if it is clean.
3. Create the workspace:
   - `mcp__paseo__create_workspace`
   - `isolation: "worktree"`, `mode: "branch-off"`
   - `baseBranch`: `"origin/<base branch>"` (Names)
   - `branchName` and `worktreeSlug`: `<prefix>_<task>` (Names)
   - `title`: `#<issue> <short task>` in the user's language (Names), the same text as the agent's title in step 5
   - `path`: the main checkout
   - `background: true`, which hides it and cannot be changed later. `false` only when the user has to work or look in that tab themself, or has asked to see it (for a hidden one, step 6)
4. Check that `.worktreeinclude` copied the gitignored files into the worktree. Copy any that are missing from the main checkout by hand. Never copy secrets you have not been asked to copy.
5. Look at this computer's limit of running agents (`references/several-computers.md`, section 2), then create the agent with `mcp__paseo__create_agent`:
   - `workspaceId` from step 3
   - `background: false`, in a hidden workspace too: Paseo leaves a hidden agent out of its workspace's status, and the plugin may then never archive that workspace (section 3, step 4)
   - **The model setting that fits the task.** Call `mcp__paseo__list_profiles` and read each profile's `notes`. Pick the one whose notes fit this task (for example a hard task, an everyday task, image work) and copy it: `provider: "<provider>/<model>"`, `settings.modeId`, `settings.thinkingOptionId`, and, when the profile has them, `systemPrompt` as `settings.systemPrompt` and `options` as `settings.features`. When no profile fits, use the one for everyday work. When there are no profiles, use `claude/<model>` with the current default model from `mcp__paseo__list_models` and the `settings.modeId` that matches the user's usual mode.
   - `title` from the naming table
   - a self-contained brief: the issue number, "work in place, no new worktree, don't touch the main checkout", for a hidden workspace "nobody sees this tab: never ask the user here (no AskUserQuestion); end your turn with the question, or with what the user has to do, and the coordinator gets it answered; do this before you merge or turn on auto-merge, because a merged task may be archived at once", the files and rules that matter, how to verify (only the checks that cover the changed files; the full set runs once, in CI, as global CLAUDE.md "Checks and merging" says), PR and merge rules (merge only when every check on the latest commit passes; wait for CI with auto-merge or `gh pr checks <n> --watch`, never by ending the turn), what to update in the issue, and "reply at the end in the user's language, short".
6. Tell the user the task's title and its model setting, and later its pull request; name a tab only when it is a visible one. Stay subscribed (Notes). When the agent's turn ends with a question or something the user has to do, bring it to the user and pass the answer on with `send_agent_prompt`; a permission prompt likewise, with `respond_to_permission`. A user who wants to look at the work, such as its Changes panel, turns on "Show background" (백그라운드 표시) in the sidebar's "Display preferences" (표시 설정).

Independent tasks can run in parallel. Before handing out two tasks that may claim the same sequential numbers or the same files, assign them up front. Examples: ADR numbers, migration numbers, error codes, local ports.

## 3. When a task agent finishes

1. Verify; don't relay. Check that the PR merged, that every check on its final commit passed (`gh pr view <n> --json statusCheckRollup`), and that the deploy or health check succeeded where relevant. Read the results; do not run the tests again yourself unless the repository has no CI and the agent did not report its own run. If the agent's last reply says it is waiting for CI, it is not finished: send it a message to wait with `gh pr checks <n> --watch` and merge.
2. Report to the user in plain words: what changed, what they should check, and anything the agent chose for them.
3. **Archive, with the backup.** Archiving deletes the worktree for good, gitignored files included. A user lost renders, reference images, and an uploaded drawing this way, so the backup runs as Paseo's teardown and cannot be skipped. If the user said they want to look at the work first (section 2, step 6), wait for their word, with the merge too: after it the plugin may archive at once (step 4). A workspace on another computer: `references/several-computers.md`, section 5.
   1. See what will be copied: `node "$HOME/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs" --worktree <worktree> --list`. If it says no backup folder is set on this PC, ask the user and set it (section 1, step 3).
   2. Archive the workspace (`mcp__paseo__archive_workspace`, without `force`). Paseo looks first: when an agent is running there or `git status` shows anything, it answers "Archive blocked" and changes nothing. When only untracked files are in the way, run the script with `--clear`, which deletes them after they arrived in the backup, and archive again. Changed tracked files are the user's to decide.
   3. Read the answer:
      - `removedDirectory: true`: done. The local branch stays; Paseo never deletes it.
      - `removedDirectory: false`: the tab is gone, the folder and everything in it is still there, and `directoryLeftBehind.reason` says why, with what the script wrote when the teardown failed. Fix that.
   4. For a worktree that was left, check it against the backup: `node "$HOME/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs" --worktree <worktree> --verify`. It copies nothing.
      - Exit 0: every untracked and ignored file outside the rebuildable folders is in the backup with the same size, and there is no tracked change or unpushed commit. From the main checkout: `git worktree remove --force <worktree>`, `git worktree prune`, and `git branch -d <branch>` (never `-D`: an unmerged branch is refused, and then you tell the user).
      - Exit 1 or 2: a file is not in the backup. Run the script without `--verify` to copy it, then verify again.
      - Exit 3: it lists changed tracked files or commits no remote holds. The backup does not cover these. Never remove this worktree; tell the user what is there and let them decide.
      - Exit 4 (every mode of the script ends with it, the teardown too): a secret file is only in this worktree, or differs from the main checkout's. Tell the user the file's name and ask what should happen to it. Never copy it for them and never open it.
   5. Tell the user what was copied and where, and what was left and why. Say so when there was nothing to copy.

   **By hand**, only when no teardown will run: the worktree's `paseo.json` has none (a project not set up this way, or a worktree older than the setup), or Paseo made the worktree from a fork's pull request. Paseo then deletes the ignored files without a word. Run the script with `--clear` before archiving, and archive only when it exits 0.
4. **When the workspace is already gone.** The plugin `accountswitch-archive-merged` archives a task's workspace by itself, without `force`, once its PR is merged, its `paseo.json` runs the backup, no agent is running there, and nothing is uncommitted or unpushed. It leaves every other workspace to you, also one whose PR merged while Paseo was closed. Steps 1 and 2 stay yours, and then:
   - Find the backup, `<backup folder>/<task branch>/<YYYY-MM-DD>/`, and tell the user what is in it.
   - In the main checkout, after the fast-forward pull: `git branch -d <branch>`, never `-D`.
   - Compare `git worktree list` with `list_workspaces`, called with the project's `projectId`, `includeBackground: true` and `limit: 100`. Otherwise hidden workspaces or those past the limit are missing, and a task still at work looks like a folder that stayed behind. When it answers `hasMore: true`, remove nothing.
     - A worktree without a workspace is a folder that stayed behind. When a backup fails the tab goes and the folder stays, and only a Paseo notification says so. Go on with step 3.4.
     - A task workspace whose PR is merged (`gh pr list --state merged --head <branch>`) was left to you, unless the user wants to look at it first or restored it. Nobody else sees a hidden one. Go on with step 3.

   No tab lives on through several PRs: its PR merges and it goes. The next piece of work is a new task (section 2).

What the script does (`scripts/worktree-backup.mjs`, Node and git only):
- It copies the worktree's untracked and ignored files to `<backup folder>/<task branch>/<YYYY-MM-DD>/`, keeping relative paths, and checks that every file arrived with the same size.
- It leaves out folders that an install or a build makes again, at any depth: `node_modules`, `.venv`, `venv`, `__pycache__`, `dist`, `build`, `release`, `.build`, `.next`, `.turbo`, `.cache`, `target`, `.pytest_cache`, `.node-build`, `.node-data`. It also leaves out the gitignored files that `.worktreeinclude` copied in; the main checkout still has them.
- Secret files, which are everything below a `secrets` folder and every `.env*` file, are never copied, because a backup folder may be shared. It prints only their names. When the main checkout has the same content, nothing is lost and it goes on; otherwise it copies the rest, deletes nothing and exits 4, so Paseo keeps the worktree.
- It never overwrites: a file already there with other content sends the run to `<YYYY-MM-DD>-2`.
- It exits non-zero when a copy fails, a size differs, or there are files to copy and no backup folder is set. Paseo then keeps the worktree, untouched.
- Run as Paseo's teardown, after every file arrived, it compares each untracked, not ignored file with its copy by content and then deletes them, so Paseo finds a clean worktree. It deletes nothing when one differs, when a copy failed, or when a tracked file is changed or staged. Ignored files are left for Paseo. `--keep` turns this off; `--clear` turns it on in a run by hand.

What Paseo 0.22.4 does on archive without `force` (measured on Windows, 2026-12-26): it checks first, and only then runs the teardown and removes the worktree.

| Worktree holds | Archived |
|---|---|
| nothing, or only ignored files | yes. Without a teardown the ignored files are lost |
| untracked or changed tracked files | no, "Archive blocked" |
| a running agent | no, "Archive blocked" |
| commits not pushed | yes; the local branch keeps them |

`force: true` (MCP) or `--force` (`paseo workspace archive`) removes a worktree with changes, but still keeps it when the teardown fails. It is not used here: it would delete changed tracked files, which no backup holds.

Limits of Paseo's teardown:
- All teardown commands share `teardownTimeoutMs` (one minute when it is not set). Raise it in `paseo.json` for a project with heavy outputs or a slow network share.
- A failed or timed-out teardown is not shown as an error: the workspace is archived either way, and only the answer above, the folder still on disk, and Paseo's `daemon.log` tell (0.22.4).
- Paseo's source (0.18.1) says the app stops waiting for the archive answer after 60 seconds. A longer teardown still runs to its end (the CLI waited 78 seconds for one), but the app may show the archive as failed.
- The teardown ran for archives made through the MCP tool and the `paseo` CLI. The app's own archive button was not part of the test.

## Notes

- **Who gets notified** is a subscription. `create_agent` subscribes you to the agent it makes; keep that for your own task agents, because you verify their work and Paseo sends the user no notification from them. `send_agent_prompt` never changes a subscription.
  A new coordinator conversation takes over the project's tasks that an earlier one handed out: find their agents with `list_agents` (`includeBackground: true`, `limit: 100`) and `subscribe_agent` to them. Their permission prompts only the user can answer (section 2, step 6, says how to get there).
  For another project's coordinator or any other agent that is not your task's: only send, never `subscribe_agent`, and create with `detached: true` (it then does not subscribe). Otherwise Paseo reports every later finish and question from that tab, and you cannot answer those: it refuses `respond_to_permission` for agents that are not your descendants. `unsubscribe_agent` ends one that exists.
  The receiver replies only if the sender asked for a reply, with its own `send_agent_prompt`.
- The coordinator's branch is the base branch work starts from. In the integration flow that is not the production branch: production-only hotfixes get their own workspace branched from the production branch. In the direct flow every task, a hotfix included, starts from the default branch.
- Paseo tab names are Paseo's own: `/rename` does not change them. Use `mcp__paseo__update_agent` with `name`.
- Paseo's browser (`mcp__paseo__browser_*`) is the fallback browser of the global rules (Browser). Known limits: a page a site opens with `window.open` (a sign-in popup) does not show, so open its address in the tab; downloads go only to the user's 다운로드 folder; confirm and prompt dialogs are dismissed; an upload must lie inside the workspace; it lives in the Paseo desktop app. Not known: signing in with Google, passkeys, extensions, and whether a sign-in survives across workspaces or a restart.
- Idle long-lived role tabs (FRONT, BACK, and so on) are not needed in this workflow. Close them once they have no open PR or worktree.
