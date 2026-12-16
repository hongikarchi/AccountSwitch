# ADR-035 The installed Claude Code setup spends fewer tokens

Status: accepted, 2026-12-15 (#288, SPEC 3.8, 3.11). Amends ADR-003 (the tool-role note is gone), ADR-008 (the Rhino note is no longer carried over) and ADR-024 (a retired settings key can be removed).

## Context

Use measured on one PC from 2026-12-11 to 12-15: most tokens went to rereading long conversations on every turn; the advisor took about 5%; the skill descriptions overflowed Claude Code's listing budget (1% of the context), so the descriptions of rarely used skills were dropped; and reports from other projects' tabs kept waking the coordinator.

## Decision

- `settings.json` compacts at 300,000 tokens (`autoCompactWindow`), the advisor is off (`advisorModel` unset) and the workflow usage warning is back (`skipWorkflowUsageWarning` unset).
- `settings.json` stops loading the plugins synced from the claude.ai account (`syncClaudeAiPlugins: false`, user 2026-12-15); the synced skills stay.
- The app fills missing settings and removes retired keys only at their shipped values. A [per-model window](https://code.claude.com/docs/en/settings-reference#modelsettings) overrides the global window in the same file, so SPEC 3.11 removes the million-token overrides that prevented compaction near 300,000 tokens (#330).
- Skill descriptions say what the skill does, when to use it, and a few Korean triggers, about 300 to 450 characters; the detail lives in the body.
- The Rhino guidance lives in the `app-control` skill, loaded only when Rhino work starts, and the global rules keep a pointer. The note appended to `CLAUDE.md` and `AGENTS.md` repeated it in every conversation; the next AI-settings run removes it.
- See the [Paseo notification rule](../../setup-content/claude/skills/paseo-workflow/SKILL.md#L186-L188).

## Consequences

Whether every skill keeps its description depends on the plugins a PC has too; it is checked after the release with `claude --debug`, which warns when the listing is over budget.
