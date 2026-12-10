---
name: figma-to-html
description: Figma to HTML. Turns Figma frames into front-end code, plain HTML+CSS or TypeScript components, without guessing. Before converting it checks the Figma side (role layers named by a fixed scheme, click areas the size of their layer, picture names and alt text, text kept as text, tokens from Figma variables, auto layout on screens) and lists what to fix with a cropped picture of each. Fixed-size documents (decks, posters, pages with drawings) are placed element by element on a scaled stage by a converter; web and app screens take Figma's own export and are rewritten into the project's tokens and components. The designer draws the PC screen; phone and pad layouts are derived and shown at 390, 820 and 1440 px for review. After building it checks, in a real browser, for large or nested click areas, pictures without names or descriptions, duplicate ids, page weight, overflow, clipped text and small touch targets, and clicks every link. Use for 피그마를 HTML로, 피그마 코드로, 디자인 구현, 웹페이지로 만들어줘, 반응형, 피그마 변환 전 점검, Figma to HTML.
---

# Figma to HTML

The rules are in `references/rules.md`; a section number below points there. The tool is `scripts/figma_to_html.py` in this skill folder; its docstring lists every command and option. Run it as:

```
uv run --no-project --with pyyaml --with pillow --with jsonschema python -X utf8 "<skill dir>\scripts\figma_to_html.py" <cmd> --config <project yaml>
```

`measure` and `check` open a browser: add `--with playwright` (the package: a 43 MB download on Windows, about 120 MB in `uv`'s cache, fetched once). They drive the Chrome or Edge already on the PC, so no browser is downloaded; only on a PC with neither, Playwright's own is needed once: `uv run --no-project --with playwright python -m playwright install chromium --only-shell` (a 130 MB download; sizes measured 2026-12-10, Playwright 1.65).

`<skill dir>` is the folder holding this file. The tool never calls Figma: it writes the scripts and reads the saved answers, and the agent runs Figma's tools between the commands. Results go into the project's folders (`out`, `work`), never into the skill folder.

## What the project provides

A YAML config passed with `--config`, its path listed in the project's `SKILLS.md`. Copy `examples/config.yaml` and change what differs; every key is there with its default. It names the Figma file and page, each page with `kind: document | screen`, the output and working folders, the token prefix, accepted exceptions with reasons, and any changed default. When a value is missing, ask once and write it there. `kind` is never assumed: preflight proposes one and the user confirms (rules 4).

## Steps

1. **Read Figma.** `figma-js` writes `<work>/read_<page>.js`. Load `figma:figma-use`, run the file's text with `use_figma` on the project's file, and save the return, as it is, as `<work>/read_<page>.json`. For the cropped pictures also run `figma-js --shots <read.json>` and each `shots/shot_<frame>.js` it writes, saving each return as the `.json` beside it (or save a PNG of the frame there by hand). All of this only reads.
2. **Preflight.** `preflight --read <read.json> --shots <work>/shots` applies rules F1–F11 and writes the review page (`review.html`, `summary.md`, `result.json` in `<work>/reports/<run>/`). Open it for the user. A frame with an error (고칠 것) is not converted: the person fixes it in Figma, or the user accepts it by name and it goes into the config's `exceptions` with the reason. Then read Figma again.
3. **Convert**, by the page's kind.
   - **Document** (decks, posters, pages with drawings):
     1. Load `figma:figma-design-to-code`, call `get_design_context` on the frame, and save its answer (the code) to a file.
     2. `take <page> <file>` stores it and fetches its pictures at once (Figma's picture addresses expire).
     3. `convert --read <read.json>` writes the HTML, the pictures and `figma-map.json` into `out`, and prints what it could not convert. It refuses frames with a preflight error.
     4. Run the `media-to-web` skill on `<work>/originals` with `--out <out>/media`, then `convert` again: the page then uses the web versions.
     - A frame too heavy to export (the answer has no code): `figma-js --heavy-copy <frame id>`, run it (it adds a temporary copy to the Figma page), `get_design_context` on the copy, `take <page> <file> --copy <saved return>`; for each heavy layer `figma-js --svg <node id>`, run it, `heavy <page> <node id> <saved return>`; then `figma-js --heavy-drop` and run it in the same task, and check it answers `copiesLeft: 0`.
   - **Screen** (web and app screens): no converter; the agent adapts Figma's export, with these tools.
     1. `get_variable_defs` on the frame, saved to a file; `tokens <file>` writes `tokens.css` and `tokens.ts` with the project's prefix. What it prints as "not converted" (effects) is added by hand.
     2. Load `figma:figma-design-to-code`, then `get_design_context` and the Code Connect map. Rewrite the export into the project's components and tokens: flex or grid from the auto layout, no absolute positions, phone and pad by the patterns of rules 6.
     3. `map --read <read.json>` writes the screen's entries of `figma-map.json` and prints each role layer's element id, link address and description. Give every role layer's element that `id`, with `data-name` and `data-node-id`; links and alt text exactly as printed.
     4. `tokens <file> --scan <source folder>` lists colours and font sizes still hard-coded. Each is replaced by its token, or reported with a proposed token (rules 4).
     5. Media: export originals, run `media-to-web`, read its `manifest.json`.
     6. `measure` writes each element's box at the three widths into the map.
4. **Check.** `check` opens every page at 390, 820 and 1440 px and applies P1–P13 (rules 7), clicking every link and ten empty places. It writes a review page with the three widths side by side and a boxed picture per finding. Errors block publishing. Show the user the three widths for approval; put them on the canvas only when asked (the `html-to-figma` skill).

`preflight`, `convert` and `check` exit with 1 when something blocks, so a script can stop on them.

Try it without Figma: `example --out <folder> --run` copies the made-up project of `examples/` (a three-page deck, one screen, and a faulty page with planted faults) and takes it through every step above on saved files.

## Reading the results

Say in the user's language: how many frames or pages passed, the 고칠 것 and 확인 counts, the worst items with their layer names, and what the user must do in Figma. Name the checks that did not run (no frame pictures, no browser).

## With the other skills

| Skill | When |
|---|---|
| `link-figma-and-html` | the document lives in both media; it decides which side leads and calls this skill at its catch-up |
| `html-to-figma` | the derived layouts or a built screen go onto the canvas; it reads this build's `figma-map.json` (`references/figma-map.schema.json`) |
| `media-to-web` | every picture and video of the output |
| `ui-review` | a design review of the built screens; its MOB items match rules section 7 |

## Gotchas

- After a change in Figma, read again: an old read cannot know it. The converter takes roles, links and descriptions from the read, by node id.
- Figma's export writes `<a>` for any layer with a prototype connection and repeats annotations as attributes. The converter ignores both: only a `link:` layer that shows becomes a link.
- A picture smaller than twice its box is 확인, not 고칠 것; the web version cannot be sharper than the original.
- Annotations need a Figma plan that has them. Without it, set `alt.table` in the config (rules F6).
- `check` on a PC with neither Chrome nor Edge stops and names the one-time browser download above; say its size before starting it.
- Run against live Figma once (2026-12-10, a three-page test deck): the read, the frame picture, the SVG export, the temporary copy and its removal, the converter on Figma's real answer, and `check`. Not yet run live: a screen page (`get_variable_defs`, `map`, `measure` on a real screen), a deck with a truly heavy drawing, component instances, and a file on a plan without annotations.

## Never

- Guess a layer's role, a link's target or a picture's description. Report it instead.
- Add a click area apart from its layer (an overlay). A small target on a phone grows by its own padding (rules section 6).
- Convert a frame that has a preflight error, unless the exception is in the config.
- Leave a temporary copy in the Figma file, or change anything else in it.
- Write into the skill folder.
