## 4. Launcher

- Buttons at the bottom of the 계정 tab, left of 새로고침 (Windows only, in the desktop window and in a browser): **Paseo 열기** (4.1) and **터미널 열기** (user, 2026-11-26). Both are always shown, with or without Paseo (user, 2026-11-26).
- Both are disabled while neither Claude Code nor Codex CLI is installed, with "설치 탭에서 Claude Code나 Codex CLI를 먼저 설치하세요.".
- **터미널 열기** first asks which program, in a small choice popover with **Claude Code** and **Codex CLI**, the programs' official names (#155), listing only the installed ones. With only one installed there is no popover. Then it works as the rest of this section says for that program.
- Choosing a program opens the system folder dialog at once (`IFileOpenDialog` with `FOS_PICKFOLDERS`, the same dialog VS Code uses); choosing a folder opens the terminal. There is no list of recent folders. The dialog itself starts where it was last used. Closing the dialog does nothing.
- Launch: `cmd.exe /K` with `WorkingDirectory` set to the folder and the resolved program path as the command, so no `cd` is needed and the window stays open after the program exits. Window title `Claude Code - <folder name>` or `Codex - <folder name>`. The terminal uses the login currently in use (the 사용 account of that service).
- Only the engine finds the program and opens the terminal (ADR-037); the desktop shell only shows the folder dialog. Before asking for the dialog the page looks at `GET /api/v1/launcher` again and, when the program is no longer installed, shows the `CLI_UNAVAILABLE` message instead.
- Page to shell: WebView2 `window.chrome.webview.postMessage({ type: 'launcher.pick', provider })` with `provider` `claude-cli` or `codex-cli`. The shell shows the dialog (title "Claude Code를 열 폴더 선택" or "Codex를 열 폴더 선택") and answers `{ type: 'launcher.picked', folder, provider }`, as for Paseo (4.1); a closed dialog answers nothing. The page then calls `POST /api/v1/launcher/open` and shows its failure under the buttons. The shell's own failures are `{ type: 'launcher.failed', reason }`. The shell accepts messages only from the app's own page origin.
- In the browser (`npm start`), where there is no shell, the folder dialog is a text field for a path (after the program popover), sent to the same route.
- macOS has no launcher: the page shows the buttons only on Windows, and the route answers `UNSUPPORTED_PLATFORM`.

Engine routes (session cookie and origin rules as every other route):

| Method, path                 | Body                   | Answer                                                                     |
| ---------------------------- | ---------------------- | -------------------------------------------------------------------------- |
| `GET /api/v1/launcher`       |                        | `{ platform, installed: { 'claude-cli': boolean, 'codex-cli': boolean } }` |
| `POST /api/v1/launcher/open` | `{ provider, folder }` | `{ folder }` with the normalized path. Windows only                        |

Reasons, in the engine's `{ code }` (HTTP 409) and, for the shell's own two, in `launcher.failed`:

| Reason                 | Meaning                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLI_UNAVAILABLE`      | the program does not resolve                                                                                                                         |
| `FOLDER_NOT_FOUND`     | not an existing folder                                                                                                                               |
| `FOLDER_INVALID`       | not a full local path (`C:\…`), or characters no folder name can have                                                                                |
| `FOLDER_NETWORK`       | a `\\server\share` path; `cmd` cannot start in one and would silently fall back to the Windows folder, so it is refused. A mapped drive letter works |
| `LAUNCH_FAILED`        | Windows could not start `cmd.exe` there                                                                                                              |
| `UNSUPPORTED_PLATFORM` | engine only: not Windows                                                                                                                             |
| `DIALOG_FAILED`        | shell only: the folder dialog could not open                                                                                                         |
| `BUSY`                 | shell only: a dialog or launch is already under way                                                                                                  |

Launch details, in the engine (`src/engine/src/launcher.rs`):

- The command line is a fixed string; the folder and the program path are never part of it, so a folder name with `&`, `^`, `%` or `!` cannot run anything. The folder travels as the working directory. The title and the program path travel in `ACCOUNTSWITCH_LAUNCH_TITLE` and `ACCOUNTSWITCH_LAUNCH_PROGRAM`, expanded only inside quotes, which `cmd` does not parse again.
- A hidden `cmd.exe` runs `start "<title>" "%ComSpec%" /D /S /V:OFF /K ""<program>""`. `start` is what gives the terminal its own console and sets the title without a `title` command, whose text `cmd` would parse. It also works from an engine that has a hidden console or shares the user's terminal.
- `cmd.exe` and the program are always absolute paths: `cmd` looks in the current folder first, and the chosen folder is untrusted, so a `claude.exe` inside it must not run. `/D` skips `AutoRun` commands, which could change the folder; `/V:OFF` keeps `!` literal.
- Environment for Claude Code: the same removal as for every start of Claude Code (`foreign_logins` in `src/engine/src/programs.rs`: `ANTHROPIC_*`, `CLAUDE_CODE_*`, `CLAUDE_CONFIG_DIR`, `CLAUDE_AGENT_SDK_*`, `CLAUDE_ENV_FILE`) plus `CLAUDECODE`, so a value inherited from another session cannot pin the terminal to one account or refuse to start. `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` is then set, because Claude Code otherwise replaces the window title.
- Environment for Codex CLI: the same removal as for every start of Codex CLI (`foreign_logins`: `OPENAI_*`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `CODEX_AUTH_*`, `CODEX_THREAD_ID`, `CODEX_INTERNAL_*`, `CODEX_HOME`, `CODEX_CONFIG_*`) plus `CLAUDECODE`. `program()` finds the binary inside the npm package, not npm's wrapper script, so when the program lies in that package the terminal gets what the wrapper would set: `CODEX_MANAGED_BY_NPM=1` and `CODEX_MANAGED_PACKAGE_ROOT`.
- The program is `program()` in `src/engine/src/programs.rs`, the same answer as `installed` in `GET /api/v1/launcher`. The terminal gets the engine's own `PATH`, which setup rebuilds from the registry after every install item and before every check (3.5).
- Before posting `launcher.picked` the shell calls `AllowSetForegroundWindow(ASFW_ANY)`, because the engine, not the window holding the foreground, starts the terminal, and Windows would otherwise keep it behind.

### 4.1 Paseo 열기 (#45)

**Without Paseo** on the PC, pressing **Paseo 열기** opens no dialog. The line under the buttons says "Paseo 없음" with two text buttons: **설치 탭으로** switches to the 설치 tab and scrolls to Paseo's step when the checklist shows it, and 닫기. Nothing installs on its own (CLAUDE.md rule). Once Paseo is found (the page looks again every few seconds while it is missing), the line goes away and the button works as below.

When Paseo's desktop app is on the PC, **Paseo 열기** registers the chosen folder in Paseo and brings the Paseo window forward on it. It sends no first message and creates no agent: the user types the first request in Paseo, and picks Claude Code or Codex CLI and the model in Paseo's own composer, which remembers the last choice. AccountSwitch has no model select (user, 2026-11-26). Why: ADR-012 (replacing ADR-010's first message and model list).

**What Paseo allows (measured, Paseo 0.17.4).** An empty new chat ("draft") exists only inside the Paseo window. From outside, `Paseo.exe` takes only an agent link `paseo://h/<serverId>/agent/<agentId>` (strictly: no query, three path segments) or a folder path. A folder path opens one more Paseo window on its last screen, not on that folder. Provider and model of the empty chat come from the window's own stored preferences; no link or CLI option sets them. So:

- When the folder's workspace already has an agent, the button opens that agent's link. The window shows the folder's workspace, where the `+` beside its tabs starts an empty chat.
- When it has none, the engine answers `window`, and the page asks the desktop shell to bring the Paseo window forward. On a folder opened for the first time the user then clicks the folder in Paseo's workspace list, and `+` beside its tabs to start a chat.

**Finding Paseo.** As in 3.11: the bundled CLI under `%ProgramFiles%\Paseo` or `%LOCALAPPDATA%\Programs\Paseo`, run as `Paseo.exe` with `ELECTRON_RUN_AS_NODE=1`, never through `paseo.cmd`. Every call has no shell and passes each value as its own argument, so a folder with Korean, spaces, `&` or `%` arrives as it is (measured). The CLI's environment drops `PASEO_AGENT_ID`, `PASEO_AGENT_CWD`, `PASEO_WORKSPACE_ID`, `PASEO_CLI` and `PASEO_DESKTOP_CLI`: measured, an engine started from inside a Paseo agent otherwise acts in that agent's own workspace.

**Opening, in the engine:**

1. The folder must pass the same rules as 4 (`FOLDER_*`).
2. `paseo status --json` gives `serverId`. When the daemon does not answer (no `serverId`), the engine starts `Paseo.exe` and asks again every second for up to 20 seconds.
3. `paseo workspace ls --json`: a workspace with `isolation` `local`, not `background`, whose `cwd` is the folder (compared without case), is reused. Otherwise `paseo workspace create --isolation local --path <folder> --no-background --json` makes one (this also registers the folder as a Paseo project). No `workspaceId` is a failure. A second press adds no second workspace.
4. `paseo ls --global --json`: the first agent whose `workspaceId` is that workspace and which is not `background`. Each JSON answer is read from the first line that starts with `{` or `[`, since a CLI line before it can hold a folder name with brackets.
5. With an agent: `Paseo.exe paseo://h/<serverId>/agent/<agentId>`, detached, with `ELECTRON_RUN_AS_NODE`, `ELECTRON_NO_ATTACH_CONSOLE` and `PASEO_NODE_ENV` removed, as Paseo's own `open` command does. The running window takes the link. `paseo agent open` is not used: on Windows it looks only under `%LOCALAPPDATA%` and fails for a Program Files install (measured). Without an agent, nothing is started here (a second `Paseo.exe` would open another window).

**Page to shell.** The page sends `{ type: 'launcher.pick' }`. The shell shows the folder dialog (title "Paseo로 열 폴더 선택") and answers `{ type: 'launcher.picked', folder }`; a closed dialog answers nothing, and a failure is `{ type: 'launcher.failed', reason }` with `DIALOG_FAILED` or `BUSY`. Before answering, the shell calls `AllowSetForegroundWindow(ASFW_ANY)`, because the shell holds the foreground right after the user's click and Windows otherwise keeps the Paseo window behind. The page then calls the engine and shows its failure under the buttons. When the engine answers `window`, the page sends `{ type: 'launcher.show-paseo' }`, and the shell restores Paseo's main window if minimized and brings it to the front. When no Paseo window exists (the window was quit while the daemon kept running, `keepRunningAfterQuit` of 3.3, so the engine found the daemon answering and started nothing), the shell starts `Paseo.exe` from the folders of 3.11, without `ELECTRON_RUN_AS_NODE`, `ELECTRON_NO_ATTACH_CONSOLE` and `PASEO_NODE_ENV`, which opens one window. It answers nothing. In a browser the path field of 4 sends the path to the same route, and nothing brings Paseo forward.

**Routes** (session cookie and origin rules as every other route):

| Method, path                  | Body         | Answer                                                              |
| ----------------------------- | ------------ | ------------------------------------------------------------------- |
| `GET /api/v1/launcher`        |              | as in 4, plus `paseo: boolean`, whether Paseo's CLI was found       |
| `POST /api/v1/launcher/paseo` | `{ folder }` | `{ folder, workspaceId, shown: 'agent' \| 'window' }`. Windows only |

Reasons added to those of 4: `PASEO_UNAVAILABLE` (Paseo's CLI is not found) and `PASEO_FAILED` (the daemon did not answer in time, or no workspace came back).

**Setting up a project the Paseo way.** Since no first message is sent, the rule file Claude Code reads (`setup-content/claude/CLAUDE.md`, 3.11) says what to do: when the Paseo tools are available and the first request in a conversation comes in the main checkout of a git repository not yet set up the Paseo way, the agent asks only the values it needs as choice questions, sets it up with the `paseo-workflow` skill, and then does the request. When the setup cannot run, it says so in one line and still does the request.
