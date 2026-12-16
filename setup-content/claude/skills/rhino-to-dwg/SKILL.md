---
name: rhino-to-dwg
description: Writes a project's Rhino drawing set as office DWG files. Use to hand over CAD. Triggers - CAD로 변환해줘, DWG로 내보내기, 캐드 파일로 줘, 계획도면 DWG, xref로 나눠줘. One main file with every sheet and an xref folder of X files, on the office's own layers, styles, blocks and CTB, with attributes, leader objects and editable text, then read back and counted. Reading a DWG into Figma is dwg-to-figma; changing an open drawing is app-control; SketchUp is rhino-to-sketchup.
---

# Rhino to DWG

The project's drawing scripts cut the models and say what each sheet draws. This skill writes that as AutoCAD 2013 files in model space, 1 unit = 1 mm, on the office's standard:

```
<new folder>/
  계획도면(<yymmdd>).dwg     every sheet: the office's frame, the X file under it cut to the sheet, the key map
  README.txt                what is in the files, in Korean
  xref/x-plan.dwg, x-elev.dwg, x-section.dwg, x-detail.dwg     the drawings, without a frame
```

The main file attaches the X files by relative paths, so the folder goes out whole. The file names come from the office's records; an X file the project has no drawing for is left out.

| File                                        | What                                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `scripts/export_dwg.py`                     | Writes the folder                                                                             |
| `scripts/check_dwg.py`                      | Checks the written files against the standard and the sheets, and prints the counts           |
| `scripts/plot_dwg.py`                       | Plots windows of a file through a CTB to PDF, to look at the line weights                     |
| `scripts/dwg_to_dxf.py`                     | Converts a DWG to a new DXF for the same plot                                                 |
| `scripts/cad_views.py`, `scripts/office.py` | The drawing of a sheet, and the reading of the records; used by the others                    |
| `scripts/make_example.py`                   | A made-up office and house, to prove the skill on a PC                                        |
| `examples/office-dwg.yaml`                  | The project's file, every key explained                                                       |
| `references/sheet-list.md`                  | What the project's drawing scripts must write. Read it before writing one                     |
| `references/traps.md`                       | What went wrong before, and the rule each time. Read it before changing a script or a mapping |

## What goes in

1. **The design system's CAD records**, `cad.json`: what each mark is in the office's files (block, attributes, layer, text, dimension and leader style). Fetch the present one into the work folder: `gh api -H "Accept: application/vnd.github.raw" repos/hongikarchi/design-system/contents/src/lib/catalog/cad.json`. Never edit it, and never fill in a value it lacks: that is a request to the design system.
2. **The project's file**, from `examples/office-dwg.yaml`: sheet and layer assignments, frame words, and optionally `site_axes`, `annotation_scale`, pen names and extra `readme` text. README.txt records the SHA-256 of the exact cad.json used.
3. **The sheets' lists**, one JSON a sheet (`references/sheet-list.md`), written by the project's own drawing scripts from its Rhino models. A project without them needs that first: cut the models at the plan heights and section lines, name every line's part, and draw the same lists for its PDF and its CAD.
4. **This PC's paths** (below).

## This PC

`<project file's name>.local.yaml` beside the project's file, in the project's `.gitignore` before it is written:

```yaml
template: <the office's standard DWG> # every file starts from its layers, linetypes, styles and blocks
ctb: <the office's plot style>
acadsharp: <ACadSharp.dll> # the net8.0 build of the NuGet package ACadSharp 3.8.67 (MIT), and the .NET 8 runtime
layers_from: # optional fallback for older records with an empty addedLayers entry
```

Check the local paths first. In cad.json, `standard.template` describes the drawing to look for and `standard.ctb` names the plot style file. If either copy is missing or the template is unclear, ask the user where the originals are, copy them into a folder of the project that git ignores, and work on the copies. The address of a file server never goes into a tracked file, an issue or a commit.

Also needed: Windows with the fonts of the template's text styles, and `uv`.

## The run

S is this skill's folder, W a work folder of the project outside git, P the project's file.

`RUN` = `uv run --no-project --python 3.13 --with ezdxf --with pythonnet --with shapely --with numpy --with fonttools --with pyyaml python -B -X utf8`

First time on a PC: `RUN "S/scripts/make_example.py" <new folder> <ACadSharp.dll>`, then steps 3 and 4 on it.

1. **Lists.** Run the project's drawing scripts for today's models.
2. **Ask** what only the user knows: the frame's project lines and date, and any part of the building whose office layer is not clear. The layer is the one the office's own drawings use for that element, so that the CTB gives the weight.
3. **Write.** `RUN "S/scripts/export_dwg.py" P --cad W/cad.json --lists W/lists --out <new folder> --work <new folder in W>`. It stops before writing when something is not settled and names all of it: a part without a layer, a mark whose record is incomplete. Tell the user what is missing; do not work around it. Both folders must be new or empty.
   The ezdxf warning `target document has older DXF version than the source document` means the template is newer than the required 2013 output. Check the saved result in the following steps.
4. **Check.** `RUN "S/scripts/check_dwg.py" P --cad W/cad.json --lists W/lists --work <the same work folder>`. The CTB comes from the local file unless overridden with `--ctb <path>`. It stops on the first broken rule. Keep its counts for step 6.
5. **Look.** Plot a plan, a section and an elevation with `plot_dwg.py` (its docstring has the command). For a comparable office drawing, run `RUN "S/scripts/dwg_to_dxf.py" P <drawing.dwg> W/comparison.dxf` and plot that DXF through the same CTB at the same scale. Put them side by side: what is cut reads heaviest, the surroundings lightest. A wrong weight is a wrong layer in P, never a colour on an object.
6. **Open it in ZWCAD**, following the `app-control` ZWCAD rules. Use its ping first. If ZWCAD is closed, ask the user to open it.
   - Open each X file, then the main file: `zwcad_manage_document` `open` with `read_only: true` and `launch_if_needed: false`. Say first which drawing was active, and make it active again at the end.
   - Count with `zwcad_select_entities` `select`, mode 5 and a `filter`: `INSERT` by `block_name`, `LEADER`, `TEXT` by `textstyle`, and each line type on the layers of fixtures and doors, which must be 0. Compare with step 4.
   - `zwcad_manage_block` `list` with `detail` shows the references of the main file (`is_xref`).
   - Never save. Close only the files opened here, each with `save_changes: false`, and only when the user agrees; a drawing that was open before is left alone.
   - Without the connection, say that CAD has not opened the files, and ask the user to open the main file once.
7. **Report** where the folder is, the sheets, the counts in a short table, and what was left out.

A later version is a new folder. A folder that was handed over is never written again: someone may be drawing in it.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Language (code-manager, `references/languages.md`)

Python, because of its libraries. ezdxf takes the office's tables and blocks over from one drawing into another, draws dimension objects and plots through a CTB; shapely joins and compares the outlines; fontTools reads the fonts that place justified text. ACadSharp, the DWG reader and writer, is a .NET library called from there through pythonnet.

## Never

- Write into a folder that holds drawings, or over a DWG.
- Invent a layer, a tag, a style or a pattern, or give an object a colour of its own.
- Change the template, or anything on the file server.
- Put the office's DWG or CTB, a cad.json, a list or a result into this skill's folder or into git.

## Tried

Once, on a real set of plans, elevations, sections and details with the office's own template: the same objects as the writer it was ported from, whose result the user had accepted. ZWCAD has not opened a file of this skill's own run yet.
