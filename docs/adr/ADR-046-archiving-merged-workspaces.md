# ADR-046 A plugin of ours archives merged task workspaces

Status: accepted, 2026-12-26 (#375, SPEC 3.11). Builds on the teardown backup of ADR-014 and ADR-025.

## Context

A task's workspace stays in Paseo after its pull request is merged until a coordinator archives it, and merged tabs pile up. The user asked for this to happen by itself, on the condition that no automatic archive ever loses a file git does not keep.

Paseo has a switch for it, `daemon.autoArchiveAfterMerge`. It was tried with Paseo 0.22.4 on Windows and macOS, on a second daemon with invented repositories. It waits for a running agent, for uncommitted files and for unpushed commits. But it does not look at ignored files: a worktree whose own `paseo.json` has no teardown was deleted with them, and nothing said so. Every worktree made before its project was set up is such a one. The switch is for the whole computer; no project can be left out.

## Decision

- **Our plugin archives, and Paseo's switch stays unset.** The plugin asks Paseo for an ordinary archive when the conditions in SPEC 3.11 hold. The backup is still the teardown's work, so an archive by hand and one by the plugin are the same.
- **It fails safe.** Not known to be safe counts as no. While the plugin is off, missing or has crashed, nothing is archived and nothing is lost; the coordinator archives by hand, as before.
- **It is never a required plugin.** Paseo refuses to start without one, and tidying up is not worth that.
- **It comes with AI 작업 설정**, by the user's press, and the row says beforehand what it does.

## What it does not protect against

- **A teardown that names `worktree-backup` but does not run it**, or hides its failure. The plugin reads the line, not what it does.
- **What the backup leaves out on purpose**: folders an install or a build makes again (the skill's section 3).
- **An archive by hand.** Paseo asks before it takes uncommitted files, and says nothing about ignored ones. A worktree without a teardown is still the coordinator's to back up first.
- **Someone turning Paseo's own switch on.** Then Paseo archives as described above, whatever the plugin thinks.
- **A plugin that stopped without anyone noticing.** Paseo does not start a crashed plugin again before its next start. Workspaces pile up again; that is the only sign, and hidden ones pile up where only the coordinator looks (the skill's section 3, step 4).

## Consequences

- A merge that happened while Paseo or the plugin was not running is not seen, so that workspace waits for the coordinator. The plugin starts to follow the workspaces with the first turn of any agent after Paseo starts, because Paseo gives its interface to a plugin only there.
- A branch that GitHub updated after the last local commit differs from the worktree, so its workspace waits too.
- Hidden (background) workspaces are followed too (#432). Paseo leaves them out of its lists unless asked, and asks GitHub for their pull requests only while something there is watched. So the plugin subscribes to one agent of each and uses nothing of what it hears. With the wider list alone, a merged hidden workspace stayed (tried like the switch above, on macOS).
- An agent that is itself created hidden does not count in its workspace's status, so Paseo reports no change there and the workspace may wait for the coordinator.
- It works with GitHub only: the pull request's last commit is read from `refs/pull/<n>/head`.
- It needs Paseo 0.22.0, where an ordinary archive started to refuse running agents and uncommitted files. An older Paseo does not start it.
- It reads one file Paseo keeps for itself, `paseo/worktree.json` in the worktree's git folder, to know a fork's worktree. If Paseo moves it, nothing is archived any more.

## Rejected

- **Paseo's switch with a plugin that objects.** It fails open: with the plugin off or crashed, Paseo goes on and the files are gone.
- **The same with a required plugin.** A broken plugin would then keep Paseo from starting.
- **Paseo's switch with a teardown in every project.** A worktree reads its own `paseo.json`, so those made before the change have none.
- **A teardown for the whole computer.** Paseo has no such setting.
- **A schedule or a tab that tidies up now and then.** It costs an agent's run each time and looks when nothing has happened.
