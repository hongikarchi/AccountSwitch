# ADR-031 ego lite is the default browser for AI work, with Paseo's browser as the fallback

Status: accepted, 2026-12-14 (#200, SPEC 3.3, 3.11 Browser, 3.12, 8.4). Replaces the browser choice of #90 in the global rules' Browser section, and amends ADR-026's Secrets exception (where a stored site login is typed). Follows ADR-020 for an installer whose publisher states no hash.

## Context

- Since #90 the global rules made Paseo's browser the default inside Paseo, and other browser tools a last resort.
- #200 compared four tools by giving each the same three tasks on one Windows PC (2026-12-14): a data site's sign-in and download (국토정보플랫폼, from `https://map.ngii.go.kr/ms/map/NlipMap.do`), checking a page we built (open, click, widths 390, 820 and 1440, screenshots), and reading public sites (법제처, 서울도시공간포털). The tools: Paseo's browser, Aside, Claude in Chrome, ego lite (Citro Labs, free, MIT).
- What the comparison found:
  - **ego lite** did all three. It followed the site's sign-in popups, typed a stored login handed to it by a script without the agent seeing it, saved downloads and screenshots where asked, and ran two jobs at once. Its first-run setup brought in Chrome's sign-ins, cookies, history and extensions, and its autofill filled sign-in forms from them. Its installer adds an `ego-browser` skill to every agent's skills folder and ego's own updater with two Windows services.
  - **Paseo's browser** did all three, but did not show the popups the sign-in opens (the popup's address had to be opened in the tab), and put a download only into the user's 다운로드 folder. It is separate from the user's own browsing data.
  - **Aside** drives the user's own browser profile: it was already signed in, and a confirm dialog accepted on its own signed the user out. Typing a login into it was stopped by Claude Code's automatic safety check.
  - **Claude in Chrome** needed a separate `claude --chrome` session, could not open a page on `127.0.0.1` with default settings, did not change the page's width, and could not reach the sign-in popup.
- The report recommended keeping Paseo's browser, for privacy. The user decided otherwise, knowing that ego lite uses the data brought in from Chrome (2026-12-14, in #200): "나는 모든 사이트를 ai로 열고 싶은거임. 딱히 제한을 두고 싶지 않아".

## Decision

- **ego lite is the default for all browser work**, in Paseo and outside it, through its `ego-browser` skill and command, with the sign-ins, cookies and history the user brought in from Chrome.
- **Paseo's browser is the fallback** when ego lite is missing, its first-run setup is not finished, or it cannot do the job; another browser tool only when neither can. The rule wins over other browser skills' "prefer me" text (Aside, Claude in Chrome).
- **No list of sites the AI may not open.**
- **Autofilled sign-ins:** when ego's autofill has filled a sign-in form, the AI may press the sign-in button on any site, without reading the filled values (user, 2026-12-14).
- **Stored site logins (amends ADR-026):** a login stored in the 키 tab is typed into that site's sign-in form in the default browser. In ego lite the `secret-store` skill's `scripts/ego-fill.mjs` reads it and hands it to ego on standard input, with the output masked, so the agent never sees it; it refuses a form whose host is neither the stored site's host nor under its registrable domain (`www.ngii.go.kr` for `map.ngii.go.kr`), never a bare public suffix such as `go.kr`. In Paseo's browser, the fallback, the agent still types it as before.
- **What does not change:** the 키 tab never stores, and no AI types, the logins of Claude, ChatGPT, GitHub, Cloudflare, Vercel, mail, banking or AccountSwitch. No id or password is written into chat, issues, documents, commits or logs.
- **The 설치 tab installs ego lite** (`ego-lite`, its own card, ticked by default like Paseo's, user 2026-12-14), latest, on Windows by winget alone: Citro Labs states no hash for its installers, so, as for Slack (ADR-020), there is no installer of ours behind winget, only a link. On macOS the item was a link and a check only; since #263 (2026-12-14) it installs the publisher's disk image held to its signature, as ADR-020 does for Slack, its signing team having been read on a Mac. After installing, AccountSwitch leaves updates to ego's own updater.

## Consequences

- With the Chrome data brought in, an agent reaches every site the user is signed in to, with the user's history and cookies. That is the user's choice; the global rules say so plainly.
- Mistakes act on the user's real sign-ins (the Aside run showed how: a sign-out). The rules keep "never type another password or a code for the user".
- ego's first-run window is the publisher's and asks for the user's answers; AccountSwitch cannot finish it.
- Whether a silent winget install opens that window, ego's per-user install place, and everything on macOS are **verify** (#200).
- `ego-fill.mjs` itself ran once on this PC (2026-12-14, 국토정보플랫폼, ego lite 0.6.5.30): Claude Code's automatic safety check let it run, the fields held exactly the stored values, and the sign-in succeeded. The first two presses, sent before the page had settled, were answered "회원정보를 찾을 수 없습니다"; the skill says to wait, check the fields, and stop after two refusals. During #200 a prototype of the same idea passed the check for ego and the check stopped it for Aside. Whether the check always lets it through is not known (**verify**).

- In a later sign-in there the id field held another value right after it was filled (#234). Since then `ego-fill.mjs` fills, waits, compares and presses in one function of its own (`egoFill`) and refuses a script that does these steps itself: a check that the agent has to remember can be left out, and repeated wrong sign-ins lock an account. Run in ego lite on 2026-12-14 on a local page with made-up values: a field that kept changing was not sent.

## Rejected

- **Keep Paseo's browser as the default** (the report's recommendation): separate from the user's data, but the user wants every site open to the AI with their own sign-ins.
- **Aside** as the default: it works in the user's own profile with its own memory and history tools, and its confirm handling signed the user out during the test.
- **Claude in Chrome**: did not do the page check or the sign-in in the test, and every use is an extra Claude session.
- **A fallback installer from the publisher's CDN**: no hash to hold it to (SPEC 3.3).
