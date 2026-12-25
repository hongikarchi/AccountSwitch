# ADR-045 Claude Code's hooks tell project-manager that a question waits

Status: accepted, 2026-12-26 (#374, SPEC 3.11, DESIGN 5.6). An exception to ADR-024: one switch under a row that has nothing to choose. Reads the 키 store of ADR-026.

## Context

A session that asks a choice question stands still until someone answers. With several sessions on several computers, nobody sees which one waits. project-manager is where the user looks, and its server can take short news about a repository; the form of those calls was settled with it in #374.

The user's conditions: no AI thinks of it, it never blocks or slows a session, it is silent when anything is missing, only titles, numbers and links leave the PC, only for repositories the receiver knows, and it is off until the user turns it on.

## Decision

- **Hooks of Claude Code that run a script.** The script belongs to the `project-manager` skill, so the delivery of the skills installs, backs up and updates it.
- **Its own switch, off, in the AI 작업 설정 row.** ADR-024 gave the row nothing to choose because the settings it applies are the same for everybody. This one sends something out of the PC and needs a key, so it is the user's choice. It sits there because it needs what that row installs, and it changes nothing about 설치.
- **The address comes only from the 키 tab**, in one string with the key. A repository's `.mcp.json` or `CLAUDE.md` also names an address, but a cloned repository could then have the key sent to itself.
- **Fields are built one by one**, never by copying the tool's input, and a test holds the exact set. Only the header of a question is sent. The receiver's form also has the question and its choices; sending them is the user's decision and has not been made.
- **Five events, because no single one says that a question is over.** Measured with Claude Code 2.1.358: an answer gives `PostToolUse`; Esc gives `Interrupt` and neither `PostToolUse`, `PostToolUseFailure` nor `Stop`; a host that refuses the question for the user, as Paseo does, gives only `Stop` when the turn ends; closing the session gives only `SessionEnd`. Only `PostToolUse` names the question, so the script keeps a note of the open one per session. Without a note the last three end at once.
- **No `onFailure` in the handlers.** It has no effect on a hook in the background, and a script that always ends with 0 does not need it.
- **The sender is started through a relay.** When a session closes, Claude Code also ends the processes its hooks started, and a news item of the last second was lost. It finds them by their parent; the relay is that parent and has ended by then. On Windows the relay is `cmd` with `start /b`, not Node: Node creates a detached process suspended and then resumes it, and when its creator is ended in between, it stays suspended for good (2026-12-26: 37 processes left after 667 hooks ended on the way, none after 500 with `cmd`). A suspended process cannot end itself, so no limit in the script would help. `cmd` also starts faster.
- **Claude Code 2.1.335 or newer.** `Interrupt` came with it. Its release notes say that an older version opens a dialog at its start about a hook event it does not know.
- **Every process has one limit** (SPEC 3.11), and each program it waits for has its own below it. The key reader's is longer than the 30 seconds that reader gives the system's key program, so the reader ends that program and is not ended before it.
- **Programs are started from the script's own folder.** Windows looks in the current folder first, so a `git.exe` lying in a cloned repository would run.

## What it does not protect against

- **Any program of this user** can read the string in the 키 tab, as with every entry there (ADR-026). With it, it can add such news and read the list of repositories, nothing else.
- **A header can say something private.** Claude writes it, a word or two. Mail addresses are taken out and the length is cut; nothing else is judged.
- **The receiver** learns when a question is asked and answered in a repository it knows.
- **A session that is killed** says nothing. Its question stays until the receiver closes it after a day, or until the session, taken up again, ends a turn.

## Consequences

- Each end of a turn, in every session of the PC, starts one short Node process in the background. It ends at once when no question was open.
- A session that closes within a moment of the end of a turn closes about half a second later, `claude -p` with one task always so. Claude Code waits that long for any hook in the background that has just started, even an empty command, so the script cannot shorten it (measured with 2.1.358, 2026-12-26). A second after the turn there is no difference, and none when a question is open. A `Stop` that is waited for would avoid it and hold the end of every turn for about a tenth of a second instead. Kept as it is (2026-12-26): a person rarely closes in that moment, and every turn would pay for it.
- `Interrupt` and `SessionEnd` hold Claude Code while that process runs: SPEC 3.11 says why they cannot be in the background.
- A repository added at the receiver is known here within an hour.
- Deleting the skill by hand while the switch is on leaves handlers that find no script. The switch still turns them off.
- Codex CLI is not covered. Its hooks need the user's trust one by one.

## Rejected

- **A hook of the kind `http`.** Claude Code would send the whole input of the tool, with every question and choice, and the key would have to be in the settings file or the environment.
- **The agent calls project-manager's own tools before it asks.** It has to think of it each time, it costs tokens, and it cannot say that the question was dismissed.
- **Only `PreToolUse` and `PostToolUse`.** Every dismissed question would stay for a day.
- **`UserPromptSubmit` for a dismissed question.** It holds the user's next message for a moment, and a question dismissed without a next message stays.
- **A watcher in AccountSwitch** that reads Claude Code's transcripts. It works only while the app is open, and it would read whole conversations to find one word.
