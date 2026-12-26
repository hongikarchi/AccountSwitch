# ADR-051 Paseo ends the process of a helper that is done; we do not archive it

Status: accepted, 2026-12-27 (#418, SPEC 3.11).

## Context

An agent that another agent started stays in Paseo after its work, and a living agent process holds about 150 MB. The user asked whether such helpers should be archived by themselves, for the memory too. The plan was an addition to our plugin (ADR-046) that archives a helper after three idle hours.

Paseo already gives the memory back. `agents.idleRuntimeCleanup` (in the app Settings → Host → Daemon, "Release idle agents") exists since Paseo 0.2.0 and is on unless it is set to `false`. After one hour without activity Paseo ends the agent's process and keeps everything else: the tab, the conversation, the parent. The agent's status is then `closed`, and the next message starts the process again in the same conversation.

## Decision

- **No archiving of idle helpers, and no code of ours.** A helper that could be archived safely after three hours has had no process for two. When Paseo keeps a process longer than its hour, something still runs or waits there, or Paseo cannot tell, and then an archive would have to stay away too. There is no memory left to gain.
- **The key is not in our content.** Unset already means on, and a `false` is the user's choice.

## What was tried

Paseo 0.22.4 on Windows, on a second daemon with its own `PASEO_HOME`, an invented repository, and Claude Code against a pretend API. The hour was shortened in a copy of the daemon; that it is an hour was read in the log of a PC in daily use.

| The agent | What Paseo did |
|---|---|
| finished, in a checkout with changed, untracked and unpushed files | process ended, tab stayed, files and Git untouched |
| finished, without a parent | the same |
| finished, with a heartbeat of its own | the same; the next beat woke it in its conversation |
| running, waiting for a permission, with a shell in the background, or with a child at work | kept its process |
| released, then written to by its parent | went on in the same conversation |
| released, then the daemon restarted | stayed released; went on when written to |

A watched pull request was not part of the trial.

## What archiving would do instead

- It ends the process too, so it gives back the same memory, not more.
- `send_agent_prompt` brings an archived agent back by itself, with its conversation, also after a restart of the daemon. Reading it does not. The workspace and its files stay, even when its last agent is archived.
- It takes the agent's children along, one at work included.
- Read in Paseo's code, not tried: it ends the agent's heartbeats, and what Paseo itself would tell the agent (a child that finished, news of a watched pull request) no longer reaches it.
- The agent leaves the list. Released agents are often opened or written to again, and often more than three hours later.

## What stays

- The first hour, and a process that Paseo keeps because something in it still runs. Ending that would end the work.
- The tabs. Whether finished helpers should leave the list for the sake of order is another question, and the user's to answer.

## Rejected

- **Our plugin archives idle helpers.** It would bring the effects above and save nothing.
- **Our plugin ends the process sooner than Paseo.** It would have to guess what Paseo knows: background shells, queued messages, a child at work.
