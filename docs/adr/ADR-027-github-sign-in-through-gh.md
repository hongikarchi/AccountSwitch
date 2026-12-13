# ADR-027 GitHub sign-in started from the 키 tab, kept by gh

Status: accepted, 2026-12-13 (#165, SPEC 8.6, DESIGN 5.8). Narrows how ADR-026's "never account logins" reads for GitHub; the store's refusals do not change.

## Context

- Claude needs a signed-in GitHub CLI (`gh`) to put a project on GitHub. The setup wizard installs gh and never signs in (SPEC 3.3), and until now the user had to type `! gh auth login --web --git-protocol https` in a Claude window. People who do not write code found that hard (user, 2026-12-13).
- ADR-026 keeps GitHub out of the 키 store: its names and site are refused, because a credential an agent reads enters the conversation and goes to the model provider, and a GitHub account is too valuable for that.
- The user chose (2026-12-13) a button in the 키 tab that runs gh's own browser sign-in, like Claude's login in the 계정 tab, with the token staying with gh.

## Decision

- **AccountSwitch only starts gh's own sign-in and shows its state.** It runs `gh auth login --web` (the device code flow), opens GitHub's fixed device page in the default browser, shows the one-time code, and waits for gh to exit. gh asks GitHub for the token and keeps it in its own credential store, as when the user types the command. AccountSwitch never reads, stores, logs or shows the token: of gh's output it takes the one-time code and, from `gh auth status --json`, the login name and state.
- **The one-time code is not a credential to keep.** It is shown to the user on purpose, works only together with an approval in the user's own signed-in browser, and expires in 15 minutes. It lives in memory while the sign-in runs and is dropped when it ends.
- **The 키 store stays as ADR-026 left it.** Nothing goes into `secrets.json`; `GITHUB_`/`GH_` names and `github.com` sites are still refused. The code lives in its own module, outside `secret-store.ts`, outside `src/core/setup/` (the wizard still never handles credentials), and away from the account modules.
- **Sign-out is gh's own** (`gh auth logout`), on this PC only. Revoking gh's authorization on GitHub stays the user's own step; the confirmation says so.
- **The row sits in the 키 tab,** because that is where the user looks for logins; it reads as a connection with a state, not as a stored value.

## Consequences

- A person signs in to GitHub with one press and an approval in the browser; Claude can then use gh and git with that login, as before.
- The trade-off of ADR-026 does not apply: Claude never sees the token, so it never enters a conversation. What Claude can do with gh is what any gh session on the PC can do, unchanged.
- gh's behaviour without a terminal is relied on: printing the code at once, waiting for no Enter, and skipping git credential setup (so AccountSwitch runs `gh auth setup-git` after). A gh release that changes it breaks the row, not the login; the user can still sign in by hand. A gh too old for `--json` or `--clipboard` is reported as such.

## Rejected

- **Storing a GitHub token in the 키 store.** It would put the token where an agent reads it, into conversations, and break ADR-026's line for the most valuable account.
- **Asking the user for a personal access token** (`gh auth login --with-token`). It is the same token in the user's hands and in AccountSwitch's input, and harder than a browser approval.
- **Running gh in a terminal window for the user.** It still shows the command-line prompts the user found hard, and the app could not tell when it was done.
