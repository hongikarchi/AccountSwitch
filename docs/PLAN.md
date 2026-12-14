# Plan for 0.3.0 (Windows)

Order is chosen so the riskiest unknowns are measured early and every milestone leaves a working app. Each milestone ends with the checks in §3 and a note on its GitHub issue.

## 1. Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Docs: SPEC, DESIGN, PLAN, ADR, CLAUDE.md | Committed on a branch when the user asks |
| M1 | Design system and redesign of the 계정 tab, theme toggle, header with tabs | Light and dark screenshots at 480 px and 1100 px match DESIGN; `src/core` and `src/server` unchanged |
| M2 | Setup engine, read only: manifest, checks, PATH re-read, `GET /setup`, `POST /setup/check`; 설치 tab shows the stepper with real status | Correct status on the development PC (most items present) and in Windows Sandbox (nothing present) |
| M3 | Installs, in this order: base (`git`, `node`, `uv`, `python`, `env`, `py-packages`), then `claude`, `codex`, Blender group, Rhino group | Each item installs in Windows Sandbox from nothing (winget missing there, so the fallback path is exercised), re-check reports it installed, a new cmd window finds it on PATH |
| M4 | Launcher: shell bridge, folder dialog, `cmd /K` running Claude Code or Codex CLI | Opens both in a folder with a Korean name and spaces |
| M4b | Paseo 열기 and 터미널 열기 (SPEC 4, 4.1, #45): `launcher.pick`, `launcher.show-paseo`, engine route, program popover | With Paseo, Paseo 열기 on a scratch git folder with a Korean name, spaces and `&` registers one workspace, creates no agent, and brings the Paseo window forward; a second press adds no second workspace; with an agent in that workspace the window shows it. 터미널 열기 asks Claude Code or Codex CLI (no popover with one installed) and opens the terminal as in M4; without Paseo both buttons show, and Paseo 열기 shows the install line whose 설치 탭으로 goes to the 설치 tab. Test workspaces and projects are deleted afterwards |
| M5 | Logo and icons | Approved concept, hand-drawn SVG, ICO and tray icons legible at 16 px on light and dark taskbars |
| M6 | Release 0.3.0 | §4 checklist passed, user confirms, tag pushed |
| CAD | ZWCAD card and project connection (#8, ADR-004) | On a PC with ZWCAD Professional the card says 설치됨 and the row its release, with ZWCAD closed before and after the check. With `ISAVEBAK` 0 saved, the row says so. In a project with the `zwcad` entry, a new conversation reads the open drawing and changes it, saves only when told, and asks before closing |
| Later | Terminal per account | – |
| macOS | Programs on the 설치 tab (#31, SPEC 3.12, ADR-016): base group, Claude Code, Codex CLI, Paseo; then the Rhino and Blender groups once measured on a Mac | The first real install run on macOS (§2) passes on the user's Mac |

M1 goes first because the wizard screens are built from the same components. M2 before M3 because checks are read-only and safe to run anywhere.

## 2. How to test without harming this PC

- Run dev builds with `ACCOUNTSWITCH_DATA` pointing to a scratch folder. Do not press 사용 in a dev build unless the test is about switching: it changes the real `~/.claude` and `~/.codex` logins.
- Do not run `npm run build:installer` output on this PC: it would replace the installed 0.2.1. Use the portable build in `release\app`.
- The shell's single-instance mutex is per Windows session, not per data folder. While the installed copy runs, `release\app\AccountSwitch.exe` only brings the installed window forward, so the old version is on screen. Quit the installed copy from its tray menu first, and start it again afterwards.
- At start the shell writes or deletes the Windows Run entry `AccountSwitch` from `desktop.json` in its data folder. A scratch data folder defaults to autostart off, so a dev window deletes a real entry; a copy of real data with autostart on points the entry at the dev build. Before a dev window on a PC with autostart on, note the entry and restore it afterwards.
- Installs are tested in **Windows Sandbox** (Windows 11 Pro feature "Windows Sandbox"; enabling it needs an administrator and a restart, ask the user first). A `.wsb` file maps the portable build read-only. The sandbox resets on close.
- Rhino cannot be licensed in the sandbox: there, test the "Rhino 8을 먼저 설치하세요" path; test plugin detection on this PC, where both plugins are installed.
- Never kill Rhino or Blender by name (CLAUDE.md).

### First real install run (#1), in order

Everything in M3 has so far run against fakes only. Windows Sandbox proves:

1. The portable build with a scratch `ACCOUNTSWITCH_DATA`: a check reports everything missing and PATH comes from the registry.
2. Base group in auto mode. winget is absent, so ENOENT leads to each fallback: Git, Node MSI, Python. One fallback passes its hash check on the real file.
3. Node `spawn` of the Git and Python installers works, with no error 740 and no blocked hidden window. `/norestart` is accepted by the Python bundle; note its exit code when a restart is pending.
4. Downloads pass the allowlist on the real redirects: github.com to release-assets, claude.ai to downloads.claude.ai, astral.sh.
5. The `uv` and `claude` scripts work through `iex` on the saved copy with `-NonInteractive`. Record whether `claude.exe install` writes `~/.claude.json`; if it does not, drop the lock from that step (it can hold the account lock for up to 15 minutes, SPEC 3.7).
6. `codex` installs through `node npm-cli.js`.
7. `py-packages` installs. Note whether `rtree` builds on 3.13.
8. `env`: the read-PATH script runs for real, the value stays `REG_EXPAND_SZ` with other entries untouched, the policy is `RemoteSigned`, `PYTHONUTF8=1`.
9. A new `cmd` window finds git, node, uv, uvx, py, claude and codex.
10. Blender group: MSI fallback, then the add-on command on 5.2.3. `userpref.blend` lists the module, the telemetry preference is off, existing preferences survive. `copy_prev` works under `-b` and old settings arrive; note how far back it accepts a version folder. Note the `DisplayName` of an LTS Blender if one can be installed.
11. No run registers an MCP server: `~/.claude.json` and `~/.codex/config.toml` hold the same servers before and after. On a PC set up by 0.3.27 or older, 정리 removes `rhino`, `cordyceps` and `blender` from both after its question, leaves every other server, and the backup holds the removed ones. With a project Codex CLI knows whose `.codex/config.toml` has only `[mcp_servers.rhino.env]`, Codex's `rhino` stays and the row names the project; after the skill's script ran there, 정리 takes it and Codex CLI opens in the project. In a project with the files of `mcp-in-project`, a new conversation reaches Rhino and its server's source is the project.
12. Rhino missing: `rhino` is `needs-user`, its plugins and settings are `skipped`, and the run finishes.
13. Cancel during a slow install: the tree dies after the grace period, and only that tree. Quit during a run: the dialog, then a gentle stop.
14. The log has no tokens and no environment values. Note timings.
15. Paseo (#23): winget is absent, so the `Paseo-Setup-<version>-x64.exe /S /currentuser` fallback runs. It lands in `%LOCALAPPDATA%\Programs\Paseo` with no prompt and does not start Paseo. Start Paseo once, quit it, and `paseo-settings` then turns `keepRunningAfterQuit` on; Paseo's 설정 → 데몬 shows it on. With Paseo running, `paseo-settings` is `needs-user` and the file is unchanged.

The Sandbox cannot prove these; they need the user on a real PC:

- 아니요 on a real prompt for `msiexec` and the Python bundle (1602 or 1223, SPEC 3.6). Reports say the Sandbox runs without a prompt.
- Yak installs on a PC where Rhino is licensed.
- Rhino parts 2 and 3 (SPEC 3.8, #3, left out of the wizard for now): set the startup commands once in Rhino Options, close Rhino, diff the settings file; make the starter `.gh` in a real Grasshopper session.
- Disable the add-on once and confirm the module name leaves `userpref.blend` (SPEC 3.3).

### First real install run on macOS (#31), in order

Every macOS step (SPEC 3.12) has run against fakes only; the read-only checks ran on one development Mac. No install is ever started on a development Mac by an agent: the user runs this, on a Mac (or a fresh user account on it) where the programs are missing.

1. `npm run build:mac`, then open `release/mac/AccountSwitch.app` with a scratch `ACCOUNTSWITCH_DATA`. The 설치 tab shows the first screen ("이 Mac을 준비할게요"), then the cards Claude Code, Codex CLI and Paseo; Rhino and Blender are not there.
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


## 3. Checks at the end of every milestone

1. `npm test`, `npm run typecheck`, `npm run format:check`.
2. `npm run build:desktop`, run `release\app\AccountSwitch.exe`, look at the window in light and dark.
3. Screenshots of changed screens (Playwright against `npm start`, or the window), compared with DESIGN.
4. File and structure check: no personal paths or names in the diff (public repo), docs match code (SPEC tables vs manifest).

## 4. Release checklist (M6)

- Version `0.3.0` in `package.json`; README describes the 설치 tab, the launcher, and the new look.
- On an updated copy (portable build over a copy of the real data folder): accounts list, 사용 switches, 다시 로그인 on an expired account, remove a signed-out added account, auto switch toggle, usage bars.
- Fresh PC path in Windows Sandbox: auto mode end to end, then the launcher.
- Ask the user, then tag `v0.3.0`. GitHub Actions builds and publishes; installed copies update within six hours.
