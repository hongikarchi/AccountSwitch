## 8. Keys and site logins (#151, #152)

Each person enters, in AccountSwitch, the API keys their skills need and the id and password of the data sites they allow an agent to use. AccountSwitch keeps them in its data folder, encrypted for the current user by the operating system. Skills read them through the `secret-store` skill's script. Why, and the trade-off: ADR-026 (user, 2026-12-11).

**Not account switching, not the setup wizard.** The store never holds a login of Claude, ChatGPT (Codex CLI), GitHub, Cloudflare, Vercel or AccountSwitch itself (GitHub, Cloudflare and Vercel have their own rows, 8.6 and 8.7, which store nothing), and it does not touch the account modules (2.) or `~/.claude.json`. Its code is `src/core/secret-store.ts`, outside `src/core/setup/`, so the setup wizard still never reads or writes credentials (CLAUDE.md).

### 8.1 Entries

| Kind | Fields | Rules |
|---|---|---|
| `key` | `value` | a key or a setting that goes with one. Agent-use by being there: it is entered for skills |
| `login` | `id`, `password`, plus `site` (plain) | agent-use by being there too: saving a login in the 키 tab is the consent, so there is no mark to tick (user, 2026-12-11, #151) |

- **Name**: `^[A-Z][A-Z0-9_]{1,63}$`, the name of the environment variable it becomes. Refused (`SECRET_NAME_RESERVED`): names starting `ANTHROPIC_`, `CLAUDE_`, `OPENAI_`, `CODEX_`, `GITHUB_`, `GH_`, `CLOUDFLARE_`, `CF_`, `VERCEL_`, `ACCOUNTSWITCH_` (the last three services since #169, #170: ADR-029), except a Cloudflare deploy token of one Cloudflare account, `^CLOUDFLARE_API_TOKEN_[A-Z0-9][A-Z0-9_]{0,42}$` (`CLOUDFLARE_API_TOKEN_<ACCOUNT>`, user, 2026-12-14, #209; `CLOUDFLARE_TOKEN_NAME` in `src/core/secret-store.ts`, the page's `nameProblem` the same), always a `key` (`SECRET_KIND_FIXED` otherwise). The plain `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` that #202 allowed are refused again: a token belongs to one account and the account ID is not kept here (8.4). The Cloudflare account's own login, its Global API Key (`CLOUDFLARE_API_KEY`) and e-mail stay refused, and so does `cloudflare.com` as a site. The refusal is for saving: an entry stored under such a name before is still listed, read by `secret.mjs` and deleted (`remove` checks the name's shape only).
- **Site**: an `https://` address. Refused (`SECRET_SITE_RESERVED`): `claude.ai`, `claude.com`, `anthropic.com`, `chatgpt.com`, `openai.com`, `github.com`, `cloudflare.com`, `vercel.com` and their subdomains. Mail and banking cannot be told by address; the screen says never to store them.
- **Values**: 1 to 4096 characters, no line break. A key and an id are trimmed; a password is kept exactly.
- **Description**: optional, 200 characters at most, for an entry the user adds.
- **Known entries** ship with a Korean title, the address where the value is got, a one-line Korean explanation, and no value (title and address since #155; they are worked out when the list is built and never written to the file). An entry the user adds is titled by its description, else its name, and has no address. They are listed even when empty, and their kind cannot change. The list lives in `KNOWN_SECRETS` of `src/core/secret-store.ts`:

| Name | Kind | Title | Address (열기) | Says |
|---|---|---|---|---|
| `VWORLD_KEY` | key | 브이월드 인증키 | `https://www.vworld.kr/mypo/mypo_apiKey_i001.do` | 브이월드에 로그인한 뒤 인증키 발급에서 받아요. |
| `VWORLD_DOMAIN` | key | 브이월드 서비스 주소 | the same | 인증키를 받을 때 적은 주소예요. 키가 그 주소에 묶여 있을 때만 넣어요. |
| `DATA_GO_KR_KEY` | key | 공공데이터포털 인증키 | `https://www.data.go.kr/iim/main/mypageMain.do` | 쓰려는 API를 활용 신청한 뒤 마이페이지에서 일반 인증키를 확인해요. |
| `NGII_LOGIN` | login, `https://map.ngii.go.kr` | 국토정보플랫폼 로그인 | `https://map.ngii.go.kr` | 자료를 내려받을 때 에이전트가 이 아이디로 대신 로그인해요. |
| `LAW_OC` | key | 법제처 오픈API 인증값(OC) | `https://open.law.go.kr` | 오픈API를 활용 신청한 아이디예요. 이메일이면 @ 앞부분만 넣어요. |

`LAW_OC` was added for the `law-db` skill (#159).

**Cloudflare deploy tokens** (#202, #209) are not in this list: there is one per Cloudflare account, so the engine works out a row for every stored `CLOUDFLARE_API_TOKEN_<ACCOUNT>` from its name, like a known entry: title `Cloudflare 배포용 토큰 · <ACCOUNT>` (the 키 tab shows `<ACCOUNT>` alone under its part's title, #217), the line "그 Cloudflare 계정의 API 토큰이에요. 권한은 Workers 스크립트 편집과 R2 저장소 편집만 줘요.", the address `https://dash.cloudflare.com/?to=/:account/api-tokens`, `known: false`. Each is an account API token of that one account with Workers Scripts · Edit and Workers R2 Storage · Edit (the skill's `references/cloudflare.md`, measured on Cloudflare's real screens on 2026-12-14). `<ACCOUNT>` is a label the user confirms, by default the account's name upper-cased; which login (e-mail) owns the account does not matter to the token. The two deep pages ask for a sign-in first, and after it the site may not return to them (**verify** by hand).

### 8.2 The file

`secrets.json` in the data folder (`%LOCALAPPDATA%\AccountSwitch`, `~/Library/Application Support/AccountSwitch`, or `ACCOUNTSWITCH_DATA`), UTF-8 JSON, written to a temporary file and renamed, mode 600 where the system has modes:

```json
{
  "version": 1,
  "key": { "protection": "dpapi-user", "sealed": "<base64>" },
  "entries": [
    { "name": "VWORLD_KEY", "kind": "key", "updatedAt": "<ISO>", "fields": { "value": "<sealed>" } },
    { "name": "NGII_LOGIN", "kind": "login", "site": "https://map.ngii.go.kr", "agentUse": true,
      "updatedAt": "<ISO>", "fields": { "id": "<sealed>", "password": "<sealed>" } }
  ]
}
```

- **The store key**: 32 random bytes, made when the first entry is saved into a store with none.
  - Windows, `"protection": "dpapi-user"`: `sealed` is the key protected by `ProtectedData.Protect` with scope `CurrentUser` and the entropy bytes of the UTF-8 text `AccountSwitch secret store`, through Windows PowerShell (`-EncodedCommand`, the key through standard input and output, never an argument).
  - macOS, `"protection": "macos-keychain"`, `"account": "<32 hex>"`: the key in hex is a generic password of the login keychain, service `accountswitch-secret-store`, that account (random per store, so a scratch `ACCOUNTSWITCH_DATA` has its own). It is written by `/usr/bin/security -i` (the command through standard input; the hex has nothing the command reader could take for syntax) and read by `/usr/bin/security find-generic-password -w`, so the reader, which runs the same program, gets no access prompt. Run only against a stand-in `security` (`tests/fake-security.mjs`); a real Mac, the write, the read and the absence of a prompt, is **verify** (#151). Windows ran with the real DPAPI (`tests/secret-store.test.mjs`).
- **`agentUse`**: written `true` on every login and never read. Readers installed before the mark went (#151) refuse a login without it, so it stays in the file; a file without it, or with `false`, reads the same.
- **A sealed field**: base64 of the 12-byte IV, the 16-byte tag and the ciphertext of AES-256-GCM, with the additional data `accountswitch-secret-v1`, NUL, the entry's name, NUL, the field's name. A field copied into another entry or field does not decrypt.
- A file that does not parse, or has another `version`, is never overwritten: listing says so (`SECRET_STORE_UNREADABLE`) and saving is refused.
- When the key cannot be unsealed (a Windows password reset by an administrator, the keychain item deleted, another user's file), saving is refused with `SECRET_STORE_LOCKED`. Deleting needs no key; once no entry is left, the next save makes a new key.
- Any other platform: `supported: false`, nothing is written.

### 8.3 Engine

| Method, path | Body | Answer |
|---|---|---|
| `GET /api/v1/secrets` | | `{ supported, error?, entries: [{ name, kind, known, title, description, url?, site?, stored, hint?, updatedAt? }] }`: the known entries in the order above, then the user's, by name |
| `POST /api/v1/secrets` | `{ name, kind, description?, site?, value?, id?, password? }` | the same as `GET`. Creates or replaces the whole entry: every value of its kind is required |
| `POST /api/v1/secrets/remove` | `{ name }` | the same as `GET`; `SECRET_NOT_FOUND` when there is none |

- **No value ever leaves the engine through a route.** `hint` is the last four characters of a `key` value of 12 characters or more, and nothing for anything else.
- Errors are codes without values (`SECRET_NAME_INVALID`, `SECRET_NAME_RESERVED`, `SECRET_SITE_INVALID`, `SECRET_SITE_RESERVED`, `SECRET_VALUE_INVALID`, `SECRET_KIND_FIXED`, `SECRET_NOT_FOUND`, `SECRET_STORE_UNREADABLE`, `SECRET_STORE_LOCKED`, `SECRET_STORE_UNAVAILABLE`). Nothing of the store is logged; a failed PowerShell or `security` call becomes one of these codes, its output dropped. Writes are serialized.
- AccountSwitch sends no value anywhere: the engine only decrypts to make a hint.

### 8.4 Reading, for skills

The shipped skill `secret-store` (3.11) carries `scripts/secret.mjs`, installed by AI 작업 설정 to `~/.claude/skills/secret-store/scripts/secret.mjs` (and `~/.agents/skills/…` with Codex CLI). It needs only Node and reads the same file the same way, with the same data folder rule as the engine (`ACCOUNTSWITCH_DATA` first). It also carries `scripts/ego-fill.mjs` (#200, ADR-031): given a site login's name, the sign-in host and a script for ego lite that calls `egoFill` with the form's selectors, it reads the values with `secret.mjs get`, refuses a host that is neither the stored site's nor under its registrable domain, puts `egoFill` with the values in front of the script, runs `ego-browser nodejs` with the script on standard input, and prints ego's output with both values masked. `egoFill` checks the page's host, fills, waits, and compares the fields inside the page as true or false; a changed field is filled once more, and when it changes again nothing is pressed and the reason is given (#234), because repeated wrong sign-ins lock an account. Nothing goes into a file or onto a command line. Its `SKILL.md` is the one place that says how a skill uses either; the global rules point there.

| Command | Does |
|---|---|
| `node secret.mjs get <NAME>` | prints a `key`'s value on standard output, exactly, with no newline |
| `node secret.mjs get <NAME> id` / `password` | the same for a `login`'s field |
| `node secret.mjs get <NAME> site` | a `login`'s site address |
| `node secret.mjs list` | one line per entry, `name`, `kind` and for a login its site, tab-separated; never a value |
| `node secret.mjs run [--cloudflare <project>] <NAME>[=<ENV>]… -- <program> [args…]` | runs the program with each named `key` as an environment variable of that name, or of `<ENV>` (letters, digits, `_`), its own input and output, and exits with its code; nothing is printed. No shell: on Windows the program must be an `.exe` (`uv`, `py`, `node`), not a `.cmd` |
| `node secret.mjs set <NAME>` | saves a `key` read from standard input (one line ending taken off) through the running engine, and prints `saved <NAME>` (#202). It reads `launch.json` in the data folder, the launch link a second start uses (mode 600, like the store), opens a session with its token as the page does, and posts `POST /api/v1/secrets` with the page's origin, so **the engine stays the one writer of the file** and its checks hold. AccountSwitch not running: exit 1. An engine code becomes one plain line, never a value |
| `node secret.mjs remove <NAME>` | deletes an entry through the running engine (`POST /api/v1/secrets/remove`, the same way as `set`), and prints `removed <NAME>` (#209) |
| `node secret.mjs cloudflare-account [<project>]` | the project's Cloudflare account: the top-level `account_id` of the first of `wrangler.jsonc`, `wrangler.json`, `wrangler.toml` in the folder (default the current one) that has one (in TOML, before the first table). Exit 1 when none names one; exit 2 when a file holds two different ones or one that is not 32 hexadecimal characters (#209) |
| `node secret.mjs cloudflare-token [<project>]` | the **name** of the stored `CLOUDFLARE_API_TOKEN_<ACCOUNT>` that belongs to that account: each is sent, as a bearer token, to Cloudflare's check for account tokens, `GET https://api.cloudflare.com/client/v4/accounts/<account_id>/tokens/verify`, which only that account's active tokens pass. None, or more than one: exit 1 naming the count or the names; Cloudflare out of reach is said as such. Test stand-in: `ACCOUNTSWITCH_SECRET_CLOUDFLARE_API`, the API's base address (#209) |
| `node secret.mjs gh-secret [--cloudflare <project>] <NAME>[=<SECRET>]… --repo <owner/repo>` | for each named `key`, runs `gh secret set <SECRET> --app actions --repo <owner/repo>` (no shell) with the value, exactly, on gh's standard input, which gh reads when `--body` is not given (#202). `<SECRET>` defaults to the entry's name; it is letters, digits and `_`, not starting `GITHUB_`. Site logins are refused (exit 2). gh's output is passed on with every value masked; it prints `set <SECRET> in <repo>`. Test stand-in: `ACCOUNTSWITCH_SECRET_GH` |

`--cloudflare <project>`, for `run` and `gh-secret` (#209): `CLOUDFLARE_API_TOKEN` from the token `cloudflare-token` finds and `CLOUDFLARE_ACCOUNT_ID` from `cloudflare-account`, as environment variables or repository secrets of those plain names, before any named key; standard error names the token used, never a value. So a project's deploy setup always reads the plain names, and which account it deploys to is decided by the project's wrangler config alone, also for a deploy from this PC (not the Cloudflare 연결 login of 8.7). **A project names its Cloudflare account in one place, the top-level `account_id` of its wrangler config**: wrangler reads it anyway, it is not a secret, and the token is found from it, so no label is written in the project. When it is missing the skill asks the user once and writes it there (the skill's `references/cloudflare.md`).

It also carries `scripts/ego-save.mjs` (#202): `node ego-save.mjs <NAME> --host <page host> <script file>` runs an ego-browser script that calls `await egoSave(page, /<pattern>/)` on a page showing a value once (Cloudflare's new token). The helper put in front of the script stops unless the page is on that host, takes the one input or textarea value, or text of an element without children, that matches the whole pattern (none, or two different ones, stops it), and prints it under a random mark. `ego-save.mjs` removes that line from both of ego's outputs (ego lite 0.6 prints a script's `console.log` on standard error, found on the first real run), masks the value in the rest, and saves it with `secret.mjs set` on standard input. Nothing is saved when ego fails or hands over other than one value. The agent never reads the value; it must take no snapshot or screenshot while the page shows it. When it cannot work, the user presses the page's copy button and pastes into the 키 tab.

- A missing name, an empty entry or a refused field prints one plain line on standard error naming what is missing and where to enter it (the 키 tab), never a value, and exits 1; a usage mistake exits 2; a store that cannot be read or unlocked exits 3.
- The usual way for a skill to use a key is an environment variable of a child process (`run`), so the value is never printed into the session. `get` is for a program that cannot take an environment variable, such as `scripts/ego-fill.mjs`, which reads a site login and hands it to ego lite without printing it (run once on 국토정보플랫폼, 2026-12-14: signed in; its SKILL.md has what that run taught), and for the site login Claude types into Paseo's browser when ego lite is not there (ADR-031).

### 8.5 Screen

A third top-level tab **키**, after 계정 and 설치 (user, 2026-12-11; DESIGN 5.8), on Windows and macOS. It lists the entries in two parts, API 키 and 사이트 로그인. Each row is one line (user, 2026-12-14, #206): its Korean title, with the icon **열기** beside it for a known entry, which opens the address above in the default browser so the user can get the value there (user, 2026-12-11, #155); and, for a stored entry, a check icon whose tooltip and accessible label say 저장됨 (with `····abcd` when there is a hint; user, 2026-12-14, #217), while an empty one shows no state; **입력** for an empty one, the icons **바꾸기** and **지우기** for a stored one (#217). A part **Cloudflare 배포** between API 키 and 사이트 로그인 holds one row per `CLOUDFLARE_API_TOKEN_<ACCOUNT>` (8.1), with 바꾸기 and 지우기 like any key, and **+ 계정 추가**, which asks for 계정 이름 (the label, upper-cased as typed, every other character turned into `_`) and 토큰, and saves `CLOUDFLARE_API_TOKEN_<label>` (#209). Pressing 입력 or 바꾸기 opens the fields under the row: the value (a password field) for a key; site address, 아이디 and 비밀번호 for a login, with no agent-use checkbox: saving it is the consent (user, 2026-12-11, #151). Fields always start empty: a stored value is never shown back or filled in. 지우기 asks once in place. **+ 직접 추가** under each part adds an entry with a name and a line of its own.

The name, its line of explanation and a login's site address are not shown in the row; they are the row's tooltip, after the whole title, which the row cuts with … when it is too long for one line (#217). So the code name stays one hover away for the user and agents.

The top of the tab is the title "키와 로그인", nothing else (#217): no standing list of warnings (user, 2026-12-14, #206: they read as disclaimers). The reserved names and sites of 8.1 are refused when saved, with a message that says which accounts never go here and that GitHub, Cloudflare and Vercel sign in with their 연결 rows (8.6, 8.7); the page checks a typed name the same way before 저장.

Under the title, the **연결** part comes first, above API 키 and 사이트 로그인: GitHub 연결 (8.6), then Cloudflare 연결 and Vercel 연결 (8.7), shown as GitHub, Cloudflare and Vercel since the part's title says 연결 (#217).

### 8.6 GitHub 연결 (#165)

A row at the top of the 키 tab signs the user in to GitHub through the GitHub CLI's own browser sign-in (the device code flow), and out again, so nobody has to type `gh auth login` (user, 2026-12-13). **AccountSwitch never reads, stores, logs or shows the GitHub token**: gh keeps it in its own credential store (Windows Credential Manager, the macOS login keychain), exactly as when the user runs gh by hand. Nothing goes into `secrets.json`, and the store's refusal of `GITHUB_`/`GH_` names and `github.com` sites (8.1) stays. Why this is allowed: ADR-027.

The code is `src/core/connections/github-login.ts`, a definition run by the shared connection of 8.7 (`src/core/connections/service-login.ts`), and `src/core/connections/git-settings.ts` for the git settings below: not the store, not `src/core/setup/`, and it touches no account module (2.).

**Finding gh.** Windows: `C:\Program Files\GitHub CLI\gh.exe`, `%LOCALAPPDATA%\Programs\GitHub CLI\gh.exe`, then `gh.exe` on PATH (the folders of 3.3). macOS: `~/.local/bin/gh`, `/opt/homebrew/bin/gh`, `/usr/local/bin/gh`, then PATH (the app gets the login shell's PATH). Looked up on every request, so an install from the 설치 tab shows without a restart.

**How gh is run.** `shell: false`, hidden window, no standard input, a timeout on each command. Its environment is the engine's without `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN` and `GH_HOST` (with one of them set, gh refuses to sign in and reports that token instead of its own), plus `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `GH_SPINNER_DISABLED=1`, `NO_COLOR=1`. Its output is read only for what is named below and otherwise dropped; it is never logged or passed on.

| Step | Command | Read from it |
|---|---|---|
| State | `gh auth status --json hosts --hostname github.com` (10 s) | of the `github.com` entry with `active: true`: `login` and `state` only. gh writes no token in this output (measured with gh 2.87) |
| Sign in | `gh auth login --web --hostname github.com --git-protocol https --skip-ssh-key --clipboard` | the one-time code (`XXXX-XXXX`), and whether gh says it was `copied to clipboard` |
| After it | `gh auth setup-git --hostname github.com` (20 s) | nothing; a failure is ignored |
| Sign out | `gh auth logout --hostname github.com --user <login>` (20 s), the login of the state | the exit code |

What gh does without a terminal (measured with gh 2.87 on macOS, 2026-12-13, with a scratch `GH_CONFIG_DIR` and the approval never given): it prints the code and `https://github.com/login/device` on standard error at once, waits for no Enter, opens no browser, copies the code itself with `--clipboard`, and polls GitHub until the code is approved or expires (15 minutes), then exits 0. Without a terminal it also skips "Authenticate Git with your GitHub credentials?", so `setup-git` runs after every sign-in (it is idempotent). `--user` on sign-out keeps gh from asking which account when a host has several. **verify** on Windows: the code, the clipboard copy from a hidden window, and the git credential setup.

**States** (the row's right side):

| `state` | When | Row |
|---|---|---|
| `missing` | gh not found | **설치 탭에서 설치**, to gh's row there; "gh 없음" as its tooltip |
| `disconnected` | no `github.com` entry | nothing to see (연결 안 됨 for a screen reader) |
| `connected` | the active entry's `state` is `success` | a check (연결됨) and `<login>` |
| `expired` | the active entry's `state` is `error` (the token was revoked or ran out) | 다시 연결해야 해요: `<login>` |
| `unknown` | the active entry's `state` is anything else (GitHub not reachable), or the command failed, timed out, or printed no JSON | 확인하지 못했어요, with the reason |

An unknown state never reads as signed out: it keeps the login last known, and offers 연결 끊기 when there is one, else 연결. A gh that does not know `--json` or `--clipboard` (`unknown flag`) gives `GH_TOO_OLD`.

**git settings** (#28, ADR-030). A new PC cannot commit without git's `user.name` and `user.email` ("Author identity unknown"), and Paseo's worktree paths pass Windows' 260-character limit. So, after a sign-in that ends `connected`, the engine fills them:

- **Only what is empty.** It reads `git config --global --get user.name` and `user.email`. Exit 1 (unset) or an empty value is filled; a value already there is never changed. Any other exit (a broken config file) writes nothing at all.
- **The name** is the account's display name, else its login. **The e-mail** is GitHub's noreply address `<id>+<login>@users.noreply.github.com`, never a personal address, so commits pushed to public repositories show no e-mail. Both come from `gh api user --hostname github.com --jq '{id,login,name}'` (15 s), run like every gh command above; only `id` (a positive integer), `login` (as in the state) and `name` (trimmed, at most 100 characters, no control characters, else the login) are read. The token is never touched.
- **Windows only:** `git config --global core.longpaths true`, unless it already reads `true`. An explicit `false` is overwritten: without it Paseo's worktrees fail.
- Each value is passed as its own argument (`shell: false`), never through a shell.
- Any failure (gh's answer, git missing, a timeout) is ignored, like `setup-git`: the sign-in itself stays `succeeded`. Nothing of it is logged.

**Finding git**, looked up on every use, outside `src/core/setup/` like gh: Windows `%ProgramFiles%\Git\cmd\git.exe`, `%LOCALAPPDATA%\Programs\Git\cmd\git.exe` (the folders of 3.3), then `git.exe` on PATH. macOS `/opt/homebrew/bin/git`, `/usr/local/bin/git`, then Apple's developer tools' own `usr/bin/git` in the folder `/usr/bin/xcode-select -p` prints (5 s), then PATH without `/usr/bin/git`: before the tools are installed that file is a stub whose run opens Apple's install window (3.12), so it is never run. git runs with `shell: false`, hidden window, no standard input, 10 s per command, in the system's temporary folder, with the engine's environment plus `GIT_TERMINAL_PROMPT=0`; its output is read only for the values named here.

**A PC that was connected before.** The state check of a `connected` row also reads those values (git commands only, nothing written) and answers `git: 'incomplete'` when the name or the e-mail is empty, or, on Windows, `core.longpaths` is not `true`. The page then shows a small button **git 설정 채우기**, and its press does the same filling. Nothing is written without a press: opening the tab never changes git (user's rule: changes start only from a button, 3.2). **verify** on a real PC (#28): on Windows after 연결, `user.name`, `user.email` and `core.longpaths` hold the values above, no console window flashes, a Korean display name comes through intact, and a commit and push from a Paseo worktree succeed; on a Mac without the developer tools, 연결 opens no Apple install window.

**Engine.**

| Method, path | Body | Answer |
|---|---|---|
| `GET /api/v1/github` | | `{ state, login?, reason?, job?, git? }`. While a sign-in runs, the state is not asked again: the last one is answered with the job. `git: 'incomplete'` only when `connected` and a git setting is missing (above) |
| `POST /api/v1/github/login` | `{}` | 202, the same; starts the sign-in. `GH_UNAVAILABLE` without gh, `GITHUB_BUSY` while one runs |
| `POST /api/v1/github/cancel` | `{}` | the same; stops a running sign-in |
| `POST /api/v1/github/logout` | `{}` | the same, after gh has signed out. `GITHUB_NOT_CONNECTED` when no login is known, `GITHUB_BUSY` while a sign-in runs, `GITHUB_LOGOUT_FAILED` |
| `POST /api/v1/github/git` | `{}` | the same, after the git settings were filled. `GITHUB_NOT_CONNECTED` unless `connected`, `GITHUB_BUSY` while a sign-in runs, `GIT_UNAVAILABLE` without git, `GIT_SETUP_FAILED` when a value could not be read or written |

- `job`: `{ state: 'running' | 'succeeded' | 'failed' | 'cancelled', code?, copied?, expiresAt?, reason? }`. `code` and `copied` exist only while it runs. One job at a time; the last one stays until the next starts, so the page can show why it failed.
- The job ends when gh exits. Exit 0 runs `setup-git` and asks the state again: `connected` fills the git settings (above) and is `succeeded`, anything else `failed` with `GITHUB_LOGIN_FAILED`. A nonzero exit is `failed` with `GITHUB_LOGIN_FAILED` (`GH_TOO_OLD` for an unknown flag). 15 minutes without an end stops gh, `failed` with `GITHUB_LOGIN_TIMEOUT`. 취소 stops gh, `cancelled`. The engine stops a running gh when it closes.
- Errors are codes only: `GH_UNAVAILABLE`, `GH_TOO_OLD`, `GITHUB_BUSY`, `GITHUB_NOT_CONNECTED`, `GITHUB_LOGIN_FAILED`, `GITHUB_LOGIN_TIMEOUT`, `GITHUB_LOGOUT_FAILED`, `GITHUB_STATUS_FAILED`, `GIT_UNAVAILABLE`, `GIT_SETUP_FAILED`.

**Screen** (DESIGN 5.8). The first row of the part **연결**, first on the tab: **GitHub**, one line with its title, state and button and no explanation under it (user, 2026-12-14, #206).

- **가입** (when the row offers 연결): an icon link right after the title to the fixed `https://github.com/signup` in the default browser. The user signs up there; nothing else happens.
- **git 설정 채우기** (when `git: 'incomplete'`): the text button under the row, with "이 PC의 git 설정 일부가 비어 있어요." behind a "?" (values already set are never changed); it posts `/api/v1/github/git` and the row shows the answer. A failure shows its message under the row.
- **연결** (when `disconnected` or `expired`): the page opens `https://github.com/login/device` in the default browser in the same click, before asking the engine (a new window from a click goes to the default browser in both shells; the address is fixed, never taken from gh's output), then starts the sign-in.
- While it runs, a panel under the row: "브라우저에 이 코드를 붙여 넣고 승인하세요", the code large in mono, "클립보드에 복사해 두었어요." when gh copied it, **코드 복사**, a link "브라우저 다시 열기", the time left and 취소. Before the code arrives: "코드를 받는 중…". The page asks `GET /api/v1/github` every 0.3 s until the code is there, then every 1.5 s while the job runs and flips the row to 연결됨 by itself when it ends; no other press is needed.
- **연결 끊기** (when `connected` or `expired`) asks once in place, "연결을 끊을까요?", like 지우기. It signs gh out on this PC only; GitHub itself keeps the authorization until the user revokes it on GitHub, which the "?" beside the question says.
- `missing`: one text button, **설치 탭에서 설치**, which opens the 설치 tab at gh's row (#217).
- A failed job or request: its message under the row in `--danger`.

### 8.7 Cloudflare 연결 and Vercel 연결 (#169, #170)

Two rows under GitHub 연결 sign the user in to Cloudflare through wrangler and to Vercel through vercel, the CLIs the setup wizard installs (3.3, 3.12), and out again, so nobody has to type `wrangler login` or `vercel login` (user, 2026-12-14). As with GitHub, **AccountSwitch never reads, stores, logs or shows their tokens**: each CLI keeps its own (wrangler a file in its configuration folder, vercel its credential file or the system keychain), exactly as when the user runs it by hand. Nothing goes into `secrets.json`. Why, and what differs from GitHub: ADR-029.

**One shape for the three rows.** `src/core/connections/service-login.ts` runs a sign-in, its state, its cancel and its sign-out for any CLI from a definition: how to find it, its environment, the commands, what to read from their output, the error codes. `src/core/connections/github-login.ts` (8.6) and `src/core/connections/deploy-login.ts` (these two) are such definitions; GitHub's commands, answers and codes are unchanged. Like 8.6 it is outside the store, outside `src/core/setup/`, and touches no account module (2.). On the page one component draws the three rows (`src/ui/keys/service-connect.tsx`, DESIGN 5.8).

What holds for all three:

- **Running a CLI.** `shell: false`, hidden window, no standard input, a timeout on each command, the environment below. Off Windows each run is its own process group, and stopping it (취소, a time limit, the engine closing) stops the group; on Windows `taskkill /T` stops the tree. vercel's npm program is a launcher that runs a native program as its child, and a stopped launcher alone left that child waiting for the approval (measured on macOS, vercel 69.1.0): an approval given after 취소 would still have signed in.
- **Output** is read only for what the definition names and otherwise dropped; it is never logged or passed on. Errors are codes only.
- **States**: `missing`, `disconnected`, `connected`, `expired`, `unknown`, as in 8.6. An unknown state keeps the account last known. The page offers 연결 for `disconnected`, `unknown` without an account and an `expired` login without a name (signing in again replaces it), and 연결 끊기 otherwise.
- **Jobs** as in 8.6, `{ state, code?, copied?, url?, expiresAt?, reason? }`. `url`, the sign-in's browser address, exists only while the job runs. `expiresAt` only where the CLI's own limit is known.
- **Routes**, as 8.6's with the service's name: `GET /api/v1/cloudflare`, `POST /api/v1/cloudflare/login` (202), `/cancel`, `/logout`; the same under `/api/v1/vercel`. The body is `{}`.

**Finding them.** Both are npm packages, run as `node <the package's script>`. On Windows npm's `.cmd` shim cannot start with `shell: false`; on macOS the link's `#!/usr/bin/env node` needs a PATH the engine may lack.

- Windows: the first of `%APPDATA%\npm` and the PATH folders that holds `wrangler.cmd` (`vercel.cmd`) and `node_modules\wrangler\bin\wrangler.js` (`node_modules\vercel\dist\vc.js`) beside it. Node: a `node.exe` in that folder (what npm's shim prefers), else `%ProgramFiles%\nodejs\node.exe`, else PATH.
- macOS: the first of `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and PATH that holds a `wrangler` (`vercel`) link resolving to that script (the wizard's prefix gives `~/.local/lib/node_modules/…`, measured). Node: `~/.local/node/bin/node`, `/opt/homebrew/bin/node`, `/usr/local/bin/node`, then PATH.
- Only npm's own layout is found. A wrangler or vercel installed another way (pnpm, volta, Homebrew, a custom npm prefix outside PATH) counts as installed in the 설치 tab, whose check runs `--version` from PATH, but the row says the CLI is missing; installing it from the 설치 tab's row (npm) puts a copy the row finds.
- Looked up on every request, so an install from the 설치 tab shows without a restart. Each runs in the system's temporary folder, so no project's `.env`, `wrangler.toml` or `.vercel` link changes what it does.

**Cloudflare (wrangler).** Measured with wrangler 4.173.1 on macOS, 2026-12-14, with a scratch `HOME` and `XDG_CONFIG_HOME`, the approval never given.

- Environment: the engine's without `CLOUDFLARE_API_TOKEN`, `CF_API_TOKEN`, `CLOUDFLARE_API_KEY`, `CF_API_KEY`, `CLOUDFLARE_EMAIL`, `CF_EMAIL` (with a key in the environment wrangler refuses to sign in and uses that key), `WRANGLER_AUTH_DOMAIN`, `WRANGLER_AUTH_URL`, `WRANGLER_CLIENT_ID`, `WRANGLER_TOKEN_URL`, `WRANGLER_REVOKE_URL` (they send the sign-in to another server), `CLOUDFLARE_COMPLIANCE_REGION` (`fedramp_high` has no browser sign-in) and `CI`; plus `WRANGLER_HIDE_BANNER=true`, `WRANGLER_SEND_METRICS=false`, `NO_COLOR=1`, `FORCE_COLOR=0`.

| Step | Command | Read from it |
|---|---|---|
| State | `wrangler whoami --json` (20 s) | `loggedIn`, and of a signed-in answer the `email`, else the first account's `name`, as the account shown. Exit 1 with `{"loggedIn":false}`: `disconnected`. Exit 1 with no JSON and "has expired" or "could not be refreshed" on standard error (an expired login wrangler could not renew; without a terminal it starts no sign-in): `expired`. Anything else: `unknown`, `CLOUDFLARE_STATUS_FAILED` |
| Sign in | `wrangler login` | the address after "Opening a link in your default browser: " |
| Sign out | `wrangler logout` (20 s) | the exit code |

What wrangler does without a terminal: it starts a callback server on `localhost:8976`, prints the address of Cloudflare's consent page and opens the default browser on it itself (the `open` package), then waits up to 120 s for the browser to come back to that server; there is no code to type. After the approval it saves the login, prints "Successfully logged in." and exits 0. A busy port makes it exit with "already in use": `CLOUDFLARE_PORT_BUSY`. Its own 120 s ending prints "Timed out waiting for authorization code": `CLOUDFLARE_LOGIN_TIMEOUT`. The address carries the sign-in's own state and PKCE challenge, so the page cannot open it before wrangler prints it; it is taken only when it is `https://dash.cloudflare.com/oauth2/auth` with a `redirect_uri` of `http://localhost:8976/…`, and offered as "브라우저 다시 열기". The job's limit is 135 s, past wrangler's own 120 s, so wrangler ends it; the page counts down 2:15. `wrangler logout` revokes the login at Cloudflare and deletes it on this PC.

**Vercel (vercel).** Measured with vercel 69.1.0 on macOS, 2026-12-14, the same way.

- Environment: without `VERCEL_TOKEN`, `VERCEL_AUTH_TOKEN`, `VERCEL_OIDC_TOKEN`, `VERCEL_OIDC_TOKEN_FILE` and `CI` (under `CI` vercel does not open the browser); plus `VERCEL_TELEMETRY_DISABLED=1`, `NO_COLOR=1`, `FORCE_COLOR=0`. `VERCEL_AUTH_CONFIG_DIR` is kept, so the row sees the login the user's terminal uses.

| Step | Command | Read from it |
|---|---|---|
| State | `vercel whoami` (20 s) | without a terminal, the user name alone on standard output, exit 0: `connected`. "Logged out." with exit 1: `disconnected`. "not valid or has expired" or `login_required`: `expired`. Anything else: `unknown`, `VERCEL_STATUS_FAILED`. Started by an AI agent vercel answers in JSON; its `username` is read the same way |
| Sign in | `vercel login` | the code of `https://vercel.com/oauth/device?user_code=<code>` |
| Sign out | `vercel logout` (20 s) | the exit code |

What vercel does without a terminal: the device flow. It prints "Visit https://vercel.com/oauth/device?user_code=XXXX-XXXX", opens the default browser on that address itself, and polls Vercel until the code is approved or expires; Vercel sets the code's life and vercel does not print it, so the page shows no time left and the engine's own limit is 15 minutes. The page shows the code, so the user can match it on Vercel's page, and "브라우저 다시 열기" with the address rebuilt from the code. `vercel logout` revokes the login at Vercel and deletes it on this PC.

**After the sign-in.** For both, the state decides, not the exit code: when the CLI exits, or a few seconds after it printed that the login was saved (vercel may still ask a question after it, which without a terminal could wait), the engine stops it if needed and asks the state. `connected` is `succeeded`; anything else is `failed` with `*_LOGIN_FAILED` (`CLOUDFLARE_PORT_BUSY` for a busy port), or `*_LOGIN_TIMEOUT` when the limit stopped it.

**Errors**: `WRANGLER_UNAVAILABLE`, `CLOUDFLARE_BUSY`, `CLOUDFLARE_NOT_CONNECTED`, `CLOUDFLARE_LOGIN_FAILED`, `CLOUDFLARE_LOGIN_TIMEOUT`, `CLOUDFLARE_PORT_BUSY`, `CLOUDFLARE_LOGOUT_FAILED`, `CLOUDFLARE_STATUS_FAILED`; `VERCEL_UNAVAILABLE`, `VERCEL_BUSY`, `VERCEL_NOT_CONNECTED`, `VERCEL_LOGIN_FAILED`, `VERCEL_LOGIN_TIMEOUT`, `VERCEL_LOGOUT_FAILED`, `VERCEL_STATUS_FAILED`.

**Screen** (DESIGN 5.8). Rows **Cloudflare** and **Vercel**, one line each like GitHub's, with 연결, the panel while a sign-in runs, 연결 끊기 with its one confirmation, and 설치 탭에서 설치 for `missing`, as in 8.6. 연결 opens nothing itself: the CLI opens the browser.

**verify** on Windows and on a real Mac with a real account (#169, #170): that each CLI opens the default browser from the engine's hidden window; that the approval flips the row to 연결됨 by itself; that 연결 끊기 flips it back; and, on Windows, that `node.exe` runs the package's script from `%APPDATA%\npm`, and that the first `vercel --version` after an install (a native program of about 100 MB, scanned by Defender on its first start) answers within the check's 15 s.
