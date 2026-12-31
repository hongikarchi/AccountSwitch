# Trying the real installs

For issues #1 and #31 only. How to test anything else is in `PLAN.md`, section 2.

## On GitHub's computers

`scripts/check-installs.mjs` installs everything for real on computers that GitHub throws away afterwards, and it refuses to run anywhere else. It first removes what the setup would install, then looks for itself, in a new terminal, at the programs, PATH, the log and the MCP connections. It also cancels a slow install and runs everything a second time.

```
gh workflow run release.yml --ref <branch> -f run=installs-node
```

`installs-rust` asks the Rust engine instead. Three computers work at the same time: Windows with winget, Windows without it (each program's own download) and macOS. The table is in the summary of the run; the log of the setup is in the job when something is wrong.

It leaves out Rhino, ZWCAD, their fast control and the old MCP items, and signs in nowhere. The rest is for a person, because of what these computers are:

| On GitHub's computers | So |
|---|---|
| The items from GitHub (`gh`, Paseo, Design System and others) can fail with `DOWNLOAD_FAILED`: GitHub tells an address its newest versions 60 times an hour, and the computers share addresses | not a fault when the row "GitHub's answers left" is at 0 or near it; run it again |
| Windows Server, and an administrator without prompts | nothing about Windows 11 or a pressed 아니요 |
| No window is opened | `paseo-settings` stays `needs-user`, and without winget `ego-lite` too; the table counts both as right |
| The Mac has Apple's developer tools | `git` is left out there |

## Windows (#1), for a person

On a PC or in Windows Sandbox (what has run and what has not is in the issue):

1. The portable build opens its window on Windows 11 with a scratch `ACCOUNTSWITCH_DATA`, and the check reports what is missing.
2. Record whether `claude.exe install` writes `~/.claude.json`; if it does not, drop the lock from that step (it can hold the account lock for up to 15 minutes, SPEC 3.7).
3. Note the exit code of the Python bundle when a restart is pending.
4. On a PC with Blender 5.2, Blender and its preferences stay unchanged.
5. On a PC set up by 0.3.27 or older, 정리 removes `rhino`, `cordyceps` and `blender` from `~/.claude.json` and `~/.codex/config.toml` after its question, leaves every other server, and the backup holds the removed ones. With a project Codex CLI knows whose `.codex/config.toml` has only `[mcp_servers.rhino.env]`, Codex's `rhino` stays and the row names the project; after removing the old project entry, 정리 takes it and Codex CLI opens in the project.
6. Rhino missing: `rhino` is `needs-user`, its settings are `skipped`, and the run finishes.
7. Quit during a run: the dialog, then a gentle stop.
8. Start Paseo once, quit it, and `paseo-settings` then turns `keepRunningAfterQuit` on; Paseo's 설정 → 데몬 shows it on. With Paseo running, `paseo-settings` is `needs-user` and the file is unchanged.

The Sandbox cannot prove these; they need the user on a real PC:

- 아니요 on a real prompt for `msiexec`, the Python bundle and the C++ runtime (1602 or 1223, SPEC 3.6). Reports say the Sandbox runs without a prompt.
- In a disposable Windows installation, test #318 with Rhino and Blender closed. Verify all backups before checking the removed Yak packages, Blender scripts and launcher. Check fast control still works.
- Disable the add-on once and confirm the module name leaves `userpref.blend` (SPEC 3.3).

## macOS (#31), for a person

What has run and what has not is in the issue. No install is ever started on a development Mac by an agent: the user runs this, on a Mac (or a fresh user account on it) where the programs are missing.

1. `npm run build:mac`, then open `release/mac/AccountSwitch.app` with a scratch `ACCOUNTSWITCH_DATA`. The 설치 tab shows the first screen ("이 Mac 준비"), then the cards Claude Code, Codex CLI and Paseo; Rhino and Blender are not there.
2. 점검만: what is already on the Mac reads 설치됨 with its version, wherever it came from (Homebrew, nvm). No window from Apple opens during a check.
3. Git on a Mac without the Command Line Tools: the check says missing, 설치 opens Apple's window, the row says to press 설치 there, and 다시 확인 afterwards reads 설치됨.
4. During the whole setup no password is asked. Afterwards the 계정 tab finds Claude Code and Codex CLI without a restart of the app.
5. Paseo opens without a Gatekeeper warning. After one start and quit of it, `paseo-settings` turns the setting on; with Paseo running it is `needs-user` and the file is unchanged.
6. Quit during a slow install (메뉴 막대의 종료 and ⌘Q): the question shows with 아니요 as the default; 아니요 keeps the run going; 끝내기 stops it gently. Closing the window asks nothing.
