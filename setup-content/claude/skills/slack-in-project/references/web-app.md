# Slack's web app: the steps the connection's tools cannot do

Read this only when a tidy-up, a deletion or one of the changes below is being done (SKILL.md, Keep it cheap). It adds the clicks; what may be done, and what is asked first, stays in SKILL.md.

One repository ran its whole tidy-up this way (2026-12-10: Paseo's browser, `app.slack.com`, signed in, macOS, a free workspace, Slack shown in Korean). The labels below are quoted from that Korean interface and differ with Slack's language. What to look for in any language is the `data-qa` attribute, the pattern of the aria-label, and the place of the control. Slack moves its pages: when a step is not where it is described, read the page and find it by its meaning.

## For every step

- **Stay with what the page shows** (rule 11): press, type and read like a person. No page script reads the session's token or cookies or calls Slack's Web API.
- **Look again before every confirmation.** After a deletion or any change of the list, element references from an older snapshot still resolve, but to fixed places on the screen, so they can point at a different post. Take a new snapshot, and read the confirmation dialog's own text: it must name the post or the channel that was meant, and nothing more. If it does not, cancel.
- **Check the result somewhere other than the sidebar.** The sidebar can keep showing a channel that was just archived. Channels: the connection's channel list with archived channels left out. Posts: read the channel again.
- A plain click sometimes does nothing here too: read the page after every step and make sure it happened.

## Find Claude's posts

Claude's posts are the signed-in user's posts. A search for `from:<the signed-in user>`, together with reading the project's channels, was enough to list them. Search lags by some seconds, so read the channel for the newest ones.

A test post sent by an app or a webhook (an alert channel's test alert) is not among them and is not Claude's to delete (rule 12): list it for the user.

## Delete a post

1. Hover the message's timestamp link with the browser's hover tool. Only a real hover brings up the message toolbar; mouseover events dispatched by a page script did not.
2. Press `[data-qa="more_message_actions"]`, then the menu item "메시지 삭제".
3. **Check:** the confirmation dialog shows the message. Its text must contain the expected post. Only then "삭제".
4. Take a new snapshot before the next one.

- In a thread, delete the replies before the parent.
- A file attached to a post goes away with the post (seen in the channel's "파일 및 링크" tab).
- Only the signed-in user's own posts. Never another person's, never an app's.

## Edit a post

Not checked: every post Claude had left was a test post and was deleted, so none was reworded. The same menu should offer it for the user's own posts. Try it on a post nobody depends on first, and say that it is the first try.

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
2. Type the person's name and choose their suggestion.
3. **Check:** the dialog lists only the people who were meant. Then "추가", and read the member list again.

- The dialog also suggests a system account ("Slack Security"). Never add it.
- The dialog offers "<workspace>의 모든 멤버 추가". Do not use it unless the user asked for everyone.
- Only people already in the workspace; inviting someone new stays the user's.
- "Who is in the workspace": the "디렉터리" page, "사용자" tab, was enough, and the general channel holds everyone.

## Rename a channel

Done in a real workspace through another browser tool, not in this run; the entry is in the channel details. **Check** that the dialog shows the old and the new name of this one channel before saving, and verify with the connection's channel list.

## Delete a leftover app

1. Open `https://api.slack.com/apps/<app id>/general`. It redirects to the app's settings.
2. **Check:** the app is the leftover one (its name, and "0 authed users" on the page). An app in use is left alone, or asked about first.
3. "Delete App", confirm in the dialog. The page ends on `/apps?deleted=1`.

That settings page holds the app's secrets: read only what the check needs, and take no screenshot of it (SKILL.md, The Client Secret never shows).
