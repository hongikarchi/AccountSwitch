# ADR-024 AI 작업 설정 installs with one press, and the shipped rules and skills always win

Status: accepted, 2026-12-10 (#114, SPEC 3.11, DESIGN 5.6); its point on 전체 설치 is replaced by ADR-032 (2026-12-14). Amends ADR-008 (no modes, no panel, a changed file is replaced with a backup) and ADR-017 (the panel it describes is gone). Amended by ADR-035 (2026-12-15, #288): a retired settings key still at its shipped value is removed. [ADR-045](ADR-045-waiting-questions-to-project-manager.md) (2026-12-26, #374) adds one switch under the row, which is no part of applying the settings.

## Context

- The AI 작업 설정 row unfolded a panel: a choice of 방식 (채워 넣기 or 바꾸기), a plan table with one row per target and a 내 것 유지 button on each, and a second 설치 under it. Installing took three steps: open the panel, choose and read, press again.
- The user: these are settings and skills for the whole PC, so there is nothing to choose, and one press of 설치 should do it all (2026-12-10).
- What 채워 넣기 really did was two different things. The settings files were merged key by key. But a rule file or a skill that had been changed since AccountSwitch wrote it was 내 것 유지: it never got a new version again, and nothing said so. Skills are edited by sessions as well as by people, so a PC could stay on old rules without anyone having decided that.
- 바꾸기 did the opposite for everything at once, the settings files included: it also set the user's own values in `settings.json` and Paseo's config to the content's.
- The panel also cost a route to ask for the plan, a route to save the choices, and state on the page for a plan that could be stale.

## Decision

The user decided, after this difference was laid out (2026-12-10):

- **Rule files and shipped skills: the shipped version always wins, with a backup.** These are global rules and skills whose source is this repository. A change belongs in the repository and reaches PCs by a release. A local edit must not leave a PC on old rules without anyone noticing, and the backup keeps anything from being lost. So a rule file, or a skill folder with a shipped skill's name, that differs from the content is replaced: whether AccountSwitch wrote it or not, and whoever changed it. What was found is copied to the backup folder first, and the result names it.
- **A skill AccountSwitch does not ship is never touched.** The line is the folder's name. Only names in the shipped list are planned; any other folder is not read, not listed as changed, not backed up and not written.
- **The settings files stay fill-in.** `settings.json` and Paseo's config get only the keys they lack. A value the user set is never overwritten. They hold the user's own choices (permissions, model, a relay turned on), which no release should undo.
- **No modes and no keep.** 채워 넣기, 바꾸기, the action 내 것 유지 and the per-row switch to it are removed from the engine, not only hidden. AccountSwitch's own marked blocks in `CLAUDE.md` and `AGENTS.md` are carried over as before (ADR-008).
- **One press.** The row is an ordinary row of the checklist with the usual 설치, and that press starts the run. The panel, its two routes (`GET` and `PUT /api/v1/setup/ai-settings`) and the page's plan state are removed.
- **What the user sees instead of the plan**, without a step:
  - Before the press, one line on the row from the check: what a press would do, counted by action, and by name the targets found changed that will be backed up and replaced. It is text; 설치 does not wait for it. Kept because that is the one thing a user may want to know before pressing. Chosen over a foldable table because the line says the same in a sentence and a table invites reading it as a step.
  - The parts of the row, at most six lines instead of one per skill.
  - After the run, the result on the same row, kept until the next run: what was put in, which targets were found changed and were backed up and replaced, and where the backup is. For this a finished item's line now stays on its row after the run, for every item; before, it showed only while the run was on.
- **Old state.** `ai-settings.json` of an earlier version holds `mode` and `keep`. Neither is read, whatever its value, and both are dropped at the next write, the way `branchPrefix` was (ADR-017).
- **전체 설치 still leaves the item out** (SPEC 3.2). *Replaced by ADR-032.* The user asked for one press on this row, not for the settings to ride along with the programs.

## Consequences

- A person who wants a different rule or skill changes it in this repository, or makes a skill under a name of their own. An edit to a shipped file on one PC lasts until the next press of 설치 there, and is then in the backup under `~/.claude/backups/`.
- A row a user had switched to 내 것 유지 by hand under an earlier version is planned like any other after the update: the item shows as not done, the row names what it would replace, and a press replaces it with a backup.
- After an update of the app that changes a skill, every PC shows AI 작업 설정 as not done until 설치 is pressed there. Nothing is replaced without that press (SPEC 3.2).
- Backups add up, one folder per run that replaced something. Nothing removes them.
- Less code and no stale plan: the plan is made at the check and again at the press.
- A finished run's line staying on the row also keeps the "restart" notes of other items visible after a run.

## Rejected

- **Keep what was changed (the former 채워 넣기 for everything).** The first version of this change did that. It is what leaves a PC on old rules silently, which the user decided against.
- **Replace everything, the settings files included (the former 바꾸기).** It would undo the user's own permissions and choices at every release.
- **Keep the mode choice, or a keep-switch per row, folded away.** A second place with controls on a row that is meant to have one button, and a saved choice that changes what 설치 does without showing on the row.
- **Honor the `keep` rows saved earlier, silently.** State the user can no longer see or change would decide what a press does.
- **Replace only what AccountSwitch itself wrote.** A skill of a shipped name that came from elsewhere, or a rule file from before AccountSwitch, would then never be the shipped one, and the PC would again differ from the others without saying so.
