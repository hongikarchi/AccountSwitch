# ADR-062 The installs of the setup are in the Rust engine

Status: accepted, 2026-12-31 (#443, part of #389). Builds on ADR-061 and supersedes ADR-059: the Rust engine starts the Node engine for nothing any more. That one was then only the way back (ADR-060), and is gone since ADR-064.

## Context

After the checks (ADR-061) the installs moved to Rust: the run with its items, two dozen kinds of steps, and the switches. That was too much for one pull request, and half of it of no use to anyone: a run that can only do some items would have had to hand the others to Node, with two writers of `setup-state.json` and two runs to cancel.

## Decision

- **Everything went over at once, at the end.** `POST /run`, `/run/skip`, `/run/retry`, `/cancel` and both `PUT` were asked of Node until every kind of step was in Rust; until then only tests reached the new code. One pull request then gave all of them to `install::answer` and took out the process of ADR-059, on both sides.
- **The rules and texts stay those of `src/core/setup/`.** As long as both engines are there, a change of an install is made in both.

### What the process held

| What | Where it is now |
|---|---|
| the run that goes on, or how the last one ended | `install/mod.rs`, for as long as the engine runs |
| the last check | `asked_check.rs` |
| which installs were not confirmed (SPEC 3.4) | `install/run.rs` |
| the lock of SPEC 3.7 | nobody lends it any more: a step holds `login_lock` itself, for as long as its value lives, also when the step fails |
| PATH | the engine's own, which a check and an install set at once (SPEC 3.5) |

- **`setup-state.json` has one writer, the engine**, and in it one at a time: a check that is written down and a run both read the file, add their items and replace it, and hold one lock from the first to the last of that (`change_state` in `computer.rs`). So neither loses what the other wrote.
- **A fault in a step ends its item, not the engine.** The run catches it, and the user can try again or skip, as after any other failure.
- **When the engine is killed**, Windows ends the commands of a run with it (`start_ours`). On macOS the current one goes on until it is done, as with the Node engine: the process of ADR-059 saw its input close and ended them, and there is no such process any more. Nothing begins after it.

### The parts

| File in `src/engine/src/setup/` | What it is |
|---|---|
| `install/run.rs` | one run: the order, waiting for the user, skip, retry, cancel, quit, the marker, the state file, the log |
| `install/step.rs` | `Context`, which every step gets, `Outcome`, what a step gives back, and `run`, which knows the file of each kind |
| `install/files.rs`, `backups.rs`, `content.rs` | every write to a file, the backups of SPEC 3.11, and `setup-content/` |
| `downloads.rs`, `latest.rs` | downloads through the host list, and the newest version of a publisher |
| one file for each kind of step | `fn(&Context, step: &Value) -> Result<Outcome, Stop>`; without `step` where the item says it all |

- **A step ends in one of two ways.** `Outcome`: it did what it could, and a check says whether the item is there. `Stop`: the item ends here, or, with `fallback`, the next step may try. Node throws the second; here it is the error of a `Result`, so no step can forget it.
- **A thread for each run**, and one more that sleeps until the current command may be killed. `cancel` ends downloads and the wait for the lock at once; `kill` ends the command later (SPEC 3.4).
- **A run writes its progress, the log and the files while it holds its progress**, so what the page, the log and `setup-state.json` say has one order.

### Downloads

`https::save_once` writes the answer of one GET to a file as it comes. It shares everything with `https::ask`, and takes the place of `ask_once` (ADR-061): a redirect is the answer, `downloads.rs` looks at the host list and asks again. How a login is sent has not changed, and `ask` has kept its tests. A question that nobody answers cannot be broken off, so it is asked in a thread that a cancel leaves behind; it ends with its time limit.

### What the app ships

`setup-content/` is in the engine's file as it is (3.8 MB), put there by `build.rs` as the page is. The program reads it from there, and Windows and macOS load only the pages that are read. Packed it would take 1.2 MB, and reading one file of it a copy of the whole in memory; the download is packed anyway.

### The same cases for both engines

`runnerOn` of `tests/helpers/engine/runs.mjs` gives a test the runner of the engine under test, on the pretend computer that the test made; `setupOn` gives it with the check and the list of updates. With Rust it starts an engine that asks the test's process for whatever a run looks at, starts or writes, tells it each change of the run, and downloads from a stand-in for the publishers. So a test sees what has happened up to now, as with Node. A test that asks the engine to stop waits for it: a Rust engine stops a run only when it ends itself.

## Rejected

- **Each kind of step goes to Rust as soon as it is ported.** Two engines would write one state file, and a cancel would have to reach whichever of them is at work.
- **A trait for the steps.** They share the context and nothing else; one `match` shows which file does what.
