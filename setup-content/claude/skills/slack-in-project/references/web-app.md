# Slack's web app: the steps the tools cannot do

In a project that uses the bot, the bot edits and deletes its own posts and manages its own channels by itself (SKILL.md, The project's bot). This file is then needed only for what is left: a channel the bot did not create, a leftover app, and the posts Claude made earlier under the user's name, which are deleted here when they are moved to the bot (`references/bot.md`).

Read this only when a tidy-up, a deletion or one of the changes below is being done (SKILL.md, Keep it cheap). Editing posts is one of them. It adds the clicks; what may be done, and what is asked first, stays in SKILL.md.

One repository ran its whole tidy-up this way (2026-12-10: Paseo's browser, `app.slack.com`, signed in, macOS, a workspace inside a paid trial, Slack shown in Korean). The labels below are quoted from that Korean interface and differ with Slack's language. What to look for in any language is the `data-qa` attribute, the pattern of the aria-label, and the place of the control. Slack moves its pages: when a step is not where it is described, read the page and find it by its meaning.

Another repository then edited 32 of its own posts in place this way (11 topic posts and 21 replies; 2026-12-10, Paseo's browser, signed in by the user): threads kept, nothing deleted or posted again, each post read back through the connection. Edit a post and the two sections after it are what that run learned.

## For every step

- **Stay with what the page shows** (rule 11): press, type and read like a person. No page script reads the session's token or cookies or calls Slack's Web API.
- **Look again before every confirmation.** After a deletion or any change of the list, an element reference from an older snapshot is no longer good. Paseo's browser refuses it (`browser_stale_ref`, seen 2026-12-10); in an earlier run such references still resolved, to fixed places on the screen, and so could point at a different post, and another browser tool may still do that. Either way: take a new snapshot each time, and read the confirmation dialog's own text: it must name the post or the channel that was meant, and nothing more. If it does not, cancel.
- **Check the result somewhere other than the sidebar.** The sidebar can keep showing a channel that was just archived. Channels: the connection's channel list with archived channels left out. Posts: read the channel again.
- **Never put a check and the action it guards into one batch.** Read the check's result first; only then send the key press or the confirming click, as a step of its own. A batch of "select, check, press Backspace" had its key press queued before the check answered "stop", and two characters were gone (put back at once and verified, 2026-12-10). This holds for every deletion and every confirmation here.
- **After typing Korean with the browser's type tool, read the field back and compare before going on.** The tool added stray characters twice (2026-12-10): in front of the text in a search field, and at the end of a line in an editor. Where a list item or an option can be picked instead of typed, pick it.
- **Pick a dialog by its text, not by being the only one.** A page can hold several `[role=dialog]` nodes at once (banners, notices): find the one whose text is the confirmation that was expected.
- A plain click sometimes does nothing here too: read the page after every step and make sure it happened.
- Paseo's page-script tool stops after 15 seconds. For anything longer, the script starts the work as a promise it does not wait for, writes the result into a variable on `window`, and a second short call reads that variable until it is there.
- A navigation discards every page script, variables included.

## Find Claude's posts

This is about posts made through a sign-in connection: they are the signed-in user's posts. (The bot's posts carry the bot's name and are never handled here.) The user also types posts of their own under the same name: a post Claude sent shows "Sent using …" under it, and only those are Claude's. A search for `from:<the signed-in user>`, together with reading the project's channels, was enough to list them. Search lags by some seconds, so read the channel for the newest ones.

A test post sent by an app or a webhook (an alert channel's test alert) is not among them and is not Claude's to delete (rule 12): list it for the user.

## The message toolbar

Deleting and editing start from the toolbar that shows over a message under the pointer. Two ways brought it up, each in one run:

1. Hover the message's timestamp link with the browser's hover tool. Try this first; it worked in two runs with Paseo's browser. A `mouseover` event alone, dispatched by a page script, did not bring the toolbar up.
2. Or dispatch the whole sequence on the message's row from a page script: `pointerover`, `mouseover`, `mousemove`. This worked in the run that edited many posts.
3. **A follow-on message grouped under the one before it has no timestamp link**, so there is nothing to hover by reference. What worked there: a page script that dispatches `pointerover`, `pointerenter`, `mouseover`, `mouseenter`, `pointermove` and `mousemove`, each with the real `clientX` and `clientY` of the element, on the row and on the elements inside it: `[data-qa="message_container"]`, `.c-message_kit__background` and `.c-message_kit__hover`. Dispatching on the row alone, without coordinates, did not work.

Either way, make sure `[data-qa="more_message_actions"]` is really inside that message's row before pressing anything. If it is not, use the other way.

## Delete a post

1. Bring up the message's toolbar (above).
2. Press `[data-qa="more_message_actions"]`, then the menu item `[data-qa="delete_message"]`, which reads "메시지 삭제..." (with the dots).
3. **Check:** the confirmation is `[role=dialog][aria-label="메시지 삭제"]` and shows the sender's name and the full text of the message. Both must be the expected ones. Only then "삭제". In a script, compare the dialog's text with the post's first line after taking all whitespace out of both: a list changes where the lines break.
4. Take a new snapshot before the next one.

- In a thread, delete the replies before the parent.
- A file attached to a post goes away with the post (seen in the channel's "파일 및 링크" tab).
- Only the signed-in user's own posts. Never another person's. An app's or a webhook's post only when the user asked for exactly that post to go (SKILL.md, rule 12): the bot cannot delete it, and here it worked with the user's own right (2026-12-10).

## Edit a post

What may be reworded, and what must stay as it is, is in SKILL.md (Rewording posts that are already there). Do one post first and look at how it shows before the rest.

1. Go to the thread's address with the browser's navigate tool, one navigation per thread. Changing the address from a page script (`history.pushState`) does not switch threads.
2. Find the post's row. A thread pane is a virtual list: with many replies the topic post is not in the page until it is scrolled to. Scroll the pane and look for the row again.
3. Bring up the message's toolbar (above), press `[data-qa="more_message_actions"]`, then `[data-qa="edit_message"]`.
4. The editor is `.ql-editor`. **Check:** it opened on the post that was meant and holds that post's old text. If not, cancel.
5. Select all of it and put the new text in with a paste event that carries the text as plain text (`text/plain`). Lists and bold come out differently here than through the send tool: see How text comes out, below.
6. Press "저장". The post then shows "(편집됨)".
7. **Check:** read the post back through the connection (`slack_read_thread`) and compare it with the intended text: every number, name, link and decision is still there. Fix a post that came out wrong before going on to the next.

- Only the signed-in user's own posts. Never another person's, never an app's.
- Nothing is deleted or posted again: the thread, its replies and its reactions stay where they are.

## A page script for many posts

This worked for editing 32 posts, and later for deleting 32 (the old posts of a project that moved to the bot, `references/bot.md`): the same loading and polling, with the delete steps above and their check of the dialog for every post.

Doing the steps above by single tool calls is slow for dozens of posts, and two things stand in the way of one longer script: it is gone after every navigation, and Slack's content security policy blocks `eval`. What worked:

- Serve the script from a small server on `localhost`. In the page, fetch it, wrap the text in a `Blob`, and load that through its `blob:` address as a script element. The page's `script-src` allows `blob:`, and fetching from `localhost` is allowed. Load it again after each navigation.
- Pass the new texts the same way and keep them in `sessionStorage`, so each call of the page-script tool stays short.
- Start the work without waiting for it and poll a `window` variable for the result (For every step: the 15 seconds).
- Stop the server and clear the stored texts when the run is done.

**This is page automation only** (rule 11). The script does what the steps above say: it moves the pointer, presses, pastes and reads what the page shows. It never reads the session's token or cookies and never calls Slack's Web API. That shorter route was refused by the permission classifier again in this run, and the refusal was not worked around: do not try another way in.

## How text comes out when it goes in through the editor

It differs from the connection's send tool (SKILL.md, Writing posts):

| Pasted text | Shows as |
|---|---|
| a line starting with `- ` | a real list item |
| a line starting with `1. ` | a numbered item |
| a first line (the title) followed directly by a list | the title, an empty line that appears by itself, then the list |
| a plain line after a list (a sub-heading) | glued onto the end of the list's last item |
| a `- ` line after a numbered list (`- 출처 …`) | correct, a list item of its own |
| `**…**` | the asterisks, literally: no bold |

- The glued sub-heading happened in two replies. The fix was to drop the sub-headings and open the items with a label instead (`현재: …`, `미정: …`).
- Bold was taken out of the edited posts.
- So a post that may be edited later is a first line and at most one list, with no bold: the shape rule in SKILL.md.

## Archive a channel

1. Open the channel and press the header button whose aria-label is "#<name>에 대한 채널 세부정보" (channel details).
2. The "설정" tab, then "모든 사용자를 위해 이 채널 보관".
3. **Check:** the dialog names this one channel. Then "채널 보관".
4. Verify with the connection's channel list, archived channels left out, not by the sidebar.

Before step 1, read the channel (SKILL.md, tidy step 7). The channels Slack makes with a new workspace carry Slack's own template descriptions and held only join notices; that is what "safely unused" looked like.

## Set a channel's description

1. Channel details (as above), the "정보" tab, the "편집" button in the "설명" row.
2. The field is a contenteditable element, not an input. Typing with the browser's type tool worked, and so did `document.execCommand('insertText', false, <text>)` run in the page with the field focused.
3. **Check:** the field holds exactly the intended line. Then "저장", and read the "정보" tab once more.

## Add a person to a channel

1. Channel details, the "멤버" tab, the "사용자 추가" entry. It is a list item, not a button.
2. Type the person's name, read the field back (For every step), and choose their suggestion.
3. **Check:** the dialog lists only the people who were meant. Then "추가", and read the member list again.

- The dialog also suggests a system account ("Slack Security"). Never add it.
- The dialog offers "<workspace>의 모든 멤버 추가". Do not use it unless the user asked for everyone.
- Only people already in the workspace; inviting someone new stays the user's.
- "Who is in the workspace": the "디렉터리" page, "사용자" tab, was enough, and the general channel holds everyone.

## Rename a channel

Done in a real workspace through another browser tool, not with Paseo's browser; the entry is in the channel details. **Check** that the dialog shows the old and the new name of this one channel before saving, and verify with the connection's channel list.

## Delete a leftover app

1. Open `https://api.slack.com/apps/<app id>/general`. It redirects to the app's settings.
2. **Check:** the app is the leftover one (its name, and "0 authed users" on the page). An app in use is left alone, or asked about first.
3. "Delete App", confirm in the dialog. The page ends on `/apps?deleted=1`.

That settings page holds the app's secrets: read only what the check needs, and take no screenshot of it (`references/sign-in.md`, The Client Secret never shows).
