# ADR-021 Slack: Claude writes as the project's bot, through a tool that calls Slack's Web API

Status: accepted, 2026-12-10 (#102, SPEC 3.11). Follows ADR-019. The user decided the direction (a bot, an English default name, the bot reads too, in release 0.3.16, and Claude's earlier posts moved to it); the choices marked "agent" below were made by the agent as the conservative option and are reported to the user. Two connected repositories were moved to the bot from end to end (2026-12-10), one with its earlier posts (11 threads, 32 posts). Both workspaces were on the free plan but inside the trial of a paid plan that Slack gives a new workspace: what was measured is to be measured again after the trial.

## Context

- With ADR-019 Claude works in a project's Slack as the signed-in user. Posts appear under the user's name with a "Sent using Claude" line, so a reader cannot tell by name who wrote. The connection's tools cannot edit or delete a post or remove a reaction; that is done post by post in Slack's web app, in a browser the user must be signed in to.
- The user wants posts by Claude told apart from posts by people, by name, and no sign-in each time. The bot must read as well: it sorts the talk and carries it into issues.
- Read on 2026-12-10, from Slack's documentation, its changelog, its plugin's repository and Claude Code's documentation:
  - Slack's hosted MCP server documents OAuth for user tokens only, and lists no tool that edits or deletes a message or removes a reaction. Nothing in the 2026 changelog adds one or a bot identity.
  - Slack publishes no local MCP server. The former reference server is archived and unmaintained and has no edit or delete either. The others are third parties.
  - Slack's own plugin tells an agent to do bot work by calling the Web API directly, the token coming from outside the conversation.
  - With a bot token the Web API posts, replies, edits and deletes the bot's own messages (`chat.update`, `chat.delete`: "may delete only messages posted by that bot"), adds and removes the bot's own reactions, uploads and reads files, reads the history of channels the bot is in, joins public channels, and creates and manages public channels. It cannot search, and it reads no public channel it has not joined.
  - An internal app keeps the ordinary rate limits; the 2025 cut for history and replies concerns apps distributed outside their own workspace.
  - The free plan allows 10 apps, custom ones included (Slack's help centre: "You can add up to 10 third-party or custom apps"). Slack's pages state no limit on bot users or the API for it, and do not say in so many words that a bot may use the Web API on the free plan.
  - One app can hold user scopes and a bot user together.
  - A bot token does not expire unless token rotation is turned on, which cannot be turned off again.

## Decision

- **A tool in the skill, not a server.** `scripts/slack-bot.mjs`, Node only and without dependencies like the relay, calls `https://slack.com/api/` with the bot's token. It is a command-line program and not a local MCP server: every session on the PC can run it at once, including a tab that was open before the bot existed, a git worktree and a `claude -p` run, with nothing to register per folder and nothing to restart. No third-party program handles the token.
- **A fixed list of commands**, not a pass-through to any method. Channels only, no direct messages, no search. What the bot may do is bounded three times: by the app's scopes, by the channels the bot is in, and by the commands the tool has.
- **The bot is the one identity in a project that uses it**, for reading and for writing (user). The sign-in ways of ADR-019 stay in the skill for projects that still use them and for one workspace on the whole PC.
- **The token is kept in the PC's own store for secrets, per PC and per user, outside every repository** (agent): the login keychain on macOS, a file encrypted with the Data Protection API for the Windows user, an owner-only file elsewhere. It is never an argument or an environment variable, and the tool's one output line has it replaced whatever was answered. It reaches the store from Slack's page through the relay (a new target, `bot-token`), or from the user's own hands at a prompt that does not show it. This is the user's rule as written: the value appears in no chat, document, issue or log; moving it unseen is allowed.
- **The least permission that does the work** (agent): twelve bot scopes (the two more for a status board were taken out again with it, ADR-022), none for direct messages, e-mail addresses, posting where the bot is not a member, or posting under other names. No token rotation.
- **One app per project.** A connected project's app is extended with the bot user rather than joined by a second app, because the free plan has room for 10. The alert webhook keeps its own app, so alerts do not arrive under the name Claude writes with.
- **The default name is `Claude Bot`** (user). Names are Latin letters: Slack derives the bot's handle from the display name and keeps only `a-z`, `0-9`, `-`, `_`, `.`.
- **Moving a connected project retires its sign-in** (agent), before the bot is installed and unless the user keeps it (corrected by the second real run: with the user scopes still in the app, the install asked for the sign-in's wide permissions again): the connection is removed from the PC and the app loses its user scopes, redirect URL and MCP switch, so the wide permission of that sign-in cannot be given again. What is lost is search.
- **Claude's earlier posts are moved to the bot once** (user), thread by thread: written again by the bot, read back and compared, links fixed, and only then the old thread deleted in the web app. A thread with anyone else's post or reaction stays where it is. The limits are in the shipped text and held by a test.
- **Not the wizard.** The setup wizard still handles no credential and offers nothing for the bot; the skill does it in a session. Account switching is untouched: the tool reads and writes neither `~/.claude.json` nor Claude Code's credentials.

## Rejected

- **Slack's hosted MCP server with a bot.** It takes none.
- **A third-party or archived MCP server.** It would hold the token, and none of those read offered both editing and deleting.
- **A local MCP server of our own.** More to register per folder and per PC, invisible to a running session, and no gain over a command for an agent that can run commands.
- **`curl` with the token in an environment variable**, as Slack's plugin suggests. The value would sit in the session's environment and one careless command could print it.
- **A git-ignored env file in the repository for the token.** A worktree does not have it, and a file read or a careless `cat` in the project folder would put the value into a tool result.
- **`chat:write.customize`**, a different name per post. One fixed name is the point, and Slack's documentation leaves open whether such posts can be deleted afterwards.
- **Token rotation.** Irreversible, and it would need a refresh token kept and renewed every 12 hours.
- **Reading through the sign-in and writing through the bot.** It keeps the wide consent and both sign-ins for the sake of search alone (user: the bot reads too).

## Consequences

- No sign-in is needed for Claude's daily Slack work: not to a connection, and not to Slack's web app for editing. What remains is one sign-in of the user while the bot is set up, and a person inviting the bot into a private channel.
- The bot sees only the channels it is in. The rule "read and post only where the project names" is now also what Slack enforces, as long as the bot is put only into those channels.
- No search. Finding something means reading a channel from a time on.
- A leaked token lets its holder read the bot's channels and post as the bot until the app is removed and installed again. It reaches no direct messages and no channel the bot is not in.
- The token is per PC: a second PC needs the user's sign-in and the relay once more.
- On Windows every call starts Windows PowerShell once to decrypt the token, which costs some hundred milliseconds.
- Posts made by a webhook cannot be edited or deleted by anyone's tool; that is unchanged.
- While a connected project is moved, its sign-in stops working when its parts leave the app, before the bot is installed; the move no longer has a point up to which the old way still works.
- The web-app recipe shrinks to channels the bot did not create, leftover apps, and the one-time deletion of Claude's earlier posts.
- After two real runs the install page, the page script that finds the token, the look of a bot's post and the move of earlier posts are measured. A project with no app at all, a second PC and Windows from end to end are not, and neither is any of it in a workspace whose paid trial has ended. The `slack-in-project` skill lists both (`references/bot.md`).
