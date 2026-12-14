### 3.13 Updates of installed programs (#27)

Windows only for now (ADR-034). The 설치 tab shows which of these installed programs have a newer version.

| id | Newest version from | Its folder |
|---|---|---|
| `git` | the latest release of git-for-windows/git, as in 3.3 (latest installers) | `%ProgramFiles%\Git`, `%LOCALAPPDATA%\Programs\Git` |
| `gh` | the latest release of cli/cli, as in 3.3 | `%ProgramFiles%\GitHub CLI`, `%LOCALAPPDATA%\Programs\GitHub CLI` |
| `node` | nodejs.org's `index.json`: the newest LTS release of the major version in use | `%ProgramFiles%\nodejs` |
| `uv` | `tag_name` of the latest release of astral-sh/uv | `%USERPROFILE%\.local\bin` |
| `codex`, `wrangler`, `vercel` | `https://registry.npmjs.org/<package>/latest`, its `version` | `%APPDATA%\npm` |

No other item has news: not the programs that update themselves (Claude Code, Paseo, ego lite, Slack, rhinomcp, Cordyceps), not Blender, Python 3.13 or the Python packages (3.3). Each item's `update` entry in the manifest holds its source and folders.

**Looking.** `GET /api/v1/setup/updates` answers `{ "updates": [{ "id", "installed", "latest", "ours" }] }`, only the items with news. The page asks for it after a check has answered and shown its rows, so the check takes no longer.

- Only items the last check found installed, with a version it could read, are looked up, all at once, each with at most 5 s. The addresses pass the host list of 3.3. Only a version number is asked for; nothing about the PC or an account is sent.
- An answer is kept in memory for six hours. 다시 확인 sends `?fresh=1` and looks again only when the answer is older than ten minutes, since GitHub answers 60 such questions an hour. A lookup that failed is not repeated for ten minutes either.
- **Newer** means higher in every reading: both versions must be `X.Y.Z`, or `X.Y.Z.N` (Git's `2.56.1.windows.2` is `2.56.1.2`, and its `.windows.1` is the plain version), compared number by number. Anything else, such as a preview version, is no news.
- A lookup that fails, for whatever reason, shows nothing. It is one line in the log of 3.4.
- `ours` is false for a program found outside its folder of the table (scoop, Volta), and for a Node that nvm for Windows runs (`NVM_SYMLINK` is set).

**On the row.** The version line says both: "2.54.0 · 새 버전 2.56.1.2". With `ours` false a line says "다른 방법으로 설치되어 있어요. 설치한 방법으로 업데이트해 주세요." A row with news does not fold into "설치된 항목 N개" (3.2). It stays 설치됨 and counts as 완료. The tab's name and the tray say nothing about updates (user, 2026-12-14).
