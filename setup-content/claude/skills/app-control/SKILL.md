---
name: app-control
description: Controls open Rhino, Grasshopper, Blender and ZWCAD windows. 라이노 연결해줘, 그래스호퍼 연결, 블렌더 연결해줘, 캐드 연결해줘, 라이노 도구가 안 보여. Read before working in them. Also sets up project MCP for Design System and 알것.
---

# App Control

Use one command per request for a window the user has open. Read the program's working rules below first. For files outside that session keep using the existing headless workflows (rhinoinside, Blender background mode, ezdxf). If a program is closed, ask the user to open it. Never launch it as a probe.

## Windows first choice (AccountSwitch window control)

Use `%LOCALAPPDATA%\AccountSwitch\control\control.exe list rhino`
with rhino, zwcad or blender. Use the PID for the intended window. Ask when
ambiguous. Run `control.exe run rhino --pid 123 --lang python step.py`
with the matching PID and a UTF-8 source file (or - for stdin). Use python
or csharp for Rhino, csharp for ZWCAD, python for Blender. Inspect the active
document before edits. Keep the program-specific rules below on every route.

Send a whole modelling or drafting step in one request. Put edits in one
undo record where supported, close it in finally, and verify the result.
For ZWCAD use a single transaction with command-level undo marks, not the
unimplemented 2023 Database.Undo methods. Keep summaries short, write
captures and large lists to new files and return their paths. Check ok,
result, error and file. Only fall back to the commands below if the sender
is absent or reports NO_LISTENER before submission. Never retry an edit
on an execution error, timeout or lost response. Inspect state first.

| Host | Code and undo |
|---|---|
| Rhino 8 and Grasshopper | Python 3: print or assign result. C#: a method body with doc, returning a string. For edits use doc.BeginUndoRecord, require a nonzero serial, end it in finally and redraw. For Grasshopper use the open canvas and record changes with RecordUndoEvent on the affected objects. Never open a canvas just to probe it. |
| Blender | Python with bpy. Print or set result. For edits put # undo alone on the very first line to run one undoable operator. |
| ZWCAD | C# 5 body with doc, db and ed. Read with `return doc.Name;`. Wrap all changes in `Edit(tr => { /* use this transaction */ }); return "ok";` to lock, commit on success and close the undo mark. |

An empty list also means no listener. If there is no matching listener,
choose the intended window again on the fallback route. Never assume the
default COM object or socket is the same window. The reply is a string,
or the file field names a UTF-8 JSON reply above 64 KiB. The caller owns
result files. Never send credentials or run untrusted code. Any process
under this Windows user can use the connection.

## Commands

`S` is this skill's directory. Run from the working project. Check the JSON `ok` flag and exit status. A timeout does not cancel a job already in the application. Inspect its state before retrying any edit. These commands need no new conversation.

| Program | Command | Use |
|---|---|---|
| Rhino 8 on Windows | `node "S/scripts/rhino/rhino.mjs" list` | Match the document to its `pipeId`. If uncertain ask which one. Append `--rhino <pipeId>` to every command when several are open. |
| Rhino | Same script with `ping`, `info [--objects]` or `capture <new.png> [--view <name>]` | Check the document, inspect layers and selection or capture a viewport. |
| Rhino | Same script with `run <file.py>` or `run -c "<code>"` | Run Python 3 through RhinoCode. Returns print output and top-level `result`. |
| Grasshopper | Same script with `gh`, `gh set <slider-id> <value>` or `gh solve` | Read active canvas objects, positions, sources and slider values. Set a number slider by instance ID, then solve explicitly. A blank canvas may have no document. Confirm the canvas before editing. No Cordyceps component needed. |
| ZWCAD Professional | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "S/scripts/zwcad.ps1" ping` | Attach through Windows COM. Check the active drawing and read-only state. |
| ZWCAD | Same script with `open "<file.dwg>"`, `variable ISAVEBAK`, `blocks`, `xrefs` or `count` | Open a new drawing read-only, read a variable by name, list definitions or external references, or count top-level model-space entities by type, layer, block name and text style. Opening changes the active drawing. Leave it open. |
| Blender | `node "S/scripts/blender.mjs" ping` or replace `ping` with `info` | Only where the old add-on is still running on loopback port 9876. This script is unavailable after cleanup. |
| Blender | Same script with `run <file.py>` or `run -c "<code>"` | Run Python with `bpy`. Use print for the answer in `result.result`. |

## Retired project connections

Never use or add MCP for Rhino, Grasshopper, Blender or ZWCAD. If the one-shot scripts cannot do the work, ask the user to set up fast control in AccountSwitch's 설치 tab and restart the host. Do not reinstall old plugins.

When you encounter `rhino`, `cordyceps`, `blender` or `zwcad` in a project's MCP registrations, remove those entries from both files at the project root where present. Delete only those keys under `mcpServers` in `.mcp.json` and the matching `mcp_servers` tables in `.codex/config.toml`, including their nested settings and partial entries. Preserve Design System, 알것, other servers and unrelated settings. Review the diff and commit just this cleanup in that project's own commit. Leave user-wide settings to the user.

A partial entry can prevent Codex CLI from opening with `invalid transport`. In that case do this cleanup from Claude Code there or a conversation in another folder. Each worktree needs the commit.

## Project MCP

Use the `design-system` skill for a web project's colours, sizes and parts. [Design System](https://github.com/hongikarchi/design-system/releases/latest) runs separately. Use the `knowthings` skill to search office documents with 알것.

### Connect a project

1. Run this in the project. `S` is this skill's folder. Use `design-system` for Design System or `knowthings` for 알것 in place of `<server>`.

   ```
   node "S/scripts/add.mjs" <server>
   ```

   It finds the project's root by git. `--only claude` or `--only codex` writes one of the two files, `--dir <folder>` names another project.
2. Read what it printed. `completed`: an entry was there without a command or address, and got ours; its own values, comments and tables stay (with `enabled = false` in it the server stays off, so tell the user). A server that is LEFT ALONE is there with other settings: show the user the difference, and run again with `--replace` only after a yes. Also when the printed line says git ignores the file, ask before changing `.gitignore`.
3. After `add.mjs` (or Design System’s 이 프로젝트에 AI 연결, `connect_ai`), commit `.mcp.json` and `.codex/config.toml` and get them onto the default branch. The program writes the files but never commits them. Get the user's approval before committing or merging when project rules require it. A new Paseo workspace is a worktree with only committed files from that branch. Existing worktrees need to take in the commit.
4. Tell the user, using the program’s name, and stop using the connection in this conversation, because it starts only with a new one:

   ```
   이 프로젝트에 <프로그램 이름> 연결을 넣었습니다. 새 대화를 열면 연결됩니다.
   터미널에서 여는 Claude Code는 처음 한 번 이 연결을 쓸지 묻습니다. 허용을 골라 주세요.
   Windows에서는 작업 폴더(worktree)마다 한 번씩 묻습니다. Paseo 탭은 묻지 않습니다.
   ```

   For Codex CLI in a terminal, add: `Codex CLI는 이 프로젝트 폴더를 신뢰할지 물으면 신뢰를 골라야 연결됩니다.` Never approve or trust for the user, in any settings file.

### When a program does not connect

- Check `claude mcp get <server>`. For pending approval the user starts `claude` in that folder. If missing, check whether this branch has the registration.
- 알것 answers only while running. If either program is stopped, keep the entry and ask the user to reopen the program. Reconnect with `/mcp` or open a new conversation in Codex CLI.
- Since 0.6.0, Design System keeps answering from the tray when its window closes. Only 종료 in the tray menu stops it. When its window says that the AI connection is off, another program has its port (47180).

## Working in Rhino

- **Never kill Rhino by process name**, also while testing. A killed Rhino leaves `.rhl` lock files that make files open read-only.

## Working in Blender

Explain what a script will change before it deletes or overwrites something. Save only when the user asks, and never quit their Blender.

## Working in ZWCAD

- Start ZWCAD only when asked. The one-shot PowerShell script can inspect or open drawings read-only. Edits require fast control.
- Before changing anything, read `doc.Name` and tell the user which drawing is active. Check `ISAVEBAK` once per conversation before editing. A value of 1 keeps a backup at each save. If it is 0, tell the user and let them decide. Never change it yourself.
- Save only when the user says so. Never close a drawing without asking whether to save.
- Edit a shared DWG in place. Never regenerate it or overwrite it with an export, as this loses references, styles, dynamic blocks and scales. For a new set in a new folder see the `rhino-to-dwg` skill.

## A repository from someone else

A Paseo tab starts the servers of a repository's `.mcp.json` without asking. Before opening one in a repository that came from outside, read that file and tell the user what it would run.
