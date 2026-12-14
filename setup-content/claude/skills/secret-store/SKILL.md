---
name: secret-store
description: Secret Store. How a skill or a project reads an API key or a data-site login that the user entered in AccountSwitch's 키 tab (VWORLD_KEY, VWORLD_DOMAIN, DATA_GO_KR_KEY, NGII_LOGIN, LAW_OC and the user's own), with the script `scripts/secret.mjs` - a key handed to a program as an environment variable so it is never printed, a site login only typed into that site's sign-in form, in ego lite through `scripts/ego-fill.mjs` without Claude seeing it, or in Paseo's browser as the fallback - and the rules that hold everywhere - never ask for a value in chat, never write one into chat, issues, documents, commits or logs, never store or type an account of Claude, GPT, GitHub, Cloudflare, Vercel, mail, banking or AccountSwitch. Use when a skill or script needs an API key or a site login, when a site asks for a sign-in during a data download, when a key is missing, or for 키 넣었어, API 키, 인증키, 브이월드 키, 공공데이터 키, 법제처 키, 국토정보플랫폼 로그인, 사이트 로그인.
---

# Secret Store

Each person enters their own API keys, and the logins of data sites they allow an agent to use, in AccountSwitch's **키** tab. AccountSwitch keeps them in its data folder, encrypted so that only this user on this PC can open them. This skill is the one way Claude and the skills read them.

## The reader

`scripts/secret.mjs` in this skill's folder. Its installed place:

| PC | Path |
|---|---|
| Claude Code | `~/.claude/skills/secret-store/scripts/secret.mjs` |
| Codex CLI | `~/.agents/skills/secret-store/scripts/secret.mjs` |

It needs only Node. It reads `ACCOUNTSWITCH_DATA` when set, as AccountSwitch does.

| Command | Does |
|---|---|
| `node secret.mjs list` | names, kinds and sites, one per line; never a value. Use it to see what is there |
| `node secret.mjs run <NAME>... -- <program> [args...]` | runs the program with each named key as an environment variable of that name. Prints nothing of its own |
| `node secret.mjs get <NAME>` | prints a key's value, exactly, with no newline |
| `node secret.mjs get <NAME> id` / `password` / `site` | a site login's id, password or address |

Exit codes: 0 done; 1 not stored, or refused; 2 a usage mistake; 3 the store cannot be read or unlocked. The message on standard error says what to do and never holds a value.

## Using a key

Hand the key to the program that needs it as an **environment variable**, the usual way. With `run` the value never passes through the shell or the conversation:

```sh
node ~/.claude/skills/secret-store/scripts/secret.mjs run VWORLD_KEY VWORLD_DOMAIN -- uv run fetch_parcels.py
```

The program reads `os.environ["VWORLD_KEY"]` (Python) or `process.env.VWORLD_KEY` (Node). `run` starts the program without a shell, so on Windows it must be an `.exe` (`uv`, `py`, `node`, `python`), not a `.cmd` or `.bat` such as `npm` or `npx`; start those through `node` with the script's path instead.

A script of a skill may also call `get` itself and keep the value in memory. Never `echo` a value, never pass it as a command-line argument, never write it into a file in a repository, and never put `get`'s output where it is printed.

## Using a site login

For any login the user stored in the 키 tab (storing it is the consent), and only to sign in to **that site**: type it into the site's own sign-in form in the default browser of the global rules (Browser). The form may be on another host of the same organization that the site's own sign-in button leads to (국토정보플랫폼's form is on `www.ngii.go.kr`); never on any other site.

### In ego lite (the default): `scripts/ego-fill.mjs`, without seeing the values

1. Open the site in ego and follow its own sign-in button to the page with the id and password fields. Note that page's host.
2. Write an `ego-browser` script for that page in which `__ID__` and `__PASSWORD__` stand for the values and which calls `await egoFillCheck(page)` on the form's page before filling it:

   ```js
   const task = await useTaskSpace("<the task's space>");
   const page = task.page("p2"); // the page with the form
   await egoFillCheck(page); // stops unless the page is on --host
   await page.waitForLoadState("networkidle"); // a form sent too early is refused (below)
   await page.fill('input[name="<id field>"]', __ID__);
   await page.fill('input[name="<password field>"]', __PASSWORD__);
   // Prints true or false, never a value.
   console.log(await page.evaluate(
     ({ id, pw }) => document.querySelector('input[name="<id field>"]').value === id &&
       document.querySelector('input[name="<password field>"]').value === pw,
     { id: __ID__, pw: __PASSWORD__ },
   ));
   const receipt = await page.click("<the sign-in button>");
   if (receipt?.dialog) console.log("dialog:", receipt.dialog); // read it, then acceptDialog()
   ```

3. Run it, with the stored name and the form's host:

   ```sh
   node ~/.claude/skills/secret-store/scripts/ego-fill.mjs NGII_LOGIN --host www.ngii.go.kr <script file>
   ```

   Codex CLI: `~/.agents/skills/secret-store/scripts/ego-fill.mjs`. It reads the login, refuses a host that is neither the stored site's host nor under its registrable domain (never a bare `go.kr` or `co.uk`), puts the values in as string literals, runs `ego-browser nodejs` with the script on standard input, and prints ego's output with the id shown as `<id>` and the password as `***`. Nothing goes into a file or onto a command line. It finds `ego-browser` on the PATH or where ego lite installs it; `--ego <program>` names another.
4. Check the result with a fresh snapshot after the page has left the form. Never snapshot or screenshot a form while it holds the values: ego's snapshot shows a filled id in plain text.
5. A refusal is not a wrong password until proven. On 국토정보플랫폼 (2026-12-14) a form sent right after the sign-in popup opened was answered "회원정보를 찾을 수 없습니다" although both fields held the stored values; the same form pressed after the page had settled signed in. Wait for the page, check the fields as above, and press once more; after two refusals stop and tell the user, because sites lock an account after a few.

When ego's own autofill has already filled the form, press its sign-in button without reading the values (global rules, Browser).

### In Paseo's browser (the fallback)

1. Open the sign-in page in Paseo's browser, in the tab that does the work, and check its host as above.
2. Read the id and the password with `get <NAME> id` and `get <NAME> password`, and type them into the page's login fields (`browser_fill` or `browser_type`). Do not take a screenshot or snapshot while a field shows its value.

### Either way

A code sent by SMS or e-mail, a captcha, or a second factor is the user's: ask them to do that step in the same tab.

What Claude reads or types is part of the conversation: it stays in the session's record on this PC and goes to the model provider. With `ego-fill.mjs` the values do not enter the conversation; in Paseo's browser they do. So:

- The id and the password are never written into chat, an issue, a document, a commit, a log or a file.
- A stored password must not be used anywhere else; if the user says it is, suggest they change it on that site first.

## When something is missing

- **Not stored** (exit 1): tell the user, in Korean, which name is missing, what it is for and that they enter it in AccountSwitch → 키. Never ask for the value in chat, and never offer to save it for them.
- **Cannot be unlocked** (exit 3): the store was made by another Windows user or PC, or the keychain item is gone. The user deletes the entries in the tab and enters them again.
- **No reader** (the file is not at its path): AccountSwitch's AI 작업 설정 was not applied after the release that brings this skill. The user presses 설치 on that row in the 설치 tab.

## Never

- Never store, read or type an account of Claude, Codex or GPT, GitHub, Cloudflare, Vercel, mail, banking or AccountSwitch itself. Those stay the person's own sign-in. AccountSwitch refuses such names and addresses as well.
- Never read the store file directly, and never look at another credential store (a browser's passwords, the keychain, Windows Credential Manager), not even to check whether something exists.
- Never copy a value between PCs or into a repository secret on your own: that is the user's to ask for.
