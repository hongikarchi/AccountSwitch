# ADR-050 An agent that clones into a workspace without a project is told where the work belongs

Status: accepted, 2026-12-26 (#414, SPEC 3.11). Uses the hook code of ADR-045 and ADR-048, and goes with the rule in `setup-content/claude/CLAUDE.md`, Working in parallel.

## Context

Work on a repository was handed to another computer in a workspace without a project (`isolation: "managed"`), and the agent there cloned the repository into that folder. The task then stood under "프로젝트 없음" and not under its project. The `paseo-workflow` skill says how to do it, but only an agent that reads the skill knows. A workspace without a project is not wrong in itself; it is wrong for a repository that has a project, or will have one because work on it goes on (user, 2026-12-26).

## Decision

- **A rule for every agent comes first.** One line in the global rules, which Codex CLI gets from the same file. Fresh agents of two models were asked which calls they would make to have a repository worked on on a computer that does not have it yet: with the line, four of four registered the project first; without it, four of four cloned into a workspace without a project.
- **The hook tells, and does not refuse.** The command does not say whether somebody will work on the repository or only look into it, so a refusal would often be wrong. In a trial with real sessions two agents asked to fix something turned towards the project after the line: one stopped and asked, the other looked for a way to register it and named the matter in its answer. Two asked to read something just did so.
- **After the command, not before.** Then the disk says whether a repository appeared in the workspace, and no target has to be read from a command: a folder change, a relative or absolute target, a target left out, either shell and any program that clones come out right by themselves. A hook that runs afterwards also cannot stop a command, even when it breaks.
- **In the background.** Claude Code's `if` keeps the hook from starting for other commands, with one exception: it starts for every Bash command with `$( )` or backticks, a quarter of the commands in this repository's own sessions. Waited for, each of those would cost a tenth of a second. The line comes one command later for it, which is early enough.
- **One pattern per shell, `* clone *`.** It covers `git`, `gh repo`, `paseo` and `git -C`. A pattern for each program would start Node up to three times for the same command.
- **Added once, no switch.** It costs nothing that a person notices and shows nobody a window, so a third checkbox would be more than it is worth. Who does not want it takes the two handlers out of `settings.json`, or asks the AI to; the note in `ai-settings.json` keeps a later press from putting them back.

## What it costs

Measured on Windows 11 with Claude Code 2.1.358 and a scripted model, 27 commands each, median time per command in milliseconds:

| Command | No hook | Hook, waited for | Hook, in the background |
|---|---|---|---|
| `true` | 194 | 181 | 166 |
| `echo $HOME` | 185 | 194 | 168 |
| `echo $(echo a)` | 250 | 359 | 222 |

The differences between the first two rows are noise of a computer in use. What remains is one start of Node beside the session for each command of the last kind.

## What it does not do

- **A clone started in the background**, or one into a deeper folder than SPEC 3.11 names, may be missed. A missed one costs a line, no more.
- **A session that ends right after the clone** never gets the line.
- **Codex CLI** has the rule but not the hook, for the reason in ADR-048.

## Rejected

- **Refusing the clone.** See above.
- **A check on `create_workspace` with `isolation: "managed"`.** The call does not say what the work is, and such a workspace is allowed.
- **Reading the target from the command.** It needs a parser for two shells, and what it does not know it gets wrong.
