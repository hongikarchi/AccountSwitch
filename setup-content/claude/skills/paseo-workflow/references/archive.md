# Archiving: what the backup does, and what to do when it stops

For `SKILL.md` section 3, when an answer there is not the usual one.

## A worktree that was left

The tab is gone and the folder is still there. Check it against the backup; this copies nothing:

`node "$HOME/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs" --worktree <worktree> --verify`

| Exit | It means | Do |
|---|---|---|
| 0 | every untracked and ignored file outside the rebuildable folders is in the backup with the same size, and there is no tracked change or unpushed commit | from the main checkout: `git worktree remove --force <worktree>`, `git worktree prune`, `git branch -d <branch>` (never `-D`: an unmerged branch is refused, and then you tell the user) |
| 1 or 2 | a file is not in the backup | run the script without `--verify` to copy it, then verify again |
| 3 | changed tracked files, or commits no remote holds; it lists them. The backup does not cover these | never remove this worktree: tell the user what is there and let them decide |
| 4 | a secret file is only in this worktree, or differs from the main checkout's. Every mode of the script ends with it, the teardown too | tell the user the file's name and ask what should happen to it. Never copy it for them and never open it |

## By hand

Only when no teardown will run: the worktree's `paseo.json` has none (a project not set up this way, or a worktree older than the setup), or Paseo made the worktree from a fork's pull request. Paseo then deletes the ignored files without a word. Run the script with `--clear` before archiving, and archive only when it exits 0.

## What the script does

`scripts/worktree-backup.mjs`, Node and git only.

- It copies the worktree's untracked and ignored files to `<backup folder>/<task branch>/<YYYY-MM-DD>/`, keeping relative paths, and checks that every file arrived with the same size.
- It leaves out folders that an install or a build makes again, at any depth: `node_modules`, `.venv`, `venv`, `__pycache__`, `dist`, `build`, `release`, `.build`, `.next`, `.turbo`, `.cache`, `target`, `.pytest_cache`, `.node-build`, `.node-data`. It also leaves out the gitignored files that `.worktreeinclude` copied in; the main checkout still has them.
- Secret files, which are everything below a `secrets` folder and every `.env*` file, are never copied, because a backup folder may be shared. It prints only their names. When the main checkout has the same content, nothing is lost and it goes on; otherwise it copies the rest, deletes nothing and exits 4, so Paseo keeps the worktree.
- It never overwrites: a file already there with other content sends the run to `<YYYY-MM-DD>-2`.
- It exits non-zero when a copy fails, a size differs, or there are files to copy and no backup folder is set. Paseo then keeps the worktree, untouched.
- Run as Paseo's teardown, after every file arrived, it compares each untracked, not ignored file with its copy by content and then deletes them, so Paseo finds a clean worktree. It deletes nothing when one differs, when a copy failed, or when a tracked file is changed or staged. Ignored files are left for Paseo. `--keep` turns this off; `--clear` turns it on in a run by hand.

## What Paseo does

On archive without `force` it checks first, and only then runs the teardown and removes the worktree (Paseo 0.22.4 on Windows, 2026-12-26):

| Worktree holds | Archived |
|---|---|
| nothing, or only ignored files | yes. Without a teardown the ignored files are lost |
| untracked or changed tracked files | no, "Archive blocked" |
| a running agent | no, "Archive blocked" |
| commits not pushed | yes; the local branch keeps them |

`force: true` (MCP) or `--force` (`paseo workspace archive`) removes a worktree with changes, but still keeps it when the teardown fails. It is not used here: it would delete changed tracked files, which no backup holds.

Limits of the teardown:
- All teardown commands share `teardownTimeoutMs` (one minute when it is not set). Raise it in `paseo.json` for a project with heavy outputs or a slow network share.
- A failed or timed-out teardown is not shown as an error: the workspace is archived either way, and only the answer of `archive_workspace`, the folder still on disk, and Paseo's `daemon.log` tell (0.22.4).
- Paseo's source (0.18.1) says the app stops waiting for the answer after 60 seconds. A longer teardown still runs to its end (the CLI waited 78 seconds for one), but the app may show the archive as failed.
- The teardown ran for archives made through the MCP tool and the `paseo` CLI. The app's own archive button was not part of the test.
