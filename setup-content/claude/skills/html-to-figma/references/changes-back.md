# What people changed in Figma: how it is read, and its limits

The steps are in `../SKILL.md`, "What people changed, into the code". The tool is `../scripts/figma_changes.py`; the script it sends to Figma is `../scripts/read-layers.js`, which only reads.

## How it works

- **Figma is compared with Figma.** The import differs a little from the app (replaced fonts, half pixels, boxes drawn another way), so the code is never compared with the canvas. Right after an upload the layers of its screens are read once: the snapshot. Later the page is read again, and what differs is a person's.
- **One call each.** The script goes through all layers of the followed screens inside Figma and compares each screen with a hash of its snapshot. Only screens that differ come back, packed. A page that holds more than one answer can take is read in parts; `answer` says so.
- **The answer is not retyped.** `answer` finds it, by a mark of its own, in the record this PC keeps of the session (Claude Code or Codex, the last two hours) and checks its length and checksum. Where there is no record, save what `use_figma` returned in a file and name the file.
- **The snapshot never moves.** What was picked or dropped is remembered in the change log, so it is not listed twice; a later change of the same thing is listed with the value the code has by then. What was neither picked nor dropped stays on the list.
- **What only follows from another change is left out**: a box that grew because its words did, neighbours that were pushed along, all that is inside an added or removed box.

## Its files, in the run folder

| File | In git | What it holds |
|---|---|---|
| `figma-was.json` | yes | the snapshot of each screen by its layer in Figma, packed, and the uploads that still wait for theirs (`waiting`) |
| `changes.jsonl`, `figma-link.yaml` | yes | the change log and its config, as the skill `link-figma-and-html` has them (its `references/formats.md`); `at` says which layer, screen and property a row is about |
| `changes.md`, `changes.json` | no | the last list: for the user, and for whoever changes the code |
| `now.json`, `ask.json`, `read.js`, `answers.json` | no | the last reading |

`changes.json` has for each number: `what` (the property), `old`, `new`, `places` (each with the screen's `key`, and a `path` of the names around the layer, which are the component names and labels of the code), `same` (on how many screens, and how often, the old value stands), and `code_changed_too`. For something added, `new` says what it is: its words, sizes, colours, what is in it, and `after`, its neighbour.

## What it sees

Words, colour, font, weight, size, line height, letter spacing, underline and alignment of a text; background, picture, corners, border, shadow, opacity, rotation, hidden or shown; direction, gap, padding and alignment of a row or column; width, height and place; the order in a row; added, removed, wrapped in a box, taken out of one; a whole screen added or removed.

## What it does not see

- What was changed before the snapshot. `answer` warns when the upload was more than an hour ago.
- New names of layers, which of two overlapping parts lies on top, prototype links, comments, constraints, and variables or styles bound to a value that stayed the same.
- What was drawn beside the screens: notes in a section, new frames elsewhere on the page. A frame put among the screens of a section is listed as a new screen.
- Who made a change: another session's edits are listed like a person's.

`check` measures the frozen screen in a browser. It cannot tell a moved part, a picture, a shadow, a font, a rotation or a new direction from the wanted one, nor a removed screen; it says `by eye` for these.

## What is taken from link-figma-and-html, and what is not

That skill keeps one document in step whose frames and HTML page people both write. From it come the change log with `todo`, `done` and `no`, `catchup` and `done`, the config, and the rule that nobody's side wins silently: a screen changed in both is said as such.

Not used are its snapshot (the words of the page's top frames and one hash for a frame's layout, where here each property of every layer is needed), its `read` and `edit` scripts for the same reason, and its switch of the leading side: here the code leads, and Figma's changes come in one by one, as the user picks them.

## Measured

On 2026-12-26 in a scratch file with invented screens (Figma's plugin 2.2.211, Windows):

| What | Calls | Answer, characters |
|---|---|---|
| snapshot of 50 screens, 5,594 layers | 1 | 27,992 |
| snapshot of 3 screens, with 4 pictures | 1 | 5,452 |
| reading 50 screens after 18 edits by hand-like steps | 1 | 7,452 |
| reading 87 screens, 11 of them edited or removed | 1 | 9,028 |

The script itself is 10,000 to 12,000 characters. Both pass through the conversation. In both rounds the picked changes were made in the invented app's code, `check` found them, and the edited screens did not go up again.

Other ways that were looked at:

- `window.figma` in the page of the open file answers and costs no call, but Figma describes it only for plugins (https://developers.figma.com/docs/plugins/debugging/), and its acceptable use policy (https://www.figma.com/legal/aup/, read 2026-12-26) forbids reaching Figma's content by program other than as Figma permits in writing, and evading its limits. It is not used.
- Figma's REST API (`GET /v1/files/:key`) with a token of the user's own is an official way without the conversation; a View or Collab seat has up to 20 such calls a month as well. Not tried.
