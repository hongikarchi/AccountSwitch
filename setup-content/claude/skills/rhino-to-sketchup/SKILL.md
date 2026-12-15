---
name: rhino-to-sketchup
description: Turns a Rhino model into an editable SketchUp file. Use to hand over a .skp. Triggers - 스케치업으로 넘겨줘, SKP로 내보내기, 협력사 모델. For a Rhino 8 model a partner office will work on - components per type, a few named top groups, tags instead of layers, clean materials and faces, saved scenes and plan cuts, then read back and counted. Not for DWG.
---

# Rhino to SketchUp

One command turns a project's `.3dm` files into one `.skp` in the SketchUp 2021 format, reads it back, compares it with the Rhino files and reports counts. The Rhino files are only read. What the code enforces is not repeated here; why it is made this way and what has been tried: `references/trials.md`.

## What the partner gets

| In the file | How |
| --- | --- |
| Components | one per Rhino block, per repeated shape, and per assembly (a window's frame and pane); edited once, changed everywhere |
| Named groups | every one-off piece, under its Rhino name |
| A few top-level groups | the user's names, such as site, kept, demolished, new, interior per floor |
| Tags | a handful instead of the Rhino layers, set on groups and components only; faces and edges stay untagged |
| Materials | one per look |
| Scenes | the views in the config, and a plan cut per floor |
| Units and origin | mm, the Rhino origin |

## Requirements

- Windows, Rhino 8 installed and licensed. It runs without a window, in its own process; an open Rhino is not touched.
- `uv`.
- A folder holding `SketchUpAPI.dll` version 25 or newer with the DLLs it needs: the SketchUp SDK, which the user downloads from SketchUp's developer site with their own account. The copy inside Rhino 8 (version 24) reads files but cannot write the scenes. SketchUp itself is not needed. Never commit these DLLs.

## Steps

`S` is this skill's folder, `P` the project's folder for this export, and
`RUN` = `uv run --no-project --python 3.13 --with rhinoinside --with pythonnet --with numpy --with pillow python -B -X utf8 "S\scripts\export_sketchup.py"`

1. **Agree on the groups.** List the model's layers with their object counts, then ask the user for the top-level groups and tags, with a proposal (the table above). Also ask which layers stay out, whether hidden objects stay out (`visible_only`), and the views.
2. **Write `P\sketchup.json`** from `config-example\sketchup.json` (next section). Keep it in the project, never in this skill.
3. **Export**: `RUN P\sketchup.json <new folder>\<name>.skp --sdk <DLL folder>`. Beside the `.skp` it writes a Korean `README.txt` for the partner and a `.zip` of both. If any of the three is there, it stops: choose a new folder, never delete an earlier delivery. The files appear only after every check has passed.
4. **Read the output.** `left out, no rule for layer ...` means those objects are missing from the file: add a rule, or tell the user. `non-geometry` counts lights, points, text and hatches, which are not carried over.
5. **Second reader**: `RUN P\sketchup.json <the .skp> --audit-only --sdk "C:\Program Files\Rhino 8\Plug-ins"` reads it with Rhino's own older library. The counts must be the same.
6. **Report** in a short table: components and how many are reused, groups, top-level groups, tags, materials, reversed faces (`inconsistent_shared_edges`, `negative_volume_sets`: both 0), scenes, size. Ask someone who has SketchUp to open it once; the library does not show how it looks.

## The config

Paths are relative to the config's folder. Layers are full Rhino paths (`a::b::c`); `*` matches any text.

| Key | What |
| --- | --- |
| `models` | a short key and a `.3dm` each, all in mm and on one origin |
| `rules` | first match wins. Matches on `layer`, and optionally `model` and `name`. Gives `group` (the path of groups) and `tag`, both needed, and optionally `type` (the component's name), `assembly`, `textures: false`, `skip: true` |
| `skip_layers`, `visible_only` | what stays out |
| `top_group_tags`, `hidden_tags` | the tag of a top-level group; tags switched off when the file opens |
| `floors` | `levels_mm` per floor; `below_mm`, how far under a level a piece still counts with it; `plans`, the floors to cut, at `cut_above_mm`, centred on `plan_target_mm` and `plan_height_mm` high |
| `views` | `name`, `eye`, `target` in mm, `lens` in mm on a 36 mm wide picture |
| `component_words` | words in a type or layer that make even a single piece a component |
| `organic` | a pattern for dense plants and people, whose meshes are thinned |
| `heavy_mb`, `readme` | when the size counts as heavy (80 is a starting point); the title and tag notes of `README.txt` |

- `group` and `type` may hold `{floor}`, `{layer:N}` (a level of the path, from 0), `{user:<key>}` (the object's user text) and `{name}`. An empty one is left out. Without `type`, the name is the object's `asset` or `part` user text, else its layer's name.
- The floor comes from the object's `floor` or `level` user text, else from a floor's name in the object's name, else from its height.
- `assembly` is `user:<key>` or `name:<regex>`: pieces with the same value move as one component.

## When the file is heavy

The last line gives the size and, when heavy, which parts hold the most faces and how much is pictures. Tell the user both. Surroundings modelled in detail are the usual cause: offer simpler masses for them, or a separate file for the site.

## First time on a PC

1. `uv run --no-project --with rhino3dm python -B -X utf8 "S\scripts\make_example.py" <new folder>` writes a made-up building and its config.
2. Run step 3 on it. Success: `verified`, five top-level groups, six tags and five scenes.

Tests: `uv run --no-project --python 3.13 --with pytest --with numpy python -B -X utf8 -m pytest -q -p no:cacheprovider "S\scripts\tests"`. With the environment variable `SKETCHUP_SDK` set to the DLL folder they also repair turned faces with the real library.
