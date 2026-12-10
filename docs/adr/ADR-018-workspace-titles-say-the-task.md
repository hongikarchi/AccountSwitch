# ADR-018 A task workspace's title says the task, not the branch

Status: accepted, 2026-12-10 (#84). Amends the naming table of ADR-014. What Paseo does with the new title instruction for a workspace made in the app is not measured yet (below).

## Context

- ADR-014 made a task workspace's title the same as its branch, `<prefix>_<task>`.
- Paseo's list shows the branch name right under the title. So the same text appeared twice, and neither line said what the task was (user, 2026-12-10).
- The task tab's title already said it: `#<issue> <short task>` in the user's language.

## Decision

| Name | Before | Now |
|---|---|---|
| Task workspace title | the same as its branch | `#<issue> <short task>` in the user's language; without an issue, the short task alone |
| Task tab title | `#<issue> <short task>` | the same as its workspace title |
| Task branch | `<prefix>_<task>` | unchanged |
| Worktree slug | the same as its branch | unchanged |
| Coordinator's workspace title | the base branch's name | unchanged |
| Coordinator tab title | `<project> 관제탑` | unchanged |

- The table itself stays in the `paseo-workflow` skill, the one place for names (ADR-014).
- `paseo.json` `metadataGeneration.title.instructions`, in this repository and in the skill's example, asks Paseo for the same title, so a workspace the user makes in the app from a first message gets one too. `branchName.instructions` no longer refers to the title; it states the branch form on its own.
- Paseo can only put an issue number in the title when the first message names one. A task agent in such a workspace corrects the title when it does not follow the table, as it already finishes the branch and the tab title (global rules, Branches).

## Not measured

- ADR-014 measured that Paseo follows `metadataGeneration.title` and keeps `_` in a title. A title with `#`, spaces and Korean text was not run through Paseo's own naming: Paseo reads `paseo.json` from the committed base branch, so the new instruction only takes effect after this change is merged.
- A title of that form set by the coordinator (`create_workspace`, `rename_workspace`) does not go through that naming.

## Consequences

- The list shows the task on the first line and the branch on the second.
- Workspaces that already exist keep their titles until someone renames them.
- A project set up earlier keeps the old instruction in its own `paseo.json` until it is edited; the coordinator's titles follow the skill either way.
