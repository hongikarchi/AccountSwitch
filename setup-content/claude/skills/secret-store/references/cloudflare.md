# Cloudflare: R2 and the deploy token

How a page or a small server published on Cloudflare (Workers, with files in R2) gets the two keys its deploy needs, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, into the 키 tab and, when the user asks, into a repository's GitHub Actions secrets. Decided by the user on 2026-12-14 (AccountSwitch #202).

Who does what:

| Step                                                          | Who                                             |
| ------------------------------------------------------------- | ----------------------------------------------- |
| Opening pages, moving through menus, filling the token form   | Claude, in ego lite                             |
| Pressing a sign-in that ego's autofill filled                 | Claude may press it, without reading the values |
| Any other sign-in, a code sent by e-mail or an app, a captcha | the user, in the same ego tab                   |
| The card number and the button that subscribes or pays        | the user                                        |
| Reading the new token                                         | nobody: `ego-save.mjs` moves it into the 키 tab |

The Cloudflare account itself (its e-mail, password, Global API Key) is never stored in the 키 tab. The 키 tab's **Cloudflare 연결** row is a separate thing: it signs wrangler in for deploys from this PC and keeps nothing in AccountSwitch.

Cloudflare's screens change. The menu names below were written from Cloudflare's documentation as of 2026-12 and are **verify** until the first real run; when a name differs, follow the page and correct this file.

## 1. Sign in and find the account ID

1. Open `https://dash.cloudflare.com` in ego. ego lite brings the user's Chrome sign-ins, so it often opens signed in. If ego's autofill filled the sign-in form, press its sign-in button; otherwise ask the user to sign in in that tab.
2. Once signed in, the address is `https://dash.cloudflare.com/<account ID>/...`, the account ID being 32 hexadecimal characters. It is not a secret, so read it from the page's address and save it:

   ```sh
   printf %s <account ID> | node ~/.claude/skills/secret-store/scripts/secret.mjs set CLOUDFLARE_ACCOUNT_ID
   ```

   With several accounts, ask the user which one, by its name in the account list.

## 2. Turn on R2

R2 asks for a payment method even on the free allowance.

1. Open `https://dash.cloudflare.com/<account ID>/r2/overview`. If it already lists buckets or offers **Create bucket**, R2 is on: go to 3.
2. Otherwise press its button to start R2 (**Purchase R2 Plan** or similar) and follow the pages up to the payment form.
3. Stop there. Tell the user, in Korean: the card form is open in the ego tab; type the card details there and press the button that confirms; say when it is done. Take no snapshot or screenshot while the form holds their details, and never type into it.
4. When the user says it is done, open the R2 overview again and check that **Create bucket** is offered.

## 3. Make the deploy token

1. Open `https://dash.cloudflare.com/profile/api-tokens`, press **Create Token**, then **Get started** under **Create Custom Token**.
2. Fill the form:
   - **Token name**: the project and `deploy`, such as `my-site-deploy`.
   - **Permissions**, one row each: **Account** · **Workers Scripts** · **Edit**; **Account** · **Workers R2 Storage** · **Edit**. Nothing else unless the deploy needs it (a custom domain's route adds **Zone** · **Workers Routes** · **Edit** for that one zone; ask the user first).
   - **Account Resources**: **Include** · the one account of step 1.
   - Leave **Client IP Address Filtering** empty (GitHub Actions runs from changing addresses) and set no end date unless the user wants one.
3. Press **Continue to summary**. A snapshot here is fine: check that the summary lists only those permissions and that account.
4. Press **Create Token**. From now on take **no snapshot and no screenshot** until the page has been left: the token is on it, once.
5. Save it straight from the page with `ego-save.mjs` (SKILL.md, "Saving a value shown on a web page"):

   ```js
   const task = await useTaskSpace("<the task's space>");
   const page = task.page('<the tab with the token>');
   await egoSave(page, /[A-Za-z0-9_-]{40,}/);
   ```

   ```sh
   node ~/.claude/skills/secret-store/scripts/ego-save.mjs CLOUDFLARE_API_TOKEN --host dash.cloudflare.com <script file>
   ```

   If it says no value or two values matched, do not look at the page. Ask the user to press the page's copy button and paste the token into **Cloudflare 배포용 토큰** in AccountSwitch → 키, before leaving the page.

6. Leave the page (open the token list), then check with `node secret.mjs list` that `CLOUDFLARE_API_TOKEN` is there.

## 4. Using them

- **GitHub Actions**, only when the user asks, for the repository they name:

  ```sh
  node ~/.claude/skills/secret-store/scripts/secret.mjs gh-secret CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID --repo owner/repo
  ```

  The workflow reads them as `${{ secrets.CLOUDFLARE_API_TOKEN }}` and `${{ secrets.CLOUDFLARE_ACCOUNT_ID }}` (for example `cloudflare/wrangler-action`'s `apiToken` and `accountId`).

- **From this PC**, wrangler normally uses the Cloudflare 연결 login. To deploy with the token instead, hand both keys to wrangler as environment variables; wrangler then uses the token and ignores its own login. On Windows wrangler is an npm `.cmd`, so start its script through Node (AccountSwitch SPEC 8.7 says where npm puts it):

  ```sh
  node ~/.claude/skills/secret-store/scripts/secret.mjs run CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID -- node <wrangler.js> deploy
  ```

  `<wrangler.js>` is the full path, on Windows usually `%APPDATA%\npm\node_modules\wrangler\bin\wrangler.js` written out (`run` starts no shell, so nothing in it is expanded).

- A token that leaked, or is no longer needed, is deleted on the same API tokens page (**Roll** makes a new value, which is saved again with step 3.5).
