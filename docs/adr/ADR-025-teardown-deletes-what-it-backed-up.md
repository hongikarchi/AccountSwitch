# ADR-025 The teardown deletes the untracked files it has backed up

Status: accepted, 2026-12-10 (#124, SPEC 3.11). Amends ADR-014 ("It never deletes or overwrites").

## Context

Paseo 0.20 left worktrees on disk after the teardown backup had copied their files (#124). Measured on Windows with Paseo 0.20.3 (2026-12-10), in a scratch repository under the temp folder, registered as a throwaway Paseo project and deleted afterwards, archiving through the MCP tool and the CLI:

| Worktree holds | Teardown ran | Removed | Answer |
|---|---|---|---|
| nothing | yes | yes | `removedDirectory: true` |
| only ignored files (`node_modules/`) | yes | yes | `removedDirectory: true` |
| untracked files (`shots/`) | yes, and copied them | no | `removedDirectory: false`, `directoryLeftBehind.reason` "The worktree has uncommitted changes." |
| a changed tracked file | yes | no | the same reason |
| a staged new file | yes | no | the same reason |
| a commit not pushed | yes | yes | `removedDirectory: true`; the local branch keeps the commit |
| untracked files, `force: true` | yes | yes | `removedDirectory: true` |
| untracked files, `force: true`, teardown failing (no backup folder) | yes, exit 2 | no | `removedDirectory: false`, no reason |

- Paseo checks the worktree after the teardown, so files the teardown deletes no longer count.
- Paseo never deletes the local branch.
- The CLI (`paseo workspace archive`, exit 0) and MCP (`archive_workspace`) have a force switch (`--force`, `force`). Paseo's docs (`worktrees.md`) mention neither the check nor the switch.

After the change below, the same scratch project, archiving without force:
- untracked files only: removed, with the files in the backup;
- untracked files and a changed tracked file: kept, with everything in it;
- untracked files and no backup folder: kept, untouched.

## Decision

- **The teardown deletes what it has backed up and checked.** When it runs as Paseo's teardown (`PASEO_WORKTREE_PATH` is set, which Paseo sets for teardowns and not for agents) or with `--clear`, and every file arrived, it deletes the untracked, not ignored files of that run, so Paseo sees a clean worktree.
- **Safety rules:**
  - All or nothing. Before deleting, every file is compared with its copy by content (sha256), not only by size. One that differs, or any failed copy, deletes nothing and exits 1.
  - Only what holds Paseo back. Ignored files are left; Paseo removes them with the worktree after a successful teardown. Rebuildable folders and files `.worktreeinclude` copied in are never deleted by the script.
  - Nothing when a tracked file is changed or staged. The worktree stays anyway, so deleting would gain nothing and would scatter what the user has to look at.
  - `--keep` turns the deletion off.
- **`--verify` checks a leftover worktree.** It copies nothing. It checks that every file is in one of the branch's dated backup folders with the same size (any date, since a run may have gone to `<date>-2` or another day). It exits 3 when tracked changes or commits no remote holds are there. The skill removes a leftover worktree (`git worktree remove --force`, `git worktree prune`, `git branch -d`) only after exit 0.
- **No `force` in the skill.** It would delete changed tracked files, which no backup holds.

Why in the teardown and not only in the skill:
- When the user archives with the app's button, no skill step runs, only the teardown. So only the teardown can make that path remove the folder. Whether the button can force was not tested.
- Code enforces the safety rules. A step in a skill can be skipped.

## Consequences

- Other projects call the installed script. They get the deletion only after a release and AI 작업 설정 applied again. Until then their leftover worktrees are handled by the skill's `--verify` step.
- An untracked file in a rebuildable folder that is not ignored (a `dist/` missing from `.gitignore`) still holds Paseo back. `--verify` passes for it, and the skill removes the worktree by hand.
- A file locked by another program cannot be deleted. The worktree stays, and the skill's `--verify` step removes it later.
