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

**Not yet run against live Figma.** The two Figma scripts pass against a stand-in for the plugin API, not against a real file. What Figma's tools take is from Figma's documentation, and how they behave on a real page is not measured: `references/figma-tools.md` lists both, and what to look at on the first live run. Say so in the result until that list is settled.

## What the project provides

- The build's `figma-map.json` (rules section 8; its schema is `../figma-to-html/references/figma-map.schema.json`): per page its HTML file, its frames in Figma, and per role element the id, role, name, alt text, href and box at each width. How this tool reads it: `references/formats.md`.
- The Figma file (`figma.fileKey`) and the page the frames go on (`figma.page`, which must exist).
- The built pages: files beside the map, or a local server (`--base-url`).

A project lists this skill and the map's path in its `SKILLS.md`, as the other skills do. For a page that never came from Figma, the map has `frames` and `node` empty; the last step fills them.

## Steps

1. **Prepare.** `prepare` writes `<out>/<page>@<width>.html`, one self-contained document per page and width (390, 820, 1440): style sheets and pictures inside, no scripts, media queries resolved for that width. It stops on a map element whose id is not in the page.
   - A page that scripts build (the output of a TypeScript app): serve it, and add `--base-url <address> --browser` (and `--with playwright` to the `uv` line). The browser also measures each element's box.
   - A map with empty boxes: `--browser --fill-boxes` writes the measured boxes into it. Layers are found by their box, so a width with no boxes finds little.
   - Read what it prints: fonts (Figma has only the fonts of the Figma account), files on other hosts (not inlined), notes.
2. **Put each document on the canvas** with the Figma tool of the table below, into the map's Figma file. After each, note the id of the frame Figma made and run `uploaded --page <page> --width <width> --node <id>`.
3. **Read.** `read-js` writes `<out>/read.js`. Load `figma:figma-use`, run the file's text with `use_figma`, and save the return, as it is, as `<out>/before.json`. A return with `next` set stopped at the size limit: run `read-js --from <next>`, run that file too, and keep every part.
4. **Name.** `name-js --read <out>/before.json` finds each map element's layer (by a name that carries its id, by its words for text, by its box) and writes `<out>/name.js` and `plan.json`. It prints what it did not find; an element with two possible layers is never settled by a guess. Look at the canvas and settle it with `--pick <page>/<width>/<element id>=<layer id>`, then run `name-js` again.
   Run `name.js` with `use_figma` (several files: in order) and save each return. It moves the new frames onto the map's page, places them beside the page's existing frame or to the right of everything there, names them, renames the role layers, writes alt text as the layer's annotation (`decorative` for an empty alt) and sets a prototype link from each `href` (another page of the map: navigate to its frame; anything else: open that link). A layer that was renamed since the read, or that already carries another annotation or link, is left as it is and listed.
5. **Read again.** Run `read.js` once more and save the return as `<out>/after.json`.
6. **Verify.** `verify --before <out>/before.json --after <out>/after.json` checks every element (layer found, name, box within 2 px, alt text, link), the frames (name, width, over nothing) and that nothing else on the page changed. It writes `<out>/verify/review.html` and `result.json`. Open the review page for the user and say, in the user's language, what matched and what is left to fix.
7. **Record.** After a passing verify, `record` writes the new frame ids and layer ids into the map's empty places. Then run Figma to HTML's preflight on the new frames: that preflight, not this skill's verify, is the check of the rules (rules section 5).

Try it without Figma: `examples/site` is a made-up page with its map, and `examples/fixtures` holds saved reads; `scripts/tests` runs the whole chain on them.

## Which Figma tool

| Case | Tool |
|---|---|
| A built page to look at and edit, no design system needed | `html_to_figma` on each prepared document |
| Reviewing derived phone and pad layouts | the same, one document per width; `name.js` places them beside the PC frame |
| A state of a running app that a frozen page cannot show | `figma:figma-generate-design`, then `generate_figma_design`; it captures the live page, so the width is the browser's, not the document's |
| Screens that should use the project's components and variables | `figma:figma-generate-design` and `figma:figma-use`, then build with `use_figma`; pictures come in through `upload_assets` or the parallel capture that skill describes. Name the role layers `<role>:<name>` while building; steps 3 to 7 still apply |

`send_code_to_figma` is not used: it makes a runnable code layer, with no design layers to name.

## Rules

- Frames are named `<page>@phone`, `<page>@pad`, `<page>@pc`. A frame is `(derived)` when the page has a frame in Figma but none at that width, so nobody drew this layout (rules section 6); `uploaded --derived yes|no` overrules. A derived frame is a review copy and is not written to the map.
- Role layers are named `<role>:<name>` (rules section 2). A layer with no entry in the map is left alone.
- A picture layer's name is its file name, `img:<name>`; alt text goes into the layer's annotation (rules F5 and F6).
- New frames go beside the existing ones. Nothing a person made is moved, renamed or deleted; an empty page Figma made for the import is left for a person to remove.
- Which side leads and the change log belong to `link-figma-and-html`; this skill keeps no state apart from the run folder and the map.

## Never

- Guess which layer is an element. Report it and let a person pick.
- Change a layer outside the frames recorded with `uploaded`.
- Open or change a Figma file other than the one the map names.
- Write into the skill folder.
