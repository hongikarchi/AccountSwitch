# ADR-014 Names are set per project, and the backup runs as Paseo's teardown

Status: accepted, 2026-12-09 (#75, SPEC 3.11). The naming table itself waits for the user's confirmation. Amended by ADR-017 (AI 작업 설정 saves no prefix), ADR-018 (a task workspace's title) and ADR-025 (the teardown deletes the untracked files it has backed up and checked, because Paseo 0.20 keeps a worktree with untracked files).

## Context

- Workspaces, branches and tabs were left with random names or with the first message as a title (user, 2026-12-09).
- One branch prefix per PC does not fit: a project shared with other people and a personal project need different ones (user, 2026-12-09).
- The backup before a workspace is archived was a step the coordinator did by hand, and a skipped step loses renders and uploads for good.

Measured on Windows with Paseo 0.18.1 (2026-12-09), in a scratch repository under the temp folder, registered as a throwaway Paseo project and deleted afterwards:

| Paseo feature | Result |
|---|---|
| `metadataGeneration.title` in `paseo.json` | Works. A workspace made together with its first message got the title `scratch_fix-login-button-color` within ten seconds, as the instruction asked. `_` survives in a title. |
| `metadataGeneration.branchName` | Works only for names of lowercase letters, digits, `-` and `/`. With `scratch-<task>` Paseo renamed the branch to `scratch-enlarge-install-screen-text`. With `scratch_<task>` it left the random branch: Paseo checks a generated name against `^[a-z0-9-/]+$` and drops one that fails, once, without retrying. |
| Worktree folder | Keeps the random name in both cases. |
| Tab (agent) title | Not covered. It stays the first message. |
| When | Only when the workspace is created together with its first message, which is what the app's new-workspace screen does. `paseo run --new-workspace worktree` creates the workspace first and names nothing (Paseo's source has a TODO for it). The test sent the app's request through Paseo's own client; the button itself was not pressed. |
| A branch name given by the caller (`--new-branch a_b`, `branchName`) | Kept as given, `_` included. A slug `a_b` becomes the folder `a-b`. |
| Host-wide `agents.metadataGeneration.instructions` | Not run, because it means changing the user's Paseo settings. In Paseo's source it is added to the same request, after the project's instructions, and the same name check applies. It cannot carry a per-project prefix. |
| `worktree.teardown` | Works. It runs on archive, in the worktree, through `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command` (Windows PowerShell), with `PASEO_SOURCE_CHECKOUT_PATH`, `PASEO_WORKTREE_PATH`, `PASEO_BRANCH_NAME`. It is read from the worktree's own `paseo.json`, uncommitted edits included. |
| A failing teardown (exit 3) | The workspace is archived, the worktree stays on disk, later commands do not run. The MCP tool answers `removedDirectory: false`; the CLI answers only `archived`. The reason is in `daemon.log`. |
| `teardownTimeoutMs` | Works. A limit of 5 s stopped a 20 s command and kept the worktree. A limit of 120 s let a 75 s teardown finish, and the CLI waited for it. |

The metadata model setting on this PC is Automatic (`agents.metadataGeneration` is not set).

## Decision

- **The prefix is chosen per project**, when the project is set up the Paseo way, and written in the project's `CLAUDE.md` and `paseo.json`. The prefix saved by AI 작업 설정 is the suggestion (SPEC 3.11).
- **One naming table**, in the `paseo-workflow` skill. The global rules and each project point to it.
- **`_` stays** in branch names (user, 2026-11-26). So Paseo names the workspace title, and the task agent still renames the branch and sets its tab title. The rule of #48 is kept and now says why. Switching to `<prefix>-<task>` or `<prefix>/<task>` would let Paseo name the branch too; that is the user's choice.
- **The backup is the project's `worktree.teardown`.** One script, `scripts/worktree-backup.mjs`, inside the `paseo-workflow` skill:
  - Other projects call it by its installed path, `~/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs`, in one line that reads the same in Windows PowerShell and in bash. No code is copied into a project.
  - This repository calls its own copy by a relative path, so it works before the next release puts the script on a PC.
  - It needs Node and git, which AccountSwitch installs.
- **The backup folder is a per-PC value in the repository's git config** (`git config paseo-workflow.backupDir`), not a committed path: it is read from every worktree, needs no extra file, and is never pushed. A project's `CLAUDE.md` names the usual folder only as `%USERPROFILE%\...`.
- **It fails closed.** Files to copy and no backup folder, a failed copy, or a size that differs: exit non-zero, and Paseo keeps the worktree. Nothing to copy: exit 0 without a backup folder, so finished worktrees do not pile up.
- **It never deletes or overwrites.** A file already in today's folder with other content sends the run to `<date>-2`. A copy goes under a temporary name first, so a stopped run leaves no half file under a real name.
- **The task agent's model comes from Paseo's agent profiles**, picked by their `notes`.

Dropped:

- An environment variable for the backup folder: one per PC, not per project.
- A file in the user's folder listing backup folders per project: a second place to keep in step with the repositories.
- A log file in the backup folder: the dated folders are the record, and `--list` shows what a run will copy.

## Consequences

- A worktree made before a project's teardown was merged has no teardown. The coordinator runs the script by hand before archiving it.
- On a PC whose installed `paseo-workflow` skill has no script (AI 작업 설정 not applied again after the release, or the skill kept as the user's own), another project's teardown fails and its worktrees stay on disk. Nothing is lost.
- On a PC where the backup folder is not set, a worktree with outputs stays on disk after archive until the folder is set and the script is run by hand.
- A teardown longer than a minute needs `teardownTimeoutMs`; Paseo's source says the app stops waiting for the answer after 60 seconds, so it may show such an archive as failed while the copy still finishes.
- With a 0.6 s limit and 1.8 GB to copy, Paseo reported the time-out and kept the worktree, but every file had arrived whole, so a copy cut off in the middle was not observed on the test PC. The half-file case is covered by a unit test.
