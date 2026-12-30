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
- **It moves, never copies.** Tokens rotate on use, so one login in two places ends one of them. Each switch puts the login now in place, as renewed since, back into its own account's folder, then puts the chosen one in. The choice is saved in `profiles.json` between the two: when it cannot be saved the login in place stays, and when the chosen login cannot be put in, the login in place goes back, and then the choice. The original login waits in `profiles\default-<service>\` until 기본 계정 is used again. On Windows, a login file that another program holds open is tried again for about a second before its save, in a switch or a renewal (2.3), counts as failed.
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

- A candidate is signed in, its usage is known, its login was not refused, and it is at least 10 points under the threshold, so that two accounts near it do not take turns. 기본 계정 is a candidate too. One whose last reading failed counts only while its numbers are younger than ten minutes, so old numbers never lead to a switch.
- At most one switch per service every ten minutes, unless the account in use is at its limit or signed out.
- The last automatic switch and the last failure show at the bottom of the page.

### 2.3 Usage

Each account's usage is read every three minutes with that account's own token, from addresses without public documentation (`api.anthropic.com/api/oauth/usage`, `chatgpt.com/backend-api/wham/usage`). They are not an official API: they can change or close without notice, and may be a matter under the services' terms. Tokens never reach the log or the page. They are read only while the window, auto switch, the command of 2.6 or a prompt in a chat (below) asks for them. Numbers from before the computer's clock was put back are read anew.

- Shown: 5-hour and 7-day use with the reset times (an account for which the service reports only 7 days shows only that: some of ChatGPT, and of Claude the verified Ultra accounts, which [have no 5-hour limit](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work), #454), and for Claude the weekly limits per model that come in `limits`. Auto switch looks at the 5-hour and 7-day use only.
- **Saved resets of ChatGPT (#456).** The page says how many resets of the limits an account has saved, and by when the first of them is to be used. The app only shows them; it never uses one up.
  - How many: `rate_limit_reset_credits.available_count` of the usage answer. Without it, or with 0, nothing is shown.
  - Until when: only with a count above 0, the app then asks `chatgpt.com/backend-api/wham/rate-limit-reset-credits` with the same token, once for each reading of the usage. The date is the earliest `expires_at` among the `credits` whose `status` is `available` (so [Codex CLI](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/app-server/src/request_processors/account_processor/rate_limit_resets.rs) names one that can be used) and that are not over.
  - No usage waits for this second answer, so a date that is new shows at the page's next reading. When the answer fails or has another form, the count stands without a date. After a 429 that address alone is left alone, for as long as "Told to wait" says; the usage is read as ever.
  - They play no part in auto switch, in whether an account is at its limit, or in the notice about a short account, and the command of 2.6 does not name them.
  - Not for Claude: its answer says that the resets are not for this program, and the app does not pretend to be another one.
- **Told to wait (#369).** After a 429 an account is not asked about again for as long as the answer's `Retry-After` says, and for five minutes at least, also when it says nothing. It holds for every way to ask, 새로고침 too, until the app ends or somebody else signs in to that account. Meanwhile the last numbers stand, with "마지막으로 확인한 값".
- **A prompt in a chat (#388, ADR-048).** While the notice about a short account is on (3.11), a prompt in a Claude Code chat on this computer has the app read the Claude account in use, when its last numbers are older than five minutes: that account only, and once in five minutes at most, however many chats there are; a try that failed counts too. The app looks for it once a minute, so the prompt waits for nothing. With auto switch on it does not happen, because auto switch reads by itself. It never switches an account.
- **Whose use it is.** An answer is of whoever is signed in to the account when it is given. When somebody else signs in, the numbers read with the earlier login are dropped, also those still on their way, and read anew. The same person signing in again keeps them, and so does a moment in which it cannot be read who is signed in.
- **Renewing an expired login.** An account unused for a while has an expired access token, so the app renews it the way the CLI does (Claude `platform.claude.com/v1/oauth/token`, Codex `auth.openai.com/oauth/token`) and saves it at once in that account's folder, on macOS its keychain item. Renewals and switches run one at a time per service, and for Claude under Claude Code's locks, after reading the login again. Codex shares no lock, so the Codex login in use is left to Codex.
- **Quitting during a renewal.** The app server waits for the answer of a renewal already sent and saves it before it ends (8 s at most, inside the 15 s of 3.4), because the old refresh token no longer works then. It sends no other renewal.
- A refused renewal (the login itself has ended) shows "다시 로그인하세요", leaves the file alone and is tried again after an hour; a passing failure after 15 minutes.
- While the Claude account in use runs short, the app leaves a note of it for the chats on this computer (3.11, #388).
- A login renewed but not saved (rare) is left in `profiles\refresh-rescue-<service>-<time>.json`, in plain text, for a person to restore; nothing reads it.

### 2.4 Install, update, removal

- **Windows:** `AccountSwitch.App-win-Setup.exe` installs without administrator rights into `%LOCALAPPDATA%\AccountSwitch.App`, with a start menu and a desktop entry. `AccountSwitch.App-win-Portable.zip` runs from any folder and does not update itself. The files are not code-signed, so SmartScreen may warn. It needs the Edge WebView2 runtime, which Windows 11 and most Windows 10 have (without it: 2.5).
  - The installed copy checks on window show, one minute after start and every six hours. Automatic triggers share a one-hour minimum interval from the last attempt, including failures. Concurrent requests share one check. Velopack's public GithubSource makes one release-list API request (60/hour per shared IP) and up to ten public index downloads outside that quota, before redirects, retries and package downloads.
  - A pending package, including one found on startup, stays usable until a strictly newer download succeeds. Show one tray balloon per ready version. "재시작하여 업데이트" shows progress and gives the check and download together up to five seconds, then uses the newest ready package even on failure. Ordinary exit applies it without starting or waiting for network work. A package still pending at the next start, as after a shutdown of the PC, is applied then by Velopack; the check on window show finds anything newer.
- **Windows removal** puts the original login (기본 계정) back for every service that uses another account, unless the user removed it, and deletes the install folder only. Which engine does it: 2.7. The data folder stays. Should the original login not be back, installing again and using 기본 계정 brings it back.
- **macOS** (Apple silicon, macOS 13 or newer; no build for Intel): `AccountSwitch.dmg`, dragged to Applications. Signed ad hoc, so the first opening needs 시스템 설정, 개인정보 보호 및 보안, "그래도 열기" (from macOS 15 a right click no longer opens it). When the window says the server did not start, `xattr -cr /Applications/AccountSwitch.app` in a terminal helps. Updates every six hours, installed when the app ends (Sparkle), checked by an EdDSA signature: the private key is the repository secret `SPARKLE_PRIVATE_KEY`, the public one `src/desktop/mac/sparkle-public-key.txt`. With the private key lost, installed Mac apps take no more updates.
- **macOS removal:** there is no uninstaller, so the menu bar's "원래 로그인으로 되돌리기…" comes first; an app only moved to the trash leaves another account as the default login. The data folder stays.

Sparkle can resume a pending install without looking for a newer one ([Sparkle #2469](https://github.com/sparkle-project/Sparkle/issues/2469)). With automatic checks enabled, the Mac app checks in the background on the first launch of each version. Catching up can still take two restarts.

### 2.5 Programs, server and settings

- The window program (Windows C# with WebView2, macOS Swift with WKWebView) starts the app server, the engine (which of the two: 2.7), without a window of its own; the server gives both systems the same page and functions. It listens on `127.0.0.1` only, and only a caller that signed in with the random token of that start can use the API: the app's window, and a program of the same user that reads the token from `launch.json` in the data folder (a second start, 2.6, 8.4).
- **The port (#368)** is a free one that the system gives, but never one that browsers refuse to open ([the list](https://fetch.spec.whatwg.org/#port-blocking), such as 6000 or 10080). When the system gives such a one, the server holds it and asks again, so that it cannot come twice, and lets go of it once it has another. `ACCOUNTSWITCH_PORT` fixes the port instead. When that names a refused one, no page could open there and another port would be a surprise: the start ends and says in Korean to choose another number.
- **The data folder is for this user, the system and administrators (#364, ADR-043).** Each start of the server sees to it; a second start and the uninstall restore do not.
  - Windows: the folder takes no permissions from the folder it is in, and what is inside, now or later, has the folder's. A file or folder with permissions of its own loses them, except in `webview\`, where WebView2 sets its own. When the folder is already so, a start looks only at the folder and at `profiles\`, where a file moved in from elsewhere on the disk can bring its old permissions, and changes nothing. A file moved in while the app runs keeps them until the next start. macOS: the folder has mode 700.
  - Only the data folder: a link inside it is left as it is, and so is what it points to. When `ACCOUNTSWITCH_DATA` names another folder that already holds something, or the usual data folder is itself a link, only `profiles` and `launch.json` in it are set. A folder on a network share is left as it is.
  - The start waits for this, three seconds at most, before it signs anybody in and writes `launch.json`; what is left is done while the app runs. The user's own access is never taken away in between. When something cannot be set the app starts all the same, and the server names on its error output what is left: the folder, or an account's folder in `profiles`.
- **A second start** on the same data folder shows the running app, whose address and process are in `launch.json`, only when that process is this user's and is the one that listens on that port of `127.0.0.1`; the system is asked (`netstat`, on macOS `lsof`). Otherwise it starts the app. When the process lives and the system does not answer within five seconds, it starts the app if nothing listens on that port; if something does, it ends and says in Korean to restart the computer (ADR-043).
- **When the page asks the server (#394).** One reading serves the whole page, and the next one starts this long after its answer:

  | What | At rest | |
  |---|---|---|
  | The accounts and which is in use | 2 s | so a switch made elsewhere (2.2, 2.6) shows within 2 s |
  | The sign-ins | 5 s | 1 s while one runs, also with the window out of sight, because the person is in the browser then |
  | The use (2.3) | 1 min | also with the window out of sight: it keeps the numbers and the logins of unused accounts fresh |
  | Whether the CLIs and Paseo are there | never | 5 s while one is missing |

  Out of sight (in the tray; on Windows also minimized, on macOS also all of it covered) it asks for nothing else, and reads at once when it is shown again. The accounts and the sign-ins at rest are asked for only on the 계정 tab, at once when it is opened. What the user does on the page shows from its own answer.
- **In the tray on Windows (#407, ADR-049).** The shell tells the page that its window is hidden, which WebView2 does not see by itself, and has WebView2 give memory back until the window is opened again. The page is not suspended: what the table asks for out of sight goes on. A line the window shows in place of the page (the server keeps ending, no WebView2) is still there when the window is opened again.
- **When the server ends by itself**, the Windows shell starts it again, three times at most (then: 2.7), and writes when it ended, with its exit code, its process id and how long it ran, to `logs\engine-stderr-YYYY-MM-DD.log` in the data folder, after whatever the server printed on its error output (#14). An end the shell asked for writes nothing.
- **A list of accounts that cannot be read** (`profiles\profiles.json` is damaged or does not open): neither engine starts, so that it is never replaced by an empty one, and the window says so in Korean.
- **Without WebView2 (#5).** When Windows finds no WebView2 runtime, the window says so in plain Korean, "화면을 보여 줄 프로그램 없음", with the program's name, a button to Microsoft's own download page for it (`https://developer.microsoft.com/ko-kr/microsoft-edge/webview2/consumer/`, in the default browser) and 다시 확인, which tries again after the install without restarting AccountSwitch. Nothing is downloaded or installed by AccountSwitch. Any other failure to show the window asks to quit and start again. Windows' English message goes only to `logs\shell-YYYY-MM-DD.log` in the data folder.
- Claude Code is found as its own install, a global npm package or on the PATH; Codex CLI as a global npm package, through Homebrew or on the PATH. The macOS app takes the PATH of the login shell. `ACCOUNTSWITCH_CLAUDE_PATH` and `ACCOUNTSWITCH_CODEX_PATH` name the programs when they are elsewhere.
- From source, `npm start` opens the page in the default browser, or the one already running; `npm start -- --no-open` only prints the address. `ACCOUNTSWITCH_PORT` fixes the port (above), `ACCOUNTSWITCH_DATA` moves the data folder.

### 2.6 Accounts from a terminal (#361, ADR-042)

The shipped skill [`account-switch`](../../setup-content/claude/skills/account-switch/SKILL.md) (3.11) carries `scripts/account.mjs`, a command for a person or an agent on a computer where AccountSwitch is running, on Windows and macOS. It needs only Node. Its commands and exit codes are in that `SKILL.md`, the one place. What holds for the app:

- **Only what the 계정 tab's buttons do**, through the same endpoints, so the app's own checks hold: see the accounts, 사용, 자동 전환 on (80, 90, 95 or 99 %, or as it was) and off, and 다시 로그인 in address mode. Not adding, renaming, ordering, signing out or removing an account.
- **사용 is refused for an account whose sign-in has ended**, where the page shows 로그인 in its place. When the app cannot say whether it has, the switch goes on.
- **`list` keeps the order of the 계정 tab**, and shows its 자동 전환 실패 while the app reports one.
- **An account is named as the list shows it**, with the service when both have the name. A name that fits none or several is refused with the choices, never guessed.
- **Only the same user of the same computer.** The command reads the address and token of the running app from `launch.json`. It uses that address only when it is `http://127.0.0.1:<port>/`, connects without a proxy, follows no redirect, and before it sends anything on a connection it has the system confirm that the process named in the file is this user's and is the one listening on that port. Otherwise it stops, having sent nothing. What this does not prove is in ADR-042.
- **Output.** Never a token, session value or the app's address. A mail address is masked, in an account's name too, also with a full-width `＠` and with a quoted first part, and control characters are taken out of everything shown. An unexpected error is one line, never the error's own text. Nothing is written to disk.
- **다시 로그인 needs a terminal** for its input and its output. It shows the provider's address; the person types Claude's code there, unseen, or enters Codex's one-time code, shown once, on the provider's page. Nothing typed is echoed from the start of the command, and what was typed before the address was shown is dropped. A code may be typed again: Claude Code asks once more after one that was cut short, and the app cannot tell. A code is never an argument, an environment variable or piped in. Ctrl+Z does nothing. A sign-in already running for that service is left alone.
- **Stopping it**: Ctrl+C, Ctrl+Break or closing the terminal cancels the sign-in the command started and no other, then waits about 15 seconds at most for its end, also when the app does not answer. The CLI saves a login while the app still says that it runs, and the app calls it cancelled all the same. So once a code was sent, here or in the app's window, or ChatGPT's was shown, the command looks who is signed in now, for half a minute at most, and says it: as before (it may have been renewed), someone else, who it is now when no login was to be seen before, no login to be seen, or that it cannot tell. It does the same after a sign-in that failed. An end it could not see is said to be looked up in the app, and that the sign-in may have gone through.
- **When the connection drops while a sign-in starts**, the command looks once more and cancels one only when it is surely its own: the same account, started after the request (give or take the small difference between two processes' clocks). Otherwise it says to look in the app.
- **After the sign-in** it says whether the mail address is the one the account had before, or which one it is now when none was known. Two that look the same once masked are said to differ in the hidden part. Each look at the mail address is announced first, as it can take half a minute. As on the page, a sign-in as someone else is kept, not refused.
- The app not running, or answering in a way the command cannot read: one Korean line that says what to do.
- **How old the use is.** `list` says when the numbers were read only when they are old: the last look failed, or the sign-in needs renewing.
- **`list --json`** prints the same for another program: one JSON document on standard output, or nothing there when the command fails. It is ASCII, any other character written as `\uXXXX`, because Windows PowerShell reads a program's output in the system's code page. Messages go to standard error, and the exit codes are the same. It holds exactly these keys, all of them always there, in the words settled for #362. A time is ISO 8601 in UTC. No id, folder, token or mail address is in it.

  | Key | What |
  |---|---|
  | `version` | `1`. A change other than an added key raises it |
  | `accounts` | one entry per account, Claude's first, each service's in the order of the 계정 tab |
  | `accounts[].name` | the name the user gave it, a mail address in it masked, as the other commands take it |
  | `accounts[].service` | `"claude"` or `"codex"`, as the other commands take it |
  | `accounts[].active` | whether it is the account in use of its service |
  | `accounts[].needsSignIn` | whether it is signed out or its sign-in has ended |
  | `accounts[].checkedAt` | when the app read the use, whether it is fresh or old; null when it never did |
  | `accounts[].fiveHour`, `accounts[].sevenDay` | `{ "usedPercent", "resetsAt" }` of that limit: a whole number that may pass 100, and when the limit starts again, null when unknown. The whole entry is null when the use is unknown, and `fiveHour` also when the service reports no such limit (2.3) or ChatGPT's short limit is not one of five hours |
  | `accounts[].signInEndsAt` | when the sign-in ends, null when unknown (always for ChatGPT) |
  | `autoSwitch` | `{ "on", "threshold" }`: whether auto switch is on, and its threshold in percent |

### 2.7 The two engines (#389, #442, ADR-060)

The app holds two engines, side by side. Both answer the page alike and keep the same files.

| File (on Windows with `.exe`) | What it is | Runs |
|---|---|---|
| `AccountSwitch-engine` | the Rust engine (`src/engine/`) | always, unless the rules below say otherwise |
| `AccountSwitch-setup` | the Node engine (`src/server/`) | only as the way back, by the rules below. It then does everything, the setup too. Its name is from when it did the setup for the other one |

On Windows they are in `engine\` of the installed app, on macOS in `Contents/MacOS/`. Which one the window program starts, the same on both systems:

1. **The user's choice.** While the file `use-earlier-engine` is in the data folder: the Node engine.
2. **Otherwise the Rust engine.** When its file is missing, it cannot be started, or it ends before it gave its address: the Node engine, at once, until the app is quit. The same when it is still there 30 seconds after its start and has given no address: it is told to end as at a quit, by closing its input, and ended by force when it is still there 15 seconds later. An address that comes after it was told to end is not taken any more. The Node engine has no such limit.
3. **When the Rust engine ends by itself later**, it is started again as in 2.5. After the third time the Node engine is started, instead of giving up. That one is started again three times too, and then given up as in 2.5.
4. **Never two at once.** An engine is started only after the other process has ended, because two would renew the same login. An engine that belongs to another app and is only shown (2.5) is left alone.
5. **이전 엔진으로 실행** in the menu of the tray or the menu bar has a tick while the file of rule 1 is there. A press writes or removes the file and restarts the engine: stop, wait for its end, start. What went wrong before is forgotten then: taking the tick away tries the Rust engine again. While an install run is active it asks first, as quitting does (3.4). When only an engine of another app is shown, the choice counts from the next start.
6. **Each fall-back leaves a line** with its reason in the engine's error log (2.5). It never holds anything of a login.

`--restore-default-login` (2.4) is asked of the engine of rules 1 and 2, and so of the Node engine when the Rust one is missing, cannot be started, crashes or does not end in time. When the Rust engine refuses with a reason, that is the answer: it refuses a login that cannot be reached, which the Node engine would take for one that is not there (ADR-056). In development `ACCOUNTSWITCH_ENGINE` names the file of the first engine.

**Signed-out accounts after the update.** At its first start on a data folder the Rust engine counts the accounts that are signed out, from the files of the CLIs and before it renews anything. It counts again when the use was read for the first time (2.3), then also those whose renewal the service refused. When there are more than before, the page says so with both numbers, until there are no more than before. Then it never counts again. The two numbers are in `signed-out.json` in the data folder, and nothing else is.
