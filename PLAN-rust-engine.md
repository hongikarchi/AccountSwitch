# The engine in Rust: what it saves and how it would be done

For #389. Written 2026-12-27 against `main` 3d20745. Nothing of this is in the product. The code beside this file is a **probe** (`scripts/measure-engine/probe/`) and the script that measures it.

## 1. Answer

1. **Rust gives the memory back.** With the page seen and one HTTPS connection used, the usual state, the Node engine holds 28.5 MB of its own memory; once the 설치 tab was opened, which starts a setup check, 45 MB until the app ends. The probe holds 4.3 MB with all of it. A complete engine would need more than the probe; my estimate is 5 to 8 MB (section 2.4), so 20 to 40 MB less than today.
2. **It comes only when Node leaves the process that runs all day**, so only after the accounts are ported. Parts in Rust beside a resident Node save nothing.
3. **It does not need the whole port.** The setup part is 8,526 of about 14,200 lines and runs only when somebody uses the 설치 tab. It can stay in TypeScript and run in a Node process that ends when it is done. That reaches the same resting memory with about half of the work.
4. **A small step without Rust** takes up to about 17 MB off, for everybody who opened the 설치 tab since the app started: run the setup check in a process that ends after it. It needs two to three hours and touches no sign-in, and it is also the seam the port needs later. Who never opens the tab gains nothing from it.

To set beside it: on Windows the whole app took about 168 MB, 104 of them the page (issue, 2026-12-26). The engine is the smaller part.

Recommended: the small step first; then the user's word on accounts, sign-ins and keys, because without it the rest saves nothing; then the resident part in Rust, built beside the old engine and changed over once. Port the setup afterwards only if the 90 MB on the disk matter.

## 2. Measurement

### 2.1 How

`node scripts/measure-engine.mjs [starts | fresh | memory | soak <minutes>]` starts real builds in scratch folders, with made-up accounts, no login, and a proxy that leads nowhere. It fails when a program reaches out of the computer. Windows 11 x64, 20 processors, 31 GB, Defender's real-time protection on, Node 24.15.0, Rust 1.98.1. "Memory" is the private working set, the number the Task Manager shows; the console host Windows gives each console program (0.8 MB) is in it. The shell starts the engine the same way (`CreateNoWindow`), so it is there in the app too; a Rust engine built as a window program would go without.

The states: _rest_, nothing asked; _HTTPS_, one TLS client used once and again every three minutes; _page_, the page's requests at its own pace (accounts every 2 s, sign-ins every 5 s, usage every 60 s); _check_, one setup check with the same programs started, as recorded from a real check.

### 2.2 Numbers

Memory and processor time, three copies of each in three rounds, all rows in the same round. Middle (least–most).

| State                                                | Memory, MB           | With shared pages, MB | Processor, ms a minute |
| ---------------------------------------------------- | -------------------- | --------------------- | ---------------------- |
| Node engine, rest                                    | 20.5 (20.3–20.6)     | 61.8                  | 1.6                    |
| Node engine, HTTPS                                   | 25.5 (25.1–25.8)     | 67.1                  | 49                     |
| Node engine, page                                    | 23.3 (22.8–23.9)     | 64.7                  | 52                     |
| Node engine, page and HTTPS, no check                | 28.5 (28.2–28.9)     | 70.1                  | 90                     |
| Node engine, check                                   | 40.8 (40.3–41.3)     | 82.1                  | 1.4                    |
| **Node engine, all three**                           | **45.1 (44.5–46.1)** | 86.7                  | 90                     |
| Node engine, all three, garbage collected every 30 s | 45.9 (44.8–46.4)     | 87.5                  | 132                    |
| Probe, rest                                          | 1.7 (1.7–1.7)        | 10.5                  | 1.1                    |
| Probe, HTTPS                                         | 4.1 (4.0–8.2)        | 16.9                  | 6.3                    |
| Probe, page                                          | 1.8 (1.8–1.9)        | 10.6                  | 17                     |
| Probe, check                                         | 2.0 (1.9–2.0)        | 10.8                  | 1.1                    |
| **Probe, all three**                                 | **4.3 (4.3–4.4)**    | 17.2                  | 21                     |
| Probe with `rustls`, rest / all three                | 1.5 / 2.8            | 5.8 / 13.5            | 1.1 / 19               |
| Probe with `hyper` on `tokio`, rest / all three      | 1.8 / 4.5            | 6.8 / 17.6            | 0.9 / 23               |
| Empty Node                                           | 14.5                 | 38.7                  | 0.8                    |
| Empty Rust (no console)                              | 0.4                  | 4.6                   | 0.0                    |

- The computer was busy with other work (79% in the middle). Three of the six rounds were thrown away for it and the three kept were still over the script's limit of 50%. The memory can be relied on all the same: the rounds differ by 1 MB, and three rows agree with the quiet measurement of 2026-12-26 in the issue (21.1, 22.5, 40.3 MB). **The processor times cannot**: that measurement had 26 ms a minute for the page where this one has 52. Only their order says something.
- Collecting garbage does not give the check's memory back, so a Node engine cannot simply be told to tidy up. What helps is that the process ends.
- The probe's check starts the same 15 programs and takes as long (4.8 s against 5.1 s): the time is the programs'.
- No program reached another computer, no request came to the proxy, and all 1,092 usage rows of the Node engine said signed out.

One of each for 30 minutes, all three uses, the page's requests all the time:

| Minutes         | 1    | 5    | 10   | 15   | 20   | 25   | 30   |
| --------------- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| Node engine, MB | 34.8 | 36.7 | 37.5 | 38.6 | 39.1 | 40.2 | 40.9 |
| Probe, MB       | 4.4  | 4.4  | 4.4  | 3.8  | 4.3  | 4.4  | 4.4  |

The Node engine was still growing when the half hour was over; the probe did not grow. Whether Node's growth ends is not known from 30 minutes; the installed engine was seen at 45 MB. This is one engine in one run, and it began 10 MB below the rounds above in the same state. I did not look for the reason, so what the small step saves is given as "up to" 17 MB, the difference inside the rounds (45.1 and 28.5).

**Start times are left out: they are not reliable.** The part was run twice, and in both runs every one of the 8 rounds was disturbed (78% and 85% busy), although each was tried four times. What both runs agree on is the order: the Node engine takes longest (208 and 249 ms), the probe less (170 and 134), and a probe that sets the folder's rights by asking Windows itself instead of starting `whoami` and `icacls` far less (50 in both). So most of the probe's start is those programs, and a Rust engine should call Windows. The quiet number for the Node engine is in the issue: 142 ms, and 11–21 less since #408.

The first start of a file no scanner has seen, five of each, on the same busy computer: Node engine 917 ms (757–1,570) and 206 the second time; probe 610 (556–641) and 114. It shows only that Defender does not hold a new, small, unsigned Rust program up longer than the Node engine.

File size: Node engine 95.4 MB; probe 7.0 MB, of which 6.0 MB are the page and the setup content; with `rustls` 8.8 MB, with `tokio` 7.2 MB.

### 2.3 The crates, and what else was tried

| Choice      | Taken                                                                       | Why                                                                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP server | `httparse` with one thread per connection                                   | One page and a few programs of the same user connect, so there is nothing to scale. 39 crates in all on Windows, itself included. `hyper` on one-threaded `tokio` works as well with 54 crates and does not hold less |
| TLS         | the system's, through `ureq` with `native-tls` (Schannel, Secure Transport) | No own root certificates to keep up to date, follows a company's proxy certificates as the CLIs do. `rustls` holds less private memory once used, but its roots and code make the file larger                         |
| JSON        | `serde`, `serde_json`                                                       | `zod` is the engine's only package today; `deny_unknown_fields` stands in for its strict objects                                                                                                                      |
| Async       | none                                                                        | The engine waits for a few timers, programs and requests, which a few threads do                                                                                                                                      |

### 2.4 What the probe leaves out

No account, sign-in, key or connection code; no install runner, downloads, or update lookups; no check for a second engine; no logs; the catalog is JSON the page gets, not rules the engine uses; the usage answers are made up and have another size than real ones.

What that could add is reckoned, not measured: code pages that are touched (the file would grow from 7 MB to perhaps 10–12), the catalog and states in memory, the usage of all accounts, buffers of a renewal. I expect 1 to 3 MB, so 5 to 8 MB where the probe has 4.3. Nothing in the list is a cache that grows with the days.

### 2.5 The Mac

Not measured here. The probe has not been compiled for macOS either, so a first build there may need a fix. Commands, in a scratch clone or worktree; Node 24.15 or later, stable Rust and the Xcode command line tools are needed:

```sh
git fetch origin
git worktree add ../rust-engine-probe origin/accountswitch_rust-engine-plan
cd ../rust-engine-probe
npm ci
npm run build:exe
node scripts/measure-engine.mjs memory   # 10 to 25 minutes, more when the computer is busy
node scripts/measure-engine.mjs starts   # about 2 minutes
node scripts/measure-engine.mjs fresh    # about 2 minutes
node scripts/measure-engine.mjs soak 30  # 30 minutes
```

The script builds the probe itself (first time a few minutes, three jobs). It touches no real login and no installed app. Leave the computer alone meanwhile; the last lines say how busy it was and how many rounds were repeated.

## 3. The engine today

Lines of `main` 3d20745. The table in the issue was made at b98e5c9; since then only eight files of `src/core/setup` changed (+86, −30).

| Part                                              | Lines | Resident? | Leans on in Node                                          | Rust stand-in                                                                                |
| ------------------------------------------------- | ----- | --------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Server and start (`src/server`)                   | 1,043 | yes       | `http`, `sea` assets, `whoami`/`icacls`, `netstat`/`lsof` | `httparse`; `include_bytes!`; Win32 calls through `windows-sys`                              |
| Running and finding programs (`system`, `cli.ts`) | 659   | yes       | `child_process`, PowerShell for the registry              | `std::process`, a job object or process group to stop a tree; registry through `windows-sys` |
| Launcher                                          | 373   | yes       | `spawn` detached                                          | `std::process` with creation flags                                                           |
| Connections (gh, wrangler, vercel)                | 1,045 | yes       | `spawn`, reading output                                   | the same                                                                                     |
| Keys (`secret-store.ts`)                          | 565   | yes       | `crypto` AES-256-GCM; PowerShell for DPAPI; `security`    | `aes-gcm`; `CryptProtectData` directly; `security` unchanged                                 |
| Accounts                                          | 2,001 | yes       | `fetch`, `fs` with rename retry, folder locks, `security` | `ureq`; `std::fs`; the same locks; `security` unchanged                                      |
| Setup                                             | 8,526 | **no**    | `fetch` streams, `zod`, `child_process`, `sea`            | as above                                                                                     |

What the resident part asks the setup code: whether the low-usage notice is on, whether a Claude update is stuck, whether the 설치 tab should open by itself. Three small file reads.

### What stays TypeScript, and what it imports

The page, the skills' scripts, `dev:ai-sync`, `dev-question-news` and the tests stay.

- The page imports `core/providers.ts` and the types of `core/setup/types.ts`. Both stay as TypeScript files; the tests that compare answers keep the Rust side equal to them.
- `scripts/dev-ai-sync.ts` runs the engine's own code for the AI work settings (`ai-settings*`, `ai-content`, `install-ai-settings`, `check-deps`, `install-deps`, `cli.ts`, `data-folder.ts`). With the setup in TypeScript nothing changes. With the setup ported, either about 1,500 lines exist twice or the engine gets a command that `dev:ai-sync` calls; take the command.
- `scripts/dev-question-news.mjs` and 23 tests use `SecretStore` to write a key file. The shipped reader `secret.mjs` already repeats the format, so a small writer for tests is enough.
- With the setup in TypeScript, `cli.ts`, most of `system/` and the reading half of `own-hooks.ts` exist twice, about 800 lines.

## 4. Tests

958 tests in 69 files (25,626 lines); the full run takes 2 min on the Windows runner and 2 min 15 s on the Mac one.

| How they reach the engine                            | Tests | With a Rust engine                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not at all (icons, page, plugin)                     | 55    | unchanged                                                                                                                                                                                                                                                                                |
| Only as data: the catalog, the list of setup content | 134   | unchanged while the setup is TypeScript; later read from a JSON file the engine writes                                                                                                                                                                                                   |
| Only `SecretStore`, to write a key file              | 23    | a small writer in the test helpers                                                                                                                                                                                                                                                       |
| Over HTTP (`startServer`)                            | 125   | run against both engines, after a change: today the server runs inside the test and gets stand-ins handed in (programs, `fetch`, GitHub options). They must become a real process with stand-in programs on its `PATH` and addresses from the environment, which only a test build reads |
| Import a module of the engine and call it            | 621   | cannot run against Rust                                                                                                                                                                                                                                                                  |

The 621 by part: setup 464, accounts 79, connections 24, start 21, launcher 19, running programs 14. Three things replace them, in this order of preference:

1. **The same through a process.** Most of the accounts, connections and launcher tests give files in and look at files after. Written over HTTP or the command line once, they run against both engines and prove that both do the same.
2. **Tables.** Functions that only turn text into text (XML, settings, versions, the catalog's rules, usage answers): the TypeScript version writes input and output to a JSON file, and `cargo test` reads it.
3. **Rust unit tests** for what neither reaches, such as a write that fails halfway.

Without the setup, 157 tests have to be moved. With it, 621.

## 5. Part by part, or once

|                               | Part by part, Node outside until the end                                           | Beside the old engine, changed over once                                             |
| ----------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Memory on the way             | no gain, 0.6–0.8 MB more for a Rust program beside Node, or 0–0.3 MB for a library | none, nothing is shipped                                                             |
| What users run on the way     | every release a new mix of both, each with its own way to fail                     | the old engine                                                                       |
| Two versions of the same code | only the finished part, for weeks                                                  | everything resident, until the change; every change of an account rule is made twice |
| Finding a fault               | small steps, easy to place                                                         | needs the same tests on both, section 4                                              |
| Way back                      | none for a part without the old code                                               | the old engine is in the app                                                         |

**Once is better**, for the resident part. Shipping its parts one by one brings risk with every release and no gain with any. The setup is the opposite: behind its own process it can be ported item by item later, or never.

How the two live together after the change: the shell starts the Rust engine. When the page asks for anything under `/api/v1/setup`, the Rust engine starts the Node engine with a new `--setup` switch, passes the requests on, and lets it end a minute after the last request with no run active. The routes are already one table (`setup-routes.ts`). The last check, which the engine keeps in memory today, goes to the resident side. Writes to `~/.claude.json` by a setup run must still wait for account switches (SPEC 3.7): the setup process asks the resident one for that lock over its pipe, and loses it when it ends.

## 6. The order

Working time is mine, without waiting. It is reckoned from this repository: six pull requests of the last days with code and tests (#363, #365, #367, #382, #383, #393) came to 500–1,400 changed lines an hour and 900 together, tests included, with half an hour added to each for the time before its first commit. A part is its lines × 1.2 for Rust plus the test lines to be moved, at 800–1,200 an hour, since the behaviour is already decided. Connections get a quarter more, keys and accounts half more, for trials on both systems. Similar work in Rust has been done here only for the probe.

| #   | Part                                                                                            | Lines of engine, tests to move | Risk                                            | Hours       | User's word | Released                                       |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------- | ----------- | ----------- | ---------------------------------------------- |
| 0   | Small step, no Rust: the setup check in a process that ends                                     | about 700 changed              | low                                             | 2–3         | no          | next release                                   |
| 1   | Frame: crate, build on both systems, the 125 HTTP tests against a real process of either engine | about 1,900 changed            | low                                             | 2–3         | no          | no                                             |
| 2   | Running and finding programs, launcher                                                          | 1,032 + 750                    | low                                             | 1.5–2.5     | no          | no                                             |
| 3   | Server and start, page and setup content in the file                                            | 1,043 + 610                    | medium: folder rights protect the stored logins | 1.5–2.5     | no          | no                                             |
| 4   | The setup in Node on demand, with its lock                                                      | about 700 changed              | medium                                          | 1–1.5       | no          | no                                             |
| 5   | Connections                                                                                     | 1,045 + 790                    | medium                                          | 2–3         | **yes**     | no                                             |
| 6   | Keys                                                                                            | 565 + 500                      | high                                            | 1.5–2.5     | **yes**     | no                                             |
| 7   | Accounts and sign-ins                                                                           | 2,001 + 2,570                  | highest                                         | 6–9         | **yes**     | no                                             |
| 8   | Change over: both systems, update from the old version, way back, docs                          | –                              | high                                            | 3–5         | **yes**     | one release, first on the user's own computers |
|     | **To the full gain in memory**                                                                  |                                |                                                 | **20.5–32** |             |                                                |
| 9   | Setup, the reading half: catalog, checks, state, updates                                        | 3,380 + 2,360                  | medium                                          | 5–8         | no          | with 11                                        |
| 10  | Setup, the installing half                                                                      | 5,146 + 8,280                  | high: every item needs a real trial             | 12–18       | no          | with 11                                        |
| 11  | Take Node out                                                                                   | –                              | medium                                          | 1.5–3       | no          | one release                                    |
|     | **Everything**                                                                                  |                                |                                                 | **39–61**   |             |                                                |

Part 0 is more than starting `runChecks` elsewhere: the check of Claude Code's plugins waits for account switches (`insideLock` in `checks.ts`), so the process has to ask the engine for that lock, and the engine has to take over the search path the check found.

Parts 2, 3, 5, 6 and 7 touch different files and can be done at the same time after part 1. The longest strand to the gain is 1, 7, 8: 11 to 17 hours. Added to that is waiting: at least a day of use on the user's own computers before others get it, because an access token lives some hours and only then is every renewal seen.

If accounts, sign-ins and keys are not to be ported, stop after part 0. Parts 1 to 4 have no use of their own.

## 7. Accounts, sign-ins and keys

Read only, nothing changed. What the code does today and must do the same:

- A switch moves `claudeAiOauth` of `.credentials.json`, the account's keys of `~/.claude.json`, and Codex's whole `auth.json`; the login it replaces goes back to its owner's folder first, and a failure halfway is undone (`DefaultLogin.swap`).
- It holds Claude Code's own locks and touches them every three seconds.
- A renewal uses the refresh token up. It is sent once and saved at once; when saving fails, the answer goes to a `refresh-rescue-*` file. Quitting waits for it.
- On the Mac the login is in the keychain, read and written only through `/usr/bin/security`.
- The key store's own key is protected by DPAPI or the login keychain.

| What could go wrong                                                                  | For the user                                             | Prevented by                                                                                                                                                                            | Noticed by                                       |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Two engines renew the same login (old and new at once, or after going back)          | that account signs in again                              | both use the same `launch.json` check; the change over stops the old one and waits for its end                                                                                          | a renewal that is refused, in the account's line |
| A renewal is sent and its answer lost                                                | the same                                                 | same order as today: send, save, then answer; the rescue file; tests that end the process between the steps                                                                             | the same                                         |
| `~/.claude.json` is written back changed: order of keys, large numbers, unknown keys | Claude Code loses settings or projects                   | `serde_json` with `preserve_order` and `arbitrary_precision`; a test that reads and writes files from every known version and compares the bytes with what the TypeScript engine writes | the comparison; the kept original                |
| The lock is not the one Claude Code honours                                          | a running Claude Code writes the old account back        | the interruption tests run against both engines                                                                                                                                         | the account shown is not the one chosen          |
| The keychain is reached by another program than `security`                           | the Mac asks for the password, or the login is not found | keep calling `security`                                                                                                                                                                 | the trial on the Mac                             |
| The key store cannot be opened                                                       | all keys typed in again                                  | same file, same protection; read tests with stores the old engine wrote                                                                                                                 | the 키 tab says so                               |

Worst case: an account has to be signed in again, or the keys typed again. No chat or project is in these files, apart from the settings in `~/.claude.json`.

**The way back.** The files keep their format for one version, so the old engine can go on with them. A copy of the logins from before would not help: once renewed, an old refresh token is dead. The Node engine is in the app anyway for the setup. The shell starts it instead when the Rust engine ends before it gives its address, and when a file in the data folder says so, which the tray menu can write.

**Before others get it:** the new engine reads a copy of the data folder and lists what it would show and do; the list is compared with the old engine's. Then at least a day on the user's Windows PC and Mac. After the change the app counts signed-out accounts before and after the first start and says so when there are more.

## 8. Builds, signing, scanners, checks

- **Builds.** Both runners have Rust, and the Windows build already compiles a Rust program (`scripts/build-control.mjs`). The Mac build has to add `cargo build --release` and sign one more file ad hoc. An optimized build of the probe took about 20 s with its crates already compiled; a cold one takes a few minutes with three jobs. The release workflow takes 8 to 9 minutes today; I expect 2 to 4 more without a cache.
- **Size.** The engine file is 95 MB, the installer 48 MB. With the setup in Node the app grows by about 10 MB on the disk. Without Node it shrinks by about 85 MB, and the installer to perhaps 10 to 15 MB (not built).
- **Scanners.** Neither engine is signed: the build takes Node's signature off, and the app has no certificate. A small, new, unsigned Rust program is known to be flagged now and then, and one that touches login files more so. I could not measure this. Before the release, scan the exact files with Defender on a clean PC, and keep the way back: when the file is removed, the shell starts the Node engine.
- **First start after an update.** Defender looks at a new file once. On a busy computer that made the first start of either engine about half a second longer or more, and the probe's no longer than the Node engine's (section 2.2).
- **Checks.** `cargo test` and `cargo clippy` come on top of `npm test`. The HTTP tests run twice. `structure.json` gets the crate as a Rust part.
- **Rules to change with it.** SPEC 2 and 3, PLAN, an ADR, and the CLAUDE.md line that names the account files.

## 9. What is missing

- Reliable start times on Windows: `node scripts/measure-engine.mjs starts` on a computer with nothing else to do.
- Processor time on a quiet computer: `node scripts/measure-engine.mjs memory`.
- Everything on the Mac (section 2.5), and whether the probe compiles there.
- A complete Rust engine's memory: the 5 to 8 MB are an estimate.
- What other virus scanners than Defender say to a new unsigned program.
- The size of an installer without Node.
- How often a real engine is in which state. The installed one was seen at 45 MB; whether that was a setup check or the slow growth of section 2.2 is not known.
- The branch is not made to be merged: `npm run check:structure` objects to the folder name `probe` and to this file at the root, and `npm test` was not run, since nothing of the product changed.
