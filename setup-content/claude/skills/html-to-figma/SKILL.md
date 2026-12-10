---
name: html-to-figma
description: HTML to Figma. Puts built screens (an HTML page, or an app's screens at phone, pad and PC widths) on the Figma canvas so people can look at them and edit them there, with layers named by the same role scheme Figma to HTML reads, so the way back needs no guessing. It freezes each page into one self-contained HTML document per width for Figma's own import, then names the frames, renames role layers from the build's figma-map.json, writes alt text as annotations and sets prototype links, and checks the result against a read-back with a review page. Plain captures go in as layers; screens of a project with a design system are rebuilt from its components and variables. Use for HTML을 피그마로, 만든 화면 피그마에 올려줘, 반응형 화면 피그마에 놓기, 코드에서 피그마로, HTML to Figma.
---

# HTML to Figma

Built screens go onto the Figma canvas at three widths, and their layers get the role names of `../figma-to-html/references/rules.md` (sections 2, 3 and 6), so a later Figma to HTML run reads them without guessing.

The tool is `scripts/html_to_figma.py` in this skill folder; its docstring lists the commands and their options. Run it as:

```
uv run --no-project --with beautifulsoup4 python -X utf8 "<skill dir>\scripts\html_to_figma.py" <cmd> --map <figma-map.json> --out <folder>
```

`<skill dir>` is the folder holding this file. `--out` is a folder in the project for this run; nothing is written into the skill folder. The tool never calls Figma: the agent runs Figma's tools between the commands, as the steps say.

**Run against live Figma on 2026-12-10**, the whole chain, on the example and on a harder page (Figma's plugin for Claude Code 2.2.211, a Pro plan, a Full seat). `references/figma-tools.md` holds what was measured there, what is still only stated by Figma, and what does not work. Read it before the first upload: the capture tool behaves in ways the steps below depend on.

## What the project provides

- The build's `figma-map.json` (rules section 8; its schema is `../figma-to-html/references/figma-map.schema.json`): per page its HTML file, its frames in Figma, and per role element the id, role, name, alt text, href and box at each width. How this tool reads it: `references/formats.md`.
- The Figma file (`figma.fileKey`) and the page the frames go on (`figma.page`, which must exist).
- The built pages: files beside the map, or a local server (`--base-url`).

A project lists this skill and the map's path in its `SKILLS.md`, as the other skills do. For a page that never came from Figma, the map has `frames` and `node` empty; the last step fills them.

## Steps

1. **Prepare.** `prepare --capture-script` writes `<out>/<page>@<width>.html`, one self-contained document per page and width (390, 820, 1440): style sheets and pictures inside, none of the page's scripts, media queries resolved for that width, the root pinned to the width, and Figma's capture script added. Every map element carries its role name as `aria-label` (a picture also as `alt`), the only thing of an element the capture writes into its layer's name. It stops on a map element whose id is not in the page.
   - A page that scripts build (the output of a TypeScript app): serve it, and add `--base-url <address> --browser` (and `--with playwright` to the `uv` line). The browser also measures each element's box.
   - A map with empty boxes: `--browser --fill-boxes` writes the measured boxes into it. Layers are found by their box, so a width with no boxes finds little.
   - Read what it prints: fonts, files on other hosts (not inlined), notes. A font the capturing PC lacks is replaced by the next one of the page's list, and a font Figma lacks is drawn in another font, so text boxes change and neighbours shift (`references/figma-tools.md`, Fonts).
2. **Put each document on the canvas** with `generate_figma_design` (the table below), into the map's Figma file:
   - Create a session on the file (`create_session`) and find the id of the map's page (`get_metadata` with no node lists the pages).
   - Serve the run folder on this PC, for example `python -m http.server 4175 --bind 127.0.0.1 --directory <out>`. The capture takes no `file://` address.
   - Per document: call `generate_figma_design` with the file key and `nodeId` set to the page's id, so the frame lands on that page (with no `nodeId` Figma makes a new page). Open the address its answer gives, `http://localhost:<port>/<page>@<width>.html#figmacapture=...`, in a browser; the window's width does not matter for a prepared document. Call the tool again with the `captureId` until it says completed. Its answer names the new frame (`node-id=14-2`): run `uploaded --page <page> --width <width> --node <id>`.
   - One document after another: two captures sent at the same moment land on top of each other.
   - Stop the server when the last document is in.
3. **Read.** `read-js` writes `<out>/read.js`. Load `figma:figma-use`, run the file's text with `use_figma`, and save the return, as it is, as `<out>/before.json`. A return with `next` set stopped at the size limit: run `read-js --from <next>`, run that file too, and keep every part.
4. **Name.** `name-js --read <out>/before.json` finds each map element's layer (by the role name its layer name carries, else by its words for text, else by its box) and writes `<out>/name.js` and `plan.json`. A text element's name goes to the one text layer inside the layer that carries it. It prints what it did not find; an element with two possible layers is never settled by a guess. Look at the canvas and settle it with `--pick <page>/<width>/<element id>=<layer id>`, then run `name-js` again.
   Run `name.js` with `use_figma` (several files: in order) and save each return. It moves the new frames onto the map's page if they are elsewhere, places them beside the page's existing frame or to the right of everything there, names them `page:<page>@<width>`, renames the role layers, writes alt text as the layer's annotation (`decorative` for an empty alt) and sets a prototype link from each `href` (another page of the map: navigate to its frame; anything else: open that link). It also makes plain the names the capture left that would read as roles (the wrappers it calls `<name>:margin`, and the layer that carried a text element's role name). A layer that was renamed since the read, or that already carries another annotation or link, is left as it is and listed.
5. **Read again.** Run `read.js` once more and save the return as `<out>/after.json`.
6. **Verify.** `verify --before <out>/before.json --after <out>/after.json` checks every element (layer found, name, box within 2 px, alt text, link), the frames (name, width, over nothing) and that nothing else on the page changed. It writes `<out>/verify/review.html` and `result.json`. Open the review page for the user and say, in the user's language, what matched and what is left to fix.
7. **Record.** After a passing verify, `record` writes the new frame ids and layer ids into the map's empty places.
8. **Preflight.** Run Figma to HTML's preflight on the new frames: that preflight, not this skill's verify, is the check of the rules (rules section 5). With the project's Figma to HTML config, `figma_to_html.py figma-js` writes its read script, which finds the frames by their `page:` names; run it with `use_figma`, save the return, and run `figma_to_html.py preflight --read <the saved return>` (`../figma-to-html/SKILL.md` has the commands). Report its findings with this skill's. On the example the six frames came through with nothing to fix; what it lists for a capture is in `references/figma-tools.md`, "After the capture".

Try it without Figma: `examples/site` is a made-up site with its map, and `examples/fixtures` holds what Figma returned for it on the live run; `scripts/tests` runs the whole chain on them.

## Which Figma tool

| Case | Tool |
|---|---|
| A built page to look at and edit, no design system needed | `generate_figma_design` on each prepared document, served on this PC (step 2) |
| Reviewing derived phone and pad layouts | the same, one document per width; `name.js` places them beside the PC frame |
| A state of a running app that a frozen page cannot show | `generate_figma_design` on the running page itself: the frame is as wide as the browser window, the fonts are the browser's, and no layer carries a role name unless the app sets `aria-label` so, so layers are found by words and box only |
| Screens that should use the project's components and variables | `figma:figma-generate-design` and `figma:figma-use`, then build with `use_figma`; pictures come in through `upload_assets` or the parallel capture that skill describes. Name the role layers `<role>:<name>` while building; steps 3 to 8 still apply |

`send_code_to_figma` is not used: it makes a runnable code layer, with no design layers to name. Figma's documentation also names `html_to_figma`, which takes a document instead of an address; the plugin measured here does not offer it. Where a client does offer it, it replaces the server and the browser of step 2, and the steps after it stay the same.

## Rules

- The frame carries the page's role: frames are named `page:<page>@phone`, `page:<page>@pad`, `page:<page>@pc` (rules section 2), and no layer inside a frame is named `page:`. A frame is `(derived)` when the page has a frame in Figma but none at that width, so nobody drew this layout (rules section 6); `uploaded --derived yes|no` overrules. A derived frame is a review copy and is not written to the map.
- Role layers are named `<role>:<name>` (rules section 2). A layer with no entry in the map is left alone.
- A picture layer's name is its file name, `img:<name>`; alt text goes into the layer's annotation (rules F5 and F6).
- New frames go beside the existing ones. Nothing a person made is moved, renamed or deleted; an empty page Figma made for the import is left for a person to remove.
- Inside the uploaded frames, a name the capture wrote around a role name (`List - list:hours:margin`, `Heading 1 - h1:title` on the layer around the text) is made plain (`List margin`, `Heading 1`), so only the layers of the map carry role names. A text layer named by words that read as a role prefix (`https://example.org`) gets a space after its colon, because the preflight refuses a prefix it does not know. Nothing else without an entry in the map is renamed.
- Two map elements with one box (a wrapper and its only child) are one layer after the capture. The layer goes to the element whose name it carries; the other is reported as not found. Give it a null box at that width, or leave it out of the map.
- Which side leads and the change log belong to `link-figma-and-html`; this skill keeps no state apart from the run folder and the map.

## Never

- Guess which layer is an element. Report it and let a person pick.
- Change a layer outside the frames recorded with `uploaded`.
- Open or change a Figma file other than the one the map names.
- Write into the skill folder.
