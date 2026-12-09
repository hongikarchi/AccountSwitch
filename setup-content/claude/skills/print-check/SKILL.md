---
name: print-check
description: Print Check. Checks a document made in Figma before its PDF goes to a print shop and writes a review page that shows, per page, pass or what to fix, with a cropped picture of each problem. It reads the Figma page (a JS read run with the Figma MCP use_figma) and the PDF exported from it, and checks page size (A3 landscape by default, set per project), page count and order, each picture's real dpi in its box, text overflowing its box or cut off, text under a minimum size, empty picture places, faded or hidden layers, web-only marks left on the page, fonts not embedded and RGB colour. Project values (paper, dpi thresholds, which frames print, layer names, page limit) come from a YAML config. Use before printing or submitting a Figma document as PDF, or when asked for 인쇄 점검, 인쇄 전 검수, PDF 점검, 출력 전 확인, preflight.
---

# Print Check

A read-only check of a Figma document and its exported PDF before printing. It reports; it never changes Figma or the PDF.

The tool is `scripts/print_check.py` in this skill folder; its docstring lists the commands. Run it as:

```
uv run --no-project --with pyyaml --with pillow --with pymupdf python -X utf8 "<skill dir>\scripts\print_check.py" <cmd>
```

`<skill dir>` is the folder holding this file. Results go to the folder given with `--out`, in the project, never into the skill folder.

## What the project provides

A YAML config passed with `--config`. Copy `examples/config.yaml` into the project and change what differs; every key is optional and its comment gives the default. The keys:

| Key | What it sets | Default |
|---|---|---|
| `paper` | size name and orientation, or `width_mm` / `height_mm` | A3 landscape |
| `dpi.fix`, `dpi.check` | picture resolution limits on paper | 200, 300 |
| `min_text_pt` | smallest text size | 6 |
| `min_box_pt` | pictures smaller than this are not judged | 24 |
| `print_frames` | regex on top-level frame names that print | every frame |
| `not_counted`, `not_counted_label` | pages left out of the page count (cover, contents) | none |
| `page_limit` | counted page limit; `--limit` overrides | none |
| `title_layer`, `slot`, `web_marks`, `label_split` | layer names the read looks for | `title`, `slot`, prev/next/nav marks, ` · ` |
| `figma_files` | names for `--doc`, so the hint shows the file key | none |
| `out` | results folder relative to the config | none |

Without a config the defaults apply. Ask the user for the paper, which frames print and the page limit when the project has no config yet.

## Steps

1. If the project uses the `link-to-figma` skill, run its status first, so pictures newer on the server are placed before the check.
2. **Read Figma.** `figma-js "<page name>" --out <folder> --config <yaml>` writes `<folder>/read_<page>.js`. Load `figma:figma-use`, run the file's text with `use_figma` on the Figma file that holds the page, and save the return, as it is, as `<folder>/read_<page>.json`. A large page gives a large return; save it whole.
3. **The PDF.** One the user exported (in Figma: open the page, File > Export frames to PDF) or one made with the `figma-to-pdf` skill. Ask where it is.
4. **Check.** `check --figma <folder>/read_<page>.json --pdf <file.pdf> --out <folder> --config <yaml> --label <name>`. Either source alone also works: without the PDF there are no cropped pictures; without the Figma read there is no frame matching. Add `--limit N` only once the user has named the final set of pages.
5. **Report.** The run folder `<out>/<yymmdd_HHMM>_<label>/` holds `review.html`, `summary.md`, `result.json` and the crops. Open `review.html` for the user (serve the folder over http when the browser cannot open local files). Say in the user's language: pages passed, the 고칠 것 and 확인 counts, the worst items with their real numbers (dpi, pt), and what the user must do.

The check matches each PDF page to its frame by the frame's title text, else by order when the counts agree, and leaves out frames that do not print.

## Levels

| Level | When |
|---|---|
| 고칠 것 (fix) | picture under `dpi.fix` in its box; text overflowing its box or cut by a frame or page edge; empty `slot` place; web-only mark left on the page; page or frame not the paper size; font not embedded; PDF page order differs from the Figma order; counted pages over the limit |
| 확인 (check) | picture between `dpi.fix` and `dpi.check` (real dpi shown); text under `min_text_pt`; layer below full opacity; printing frame missing from the PDF |
| 참고 (info) | page count; hidden layers (they do not print); fonts all embedded; colour: Figma's PDF is RGB, so ask the print shop whether they convert or want CMYK |

## Gotchas

- `print_frames`, `min_text_pt`, `min_box_pt`, `title_layer`, `slot` and `web_marks` filter inside Figma. After changing them, run `figma-js` and the Figma read again; an old read cannot gain frames or items it never recorded.
- Regexes in the config run as JavaScript in Figma and as Python here: keep to syntax both share, write them in single quotes in YAML, and do not use inline flags. Web-mark patterns ignore case.
- A picture wholly under another picture drawn above it is not judged (layers run bottom to top).
- Figma trims text render bounds at a clipping frame, so the cut test uses the text's box too.
- Arrows and symbols in diagrams are content; only words matching `web_marks.texts` count as web marks.
- Small marks and icons under `min_box_pt` are not judged for resolution.
- When Figma writes text as outlines, the PDF has no readable text; text size and cuts then come from the Figma read only.
- The PDF side names fonts not embedded, but cannot say which page uses them.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Change Figma, the PDF or the project's files from this check. Fixes go through whatever the project uses to edit the document.
- Convert colour or claim a conversion was made.
- Call the page count over a limit before the user names the final set.
- Write results into the skill folder.
