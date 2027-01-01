# ADR-053 A setup check runs in a process that ends with it

Status: superseded by ADR-061 and, with the engine it was for, ADR-064, 2026-12-31. Was accepted on 2026-12-27 (#420, SPEC 3.4). Amends ADR-001: checks no longer run in the engine, install runs still do. What an install run leaves in the engine: ADR-054.

## Context

The engine runs all day. Once the 설치 tab had been opened, which starts a check, it kept about 17 MB more until the app ended. Collecting the garbage by force did not give it back.

## Decision

- **The engine starts its own program again with `--setup-check`**, and that process runs the whole check. Nothing more is shipped or signed, and both sides are always of one version.
- **Lines of JSON over its input and output.** No port, so nothing new can be reached from outside, and no Node channel (`ipc`), so that an engine in another language can be on the other side: this is the seam at which the whole setup could later run in Node beside one (#389). Nothing is built for that now.
- **The process does everything a check does, reading the registry included.** Two things belong to the engine and come over the pipe: the PATH that was read, and the lock that keeps account switches away.
- **The PATH goes over as soon as it is read**, not with the answer. An install run may be going on, and an old PATH that arrives seconds later would undo the one it has just read.
- **Only the check gives the lock back, or its end.** The engine never takes it from a check that still runs: inside it `claude plugin list` runs, and Claude Code may write `~/.claude.json` then. A process that keeps the lock for 90 seconds is ended, so that a hanging check does not hold up an account switch for longer.
- **A closed input means stop**, as between the window program and the engine. It works for quitting and for an engine that is gone, and the process can end the commands it runs, which nobody else knows.
- **Install runs stay in the engine.** A run is followed, skipped, retried and cancelled while it goes on, writes `setup-state.json` and holds the marker for quitting. Moving that is the later step, not a small one.

## What it gives

Windows 11, the packaged engine before and after in the same rounds, private working set in MB: the middle of 6 engines each, lowest and highest in brackets. The computer was busy with other work.

| | Before | After |
|---|---|---|
| Page and HTTPS used, no check, 45 s later | 27.9 (27.7-28.2) | 28.0 (27.7-28.4) |
| The same with a check, 45 s after it | 44.7 (43.9-45.4) | 28.0 (27.4-29.0) |
| The same with a check, 300 s after it | 47.2 (46.1-48.4) | 28.9 (28.8-29.6) |
| Only a check, 45 s after it | 39.8 (39.3-40.0) | 21.9 (21.7-22.9) |
| At the top during a check, engine and check | 41.1 (23.9-44.7) | 62.5 (54.2-66.4) |

In a shorter trial two of three engines before the change fell back to 35 MB by themselves.

- **Time.** A check costs 0.1 to 0.2 s more of processor time (4 engines each, two checks per engine). The page's wait is that of the programs a check asks, 3 to 6 s and more on a busy computer, and varied too much from check to check to show the difference.
- **Quitting in the middle.** Before, an engine told to stop was still waiting for a hanging program after 8 s. Now it ends in about 2 s and the program with it.
- **An install run** of the AI work settings leaves about 8.5 MB in the engine (20.7 without, 29.2 after one, 29.5 after two; one engine each). That stays as it was.

## Rejected

- **Collecting the garbage in the engine.** Forced every 30 or 60 seconds, it did not give the check's memory back.
- **Finding what the check leaves and freeing it piece by piece.** Not tried. It is text and compiled code of many modules, and the end of a process frees all of it at once.
- **A worker thread.** Not measured. It stays inside the engine, so it is no seam for an engine in another language.
- **The engine reads the registry and hands the result over.** It would keep that part of the check in the engine.
