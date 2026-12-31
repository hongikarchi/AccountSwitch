# ADR-054 After an install run the engine gives its memory back

Status: superseded by ADR-064, 2026-12-31: it was for the Node engine, which is gone. Was accepted on 2026-12-28 (#435, SPEC 3.4). Adds to ADR-053: that one is about checks, this one about install runs.

## Context

One press of 설치 for the AI work settings more than doubled the engine's memory until the app ended, also when nothing was left to do. Three things made it up, measured one by one:

- **Garbage that nobody collects.** The run reads every shipped file and its copies on the computer. V8 grows its space for new objects from 1 to 16 MB for that. V8 collects when a program asks for memory, and after the run the engine hardly does.
- **The content of `setup-content/`**, about 6 MB of text, kept in a variable for the next use.
- **Freed file buffers** that the C library of macOS keeps for itself.

## Decision

- **One collection when a run ends**, of V8's kind `last-resort`. It is the one that also shrinks the space for new objects and returns the emptied pages. It takes 10 to 20 ms, once per run.
- **The content is read anew at each use.** Without this the collection cannot free it.
- **The run stays in the engine**, with its lock, cancelling, progress, log, backups and marker as they were.

## What it gives

macOS on Apple silicon, the packaged engine with a scratch home, physical footprint in MB: the middle of the engines, lowest and highest in brackets. Not measured on Windows.

| | Before | After |
|---|---|---|
| 12 s after the start | 23.3 (23.2-23.4) | 22.9 (22.8-23.1) |
| 45 s after a run with nothing to do (3 engines each) | 61.0 (58.5-61.6) | 32.5 (32.5-33.8) |
| of that, V8 | 32.9 | 10.8 |
| 10 s after a run that writes everything (2 engines each) | 54.3 and 57.7 | 32.0 and 32.1 |
| At the top during a run that writes everything | 59.4 and 61.0 | 88.9 and 89.0 |

- **What stays, about 10 MB,** is the third item above, and the tables of the system for it. A second and a third run left 3 MB more, not 10 each.
- **The top is higher for a moment**, because a run that writes reads the content three times.

## Rejected

- **Only reading the content anew.** Nothing changed (55 to 57 MB): what nobody collects stays, held or not.
- **A plain collection**, as `gc()` does it. It left 53 to 56 MB: the pages stay with V8. ADR-053 found the same for checks.
- **A small limit for the space for new objects** (`--max-semi-space-size=1`). It left 37 to 40 MB, and would hold for all the engine does.
- **Reading each file once instead of twice.** 2 MB less, for another way to tell whether a skill is up to date.
- **The run in a process of its own**, as a check has. It would give back the last 10 MB too, but the lock of SPEC 3.7, cancelling and the progress would have to cross to it.
