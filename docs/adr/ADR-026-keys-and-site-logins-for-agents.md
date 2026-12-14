# ADR-026 Keys and site logins for agents, kept by AccountSwitch

Status: accepted, 2026-12-11 (#151, #152, SPEC 8, DESIGN 5.8). Changes the global rules' Secrets and Browser sections (`setup-content/claude/CLAUDE.md`). *Amended 2026-12-14 by ADR-031: a stored site login is typed in the default browser, ego lite, without the agent seeing it, and in Paseo's browser only as the fallback.* *Amended 2026-12-14 (user, #202, #209): see "Cloudflare deploy token" and "One token per Cloudflare account" below.*

## Context

- Skills that fetch site data need API keys (`VWORLD_KEY`, `VWORLD_DOMAIN`, `DATA_GO_KR_KEY`, more later), and some data sites (first: the national geographic information platform, 국토정보플랫폼) need a sign-in before a download.
- Each person has their own keys and accounts, on their own PC. Nothing of them may enter the repository.
- The global rules said: never ask for, print or paste a secret, and never type a password or a code for the user; a person signs in once in Paseo's browser.
- The user decided (2026-12-11, in the comments of #151 and #152): each person enters the keys and the logins of the data sites they allow the agent to use in AccountSwitch, AccountSwitch keeps them in its own data folder, skills and projects read them from there, and for a site login Claude reads the id and password and types them into Paseo's browser.

## Decision

- **One store, in AccountSwitch's data folder** (`secrets.json`, SPEC 8). Names, kinds, descriptions and site addresses are plain JSON. Every value is encrypted with AES-256-GCM under one random key per store, and that key is protected by the operating system for the current user: on Windows with the Data Protection API in current-user scope (the sealed key lies in the same file), on macOS as an item of the login keychain. A copied file, or another user of the PC, cannot read a value.
- **The screen is a tab of its own, 키**, not a row of the 설치 tab. Entering a key is not an install, and keeping it apart keeps the old rule literally true: the setup wizard never reads or writes credentials.
- **The page never receives a value.** It gets names, kinds and at most the last four characters of a long key. Replacing an entry means typing it again.
- **AccountSwitch never sends a value anywhere and never logs one.** Values leave the store only through the reader.
- **The reader is a script of a shipped skill, `secret-store`** (`scripts/secret.mjs`), which AI 작업 설정 installs beside the other skills. It needs only Node, which the base group installs, and works the same on Windows and macOS. It prints exactly one value, or runs a program with keys as environment variables so that no value is printed at all. The alternative, a command of the engine's executable, was not chosen: the engine's place differs between installs and platforms, and a skill's place is fixed and already known to every session.
- **Only what the user marked as fine for an agent.** A key is entered for skills to use, so it is agent-use by being there. A site login is saved only with the mark "에이전트가 이 계정으로 로그인해도 괜찮아요" ticked, and the reader refuses its id and password without it. *Changed 2026-12-11 (user, #151): the mark is gone. Entering a login in the 키 tab is itself the will to let an agent use it, so a login is agent-use by being there, like a key. The file keeps writing `agentUse: true` for readers installed before the change.*
- **Never account logins.** The store never holds a login of Claude, Codex or GPT, GitHub or AccountSwitch itself. The engine refuses key names starting `ANTHROPIC_`, `CLAUDE_`, `OPENAI_`, `CODEX_`, `GITHUB_`, `GH_`, `ACCOUNTSWITCH_` and site addresses on `claude.ai`, `claude.com`, `anthropic.com`, `chatgpt.com`, `openai.com`, `github.com`. Mail and banking cannot be listed by address; the screen and the global rules say they are never stored. Account switching (`default-login.ts`, `account-profiles.ts`, `token-refresh.ts`, `keychain.ts`, `restore.ts`) is not touched, and the store is not part of `src/core/setup/`. *Since 2026-12-13 (#165) the 키 tab also has a GitHub 연결 row that starts gh's own sign-in and stores nothing: ADR-027.*
- **The global rules** keep "never ask for, print or paste a secret" for everything else, and gain one exception: a site login stored in the 키 tab (with the agent-use mark until #151 removed it) may be read and typed into that site's login fields in Paseo's browser, and nowhere else. They point at the `secret-store` skill, the one place that says how.

## The trade-off, plainly

A value Claude reads or types becomes part of the conversation: it is written into the session's record on this PC and is sent to the model provider with the conversation. Encryption at rest protects the file, not what an agent has read. That is why the store holds only what the user marked as fine for an agent, why a stored password must not be used anywhere else, and why accounts whose loss would cost much (Claude, GPT, GitHub, mail, banking, AccountSwitch) stay a person's own sign-in. Keys are handed to programs as environment variables, so they normally never enter the conversation; a site login has to, because Claude types it.

## Cloudflare deploy token (2026-12-14, #202)

The user decided that a Cloudflare API token scoped to deploying (Workers Scripts edit and R2 Storage edit on one account) and the account ID may be kept in the store, so that a shared page's first publication and its GitHub Actions deploy need no hand-copied token. Exactly `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are allowed despite the reserved `CLOUDFLARE_` prefix; everything else under `CLOUDFLARE_` and `CF_` (the Global API Key, the e-mail) and `cloudflare.com` as a login site stay refused, because those are the account. A scoped token can be rolled or deleted on its own page and reaches only what it names, which is why it is not treated as the account.

Two ways in and out of the store come with it, and both keep the rule that values are not printed:

- `secret.mjs gh-secret` puts named keys into a repository's GitHub Actions secrets through `gh secret set`, the value only on gh's standard input. It runs only when the user asks, for the repository they name.
- `secret.mjs set` and `ego-save.mjs` put a value in. They do not write `secrets.json` themselves: they go through the running engine with the launch link it leaves in the data folder for a second start, so the engine stays the one writer (no second sealing code, no race between two writers). `ego-save.mjs` takes a value a page shows once from ego lite to the store without the agent seeing it. Rejected: writing the file from the skill (a second writer, and the key sealing duplicated); a new authenticated route for skills (a new door into the engine, when the launch link, which only this user can read like the store, already is one).

## One token per Cloudflare account (2026-12-14, #209)

Replaces the two names of the note above. One Cloudflare login (an e-mail) holds several Cloudflare accounts, the user may sign in with other e-mails, and each project deploys to its own account (user, 2026-12-14). So:

- **A token belongs to one account, not to a login**: `CLOUDFLARE_API_TOKEN_<ACCOUNT>`, an account API token of that account only, `<ACCOUNT>` a label the user confirms. The plain `CLOUDFLARE_API_TOKEN` is refused for saving again.
- **The account ID is not kept in the store.** It is not a secret, and it belongs to the project: the top-level `account_id` of the project's wrangler config, which wrangler reads anyway. Rejected: `CLOUDFLARE_ACCOUNT_ID_<ACCOUNT>` entries (a second copy of what the project must say anyway); a line in the project's working notes naming the label (a second place for the same choice, and a label means nothing to wrangler).
- **The token is found from the account**, by asking Cloudflare's own check for account tokens, which only that account's tokens pass. So nothing ties a label to an ID, and renaming a label changes nothing in any project.
- **Repository secrets and local deploys use the plain names** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (`--cloudflare <project>`), so a project's deploy setup never changes with the account, and a local deploy goes to the project's account rather than to the Cloudflare 연결 login's.

## Consequences

- A person enters their keys once per PC, in the 키 tab, after the release that brings it, and presses 설치 on AI 작업 설정 so the reader skill is there.
- A skill that needs a key says so by name and reads it through `secret-store`; when it is missing, Claude tells the user to enter it in the tab and never asks for the value in chat.
- After a Windows password is reset by an administrator, or the keychain item is deleted, the values cannot be decrypted. The tab says so, and the user deletes the entries and enters them again; a store with no entries gets a new key.
- On a platform other than Windows and macOS the tab says the store is not available there.

## Rejected

- **A plain `.env` file per PC.** Any program or a copied file reads it in the clear.
- **Windows Credential Manager entries per value.** Node has no binding without a native module, and it would need a second, different design for macOS; one file with an OS-protected key is the same on both.
- **A person signing in by hand every time.** The user wants the downloads to run on their own, and decided that these data-site accounts are fine for an agent to know.
- **A row in the 설치 tab.** It would put credentials into the setup wizard, which the project's rules keep free of them.
