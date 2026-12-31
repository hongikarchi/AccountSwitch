# ADR-065 The global rules hold what the user decided and what a model cannot know

Status: accepted, 2026-12-31 (#477). Amends ADR-036 (the length of its three sections). Changes `setup-content/claude/CLAUDE.md`, which AI settings copy to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (SPEC 3.11).

## Context

The file had grown to 135 lines. Every conversation in every project reads all of it, also the ones that never open a browser or a branch. Part of it told a model what current models do unasked, said a thing twice, or repeated steps that a skill already gives. What helps one model can hold back the next.

## Decision

- A line stays when the user decided it, or when a model cannot know it: names, places, which tool wins, what must never happen. Sentences about secrets, sign-ins, approval and other people's files keep their meaning.
- A line goes when it explains what current models do anyway, repeats another line, or stands in a skill that is read for that work. The section then points to the skill.
- One rule changes its meaning (user, 2026-12-31): in every project a pull request runs only the checks its changed files can break, and the full set runs once, before the change reaches users.
- The file is read again when a new model generation becomes the default: what does the new one do unasked?

## Consequences

About 90 lines instead of 135, and a third fewer characters in every conversation. A project's own CLAUDE.md still wins where it says something different.
