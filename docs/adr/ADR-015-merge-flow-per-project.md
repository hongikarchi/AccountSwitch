# ADR-015 Each project chooses how task branches reach the default branch

Status: accepted, 2026-12-09 (#77, SPEC 3.11). Amended by ADR-017: the setup tab shows no branch names.

## Context

- The `paseo-workflow` skill and the global rules made every project send task branches through `<prefix>_develop` before the default branch.
- For one person or one team, and for fast work such as reports, that only adds a second pull request per change (user, 2026-12-09).
- In this repository a merge to `main` publishes nothing; only a pushed tag `vX.Y.Z` releases. The integration branch protected nothing here and cost one more PR for every release.

## Decision

- Two flows, chosen once per project when it is set up the Paseo way, and written in that project's CLAUDE.md:
  - **Direct** (recommended default): task branch off the default branch, PR to the default branch.
  - **Integration**: task branch → `<prefix>_develop` → default branch. For when the default branch is shared with another party, when a merge to it publishes or deploys at once, or when changes are batched into one release.
- A project set up earlier with `<prefix>_develop` and no recorded flow keeps the integration flow, so nothing already set up breaks.
- The skill holds the flows, the question and how to tell an older project's flow; the global rules point to it. The setup tab still shows `<prefix>_develop`, labelled as used only by projects that choose it.
- AccountSwitch uses the direct flow; `accountswitch_develop` is merged into `main` and deleted.

## Consequences

- New projects get one PR per change unless they choose the integration flow.
- In the direct flow a hotfix is an ordinary task from the default branch.
