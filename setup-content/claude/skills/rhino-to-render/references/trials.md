# Rhino to Render: notes

Past measurements, trials and the reasons behind the route. The instructions are in `SKILL.md`; nothing here is needed to do the work.

## Why Python

By the language table of the `code-manager` skill (`references/languages.md`), Python is right only where something requires it. Here:

| Part | What requires Python |
|---|---|
| `render_views_3dm.py`, `render_board.py`, `render_rules.py` | the host: Blender's scripting takes only Python (`bpy`) |
| `mesh_3dm_layers.py` | `rhinoinside`: Rhino's own engine loaded into a Python process, to open a `.3dm` and mesh its surfaces with Rhino's mesher, with no plug-in to install |
| `upscale_still.py` | `torch` and `spandrel`: running an AI model (Real-ESRGAN) on this PC |
| `grade_still.py`, `align_check.py` | `numpy`, `scipy.ndimage` and `pillow`: filtering and measuring pictures as arrays |
| `make_example.py`, the tests | `rhino3dm`: writing and reading a `.3dm` without Rhino |
| the other scripts in `scripts/` | tools of the same part: they start the ones above and pass files between them, so they are in its language |

## Measured numbers

Measured in the project the process was made in, before the scripts were moved here.

| What | Number |
|---|---|
| Review render | 960 px wide, 16 samples |
| Final render | 1920 px wide, 64 samples, plus line, depth and mask pictures |
| Generator's output size | 16:9 asked comes back 1672 x 941 (127 of 127 pictures by 2026-11-10); 3:2 comes back 1536 x 1024 |
| Pictures the generator takes | 5. A sixth is dropped without a word, so the tool stops the run |
| Ratio for print | 3:2. One enlarged picture of 6000 x 4000 crops to a full-width strip, a half box and a full page at 300 dpi or more |
| Alignment check | fit searched at scales 0.90 to 1.10 and shifts to 3 % of the width; passes within 2 % of scale and 1 % of the width. A picture that moved further than the search reaches is not caught: read `score_in_place` (low means few of the model's edges are where they should be) |
| Enlargement | Real-ESRGAN x4plus by 512 px tiles, then Lanczos to 6000 px on the long side; JPEG quality from 92 down to 80 until under 10 MB |
| Lens rule | Rhino puts the 24 mm side of the 35 mm frame on the picture's shorter side; the render does the same, so the frame matches Rhino's at the same lens |
| Named view's target | 100 m along the view from the eye |
| Default sun | elevation 25, azimuth 200 from north clockwise, for a view that names none |
| Line picture | an edge where depth jumps or bends, a built surface creases by more than about 25 degrees, or the material changes; two pixels wide from 1600 px up |
| Reference, sheet and site pictures | shrunk to 1600 px before they go out; a material's reference pictures to 1400 px |
| Generator launches on Windows | the prompt on one line (an argument is cut at its first line break and the run still exits 0: 6 of 6); the prompt before `-i`; a refused launch is tried again up to 4 times, 20 s apart; three or four at once |
| Meshing | a plug-in loaded with the file can throw at shutdown, and the process exits 127 after a good run: success is the last line `done <n> s` with `layers.json` written |
| Import against open | importing a hand-made file moved its objects about 9 km from its saved views |
| Detail by rule (tool not in this skill) | 2,000 parts in 57 s on a 175 MB model; by an agent with a brief, 945 parts in 13 minutes |
| Dressed render (dropped, not in this skill) | textures and 36,000 instanced trees with the look's air, about two and a half minutes a view, one tree a 28 m2 of forest ground |

Mask colours (one flat colour a material group, named in the prompt): glass MAGENTA, roof CYAN, stone YELLOW, timber BLUE, concrete or unnamed WHITE, garden ORANGE, mown grass GREEN, rough OLIVE, forest DARK GREEN, asphalt RED, stone paving TEAL, water VIOLET, sand PINK, stone wall PALE YELLOW, boulders TAN, timber structure LIGHT BLUE, metal GREY, gravel BROWN.

## What has been run from this skill

On 2026-12-10, on one Windows 11 PC (Rhino 8, Blender 5.2.3 LTS, uv 0.11.7), with the made-up project of `make_example.py` and nothing else:

| Step | Run |
|---|---|
| The example model written and read back with `rhino3dm` | yes |
| Meshing with windowless Rhino (Breps, an extrusion, meshes, nested layers, one named view) | yes |
| Review render of one view; final render of three views with line, depth and mask pictures, a look with haze, a camera on `ground_eye`, the board's textures and `--blend` | yes, at small sizes; the board's textures were stand-in pictures drawn on the PC |
| Enlargement and grade of one render | yes, at a small size |
| The orthophoto on a made-up 240 m terrain, a picture of coloured blocks turned 3 degrees, review and final of a straight-down and an oblique view (`scripts/tests/blender_ortho_check.py`) | yes, 2026-12-10: at every sampled point (1 m and 3 m inside a block's edge, 1,631 in four pictures, 232 of them 1 m inside at two pixels or more in the straight-down final) the render showed the block the six numbers give, none wrong; the extent alone would have put 407 in the wrong block. The final's picture for the generator showed the terrain plain, the mask one region |
| Photographs on a made-up wall turned against the axes (`scripts/tests/blender_walls_check.py`), and on the made-up street of photo-to-rhino | yes, 2026-12-14: every block of the picture where the sidecar puts it, the see-through one in the wall's colour, none on the back; the final for the generator without them and without a mark |
| The kinds `plastic` and `screen`, on the made-up objects of photo-to-object | yes, 2026-12-14, review size |
| Every generator step as a dry run, and against a stand-in program that writes a picture where the Codex CLI would | yes (the tests) |
| A real call to the generator: the material board, the takes of a view, a second pass, a scene from a site photo | no. Not run from this skill; it waits for the user's word |
| A real hand-made model: blocks, SubDs, a plug-in loaded with the file, a large terrain, Korean layer names | no, not from this skill |
| Colour from the model (`object`, `layer`, `user:<key>`, a tinted glass) on the example's five boxes, review and final; the old example rendered again with fresh meshes | yes, 2026-12-11: each box showed its colour's hue, the glass stayed clear and green, the mask kept the kinds; the old example's mask, line and depth pictures were the same to the pixel and its renders differed by at most 2 of 255 on fewer than 600 pixels, the size of the difference between two runs of the same code |
| `--publish-blend` | no |

## Lessons

What generators keep and what they redraw:

- They keep the building's outline, the ground's outline, the light's direction, the composition and a figure's pose. They redraw leaves, grass and surface texture. So modelling time goes to the first group.
- A generator reads the render's colours as they are: a dark hill came back as a roof, a dark grey deck as asphalt. Ground colours in the render are light and plainly green, and an unmatched building layer is a plain light mass, never its layer colour (working files colour layers by program, which a generator would paint).
- The base render alone lets a generator move things. With the line, depth and mask pictures it kept every fin, stair, band and path, and four takes of one aerial all passed the check at scale 1.00.
- Materials come from the mask's colours, never from the shape of an element, and from the sample of that colour on the sheet. That is what makes a material the same in every picture.
- The generator shortens a brief it is not told to copy, so the brief names the sections to pass on word for word.
- Asking for several changes in one prompt changes unrelated things. Ask for what matters and say what must not change.
- Leave people out of the render and let the prompt draw them; rendered figures come out stiff. A view rendered with no figure asks for nobody, anywhere.
- An even, empty slope comes back as a green carpet with a repeating pattern. Give it patches and low planting.

Why a take reads as a render, in the order the causes mattered, and what moved it toward a photograph:

1. A mass model's large bare planes kept bare. The model's own detail counts most: glazing frames, guard rails, roof upstands and gravel, and in rooms behind glass a lamp, a furniture group and a curtain. Added on a copy, never in the team's file, and made again when the mass changes.
2. A camera close above the building, so it fills the frame. A farther, lower camera with a longer lens and a foreground hill, the building about a tenth of the frame.
3. Even light. The low sun is set in the render, and the air too: one volume around the scene, thin as the look's haze and thicker below its fog height, lit by the sun. A blue-hour render lit by the rooms' lamps needed only the one pass, told to keep the render's light.
4. Rules that asked for clean, sharp, uniform surfaces. The keep rules now say every surface has been outdoors for years, and allow the small things a plain model leaves out, nothing larger.

Two faults found in the trials:

- A contrast look shifted the mask's colours, so one pass was told only of concrete and drew the building in it. The measured pictures are made with no look and without the air.
- The model's stand-in trees (green prisms) were read as timber posts. A view's text names them as trees.

Order of the last steps: the enlargement invents fine texture and keeps form, so it is applied once, to the picked take. The grade comes after the generator and the enlarging because a generator re-reads colour: nothing graded earlier survives it. The render sets the light; the grade sets the series' tone.

## Tried and dropped

Five routes were compared on two views: the plain Blender render; a Blender render developed with real plants, materials and sky; the plain render through one generator pass; through two passes; and the developed render through one pass. The user chose the third, with the materials matched by the board. What was left out and why:

- **Refine by quarters** (not in this skill). The picked take redrawn at twice its size, a quarter at a time, colour-matched and cross-faded. It gave cleaner frames and edges than the enlarger's guessed texture, and laid a fine false regular pattern on plain stone and plaster. Dropped; the local enlargement is the one enlarging step.
- **The dressed render with trees** (not in this skill). Surface textures and instanced trees from a free asset library, rendered as they are. On the mass model it gave a sound render in about two and a half minutes, and it read as a render: bare planes up close, a lawn without blades, four tree models. It would fit only a view where planting must be the same from picture to picture.
- **A second pass for light or season** (`--relight`, `--season`; `templates/prompts/_light.md`, `_season_*.md`). It worked: relighting a plain-daylight take from a look reference kept every person, tree and stone joint in place, and one take gave spring, summer, autumn and winter, all four passing the alignment check. The chosen route has one pass, with light and air set in the render. The code and the texts are kept for a user who asks for a season or another light of a finished take; a second pass is checked against the take it started from.
- **A look reference in the first pass.** It carried its light into the take, and also moved the sun into the frame and turned open terrace floors to grass where the mask showed garden behind them. Small things at the frame's edge moved.
- **A site photograph as the fifth picture.** It gave the real forest and hills, and lent its overcast sky against the words. The fifth place now goes to the material sample sheet.
- **The earlier route** (audit of 2026-11-30): it imported the file instead of opening it, coloured a hand model in one colour because its material table knew only old layer names, took cameras from numbers typed into a JSON file instead of the views saved in Rhino, and fitted the lens to the long side of a 16:9 frame.
- **A viewport capture sent to the generator** stays open for a single view. It needs the person to hide working layers and set a display mode for each view, because a generator reads leftover lines and hatches as content.

## Other people's work

Nothing of anyone else's is copied into this skill: no textures, models, weights or pictures. At run time `uv` fetches the Python packages from PyPI (and torch from its own index), each under its own open-source licence, and `upscale_still.py` fetches the Real-ESRGAN weights once from that project's release page (BSD 3-Clause), checks their SHA-256 and reads them as tensors only. The sun's position follows NOAA's published low-accuracy equations. The scripts that run inside Blender use its Python interface, which is under the GNU GPL; this repository's licence (MIT) is compatible with it. The Codex CLI and its image generation are used under the user's own subscription and its terms.
