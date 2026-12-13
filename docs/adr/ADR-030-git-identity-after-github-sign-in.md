# ADR-030 git's name and e-mail from the GitHub account, filled only when empty

Status: accepted, 2026-12-14 (#28, SPEC 8.6, DESIGN 5.8). Extends ADR-027.

## Context

- On a new PC git has no `user.name` and `user.email`, and the first commit by Claude or Paseo fails with "Author identity unknown". The user wants GitHub 연결 to leave git ready to commit and push (user, 2026-11-24, #28).
- Paseo's worktree paths are long; on Windows git fails on paths over 260 characters unless `core.longpaths` is on.
- GitHub 연결 already signs gh in and runs `gh auth setup-git` (ADR-027). gh can answer who the account is (`gh api user`) without AccountSwitch touching the token.

## Decision

- **Fill only what is empty.** After a sign-in that ends `connected`, the engine sets git's global `user.name` and `user.email` only when each is unset or empty. A value the user already has, perhaps a work identity, is never changed. A config git cannot read (any exit but 0 or 1) means nothing is written.
- **GitHub's noreply e-mail, never a personal one.** The e-mail is `<id>+<login>@users.noreply.github.com`. Commits in public repositories then show no personal address, and GitHub still links them to the account. The name is the account's display name, else its login.
- **Through gh only.** id, login and name come from `gh api user --hostname github.com --jq '{id,login,name}'`; AccountSwitch never reads the token, as ADR-027 requires.
- **Windows: `core.longpaths true`**, overwriting even an explicit `false`, because Paseo's worktrees need it.
- **A PC connected before gets a button, not a silent write.** The state check only reads the values and reports `git: 'incomplete'`; the page offers **git 설정 채우기**. Writing during the state check would change git every time the tab opens, without a press (SPEC 3.2's rule that changes start from a button). Asking the user to sign out and in again would be clumsy for the same result.
- **Failures are ignored** after a sign-in, like `setup-git`: the sign-in stays done, and the button stays to try again.
- **git is found without running Apple's stub.** On macOS `/usr/bin/git` opens an install window before the developer tools are there (SPEC 3.12), so only the tools' own git is run.

## Consequences

- A fresh PC can commit right after GitHub 연결, and the commits carry the GitHub account.
- A PC with someone else's identity set keeps it; the user changes it by hand if wanted.
- One more engine route (`POST /api/v1/github/git`) and two git reads on each state check of a connected row.
