# ADR-059 The Rust engine starts Node for the setup, and only while it is needed

Status: superseded by ADR-062, 2026-12-31 (#443): the whole setup is in Rust, and this process is gone. Was accepted on 2026-12-28 (#438, part of #389). It built on ADR-053: the seam it left was used here for the whole setup. The checks, the lookups of newer versions and the reading of the log went first: ADR-061. What is still true is in ADR-060 (why 6 seconds) and ADR-061 (the facts of the TypeScript).

## Context

The Rust engine replaces today's to hold little memory. The setup is the largest part of the old one and is ported last. Until then Node does it, but Node must not stay: with it there all day nothing would be won.

## Decision

- **One process, `--setup`.** For a question that needs it the Rust engine starts the Node engine with this switch (`src/server/setup-process.ts`). It makes a `SetupService` and nothing else: no port, no `launch.json`, no accounts, connections, keys or timers. Several questions at once share one process. Today's engine without the switch is as it was.
- **Lines of JSON over its input and output**, as for `--setup-check`, which this process still starts for a check. So nobody but the engine that started it can ask it anything, and there is no secret to keep. A question comes to it only from `setup::answer`, behind `access.rs`.
- **It ends about a minute after the last question.** The engine asks it then for what is to outlive it. When a run is active it stays. When nobody asked meanwhile its input closes, and it ends.
- **What outlives it, the Rust engine keeps**: the last check, how the last run went, which installs were not confirmed (SPEC 3.4) and the newest versions that were looked up (SPEC 3.13). The next process gets them in its first line. The engine does not look into the last two.

### Who answers what

| Question | Who | Why |
|---|---|---|
| `GET /setup` | Rust | at every start of the app |
| `GET /setup/run` | Node while it is there, else Rust from what it kept | each time the 설치 tab is shown, and each second of a run |
| `GET /setup/question-news`, `GET /setup/low-usage-notice` | Rust, from Claude Code's settings file | whenever the checklist is shown |
| `claude_update_stuck`, `low_usage_notice` | Rust | the accounts ask every few seconds, or every minute |
| `POST /setup/check`, `GET /setup/updates`, `POST /setup/run`, `…/skip`, `…/retry`, `POST /setup/cancel`, `GET /setup/log`, both `PUT` | Node, which is started for it | only after a press, or once when the tab is opened |

- **What Rust needs of the setup's facts is taken from the TypeScript when it is built**: the catalog, the folders added to PATH on macOS, and the scripts and events of the two switches (`scripts/setup-facts.mjs`, run by `build.rs`). The manifest stays the one place for pinned versions. Building the engine needs Node 24, as its tests did already.
- **PATH.** At the first `GET /setup` on Windows the engine reads PATH from the registry through PowerShell, and on macOS it adds the folders at its start, both as today (SPEC 3.5, 3.12). A PATH that the setup process reads comes over at once, so a Claude Code or Codex CLI that a run installed is found. On macOS the process gets the PATH that the engine started with.

### The lock of SPEC 3.7

The process asks for it with a line, waits for a line, and gives it back with a line. The engine holds `login_lock::hold(Claude)` for it meanwhile. When the process ends in whatever way, the lock is given back, and only once its commands are gone: on Windows they end with it, on macOS the engine ends its group of processes first. On Windows a program that such a command started can go on, as after a crash of today's engine: `claude.exe install` below the PowerShell of an installer. Closed input means that the engine is gone, and its lock too: every command is killed then and no other starts.

### When it goes wrong

- It cannot be started, or dies: the questions that wait get 500 `INTERNAL_ERROR`, and the reason goes to the engine's error output. The next question starts a new one. **No run is started again.** The engine removes the marker `setup-running` and answers `{ run: null }`, which the page takes as today when the engine itself was gone: the 계정 tab says that the repair failed, the 설치 tab checks what is there.
- The engine is killed: on Windows the process ends with it, and its commands with the process, as those of today's engine do. `start_ours` of `running.rs` sees to that for every program that the engine starts and that is not to outlive it. On macOS, where a killed engine leaves what it started, the process sees its input close, ends its commands and then itself.
- It hangs and does not die: what was asked waits, as with today's engine. While it holds the login the engine notices and ends it (ADR-060). Otherwise ending the app ends it.

### Quitting

The engine tells it to stop with a line and keeps its input open; it stops a run as today and still answers. **The current command gets 6 seconds, not 10.** A part of the Rust engine has 9 seconds to end, because up to 5 for the programs of `running.rs` come after it, and the PC program and the Mac app end the engine after 15. To give the 10 seconds back, `end()` would have to get 12.5 of the 15. A test compares the numbers.

### Where the Node engine is

Beside the Rust engine, as `AccountSwitch-setup.exe`, on macOS `AccountSwitch-setup`. `--setup-check` of the Rust engine starts it with the same switch and hands its streams on.

## Rejected

- **A port with a secret.** The page's checks would have to be made a second time, and any program of the computer could knock.
- **Rust starts `--setup-check` itself.** It would hold a second copy of the protocol of ADR-053 for a tenth of a second.
- **A copy of the catalog in `src/engine`.** Pinned versions would be in two places.
- **A job object that also holds what the commands start.** An installer can open the program it installed, such as Paseo; the end of the engine would close it. So the job of `start_ours` holds only what the engine starts itself, as Node's does.
