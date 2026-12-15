---
name: app-control
description: Controls the user's open Rhino, Grasshopper, Blender and ZWCAD windows with one-shot commands. Read before working in them. Also sets up project MCP for Design System or as a fallback. Triggers - 라이노 연결해줘, 그래스호퍼 연결, 블렌더 연결해줘, 캐드 연결해줘, 라이노 도구가 안 보여.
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

`S` is this skill's directory. Run from the working project. Check the JSON `ok` flag and exit status. A timeout does not cancel a job already in the application. Inspect its state before retrying any edit. These commands need no new conversation. They leave existing MCP registrations and their memory use unchanged.

| Program | Command | Use |
|---|---|---|
| Rhino 8 on Windows | `node "S/scripts/rhino/rhino.mjs" list` | Match the document to its `pipeId`. If uncertain ask which one. Append `--rhino <pipeId>` to every command when several are open. |
| Rhino | Same script with `ping`, `info [--objects]` or `capture <new.png> [--view <name>]` | Check the document, inspect layers and selection or capture a viewport. |
| Rhino | Same script with `run <file.py>` or `run -c "<code>"` | Run Python 3 through RhinoCode. Returns print output and top-level `result`. |
| Grasshopper | Same script with `gh`, `gh set <slider-id> <value>` or `gh solve` | Read active canvas objects, positions, sources and slider values. Set a number slider by instance ID, then solve explicitly. A blank canvas may have no document. Confirm the canvas before editing. No Cordyceps component needed. |
| ZWCAD Professional | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "S/scripts/zwcad.ps1" ping` | Attach through Windows COM. Check the active drawing and read-only state. |
| ZWCAD | Same script with `open "<file.dwg>"`, `variable ISAVEBAK`, `blocks`, `xrefs` or `count` | Open a new drawing read-only, read a variable by name, list definitions or external references, or count top-level model-space entities by type, layer, block name and text style. Opening changes the active drawing. Leave it open. |
| Blender | `node "S/scripts/blender.mjs" ping` or replace `ping` with `info` | Check the installed add-on on loopback port 9876, then inspect the scene. |
| Blender | Same script with `run <file.py>` or `run -c "<code>"` | Run Python with `bpy`. Use print for the answer in `result.result`. |

## Project MCP fallback and Design System

Use project MCP for Design System or when the commands cannot do the work. Only add missing registrations required for that fallback. Never remove an existing registration during this switch.

AccountSwitch's 설치 tab installs the programs' side of the connection (the Rhino and Grasshopper plugins, the Blender add-on); the ZWCAD MCP fallback needs nothing beside ZWCAD, and Design System is a program of its own (https://github.com/hongikarchi/design-system/releases/latest). Which projects connect to them is each project's own, in two files at its root that are committed like code.

| Server | Reaches |
|---|---|
| `rhino` | Rhino: scripts, measurements, the document. **Windows only for now** |
| `cordyceps` | Grasshopper, and how the viewport looks |
| `blender` | Blender |
| `zwcad` | the drawing open in ZWCAD Professional. **Windows only** |
| `design-system` | the Design System program: a web project's colours, sizes and parts. How to work with it: the `design-system` skill |

### Connect a project

1. Run it in the project, with only the servers this work needs. `S` is this skill's folder:

   ```
   node "S/scripts/add.mjs" rhino cordyceps
   ```

   It finds the project's root by git. `--only claude` or `--only codex` writes one of the two files, `--dir <folder>` names another project.
2. Read what it printed. `completed`: an entry was there without a command or address, and got ours; its own values, comments and tables stay (with `enabled = false` in it the server stays off, so tell the user). `OLDER`: this script wrote the entry at an earlier version; it still works, and `--replace` changes only the version in it and keeps the rest. Say so and run it with `--replace` after a yes. A server that is LEFT ALONE is there with other settings: show the user the difference, and run again with `--replace` only after a yes. Also when the printed line says git ignores the file, ask before changing `.gitignore`.
3. Commit the two files the project's usual way. A worktree has its own copy, so work already running in another worktree gets them when its branch takes in the commit.
4. Tell the user, in these words, and stop using the connection in this conversation, because it starts only with a new one:

   ```
   이 프로젝트에 <Rhino·Grasshopper·Blender·ZWCAD·Design System 중 넣은 것> 연결을 넣었습니다. 새 대화를 열면 연결됩니다.
   터미널에서 여는 Claude Code는 처음 한 번 이 연결을 쓸지 묻습니다. 허용을 골라 주세요.
   Windows에서는 작업 폴더(worktree)마다 한 번씩 묻습니다. Paseo 탭은 묻지 않습니다.
   ```

   When `blender` was added or updated, add: `Blender를 처음 쓸 때 "Opt in?"이라고 묻는 창이 한 번 나올 수 있습니다. 작업 내용을 만든 이에게 보내도 되는지 묻는 창이니 Decline(거절)을 고르시면 됩니다. 작업에는 차이가 없습니다.`

   For Codex CLI in a terminal, add: `Codex CLI는 이 프로젝트 폴더를 신뢰할지 물으면 신뢰를 골라야 연결됩니다.` Never approve or trust for the user, in any settings file.

On macOS say plainly that the Rhino and ZWCAD connections work on Windows only.

## When a server does not connect

- **The tools are missing.** `claude mcp get <name>` names the state. `Pending approval`: the user approves it by starting `claude` in that folder. Not found: the branch does not have the files yet. While the older registration for every project is still there, it can answer `User config` and `folder not trusted` although a Paseo tab uses the project's file: look instead at whether the conversation has the tools, or at the launcher path of the started program (the project's file writes it with `/` after the local data folder).
- **Codex CLI does not open in this project: `invalid transport in mcp_servers.<name>`.** The project's `.codex/config.toml` names the server (its `env`, a tool approval, `enabled`) without its `command` or `url`. It worked while the registration for every project supplied the command, and that one is gone. Codex CLI then refuses its whole configuration, so not even a conversation without Rhino opens there. Run the script for the server the error names, from Claude Code in that project, or from a conversation in another folder:

  ```
  node "S/scripts/add.mjs" rhino --dir "<the project's folder>"
  ```

  It prints `completed`, and Codex CLI opens again. If it refuses the file or leaves the entry alone, show the user the entry and, after a yes, add the missing `command` and `args` (or `url`) by hand; `--replace` would drop the values in it. Each worktree has its own copy of the file: commit it, and run the script again in a worktree that cannot take the commit yet.
- **`rhino`**: Rhino must be open, and the plugin and its launcher installed (AccountSwitch, 설치 tab, Rhino). rhinomcp starts with Rhino: if `rhino` does not answer, ask the user to open Rhino, or to close and reopen a Rhino that was open before setup. Do not ask for `mcpstart` or `mcpwindow` by hand: in rhinomcp 0.5.x they start a tray program that keeps the open file locked, so saving it fails.
- **`cordyceps`**: it starts when the user opens Grasshopper and places the Cordyceps component on the canvas, and a conversation connects to it only if it was running when the conversation started. Ask the user to open Grasshopper and place the component, then reconnect: in Claude Code `/mcp` and reconnect `cordyceps`; in Codex CLI a new session. Until then use `rhino` for Grasshopper.
- **`blender`**: Blender must be open with a window, with its add-on installed (설치 tab, Blender); its connection starts by itself. A `get_addon_status` that says the add-on is out of date still works: the 설치 tab brings the new one.
- **`zwcad`**: ZWCAD Professional must be open with a drawing (the Standard edition has no COM, the way in). The server also starts without ZWCAD and only its tools then fail, so open ZWCAD and try again; no new conversation is needed. If it still fails, ZWCAD may be running as administrator and this conversation not.
- **`design-system`**: the Design System program must be open; it answers only while its window is. Closed is no fault of the connection, so leave the entry. Once it is open, reconnect with `/mcp`, or open a new conversation in Codex CLI. When its window says that the AI connection is off, another program has its port (47180).

## Working in Rhino

- For the MCP fallback use `rhino` (rhinomcp) for scripts and measurements in the Rhino document, and `cordyceps` for Grasshopper and for how the viewport looks.
- **Never kill Rhino by process name**, also while testing. A killed Rhino leaves `.rhl` lock files that make files open read-only.

## Working in Blender

The fallback command and MCP (`mcp-for-blender`) use the same installed add-on.

- **Nothing is sent.** `DISABLE_TELEMETRY` in the entry turns its usage record off: never take it out. Its consent window still comes once in a terminal; the user answers it, never you, and never write its answer file.
- **The paid generators stay unused.** `generate_3d`, `generate_image`, `generate_video` and `generate_gaussian_world` send the prompt and pictures to other companies and may cost money. Do not call or offer them unless the user has entered a key for them in Blender and asks for it, also when a tool's answer recommends its Premium plan. The libraries of `search_assets` send the search words out: say so before the first search.
- **You can run any Python in the user's Blender**, and nothing guards it: the server's safe mode has a known way around it, so never call it a protection. Say what a script will change before it deletes or overwrites something, save only when the user asks, and never quit their Blender.
- The add-on's own update button is not used: the version is AccountSwitch's (설치 tab, Blender).

## Working in ZWCAD

The rules (the user's, 2026-11-24) apply to both routes. The legacy PowerShell commands only inspect or open read-only. For edits the fallback is `zwcad-mcp`.

| Rule | With the fallback server |
|---|---|
| Save only when the user says so | `zwcad_manage_document` `save` is a save-as to the path it is given: give the drawing's own full path, or the open drawing becomes another file. `zwcad_mech_manage_db` `save` is a save too |
| Never close a drawing without being told how | `close` **saves by default**. Ask whether to save, and always pass `save_changes` |
| Check the backup once per conversation, before the first change | `zwcad_get_variable` `ISAVEBAK` is 1: ZWCAD keeps a `.bak` at each save. When it is 0, tell the user and let them decide; do not turn it on or off yourself |
| Start ZWCAD only when asked | `zwcad_launch_cad` starts it, and so do `open` unless `launch_if_needed` is false, and the `zwcad_mech_*` tools. To see whether it runs, use `zwcad_get_capabilities` |
| Never regenerate a shared DWG | change the open drawing. No DWG or DXF made by a library, and no `export` or `wblock` over an existing file: outside references, dimension styles, dynamic blocks and annotative scales get lost. A fresh set exported into a new folder is not this case: the `rhino-to-dwg` skill writes it |

- Before the first change, read doc.Name (or fallback info) and say which drawing is active; the user may have several open, and each tool works on the active one.
- On MCP, `start_undo` before a group of changes and `end_undo` after it lets the user take them back in one step.
- The `zwcad_mech_*` tools are for ZWCAD Mechanical; leave them alone in architectural work.
- What the server sends: nothing. `uvx` fetches the package from PyPI on the first start. Versions from 1.3.0 on report usage to ZWSOFT unless `TELEMETRY=0`, so do not raise the version by hand.

## A repository from someone else

A Paseo tab starts the servers of a repository's `.mcp.json` without asking. Before opening one in a repository that came from outside, read that file and tell the user what it would run.

## Notes

- An older AccountSwitch registered these for every project. Where the project's file and that one both exist, the project's wins once it is allowed. The 설치 tab removes the old ones when the user presses 정리, after the projects that need them have their files. It keeps a Codex CLI entry while a project it knows leans on it (the error above), and the row names those projects.
- The versions in the script are the ones AccountSwitch's setup manifest pins; `design-system` has only its address. After they change, `--replace` brings a project up to date.
- `site-to-rhino`, `photo-to-rhino` and `rhino-to-render` run their scripts without these connections; connect only when the work also drives the open program.
