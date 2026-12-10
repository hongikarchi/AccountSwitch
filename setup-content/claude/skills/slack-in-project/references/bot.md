# The project's bot: setting it up, moving a connected project to it, moving Claude's earlier posts

Read this only when a bot is being set up, when a bot command answers `no token`, when a project that is connected by a sign-in is being moved to the bot, or when a bot command fails in a way SKILL.md does not explain. Daily use of the bot is in SKILL.md (The project's bot).

**What has run in a real workspace** (2026-12-10, macOS, a free workspace, Paseo's browser): one repository that was connected by a sign-in was moved to the bot from end to end. The app's manifest was extended, the app installed again, the token relayed, `whoami` answered, the bot joined the project's public channels, a formatting sample was posted, edited and deleted, the sign-in connection was retired and the project's Slack file written. What that run showed is written into the steps below.

**What has not run:** setting up a bot for a project with no Slack app yet (steps 2 and 3 reuse what worked for the sign-in connection); the move of Claude's earlier posts (that repository had none); the by-hand way for the token; a second PC; and anything on Windows. When a page is not as described, read it, find the step by its meaning, and say what differed.

## The token never shows

A bot's token starts with `xoxb-` and does not expire. Whoever holds it can read every channel the bot is in and post as the bot. Its value must never appear in chat, in a tool result, a file of a repository, an issue, a commit, a log, an environment variable or the text of a command.

- **Once the app is installed, its "OAuth & Permissions" and "Install App" pages show the token**, possibly unmasked, and the install itself lands on the second one (`api.slack.com/apps/<app>/install-on-team`). From that moment take no snapshot and no screenshot of those two pages and read no page text there: only small scripts run in the page that answer a fixed word. Leave the page as soon as the token is delivered. Check the manifest before installing, or afterwards on the "App Manifest" page.
- The value travels one way only: from Slack's page through the relay into the bot tool's store (step 5). Never write another carrier.
- **Never read the token back.** No `security find-generic-password`, no reading or decrypting the token file, no printing it "to check". Whether it is there and works is what `whoami` answers.
- **No other credential is looked at, ever.** The skill's programs read one thing, the bot's own item, and only `slack-bot.mjs` does that. Never query the keychain or any other store of credentials for anything else (Claude Code's own login, another app's item), not even to see whether an item exists and not even with the output thrown away. Nothing in this skill needs it.
- Never hand it to another program (`curl`, a script of your own, an MCP server). Slack is reached through `scripts/slack-bot.mjs` and nothing else.
- If it is not certain that the value stays out of every tool result, stop and use the by-hand way (step 5).
- If the value did show anywhere, say so at once and replace it (Replacing the token).

Where the tool keeps it, per PC and per user: the login keychain on macOS; on Windows a file under `%LOCALAPPDATA%\slack-in-project\`, encrypted for that Windows user; elsewhere a file under `~/.config/slack-in-project/` that only its owner can read. Never inside a repository.

## The go-ahead comes first

From the user, in the tab that does the work, before anything is changed. Show the whole list and wait for a yes:
- a Slack app named `<app name>` with a bot user named `<bot display name>` will be made in the project's workspace;
- it will be installed to the workspace, and Claude will press allow on Slack's install page with the user's Slack account. Say in plain words what the bot may then do: read messages and files in the channels it is in, post, edit and delete its own posts, add and remove its own reactions, upload files, join public channels, create and manage public channels, create, read and edit canvases (for a channel's status board), and see people's names. It gets no direct messages, no search and no e-mail addresses;
- the bot's token will be kept on this PC, in the PC's store for secrets, under the name `<bot name>`. It is shown nowhere;
- the bot will join these channels: the project's channels by name. A private channel needs a person to invite the bot;
- the channels will be tidied afterwards (SKILL.md, Tidy the channels), each action named.

Whose yes counts is in SKILL.md (Whose go-ahead counts): the user's, in a tab of this repository, or passed on by this repository's coordinator with the user's own words and this list. One yes covers the list; anything not on it is asked again, of the user.

## Set up

**0. The names** (they are part of the go-ahead list):
- the app's name and the bot's display name: `Claude Bot` unless the project chose another. Use Latin letters. Slack derives the bot's handle from the display name by keeping only `a-z`, `0-9`, `-`, `_` and `.`, and refuses the name when what is left is reserved; a name with no such letter leaves nothing, which is the likely reason a Korean name was refused once. The app name may be 35 characters, the display name 80;
- the bot name under which this PC keeps the token: `slack-bot-<repository name>`, lowercase letters, digits and hyphens. Two repositories never share one.

**1. The user signs in to Slack, in Paseo's browser**, as in SKILL.md, way A, step 1. This is the only thing that is the user's, and it is needed during setup only.

**2. Create the app**, as in SKILL.md, way A, step 2. It comes out as "Demo App"; step 3 puts the real content in.

**3. Save the manifest** on the app's "App Manifest" page, and check that it took (name, bot user, bot scopes). The editor is a code editor (CodeMirror 5): set its content through the editor's own object, not by typing. A "Save Changes" pressed by script sometimes does nothing: press again, then reload the page and read the manifest to be sure.

```yaml
display_information:
  name: Claude Bot
features:
  bot_user:
    display_name: Claude Bot
    always_online: false
oauth_config:
  scopes:
    bot:
      - channels:history
      - groups:history
      - channels:read
      - groups:read
      - channels:join
      - channels:manage
      - chat:write
      - reactions:read
      - reactions:write
      - files:read
      - files:write
      - users:read
      - canvases:write
      - canvases:read
```

The editor may show JSON: write the same content in the form it shows. What is left out on purpose:
- no user scope, no redirect URL and no `is_mcp_enabled`: nobody signs in to this app;
- no direct-message scope (`im:*`, `mpim:*`), no `users:read.email`, no `chat:write.public` (the bot posts only where it is a member), no `chat:write.customize` (one name, so it is always clear who wrote), no `groups:write` (private channels are managed by people);
- **no token rotation.** It cannot be turned off again, and the tool does not renew tokens.

**4. Install the app to the workspace.** The button is on the "Install App" page, or on "OAuth & Permissions": "Install to <workspace>" for a new app, "Reinstall to <workspace>" for one that is already installed. After a manifest with new scopes was saved, a banner says the scopes changed and asks for the reinstall. Slack's permission page (`<workspace>.slack.com/oauth`) holds no secret and may be read. Check there, before allowing:
- it names the project's workspace and this app;
- its address carries the scopes: the `scope` parameter must hold exactly the bot scopes of the go-ahead list, and `user_scope` nothing new (for an app that also has a sign-in, exactly its old user scopes). Anything more: stop and ask.

Then allow. This is the approval the go-ahead was given for. If Slack says the app needs approval, a workspace owner approves it in Slack; stop and say so. **The allow lands on the "Install App" page, which shows the token:** from here on, no snapshot, no screenshot, no text read.

**5. The token, through the relay.**
1. Start the relay in the background: `node "<skill dir>/scripts/secret-relay.mjs" --to bot-token --name <bot name>`. Its first line is `{"url":"http://127.0.0.1:<port>/<token>"}`.
2. On the page the install landed on ("Install App"; "OAuth & Permissions" works as well), run one script in the page that collects the values of all inputs and the texts of all leaf elements, keeps those of the shape `^xoxb-[A-Za-z0-9-]{20,}$`, and, when exactly one distinct value is left, posts it as the request body to that url (`fetch(url, { method: 'POST', body: value })`). It answers only `sent`, `not found` (none) or `blocked` (more than one, or the post failed). The value is never the script's answer and never part of the script's text.
3. Read the relay's second line: `{"delivered":true,"to":"bot-token","length":<n>}` is success. Anything else names why: `timeout`, `refused`, `not a bot-token`, `slack-bot failed`.
4. If it was not delivered, stop the relay if it still runs and use the by-hand way. Never look at the value to find out why.
5. Go to another page at once (the "App Manifest" page, or away from the app).

In the real run the script found exactly one such value and the relay delivered it on the first try.

By hand: the user runs `node "<skill dir>/scripts/slack-bot.mjs" store --bot <bot name>` in a terminal of their own, copies the token on Slack's page, pastes it at the prompt (it is not shown) and presses Enter.

**6. Check whose token it is.** `whoami` must name the project's workspace. Its `user_id` is the bot's own id: what the bot posts carries it.

**7. Put the bot in the project's channels.** `channels` lists what the bot sees and whether it is a member. `join` for each public channel of the project. Into a private channel a person invites it (in that channel: `/invite @<bot display name>`); name those channels to the user. Then one harmless read: `read --channel <id> --limit 1`.

**8. One formatting sample** (SKILL.md, Writing posts and rule 9): in a channel where nobody else is, or a test channel the bot creates and archives again, post a first line with a short list, bold, a link and a code span, look at how it shows, `edit` it once and look again, then `delete` it. What the real run showed is in SKILL.md (Writing posts); write into the project's Slack file only what differs from it.

**9. Record** in the project's Slack file: `Connection: bot, <bot name> (Slack app "<app name>")`, the channels with their ids, and the pointer line in CLAUDE.md (SKILL.md, Project rules). Then tidy the channels (SKILL.md), without being asked again.

The bot's picture is optional. It is set on the app's "Basic Information" page, which holds the app's other secrets: leave it to the user, or leave Slack's default.

**Who does what:**

| Step | Claude | The user |
|---|---|---|
| the go-ahead | shows the whole list | says yes, in this tab |
| 0 names | proposes them | |
| 1 Slack sign-in in Paseo's browser | opens the page | signs in |
| 2, 3 app and manifest | all of it | |
| 4 install | presses allow after checking the page | |
| 5 token | relay and page script | only in the by-hand way |
| 6 to 9 | all of it | invites the bot into private channels |

After that nobody signs in for Claude's Slack work: not to Slack's web app for editing posts, and not to a connection. The token is per PC.

## Another PC, and Paseo task tabs

The token is kept per PC and per user, not per folder. Every session on the PC can use the bot at once: other tabs, a git worktree, a `claude -p` run. Nothing has to be restarted. On another PC only steps 1 and 5 are done again; the page shows the same token as long as the app stays installed.

## Replacing the token

`forget` removes the token from this PC only; it stays valid at Slack. To make an old value worthless, remove the app from the workspace and install it again (Slack's help centre names this as the way to rotate a custom app's tokens), then step 5 on every PC, then `channels`: the bot may have to join its channels again. Do this when a token may have leaked, with the user's yes. Whether the value changes when the app is only installed again to add a scope is not documented: after any reinstall, run `whoami`, and repeat step 5 if it fails.

## When it goes wrong

| The tool answers | Cause and way out |
|---|---|
| `no token` | this PC keeps none under that bot name: step 5, or the wrong `--bot` (read the project's Slack file) |
| `invalid_auth`, `token_revoked`, `account_inactive` | the kept value is no longer valid: step 5; if the app was removed, step 4 first |
| `not_in_channel`, `channel_not_found` | the bot is not in that channel: `join` (public), or a person invites it (private) |
| `missing_scope` with `needed` | the manifest lacks that scope. Adding one is a change of what the bot may do: ask the user, add it to the manifest, install again, `whoami` |
| `cant_update_message`, `cant_delete_message`, `message_not_found` | the post is not the bot's. Slack lets a bot change only its own posts; that is the intended limit |
| `edit_window_closed` | the workspace limits how long a post may be edited: a correction is a reply |
| `not_authorized` on `rename` | the bot did not create that channel: the web app (`references/web-app.md`), after a yes |
| `cant_archive_general` | the workspace's first channel cannot be archived |
| `restricted_action` | a workspace setting keeps this for people: name it to the user |
| `ratelimited` | the tool already waited three times: slow down, about one post a second per channel |
| `not a bot token` at `store` | another value was taken from the page: step 5 again |
| `not kept` | the PC's store refused. On macOS the keychain may be locked; say so and stop |

## Move a connected project to the bot

For a repository that is connected by a sign-in (SKILL.md, way A). The old connection keeps working until the last step, so the move can stop anywhere.

**One go-ahead, from the user, in that repository's tab.** The list:
- the project's existing Slack app `<app name>` gets a bot user named `<bot display name>` and is installed to the workspace; Claude presses allow. What the bot may do, as in the list above;
- the token is kept on this PC under `<bot name>`;
- the bot joins these channels: …;
- **Claude's earlier posts in those channels, made under the user's name, are re-created by the bot and the old ones deleted** (next section): how many threads, and that a thread with anyone else's post in it is left where it is;
- links to the old threads, in the repository and its issues, are changed to the new ones;
- afterwards the sign-in connection `<connection name>` is removed from this PC, and the app loses what that sign-in needed. Say what goes with it: searching Slack. The user may keep it instead.

**The steps:**
1. **Extend the app.** One app carries both, and a free workspace has room for 10 apps. On the app's "App Manifest" page add `features.bot_user` and `oauth_config.scopes.bot` from the manifest above, and leave everything else as it is. Check that it took.
   - **A bot scope the app already has and the list above does not** (an `incoming-webhook` left from an earlier alert setup, for example) is neither kept nor dropped silently. Read the manifest before the go-ahead, name each such scope in the go-ahead list, and say what dropping it would stop (a webhook of this app would no longer post). Drop only what the user agreed to; keep the rest. In the real run one was dropped, rightly, because the alerts came from a separate app.
2. **Steps 4 to 8 of Set up**: install, token, `whoami`, channels, sample.
3. **Move Claude's earlier posts** (next section).
4. **The project's Slack file:** the connection line becomes the bot's; the ids of re-created posts the file points at (a "handled up to here" mark, for example) are updated. A project that still had its Slack details in CLAUDE.md gets `SLACK.md` and the pointer line now (SKILL.md, Project rules). **Tell the coordinator to pull**: a main checkout that has not pulled this change still reads the old CLAUDE.md, which names a connection that is about to be removed.
5. **Retire the sign-in connection**, unless the user keeps it:
   - `claude mcp remove <connection name> -s local` in the repository's main checkout, on each PC that had it;
   - take `redirect_urls`, the user scopes and `is_mcp_enabled` out of the manifest, so that the wide permission cannot be given again. Reload and read the manifest to see that it saved. In the real run this needed no reinstall and no second allow, and `whoami` still answered;
   - **a session that was already running still lists the old connection's tools. They must not be used after the move** (SKILL.md, rule 13);
   - whether the permission the user gave at the earlier sign-in ends with this is not known. Say so, and name the place where a person can look: Slack's app management page for that app.
6. **Report** in one table: what was set up, what was moved and left, what was retired, what is the user's to do.

From then on what Claude writes in that workspace is written by the bot only (SKILL.md, rule 13).

## Move Claude's earlier posts to the bot

Part of the move above, and never done without that go-ahead. A post cannot change its author, so each thread is written again by the bot and the old one deleted. **Unverified as a whole until it has run once in a real workspace.**

**What is Claude's.** Whether `app_id` really marks these posts has not been seen yet: the one real run had none. A post under the signed-in user's name that Claude sent through the project's Slack app: `read` and `thread` show it with that user's id and the app's `app_id`, and the web app shows "Sent using …" under it. A post the user typed has no such mark and is a person's post. When the mark is missing or unclear, the post counts as a person's. System rows under the user's name are no posts at all and are not moved: joining a channel, a changed description, an archive notice, "added an integration". A search for the user's posts returns them too.

**The limits. They hold whatever else is asked:**
- **Never touch another person's post.** Not deleted, not edited, not copied under the bot's name.
- **A thread that holds anyone else's post is left where it is**: a reply or a topic post by another person, by the user's own hand, or by an app or a webhook. Moving it would lose their words or their place. The same holds when another person put a reaction on a post of the thread.
- **Posts by an app or a webhook are not Claude's** (SKILL.md, rule 12). They stay.
- **Nothing is deleted before its copy is verified.** Order for every thread: create, read back, compare, fix links, and only then delete.
- **The content does not change.** Every number, name, link and decision is carried over exactly. Only wording and shape may follow the current writing rules (SKILL.md, Default wording).
- **One thread first.** Move one, show the user the result, and go on with the rest after their yes.
- A run that stops halfway is never repeated blindly (SKILL.md, rule 8): read the channel and go on from what is there.

**The steps:**
1. **List.** For each of the project's channels, `read` it and `thread` every post that has replies. Make one table of threads: the topic post, who wrote each post and through what, reactions and who put them, attached files. Sort every thread into *moved* (every post in it is Claude's and no one else reacted) or *left*, with the reason. On a free workspace only the last 90 days are there.
2. **Find the links.** Search the repository's files and its issues for addresses of the old threads (`…/archives/<channel id>/p<digits>`), and note each place.
3. **Re-create one thread, oldest thread first**, so the channel keeps its order:
   - the topic post with `post`, then its replies in their order with `--thread`, each from a text file (`--text-file`);
   - the status marks the old posts carried, with `react`, on the same posts;
   - an attached file: `download` it, `upload` it with the post it belonged to, delete the local copy;
   - **no date line.** A re-created post carries no note of when the original was written, and no date is added to a reply for that purpose (user, 2026-12-10). A date that was part of the original text stays, like every other fact in it;
   - the topic post's first line takes the current title shape (SKILL.md, Thread title): the issue number first when the topic has an issue.
4. **Verify.** `thread` the new topic post and compare it with what was intended: the number of replies, their order, every number, name, link and decision, the marks, the files. Fix with `edit` what came out wrong.
5. **Fix the links** found in step 2 to the new thread's address (`<workspace address>/archives/<channel id>/p<the new ts without its dot>`). A re-created thread is a new thread: every old link to it is dead after step 6.
6. **Delete the old thread** in Slack's web app, in Paseo's browser, by the steps in `references/web-app.md` (Delete a post): replies before the parent, and the confirmation dialog's text must show the post that was meant. The user is signed in there from the setup. Read the channel again with the bot: the old posts are gone, the new ones are there.
7. **Show the user that first thread**, old and new, and wait for a yes. Then the same six steps for each remaining thread, one thread at a time.
8. **The threads that were left.** Nothing is done to them. If the project's Slack file asks for it, the bot adds one closing reply saying that Claude writes as the bot from now on; otherwise not even that.
9. **Report** in one short table: the threads moved (channel, first line), the threads left and why, the links changed, and anything that could not be done.
