### 3.13 Updates of installed programs (#27)

Windows (ADR-034), plus Design System on macOS (#328). The 설치 tab shows which of these installed programs have a newer version, and updates one when the user presses its button. Nothing is updated without that press.

| id | Newest version from | Its folder |
|---|---|---|
| `git` | the latest release of git-for-windows/git, as in 3.3 (latest installers) | `%ProgramFiles%\Git`, `%LOCALAPPDATA%\Programs\Git` |
| `gh` | the latest release of cli/cli, as in 3.3 | `%ProgramFiles%\GitHub CLI`, `%LOCALAPPDATA%\Programs\GitHub CLI` |
| `node` | nodejs.org's `index.json`: the newest LTS release of the major version in use | `%ProgramFiles%\nodejs` |
| `design-system` | latest release as in 3.3 | 3.3 on Windows, 3.12 on macOS |
| `knowthings` | latest release as in 3.3 | 3.3 on Windows only |
| `uv` | `tag_name` of the latest release of astral-sh/uv | `%USERPROFILE%\.local\bin` |
| `codex`, `wrangler`, `vercel` | `https://registry.npmjs.org/<package>/latest`, its `version` | `%APPDATA%\npm` |

Design System and 알것 also update themselves. If the installed version changes during the download, leave it alone and ask for a new check. An unreadable version leaves the app installed without an update offer. No other item has news: not the other programs that update themselves (Claude Code, Paseo, ego lite), not Blender, Python 3.13 or the Python packages (3.3). Each item's `update` entry in the manifest holds its source, its folders, what must not run meanwhile and its steps.

**Looking.** `GET /api/v1/setup/updates` answers `{ "updates": [{ "id", "installed", "latest", "ours" }] }`, only the items with news. The page asks for it after a check has answered and shown its rows, so the check takes no longer.

- Only items the last check found installed, with a version it could read, are looked up, all at once, each with at most 5 s. The addresses pass the host list of 3.3. Only a version number is asked for; nothing about the PC or an account is sent. The Rust engine asks the same fixed addresses, and follows a redirect of theirs wherever it leads (ADR-061): a version number is all that comes of it, and an update looks again, with the list at every step.
- An answer is kept in memory for six hours. 다시 확인 sends `?fresh=1` and looks again only when the answer is older than ten minutes, since GitHub answers 60 such questions an hour. A lookup that failed is not repeated for ten minutes either.
- **Newer** means higher in every reading: both versions must be `X.Y.Z`, or `X.Y.Z.N` (Git's `2.56.1.windows.2` is `2.56.1.2`, and its `.windows.1` is the plain version), compared number by number. Anything else, such as a preview version, is no news.
- A lookup that fails, for whatever reason, shows nothing. It is one line in the log of 3.4.
- `ours` is false for a program found outside its folder of the table (scoop, Volta), and for a Node that nvm for Windows runs (`NVM_SYMLINK` is set).

**On the row.** The version line says both: "2.54.0 · 새 버전 2.56.1.2". With `ours` true the row has an **업데이트** button, in the place and shape of 설치. With `ours` false it has none, and a line says "다른 방법으로 설치되어 있습니다. 설치한 방법으로 업데이트하세요." A row with news does not fold into "설치된 항목 N개" (3.2). It stays 설치됨 and counts as 완료. The tab's name and the tray say nothing about updates (user, 2026-12-14).

**모두 업데이트** stands in the summary bar, left of 전체 설치, when two or more rows have the button, and runs them in catalog order. One in use ends as below and the others go on. 전체 설치 installs what is missing and updates nothing.

**The run.** `POST /api/v1/setup/run` with `"update": true` and the items. It is a run of 3.4 in everything else: one at a time, the same progress, log, cancel, time limit, skip and retry, and the same question when the app is quit. An item without an `update` entry, or a `replace` beside it, is 400 `INVALID_INPUT`. The answer's run carries `update: true`, and the page's words say 업데이트 in place of 설치. `setup-state.json` is about what is installed, so an update writes nothing to it.

Each item, in order:

1. The check runs again. A program that is not installed, or whose version cannot be read, ends `failed` (`CHECK_FAILED`); one that is not ours ends `needs-user` (`OTHER_INSTALL`).
2. The newest version is looked up again. With nothing newer the item is `done`, "이미 최신 버전"
3. **In use.** When a program runs that the update would replace, the item ends `needs-user` (`IN_USE`): "지금 쓰이고 있어서 업데이트하지 않았습니다. 다음을 끈 뒤 다시 누르세요: Paseo, 터미널." The names are the outermost programs a person knows among those that started it (Paseo, Claude Code, Codex CLI, VS Code, Rhino and the like; a terminal only when there is none of them). Helpers nobody can close by hand (`bash`, `node`, `gh` and the like) are never named: beside a known program they are left out, since they usually end with it, and with helpers alone the row says "뒤에서 일하는 프로그램이 아직 쓰고 있어서 업데이트하지 않았습니다. 잠시 후 다시 누르거나, 안 되면 PC를 다시 시작한 뒤 누르세요." They stop the update all the same, and the log names them. When Windows does not answer, the item ends `needs-user` (`IN_USE_UNKNOWN`) and nothing is updated. AccountSwitch closes nothing.
4. Its steps:

| id | Update | In use means |
|---|---|---|
| `git` | the newest installer, found and hashed as the fallback of 3.3, with the same arguments | anything running from Git's folder, its `bash` included |
| `gh` | the newest MSI of 3.3, with `MSIRMSHUTDOWN=2` | `gh.exe` |
| `node` | the newest MSI of the major version in use, with its line of `SHASUMS256.txt` and `MSIRMSHUTDOWN=2` | anything running from Node's folder |
| `design-system` | same verified installer as on first install. On macOS stage the replacement beside the installed app and restore the old one if the rename fails | Windows processes under the install folder, or `DesignSystem` on macOS (`pgrep -x`). Unknown status blocks replacement too |
| `knowthings` | same verified installer as on first install | `KnowThings.exe` (including in the tray), processes under the install folder, or unknown status |
| `uv` | `uv self update` | `uvx.exe` or `uvw.exe`; a running `uv.exe` alone is no obstacle (measured) |
| `codex`, `wrangler`, `vercel` | `npm install -g <package>@latest` with the Node that is there | anything running from the package's folder, and a `node.exe` running a script of it |

5. After a step the check runs once more. A higher version is `done`: "업데이트했습니다. 전 버전: 2.54.0", beside the new version. The same version is `failed` (`NOT_UPDATED`), and a program that no longer answers is `failed` (`UPDATE_BROKE`), whose row has 설치 after the next check. There is no way back to the version before.

Rules:

- **Downloads** of the installers pass the host list and the publisher's SHA-256 of 3.3. What `npm` and `uv self update` fetch is theirs to fetch, as there.
- **Looked at twice.** For an installer the look of step 3 is repeated after the download, right before it starts. Windows Installer closes programs that hold its files and still answers 0 (measured, ADR-034). `MSIRMSHUTDOWN=2` keeps it from that, for a program that starts while the permission window is open.
- **AccountSwitch is not in the way and not in danger.** Its engines are programs of their own, `AccountSwitch-engine.exe` and `AccountSwitch-setup.exe` (2.7), outside every folder above. An engine run from source is a `node.exe`, so Node then counts as in use.
- **Sign-ins stay.** An update replaces program files only. It reads and writes nothing in `~/.claude`, `~/.claude.json`, `~/.codex` or gh's credentials, so it takes no account lock (3.7).
- The permission window and its 아니요 are as in 3.6: `git`, `gh` and `node` show it.

**Measured** on a throwaway Windows Server of GitHub, 2026-12-14, with this engine and the real programs: with `node`, Git's `sleep`, `uvx` and `codex` running, Git, Node, uv and Codex CLI ended `IN_USE` and all four programs went on running; with nothing running all seven were updated, and a second run found nothing newer. That account is an administrator without a permission window, so **verify** on a person's PC: the window and its 아니요, and a Git installed for one user.
