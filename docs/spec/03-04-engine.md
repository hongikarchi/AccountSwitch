### 3.4 Engine

The code that runs programs and finds them (PATH, the registry snapshot, Paseo's CLI, where Git, GitHub CLI, Node and Paseo install) is in `src/core/system/`, shared by setup, the launcher and the connections. It imports nothing from `src/core/setup/`, `src/core/accounts/` or `src/core/connections/` (#392).

New module `src/core/setup/` (manifest, checks, runner) and endpoints:

| Method, path | Does |
|---|---|
| `GET /api/v1/setup` | catalog, last check results, `setup-state.json`, whether a run is active |
| `POST /api/v1/setup/check` | run all checks (read only), return results. Body `{ "record": true }` also writes `setup-state.json`; the page sends it when the user picks 점검만 |
| `GET /api/v1/setup/updates` | the installed programs of the last check with a newer version (3.13) |
| `POST /api/v1/setup/run` `{ items: string[], mode: 'check' \| 'auto', replace?: string[], update?: boolean }` | start one run of the given items in catalog order; answers `{ run }`. `update` updates installed programs instead (3.13). 409 `SETUP_RUN_ACTIVE` if a run is active, 409 `UNSUPPORTED_PLATFORM` off Windows and macOS, 400 `INVALID_INPUT` for an empty list, an unknown id, a retired plugin cleanup combined with another item, or a `replace` id other than `shared-mcp`, `retired-mcp` or a window control item. `replace` says the user confirmed removing the connections of earlier versions (3.3) |
| `GET /api/v1/setup/run` | `{ run: RunProgress \| null }` (`src/core/setup/types.ts`): phase, and per item `pending`, `running`, `done`, `failed`, `skipped`, `needs-user`, with message, reason, found version, start and end time |
| `POST /api/v1/setup/run/skip` `{ item }` | mark a failed item skipped and continue; answers `{ run }`. 409 `SETUP_RUN_NOT_WAITING` unless the run waits on that item |
| `POST /api/v1/setup/run/retry` `{ item }` | run a failed item again and continue; answers `{ run }`. 409 `SETUP_RUN_NOT_WAITING` as above |
| `POST /api/v1/setup/cancel` | stop after the current command ends; kill it (its own process tree only) if it outlasts 30 s; a download stops at once. Answers `{ run }`; 409 `SETUP_RUN_NOT_ACTIVE` without an active run. Items not reached end `skipped` with reason `CANCELLED`; they are not written to `setup-state.json` |
| `GET /api/v1/setup/log` | `{ text }`: the end of today's log (64 KB at most), for 로그 보기 |

- One run at a time. Commands run with `shell: false` where possible, `windowsHide: true`, a timeout per item (default 15 min), output captured to `logs\setup-YYYY-MM-DD.log` in the data folder. Logs never contain tokens or environment dumps.
- A failed item stops the run (`failed`, phase `waiting`), and the page offers 다시 시도, 건너뛰기, 로그 보기. A run is active while its phase is `running` or `waiting`; `finished` and `cancelled` are not active.
- A `needs-user` item (Rhino missing, Rhino running) does not stop the run. An item that depends on an item left `needs-user`, `failed` or `skipped` ends `skipped` with a message naming what it waits for, and the rest continue. A dependency outside the run is checked instead: it must report installed or 버전 다름.
- Each item: check first (installed is `done` without running anything; a check that cannot answer is `failed` with reason `CHECK_FAILED`, since an unknown state must not install over a user's program), then the steps in order. After a step that ran, whatever its exit code, the item is checked again: installed means `done`. Exit 0 and "not detected" moves to the next step. A check that cannot answer (`timeout`, `error`) ends the item as `failed` with reason `CHECK_FAILED` and starts no fallback, since a second installer on top of an unknown state is what this rule exists to prevent.
- That second check requires the command to succeed: `orFilesExist` (`git.exe` is there, `git --version` fails) does not count, so a broken install is not `done`. Once such an attempt was made, the check before a retry in the same engine session is held to the same bar. The plain check keeps `orFilesExist`, so an existing user's working state does not change because a version command is slow.
- The page polls `GET /api/v1/setup/run` every second while a run is active, like sign-in polling today.

In the Node engine a check has a process of its own (#420, ADR-053), so that the memory it takes goes back when it ends:

- For `POST /api/v1/setup/check` the engine starts its own program again with `--setup-check` (from source: `node` and `main.ts`). That process runs all the checks, answers on its output and ends. It opens no port. Both sides are in `src/core/setup/check-process.ts`. Install runs check their items in the engine, and so does the switch for waiting questions (3.11).
- **What stays in the engine**: the answer to the page, the last check, writing `setup-state.json`, and that a check asked for while one runs gets the same answer. A check during an install run is allowed.
- **What it is given**: the engine's environment without API keys and account folders, as for the commands of a check. Nothing of accounts, sign-ins or keys. On macOS its PATH is the one the engine started with (3.12).
- **PATH**: it tells the engine the PATH it read from the registry at once, and the engine takes it over (3.5).
- **The lock of 3.7** stays the engine's; the process asks for it and gives it back. The engine takes it back when the process ends, so no account switch overlaps the plugin command. A process that keeps it for 90 s is ended, and the check failed.
- **When it goes wrong**: a process that does not start, ends without an answer, says something else, or has not answered after 5 minutes is a failed check: 500 `INTERNAL_ERROR`, the reason on the engine's error output, the last check as it was. The next check starts a new process.
- **Quitting during a check**: the engine closes the process's input. The process kills the commands it runs (each one's own process tree), starts no other and ends, after 4 s in any case; if it is still there after 5 s it is killed. The engine waits for that. A request still waiting gets 409 `SETUP_CHECK_STOPPED`, and nothing is logged. When the engine itself is killed, Windows ends the process with it, and on macOS its input closes. On Windows a program that a `.cmd` file started stays until it is done when the engine or the process is killed from outside, as with every command the engine runs.

An install run stays in the Node engine, and most of the memory it takes goes back when it ends (#435, ADR-054). However a run ends, the engine then has V8 collect once and return the emptied pages to the system (`giveMemoryBack` in `src/core/setup/service.ts`), and it keeps nothing of `setup-content/` between uses.

Under the Rust engine (2.7, `src/engine/src/setup/`) the engine does the checks itself, in threads, looks for newer versions and reads the log (ADR-061). Node does the rest, in one more process that is there only while it is needed (ADR-059). The answers are the same. What is different for a check:

- **No process of its own.** A check that has not answered after 5 minutes failed, as above. Quitting ends its commands, and the engine waits up to 5 s for that; a request still waiting gets 409 `SETUP_CHECK_STOPPED`. When the engine itself is killed on macOS, a command that a check runs goes on until it is done.
- **`setup-state.json` has one writer at a time**: the Node process while it is there, otherwise the engine. A process that is there gets a finished check to write down, which it does between the items of its run, and with every check the PATH that was found. No process is started for it.
- **`AccountSwitch-engine --setup-check`** does one whole check without the app, prints `{ "report": … }` as one line and ends. `--without <id> …` leaves items out. It is for the tests and for comparing the two engines (PLAN 2). It knows nothing of an account switch in a running app.

What is different for the rest:

- A redirect of a lookup of 3.13 is followed without looking at the host list again.
- Quitting gives the current command of a run 6 s, not 10 (ADR-060).
- While that process has the lock of 3.7, the engine asks it for a sign of life every 20 s. When three in a row stay without an answer it hangs: the engine ends it, and the lock is free again. A command that takes long does not keep it from answering, and has its own time limit.

Quitting during a run:

- **Marker.** While a run is active (`running` or `waiting`) the empty file `setup-running` exists in the data folder, so the shell knows even with the window hidden in the tray. The engine removes a leftover one when it starts. A failed marker write is logged and never stops a run.
- **The shell asks first.** On tray 종료, a window close that really quits (background mode off), and 재시작하여 업데이트: if the marker exists and the engine this shell started is running, it asks "설치가 아직 진행 중입니다. 지금 끝내면 설치가 중간에 멈출 수 있습니다. 그래도 끝낼까요?" (the update wording says 업데이트), default 아니요. So does 이전 엔진으로 실행 (2.7), in words of its own: "지금 엔진을 바꾸면 설치가 중간에 멈출 수 있습니다. 그래도 바꿀까요?" 아니요 changes nothing; an update stays ready for later. A stale marker costs one question, never a blocked quit.
- **No question** when the window only hides to the tray, when Windows shuts down or logs off, on a `--quit` signal (nobody may be there to answer; it stops the same gentle way), or when the shell only attached to another server, since quitting then stops nothing.
- **The engine closes gently.** Standard input closing, `SIGINT` and `SIGTERM` all stop a run like a cancel: downloads stop at once, nothing new starts, the current command may end, and what outlasts 10 s, under the Rust engine 6 s, is killed (its own process tree only, never by name). The engine waits at most 12 s for the run, the Rust engine 9 s, while sign-ins close in parallel, which fits inside the 15 s the shell waits (`Engine.Stop`). No run starts while closing (`SETUP_RUN_ACTIVE`).
- **`setup-state.json` tells the truth.** At that moment each item not finished is written with status `cancelled`, so the file is right even if the engine goes down before the run ends. The current item's real result replaces it if it ends in time; a killed one is `failed`. `finishedAt` is written when the run ends; without it the run was cut off. This differs from a user's cancel, which writes nothing for items not reached.
- **After a restart** `GET /api/v1/setup/run` is `{ run: null }` and `runActive` is `false`, because a run lives only in the engine that started it. The runner writes an item only when it ends or at the stop above, so no item is ever stored as `running`, and the page re-checks instead of reading item statuses from the file.
- An elevated installer cannot be killed from the unelevated engine and may finish on its own after the run reports `cancelled`. The next check shows what is really there.
