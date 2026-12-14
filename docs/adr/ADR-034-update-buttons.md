# ADR-034 Installed programs are updated from the 설치 tab, only on a press, by their publishers' own installers

Status: accepted, 2026-12-14 (#27; SPEC 3.2, 3.3, 3.4, 3.13). Follows ADR-002 and ADR-006.

## Context

The wizard installs what is missing and leaves what is there alone, so a program stays at the version of the day it was installed, without its security fixes. The user accepted the design on #27 with its five recommendations.

## Findings

Measured on a throwaway Windows Server of GitHub, 2026-12-14, with each program at an older version and a process of it running:

| Update | With the program running | With nothing running |
|---|---|---|
| Node 24.15 to 24.24, the MSI with `/passive /norestart` | exit 0, and **Windows Installer closed the running `node.exe`** (Restart Manager); the same with `MSIRESTARTMANAGERCONTROL=Disable` | exit 0 |
| the same with `MSIRMSHUTDOWN=2` | exit 0, the running `node.exe` goes on, the new one is in place | – |
| Git 2.54 to 2.56.1.2, the installer or winget | exit 1 (winget `0x8A150006`), nothing changed, nothing closed | exit 0 |
| Codex CLI, `npm install -g` | exit 0; npm moves the old copy aside and leaves it until the next install | exit 0 |
| uv, the install script | exit 1 with `uv.exe` or `uvx.exe` running, nothing changed | exit 0 |
| uv, `uv self update` | exit 0 with only `uv.exe` running; exit 2 with `uvx.exe` running, nothing changed | exit 0 |

- Codex CLI, wrangler and vercel, installed with `npm install -g`, still run after Node was updated: they live in `%APPDATA%\npm`, outside Node's folder.
- winget is behind its publishers: it had GitHub CLI 2.106.1 when GitHub had 2.107.0, and Node 24.22.3 when nodejs.org had 24.24.0. Its `OpenJS.NodeJS.LTS`, the id of our install, takes a Node 24 to 26.
- winget's list of updates is a table in the language of Windows, not data.
- Git's installer starts without elevation (`asInvoker`) and asks for it itself.
- On a PC in daily use most of these programs are always running: Claude Code, Codex CLI and Paseo keep `node`, `uvx` and Git's `bash` open for their tools.

## Decision

- **Seven programs, Windows first:** Git, GitHub CLI, Node.js, uv, Codex CLI, wrangler, vercel. Programs that update themselves are left to it (Claude Code, Paseo, ego lite, Slack, Rhino's packages); Blender, Python 3.13 and the Python packages stay as 3.3 says. macOS is a later round, because its installs work another way.
- **Nothing is updated without a press.** 업데이트 on a row, or 모두 업데이트 when two or more have news. 전체 설치 never updates.
- **The newest version comes from the publisher, after the check,** so the check is not slower. A lookup that fails shows nothing.
- **Git, GitHub CLI and Node come from their publisher's installer with its stated SHA-256, not from winget.** This changes the draft, which had winget first: winget would leave a row at an older version than the one it shows, and takes Node to another major version. One installer also means one permission window.
- **Node stays within the major version in use.** It gets the security fixes, and a project is not moved to another Node by a press that says 업데이트.
- **A program in use stops its update,** and the row says what to close. Nothing is closed for the user. The MSI also gets `MSIRMSHUTDOWN=2`, so a program that starts after the look is not closed either.
- **uv updates itself** (`uv self update`), because its install script fails whenever any uv runs.

## Consequences

- With Claude Code or Paseo open, Node and Git are usually in use, so their update means closing those first. The user chose this over updating under running programs.
- A program installed another way (scoop, nvm) shows its news without a button.
- There is no way back to the version before.
