---
name: photo-to-rhino
description: Photo to Rhino. Turns the plain masses of the buildings around a site into detailed fronts, read from photographs - storeys, windows with real depth, doors and shopfronts, signs, bands, canopies, balconies, roofs, things on roofs, and their colours - and what stands on the street (trees, shrubs, planters, lamps, poles, bollards, benches, cabinets, bus shelters, rails) in Rhino 8 without a window. Starts from a site-to-rhino model or from any model with plain masses, and works for any street (no fixed direction, any number of storeys, corner, stepped, L-shaped and courtyard buildings, flat and pitched roofs). The agent reads the photographs and writes one JSON file a building; a script builds closed solids from it, marks every value as read or guessed, and writes a new .3dm whose colours rhino-to-render takes as they are. Lays a photograph the user has the right to use on the plain parts of a wall, with people, car numbers and telephone numbers covered, and keeps it on the PC. Also pulls a photograph of a wall flat under a metre grid, to read sizes and colours from. Use when the user wants neighbouring buildings or a street modelled from photos. Triggers - 사진 보고 모델링, 주변 건물 자세히, 입면 만들어줘, 정면 디테일, 간판 넣어줘, 거리 건물 모델링, 사진에서 색 읽어줘, 벽에 사진 입혀줘, 사진 재질, 거리 시설물, 가로수 넣어줘, 가로등, photo to rhino.
---

# Photo to Rhino

Photographs and a model with plain masses go in. A new `.3dm` comes out in which the chosen buildings have fronts with depth, signs, roofs and colours, with trees, lamps and the like on the street before them. The agent does the reading; the scripts do the geometry.

| File | What |
|---|---|
| `scripts/fronts.py` | `list`: the masses, with a number for every wall. `build`: the detailed model from the readings |
| `scripts/measure.py` | One wall of a photograph, pulled flat under a metre grid; prints points in metres and colours |
| `scripts/plates.py` | Used by `build`: one wall's picture out of a photograph, with everything but the plain wall left out |
| `references/walls-sidecar.md` | What `build` hands to a render with pictures on walls, and the mark that keeps them on this PC |
| `scripts/street.py`, `references/street.md` | What stands on the street: the kinds and their makers, and the form of its file |
| `references/readings.md` | The form of `photos.json` and of a building's file. Read it before writing one |
| `scripts/make_example.py` | A made-up street, to prove the skill on a PC |
| `scripts/shapes.py`, `scripts/readings.py` | The arithmetic, and the check of the readings; used by the others |

Not in it yet: pavements, kerbs and road markings, a view from the photograph's own camera. Furniture and equipment are the `photo-to-object` skill's. Rooms behind the glass are a dark plate, signs carry no letters, people are not made.

## Requirements

Windows, Rhino 8 (installed and licensed; it runs without a window, as its own process, and ends itself) and `uv`. S is this skill's folder, W a work folder of the project, kept out of git: photographs and models are the project's own.

`RUN` = `uv run --no-project --python 3.13 --with rhinoinside --with pythonnet --with pillow python -X utf8 "S/scripts/fronts.py"`

First time on a PC: `uv run --no-project --with rhino3dm --with pillow python -X utf8 "S/scripts/make_example.py" <new folder>`, then steps 2 and 5 on it with `--terrain ground`.

## Ask first

In one go, as choices with a recommendation:

- Which buildings and which fronts, and from where the result will be seen. Time goes to what those views show.
- How far: colour and storeys only, openings too, or signs and canopies as well.
- Whose photographs, when they were taken, and whether they may be used (the `rights` column). Asked once in a project: the answer goes into `photos.json` as `asked`, and is read there afterwards. Without it no photograph is laid on a wall.
- Where two photographs of different dates disagree: which state is to be modelled.

## Steps

1. **List the photographs** in `W/photos.json`: date, rights, what each shows and what hides it. Newest first where they disagree.
2. **List the masses.** `RUN list <model.3dm> --out W [--around X Y R]` writes `masses.json` and `masses.svg`. Find each building and wall in the plan by what stands beside it, and say which wall a photograph shows before reading it: a wrong wall is the costliest mistake here. In a large model always give `--around`.
3. **Pull the wall flat** when the photograph shows it at an angle: `uv run --no-project --with pillow python -X utf8 "S/scripts/measure.py" --help`. The wall's width comes from the model; the height from storeys counted, or from something of known height on that wall. Look at the result: are window rows level, and do heights make sense for storeys?
4. **Write `W/fronts/<building>.json`**, one building first. Read the storeys, then the openings, then what stands out, then colours. What the photograph does not show is left out (the script fills it and marks it guessed) or is written and named in `guessed`.
5. **Build.** `RUN build <model.3dm> --out W --photos W/photos.json --fronts W/fronts --name <name>`. A wrong reading stops the run with the building, the front and the element. Read `<name>.txt`: what to look at comes first.
6. **Compare.** Put a picture of the model beside the photograph, seen from about the same side, and correct the file. Two rounds at least. Then the other buildings.
7. **Photographs on walls**, only for the fronts the user wants so, and only where one fits: taken from in front, sharp enough, little in the way. Add `picture` to the front (`references/readings.md`) and build. The first build does not use it: it writes `<name>-walls/<wall>-check.png`. **Look at that sheet** for faces, car numbers and telephone numbers, also small ones, in windows and on posters. Cover each, or drop the picture when there are too many, then write `private` and build again. Look at the finished picture once more.
8. **What stands on the street.** Write `W/street.json` (`references/street.md`: the kinds, and three ways to find a place) and build with `--street W/street.json`, with the fronts or alone. Only what the views show, and only what stands there now: a thing in an old photograph may be gone.
9. **Report**: which buildings, how many values were read and how many guessed, what no photograph showed.

When a thing does not show in a picture, look for what stands before it: a mass that is too large, or an old mass left in place. Find the object that makes the pixel before rendering again.

## Into a render

`<name>.3dm` goes into `rhino-to-render` as it is. Put the lines of `<name>-materials.yaml` at the top of the project's `render_materials.yaml`: glass, roof and everything else take the colour in the user text `colour`. The old masses lie on the hidden layer `photo-to-rhino::replaced mass` and are not rendered.

| Layer under `photo-to-rhino::` | Holds |
|---|---|
| `wall`, `finish` | walls with their openings cut out; thin areas of another colour |
| `photo wall::<building> <wall>` | the same two, of a wall that carries a photograph |
| `frame`, `glass`, `door`, `inside` | an opening's frame, pane, solid leaf, and the dark plate behind glass |
| `sign`, `bracket`, `band`, `canopy`, `balcony` | what stands out from the wall |
| `street::<kind>`, `street::trunk`, `street::leaves`, `street::glass` | what stands on the street; one thing is one group in Rhino |
| `roof`, `equipment` | decks and pitched roofs; what stands on them |

User text of each object: `colour`, `building`, `edge`, `source`, `read`, `guessed`, and `picture` on a wall that carries one; on the street `kind` in place of `building` and `edge`.

Photographs on walls reach the render through `<name>-walls/walls.json`: name it in the project's `render.yaml` (`walls`, in the `rhino-to-render` skill). That skill keeps them away from an image generator unless the project turns it on.

## Limits

Tell the user; do not hide them.

- A colour read from a photograph is the colour in that light. In a render it looks different again.
- A pitched roof is made only on an outline without an inward corner. On an L, leave the mass with its own sloped top: that top is kept.
- No opening in a gable's triangle. A round wall becomes many narrow flat ones, each with its own number.
- Walls that lean or curve upward are kept as the mass has them. Masses inside blocks are not read: explode them in a copy first.
- The height of a building nobody read stays the mass's, which is often an estimate.
- What stands on the street is a plain form of its kind, not a portrait of the one in the photograph. Trees have leaves the whole year. Kerbs are not known: where the terrain is coarse, a thing can stand some centimetres into or over the real pavement.
- A photograph on a wall shows in the render only. In Rhino the wall has its colour, and its picture is the file in `<name>-walls/`.
- It brings its own light and shadows with it, and a strip beside every sign, canopy and balcony keeps the plain colour, because the photograph shows the sign there and not the wall.
- Whether a covered patch covers everything is the agent's eye, not a detector's. The user looks too before a picture goes out of the office.
- What stands out from a wall is displaced in the flat picture. The lens's bending is not taken out.

## What was run

| Run, on Rhino 8 without a window, 2026-12-14 | Result |
|---|---|
| The made-up street: five buildings, a slope, a street turned against the axes, in millimetres | every check passed, 8 s |
| A made-up `site-to-rhino` model in metres, one building on a hill | every check passed; the source file unchanged |
| A round tower, two stacked boxes with a hipped roof, a courtyard block given as a mesh | every check passed |
| `rhino-to-render`, review size, of the street | colours, glass and depth arrived |
| A drawn photograph through `measure.py` | points within 2 cm, the colour exact |
| A drawn photograph laid on the street's corner building, then `rhino-to-render` final (2026-12-14) | the picture on its wall only, signs and windows in depth, the passer-by gone from the file; the picture for a generator without it |
| Ten kinds of things along the made-up street, 24 in all, with the fronts and alone, then `rhino-to-render` (2026-12-14) | every check passed; each on the sloping ground, leaves and colours arrived |
| A real street with real photographs | **no** |

Tests without Rhino: the first lines of `scripts/tests/test_fronts.py`.

## Languages

`code-manager`'s `references/languages.md` asks for the record when a part is Python.

| Part | Language | Why |
|---|---|---|
| `fronts.py` with `shapes.py` and `readings.py` | Python 3 | Host: a script run inside Rhino 8, with no plugin to install. Rhino cuts the masses and makes and checks the solids; the arithmetic beside it belongs to that script and is kept apart only so that it can be tested without Rhino (user, 2026-12-14) |
| `measure.py`, `make_example.py`, the tests | Python 3 | Tools of the same part: they use its reading of the files and its arithmetic. Pillow warps and samples the picture |

## What the project provides

Its `SKILLS.md` names the model, the layer of the masses when it is not `site-to-rhino`'s, the terrain's layer, the folder of photographs and the work folder W.

## Never

- Never read Kakao's or Google's street view yourself, and keep no picture of any map service: the rules and what each service allows are in the `site-to-rhino` skill, `references/street-view.md`. What a person read there goes into the list with `"seen_by": "person"`.
- Never use a photograph whose rights are `look only` or `unknown` for anything but looking.
- Never lay a photograph on a wall without the user's right to it, and never write `private` without having looked at the sheet.
- Never move the pictures of `<name>-walls/`, or a render that shows them, into git, a public page or a generator. Never take their mark off.
- Never copy a face, a number plate or a telephone number into a file, a name or a note.
- Never write a guess as read. `guessed` is what makes the model honest.
- Never write into the model it starts from, and never start, close or kill the user's Rhino.
- Never put a project's photographs, readings or models into a public place.
