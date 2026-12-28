# Plan: order, checks and releases

What is open, and in which order it comes, is in the GitHub issues (`gh issue list`), not here. This file holds what every task needs: how to try a change without harming the PC, what to check, and how a release is made. The plan of 0.3.0 and its milestones is done; git has it.

## 1. Checks before a pull request

1. The commands of CLAUDE.md, "Before reporting work done".
2. For a change of a screen or the shell: `npm run build:desktop`, open the window (§2) and look at it in light and dark, at 480 px and 1100 px, compared with DESIGN.
3. For a change of the launcher: Paseo 열기 and 터미널 열기 on a scratch git folder whose name has Korean letters, spaces and `&` (SPEC 4). Delete the test workspaces and projects afterwards.
4. For ZWCAD (#8, ADR-004), on a PC with ZWCAD Professional: the card says 설치됨 and the row its release, with ZWCAD closed before and after the check; with `ISAVEBAK` 0 saved, the row says so; in a project with the `zwcad` entry a new conversation reads the open drawing and changes it, saves only when told, and asks before closing.
5. No personal paths or names in the diff (public repository), and the documents match the code (SPEC tables and the manifest).

## 2. How to test without harming this PC

- A test that asks the engine over HTTP starts one as the PC program does, with `startEngine` of [`tests/helpers/engine/start-engine.mjs`](../tests/helpers/engine/start-engine.mjs) (reasons: [ADR-052](adr/ADR-052-tests-ask-a-started-engine.md)).
  - The engine sees a scratch home, a short `PATH` and only the variables named there. A connection of today's engine to another computer is refused before it is made, and `close()` fails the test for it. The programs an engine starts, and the Rust one, only get the address of a proxy that is not there.
  - Real programs, addresses and windows are replaced by `standIns`; [`node-engine.mjs`](../tests/helpers/engine/node-engine.mjs) says which there are. A program that no test names is missing, but the setup checks look at the real PC unless a test gives a pretend one (`pc`), and what the start asks of the system (`icacls`, `whoami`, `netstat`, `lsof`) is real unless a test names a script. The permissions of the data folder are left alone unless a test asks for them (`permissions`). The Rust engine reads those that its parts need so far in `src/engine/src/stand_ins.rs` and in the parts' own `stand_ins.rs`, and only when it is built with the cargo feature `stand-ins`. The product reads none of this: `tests/engine-start.test.mjs` fails when it does.
  - Take `test` and `before` from `engineTests(import.meta)`. `ACCOUNTSWITCH_TEST_ENGINE=rust` then starts the coming engine of `src/engine` (#389) instead of today's; without it nothing needs Rust.
  - `npm run test:rust` builds the page and that engine, once as a product and once with `stand-ins`, and runs the files that ask one. Building it needs Node, because `build.rs` takes facts of the setup from the TypeScript (ADR-059). What it does not answer yet is listed in `tests/helpers/engine/rust-not-yet/`, in a file for each part (§5), by test file and name (`"*"`: all in the file), and is skipped. A part that is ported takes its names out.
  - For files that the engine writes, `compareEngines` of [`both-engines.mjs`](../tests/helpers/engine/both-engines.mjs) runs both engines on the same invented data folder and home, asks them the same, and compares every file afterwards byte for byte.
  - A Windows PC without the Visual Studio Build Tools can build and test `src/engine` too, with nothing installed: the toolchain `stable-x86_64-pc-windows-gnullvm` in a `RUSTUP_HOME` below `.build/`, and `bin` of an unpacked [llvm-mingw](https://github.com/mstorsjo/llvm-mingw) (ucrt, x86_64) first in `PATH`. Releases are built with MSVC.
- For Windows window control (SPEC 3.3), build with stable Rust (MSVC), the Windows SDK and .NET 8 SDK. Before trying the install rows from source run `npm run build:control`. Desktop builds include this step. Run the checks listed in `structure.json` from each component's root. For live changes use only user-designated disposable documents and verify the original object count after a single undo. Check a separate instance by PID. Leave host startup and shutdown to the user.
- After installing the Rhino row and restarting Rhino with a document, before opening the script editor, set `ACCOUNTSWITCH_TEST_RHINO_PID` to the target PID from the [installed sender](../setup-content/claude/skills/app-control/SKILL.md). Run `node --test tests/control-rhino.test.mjs` to check Python 3 and C# read-only, then unset the variable.

- Run dev builds with `ACCOUNTSWITCH_DATA` pointing to a scratch folder. Do not press 사용 in a dev build unless the test is about switching: it changes the real `~/.claude` and `~/.codex` logins.
- Do not run `npm run build:installer` output on this PC: it would replace the installed copy. Use the portable build in `release\app`.
- The shell's single-instance mutex is per Windows session, not per data folder. While the installed copy runs, `release\app\AccountSwitch.exe` only brings the installed window forward, so the old version is on screen. Ask the user to quit the installed copy from its tray menu first, and start it again afterwards; or, when that copy must stay open, build the shell from a copy of `src/desktop/shell` in `.build/` with other names for the mutex and the two events (`Program.cs`), the Run value (`DesktopSettings.cs`) and the program, and give it the built engine with `ACCOUNTSWITCH_ENGINE`.
- At start the shell writes or deletes the Windows Run entry `AccountSwitch` from `desktop.json` in its data folder. A scratch data folder defaults to autostart off, so a dev window deletes a real entry; a copy of real data with autostart on points the entry at the dev build. Before a dev window on a PC with autostart on, note the entry and restore it afterwards.
- The checks of a dev window read this PC's programs and sign-ins. For pictures, give it a scratch `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR` and `GH_CONFIG_DIR` too, so that no account shows.
- To try the hooks for waiting questions (SPEC 3.11, ADR-045), run `node scripts/dev-question-news.mjs`: real sessions of Claude Code with a receiver on this computer, never with a change to `~/.claude/settings.json`. Run it again when a new Claude Code changes its hooks; its header says what it prints. Do not press the switch in a dev build with the real home folder.
- To try the notice about a short account in a real session (SPEC 3.11, ADR-048), write an invented `low-usage/account.json` into a scratch `ACCOUNTSWITCH_DATA`, in the form of `LOW` in `tests/low-usage.test.mjs` with the number of a running process, and start `claude -p --settings <file>` with a file that holds only the hook. `~/.claude/settings.json` stays as it is. To try the reading that a prompt causes (SPEC 2.3), start the engine with `startEngine`, a scratch home, a stand-in for the usage address (`addresses`) and `logins: 'files'`, which leaves the macOS keychain alone; never ask the real address.
- Installs are tested in **Windows Sandbox** (Windows 11 Pro feature "Windows Sandbox"; enabling it needs an administrator and a restart, ask the user first). A `.wsb` file maps the portable build read-only. The sandbox resets on close.
- Test retired plugin removal with a simulated PC. Do not run it against a live installation during development.
- Never kill Rhino or Blender by name (CLAUDE.md).

### First real install run (#1), in order

Windows Sandbox proves (what has run and what has not is in the issue):

1. The portable build with a scratch `ACCOUNTSWITCH_DATA`: a check reports everything missing and PATH comes from the registry.
2. Base group in auto mode. winget is absent, so ENOENT leads to each fallback: Git, Node MSI, Python. One fallback passes its hash check on the real file.
3. Node `spawn` of the Git and Python installers works, with no error 740 and no blocked hidden window. `/norestart` is accepted by the Python bundle; note its exit code when a restart is pending.
4. Downloads pass the allowlist on the real redirects: github.com to release-assets, claude.ai to downloads.claude.ai, astral.sh.
5. The `uv` and `claude` scripts work through `iex` on the saved copy with `-NonInteractive`. Record whether `claude.exe install` writes `~/.claude.json`; if it does not, drop the lock from that step (it can hold the account lock for up to 15 minutes, SPEC 3.7).
6. `codex` installs through `node npm-cli.js`.
7. `py-packages` installs. Note whether `rtree` builds on 3.13.
8. `env`: the read-PATH script runs for real, the value stays `REG_EXPAND_SZ` with other entries untouched, the policy is `RemoteSigned`, `PYTHONUTF8=1`.
9. A new `cmd` window finds git, node, uv, uvx, py, claude and codex.
10. Blender group: on a PC without Blender check the MSI fallback. On one with 5.2 check that Blender and its preferences stay unchanged. Neither run installs an MCP add-on or startup script.
11. No run registers an MCP server: `~/.claude.json` and `~/.codex/config.toml` hold the same servers before and after. On a PC set up by 0.3.27 or older, 정리 removes `rhino`, `cordyceps` and `blender` from both after its question, leaves every other server, and the backup holds the removed ones. With a project Codex CLI knows whose `.codex/config.toml` has only `[mcp_servers.rhino.env]`, Codex's `rhino` stays and the row names the project; after removing the old project entry, 정리 takes it and Codex CLI opens in the project.
12. Rhino missing: `rhino` is `needs-user`, its settings are `skipped`, and the run finishes.
13. Cancel during a slow install: the tree dies after the grace period, and only that tree. Quit during a run: the dialog, then a gentle stop.
14. The log has no tokens and no environment values. Note timings.
15. Paseo (#23): winget is absent, so the `Paseo-Setup-<version>-x64.exe /S /currentuser` fallback runs. It lands in `%LOCALAPPDATA%\Programs\Paseo` with no prompt and does not start Paseo. Start Paseo once, quit it, and `paseo-settings` then turns `keepRunningAfterQuit` on; Paseo's 설정 → 데몬 shows it on. With Paseo running, `paseo-settings` is `needs-user` and the file is unchanged.

The Sandbox cannot prove these; they need the user on a real PC:

- 아니요 on a real prompt for `msiexec` and the Python bundle (1602 or 1223, SPEC 3.6). Reports say the Sandbox runs without a prompt.
- In a disposable Windows installation, test #318 with Rhino and Blender closed. Verify all backups before checking the removed Yak packages, Blender scripts and launcher. Check fast control still works.
- Disable the add-on once and confirm the module name leaves `userpref.blend` (SPEC 3.3).

### First real install run on macOS (#31), in order

The steps of SPEC 3.12; what has run and what has not is in the issue. No install is ever started on a development Mac by an agent: the user runs this, on a Mac (or a fresh user account on it) where the programs are missing.

1. `npm run build:mac`, then open `release/mac/AccountSwitch.app` with a scratch `ACCOUNTSWITCH_DATA`. The 설치 tab shows the first screen ("이 Mac 준비"), then the cards Claude Code, Codex CLI and Paseo; Rhino and Blender are not there.
2. 점검만: what is already on the Mac reads 설치됨 with its version, wherever it came from (Homebrew, nvm). No window from Apple opens during a check.
3. Git on a Mac without the Command Line Tools: the check says missing, 설치 opens Apple's window, the row says to press 설치 there, and 다시 확인 afterwards reads 설치됨.
4. `gh`, `node`, `uv`: each lands in `~/.local/bin` or `~/.local/node`, passes its hash check on the real file, and no password is asked. Downloads pass the host list on the real redirects (github.com to release-assets, claude.ai to downloads.claude.ai, astral.sh).
5. `python`: `uv python install 3.13` puts `python3.13` in `~/.local/bin`; `python3` still answers what it did before.
6. `py-packages`: `uv pip install --python … --break-system-packages` installs into the uv-managed 3.13, and the check then finds every package. Note the macOS version if `pyproj` or `rhino3dm` fails.
7. `claude` and `codex`: installed, the 계정 tab finds both without a restart of the app, and `codex` is `~/.local/bin/codex`.
8. `paseo`: `Paseo.app` is in `~/Applications`, opens without a Gatekeeper warning, and no disk image stays attached (`hdiutil info`). After one start and quit of Paseo, `paseo-settings` turns the setting on; with Paseo running it is `needs-user` and the file is unchanged.
9. `env` and the PATH block: `~/.zshrc` has the block once, with a `.accountswitch-bak` of the file as it was; a second run changes nothing; a new Terminal window finds gh, node, uv, python3.13, claude and codex.
10. Quit during a slow install (메뉴 막대의 종료 and ⌘Q): the question shows with 아니요 as the default; 아니요 keeps the run going; 끝내기 stops it gently. Closing the window asks nothing.
11. The log has no tokens and no environment values.

## 3. Making a release

Who releases, when, and what is asked first: CLAUDE.md, "Merging and releasing". The steps:

1. Everything the release holds is merged to `main`, and the checks of CLAUDE.md passed on it.
2. For a change of account switching, on a portable build over a copy of the data folder: the accounts are listed, 사용 switches, an expired account signs in again, a signed-out added account is removed, the auto switch turns on and off, the usage bars show.
3. Raise `version` in `package.json` and `package-lock.json` (`npm version <x.y.z> --no-git-tag-version`) through a pull request, and merge it. README changes only when what a newcomer needs to know changed.
4. Tag that commit `v<x.y.z>` and push the tag. `.github/workflows/release.yml` refuses a tag that differs from `package.json`, tests and builds on Windows and macOS, and publishes one release with the installers and the update packages of both (Velopack; Sparkle's `appcast.xml`). Its job `engine` checks `src/engine` beside them; no release waits for it or holds anything of it.
5. Wait for the jobs `windows` and `mac`. The macOS job opens the app once and keeps a picture of its window (artifact `macos-window`): look at it. A change of the macOS build can be tried before the tag by running the workflow by hand, which builds the same files and releases nothing.
6. Installed copies update by themselves within about six hours (SPEC 2.4), so a faulty release reaches everyone: a fix is a new version, never a moved tag.
7. Tell the user what changed and what to do.

## 4. Removing cleanup code

Cleanup code removes or rewrites what an earlier AccountSwitch version left on a PC: settings, files or connections the current version no longer writes (for example `src/core/setup/shared-mcp.ts`, `retired-skill-files.ts`, the `RETIRED_*` values in `ai-settings.ts`). Code that tidies another program's own leftovers is not.

- Each such file, or block in a larger file, starts with one line: `Cleanup for versions before X.Y.Z, shipped in vA.B.C on YYYY-MM-DD; remove after YYYY-MM-DD`. `vA.B.C` is the first release tag that holds it (`git tag --contains <commit> --sort=creatordate`), its date is that tag's, and the removal date is six months later.
- After that date, delete the code with its uses, tests and SPEC text in a pull request of its own. A PC that skipped every update for those six months keeps the leftovers.

## 5. The parts of the Rust engine

For #438 to #441, which move four parts of the engine to `src/engine` (#389) at the same time. Each changes its own files; why the shared ones are as they are is in [ADR-055](adr/ADR-055-rust-engine-shared-blocks.md). This section goes when the parts are in.

| Part | Folder in `src/engine/src/` | Answers `/api/v1/…` | Also |
|---|---|---|---|
| Setup (#438) | `setup/` | `setup` | `--setup-check` |
| Connections (#439) | `connections/` | `github`, `cloudflare`, `vercel` | |
| Keys (#440) | `keys/` | `secrets` | |
| Accounts (#441) | `accounts/` | `accounts`, `providers` | `--restore-default-login` |

A part also owns `tests/helpers/engine/rust-not-yet/<part>.json`, its heading in `Cargo.toml`, and a `stand_ins.rs` in its folder when it needs one (behind the feature `stand-ins`, reading `crate::stand_ins::given()`).

**What the engine calls in a part** (`<part>/mod.rs`; the signatures stay):

- `start(data_folder)`: once, before the first question. By then `launch.json` names this engine, so that a second one finds it.
- `answer(asked)`: `asked.method`, `asked.path`, `asked.in_query(name)` and `asked.json()`, which reads the body and refuses it as today's engine does. It gives the status and the JSON, or `Refused`. `routes.rs` has `conflict`, `texts` and `a_path` for the usual checks.
- `end()`: all four at once. The engine waits 9 seconds for them, because the PC program ends it after 15. A renewal is finished here, a sign-in stopped. Only then is every program that `running.rs` still runs ended, and no other can start. No `start` comes after it, but **`answer` still can, during and after it**: a part remembers that it has ended, and begins no renewal, switch or sign-in any more.
- What one part asks another: `setup::claude_update_stuck()`, `setup::low_usage_notice()`, `accounts::low_usage_turned()`. The part that owns it fills it in; until then it answers no, or does nothing.

**What they share:**

| File | What there is | What it promises |
|---|---|---|
| `https.rs` | `ask(url, headers, json, limit)` | GET, or POST with `json`. One whole answer within the limit, or an error. In the build of the tests an address without a stand-in is refused, and `close()` of `startEngine` reports it. |
| `json.rs` | `parse`, `compact`, `pretty` | What was not changed comes out as it was. Always these for the files of other programs, never `to_string` of the value, and `parse` for the answers of services too: it takes what Node takes. Take a key out with `shift_remove`. `1` and `1.0` are not equal here: read numbers with `as_f64`, but put a whole number in as an integer, because `from(5.0)` is written `5.0`. |
| `whole_file.rs` | `write_whole(file, content)` | The file is new or as it was. On macOS only this user can read it; on Windows it has the permissions of its folder. The folder must be there. A link is an error. |
| `whole_file.rs` | `is_there(path)`, `is_missing(&error)` | Whether nothing is there, or it cannot be reached now (a network folder that is away). Ask before taking a missing file for an empty one that is then written ([ADR-056](adr/ADR-056-accounts-in-the-rust-engine.md)). |
| `javascript.rs` | `now`, `iso`, `parse_date`, `number`, `trim`, `length`, `characters` and more | As JavaScript has them: times, numbers and texts that a file or an answer depends on. `characters` counts as the limits of `zod` do, `length` as `text.length`. `now` follows the clock of a test. |
| `running.rs` | `Run::within(limit).of(&mut hidden(program))` | Both streams, the exit code and `timed_out`. `input`, `watch` and `cancel` for a sign-in that answers what a program prints. A program that is ended gets 5 seconds on macOS, and what it started ends too; it is gone when `of` returns. A `.cmd` file is started as any other program. On Windows it ends also when the engine is killed, as with today's; macOS leaves it, as today. Without `Run`, `start_ours` does that; a terminal or an app that stays is started with `spawn`. |
| `login_lock.rs` | `hold(provider)`, `hold_unless(provider, &cancel)` | Nothing else in this engine changes this login until it is dropped. Never ask for it again while holding it. |

**Files that more than one part may touch:** `running.rs`, `programs.rs`, `stand_ins.rs`, `routes.rs`. Add at most what two parts need, and say so in the pull request; what one part needs is in its folder. Leave every `#[allow(dead_code)]` outside your folder: #442 takes them out. When `Cargo.lock` conflicts, take the one of `main` and run `cargo check`, which adds yours again.
