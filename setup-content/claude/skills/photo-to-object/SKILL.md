---
name: photo-to-object
description: Photo to Object. Makes furniture, shelves, appliances and equipment as clean Rhino 8 blocks, read from a few photographs or from a drawing with known outer sizes - the agent writes one JSON file of parts an object (boxes, cylinders, plates with holes, turned shapes, tubes), every value marked read or guessed, and a script builds closed solids with rounded edges, keeps the outer size the user gave exactly, gives each part a material and a colour that rhino-to-render takes (metal, glass, plastic, wood, fabric, stone, a lit screen, a light), and places the objects as blocks in a copy of a room or building model, so that ten of them do not make the file heavy. Also says when a ready-made model, such as a maker's own CAD file or a library, is the better way and what to check in its licence. No people. Use when the user wants an object modelled from a photo or a drawing, or a room furnished. Triggers - 가구 모델링, 장비 모델링, 선반 만들어줘, 사진 보고 가구 만들어줘, 기계 모델링, 제품 도면으로 모델링, 가구 배치해줘, 가구 라이선스, photo to object.
---

# Photo to Object

A few photographs or a drawing go in, with the outer size. A Rhino block comes out, made of closed solids, alone or placed in a room. The agent does the reading; the script does the geometry.

| File | What |
|---|---|
| `scripts/objects.py` | Builds the objects, and places them in a copy of a model |
| `scripts/parts.py` | The check of the files and the arithmetic of placing; used by it |
| `references/object-file.md` | The form of the three files. Read it before writing one |
| `references/ready-made.md` | When not to model at all, and what to check in a licence |
| `scripts/make_example.py` | Made-up objects in a made-up room, to prove the skill on a PC |

## First: model it, or take it ready-made?

Ask before modelling. A ready-made model is the better way when the exact product is fixed and its maker offers a CAD or BIM file, or when a common thing (an office chair, a plant pot) only has to look right and a library has it under a licence that fits. `references/ready-made.md` says what to check first. Model it here when the object is made to measure, when nothing fits by size or licence, when it must be light, or when it is still being designed.

## Requirements

Windows, Rhino 8 (installed and licensed; it runs without a window, as its own process, and ends itself) and `uv`. S is this skill's folder, W a work folder of the project.

`RUN` = `uv run --no-project --python 3.13 --with rhinoinside --with pythonnet python -X utf8 "S/scripts/objects.py"`

First time on a PC: `uv run --no-project --with rhino3dm python -X utf8 "S/scripts/make_example.py" <new folder>`, then step 4 and step 6 on it.

## Ask first

In one go, as choices with a recommendation:

- The outer size: width, depth, height, with or without handles and cables. Without it nothing is built. A size guessed from a photograph is no outer size: ask.
- Where it will be seen from, and how near. Rounded edges and small parts are for what stands near.
- Whether labels or a maker's mark are wanted. They are left out unless the user asks, and then the right to show them is the user's to settle.
- Where it stands, how many, and which way its front looks.

## Steps

1. **List the sources** in `W/sources.json`: photographs, drawings, and what the user said, such as the size.
2. **Write `W/objects/<name>.json`**, one object first. The outer size, then the large bodies, then what shows: doors, shelves, legs, handles. A drawing's numbers come before a photograph's. In a photograph read shares of the known width and height, from the picture taken most from in front; when it shows a flat front at an angle, the `photo-to-rhino` skill's `measure.py` pulls it flat first.
3. **What no source shows is plain**: one box for a back, a plain foot. Do not invent a mechanism, vents or a back panel. Give such a part the source `"guess"`.
4. **Build and look.** `RUN --objects W/objects --sources W/sources.json --out W --name shown`. It stops when a file is wrong or the parts do not fill the outer size, and says which side by how much. Read `shown.txt`: what to look at comes first.
5. **Compare** a picture of the object with the photograph from about the same side, and correct the file. Two rounds at least.
6. **Place.** Write `W/places.json` and run again with `--model <room.3dm> --places W/places.json --name <name>`. The room is only read; the result is a new file. Start from the room without the objects every time.
7. **Report**: the size and where it came from, how much was read and how much guessed, what no source showed.

## Into a render

`<name>.3dm` goes into `rhino-to-render` as it is. Put the lines of `<name>-materials.yaml` at the top of the project's `render_materials.yaml`.

| `material` | In the render |
|---|---|
| `painted` | a plain surface in its colour: lacquer, powder coat, board |
| `metal` | satin metal in its colour; not polished |
| `plastic`, `screen` | two kinds that skill has for this: smooth plastic; a display that is on, shining in its colour. A picture on the screen is not made |
| `wood`, `stone`, `fabric` | a surface in its colour, without grain or weave |
| `glass` | clear, its colour as a tint |
| `light` | a part that shines, as that skill's lamps do |

Layers are `photo-to-object::<material>::<object>` for the parts inside the blocks and `photo-to-object::placed` for the blocks. User text of a part: `object`, `material`, `colour`, `source`, `read`, `guessed`; of a placed block: `object`, `outer_size`, `size_source`, `source`, `read`, `guessed`.

## Limits

Tell the user; do not hide them.

- Upholstery, cables, hoses and free-form housings come out as plain bodies. For a soft sofa or a car take a ready-made model.
- A block keeps the Rhino file small. The render still holds every copy.
- Two objects that run into each other are reported. Running into a wall of the room is not checked.
- The floor's height is given by hand in `at_m`.
- A ready-made model is put in by hand in Rhino (insert as a block); this script builds only from its own files.

## What was run

| Run, on Rhino 8 without a window, 2026-12-14 | Result |
|---|---|
| Three made-up objects, shown alone in millimetres | every check passed |
| The same placed 15 times, ten of them one shelf, in a made-up room in metres turned against the axes | every check passed; the file as large as with three |
| `rhino-to-render`, review size, of that room | materials, colours and places arrived |
| A real object from real photographs | **no** |

Tests without Rhino: the first lines of `scripts/tests/test_parts.py`.

## Languages

`code-manager`'s `references/languages.md` asks for the record when a part is Python.

| Part | Language | Why |
|---|---|---|
| `objects.py` with `parts.py` | Python 3 | Host: a script run inside Rhino 8, with no plugin to install. Rhino makes the solids, rounds their edges and holds the blocks; `parts.py` is kept apart only so that it can be tested without Rhino |
| `make_example.py`, the tests | Python 3 | Tools of the same part |

## What the project provides

Its `SKILLS.md` names the work folder W, the room or building model, and where ready-made models and their licences are kept.

## Never

- Never change the outer size the user gave to make the parts fit.
- Never write a guess as read, and never give detail to what nobody saw.
- Never copy a label, a trade mark, a product name or a pattern that is somebody's design onto an object unless the user asks for it.
- Never take a model from a library, or a part of one, before its licence is read and noted.
- Never write into the model it starts from, and never start, close or kill the user's Rhino.
