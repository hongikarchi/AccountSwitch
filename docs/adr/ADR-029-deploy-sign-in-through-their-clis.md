# ADR-029 Cloudflare and Vercel sign-in through their own CLIs, one connection shape

Status: accepted, 2026-12-14 (#169, #170, SPEC 3.3, 3.12, 8.1, 8.7, DESIGN 5.8). Extends ADR-027 to two more services. It is a new record and not an amendment of ADR-027, because four things differ from GitHub: who opens the browser, where its address comes from, how a sign-in is stopped, and how the end is judged. The 키 store refuses two more services.

## Context

- The user wants deploying prepared the way GitHub was in #165 (user, 2026-12-14): the 설치 tab installs the Cloudflare and Vercel CLIs, and the 키 tab signs them in with one press, a browser approval, and a row that flips to 연결됨 by itself.
- ADR-027 set the rule for GitHub: AccountSwitch starts the CLI's own sign-in and shows its state; the CLI keeps the token; nothing goes into `secrets.json`.
- Measured with scratch configuration folders (SPEC 8.7): `wrangler login` opens the browser itself on Cloudflare's consent page, whose address carries this sign-in's own state and PKCE challenge, and waits 120 s on `localhost:8976`; no code. `vercel login` is a device flow that opens the browser itself on a page holding the code. vercel's npm program is a launcher that runs a native program as its child.
- While measuring, a `vercel login` launcher was stopped, its native child kept running and polling, and later a real login appeared in the scratch folder. `vercel logout` then revoked that login's access token. A sign-in that is not fully stopped can still finish.

## Decision

- **Same rule as ADR-027.** wrangler and vercel keep their own credentials. AccountSwitch never reads, stores, logs or shows them. Of the output it keeps the account name and, while the sign-in runs, the browser address and Vercel's code, in memory only. Nothing goes into `secrets.json`. The code is outside `secret-store.ts`, outside `src/core/setup/` (the wizard only installs the two CLIs, from npm), and away from the account modules.
- **One connection shape for the three services.** `src/core/connections/service-login.ts` runs any CLI from a definition: where to find it, its environment, its commands, what to read, its error codes. GitHub's module becomes such a definition with its commands, answers, codes and tests unchanged. The page has one row component. A fourth service is a definition and a row entry, not a copy.
- **The CLI opens the browser, and its address is allowlisted.** GitHub's page is fixed, so the page opens it in the click. These addresses exist only once the CLI has printed them, so the CLI opens the browser itself. The engine takes the address only when it is the service's own page: `https://dash.cloudflare.com/oauth2/auth`, returning to `http://localhost:8976/`, or `https://vercel.com/oauth/device`, rebuilt from its code. It offers that address as "브라우저 다시 열기". Neither is a credential: the Cloudflare address works only with the verifier wrangler keeps, and the Vercel code only with an approval in the user's own signed-in browser.
- **A sign-in is stopped as a whole.** Off Windows every run is its own process group and is stopped as a group; on Windows the tree is stopped. This is because of the measured orphan above. GitHub runs the same way now, which changes nothing for a single gh process.
- **The state judges the end.** For these two, the outcome is the state asked after the CLI ends, whatever its exit code. A CLI that printed that the login was saved gets a few seconds to exit and is then stopped, since vercel may still ask a question that, without a terminal, would wait. GitHub keeps its rule of ADR-027: exit code, then the state.
- **The environment leaves the CLI to its own login.** These variables are dropped:
  - token and key variables, which make the CLIs use or report a key instead of signing in;
  - wrangler's auth address variables (`WRANGLER_AUTH_URL` and the rest), which would send the consent to another server;
  - `CLOUDFLARE_COMPLIANCE_REGION`, whose FedRAMP value refuses browser sign-in;
  - `CI`, which keeps vercel from opening the browser.

  Their own configuration folders are not touched, so the row sees the login the user's terminal uses.
- **The 키 store refuses Cloudflare and Vercel**, like GitHub (ADR-026):
  - names starting `CLOUDFLARE_`, `CF_` or `VERCEL_`;
  - the sites `cloudflare.com` and `vercel.com`.

  These accounts publish under the user's name and hold DNS and billing. A token in the store is read by agents into conversations. The 연결 rows now make the store unnecessary for them. An entry saved earlier under such a name is still listed, read and deletable; only new saves are refused.

## Consequences

- One press and one browser approval connect each service. Claude can then run `wrangler deploy` or `vercel deploy` with that login without ever seeing a token.
- The base group grows by two npm installs, about 450 MB on disk together. 전체 설치 and auto mode take longer.
- The rows rely on each CLI's behaviour without a terminal, measured with wrangler 4.173.1 and vercel 69.1.0 on macOS: the printed address, the browser opened by the CLI, `whoami` answers that start no sign-in, and wrangler's 120 s. A release that changes this breaks the row, not the login: the user can still run the command by hand. Windows, a real approval end to end, and the CLI's own browser opening from the engine's hidden window are **verify** items.
- A skill that read `CLOUDFLARE_API_TOKEN` or `VERCEL_TOKEN` from the store can no longer be given one there. It should use the CLI's login instead.

## Rejected

- **Storing a Cloudflare or Vercel API token in the 키 store.** It would put the token where agents read it into conversations, as ADR-027 rejected for GitHub.
- **Copying the GitHub module and row twice.** Three copies of the same job, cancel and polling logic would drift apart. The orphan fix had to reach all of them.
- **Opening the browser from the page in the click.** The address does not exist yet, and a guessed or fixed page would not carry this sign-in's state.
- **wrangler's device flow (`--device`).** It would add a code to type, where the default flow needs only the approval. The localhost callback works on a desktop PC, which is where AccountSwitch runs.
- **Cloudflare's new `cf` CLI.** wrangler 4.173 recommends it in its banner, but the issues name wrangler, wrangler is what Cloudflare's Workers documentation and Claude's skills use today, and `cf` can be added later as another definition.
