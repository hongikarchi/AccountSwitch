---
name: mcp-in-project
description: MCP in Project. Connects one project to Rhino, Grasshopper or Blender, so that Claude Code and Codex CLI reach the open program from that project's conversations and no other project starts the connection. A script writes the project's own connection files (`.mcp.json` and `.codex/config.toml`) with only the programs asked for and leaves everything else in them alone. Use the first time a project needs Rhino, Grasshopper or Blender, when the `rhino`, `cordyceps` or `blender` tools are missing from a conversation, or for 라이노 연결해줘, 그래스호퍼 연결, 블렌더 연결해줘, 연결 파일 넣어줘, 라이노 도구가 안 보여.
---

# MCP in Project

AccountSwitch's 설치 tab installs the programs' side of the connection (the Rhino and Grasshopper plugins, the Blender add-on). Which projects connect to them is each project's own, in two files at its root that are committed like code.

| Server | Reaches |
|---|---|
| `rhino` | Rhino: scripts, measurements, the document. **Windows only for now** |
| `cordyceps` | Grasshopper, and how the viewport looks |
| `blender` | Blender |

## Connect a project

1. Run it in the project, with only the servers this work needs. `S` is this skill's folder:

   ```
   node "S/scripts/add.mjs" rhino cordyceps
   ```

   It finds the project's root by git. `--only claude` or `--only codex` writes one of the two files, `--dir <folder>` names another project.
2. Read what it printed. A server that is LEFT ALONE is there with other settings: show the user the difference, and run again with `--replace` only after a yes. Also when the printed line says git ignores the file, ask before changing `.gitignore`.
3. Commit the two files the project's usual way. A worktree has its own copy, so work already running in another worktree gets them when its branch takes in the commit.
4. Tell the user, in these words, and stop using the connection in this conversation, because it starts only with a new one:

   ```
   이 프로젝트에 <Rhino·Grasshopper> 연결을 넣었습니다. 새 대화를 열면 연결됩니다.
   터미널에서 여는 Claude Code는 처음 한 번 이 연결을 쓸지 묻습니다. 허용을 골라 주세요.
   Windows에서는 작업 폴더(worktree)마다 한 번씩 묻습니다. Paseo 탭은 묻지 않습니다.
   ```

   For Codex CLI in a terminal, add: `Codex CLI는 이 프로젝트 폴더를 신뢰할지 물으면 신뢰를 골라야 연결됩니다.` Never approve or trust for the user, in any settings file.

On macOS say plainly that the Rhino connection works on Windows only for now.

## When a server does not connect

- **The tools are missing.** `claude mcp get <name>` names the state. `Pending approval`: the user approves it by starting `claude` in that folder. Not found: the branch does not have the files yet. While the older registration for every project is still there, it can answer `User config` and `folder not trusted` although a Paseo tab uses the project's file: look instead at whether the conversation has the tools, or at the launcher path of the started program (the project's file writes it with `/` after the local data folder).
- **`rhino`**: Rhino must be open, and the plugin and its launcher installed (AccountSwitch, 설치 tab, Rhino).
- **`cordyceps`**: Grasshopper must be open with the Cordyceps component on the canvas before the conversation starts; otherwise reconnect with `/mcp`.
- **`blender`**: Blender must be open, with its add-on installed (설치 tab, Blender).

## A repository from someone else

A Paseo tab starts the servers of a repository's `.mcp.json` without asking. Before opening one in a repository that came from outside, read that file and tell the user what it would run.

## Notes

- An older AccountSwitch registered these for every project. Where the project's file and that one both exist, the project's wins once it is allowed. The 설치 tab removes the old ones when the user presses 정리, after the projects that need them have their files.
- The versions in the script are the ones AccountSwitch's setup manifest pins. After they change, `--replace` brings a project up to date.
- `site-to-rhino` and `rhino-to-render` run their scripts without these connections; connect only when the work also drives the open program.
