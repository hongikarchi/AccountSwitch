# ADR-023 Calendar: events go in through the Claude account's Google Calendar connector, by a text-only skill

Status: accepted, 2026-12-10 (#106, SPEC 3.11). The user asked for a shared skill and left open whether it belongs in Slack as an app or on the Claude side. The route and the choices marked "agent" were made by the agent as the conservative option and are reported to the user. Nothing has been run against a real calendar.

## Context

- Dates agreed in a project's Slack or in a session (an event, a deadline, a booking) are carried into Google Calendar by hand. The user wants Claude to do it in every project, with a person confirming which event goes into which calendar.
- Read on 2026-12-10, from Claude Code's and Claude's documentation, Google's and Slack's:
  - **claude.ai connectors.** Servers added in claude.ai are available in Claude Code by themselves when it is signed in with a claude.ai account, and not with an API key or a third-party provider. The connector "lives on your claude.ai account"; it is added and authorized in claude.ai's settings. The documentation names terminal, VS Code, JetBrains and Agent SDK sessions. On Team and Enterprise an owner may have to turn a connector on. A server added in Claude Code hides a connector of the same address.
  - **The Google Calendar connector** lists calendars, reads and searches events, creates, updates and deletes them, answers invitations and suggests a time. Read from its own tool list on one PC where it shows as connected (no call was made): `calendarId` defaults to the primary calendar, and `notificationLevel` defaults to `ALL` on create, update and delete, so attendees are e-mailed unless it is set to `NONE`.
  - **Google's own Calendar MCP server** (`calendarmcp.googleapis.com`) offers the same tools. It needs a Google Cloud project, two enabled APIs and an OAuth client with a client secret; Google documents it for Claude as a custom connector and for its own tools, not for Claude Code.
  - **Slack's Google Calendar app** is for people: each member connects their own Google account, gets reminders and a status, answers invitations and can create an event from a form in the app's Home tab. Nothing documents another app or a bot creating an event through it. Slack's workflow step for creating an event runs in a workflow a person starts from a link, with that person's Google sign-in.
- Not documented: what happens to a running session's connectors when the Claude account changes, and whether `claude -p` gets them like the terminal does.

## Decision

- **The Claude side, through the claude.ai connector.** It is the only route that does the job with no key for anyone to handle: the user authorizes in claude.ai, once per Claude account. Rejected:
  - Slack's Google Calendar app: it gives Claude no way to create an event, and it would take one of a free workspace's ten app slots.
  - Google's server registered in Claude Code: a Cloud project and a client secret per user, for the same tools.
  - A third-party calendar server: it would handle the user's Google token.
- **No setup item.** The wizard never reads or writes a credential, and there is nothing else to register. With the tools missing, the skill gives the user the clicks in claude.ai and stops.
- **One thin skill, `calendar-in-project`, text only.** It finds tools by the last part of their names, since a connection's name can differ.
- **Account switching is stated, and checked cheaply.** After a switch a new session has the other account's connector, or none, and that connector may be tied to another Google account. Once per session before the first change the skill lists the calendars and looks for the project's calendar; if it is not there once, nothing is written. It always passes the calendar's id. This is one call, and it is also what resolves the calendar's name to its id, so it costs nothing extra. Account switching itself is not changed.
- **A preview and a yes for every change, with no exception** (the user's requirement). Slack's skill lets a dictated post go out without a second question; here a relative date, an end time or a zone has usually been filled in, and a wrong event is found late. Agent.
- **Nobody is e-mailed by default.** The skill sets `notificationLevel: NONE` and adds no attendees or Meet link unless the user asked in the moment; for an event that already has attendees it asks. Agent, from the tool's default of `ALL`.
- **What is Claude's event.** Events created in the session, and events whose description ends with the line `Claude가 넣은 일정`, which the skill adds by default so a later session can tell without memory. A project may drop the line. Agent.
- **The zone shown is the zone passed.** The tool's description says to leave `timeZone` unset unless the user stated one; the skill shows a zone in the preview and treats the user's yes as stating it, so what was confirmed is what is created. Agent.
- **`CALENDAR.md`, a file of its own.** The reasoning of `SLACK.md` (ADR-019): a project's CLAUDE.md is loaded in every session. It is not a section of `SLACK.md`: a project may use one without the other, each skill reads only its own file, and the Slack skill's files belong to other work. It holds the calendar's name; the id only in a private repository, because an id has the shape of an e-mail address and often is one.
- **Slack by pointer.** An event from a Slack discussion needs the same yes; a reply in the thread only when the project's `SLACK.md` names it or the preview showed it. The Slack skill is not edited.

## Not measured

- Any call to a real calendar: creating, changing, deleting, the read-back, the clash check, `notificationLevel: NONE`, the zone passed with a local time.
- Whether a Paseo tab and a `claude -p` run get the connector's tools; the documentation implies it.
- What a session that is already running keeps after an account switch.
- Anything on Windows. The connector is on the account, so no difference is expected.
- Whether the primary calendar's id is always the Google account's address (the skill does not rely on it).

## Consequences

- The user connects the calendar once per Claude account that should use it. An account without it has no calendar tools, and the skill says why.
- Codex CLI gets a copy of the skill but has no such connection; the skill says so and stops there.
- The skill describes another party's tools, so it tells Claude to trust the connected tools' own descriptions, and it is to be corrected from the first real use, as the Slack skill was.
