---
name: dwg-to-figma
description: DWG to Figma. Puts a CAD team's drawings into the drawing boxes of a Figma document without opening a CAD program. The team gives one merged DWG (model space, mm) with a named frame per drawing; this converts it to DXF with Rhino 8 headless, plots each table row's drawing from its frame at the row's scale with the firm's ctb into a vector PDF, turns it into SVG, uploads it and replaces only the drawing inside the page's box at 1:1, with the page's own building bright and everything else faint. Covers the update run when a newer CAD file comes, the project's table of drawing boxes, the ctb set per scale, faint white lines on dark pages, dashed lines, room names by hand and what to ask of the CAD team. Use for CAD 도면 업데이트, 캐드 반영, 도면 새로 왔어, DWG 넣어줘, 취합 파일, ctb, 선 굵기, 도면 축척 바꿔, 조경 선 흐리게, 배경 선, or any request to put CAD drawings into Figma pages.
---

# DWG to Figma

The path is DWG, then DXF (Rhino 8 headless), then a vector PDF per drawing box (ezdxf with the firm's ctb), then SVG,
then Figma. No CAD program is opened.

## Requirements

- Rhino 8 for the DWG to DXF step, or a DXF given directly.
- `uv` (it fetches Python and the packages).
- The Figma MCP tools `use_figma`, `upload_assets` and `get_screenshot`. Load the `figma:figma-use` skill before any `use_figma` call.

Every command runs as (S is this skill's folder):

`uv run --no-project --with ezdxf --with pymupdf --with pillow --with pyyaml --with numpy python -X utf8 "S\scripts\dwg_to_figma.py" <command> ... --table <table.yaml>`

The script's docstring lists the commands (`frames`, `plot`, `fit`, `post`, `placejs`, `figmajs`). Run outputs go to
`--out <dir>` or the table's `work_dir`; nothing is written into the skill folder.

## What the team gives, and what is ours

The team gives one DWG in the form of `references/cad-team-form.md`: model space at real size, one frame per drawing
on `PLOT_BOX`, its name beside the frame on `PLOT_NAME`, frames and buildings never moved once set, one terrain.
Ask for that form once at the start.

Ours, added in Figma and never asked of the team: room names (`references/room-names.md`), labels, leaders, number
marks, north arrow, scale bar, and the look of each page.

## What the project provides

- The table, one row per drawing box (start from `examples/table.yaml`). It holds the Figma file key and page ids,
  the frame and name layers, layers never plotted, styles, pens and every box.
- The ctb set, one file per scale, derived from the firm's ctb with `scripts/ctb_scale.py` (see
  `references/pens-per-scale.md`). The table's `ctb` key names where it is. Without a ctb file the row plots with
  fallback pens and says so.
- A local copy of each DWG. Work on the copy, never on a shared drive.

## The update run, in order

1. **Copy the file** into a new local folder of the project.
2. **Check the frames.** `frames <file>` lists the named frames and the names the table asks for that the file lacks.
3. **Plot.** `plot <file> --run <YYMMDD_x>` writes per row a PDF at the box's size and an SVG for Figma (a 300 dpi PNG
   where the SVG passes Figma's limits), `drawings.pdf` (every drawing, one a page) and `manifest.json`. A row whose
   drawing is the same as in the previous run is marked unchanged. A partial plot (`--only <page|key> ...`) rewrites
   the run's manifest with those rows alone, so give it a run name of its own.
4. **Read the messages.** A missing frame name stops that row and the others go on; `outside_frame` says how much of
   a box lies past its frame. Tell the user which rows did not plot and why.
5. **Look before placing.** Open two or three PDFs as pictures. Stop if a drawing is turned, empty, a dark mass, or
   the terrain outweighs the walls. Fix the row in the table, not the code.
6. **Upload.** `post <run> count [--all] [--only ...]` prints how many files go up. Call `upload_assets` with that
   count and `currentPageId` set to the page you will place on. Then `post <run> <url> [<url> ...] [--all] [--only ...]`
   with the URLs in order and BEFORE the flags. Each file lands as a layer `_cad_<key>`.
7. **Place.** `placejs <run>` writes `<run>/place.js` for the copies on `figma.test_page` (frames named
   `<clone_prefix>NN ...`); `placejs <run> --target body` for the real pages (each row's `page_frame`). Run the file
   with `use_figma` as it is. In each box it deletes the layers named in `replace` and any earlier `cad_plot_*`, and
   puts the plot in at 1:1 as `cad_plot_<key>`. Place into the real pages only on the user's word for that run.
8. **Dark pages and dashes.** `figmajs faint <frame ids>` and `figmajs dash <frame ids>` write `faint.js` and `dash.js`.
   Run each with `use_figma`, one heavy page per call, again until every frame returns `left: 0`.
9. **Check by screenshot.** `get_screenshot` of every page touched: the plot fills its box, north is up, nothing is
   clipped, the building is where it was.
10. **Report** which pages changed, where labels no longer point at their rooms, and what the CAD lacks.

## The table's keys

Top level: `work_dir`, `defaults_from`, `ctb` (`dir` and one pattern per rule with `{scale}`), `rhino_system`,
`figma` (`file_key`, `page`, `test_page`, `clone_prefix`), `frames` (`box_layer`, `name_layer`, `name_from_text`),
`level_blocks`, `defaults`, `styles`, `faint_white`, `dashed_figma`, `rows`.

A row: `key`, `page`, `page_frame`, `box` (`id`, `name`, `x`, `y`, `w`, `h` in pt), `replace`, `source` (`cad`, else
skipped), `cad_frame` (the frame's name, never its index, or `"(extents)"`), `anchor_mm` (the box centre in CAD mm
from the frame's lower-left corner), `scale`, `ctb`, `ink` (`black` or `white`), `rotate` (90: CAD +x up).
Treatment, in a row or in `defaults`: `layers_off`, `layers_on`, `landscape`, `treat`, `fade`, `focus`, `focus_also`,
`focus_within`, `focus_never_layers`, `focus_never_blocks`, `focus_layers_off`, `style`, `style_focus`, `style_pen`,
`hatch_style`, `dashed`, `blocks_off`, `blocks_off_exact`, `piece_layers_off`, `layers_only`, `drop_within`,
`solid_fills`, `contours` with `terrain_blocks` / `terrain_layers` / `terrain_keep_layers`, `clip_frame`, `turn_deg`.
The example table explains each.

- The plotted paper is exactly the box. An anchor is the same in every level frame, so a later file lands in place.
- To change a scale, edit `scale` (and the box in Figma if the drawing no longer fits); the ctb follows the scale.
- A new box: add the row, set the anchor by overlay on the present drawing (`fit` only suggests), plot with `--only`.
- When a box is moved or resized in Figma, read it again and update `box`; the anchor stays.

## Bright and faint

Everything the team drew goes on the page. A page reads by tone, not by leaving lines out: the page's own building
(`focus`, `focus_also`) bright, the rest faint, planting and hatches faintest. Do not drop a layer to make a page
cleaner; say what looks wrong and let the user decide. On dark pages the faint greys become white lines with opacity
(`figmajs faint`, values in `references/pens-per-scale.md`). Problems and fixes: `references/troubleshooting.md`.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Launch, touch or send anything to ZWCAD or AutoCAD, or install programs.
- Write, rename, move or delete on a shared drive; work on local copies.
- Copy a ctb, DWG, DXF, PDF or SVG into the skill folder, or commit them to git.
- Put caution, status or basis text on a page; findings go to chat.
- Place into the real pages without the user's word for that run, or change anything on a page besides the drawing
  inside its box.
- Leave replaced plot layers hidden in Figma; delete them.
