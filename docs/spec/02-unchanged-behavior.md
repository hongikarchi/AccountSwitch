## 2. Behavior that must not change

- Account model, switching, refresh, auto switch, usage polling, uninstall restore: 2.1 to 2.4.
- 0.3.1: the default login (the CLI's own before any switch) can be removed like an added account once it is signed out and not in use. Its folder is deleted, and `removedDefaults` in `profiles.json` keeps it out of the list, the order, auto switch and the uninstall restore (which then leaves the account in use as the CLI's login). It does not come back. A greyed ⋯ item says why under the menu (in use; still signed in).
- Data folder `%LOCALAPPDATA%\AccountSwitch` (`ACCOUNTSWITCH_DATA` overrides), `profiles\profiles.json`, account folders.
- API under `/api/v1/accounts/*`, the session cookie and bootstrap token flow, the `127.0.0.1`-only server, the CSP (`default-src 'self'`).
- Theme storage key `accountswitch-theme` with values `light` and `dark`.
- Single instance per data folder; tray, autostart, update behavior of the shell.

New features add files and endpoints; they do not edit the account modules except where a section below says so.

### 2.1 Accounts and the switch

- One account is one settings folder of the official CLI: `CLAUDE_CONFIG_DIR` for Claude, `CODEX_HOME` for Codex. The CLI itself signs in there and stores the token; AccountSwitch stores no password and no token of an account (the 키 tab's store is separate, 8). "기본 계정" is the login that was in `~/.claude` and `~/.codex` before any switch.
- Data folder: `%LOCALAPPDATA%\AccountSwitch` on Windows, `~/Library/Application Support/AccountSwitch` on macOS. `profiles\profiles.json` holds the names, ids and order (per service; a row is dragged onto another); `profiles\<id>\` is an added account's CLI folder.
- **사용 moves the login only.** Claude: `claudeAiOauth` of `~/.claude/.credentials.json`, and of `~/.claude.json` the `oauthAccount` and that account's caches (usage, models, organization settings and the like). Codex: `~/.codex/auth.json`. Settings, history and MCP sign-ins stay.
- **It moves, never copies.** Tokens rotate on use, so one login in two places ends one of them. Each switch puts the login now in place, as renewed since, back into its own account's folder, then puts the chosen one in. The choice is saved in `profiles.json` between the two: when it cannot be saved the login in place stays, and when the chosen login cannot be put in, the login in place goes back, and then the choice. The original login waits in `profiles\default-<service>\` until 기본 계정 is used again.
- The original login at the first switch is also kept once, as it was, in `profiles\original-<service>\`, to restore by hand; never overwritten.
- **It works while a CLI runs.** It holds the locks Claude Code takes to renew a token (`~/.claude/.oauth_refresh.lock`, `~/.claude.lock`, `~/.claude.json.lock`), so a running Claude Code does not write the old account's token back and uses the new account from the next message. Codex reads `auth.json` again before it renews and does not renew when the account changed; a switch within the seconds of its request can still write the old token, and that account then signs in again. A running Codex uses the new account after a restart.
- A login made outside the app for another account is not written over its folder's owner: it goes to `profiles\set-aside-<service>-<time>\`. For Codex another member of the same ChatGPT workspace is another account.
- Every account can sign in again, the one in use in place. Signed in again in the app as someone else, the account in use is that new login from then on: it goes back into this account's folder like any other (when that folder cannot be written at the sign-in, the next switch may set the login aside instead). The account in use cannot be signed out or removed: switch first. Only a signed-out account can be removed.
- **A Claude login has an end** (`refreshTokenExpiresAt`, about two to three weeks after the sign-in), which renewing does not move; after it Claude Code deletes the login. From three days before, the account's line says "MM.DD 로그인 만료".
- A Codex set to keep its login in the system's credential store (`cli_auth_credentials_store` other than `file`) is not switched.
- An account chosen with 사용 in a version that did not yet change the real default login falls back to 기본 계정 at the first start.
- **macOS:** Claude Code's login is in the login keychain: `Claude Code-credentials` for `~/.claude`, and for an account's folder that name with the first 8 characters of the folder path's SHA-256. The app moves only `claudeAiOauth` of the item, with `/usr/bin/security` as Claude Code does, so no keychain prompt shows. A running Claude Code remembers the keychain's value for a while and uses the new account after about 30 seconds. The kept folders (`default-*`, `original-*`, `set-aside-*`) have keychain items of their own.

### 2.2 Auto switch

Off until the user turns it on. Every minute, a service whose account in use is at or over the threshold (80, 90, 95 or 99 %, 90 by default; the higher of its 5-hour and 7-day use) or at its limit moves to the account with the most headroom, by the same switch as 사용.

- A candidate is signed in, its usage is known, its login was not refused, and it is at least 10 points under the threshold, so that two accounts near it do not take turns. 기본 계정 is a candidate too.
- At most one switch per service every ten minutes, unless the account in use is at its limit or signed out.
- The last automatic switch and the last failure show at the bottom of the page.

### 2.3 Usage

Each account's usage is read every three minutes with that account's own token, from addresses without public documentation (`api.anthropic.com/api/oauth/usage`, `chatgpt.com/backend-api/wham/usage`). They are not an official API: they can change or close without notice, and may be a matter under the services' terms. Tokens never reach the log or the page.

- Shown: 5-hour and 7-day use with the reset times (an account for which ChatGPT reports only 7 days shows only that), and for Claude the weekly limits per model that come in `limits`. Auto switch looks at the 5-hour and 7-day use only.
- **Renewing an expired login.** An account unused for a while has an expired access token, so the app renews it the way the CLI does (Claude `platform.claude.com/v1/oauth/token`, Codex `auth.openai.com/oauth/token`) and saves it at once in that account's folder, on macOS its keychain item. Renewals and switches run one at a time per service, and for Claude under Claude Code's locks, after reading the login again. Codex shares no lock, so the Codex login in use is left to Codex.
- **Quitting during a renewal.** The app server waits for the answer of a renewal already sent and saves it before it ends (8 s at most, inside the 15 s of 3.4), because the old refresh token no longer works then. It sends no other renewal.
- A refused renewal (the login itself has ended) shows "다시 로그인하세요", leaves the file alone and is tried again after an hour; a passing failure after 15 minutes.
- A login renewed but not saved (rare) is left in `profiles\refresh-rescue-<service>-<time>.json`, in plain text, for a person to restore; nothing reads it.

### 2.4 Install, update, removal

- **Windows:** `AccountSwitch.App-win-Setup.exe` installs without administrator rights into `%LOCALAPPDATA%\AccountSwitch.App`, with a start menu and a desktop entry. `AccountSwitch.App-win-Portable.zip` runs from any folder and does not update itself. The files are not code-signed, so SmartScreen may warn. It needs the Edge WebView2 runtime, which Windows 11 and most Windows 10 have (without it: 2.5).
  - The installed copy checks on window show, one minute after start and every six hours. Automatic triggers share a one-hour minimum interval from the last attempt, including failures. Concurrent requests share one check. Velopack's public GithubSource makes one release-list API request (60/hour per shared IP) and up to ten public index downloads outside that quota, before redirects, retries and package downloads.
  - A pending package, including one found on startup, stays usable until a strictly newer download succeeds. Show one tray balloon per ready version. "재시작하여 업데이트" shows progress and gives the check and download together up to five seconds, then uses the newest ready package even on failure. Ordinary exit applies it without starting or waiting for network work. A package still pending at the next start, as after a shutdown of the PC, is applied then by Velopack; the check on window show finds anything newer.
- **Windows removal** puts the original login (기본 계정) back for every service that uses another account, unless the user removed it, and deletes the install folder only. The data folder stays. Should the original login not be back, installing again and using 기본 계정 brings it back.
- **macOS** (Apple silicon, macOS 13 or newer; no build for Intel): `AccountSwitch.dmg`, dragged to Applications. Signed ad hoc, so the first opening needs 시스템 설정, 개인정보 보호 및 보안, "그래도 열기" (from macOS 15 a right click no longer opens it). When the window says the server did not start, `xattr -cr /Applications/AccountSwitch.app` in a terminal helps. Updates every six hours, installed when the app ends (Sparkle), checked by an EdDSA signature: the private key is the repository secret `SPARKLE_PRIVATE_KEY`, the public one `src/desktop/mac/sparkle-public-key.txt`. With the private key lost, installed Mac apps take no more updates.
- **macOS removal:** there is no uninstaller, so the menu bar's "원래 로그인으로 되돌리기…" comes first; an app only moved to the trash leaves another account as the default login. The data folder stays.

Sparkle can resume a pending install without looking for a newer one ([Sparkle #2469](https://github.com/sparkle-project/Sparkle/issues/2469)). With automatic checks enabled, the Mac app checks in the background on the first launch of each version. Catching up can still take two restarts.

### 2.5 Programs, server and settings

- The window program (Windows C# with WebView2, macOS Swift with WKWebView) starts the app server `AccountSwitch-engine` without a window of its own; the server gives both systems the same page and functions. It listens on `127.0.0.1` only, and only a window that signed in with the one-time token of that start can use the API.
- **The data folder is for this user, the system and administrators (#364, ADR-043).** Each start of the server sees to it before it signs anybody in or writes `launch.json`; a second start and the uninstall restore do not.
  - Windows: the folder takes no permissions from the folder it is in, and what is inside, now or later, has the folder's. A file or folder with permissions of its own loses them, except in `webview\`, where WebView2 sets its own. When the folder is already so, a start looks only at the folder and at `profiles\`, where a file moved in from elsewhere on the disk can bring its old permissions, and changes nothing. macOS: the folder has mode 700.
  - Only the data folder: a link inside it is left as it is, and so is what it points to. When `ACCOUNTSWITCH_DATA` names a folder that already holds something, only `profiles` and `launch.json` in it are set. A folder on a network share is left as it is.
  - A start waits ten seconds at most and does the rest while the app runs. When the permissions cannot be set, the folder keeps those it had, the server says so on its error output and the app starts.
- **A second start** on the same data folder shows the running app, whose address and process are in `launch.json`, only when that process is this user's and is the one that listens on that port of `127.0.0.1`; the system is asked (`netstat`, on macOS `lsof`). Otherwise it starts the app. When the process lives and the system does not answer, it does neither and ends with an error (ADR-043).
- **When the server ends by itself**, the Windows shell starts it again, three times at most, and writes when it ended, with its exit code, its process id and how long it ran, to `logs\engine-stderr-YYYY-MM-DD.log` in the data folder, after whatever the server printed on its error output (#14). An end the shell asked for writes nothing.
- **Without WebView2 (#5).** When Windows finds no WebView2 runtime, the window says so in plain Korean, "화면을 보여 줄 프로그램 없음", with the program's name, a button to Microsoft's own download page for it (`https://developer.microsoft.com/ko-kr/microsoft-edge/webview2/consumer/`, in the default browser) and 다시 확인, which tries again after the install without restarting AccountSwitch. Nothing is downloaded or installed by AccountSwitch. Any other failure to show the window asks to quit and start again. Windows' English message goes only to `logs\shell-YYYY-MM-DD.log` in the data folder.
- Claude Code is found as its own install, a global npm package or on the PATH; Codex CLI as a global npm package, through Homebrew or on the PATH. The macOS app takes the PATH of the login shell. `ACCOUNTSWITCH_CLAUDE_PATH` and `ACCOUNTSWITCH_CODEX_PATH` name the programs when they are elsewhere.
- From source, `npm start` opens the page in the default browser, or the one already running; `npm start -- --no-open` only prints the address. `ACCOUNTSWITCH_PORT` fixes the port (a free one by default), `ACCOUNTSWITCH_DATA` moves the data folder.
