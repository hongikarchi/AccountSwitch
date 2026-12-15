# The project's bot: setting it up, moving a connected project to it, moving Claude's earlier posts

Read this only when a bot is being set up, when a bot command answers `no token`, when a project that is connected by a sign-in is being moved to the bot, or when a bot command fails in a way SKILL.md does not explain. Daily use of the bot is in SKILL.md (The project's bot).

**What has run in a real workspace** (2026-12-10, macOS, Paseo's browser; both workspaces were on the free plan but **inside the trial of a paid plan**, so all of it is to be re-checked after the trial: SKILL.md, What was checked, and on which plan): two repositories that were connected by a sign-in were moved to the bot from end to end. In both: the app's manifest changed, the app installed again, the token relayed on the first try, `whoami`, the bot joining the project's channels, a formatting sample, the sign-in connection retired, the project's Slack file written. In one of them Claude's earlier posts were moved as well: 11 threads, 32 posts, written again by the bot, compared, and the old ones deleted in the web app. What those runs showed is written into the steps below.

**What has not run:** setting up a bot for a project with no Slack app at all (steps 2 and 3 reuse what worked for the sign-in connection); the by-hand way for the token; moving the token to a second PC; anything on Windows from end to end; and whether retiring a sign-in ends the permission the user gave at Slack. When a page is not as described, read it, find the step by its meaning, and say what differed.

## The token never shows

A bot's token starts with `xoxb-` and does not expire. Whoever holds it can read every channel the bot is in and post as the bot. Its value must never appear in chat, in a tool result, a file of a repository, an issue, a commit, a log, an environment variable or the text of a command.

- **Once the app is installed, its "OAuth & Permissions" and "Install App" pages show the token**, possibly unmasked, and the install itself lands on the second one (`api.slack.com/apps/<app>/install-on-team`). From that moment take no snapshot and no screenshot of those two pages and read no page text there: only small scripts run in the page that answer a fixed word, also for pressing a button there, so that nothing of the page comes back. Leave the page as soon as the token is delivered. Check the manifest before installing, or afterwards on the "App Manifest" page.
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
- it will be installed to the workspace, and Claude will press allow on Slack's install page with the user's Slack account. Say in plain words what the bot may then do: read messages and files in the channels it is in, post, edit and delete its own posts, add and remove its own reactions, upload files, join public channels, create and manage public channels, and see people's names. It gets no direct messages, no search and no e-mail addresses;
- the bot's token will be kept on this PC, in the PC's store for secrets, under the name `<bot name>`. It is shown nowhere;
- the bot will join these channels: the project's channels by name. A private channel needs a person to invite the bot;
- the channels will be tidied afterwards (SKILL.md, Tidy the channels), each action named.

Whose yes counts is in SKILL.md (Whose go-ahead counts): the user's, in a tab of this repository, or passed on by this repository's coordinator with the user's own words and this list. One yes covers the list; anything not on it is asked again, of the user.

## Set up

**0. The names** (they are part of the go-ahead list):
- the app's name and the bot's display name: `Claude Bot` unless the project chose another. Use Latin letters. Slack derives the bot's handle from the display name by keeping only `a-z`, `0-9`, `-`, `_` and `.`, and refuses the name when what is left is reserved; a name with no such letter leaves nothing, which is the likely reason a Korean name was refused once. The app name may be 35 characters, the display name 80;
- the bot name under which this PC keeps the token: `slack-bot-<repository name>`, lowercase letters, digits and hyphens. Two repositories never share one.

**1. The user signs in to Slack, in the browser the global rules name**, as in `references/sign-in.md` (Set up a repository's own sign-in connection), step 1. This is the only thing that is the user's, and it is needed during setup only.

**2. Create the app**, as in `references/sign-in.md` (Set up a repository's own sign-in connection), step 2. It comes out as "Demo App"; step 3 puts the real content in.

**3. Save the manifest** on the app's "App Manifest" page, and check that it took (name, bot user, bot scopes). The editor is a code editor (CodeMirror 5): set its content through the editor's own object, not by typing. "Save Changes" pressed with a plain `.click()` saved nothing and showed no error. Press it with the whole sequence of events, `pointerdown`, `mousedown`, `pointerup`, `mouseup`, `click`, in that order: the page then says "Changes saved". Reload the page and read the manifest to be sure.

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
```

The editor may show JSON: write the same content in the form it shows. What is left out on purpose:
- no user scope, no redirect URL and no `is_mcp_enabled`: nobody signs in to this app;
- no direct-message scope (`im:*`, `mpim:*`), no `users:read.email`, no `chat:write.public` (the bot posts only where it is a member), no `chat:write.customize` (one name, so it is always clear who wrote), no `groups:write` (private channels are managed by people);
- **no token rotation.** It cannot be turned off again, and the tool does not renew tokens.

**4. Install the app to the workspace.** The button is on the "Install App" page, or on "OAuth & Permissions": "Install to <workspace>" for a new app, "Reinstall to <workspace>" for one that is already installed. After a manifest with new scopes was saved, a banner says the scopes changed and asks for the reinstall. Slack's permission page (`<workspace>.slack.com/oauth`) holds no secret and may be read; in a Korean Slack its heading reads "Slack에 <앱 이름> 액세스 허용". Check there, before allowing:
- it names the project's workspace and this app;
- its address carries the scopes: the `scope` parameter must hold exactly the bot scopes of the go-ahead list, and `user_scope` nothing new (for an app that also has a sign-in, exactly its old user scopes). Anything more: stop and ask.

Then allow. This is the approval the go-ahead was given for. **When "허용" is pressed by a page script, the script must not wait for anything after the click**: the page navigates away, a script that awaits runs into the tool's 15-second limit, and it is then unknown whether the click went through. What worked: schedule the click with `setTimeout` inside the script and return at once, then wait with the browser's wait tool until the address is on `api.slack.com`, then go to another page. Whether the install took is told by `whoami` and `scopes` afterwards (step 6), never assumed. If Slack says the app needs approval, a workspace owner approves it in Slack; stop and say so. **The allow lands on the "Install App" page, which shows the token:** from here on, no snapshot, no screenshot, no text read.

**5. The token, through the relay.**
1. Start the relay in the background: `node "<skill dir>/scripts/secret-relay.mjs" --to bot-token --name <bot name>`. Its first line is `{"url":"http://127.0.0.1:<port>/<token>"}`.
2. On the page the install landed on ("Install App"; "OAuth & Permissions" works as well), run one script in the page that collects the values of all inputs and the texts of all leaf elements, keeps those of the shape `^xoxb-[A-Za-z0-9-]{20,}$`, and, when exactly one distinct value is left, posts it as the request body to that url (`fetch(url, { method: 'POST', body: value })`). It answers only `sent`, `not found` (none) or `blocked` (more than one, or the post failed). The value is never the script's answer and never part of the script's text.
3. Read the relay's second line: `{"delivered":true,"to":"bot-token","length":<n>}` is success. Anything else names why: `timeout`, `refused`, `not a bot-token`, `slack-bot failed`.
4. If it was not delivered, stop the relay if it still runs and use the by-hand way. Never look at the value to find out why.
5. Go to another page at once (the "App Manifest" page, or away from the app).

In both real runs the script found exactly one such value and the relay delivered it on the first try, answering only its length.

By hand: the user runs `node "<skill dir>/scripts/slack-bot.mjs" store --bot <bot name>` in a terminal of their own, copies the token on Slack's page, pastes it at the prompt (it is not shown) and presses Enter.

**6. Check whose token it is, and what it may do.** `whoami` must name the project's workspace. Its `user_id` is the bot's own id: what the bot posts carries it. `scopes` lists what the token was really granted: it must hold every scope of the go-ahead list. A scope beyond the list is named to the user.

**7. Put the bot in the project's channels.** `channels` lists what the bot sees and whether it is a member. `join` for each public channel of the project. Into a private channel a person invites it (in that channel: `/invite @<bot display name>`); name those channels to the user. Then one harmless read: `read --channel <id> --limit 1`.

**8. One formatting sample** (SKILL.md, Writing posts and rule 9): in a channel where nobody else is, or a test channel the bot creates and archives again, post a first line with a short list, bold, a link and a code span, look at how it shows, `edit` it once and look again, then `delete` it. What the real run showed is in SKILL.md (Writing posts); write into the project's Slack file only what differs from it.

**9. Record** in the project's Slack file: `Connection: bot, <bot name> (Slack app "<app name>")`, the channels with their ids, and the pointer line in CLAUDE.md (SKILL.md, Project rules). Then tidy the channels (SKILL.md), without being asked again.

The bot's picture is optional. It is set on the app's "Basic Information" page, which holds the app's other secrets: leave it to the user, or leave Slack's default.

**Who does what:**

| Step | Claude | The user |
|---|---|---|
| the go-ahead | shows the whole list | says yes, in this tab |
| 0 names | proposes them | |
| 1 Slack sign-in in the browser | opens the page | signs in |
| 2, 3 app and manifest | all of it | |
| 4 install | presses allow after checking the page | |
| 5 token | relay and page script | only in the by-hand way |
| 6 to 9 | all of it | invites the bot into private channels |

After that nobody signs in for Claude's Slack work: not to Slack's web app for editing posts, and not to a connection. The token is per PC.

## Another PC, and Paseo task tabs

The token is kept per PC and per user, not per folder. Every session on the PC can use the bot at once: other tabs, a git worktree, a `claude -p` run. Nothing has to be restarted. On another PC only steps 1 and 5 are done again; the page shows the same token as long as the app stays installed.

## Replacing the token

`forget` removes the token from this PC only; it stays valid at Slack. To make an old value worthless, remove the app from the workspace and install it again (Slack's help centre names this as the way to rotate a custom app's tokens), then step 5 on every PC, then `channels`: the bot may have to join its channels again. Do this when a token may have leaked, with the user's yes. **A reinstall that only adds scopes keeps the token**: seen in two workspaces (2026-12-10), `whoami` worked with the kept value afterwards and the bot was still a member of its channels, so no token is moved again after adding a scope. Slack's documentation does not say so either way: after any reinstall still run `whoami` and `scopes`, and repeat step 5 only if `whoami` fails.

## Taking the canvas scopes out again

For a project whose bot got `canvases:write` and `canvases:read` during the test of a status board (2026-12-10). The board is not part of this skill: creating a canvas is a paid feature, and the test workspaces had it only through a paid trial. The tool has no command for a canvas any more.

1. **The manifest.** On the app's "App Manifest" page take the two scopes out of `oauth_config.scopes.bot`, save with the full event sequence (Set up, step 3), reload and check. Done once in a real workspace (2026-12-10): the page said "Changes saved", no notice asked for a reinstall after a save that only removes scopes, and without a reinstall the token kept working (`whoami`, reading, posting, deleting, creating and archiving a channel) and the bot stayed in its channels.
2. **Taking a scope out of the manifest is not known to take it from the installed token, not even after a reinstall.** This holds for any scope removed from an installed app, not only these two.
   - Seen in two workspaces (2026-12-10): after the save, a canvas call on a deleted canvas was answered `canvas_not_found`, not `missing_scope`. One of them then reinstalled: the permission page's `scope` held exactly the reduced list, `user_scope` was empty, and the token did not change. Afterwards a canvas read on the deleted id and on a made-up id were still answered `canvas_not_found`. Either Slack keeps what was granted, or that method looks for the canvas before it looks at the scope: not known. The workspace's page for the app lists the reduced set, and says that it shows the configured defaults and that the installed permissions may differ.
   - Slack's documentation points the same way: "each installation can result in additive scopes", "It is not possible to downgrade an access token's scopes", and "There is no way to remove scopes from an existing token without revoking it entirely". It does not say in so many words what a reinstall with fewer scopes does to a bot's token.
   - **`scopes` tells what the token holds now.** Run it after the save, and again after a reinstall, instead of guessing from an error. (The command is newer than these runs: what it answers after a reinstall with fewer scopes has not been seen yet.)
   - **The documented way to be sure** is to remove the app from the workspace and install it again. That revokes the token and makes a new one: step 5 on every PC, and the bot joins its channels again (Replacing the token). **This is the user's decision.** Tell them what `scopes` shows, that the two scopes are used by no command, and ask whether to leave the token as it is or to replace it.
3. **Boards that were made.** A canvas the bot created in a channel stays there. It is deleted only after the user's go-ahead in that repository, naming each channel, in Slack's web app (the tool has no command for it; `references/web-app.md`, For every step). Done once, with the workspace owner's account, in a Korean Slack (2026-12-10): the channel's canvas tab, the "추가 옵션" button, "캔버스 삭제", a dialog that names the canvas, its author and its time, then "캔버스 삭제". Whether this still works once the trial has ended is not known: Slack's help centre lists deleting a canvas under paid plans.
4. **The project's Slack file:** take out the line about boards and canvas ids.

## When it goes wrong

| The tool answers | Cause and way out |
|---|---|
| `no token` | this PC keeps none under that bot name: step 5, or the wrong `--bot` (read the project's Slack file) |
| `invalid_auth`, `token_revoked`, `account_inactive` | the kept value is no longer valid: step 5; if the app was removed, step 4 first |
| `not_in_channel`, `channel_not_found` | the bot is not in that channel: `join` (public), or a person invites it (private) |
| `missing_scope` with `needed` | the manifest lacks that scope. Adding one is a change of what the bot may do: ask the user, add it to the manifest, install again (step 4; the token stays, Replacing the token), `whoami`, and `scopes` to see that it is there |
| `cant_update_message`, `cant_delete_message`, `message_not_found` | the post is not the bot's. Slack lets a bot change only its own posts; that is the intended limit |
| `edit_window_closed` | the workspace limits how long a post may be edited: a correction is a reply |
| `not_authorized` on `rename` | the bot did not create that channel: the web app (`references/web-app.md`), after a yes |
| `cant_archive_general` | the workspace's first channel cannot be archived |
| a test channel is still listed | a channel can be archived, not deleted, by the bot: an archived channel remains, out of the way. Say so in the report |
| `restricted_action` | a workspace setting keeps this for people: name it to the user |
| `ratelimited` | the tool already waited three times: slow down, about one post a second per channel |
| `not a bot token` at `store` | another value was taken from the page: step 5 again |
| `not kept` | the PC's store refused. On macOS the keychain may be locked; say so and stop |

## Move a connected project to the bot

For a repository that is connected by a sign-in (`references/sign-in.md`, Set up a repository's own sign-in connection). **The sign-in connection stops working at step 2**, when its parts leave the app, not at the end: from then on the bot does the reading and the writing. Say so in the go-ahead list. Why it is in this order: with the user scopes still in the app, the install asked the user again for the whole wide set of a sign-in (direct messages, e-mail addresses and more, 32 items), which is the opposite of what the bot is for.

**One go-ahead, from the user, in that repository's tab.** The list:
- the project's existing Slack app `<app name>` gets a bot user named `<bot display name>` and is installed to the workspace; Claude presses allow. What the bot may do, as in the list above;
- **the sign-in connection `<connection name>` ends with this**: the app loses what that sign-in needed, and the connection is removed from this PC. What goes with it: searching Slack;
- if the user wants to keep the sign-in instead, say plainly what that means: the install will then ask again for the sign-in's wide permissions on their account (direct messages, e-mail addresses and the rest), next to the bot's;
- the token is kept on this PC under `<bot name>`;
- the bot joins these channels: …;
- **Claude's earlier posts in those channels, made under the user's name, are re-created by the bot and the old ones deleted** (next section): how many threads, and that a thread with anyone else's post in it is left where it is;
- links to the old threads, in the repository and its issues, are changed to the new ones;
- anything the app already has that is not on the bot's list, each named, with what happens to it (step 1).

**The steps:**
1. **Read the app's manifest before the go-ahead**, on its "App Manifest" page, and find what is there beyond the sign-in's parts:
   - **An incoming webhook on this same app** (a bot user and the bot scope `incoming-webhook`, from an alert setup made before alerts had an app of their own). First find out whether the project's alerts still use this app's webhook: from the project's files (its Slack file, where its secrets are kept, the code that sends alerts), or by asking. **If they do, the scope stays.** If the alerts come from a separate app, name the scope in the go-ahead list, say that dropping it stops any webhook of this app, and drop it only with the user's yes.
   - **Any other bot scope that is not on the list above** is neither kept nor dropped silently: named in the go-ahead list with what dropping it would stop, and dropped only when the user agreed.
2. **Change the manifest in one save:** add `features.bot_user` and `oauth_config.scopes.bot` from the manifest above; and, unless the user keeps the sign-in, take out the user scopes, the optional user scopes and `redirect_urls`, and set `is_mcp_enabled` to false. Save with the full event sequence (Set up, step 3), reload and check. **The sign-in connection no longer works from here.**
3. **Steps 4 to 8 of Set up**: install, token, `whoami`, channels, sample. On Slack's permission page the check of the address is what protects the user: `scope` must hold exactly the approved bot scopes, and `user_scope` must be empty (or, when the user keeps the sign-in, exactly its old scopes). If the page asks for anything about the user ("나에 관한 콘텐츠와 정보", "내 작업 수행" in a Korean Slack) that the go-ahead list did not name, cancel, fix the manifest, and start the install again.
   - **With an incoming webhook that stays**, the permission page also asks for a channel for the webhook. Choose the project's alert channel **from the list; do not type its name**: typed with the browser's type tool, a Korean name got stray characters in front of it and Slack said the channel was not found. What worked: clear the field, open the list, press the list item with the full event sequence (Set up, step 3), and check the page's hidden `channel=<id>` field against that channel's id before allowing. A second webhook may come out of this. Whether the earlier webhook address keeps working after a reinstall is still not checked: say so, and have the project send one test alert afterwards.
4. **Move Claude's earlier posts** (next section).
5. **The project's Slack file:** the connection line becomes the bot's; the ids of re-created posts the file points at (a "handled up to here" mark, for example) are updated. A project that still had its Slack details in CLAUDE.md gets `SLACK.md` and the pointer line now (SKILL.md, Project rules). **Tell the coordinator to pull**: a main checkout that has not pulled this change still reads the old CLAUDE.md, which names a connection that is gone.
6. **Remove the connection from the PC**, unless the user keeps the sign-in: `claude mcp remove <connection name> -s local` in the repository's main checkout, on each PC that had it. `claude mcp get <connection name>` then answers "No MCP server named …".
   - **A session that was already running still lists the old connection's tools. They must not be used after the move** (SKILL.md, rule 13).
   - Whether the permission the user gave at the earlier sign-in ends with this is not known. Say so, and name the place where a person can look: Slack's app management page for that app.
7. **Report** in one table: what was set up, what was moved and left, what was retired, what is the user's to do.

From then on what Claude writes in that workspace is written by the bot only (SKILL.md, rule 13).

## Move Claude's earlier posts to the bot

Part of the move above, and never done without that go-ahead. A post cannot change its author, so each thread is written again by the bot and the old one deleted. It ran once in a real workspace (2026-12-10: 11 threads, 32 posts); what that run showed is in the steps.

**What is Claude's.** A post under the signed-in user's name that Claude sent through the project's Slack app. The bot's `read` and `thread` show it with `user` = that person's id and `app_id` = the project's app id (seen in the real run; a post that was edited in the web app keeps its `app_id`), and the web app shows "Sent using …" under it. Who put each reaction is in `reactions[].users`. With these two the split is mechanical. A post the user typed has no such mark and is a person's post. When the mark is missing or unclear, the post counts as a person's. System rows under the user's name are no posts at all and are not moved: joining a channel, a changed description, an archive notice, "added an integration". A search for the user's posts returns them too.

**The limits. They hold whatever else is asked:**
- **Never touch another person's post.** Not deleted, not edited, not copied under the bot's name.
- **A thread that holds anyone else's post is left where it is**: a reply or a topic post by another person, by the user's own hand, or by an app or a webhook. Moving it would lose their words or their place. The same holds when another person put a reaction on a post of the thread.
- **Posts by an app or a webhook are not Claude's** (SKILL.md, rule 12). They stay.
- **Nothing is deleted before its copy is verified.** Order for every thread: create, read back, compare, fix links, and only then delete.
- **The content does not change.** Every number, name, link and decision is carried over exactly. Only wording and shape may follow the current writing rules (SKILL.md, Default wording).
- **One thread first.** Move one, show the user the result, and go on with the rest after their yes.
- A run that stops halfway is never repeated blindly (SKILL.md, rule 8): read the channel and go on from what is there.

**The steps:**
1. **List.** For each of the project's channels, `read` it and `thread` every post that has replies. Make one table of threads: the topic post, who wrote each post and through what, reactions and who put them, attached files. Sort every thread into *moved* (every post in it is Claude's and no one else reacted) or *left*, with the reason. On the free plan only the last 90 days are there.
2. **Find the links.** Search the repository's files and its issues for addresses of the old threads (`…/archives/<channel id>/p<digits>`), and note each place.
3. **Re-create one thread, oldest thread first**, so the channel keeps its order:
   - read the old thread with `thread --channel <id> --ts <ts> --for-post true`: each message then carries `repost`, its text in the form `post` takes. What Slack gives back as `text` is not that form (bullets as "•", links in angle brackets, a bare address as a link labelled with itself, bold with one asterisk, `&amp;` and its like, an empty line after the title) and must not be posted as it is. A row marked `system: true` (a join notice) has no `repost` and is not moved;
   - the topic post with `post`, then its replies in their order with `--thread`, each from a text file (`--text-file`) that holds the `repost` text, reworded only as the limits allow;
   - the status marks the old posts carried, with `react`, on the same posts;
   - an attached file: `download` it, `upload` it with the post it belonged to, delete the local copy;
   - **no date line.** A re-created post carries no note of when the original was written, and no date is added to a reply for that purpose (user, 2026-12-10). A date that was part of the original text stays, like every other fact in it;
   - the topic post's first line takes the current title shape (SKILL.md, Thread title): the issue number first when the topic has an issue.
4. **Verify.** `thread` the new topic post and compare it with what was intended: the number of replies, their order, every number, name, link and decision, the marks, the files. Fix with `edit` what came out wrong.
5. **Fix the links** found in step 2 to the new thread's address (`<workspace address>/archives/<channel id>/p<the new ts without its dot>`). A re-created thread is a new thread: every old link to it is dead after step 6.
6. **Delete the old thread** in Slack's web app, in the browser the global rules name, by the steps in `references/web-app.md` (Delete a post; for many posts, A page script for many posts, which worked for deleting too): replies before the parent, and the confirmation dialog must show the post that was meant. The user is signed in there from the setup. Read the channel again with the bot: the old posts are gone, the new ones are there. Re-creating the next thread while these deletions ran caused no problem; the order within one thread (verify, then delete) is what must hold.
7. **Show the user that first thread**, old and new, and wait for a yes. Then the same six steps for each remaining thread, one thread at a time.
8. **The threads that were left.** Nothing is done to them. If the project's Slack file asks for it, the bot adds one closing reply saying that Claude writes as the bot from now on; otherwise not even that.
9. **Report** in one short table: the threads moved (channel, first line), the threads left and why, the links changed, and anything that could not be done.
