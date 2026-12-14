---
name: secret-store
description: Secret Store. How a skill or a project reads an API key or a data-site login that the user entered in AccountSwitch's 키 tab (VWORLD_KEY, VWORLD_DOMAIN, DATA_GO_KR_KEY, NGII_LOGIN, LAW_OC, a Cloudflare deploy token per Cloudflare account CLOUDFLARE_API_TOKEN_<ACCOUNT>, and the user's own), with the script `scripts/secret.mjs` - a key handed to a program as an environment variable so it is never printed, put into a GitHub repository's Actions secrets without being printed, a key shown once on a web page (Cloudflare's new API token) moved from ego lite into the 키 tab with `scripts/ego-save.mjs` without Claude seeing it, which Cloudflare account a project deploys to (its wrangler config's account_id) and the token that goes with it, the steps to turn on Cloudflare R2 and make a deploy token for one account, a site login only typed into that site's sign-in form, in ego lite through `scripts/ego-fill.mjs` without Claude seeing it, or in Paseo's browser as the fallback - and the rules that hold everywhere - never ask for a value in chat, never write one into chat, issues, documents, commits or logs, never store or type an account of Claude, GPT, GitHub, Cloudflare, Vercel, mail, banking or AccountSwitch (a scoped Cloudflare deploy token is not an account). Use when a skill or script needs an API key or a site login, when a site asks for a sign-in during a data download, when a key is missing, when a repository's GitHub Actions need a key as a secret, when a Cloudflare deploy token or R2 is needed, or for 키 넣었어, GitHub 비밀 값, Actions secret, Cloudflare 토큰, 배포용 토큰, R2 켜기, API 키, 인증키, 브이월드 키, 공공데이터 키, 법제처 키, 국토정보플랫폼 로그인, 사이트 로그인.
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
| `node secret.mjs run [--cloudflare <project>] <NAME>[=<ENV>]... -- <program> [args...]` | runs the program with each named key as an environment variable of that name, or of `<ENV>`. Prints nothing of its own. `--cloudflare`: below |
| `node secret.mjs get <NAME>` | prints a key's value, exactly, with no newline |
| `node secret.mjs get <NAME> id` / `password` / `site` | a site login's id, password or address |
| `node secret.mjs set <NAME>` | saves a key read from **standard input** into the 키 tab, through the running AccountSwitch (which must be open). Prints `saved <NAME>` |
| `node secret.mjs remove <NAME>` | deletes an entry, through the running AccountSwitch. Only when the user asks |
| `node secret.mjs gh-secret [--cloudflare <project>] <NAME>[=<SECRET>]... --repo <owner/repo>` | puts each key into that repository's GitHub Actions secrets, under its own name or `<SECRET>`, with `gh secret set`, the value on gh's standard input. Prints `set <SECRET> in <repo>`, and gh's lines with any value masked |
| `node secret.mjs cloudflare-account [<project>]` | the `account_id` of the project's wrangler config (`wrangler.jsonc`, `wrangler.json` or `wrangler.toml`, top level), or exit 1 when it names none |
| `node secret.mjs cloudflare-token [<project>]` | the name of the stored `CLOUDFLARE_API_TOKEN_<ACCOUNT>` that is a token of that account, found by asking Cloudflare's own check for account tokens; never its value |

`set` is only for a value Claude never sees (handed over by `ego-save.mjs`) or one that is not secret. Never ask the user for a value to feed it: the user types secrets into the 키 tab.

Exit codes: 0 done; 1 not stored, or refused; 2 a usage mistake; 3 the store cannot be read or unlocked. The message on standard error says what to do and never holds a value.

## Using a key

Hand the key to the program that needs it as an **environment variable**, the usual way. With `run` the value never passes through the shell or the conversation:

```sh
node ~/.claude/skills/secret-store/scripts/secret.mjs run VWORLD_KEY VWORLD_DOMAIN -- uv run fetch_parcels.py
```

The program reads `os.environ["VWORLD_KEY"]` (Python) or `process.env.VWORLD_KEY` (Node). `run` starts the program without a shell, so on Windows it must be an `.exe` (`uv`, `py`, `node`, `python`), not a `.cmd` or `.bat` such as `npm` or `npx`; start those through `node` with the script's path instead.

A script of a skill may also call `get` itself and keep the value in memory. Never `echo` a value, never pass it as a command-line argument, never write it into a file in a repository, and never put `get`'s output where it is printed.

## Putting a key into GitHub Actions

Only when the user asks for it, for a named repository. GitHub 연결 in the 키 tab must be signed in (gh's own login):

```sh
node ~/.claude/skills/secret-store/scripts/secret.mjs gh-secret SHARE_PASSWORD=PAGE_PASSWORD --repo owner/repo
```

A value the user chose (a shared page's password) is entered in the 키 tab first as a key of its own (**+ 직접 추가**), then put in the same way. Site logins are refused. Afterwards `gh secret list --repo owner/repo` shows the names and dates, never a value.

## Saving a value shown on a web page: `scripts/ego-save.mjs`

Some sites show a new key once (Cloudflare's "token created" page). Never read it, snapshot it or screenshot it: ego's snapshot shows page text. Instead, on that page:

1. Write an `ego-browser` script for the page that calls `await egoSave(page, /<pattern>/)`, the pattern matching the whole value:

   ```js
   const task = await useTaskSpace("<the task's space>");
   const page = task.page("p1"); // the page that shows the value
   await egoSave(page, /[A-Za-z0-9_-]{40,}/); // stops unless the page is on --host
   ```

2. Run it with the entry's name and the page's host:

   ```sh
   node ~/.claude/skills/secret-store/scripts/ego-save.mjs CLOUDFLARE_API_TOKEN_<ACCOUNT> --host dash.cloudflare.com <script file>
   ```

   `egoSave` checks the page's host, takes the one field value or text on the page that matches the whole pattern (none or two different ones: it stops), and hands it back under a random mark. `ego-save.mjs` takes that line out of ego's output, masks the value everywhere else, and saves it with `secret.mjs set`. It prints `ego-save: saved <NAME> in the 키 tab`, or why nothing was saved. Codex CLI: `~/.agents/skills/secret-store/scripts/ego-save.mjs`.

3. Check with `node secret.mjs list`. When it fails, ask the user to press the page's copy button and paste the value into the row in the 키 tab, before leaving the page (it is not shown again).

## Cloudflare: which account, its token, R2

One Cloudflare login (an e-mail) can hold several Cloudflare accounts, and the user may sign in with other e-mails too. Each project deploys to **one account**, and each account has **one deploy token** in the 키 tab, `CLOUDFLARE_API_TOKEN_<ACCOUNT>`: an account API token of that account only, so which e-mail owns it does not matter. The account ID is not a secret and is not in the 키 tab: the project names its account in one place, the `account_id` of its wrangler config, which wrangler reads anyway.

- `--cloudflare <project>` (for `gh-secret` and `run`) reads that `account_id`, finds the account's token (`cloudflare-token`), and hands both over under the plain names `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. A repository's secrets and a local deploy therefore always use the plain names; the project's deploy setup never changes with the account.
- Local deploys use the same token: `run --cloudflare <project> -- node <wrangler.js> deploy`. The 키 tab's Cloudflare 연결 login does not decide the account.

A project with no account yet, the account's token, R2, and what each step leaves to the user: [references/cloudflare.md](references/cloudflare.md).

## Using a site login

For any login the user stored in the 키 tab (storing it is the consent), and only to sign in to **that site**: type it into the site's own sign-in form in the default browser of the global rules (Browser). The form may be on another host of the same organization that the site's own sign-in button leads to (국토정보플랫폼's form is on `www.ngii.go.kr`); never on any other site.

### In ego lite (the default): `scripts/ego-fill.mjs`, without seeing the values

1. Open the site in ego and follow its own sign-in button to the page with the id and password fields. Note that page's host.
2. Write an `ego-browser` script for that page that signs in with `egoFill`, which `ego-fill.mjs` puts in front of it:

   ```js
   const task = await useTaskSpace("<the task's space>");
   const page = task.page("p2"); // the page with the form
   const receipt = await egoFill(page, {
     id: 'input[name="<id field>"]',
     password: 'input[name="<password field>"]',
     press: "<the sign-in button>",
   });
   if (receipt?.dialog) console.log("dialog:", receipt.dialog); // read it, then acceptDialog()
   ```

   `egoFill` stops unless the page is on `--host`, waits for the page to settle, fills, waits a moment and compares the fields inside the page with what was stored. A field that changed is filled once more; when it changes again it stops with the reason and **presses nothing**. It prints whether the fields hold the values, never a value. The field selectors are CSS (not ego's `loc=`); the button may be either. A form that asks for the id first and the password on the next page: two calls, each with its one field and the button. Never press the button yourself around it.

3. Run it, with the stored name and the form's host:

   ```sh
   node ~/.claude/skills/secret-store/scripts/ego-fill.mjs NGII_LOGIN --host www.ngii.go.kr <script file>
   ```

   Codex CLI: `~/.agents/skills/secret-store/scripts/ego-fill.mjs`. It reads the login, refuses a host that is neither the stored site's host nor under its registrable domain (never a bare `go.kr` or `co.uk`), puts `egoFill` with the values in front of the script, runs `ego-browser nodejs` with the script on standard input, and prints ego's output with the id shown as `<id>` and the password as `***`. Nothing goes into a file or onto a command line. It finds `ego-browser` on the PATH or where ego lite installs it; `--ego <program>` names another.
4. Check the result with a fresh snapshot after the page has left the form. Never snapshot or screenshot a form while it holds the values: ego's snapshot shows a filled id in plain text.
5. A refusal is not a wrong password until proven. On 국토정보플랫폼 (2026-12-14) a form sent right after the sign-in popup opened was answered "회원정보를 찾을 수 없습니다" although both fields held the stored values; the same form pressed after the page had settled signed in. In a later sign-in the id field held another value right after it was filled (#234); `egoFill` waits and checks for both. After a refusal press once more; after two refusals stop and tell the user, because sites lock an account after a few.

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

- Never store, read or type an account of Claude, Codex or GPT, GitHub, Cloudflare, Vercel, mail, banking or AccountSwitch itself. Those stay the person's own sign-in. AccountSwitch refuses such names and addresses as well. The one exception is a Cloudflare **deploy token** of one account with only the permissions in [references/cloudflare.md](references/cloudflare.md), as `CLOUDFLARE_API_TOKEN_<ACCOUNT>` (user, 2026-12-14, #202, #209): never the Global API Key, the account's e-mail or password.
- Never read the store file directly, and never look at another credential store (a browser's passwords, the keychain, Windows Credential Manager), not even to check whether something exists.
- Never copy a value between PCs or into a repository secret on your own: `gh-secret` runs only when the user asks, for the repository they name.
