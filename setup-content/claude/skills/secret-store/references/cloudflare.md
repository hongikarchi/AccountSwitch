# Cloudflare: R2 and the deploy token

How a page or a small server published on Cloudflare (Workers, with files in R2) chooses its Cloudflare account, gets that account's deploy token into the 키 tab as `CLOUDFLARE_API_TOKEN_<ACCOUNT>`, and, when the user asks, hands the token and the account ID to a repository's GitHub Actions secrets as `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Decided by the user on 2026-12-14 (AccountSwitch #202, #209).

Who does what:

| Step                                                          | Who                                             |
| ------------------------------------------------------------- | ----------------------------------------------- |
| Opening pages, moving through menus, filling the token form   | Claude, in ego lite                             |
| Pressing a sign-in that ego's autofill filled                 | Claude may press it, without reading the values |
| Any other sign-in, a code sent by e-mail or an app, a captcha | the user, in the same ego tab                   |
| The card number and the button that subscribes or pays        | the user                                        |
| Reading the new token                                         | nobody: `ego-save.mjs` moves it into the 키 tab |
| Billing name and address on the R2 payment form | Claude may type them when the user gives them for this; the card fields and the subscribe button stay the user's |

The Cloudflare account itself (its e-mail, password, Global API Key) is never stored in the 키 tab. The 키 tab's **Cloudflare 연결** row is a separate thing: it signs wrangler in for deploys from this PC and keeps nothing in AccountSwitch.

Cloudflare's screens change. The names below are those of the first real run (ego lite 0.6, 2026-12-14); when a name differs, follow the page and correct this file.

## 1. The project's account

1. `node ~/.claude/skills/secret-store/scripts/secret.mjs cloudflare-account <project folder>`. It prints the `account_id` of the project's wrangler config: go to 4. Exit 1: the project has no account yet, go on.
2. Sign in to Cloudflare in ego (below) and list the accounts this login can see, with the page's own session. Print names only, never IDs:

   ```js
   const r = await page.fetch("/api/v4/accounts?per_page=50");
   console.log(JSON.parse(r.body).result.map((a) => a.name));
   ```

   (`wrangler whoami` in the project lists them too, for the login of Cloudflare 연결.) Ask the user once which account the project deploys to. If it belongs to another e-mail, stop and ask the user to sign in with that e-mail in ego.
3. Write its ID into the project's wrangler config as the top-level `account_id` (`result[].id` of the list; it is not a secret). Do it in that project's own tab or worktree, as part of its change, never from another project. A project without a wrangler config yet gets the minimal one its first deploy needs. No other place in the project repeats the ID: the repository secret `CLOUDFLARE_ACCOUNT_ID` is written from it.
4. `node secret.mjs cloudflare-token <project folder>` prints the name of the account's token in the 키 tab. Exit 1 with "no token": make one (3, after 2 when R2 is not on yet). Exit 1 with "all tokens of this account": ask the user to keep one in the 키 tab.
5. Then use them (4).

An account name can be the owner's e-mail address: never copy names into a file, an issue or a commit.

### Signing in in ego

1. Open `https://dash.cloudflare.com` in ego. ego lite brings the user's Chrome sign-ins, so it often opens signed in. On the sign-in page, check without reading the values whether ego's autofill filled it (`el.matches(":autofill")` on the password field: Chrome does not expose an autofilled password to the page until a click, so its `value` reads empty); if so press **Sign in**; otherwise ask the user to sign in in that tab.
2. Cloudflare may then show "Let's make your profile extra secure" (`/two-factor-interstitial`). It changes nothing to press **Skip for now**; tell the user that two-factor sign-in is worth turning on.

## 2. Turn on R2

R2 asks for a payment method even on the free allowance.

1. Sign in (1, "Signing in in ego") and open `https://dash.cloudflare.com/<account ID>/r2/overview`. If it offers **Create bucket**, R2 is on: go to 3.
2. Otherwise it shows "Get started with R2", the free monthly allowance (10 GB storage, 1M Class A and 10M Class B operations), "Total Due Now $0.00", and the button **Add R2 subscription to my account**. Without a card on file the button leads to `/r2/checkout/payment`: billing fields (first and last name, a country list, where South Korea is "Korea, South", address lines 1 and 2, city, state, ZIP code, organization, account type), the card fields in Stripe's frames, and two agreement boxes.
3. Stop there. Give the tab to the user (`task.handOff()`) and tell them, in Korean, to type the card details and press the button that subscribes, and to say when it is done. When the user gives billing details for this, Claude may type them into the billing fields, never into a file or a report. Take no snapshot or screenshot while the form holds their details, and never type into the card fields.
4. When the user says it is done, take the space back, open the R2 overview again and check that **Create bucket** is offered.

## 3. Make the deploy token

Use an **account API token**: it belongs to the one account, so it reaches nothing else, and `cloudflare-token` can tell its account. Its 키 tab name is `CLOUDFLARE_API_TOKEN_<ACCOUNT>`, `<ACCOUNT>` a label the user confirms: by default the account's name upper-cased, every other character turned into `_` (`my-team` becomes `MY_TEAM`), made unique when two logins have accounts of the same name; never an e-mail address.

1. Open `https://dash.cloudflare.com/<account ID>/api-tokens` and follow **Create Token** (a link to `/api-tokens/create`).
2. Fill the form:
   - **Token name**: the project and `deploy`, such as `my-site-deploy`.
   - **Permission policies**: **Start from scratch** · **Custom**. The policy's scope is **Entire account**, for this account. In **Search for permission groups...** search `Workers Scripts` and tick **Edit** on **Workers Scripts** (marked Legacy; the newer **Workers** group has Editor and Admin), then search `R2` and tick **Edit** on **Workers R2 Storage**. Nothing else unless the project needs it, and ask the user first: **Edit** on **D1** only when the project uses a D1 database, a custom domain's route likewise. **Close editor** shows the policy as "Workers Scripts Write, Workers R2 Storage Write".
   - **Token expiration**: **No expiration** unless the user wants an end date. Leave **Client IP address filtering** empty (GitHub Actions runs from changing addresses).
3. Press **Review token**. A snapshot here is fine: check the summary lists only that account and the permissions chosen in step 2.
4. Press **Create token**. From now on take **no snapshot and no screenshot** until the page has been left: the token is on it, once, under "Your API Token". The same page also shows R2's S3 credentials (Access Key ID, a 64-character hexadecimal Secret Access Key), so a loose pattern matches two values.
5. Save it straight from the page with `ego-save.mjs`, with a pattern only the token matches (it starts `cf`, a few letters and `_`):

   ```js
   const task = await useTaskSpace("<the task's space>");
   const page = task.page("<the tab with the token>");
   await egoSave(page, /cf[a-z]{1,4}_[A-Za-z0-9_-]{40,}/);
   ```

   ```sh
   node ~/.claude/skills/secret-store/scripts/ego-save.mjs CLOUDFLARE_API_TOKEN_<ACCOUNT> --host dash.cloudflare.com <script file>
   ```

   If it says no value or two values matched, look only at counts and lengths (never a value) to fix the pattern, or ask the user to press the page's copy button and paste the token into AccountSwitch → 키 → Cloudflare 배포 → **+ 계정 추가**, under the label, before leaving the page.

6. Leave the page and finish the ego space. Then `node secret.mjs cloudflare-token <project folder>` checks it: it prints the new name only when Cloudflare says the token is an active token of the project's account.

## 4. Using them

- **GitHub Actions**, only when the user asks, for the repository they name:

  ```sh
  node ~/.claude/skills/secret-store/scripts/secret.mjs gh-secret --cloudflare <project folder> --repo owner/repo
  ```

  It sets `CLOUDFLARE_API_TOKEN` from the account's token and `CLOUDFLARE_ACCOUNT_ID` from the project. The workflow reads them as `${{ secrets.CLOUDFLARE_API_TOKEN }}` and `${{ secrets.CLOUDFLARE_ACCOUNT_ID }}` (for example `cloudflare/wrangler-action`'s `apiToken` and `accountId`).

- **From this PC**, deploy with the same token, not the Cloudflare 연결 login: with the token in its environment wrangler uses it and ignores its own login, so the project's account decides. On Windows wrangler is an npm `.cmd`, so start its script through Node (AccountSwitch SPEC 8.7 says where npm puts it):

  ```sh
  node ~/.claude/skills/secret-store/scripts/secret.mjs run --cloudflare <project folder> -- node <wrangler.js> deploy
  ```

  `<wrangler.js>` is the full path, on Windows usually `%APPDATA%\npm\node_modules\wrangler\bin\wrangler.js` written out (`run` starts no shell, so nothing in it is expanded).

- **A permission added later** (such as D1, when a project starts to need it; ask the user first): on the account's API tokens page, **Token actions** · **Edit** · **Edit policy**, tick it, **Close editor**, **Review token**, **Update token**. The token keeps its value (measured 2026-12-14), so nothing is saved again in the 키 tab or in any repository. Not **Roll**, which makes a new value. If Cloudflare asks for a payment or for terms to be accepted, stop and ask the user.

- A token that leaked, or is no longer needed, is deleted on the account's API tokens page (**Roll** makes a new value, which is saved again with 3.5).
