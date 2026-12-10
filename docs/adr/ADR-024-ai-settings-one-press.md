# ADR-024 AI 작업 설정 installs with one press, in one way

Status: accepted, 2026-12-10 (#114, SPEC 3.11, DESIGN 5.6). Amends ADR-008 (no 바꾸기 mode, no panel) and ADR-017 (the panel it describes is gone).

## Context

- The AI 작업 설정 row unfolded a panel: a choice of 방식 (채워 넣기 or 바꾸기), a plan table with one row per target and a 내 것 유지 button on each, and a second 설치 under it. Installing took three steps: open the panel, choose and read, press again.
- The user: these are settings and skills for the whole PC, so there is nothing to choose. 채워 넣기 is the way, and one press of 설치 should do it all (2026-12-10).
- 바꾸기 was the risky mode: it set the user's own values to the content's and replaced skills the user had edited. Nobody asked for it after the first design.
- The panel also cost a route to ask for the plan, a route to save the choices, and state on the page for a plan that could be stale.

## Decision

- **One way to apply: what is missing is added, and what the user changed is left alone.** This is the former 채워 넣기, unchanged in what it writes. 바꾸기 is removed from the engine, not only hidden: `mergeSettings` and the plan take no mode, and nothing can set a value the user has.
- **One press.** The row is an ordinary row of the checklist with the usual 설치, and that press starts the run. The panel, its two routes (`GET` and `PUT /api/v1/setup/ai-settings`) and the page's plan state are removed.
- **Switching single rows to 내 것 유지 by hand is removed too.** It was a choice made in the plan table, which is gone, and keeping it would have meant a second control or state the user cannot see. What the user changed is kept without asking. The one thing it could still have prevented is named below.
- **What the user sees instead of the plan**, without a step:
  - Before the press, one line on the row from the check: what a press would do, counted by action, with every changed or kept file named, and that replaced files are backed up first. It is text; 설치 does not wait for it. Chosen over showing nothing because a press may replace a rule file the user wrote (below), and the user should be able to read that first. Chosen over a foldable table because the line says the same in one sentence and a table invites reading it as a step.
  - The parts of the row, at most six lines instead of one per skill.
  - After the run, the result on the same row, kept until the next run: what was put in, where the backup is, what was left alone because the user had changed it. For this a finished item's line now stays on its row after the run, for every item; before, it showed only while the run was on.
- **Old state.** `ai-settings.json` of an earlier version holds `mode` and `keep`. Neither is read, and both are dropped at the next write, the way `branchPrefix` was (ADR-017). A PC that saved `replace` therefore behaves like every other PC.
- **전체 설치 still leaves the item out** (SPEC 3.2). The user asked for one press on this row, not for the settings to ride along with the programs.

## Consequences

- A rule file AccountSwitch did not write (`~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md` of the user's own, on a PC that never applied the settings) is still replaced with a backup, as before in both modes (ADR-008: the rule file is AccountSwitch's whole). Before, the user could switch that row to 내 것 유지; now the only ways to keep such a file are not to press 설치, or to restore it from the backup, after which it counts as changed by the user and is left alone. The row names this case before the press ("바꾸기 1개(전체 규칙)").
- A row a user had switched to 내 것 유지 by hand under an earlier version is planned like any other after the update: the item shows as not done, and a press writes that row (with a backup when it replaces a file).
- A PC that had chosen 바꾸기 keeps what that run wrote. Nothing is undone; from now on its own later changes are kept.
- Less code and no stale plan: the plan is made at the check and again at the press.
- A finished run's line staying on the row also keeps the "restart" notes of other items visible after a run.

## Rejected

- **Keep 바꾸기 behind an "advanced" switch.** It is the choice the user asked to remove, and a second mode keeps every rule in SPEC 3.11 doubled.
- **Keep the plan table, folded, with the 내 것 유지 buttons.** Not a required step, but a second place with controls on a row that is meant to have one button, and a saved choice that changes what 설치 does without showing on the row.
- **Honor the `keep` rows saved earlier, silently.** State the user can no longer see or change would decide what a press does.
- **Never replace a rule file AccountSwitch did not write.** Then a PC with any rule file of its own would never get the rules, which are the point of the item (ADR-008).
