# Why it is made this way, and trials

## Why Python

By the language table of the `code-manager` skill (`references/languages.md`), Python is right only where something requires it. Here it is `rhinoinside`: Rhino's own engine loaded into a Python process, to open a `.3dm` and mesh its surfaces with Rhino's mesher, with no plug-in to install. `make_example.py` requires `rhino3dm`, which writes a `.3dm` without Rhino. The code was also ported from a project's working Python exporter, and the user's rule is to port such tools as they are, not to rewrite them (2026-12-15, #303).

## What changed in the port

Group names, tags, layers, floor heights and views moved into the config, and code that only fitted that project's own objects was left out. Four behaviours differ, each measured on the made-up example:

| Change | Why |
| --- | --- |
| A solid's faces are joined into one mesh before they are written | Rhino meshes each face on its own and SketchUp joins edges only within one fill. Unjoined, a box had 30 edges instead of 18, no solid was closed, and the check for reversed faces had nothing to compare |
| The camera's angle is given in degrees | the library takes degrees; the earlier code passed radians, so a perspective view came out about one degree wide |
| The file gets its name only after the checks pass, and nothing existing is replaced | a partner may be working in an earlier delivery |
| Layers without a rule are listed | they would otherwise be missing without a word |

## What has been tried

- The made-up example and a second small one (a picture material, a SubD, Korean layer names, a hidden object, a layer without a rule) on Windows with Rhino 8, written with library version 25 and read back with 25 and 24.
- The earlier exporter, before these changes, on one real project.
- Not yet: this copy on a real model; opening its file in SketchUp itself; `--native-sdk`, which saves once more with the 2021.1 library (the file otherwise carries the version of the library that wrote it, in the format SketchUp 2021 and later share).

## Known limits

- A block inside keeps its own materials; "by parent" colours fall back to the piece's layer.
- A block's members carry no tag of their own, whatever their layers.
- Two pieces become one component only when their meshes are the same in the same direction. Rotated copies that are not blocks stay separate.
- Pictures must be embedded in the `.3dm`; the export stops and names the one that is missing.
