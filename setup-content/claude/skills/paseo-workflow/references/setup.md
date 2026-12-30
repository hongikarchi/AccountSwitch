# Setting up a project (once per repository)

Do the whole setup in one go. "Names" is the section of `SKILL.md`, which also says when this runs.

1. **Read** the project's CLAUDE.md, default branch (`gh repo view --json defaultBranchRef`), install command (lockfile and package manager, plus tool restores such as `dotnet tool restore`), CI, and any worktree-cleanup hooks.
2. **Ask**, in one batch of choice questions (AskUserQuestion), only what the project's CLAUDE.md does not already record:
   - **Branch prefix.** Offer the repository's name first, as the recommendation (Names says how to write it). When the project is shared with other people (the repository belongs to an organization, or the user says so), also offer the firm's name: the organization's name, or the one the user has given. The user can type another. Lowercase letters, digits, and hyphens, starting with a letter or digit. It is asked once: it goes into the project's CLAUDE.md and `paseo.json` (step 7).
   - **Flow** (Names). Ask in the user's language, with the direct flow first and recommended. In Korean: "작업을 main에 어떻게 합칠까요?" with the options "바로 main (추천)": "작업마다 main으로 바로 합쳐요. 혼자나 한 팀이 하는 일, 빨리 돌아가야 하는 일에 맞아요." and "develop 거치기": "작업을 `<접두어>_develop`에 모았다가 main으로 보내요. main을 다른 곳과 함께 쓰거나, main에 합치면 바로 공개·배포되거나, 여러 변경을 모아 한 번에 내보낼 때 맞아요." Use the real default branch's name in place of main.
   - **Work tracking.** Whether tasks are tracked in GitHub issues (recommended when the repository is on GitHub).
   - **Backup folder.** Suggest `<Desktop>\<repo name>-backup`; the user can type another. It holds outputs git does not keep: renders, reference images, drawings such as DWG, uploads. It can be on a network share. Archiving a workspace deletes these files (`SKILL.md` section 3).
3. **Backup folder on this PC.** It is a per-PC value, so it is not committed: `git config paseo-workflow.backupDir "<folder>"` in the main checkout. `%USERPROFILE%` and a leading `~` are expanded when it is used. Every worktree of the repository reads it.
4. **Branches on GitHub.**
   - **Integration branch, integration flow only.** If `git ls-remote --heads origin <prefix>_develop` prints nothing, create it from the default branch and push it: `git fetch origin`, then `git push origin origin/<default>:refs/heads/<prefix>_develop`. The direct flow creates no branch.
   - **Merged branches go by themselves:** `gh repo edit --delete-branch-on-merge`. In the integration flow only when `<prefix>_develop` is protected against deletion, because GitHub would delete it too when its own PR merges. It is protected when `gh api repos/{owner}/{repo}/branches/<prefix>_develop/protection --jq .allow_deletions.enabled` prints `false`, or `gh api repos/{owner}/{repo}/rules/branches/<prefix>_develop --jq '.[].type'` lists `deletion`. Otherwise leave the setting as it is.
5. **Main checkout.** If `git status --porcelain` is empty, `git fetch` and `git switch <base branch>` (it tracks the remote branch). If it is not clean, do not switch; tell the user which files are in the way. Set the coordinator's workspace title and tab title (Names).
6. **Plugins.** `.worktreeinclude` is read by Paseo's built-in `worktree-include` plugin, which runs only when Paseo's "Enable plugins" switch is on. Check with `paseo daemon config get pluginsEnabled` (`"value": true`). If it is off, tell the user; AccountSwitch's AI 작업 설정 turns it on. The same press installs the plugin `accountswitch-archive-merged`, which archives merged task workspaces (`SKILL.md` section 3, step 4).
7. **One small PR from a worktree** (`SKILL.md` section 2, steps 3 and 5, task `paseo-setup`), targeting the base branch, with:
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
     `setup` and `metadataGeneration` take effect for workspaces made after the merge (Paseo reads them from the base branch's committed file). `teardown` is read from the worktree's own `paseo.json` when it is archived, so a worktree made before the merge has none (`archive.md`, By hand). The teardown line is written so that it runs the same in Windows PowerShell, where Paseo runs these commands on Windows, and in bash.
   - **`.worktreeinclude`** at the repo root, gitignore syntax, listing `.env*` and `.claude/settings.local.json` plus other gitignored local files the project needs. It copies only gitignored files that exist in the main checkout, and only after the main checkout has the file.
   - **Cleanup hooks:** if the repo has its own worktree-cleanup hook, make it skip `${PASEO_HOME:-~/.paseo}/worktrees`. Paseo removes those on archive.
8. Merge the PR when its checks pass, then fast-forward the main checkout (`git pull --ff-only`) and archive the setup workspace (`SKILL.md` section 3).

## A `paseo.json` without `worktree.setup` or `worktree.teardown`

The coordinator fills in only what is missing, as in step 7, with one small PR of its own (task `paseo-setup`), and changes no value that is there. Read the install command from the project (lockfile, CI) and do not ask; ask only when it cannot be read. Tell the user in one line. Worktrees that exist already get no teardown from it (`archive.md`, By hand).

Nothing here goes into the assistant's memory: the prefix and the rules are in the project's CLAUDE.md and `paseo.json`, and the backup folder is in the repository's git config.
