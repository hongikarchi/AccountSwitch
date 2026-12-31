# Plan: order, checks and releases

How to try a change without harming the PC, what to check, and how a release is made. What is open is in the GitHub issues.

## 1. Checks before a pull request

1. The commands of CLAUDE.md, "Before reporting work done". `npm run test:changed` ([`scripts/changed-tests.mjs`](../scripts/changed-tests.mjs)) runs only the tests that the files changed since `origin/main` can break, on the Rust engine too when a change can reach it, and all of them when it is not sure. `npm run test:changed -- --list` shows the choice; other options go to `node --test`, such as `--test-concurrency=2` on a busy computer.
   A pull request therefore no longer checks: the other tests, the other operating system, the installers and the start of the built app. The run of section 3, step 3 checks all of these once before every release. A change that only one system can show, or that only GitHub's computers can try, is run there from its branch with just that part: `gh workflow run release.yml --ref <branch> -f run=mac-tests` (`windows-tests`, `rust-tests`, `tests`, `builds`).
   For a change of an install, run the real installs on both systems the same way, with `-f run=installs-node` or `-f run=installs-rust`, the engine that is asked: [`install-trials.md`](install-trials.md). They are in no other run, and no release waits for them.
2. For a change of a screen or the shell: `npm run build:desktop`, open the window (§2) and look at it in light and dark, at 480 px and 1100 px, compared with DESIGN.
3. For a change of the launcher: Paseo 열기 and 터미널 열기 on a scratch git folder whose name has Korean letters, spaces and `&` (SPEC 4). Delete the test workspaces and projects afterwards.
4. For ZWCAD (#8, ADR-004), on a PC with ZWCAD Professional: the card says 설치됨 and the row its release, with ZWCAD closed before and after the check; with `ISAVEBAK` 0 saved, the row says so; in a project with the `zwcad` entry a new conversation reads the open drawing and changes it, saves only when told, and asks before closing.
5. The diff holds nothing personal (public repository), and the documents match the code (SPEC tables and the manifest).

## 2. How to test without harming this PC

- A test that asks the engine over HTTP starts one as the PC program does, with `startEngine` of [`tests/helpers/engine/start-engine.mjs`](../tests/helpers/engine/start-engine.mjs) (reasons: [ADR-052](adr/ADR-052-tests-ask-a-started-engine.md)).
  - The engine sees a scratch home, a short `PATH` and only the variables named there. A connection of the Node engine to another computer is refused before it is made, and `close()` fails the test for it. The programs an engine starts, and the Rust one, only get the address of a proxy that is not there.
  - Real programs, addresses and windows are replaced by `standIns`; [`node-engine.mjs`](../tests/helpers/engine/node-engine.mjs) says which there are. A program that no test names is missing, but the setup checks look at the real PC unless a test gives a pretend one (`pc`), without which nothing is installed, and what the start asks of the system (`icacls`, `whoami`, `netstat`, `lsof`) is real unless a test names a script. The permissions of the data folder are left alone unless a test asks for them (`permissions`). The Rust engine reads those that its parts need so far in `src/engine/src/stand_ins.rs` and in the parts' own `stand_ins.rs`, and only when it is built with the cargo feature `stand-ins`. The product reads none of this: `tests/engine-start.test.mjs` fails when it does.
  - Take `test` and `before` from `engineTests()`. `ACCOUNTSWITCH_TEST_ENGINE=rust` then starts the Rust engine (`src/engine`) instead of the Node engine; without it nothing needs Rust.
  - `npm run test:rust` builds the page and that engine, once as a product and once with `stand-ins`, and runs the files that ask one.
  - For files that the engine writes, `compareRecorded` of [`recorded.mjs`](../tests/helpers/engine/recorded.mjs) runs the engine under test on an invented data folder and home, asks it, and compares its answers and every file byte for byte with the record in `tests/recorded/`, which is the same for both engines and both systems. When a change is meant to write something else, `node --test --test-update-snapshots tests/<name>.test.mjs` records it anew, always the whole file and never with `--test-name-pattern`, which drops the other records. Read the difference before it is committed: it is what other versions of the app will find. A record holds invented data only.
  - The facts of the setup come from [`setup-facts.mjs`](../tests/helpers/setup-facts.mjs), the tests' own reader of `setup-manifest/`: no test asks an engine what is right.
  - A Windows PC without the Visual Studio Build Tools can build and test `src/engine` too, with nothing installed: the toolchain `stable-x86_64-pc-windows-gnullvm` in a `RUSTUP_HOME` below `.build/`, and `bin` of an unpacked [llvm-mingw](https://github.com/mstorsjo/llvm-mingw) (ucrt, x86_64) first in `PATH`. Releases are built with MSVC.
- `npm run build:exe` makes both engines of SPEC 2.7 in `release/engine/`, and so do the commands that begin with it (`build:desktop`, `build:installer`, `build:mac`). It needs cargo beside Node, and stops with a word about it when there is none. On a Mac take the Node of nodejs.org: with Homebrew's it does not work.
- The rule which engine the window program starts (SPEC 2.7) is tested without an app and without a real engine: on Windows by `tests/desktop-engine.test.mjs`, a part of `npm test` that needs the .NET SDK, on a Mac by `npm run test:mac`.
- `scripts/check-app.mjs` starts what was built, the engines alone or the whole app with and without the Rust engine, and looks who answers. **It is for GitHub's runners only** and refuses to run elsewhere: it starts real engines in the usual data folder, which would sign the accounts of a computer in use out. The workflow of section 3 runs it; to try a built app, run that by hand.
- **Whether both engines show the same accounts and keys** (SPEC 2.7, ADR-060): `node scripts/compare-engines.mjs [--data <data folder>] [--engine <Rust engine>]`, by default the installed app's data and `release/engine/AccountSwitch-engine`. The app may stay open. On a person's own data only after their yes. It ends with 0 (the same), 1 (they differ) or 2 (it could not compare), and prints counts, states and field names, never what is in them. It changes no file and cannot renew a login: both engines get a copy whose tokens are made up of x. It does not say whether a service still takes a login, and on macOS it reads the keychain itself, not the engines.
- **Whether both engines find the same of the setup** (SPEC 3.4, ADR-061), after a change of a check and on a computer with other programs or another system than the last one:

  ```
  node scripts/compare-checks.mjs [--engine <Rust engine>]
  ```

  - It ends with 0, 1 and 2 as the script above, and prints the items, their states and the names of the fields that differ. The app may stay open.
  - It changes nothing on the computer. Claude Code's list of plugins, which writes its own settings, gets a copy, and Blender is not started: its item is left out. To leave its folder out of `ProgramFiles` does not help, since Windows sets that variable anew for every program.
- The cases of the checks run against both engines through `runChecks` of [`checks.mjs`](../tests/helpers/engine/checks.mjs), which takes the pretend computer of a test (ADR-061). A Rust engine that `startEngine` starts with `pc` asks the test's process for it in the same way ([`pc-answers.mjs`](../tests/helpers/engine/pc-answers.mjs)). The cases of install runs and updates do so through `runnerOn` and `setupOn` of [`runs.mjs`](../tests/helpers/engine/runs.mjs) (ADR-062).
- For Windows window control (SPEC 3.3), build with stable Rust (MSVC), the Windows SDK and .NET 8 SDK. Before trying the install rows from source run `npm run build:control`. Desktop builds include this step. Run the checks listed in `structure.json` from each component's root. For live changes use only documents the user named as disposable, and verify the original object count after a single undo. Check a separate instance by PID. Leave host startup and shutdown to the user.
- After installing the Rhino row and restarting Rhino with a document, before opening the script editor, set `ACCOUNTSWITCH_TEST_RHINO_PID` to the target PID from the [installed sender](../setup-content/claude/skills/app-control/SKILL.md). Run `node --test tests/control-rhino.test.mjs` to check Python 3 and C# read-only, then unset the variable.
- A dev build runs on a scratch `ACCOUNTSWITCH_DATA` (CLAUDE.md, Environment).
- Do not run `npm run build:installer` output on this PC: it would replace the installed copy. Use the portable build in `release\app`.
- The shell's single-instance mutex is per Windows session, not per data folder. While the installed copy runs, `release\app\AccountSwitch.exe` only brings the installed window forward, so the old version is on screen. Ask the user to quit the installed copy from its tray menu first, and start it again afterwards; or, when that copy must stay open, build the shell from a copy of `src/desktop/shell` in `.build/` with other names for the mutex and the two events (`Program.cs`), the Run value (`DesktopSettings.cs`) and the program, and give it the built engine with `ACCOUNTSWITCH_ENGINE`.
- At start the shell writes or deletes the Windows Run entry `AccountSwitch` from `desktop.json` in its data folder. A scratch data folder defaults to autostart off, so a dev window deletes a real entry; a copy of real data with autostart on points the entry at the dev build. Before a dev window on a PC with autostart on, note the entry and restore it afterwards.
- The checks of a dev window read this PC's programs and sign-ins. For pictures, give it a scratch `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR` and `GH_CONFIG_DIR` too, so that no account shows.
- To try the hooks for waiting questions (SPEC 3.11, ADR-045), run `node scripts/dev-question-news.mjs`: real sessions of Claude Code with a receiver on this computer, never with a change to `~/.claude/settings.json`. Run it again when a new Claude Code changes its hooks; its header says what it prints. Do not press the switch in a dev build with the real home folder.
- To try the notice about a short account in a real session (SPEC 3.11, ADR-048), write an invented `low-usage/account.json` into a scratch `ACCOUNTSWITCH_DATA`, in the form of `LOW` in `tests/low-usage.test.mjs` with the number of a running process, and start `claude -p --settings <file>` with a file that holds only the hook. `~/.claude/settings.json` stays as it is. To try the reading that a prompt causes (SPEC 2.3), start the engine with `startEngine`, a scratch home, a stand-in for the usage address (`addresses`) and `logins: 'files'`, which leaves the macOS keychain alone; never ask the real address.
- Installs are tested in **Windows Sandbox** (Windows 11 Pro feature "Windows Sandbox"; enabling it needs an administrator and a restart, ask the user first). A `.wsb` file maps the portable build read-only. The sandbox resets on close. The steps of a first real install, on Windows and on a Mac: [`install-trials.md`](install-trials.md).
- Test retired plugin removal with a simulated PC. Do not run it against a live installation during development.

## 3. Making a release

Who releases, when, and what is asked first: CLAUDE.md, "Merging and releasing". The steps:

1. Everything the release holds is merged to `main`.
2. For a change of account switching, on a portable build over a copy of the data folder: the accounts are listed, 사용 switches, an expired account signs in again, a signed-out added account is removed, the auto switch turns on and off, the usage bars show.
3. Raise `version` in `package.json` and `package-lock.json` (`npm version <x.y.z> --no-git-tag-version`) through a pull request. README changes only when what a newcomer needs to know changed. Run everything on that branch (`gh workflow run release.yml --ref <branch>`), and merge it when the run passed and `main` has not moved since: its files are then the ones that are tagged.
4. Tag that commit `v<x.y.z>` and push the tag. `.github/workflows/release.yml` refuses a tag that differs from `package.json`, builds on Windows and macOS, and publishes one release with the installers and the update packages of both (Velopack; Sparkle's `appcast.xml`).

   | Job | What it does |
   |---|---|
   | `proof` | looks whether every test job has already passed, in a run by hand, on exactly the same files (the same git tree). If so, `tests` and `engine` are left out; if it cannot tell, they run |
   | `tests` | types, folder rules and all tests on both systems |
   | `engine` | checks `src/engine` on both systems |
   | `windows`, `mac` | build, start what was built, keep the files as artifacts |
   | `publish` | waits for all of them, puts the files of both systems into a draft, which nobody else sees, compares every file with the one that was built, and only then publishes |

   All but the last run side by side; when one fails, nothing is released. When `publish` fails halfway it leaves the draft: delete it with `gh release delete <tag>`, and run that job again.
5. Wait for the run. `windows` and `mac` open the app once as it is and once without the Rust engine, and keep a picture of the screen each time (artifacts `windows-window` and `macos-window`): look at them. On Windows the step fails when the window shows no page within a minute. `windows` also has Defender scan both engines and the installer with today's list. That stops nothing: read what it says in the step "Scan with Defender". The run by hand of step 3 keeps the same pictures and releases nothing.
6. Installed copies update by themselves within about six hours (SPEC 2.4), so a faulty release reaches everyone: a fix is a new version, never a moved tag.
7. Tell the user what changed and what to do.

## 4. Removing cleanup code

Cleanup code removes or rewrites what an earlier AccountSwitch version left on a PC: settings, files or connections the current version no longer writes (for example `src/core/setup/shared-mcp.ts`, and `sharedMcp` and `retiredFiles` in `setup-manifest/check.jsonc`). Code that tidies another program's own leftovers is not.

- Each such file, or block in a larger file, starts with one line: `Cleanup for versions before X.Y.Z, shipped in vA.B.C on YYYY-MM-DD; remove after YYYY-MM-DD`. `vA.B.C` is the first release tag that holds it (`git tag --contains <commit> --sort=creatordate`), its date is that tag's, and the removal date is six months later.
- After that date, delete the code with its uses, tests and SPEC text in a pull request of its own. A PC that skipped every update for those six months keeps the leftovers.
