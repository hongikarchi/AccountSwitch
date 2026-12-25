---
name: html-to-figma
description: Puts an app's screens on the Figma canvas and brings people's edits back. Triggers - 화면 피그마에 올려줘, 피그마에서 고친 거 코드에 반영해줘, HTML을 피그마로, 앱 화면 전부 피그마로, 바뀐 화면만 다시 올려줘, 피그마에서 뭐 바꿨는지 봐줘. One command freezes every screen of an app or a folder of HTML pages as the browser draws it and uploads them by area as editable layers, later only what changed; no AI redraws anything. What people then change there comes back as a list to pick from. Relinking uploaded pictures is link-to-figma, a two-way sync of one document is link-figma-and-html.
---

# HTML to Figma

An app's screens go onto the Figma canvas as the browser draws them: texts stay texts with the browser's line ends, boxes stay boxes. No AI reads or draws a screen, so fifty screens cost as little of the conversation as one. What people change there afterwards comes back as a list, and the user picks what goes into the code. The tools are `scripts/screens_to_figma.py` (up) and `scripts/figma_changes.py` (back) in this skill folder; their docstrings say what each command and option does.

```
uv run --no-project --with playwright python -X utf8 "<skill dir>/scripts/screens_to_figma.py" freeze <list.json | folder> --out <folder>
uv run --no-project --with playwright python -X utf8 "<skill dir>/scripts/screens_to_figma.py" capture <folder> <capture ID>
uv run --no-project --with playwright --with pyyaml python -X utf8 "<skill dir>/scripts/figma_changes.py" <read | answer | take | check> <folder>
```

It needs `uv`, an installed Edge or Chrome, and Figma's MCP tools `generate_figma_design` and `use_figma`. What was measured of Figma's side, and when, is in `references/figma-tools.md`.

## What the project provides

- **The screens**: a list, `[{"name", "url", "section": "area/section", "width"}]`, of addresses the app answers while its own server runs, or a folder of HTML pages, `<area>/<section>/<name>.html`. Every state that is to be seen in Figma (a dialog, an empty list, an error) needs an address of its own. Write the list from the app's routes once and keep it in the project. `examples/app` is an invented app with its list, `examples/cases` a folder.
- **A sign-in**, when the screens are behind one: `--state`, a file with the browser's state (Playwright's `storage_state`) of a test account with invented data. It holds a sign-in, so it stays out of git.
- **The run folder** (`--out`), one for each page in Figma. Its `sent.json` says what Figma has: without it every screen goes up again. `figma-was.json` is what people's changes are told by. Keep these two, `fonts.json`, `changes.jsonl` and `figma-link.yaml` in git; the rest is written anew and stays out. `_fonts` keeps the font service's first answers, and `_pictures` each part that goes up as a picture as it was first taken, so that a screen nobody touched does not change: leave both there, and remove `_fonts` only when a font no longer loads.
- **The Figma file and its page.** One service has one Figma account of its own, and nothing goes through another company's account. The service's project folder has its own entry of Figma's MCP server (Claude Code: `claude mcp add --scope local --transport http <name> https://mcp.figma.com/mcp`), and the user signs in there once with the service's account. Before the first upload, `whoami` says which account it is; never write its address into a file.

## Steps

1. **Freeze.** Run `freeze`. It writes one document per area and a plan, and prints what to know. Settle these before the upload:
   - `FAILED`: the screen did not open. Mend its address or the app and freeze again.
   - `FONT ... DID NOT LOAD`: another font was drawn, so widths and line ends are not the app's. Make it load and freeze again.
   - `NOTE`: a part that Figma will show in another way, or `elements stand elsewhere`: look at that screen first in step 4. Add `--shots` to keep the browser's picture of every screen for it.
   - `FONT ... becomes ... in Figma`: section Fonts. This never stops the run.
2. **Get one capture ID.** `create_session` with the file's key, then `generate_figma_design` with `fileKey`, `sessionId` and `nodeId` set to the page's id (`0:1` is the first page of a new file; another page's id is in its address as `node-id`). Take only the ID from its answer: do not add the script it shows to the app, and open nothing.
3. **Capture.** Run `capture <folder> <ID>`. It opens the documents in a hidden browser with Figma's own capture script and sends one after the other; each answer brings the next ID, so one is enough for all areas. Never run two at once on one page: they land on top of each other. While it sends, a document can reach nothing but its own files and Figma. A run that stopped goes on where it was, with a new ID.
   - **No answer** to an upload does not mean that it failed: Figma goes on with a large document. The command then stops and names the ID. Call `generate_figma_design` with that `captureId`: when it says that the design was added, run `capture` again with a new ID and `--last arrived`, else with `--last lost`. Sending it again unasked would put the area there twice.
4. **Take the snapshot, before the user hears that the screens are there.** What someone changes before it cannot be told apart later. `read <folder>` writes `read.js`; give its text as it is to `use_figma` (load the skill `figma-use` first), then run `answer <folder>`. This is one counted call for the whole upload (Limits), and it also brings pictures of the first area and of up to four of its screens: compare them with the browser's in `<folder>/shots` (named by the screen's key in `sent.json`). On another page than the first: `read --page <page id>`.
5. **Give the user the address.** `capture` prints the ID each area was sent with; `generate_figma_design` with that `captureId` gives the address of the area's frame. Say what the run printed (screens sent, replaced fonts, lines that leave their box, notes), and that the screens can now be edited there and the changes brought into the code.

**The next time**, run the same steps. Only what changed goes up: a new area as a document of its own, a changed or added screen of an area that is there in a document `바뀐 화면 <date>` beside the others. Nothing that is in Figma is changed or removed, because people edit there; `freeze` names the screens that are in Figma but no longer in the list, and the user removes what is old. The comparison looks at what the app draws, not at this skill: a newer version of the skill or another `--font` sends nothing again. Freeze on the same computer each time: another one's fonts can move texts, and that counts as a change (not tried).

## What people changed, into the code

Only what was changed in Figma since the snapshot, and only what the user picks. It reads in Figma and changes nothing there. How it works, what it sees and what it does not: `references/changes-back.md`.

1. **Freeze** as above, so that the list can say where the code changed in the meantime too. Do not upload yet.
2. **Read.** `read <folder>`, `read.js` through `use_figma`, `answer <folder>`: one counted call for the page, however many screens. It prints the list in Korean: screen, what, before, after, and where else the old value stands.
3. **Show the list as it is and ask which numbers go into the code.** For a picked row whose old value stands in more places, look in the code first: when it is a shared token or a part of a shared component, say so and ask, "이 색은 화면 n개에서 함께 씁니다. 모두 바꿀까요, 여기만 바꿀까요?" For a row marked `코드도 그사이 바뀜` ask which side is right.
4. **`take <folder> 1,3-5 --everywhere 2 --drop 6`** writes the picks into the change log. Dropped rows are not listed again; the others stay on the list.
5. **Change the code**, picked rows only. `changes.json` has what leads to the place: the component or label names around the layer (`path`), its words, the old value and the new one. "Only here" on a shared value means an exception at that place, not a new value for the token.
6. **`freeze`, then `check <folder>`.** It looks in the frozen screens whether each change is there and marks it done. `NOT THERE`: the code is not right yet. `by eye`: compare the browser's picture (`freeze ... --shots`) with the list, then `check --seen <line numbers>`. A screen whose picks are all there counts as the one in Figma and does not go up again beside the edited one; one with other changes in the code as well goes up again, with both in it.
7. **`freeze` again and `capture`** only when screens are left to upload, such as those that a change made everywhere reached. Then steps 4 and 5 of the upload.

## What arrives

A frame per area, named after it; in it a frame per section, and in that a frame per screen, in rows of ten. They are plain frames, not Figma's sections. Layers carry the name of the component or the label they have in code. Every screen is as wide and as high as in the browser, and with the app's own font its texts stand within a pixel of their place there, also at the foot of a long page.

Fields are boxes with their words, so that the words can be edited; switches, sliders, progress bars and the like are drawn as boxes or pictures. No component, style, variable or prototype link is made.

## Fonts

- Figma draws with the fonts the account has. When it has the app's font, that one is used. Else the command takes the nearest one Figma has by width, keeps the browser's line ends, and says which font became which and how many lines leave their box. Say this to the user in one line and go on.
- `--font "App Font=Noto Sans KR"` chooses the replacement instead.
- For an exact match the user may upload the font to the account: Figma, Settings, Account, "Your uploaded fonts", "Upload fonts" (TTF or OTF, not the web's WOFF). Offer it once and do not wait for it. Only the user does this, never you: Figma asks the person to confirm the right to upload that font. Then freeze with `--font "App Font=App Font"`. What Figma says about it and what is not known is in `references/figma-tools.md`, "Fonts".

## Limits

- **Calls.** A free account (and a View or Collab seat) has up to 20 calls of Figma's tools a month. `generate_figma_design`, `create_new_file` and `whoami` do not count; `get_screenshot`, `use_figma`, `html_to_figma` and every tool that reads the file do. So an upload costs one call, for its snapshot, and so does each reading of people's changes; ask for one when the user is done editing, not in between. Figma may change this: `references/figma-tools.md`, "What counts". Never read through `window.figma` in the open page instead: it costs no call, but it is no documented way outside plugins and Figma's rules forbid it.
- **Size.** Figma takes 50 MB at most in one document. The command cuts an area at 20 MB or 14,000 layers and names the parts `(1/2)`, `(2/2)`.
- **Without `generate_figma_design`** (it is refused, or the session has no such tool) there is one other way that costs no calls: a small plugin of the project's own, imported in Figma's desktop app as a development plugin, that reads the frozen documents from this PC.
  It is not built; ask the user first (https://help.figma.com/hc/en-us/articles/360042786733, https://developers.figma.com/docs/plugins/manifest/).

## Layers with role names

A project with a `figma-map.json` whose layers must carry the map's role names, alt texts and prototype links, for a later `figma-to-html` run: `references/role-layers.md`. It needs many calls of `use_figma`.

## Never

- Redraw a screen by hand or with `use_figma` because something looks off. Mend the app or the freeze, and say what stays different.
- Print or save the `claimUrl` of a capture's answer: it opens the file to whoever has it.
- Sign in, invite anyone, or change a plan, a seat or sharing in Figma: these are the user's.
- Change or remove what is in Figma already, or open a file other than the project's. An old value that is left there is the user's to change.
- Bring a change into the code that the user did not pick.
- Write into the skill folder.
