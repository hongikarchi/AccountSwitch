# ADR-041 A coordinator can hand a task to another computer

Status: accepted, 2026-12-24 (#349, SPEC 3.11). Adds to ADR-014 and ADR-015; one computer works as before.

## Context

Paseo lets one computer save others as connected hosts, and its agents can then create workspaces and agents there. The `paseo-workflow` skill only covered one computer. The link between them is one-way, and some of Paseo's tools, permission answers and archiving among them, work only on the computer they are called on.

## Decision

- The rules are in the skill's `references/several-computers.md`, with a pointer in `SKILL.md`, so a project on one computer does not load them (ADR-035).
- A project has one coordinator, on one computer. Two would hand out, merge and archive the same work without seeing each other.
- A permission prompt on another computer is answered by the user there. Paseo refuses the coordinator, and the skill forbids working around that.
- Which computer does which kind of work stays in the user's own notes on the PC, because it differs per person and this repository is public.

## Consequences

- Archiving on another computer needs a helper agent there until Paseo's archive tool takes a `serverId`. That route is not tested from start to end.
