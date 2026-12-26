# ADR-047 A project keeps the design system files it chose

Status: accepted, 2026-12-26 (#371). The behavior is in the `code-manager` skill, ["Design system (web template)"](../../setup-content/claude/skills/code-manager/SKILL.md#design-system-web-template).

## Context

`design-system add --map <file>` takes only the files a project names. `design-system update` then read the source's own mapping and wrote it over the recorded one, so a project that took a few files was offered the whole design system. It read the source's mapping for a good reason: a project that took everything gets the parts mapped later.

`design-system.json` did not say which of the two a project was. The Design System program writes the same file (its `create_part` and `delete_part` change the recorded mapping too) and keeps keys it does not know.

## Decision

- **The record says it.** `add` and `update` write `ownMap`: true for a mapping of the project's own, false for the one at the source's root. It is written for both kinds, so a mapping the program changed later does not turn one into the other.
- **A record without `ownMap` is compared** with the source's mapping at the recorded commit. The project chose its files when its mapping leaves out any part of that one. An entry more is not a choice: `create_part` adds parts that came after that commit. The answer is written down at that update.
- **When the checkout cannot show that mapping** (the commit is not in it, or had none), the source's mapping of today stands in, and `update` says that it is not certain. A doubt keeps the selection: a file that did not come can be brought with one command, while hundreds that came have to be picked out again.
- **One option both ways.** `update --map <file>` changes the selection; given the source's own mapping file, the project follows the source again.

## Consequences

An older project that took everything counts as one that chose when part of its mapping was taken out (`delete_part`), when the program updated it (it leaves later parts out), or when the commit is missing and the source mapped more since. It gets no new parts until `update --map` with the source's mapping, and each update prints that command.

## Rejected

- **Stopping when it is not certain.** The person would have to write the recorded mapping into a file only to go on as before.
- **Comparing with today's mapping only.** Every project older than the last new part would count as one that chose.
- **Comparing for equality.** A project that took everything and then one later part would count as one that chose.
