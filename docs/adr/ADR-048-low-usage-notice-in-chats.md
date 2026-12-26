# ADR-048 The AI says in the chat that the account in use runs short

Status: accepted, 2026-12-26 (#388, SPEC 3.11, DESIGN 5.6). Uses the hook code of ADR-045 and leaves switching to the command of ADR-042.

## Context

The user works in chats, often on several computers, and does not look at AccountSwitch's window. An account that reaches its limit stops every chat on that computer. The user wants to hear of it before that, in the chat, say which account to use next, and have the AI give AccountSwitch the order.

The conditions: as few requests to Claude's service as it takes, old numbers say nothing, once and not in every chat, never a switch by itself, silent when anything is missing, and no slower chat.

## Decision

- **A `UserPromptSubmit` hook.** What it prints becomes context for the AI, and the host does not matter: measured with Claude Code 2.1.358 in the terminal's print mode and over the stream form in which Paseo runs it. It fires for prompts of people, other agents and schedules, and not for the prompt of a subagent inside a chat.
- **The app writes a small file, and the hook only reads it.** The other way was to run `account.mjs list --json`. That asks the running app, which reads the usage anew when it is older than three minutes: each prompt could cause a request and wait for it, and the command first has the system confirm who listens on the port. A file costs one read, works the same whatever the app is doing, and holds no address or token of the app. It names the app's process, so a file left behind says nothing.
- **A prompt has the app read the account in use.** The page reads the use only while its window is open: on macOS it stops about seven minutes after the window is closed, and one never opened, as after a start at sign-in, does not read at all (measured with a window made as the app makes it, 2026-12-26; Windows was not measured). So without this the notice would stay away from the user who works from a phone. The first version asked for no request of its own; that was a caution, not the user's word, and was lifted within the bounds of SPEC 2.3.
  - **The sign is an empty file**, for the same reasons as the file the other way: the hook sends nothing, waits for nothing and needs no address. The app looks at it in the minute tick that auto switch already has, so there is no watcher and no further timer. The hook makes the folder itself, not the app at its start: so the first prompt after the notice was turned on already leaves its sign, and a computer without the hook gets no folder. The price is that a second prompt within that minute may still get nothing.
  - **A sign older than five minutes is dropped**, so an app that starts, or a computer that wakes, reads nothing for a prompt of long ago.
  - **The app looks for the hook in `settings.json` itself** before it reads. A chat that was open when the notice was turned off can still run the hook.
  - **Not with auto switch on.** It reads every three minutes by itself, and so no reading of a prompt is ever what a switch goes by.
- **An hour is old for the account in use.** Until its limit refills its use only goes up, so an earlier 91 % still holds, and the line says how long ago it was. With the ten minutes of the first version somebody who prompts every half hour would never be told: each prompt would find numbers that the prompt before it had fetched. Beyond an hour a changed plan or a limit refilled early makes it less sure.
- **Waiting after a 429 is for every reading, not for this one alone** (SPEC 2.3, #369). One account is in use on several computers, and all of them count against the same allowance. Without a `Retry-After`, or with one of 0, five minutes hold.
- **Told means said.** The note that one chat was given the line is not enough: the turn may be interrupted, or a program may read the answer and drop it. The hook therefore looks for the line in that chat's transcript, from where it stood at the time. The line begins with fixed words for that reason. Until it is found the notice is still open (SPEC 3.11 has the times).
- **15 minutes of quiet** before another chat gets it: Claude Code ends a foreground command after ten minutes at most, so a chat still at work writes sooner. **Three tries**, so that a line the AI leaves out for a good reason does not come back all day.
- **The file made with "must not exist" is the lock** between two chats. No other lock is needed, because each try has a name of its own.
- **The AI is asked for a line word for word**, already written in Korean, rather than given numbers: the user reads the same line from every model, and the hook can find it.
- **On by default with AI 작업 설정.** It tells nobody outside the PC anything, unlike the switch of ADR-045: what it adds is the reading of the use that the open window does anyway, less often. The user can turn it off, and that is remembered, because the settings file alone cannot tell "never added" from "taken out".
- **Auto switch comes first.** With it on, a question about something the app does within a minute would only confuse. When it has nowhere to go, or its try failed, the user is the only one who can help, so then the notice comes.
- **80 % is the limit for "has room"**: ten points under the notice's own 90, as auto switch keeps ten points under its threshold.

## What it costs

Measured on a Mac, 60 prompts each: a prompt waits about 40 ms, of which an empty Node takes 32. With 400 KB of prompt it is 43 ms. On the same computer under heavy load it was 68 ms of 58. The sign of a prompt adds nothing that shows in the measurement.

## What it does not do

- **The first prompt after a long pause.** With the window closed and auto switch off it finds old numbers and only has them read. The notice comes with the next one, when that follows within the hour.
- **The other accounts are not read for it.** Their numbers can be hours old, or missing after the app started anew, so the line gives their age or says that the use is not known. Reading them all at each prompt would multiply the requests.
- **The five minutes and a wait are kept in memory.** An app that starts anew may ask once more.
- **An answer nobody reads.** A helper whose answer has the line and whose coordinator drops it has told nobody, and the notice counts as told. The line asks to be passed on; three models did.
- **A Claude Code older than 2.1.139** does not know `args`, so it runs `node` alone and shows a hook error at each prompt. The prompt still goes through. Claude Code updates itself, so nothing here checks for it.
- **Deleting the skill by hand** leaves a hook that finds no script, as in ADR-045. The switch still turns it off.
- **Codex CLI is not covered.** Version 0.180 has the same event, and its answer reaches the model too. But a hook that Codex does not manage itself has to be reviewed and trusted by the user before it runs, and again whenever its definition changes. So it would not come with a press of AI 작업 설정, and the user would have to be led through Codex's own dialog.

## Rejected

- **Telling every chat once.** With several chats open the same line comes several times, and the user answers it more than once.
- **Counting it as told when the context was given.** The simplest rule, but an interrupted turn, or a small job of Paseo such as a title, would use the only notice up.
- **A notification of the system.** It needs no AI, but the user cannot answer it, and on a computer they are not sitting at nobody sees it.
- **Letting the AI switch by itself.** Auto switch does that, with rules of its own.
