# ADR-062 The installs of the setup in the Rust engine, first behind the tests

Status: accepted, 2026-12-31 (#443, part of #389). Builds on ADR-061. Until the last part of it is there, installing, updating and the two switches stay with Node as ADR-059 has them.

## Context

After the checks (ADR-061) the installs move to Rust: the run with its items, two dozen kinds of steps, and the switches. That is too much for one pull request, and half of it is of no use to anyone: a run that can only do some items would have to hand the others to Node, with two writers of `setup-state.json` and two runs to cancel.

## Decision

- **Everything goes over at once, at the end.** `POST /run`, `/run/skip`, `/run/retry`, `/cancel` and both `PUT` are asked of Node until every kind of step is in Rust, and then of Rust in one pull request. `setup-state.json` keeps one writer the whole time.
- **Until then only tests reach the new code.** `setup::answer` asks `install::answer` first when the engine is built with `stand-ins` and the test says `installsHere`. The product has neither, so `mod install` may hold what nothing calls yet (`allow(dead_code)`, which goes with the switch-over).
- **The rules and texts stay those of `src/core/setup/`.** As long as both engines are there, a change of an install is made in both.

### The parts

| File in `src/engine/src/setup/` | What it is |
|---|---|
| `install/run.rs` | one run: the order, waiting for the user, skip, retry, cancel, quit, the marker, the state file, the log |
| `install/step.rs` | `Context`, which every step gets, `Outcome`, what a step gives back, and `run`, which knows the file of each kind |
| `install/files.rs`, `backups.rs`, `content.rs` | every write to a file, the backups of SPEC 3.11, and `setup-content/` |
| `downloads.rs`, `latest.rs` | downloads through the host list, and the newest version of a publisher |
| one file for each kind of step | `fn(&Context, step: &Value) -> Result<Outcome, Stop>`; without `step` where the item says it all |

A kind that is not there yet gives `not_yet()`. Its tests are named in a list of `tests/helpers/engine/rust-not-yet/`, one list for each group of kinds that is written on its own, so two that are written at the same time share no file.

- **A step ends in one of two ways.** `Outcome`: it did what it could, and a check says whether the item is there. `Stop`: the item ends here, or, with `fallback`, the next step may try. Node throws the second; here it is the error of a `Result`, so no step can forget it.
- **A thread for each run**, and one more that sleeps until the current command may be killed. `cancel` ends downloads and the wait for the lock at once; `kill` ends the command later (SPEC 3.4).
- **A run writes its progress, the log and the files while it holds its progress**, so what the page, the log and `setup-state.json` say has one order.

### Downloads

`https::save_once` writes the answer of one GET to a file as it comes. It shares everything with `https::ask`, and takes the place of `ask_once` (ADR-061): a redirect is the answer, `downloads.rs` looks at the host list and asks again. How a login is sent has not changed, and `ask` has kept its tests. A question that nobody answers cannot be broken off, so it is asked in a thread that a cancel leaves behind; it ends with its time limit.

### What the app ships

`setup-content/` is in the engine's file as it is (3.8 MB), put there by `build.rs` as the page is. The program reads it from there, and Windows and macOS load only the pages that are read. Packed it would take 1.2 MB, and reading one file of it a copy of the whole in memory; the download is packed anyway.

### The same cases for both engines

`runnerOn` of `tests/helpers/engine/runs.mjs` gives a test the runner of the engine under test, on the pretend computer that the test made. With Rust it starts an engine that asks the test's process for whatever a run looks at, starts or writes, tells it each change of the run, and downloads from a stand-in for the publishers. So a test sees what has happened up to now, as with Node. A test that asks the engine to stop waits for it: a Rust engine stops a run only when it ends itself.

## Rejected

- **Each kind of step goes to Rust as soon as it is ported.** Two engines would write one state file, and a cancel would have to reach whichever of them is at work.
- **A trait for the steps.** They share the context and nothing else; one `match` shows which file does what.
