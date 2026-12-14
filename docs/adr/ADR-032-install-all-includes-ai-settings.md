# ADR-032 전체 설치 and 자동으로 설정해 주세요 also apply AI 작업 설정

Status: accepted, 2026-12-14 (#216, SPEC 3.2 and 3.11, DESIGN 5.6). Replaces the last point of ADR-024's decision.

## Context

- AI 작업 설정 was left out of 전체 설치 and of auto mode's 다음 on purpose: the panel it had until ADR-024 needed choices first, and when those went, the item still kept to its own button because the user had only asked for one press on that row.
- In use it read as a fault. The user pressed the button that says it sets everything up and expected it to run to the end; one row was left over, and after an app update with newer skills 전체 설치 was greyed out while that row still said not done.

## Decision

- Both buttons run the item as the last one of their run, whenever it has something left to write.
- It also joins when it is already installed but the run installs an item of an optional group. Codex CLI and Paseo are such groups, and once there they give the item new parts; the check made before the press could not know them. The runner checks each item at its turn, so this costs nothing when there is nothing to write.
- Nothing else about the item changes: the plan, the backup of what is replaced, the fill-in of settings files, the result on its row. Nothing runs without a press, and a single row's 설치 does not bring the item along.
- The summary bar counts it, since the bar counts what 전체 설치 covers.

## Consequences

- A changed rule file or shipped skill is now also replaced, after its backup, by a press of 전체 설치 or 다음. The checklist's row names such files before the press; the program screen of a first setup does not, and the first screen says that the settings are part of it.
- A catalog with no terminal program to pick has no 전체 설치; there the row's own button stays the only one.

## Rejected

- **Making the item a base item or a card.** It would sort before the programs it depends on, or ask a question with one sensible answer.
- **A dependency on Codex CLI and Paseo.** It would pull in programs the user did not choose.
