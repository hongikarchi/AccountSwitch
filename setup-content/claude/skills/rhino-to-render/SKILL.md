---
name: rhino-to-render
description: Rhino to Render. Turns the named views of a hand-made Rhino model into photographic stills for a proposal or a panel - a plain Blender Cycles render per view, a material board (one tileable texture per material, agreed first) laid on the model and shown to the image generator as samples, one generator pass with the materials matched, a local enlargement for print and one grade for the whole set; every generated picture is saved and written to a ledger. The scripts run from this skill's folder against a project's own render folder (its config, its results, its ledger); a confidential project sends nothing out, and every generator step has a dry run that shows what would be sent. Use when the user wants an aerial view or perspectives from a Rhino model, a material board for renders, or a picked take enlarged and graded. Triggers - 렌더 뽑아줘, 라이노 뷰 렌더, 투시도 만들어줘, 조감도 만들어줘, 재질 보드 만들어줘, 렌더 업스케일, rhino to render.
---

# Rhino to Render

## What it does

A person models by hand in Rhino and saves the views they want as named views. This skill makes a photographic still of each view without changing the model:

named views of the Rhino model, then a plain Blender Cycles render per view, then a material board (one tileable texture per material, agreed first) laid on the model and shown to the generator, then one image-generator pass with the materials matched, then an enlargement, then one grade for the whole set.

The user chose this route on 2026-12-01 after five were compared on two views (see Tried and dropped). The model in Rhino is the source of truth for form, and its named views are the cameras: a person sets a view in Rhino and nothing else.

## Requirements

- Windows 11. The meshing step loads Rhino's own engine into Python, which works on Windows only.
- Rhino 8, installed and licensed. It is run without a window, as a process of its own.
- Blender 5.2 (measured with 5.2.3 LTS). It is not on PATH: its path is `blender` in the project's `render.yaml`.
- `uv` (it fetches Python and the packages; nothing is installed by hand).
- For the generator steps only: the Codex CLI, signed in, with its image generation tool (measured with 0.163.0).
- For the enlargement: an NVIDIA GPU makes it fast; without one it runs on the CPU, slowly.

Every host script runs from this skill's folder against a project's render folder. `S` is this skill's folder, `P` the project's render folder (the one with `render.yaml`), and

`RUN` = `uv run --no-project --with pillow --with numpy --with pyyaml --with scipy python -X utf8`

Every script answers `--help`. Nothing is written into the skill's folder: results go to the project (`P\work`, `P\ledger.csv`, or where `render.yaml` says), and a run whose config, work folder or ledger lies inside the skill stops.

## What the user gives

- The Rhino model (`.3dm`), or the folder people upload it to (the newest `.3dm` is taken), with perspective named views saved in it.
- Which views to make, and for each what the place is (the agent drafts the view's text from the model and the user corrects it).
- The materials: what each is, and reference pictures where they have them.
- Whether the project is confidential (then nothing leaves the PC and the generator steps do not run).
- Where the finished pictures go and under which names.

## The project's render folder

A project keeps one folder for this skill, anywhere in it, and names it in its `SKILLS.md` (Project values, below). Its form is `config.example/`, which is a complete made-up project; `config.example/README.md` explains each file.

| In `P` | What |
|---|---|
| `render.yaml` | `confidential`, `model`, `blender`, `site` (latitude, longitude, time zone, year, day, zero height), `terrain` layers, `looks`, and optionally `ortho` (The orthophoto on the terrain) and `walls` (Photographs on walls), `work`, `ledger`, `rhino_system`, `generator` |
| `render_cameras.yaml` | suns, looks and exposure for the model's named views, and cameras fixed outside the model |
| `render_materials.yaml` | rules from layer paths to material kinds, and where a kind's base colour may come from the model (Colour from the model) |
| `material_board.yaml` | the material board |
| `render_grade.yaml` | the grade |
| `prompts\<view>.md`, `prompts\_materials.md` | the view texts and the project's note on mask colours; a project's own `_photo.md`, `_light.md`, `_season_<name>.md` replace the shared texts in `templates/prompts/` |
| `.env` (out of git) | `RENDER_MODEL=<path>` when the model's path must stay off a shared repository |
| `work\` (out of git), `ledger.csv` | everything the scripts write |

**The confidential switch.** `confidential: true` in `render.yaml` stops every script that calls a generator before it lays out or sends anything. Rendering, enlarging and grading stay on the PC and still run. Only the user sets it back.

**First time on a PC**, prove the skill on a made-up model before a real one:

1. `uv run --no-project --with rhino3dm --with pyyaml python -X utf8 "S\scripts\make_example.py" <new folder>` writes a copy of `config.example/` and a tiny Rhino model (no Rhino is started).
2. `RUN "S\scripts\render_rhino_views.py" <new folder> --views approach` meshes it with windowless Rhino and renders one view in Blender without a window. Success: a 960 px picture in `<new folder>\work\example\review\approach\`, and `mesh.log` ending with `done <n> s`.

## Steps

1. **Views.** The person saves named views in Rhino. Angles fixed outside the model, and each view's sun, look and exposure, go in `P\render_cameras.yaml`. The sun's side and height are set here, in the render, never asked of the generator: shadows are geometry.
2. **Review render.** `RUN "S\scripts\render_rhino_views.py" P [--model <file.3dm or folder>] [--views <name>,<name>]`
   Copies the model to `P\work\<model name>\`, meshes the copy with windowless Rhino, renders every view at 960 px and 16 samples. Look at each picture: the framing, the sun's side, and the materials. The run prints `no word for these layers` for every layer that fell to a default; give those a line in `render_materials.yaml` and render again. The copy and its meshes are reused while the source keeps its size and saved time.
3. **Material board, agreed first.** Write `P\material_board.yaml`, then `RUN "S\scripts\gen_material_board.py" P [--only <id>,<id>] [--tag a]`. It makes one square texture a material, a 2 x 2 tiling to judge seam and repeat, and `P\work\materials\board.html`. Show the page to the user. A material that is not right gets a new round (`--tag b`) and its `pick`; an alternative stays on the board with `kinds: []`. No final render before the board is agreed. This step calls the generator: see Rules, Money and Sending.
4. **View texts.** One `P\prompts\<view name>.md` a view, and one `P\prompts\_materials.md` that says what each mask colour is in this project (notes: `config.example/README.md`). The shared keep rules are `templates/prompts/_photo.md`; a project's own `prompts\_photo.md` replaces it.
5. **Final render and the generator pass.** `RUN "S\scripts\render_rhino_views.py" P --views <name>,<name> --final --gen 2 [--light plain|view|render] [--tag a]`
   Renders 1920 px at 64 samples with the picked board textures laid on the model at their real size, and the line, depth and mask pictures from the same camera. Then asks the generator for `--gen` takes a view with five pictures: the render, line, depth, mask, and a sample sheet made for that view from the board (each texture in a frame of its mask colour). `--light plain` (default) is plain daylight under the render's sun; `--light render` keeps the render's own light and air for a view rendered with a `look`; `--light view` uses the view's `LIGHT:` paragraph. It stops first when a view has no text. Without `--gen` it only renders; the generator part is `gen_views_codex.py` and can be run on its own on the renders folder.
6. **Check and pick.** Each take is checked against the line picture and a take that moved is marked in the ledger. The check sees a re-framed or slid building, not a wrong material or an added tree: look at every take against the render, edges of the frame included. A fault named by its place goes into one more take with `--check "<text>"` and a new `--tag`. The user picks the take.
7. **Enlarge.** `uv run --no-project --python 3.12 --index https://download.pytorch.org/whl/cu128 --with "torch==2.8.0+cu128" --with spandrel --with pillow --with numpy python -X utf8 "S\scripts\upscale_still.py" <picked.png> <out.jpg> [--long 6000] [--aspect W:H] [--max-mb 10]`. Once, on the picked take only. On this PC.
8. **Grade, last and once.** `RUN "S\scripts\grade_still.py" P <enlarged> <out.jpg|.png> [--set <name>] [<key>=<value> ...]`, settings in `P\render_grade.yaml`, the same for every picture of the set. On this PC.
9. **Deliver** where the user named, under the names they gave. Report per view: the take picked, its size in pixels and megabytes, where it is, and what a person still has to look at.

A place nobody has modelled yet (a room, a terrace, an event) is a concept picture made from one of the team's own site photographs: `RUN "S\scripts\gen_photo_scenes.py" P <jobs.yaml>`. It is never evidence of building form. The jobs file's form is in `config.example/README.md`.

**Dry runs.** `render_rhino_views.py --dry-run` starts no Rhino, no Blender and no generator and prints the model it would take, the commands it would run, and where the orthophoto goes. `gen_material_board.py`, `gen_views_codex.py` and `gen_photo_scenes.py` take `--dry-run` too: they lay out the folder as a real run would, print for every picture the program, the folder, each attached picture with its size and hash and the whole text, save the same as `<take>.dry-run.json`, and send nothing and write no ledger row. Show the user that before asking for a real run.

## The scripts

| Script | Runs in | Reads | Writes |
|---|---|---|---|
| `render_rhino_views.py` | host Python | `--model`, `RENDER_MODEL` or `model`; `render.yaml`, `render_cameras.yaml`, `render_materials.yaml`, `material_board.yaml`; `prompts\<view>.md` | `work\<model name>\`: `model.3dm`, `source.json`, `mesh\`, `views_all.json`, `material_board.json`, `mesh.log`, `render.log`, `review\` or `final\`; starts the three below |
| `mesh_3dm_layers.py` | Python 3.12 with `rhinoinside` (Rhino 8, windowless) | the local copy of the model | `mesh\<n>.npz` a layer (metres), `layers.json`, `views.json` (eye, target, lens, aspect of every perspective named view) |
| `render_views_3dm.py` | Blender, without a window | the mesh folder, a views JSON, `--materials`, `--board`, `--ortho` | `<out>\<view>\<view>-<width>.png` with `<view>-<width>.json` (which picture carries the orthophoto) and, for a final kept from the generator, `<view>-<width>-ortho.png`; `views_resolved.json`; with `--passes all` also `-mask.png`, `-depth.png`, `-line.png`, `-inputs.json`; with `--blend` the scene as a file |
| `render_rules.py`, `render_board.py`, `render_ortho.py` | imported by the render | | the material kinds, layer words and mask colours; the board's textures on the scene; the orthophoto on its layer |
| `wall_sidecar.py`, `render_walls.py` | imported by the render and the host scripts | a photo-to-rhino `walls.json` | the sidecar checked, the mark of a wall photograph written and read; the photographs on their walls |
| `ortho_sidecar.py` | imported by the render and the host scripts | a site-to-rhino `ortho.json` | the sidecar checked, or a plain reason it cannot be used |
| `gen_views_codex.py` | host Python, Codex CLI | a renders folder, view texts, `_photo.md`, `_materials.md`, `--board` or `--sheet` | `<view>\codex\<view>-<tag><n>.png` with `.log`, `.prompt.txt`, `.align.json`, the pictures sent, `<view>-sheet.png`; one ledger row a picture |
| `codex_image.py` | imported by the three generator scripts | a folder, a one-line request, the pictures to attach | the one call to the generator, and its dry run |
| `align_check.py` | host Python | the line picture and a take | a JSON line: pass, scale, shift, score |
| `gen_material_board.py` | host Python, Codex CLI | `material_board.yaml`, each material's `refs` | `work\materials\<id>-<tag>.png`, `<id>-<tag>_tiled.jpg`, `board.html`; one ledger row a picture |
| `upscale_still.py` | Python 3.12 with torch | a picked take; the Real-ESRGAN weights (fetched once, SHA-256 checked, kept in `%LOCALAPPDATA%\rhino-to-render\models`) | the enlarged JPEG (or PNG), sRGB, 300 dpi tag |
| `grade_still.py` | host Python | a picture, `render_grade.yaml` | the graded JPEG or PNG |
| `gen_photo_scenes.py` | host Python, Codex CLI | a jobs YAML and the team's own site photos | `work\scenes\<name>\<name>-<tag><n>.png`, a log, a ledger row each |
| `r2r_project.py` | imported by every host script | `render.yaml`, `.env` | the project's paths, the confidential check, the sun, the ledger's rows |
| `make_example.py` | host Python with `rhino3dm` | `config.example/` | a made-up project folder with a tiny model |

Tests of everything that needs no Rhino, Blender or generator: `uv run --no-project --with pillow --with numpy --with pyyaml --with scipy --with rhino3dm --with pytest python -X utf8 -B -m pytest -q -p no:cacheprovider "S\scripts\tests"`. The orthophoto's place in real renders is proved by Blender with `scripts/tests/blender_ortho_check.py` (made-up data; how to run it is at its top), that of photographs on walls with `scripts/tests/blender_walls_check.py`.

## From Rhino to Blender: what is kept

The meshing step opens a local copy of the model in windowless Rhino and writes plain arrays; Blender builds its scene from those. Nothing else crosses.

| Of the Rhino model | Reaches Blender |
|---|---|
| Breps, extrusions, SubDs, meshes and block instances on visible layers | yes: triangles in metres, one mesh object a layer (an object with its own Rhino material goes to `<layer>@<material name>`); the file's own frame, only scaled from its units |
| a mesh object | its vertices and faces as they are (quads split in two), joined with the other meshes of its layer; it is not re-meshed |
| the layer's full path | yes: it decides the material kind (`render_materials.yaml`, then the built-in words) |
| the layer's colour | written to `layers.json`; used only as a base colour where a rule asks for it (Colour from the model) |
| an object's display colour, or a colour in its user text | only where a rule asks for it: the layer is then joined per colour, and its entry in `layers.json` carries `object_color` |
| perspective named views | yes: eye, direction, 35 mm lens length, width over height |
| texture coordinates (UVs) | no |
| vertex normals and vertex colours | no |
| Rhino materials | only the name of an object's own material, as a hint for the kind; no colour, no texture, nothing from a layer's material |
| photographs on walls, made by photo-to-rhino | no, not as textures; laid again from its sidecar (Photographs on walls, below) |
| image textures, such as an aerial photograph draped on a terrain mesh | no; the site-to-rhino orthophoto is laid again from its sidecar (below) |
| lights, sun, environment, curves, points, annotations, parallel views | no |

So a terrain mesh that carries a draped picture in Rhino arrives as its shape only and is rendered in the flat colour of its kind (forest ground, rough grass, lawn). The board's textures are tileable pictures laid by box projection in metres, which needs no UVs; they are not draped pictures. The one exception is the orthophoto that the site-to-rhino skill drapes on its terrain.

## Colour from the model

A rule in `render_materials.yaml` may take a third value, so the kind's base colour comes from the model: `object` (each object's display colour, as Rhino draws it), `layer` (its layer's colour), or `"user:<key>"` (a colour written in the object's user text under that key, `#RRGGBB` or `R,G,B`). The form, with an example for each, is at the top of `config.example/render_materials.yaml`; the example model has a box for each (`site::colour`).

- Only the colour changes. Roughness, metalness, transmission and the mask group stay the kind's, so the mask, depth and line pictures are as before.
- A glass kind takes the colour as its tint: light crosses a pane's two faces, so each face takes the square root of the colour, and the pane shows it once.
- One material is made a colour, not one an object. These materials take no picture from the material board: the colour wins.
- An object whose user text holds no readable colour keeps the kind's colour; the meshing step prints how many, per layer. A layer decided by its object's own Rhino material name, before the rules, takes no colour.
- Use it only where the model's colours are meant as material colours (colours read from photographs, a sign's colour). Working files often colour layers by trade, and a generator paints what it sees (Lessons).
- A rule with `object` or `user:` changes how the layer is meshed, so a change to such rules meshes the copy again; rules without them never do.

Two kinds are given by a rule only: `plastic` (smooth moulded parts) and `screen` (a display that is on, shining in its colour). A layer that merely has such a name is rendered as it was before they came.

## The orthophoto on the terrain

The site-to-rhino skill writes `ortho.json` beside its picture: which layer the picture belongs on, and six numbers that place it by a point's model X and Y in metres. Its format (`site-to-rhino/ortho`, version 1) is stated in that skill's `references/orthophoto.md`, section The sidecar; `ortho_sidecar.py` reads it and refuses another format, another version or lengths not in metres.

- **Config.** `ortho: {sidecar: <path of ortho.json>, to_generator: false}` in `render.yaml`; the commented example is in `config.example/render.yaml`. Without `ortho` nothing changes.
- **What it does.** Every mesh of the sidecar's layer (also `<layer>@<material>`, as site-to-rhino bakes it) gets a material that takes the picture at `u = a*x + b*y + c`, `v = d*x + e*y + f` from the point's object coordinates; outside the picture it keeps its kind's colour. The six numbers are used, not the picture's extent: the extent alone puts a turned picture off (site-to-rhino measured 1.27 m on 245 m).
- **Stops.** The run stops, before Rhino or Blender starts, when the sidecar or its picture is missing or not readable, and after meshing when no visible object lies on the layer; each message says what to do.
- **Material board.** The terrain keeps the picture. The board's textures still go on every other object of their kinds.
- **Mask, depth and line.** The terrain keeps its kind, so it stays one material region in the mask and the line picture draws no edge from the picture.
- **The generator.** With `to_generator: false` (the default) a final render's `<view>-<width>.png`, the picture the generator steps send, shows the terrain as the plain render, and `<view>-<width>-ortho.png` beside it, with the picture, stays on this PC; a review render carries the picture, and no generator step sends a review. `<view>-<width>.json` says which picture carries it. `gen_views_codex.py` reads that record, prints which it is (also in a dry run), and stops when the picture it would send carries the orthophoto and `to_generator` is not `true`, or when the record is missing while the project names an orthophoto. Set `to_generator: true` only when the picture's terms allow sending it out.
- **The scene file.** `--blend` packs the picture into the `.blend`; no generator step reads that file, but `--publish-blend` copies it to the folder people upload the model to, so the picture's terms decide that too.

## Photographs on walls

The photo-to-rhino skill writes `walls.json` beside its model: photographs of plain walls, each with the layer it belongs on and the place of its picture in the model (the format: that skill's `references/walls-sidecar.md`). `walls: {sidecar: <path>, to_generator: false}` in `render.yaml` lays them in Blender over each wall's own colour; only faces that look the wall's way take them. Mask, depth and line are as without them.

They show real places and other people's signs, so they stay on this PC unless the project says `to_generator: true`, in exactly that word. What holds them back, each by itself:

| Where | What it does |
|---|---|
| the final render | `<view>-<width>.png`, the picture the generator steps send, is rendered without them; `<view>-<width>-photos.png` has them (and the orthophoto) |
| the record `<view>-<width>.json` | says which picture carries them. `gen_views_codex.py` stops on a render that does, also after `walls` was taken out of `render.yaml`, and when the record is missing |
| the mark inside the picture file | every photograph of a wall and every render that shows one holds a line of text that says so; the enlargement and the grade pass it on. Every picture a generator step opens, as the render, sheet, site photo, reference, board picture, material reference or scene photo, is looked at for it first, and the run stops before anything is sent |
| `--publish-blend` | stops while `walls` is named: the scene file would hold the photographs |
| the work folder | gets a `.gitignore` of its own, so these renders do not enter git |

The mark is lost by a screenshot or by saving in another program: such a copy is the person's to keep back.

## Rules

- **Money.** Any generator call that is billed needs the user's approval each time, with the number of pictures and the cost said first. The Codex CLI's image generation used here runs inside its subscription and is written to the ledger with 0 credits; it still spends that subscription's allowance, so it too runs only on the user's word for that run. A different generator is a new question to the user.
- **Sending.** A generator step sends the pictures and the text out of this PC. Show its dry run first. A confidential project sends nothing (`render.yaml`).
- **Save first, then the ledger.** Every generated picture is saved into the project at once, beside its log and its prompt, and gets one row in the project's ledger (view, take, route, model, prompt, hash of the input, start and end, result, fail reason). A failed call gets a row too. Judge a run by its output files, not by its exit code.
- **Prompts** hold no film titles, directors, studios, real people or literal site names. Reference studios are quality targets and are never named in a prompt.
- **The model is read from a local copy, never in place.** The file is opened, not imported, from a copy on a plain local path; never on a file server and never the file a person has open. Nothing is written into the designers' model.
- **Never kill Rhino or Blender by process name.** A killed Rhino leaves lock files that open the team's files read-only. The meshing step runs its own windowless Rhino and ends it itself; the render runs its own Blender without a window, with factory settings, and it quits when done. If one hangs, stop only that process, by the id of the run that started it.
- **Review before final.** Low resolution and few samples (960 px, 16) to check views and materials; the full size only for the views that go to the generator.
- **Blender first and alone**, then the generator: not at the same time.
- **Pure picture.** No text, labels, signs, watermark or grain in a still.
- **What a person looks at**, because the tool does not: a wrong material, an added tree or object, small things at the frame's edge, a fine regular pattern laid on a plain surface, people's faces.
- **Rights.** The team's own renders and its own site photographs may go to the generator. Whether anyone else's picture may be a reference is the project's rule; read it there and do not decide it here.
- Outputs under `work\` and reference pictures stay out of git. `--publish-blend` copies the scene file into the folder people upload the model to: only on the user's word.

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

They were written in Python and stay in Python; none is rewritten in another language without the user's word.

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

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config files. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address, the folder the model is uploaded to) go into a local file that `SKILLS.md` names, here the `.env` beside `render.yaml`, not into `SKILLS.md` itself.

Values this skill needs: the path of the project's render folder (the one with `render.yaml`; every other value is in that folder, see The project's render folder), the names and the place of the finished pictures, and the project's rule on other people's pictures as references.

## Never

- Write into the Rhino model, or read it in place on a server.
- Kill Rhino or Blender by process name.
- Call a generator without the user's word for that run, or for a confidential project.
- Leave a generated picture unsaved or without its ledger row.
- Put a film title, a director, a studio, a real person or a literal site name into a prompt.
- Render at full size before the review renders are checked, or before the material board is agreed.
- Write into this skill's folder from a project run, or put a project's names and paths into it.
