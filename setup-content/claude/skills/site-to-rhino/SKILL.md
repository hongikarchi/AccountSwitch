---
name: site-to-rhino
description: Site to Rhino. Brings the Korean national map data of a site into Rhino 8 and Grasshopper with a tested set of four Python script components - reads the SHP files of 국토지리정보원's 연속수치지형도 and of the 연속지적도, tells the plane coordinate system from the .prj (EPSG:5179 UTM-K, 5185 to 5188) and reprojects, reads the text encoding from the .cpg, explains the ministry's layer and code abbreviations in Korean, gets the site's parcels from V-World's data API in a plane coordinate system, finds them by lot number, address, PNU or building name, raises the surrounding buildings as masses from their storeys, builds a terrain mesh from contours and spot heights, and lays an aerial picture (orthophoto) the user has the right to use onto that terrain by world coordinates. Says what must hold for the textured terrain to reach Blender. Use for 국토부 SHP, 국토정보플랫폼, 수치지형도, 연속지적도, 지번으로 대지 찾기, PNU, 대지 분석, 규모검토, 주변 건물 매스, 지형 만들기, 등고선, 항공사진 입히기, 정사영상, or any request to put a Korean site into Rhino. The set is tested; do not write it again from nothing.
---

# Site to Rhino

Four Grasshopper script components, a dictionary of the map's layers and codes, the tools that build and test them,
and one command that runs them without a window. Start from this set and change only what the task needs.

**Which way**: `scripts/site_model.py` is the usual one: map folder and parcels in, a checked `.3dm` out, no Rhino
window and no canvas (playbook, In one command). The canvas is for a person who wants to see and adjust the steps.
Both run the same component sources.

| File | What |
|---|---|
| `components/1_importer.py` | SHP folder to curves and points, with the attributes of each item beside it. The source without its dictionary; `scripts/build.py` makes the copy to paste |
| `components/2_site.py` | The site's parcels, one or several, by lot number, address, PNU or building name; buildings, roads and surroundings of them together |
| `components/3_mass.py` | Buildings as solids, storeys times a storey height by structure |
| `components/4_terrain.py` | Terrain mesh from contours and spot heights, with a picture on it |
| `components/io.json` | The exact inputs and outputs of the four, and the wires between them |
| `data/ngii_spec.json` | The dictionary: 107 layers, 66 attribute fields, 503 code values, 423 unified codes |
| `scripts/site_model.py` | **The site as a `.3dm` in one command**: terrain, parcels, buildings seated on the terrain, roads, the orthophoto when asked (`--picture`), and a record of the checks |
| `scripts/views.py` | Two pictures of the finished model, from above and from an angle, without a window; used by `site_model.py --views` |
| `scripts/register.py` | Building heights from the building register (건축물대장 API), matched to the map's buildings; used by `site_model.py --heights` |
| `scripts/rhino_host.py` | Rhino 8 without a window, in which `site_model.py` and `rhino_check.py` run the components |
| `scripts/build.py` | Packs the dictionary into the importer |
| `scripts/parcels.py` | The site's parcels from V-World's data API, asked for in a plane CRS, as GeoJSON and as SHP for the importer; also converts an answer saved earlier |
| `scripts/shp_write.py` | Writes a shapefile set; used by `parcels.py` and `fixtures.py` |
| `scripts/ortho.py` | A picture of the site to `ortho.jpg` and `ortho.json` for 4_terrain: by its own coordinates, its map sheet's number, or picked points |
| `scripts/selftest.py`, `gh_stubs.py`, `fixtures.py` | The checks without Rhino, on made-up map data |
| `scripts/rhino_check.py`, `blender_check.py` | The same sources on the real Rhino without a window, and the terrain's picture in Blender |
| `scripts/parse_spec.py` | The dictionary again from the specification PDF |

## Requirements

- Rhino 8 (SR18 or later) with Grasshopper. The components are Python 3 script components (`#! python 3`) and
  need no package: they parse shp, dbf, cpg and prj themselves.
- Python 3 for the scripts. `build.py`, `parcels.py`, `selftest.py` and `parse_spec.py --text` need nothing else;
  `ortho.py` needs Pillow, `site_model.py --views` numpy and Pillow, `parse_spec.py --pdf` needs pypdf: run those through `uv run --no-project --with …`
  as `references/playbook.md` writes them.
- The map data: the topographic map is downloaded, the parcels come from the API or a download (playbook,
  step 0). The skill ships none.
- For `parcels.py fetch` the user's own V-World key, entered in AccountSwitch's 키 tab (`VWORLD_KEY`, and
  `VWORLD_DOMAIN` when the key is bound to an address) and read only through the `secret-store` skill. For
  `site_model.py --heights` the same with `DATA_GO_KR_KEY`, whose account has applied for 건축물대장정보 서비스.

S is this skill's folder. **Nothing is written into S**: every tool takes `--out` and refuses a folder inside
S. The pasteable importer, pictures and models go into the project's work folder. Python's own `__pycache__` too:
a script that imports another sets `sys.dont_write_bytecode` before it, so the commands need no flag.

## Read in this order

1. `references/traps.md` **first**. The failures of this work mostly come without an error. When the symptom
   is listed there, the search for its cause can be skipped.
2. `references/playbook.md`: the steps, and how each one is checked.
3. `components/io.json`: the inputs and outputs, to be set exactly.
4. `references/orthophoto.md` before any picture is put on a terrain.
5. `references/download.md` when the map has to be fetched from 국토정보플랫폼 first. The agent does the steps; the
   application form (birth date, purpose, consent) stays the user's.
6. `references/street-view.md` when the model should show how the street looks (fronts, shops, trees, poles). It says
   which services an agent may look at; two of the four forbid it. Detailed fronts, signs and roofs from photographs are the
   `photo-to-rhino` skill's, which starts from this skill's model.

## Six rules

Breaking one gives a **wrong result without an error**.

1. **Never assume the coordinate system.** Read the `.prj` (`Central_Meridian` and the rest). It differs by
   product: the topographic map is EPSG:5179 (UTM-K, central meridian 127.5, scale 0.9996), the cadastral map
   EPSG:5186 (central belt, 127.0, scale 1.0).
2. **Never assume the encoding.** Read the `.cpg`. "The ministry's files are cp949" is a wrong belief: the
   topographic map is UTF-8, the cadastral map EUC-KR.
3. **One anchor for the whole folder, once.** Coordinates must not move when the layer filter changes. With
   two or more importers, **always** wire `origin` to `anchor` and `epsg` to `crs`. The terrain and its
   picture take the same two wires.
4. **A geometry input gets the type hint `Curve`.** Without it the value arrives as `System.Guid` and the
   result is quietly empty. The hint `object` does not pass geometry through.
5. **A geometry output gets an attribute output beside it, item for item.** Without it nothing downstream
   can read the attributes and falls to defaults (every building one storey high).
6. **Turn the curve counter-clockwise before extruding.** A shapefile's outer ring runs clockwise, so an
   extrusion as it is goes underground.

## How to work

- **Test before the canvas**: `python -X utf8 "S/scripts/selftest.py"`, then again with the user's folders
  (`--topo`, `--cadastral`, `--query`). `gh_stubs.py` stands in for Rhino and Grasshopper, so the component
  sources run as they are. Parsing, coordinates, counting and texture coordinates are caught there. The
  canvas then has to show only what Rhino itself does: the extrusion's direction and how values are passed
  into a script.
- **"No error" is not success.** Check each time: the number of results, the bounding box (the Z range above
  all), and that the branches of paired trees have equal lengths.
- **`set_io` cuts the wires of outputs.** Before changing an output, record its recipients
  (`introspect_component`) and wire them again.
- **The canvas is the user's document.** Make no diagnostic components. To see a value, put one `print()`
  into the script (it lands in `out`), look, and take it out. `out` is reserved: never declare or assign it.
- The importer's source is about 40 KB once built. **Passed as a command-line argument it hits Windows'
  limit**: POST it over HTTP or pass the file's path.
- A change to a component is made in `components/`, tested with `selftest.py`, and only then pasted. A change
  to the dictionary is followed by `build.py`.

Placing the components: the set was proven on a live canvas with Wireify, an MCP server for Grasshopper, and
by hand; the playbook has both. The `rhino` and `cordyceps` tools (a project gets them
through the `mcp-in-project` skill) were not tried for creating script components with type hints: until someone has, use the by-hand path and check every hint.

## Limits

Tell the user; do not hide them.

- **Building heights are estimates**: storeys times a storey height. The map holds storeys only. With
  `site_model.py --heights` the buildings that can be matched with certainty take the height the building register
  states; it is empty there for many older buildings, and those stay estimates. `_높이출처` on each building and the
  record say which is which: pass that on to the user with the count.
- **The map can be older than the city.** A tower finished after the map was drawn stands in the model as the one-storey
  site office the map holds. With `--heights` such buildings are listed first in `site.txt` and orange in the model
  (playbook): "every check passed" does not mean that the list is empty. Without `--heights` nothing tells.
- **The terrain is as coarse as the map**: contours every 5 m and a few spot heights on a 1:5,000 map. It
  shows the slope of the land, not kerbs, walls or cuts. Its height at one place hardly depends on the radius any more (traps
  F4), except where the map's data ends inside it. `3_mass` leaves the masses on Z = 0; `site_model.py`
  moves each up to the lowest ground under its footprint, which is an estimate from that coarse terrain.
- **Old Bessel systems (EPSG:5174 and its kin) are detected and warned about, not shifted.** Get the data
  again in a Korea 2000 system.
- **`rdnm` is a road-name address code, not a name.** A separate table is needed for names.
- **The picture** is at best 25 cm a pixel from public sources and lies flat on the terrain. Placed by its sheet number
  alone it was about 1 m off on a real sheet; with two or more check points, one pixel. The numbers are in
  `references/orthophoto.md`.

## Data and licences

- **The dictionary** `data/ngii_spec.json` was taken from 국토지리정보원's specification of the map. Its
  source line, which stays with every copy:

  > 본 저작물은 '국토교통부 국토지리정보원'에서 '2014년' 작성하여 공개한 '연속수치지형도 데이터 설명서
  > Ver 5.1.1(전국 연속수치지형도 코드 및 레이어 설명서)'을 이용하였으며, 해당 저작물은 '국토지리정보원,
  > https://www.ngii.go.kr/kor/contents/view.do?sq=619&board_code=contents_data'에서 무료로 다운받으실 수
  > 있습니다.

  Checked 2026-12-10: the page and the PDF carry **no open-licence (공공누리) mark**. The dictionary is
  shipped on the Copyright Act's article 24-2 (a work the state made and published may be used without
  permission) with the source named as article 37 asks. The institute's own policy page
  (`https://www.ngii.go.kr/kor/content.do?sq=261`) says to ask its department for material without a mark, so
  a doubt remains that only the institute can remove. Do not describe the dictionary as released under an
  open-licence type. Whoever must not rely on this deletes the file and builds the dictionary from the PDF
  (playbook, step 11): the parser is shipped for that.
- **Parcels from V-World's data API: the published terms do not agree** (checked 2026-12-14). The public data
  portal lists the 2D data API as free and 공공누리 제1유형, use with the source named
  (`https://www.data.go.kr/data/15140372/openapi.do`). V-World's own terms, article 19, say that data of the
  platform may not be saved without permission, except download items that carry a licence of their own
  (`https://www.vworld.kr/v4po_prcint_a001.do`). `parcels.py` saves the parcels of one site. Tell the user
  this before the first fetch in a project. Who must not rely on the portal's line takes the download instead.
  (The user this skill was made for decided on 2026-12-14, for their own projects, to use the API as it is
  described here. Others decide for themselves.)
  Either way: fetch only the site and what it needs around it, keep the files inside the project, and name the
  source (국토교통부, 브이월드).
- **The building register** (국토교통부, 건축HUB 건축물대장정보 서비스): free, use without limits
  (`https://www.data.go.kr/data/15134735/openapi.do`, read 2026-12-14). Calls are counted per day for each key.
- **No map data is shipped, and none goes into a public place.** The cadastral map's download is released under
  non-commercial, no-derivatives terms (공공누리 4유형), and the topographic map, though openly licensed,
  falls under the spatial data law's limits on taking map data abroad. The fixtures of the tests are made up
  in the same schema; the lot, the neighbourhood and the building names in them and in the examples do not
  exist. Never replace them with a project's real ones.
- **Coordinates with heights or with a fine picture stay inside the project**: `references/orthophoto.md`,
  What follows for this skill.
- **Off servers abroad unless the user decides otherwise for the project.** Original map files, aerial picture files and
  pictures with coordinates stay off them (a share page, cloud storage, a repository host); for models made from them the
  user is asked. Once for a project, with the answer in its working notes: the last section of `references/download.md`,
  with the law's text.
- **A key never goes into a file, a chat line or a log.** The `secret-store` skill says how a key is read;
  `parcels.py` takes it from the environment only and leaves the request address out of every message.

## Into Blender

No separate skill. Checked 2026-12-10 against the `rhino-to-render` skill (its SKILL.md, "From Rhino to
Blender: what is kept"): Blender does not read the `.3dm`. That skill writes, per layer, the vertices and
faces of each mesh (in metres, in the file's own frame, a mesh object as it is) and Blender gives materials
anew by layer name, laid by box projection. **Texture coordinates and image textures are not carried**, on
purpose, so the terrain arrives as its shape. The shape survives when the project's `render.yaml` names the
layer (`terrain.layers: ["site-to-rhino::terrain"]`).

**The picture reaches the render through the sidecar, not through the mesh.** `rhino-to-render` reads the
sidecar when the project's `render.yaml` names it (its `ortho` setting; that skill says how) and lays the
picture on the terrain again in Blender. Without that setting the terrain is rendered as plain ground.

What this skill hands over so that a reader can lay the picture again is the sidecar `ortho.json` beside
`ortho.jpg` (format `site-to-rhino/ortho`, version 1, in `references/orthophoto.md`): the picture's file, the
layer of the mesh, and six numbers that are a flat projection along Z in the model's metres. For the picture
to survive on any path into Blender, these must hold:

1. The terrain is a mesh on its own layer (the sidecar's `layer`, `site-to-rhino::terrain`, as `bake` makes
   it), not joined with anything else.
2. The mesh keeps the model's frame: no move to the origin, no turn, before or after the export. A uniform
   change of unit is fine: the sidecar is in metres, as `rhino-to-render`'s meshes are.
3. `ortho.jpg` and `ortho.json` travel together, beside the model or where the project's settings say.
4. In Blender the terrain's material computes the picture's place from each point's own X and Y with the
   sidecar's `uv` (`u = a*x + b*y + c`, `v = d*x + e*y + f`), instead of a box projection.
   `picture_material()` in `scripts/blender_check.py` is that material; a reader needs nothing else.
5. **The picture's terms allow where the render goes.** A render that shows the picture is a published
   image of it, and a render handed to an image generator sends the picture off the PC. `rhino-to-render`
   keeps the picture out of what it sends to a generator unless the project turns that on, for this reason.
   Use the textured terrain for views inside the office unless the source's line in
   `references/orthophoto.md` allows more.

A path that carries texture coordinates (OBJ, FBX, glTF, USD of the terrain alone) needs 3 and 5 only: part A
of the same script. Both ways were run in Blender without a window on the made-up terrain, the second on a
mesh of bare vertices and faces named after its layer, with the sidecar as the only other input: the two
renders are the same picture, pixel for pixel to one shade of 255. `rhino-to-render` reads the sidecar the
second way.

## What was run, and what was not

| Check | Shows | State on 2026-12-10 |
|---|---|---|
| `selftest.py` | Parsing, CRS and encoding, anchor, parcel search, counts, texture arithmetic, on stand-ins | Passes on the made-up data and passed on a real download |
| `parcels.py fetch` | Real answers of V-World: two lots of a public place by address, in EPSG:5186 and 5179, with neighbours (103 parcels), then read by the importer and `2_site` on stand-ins | Passed 2026-12-14. Placing against a surveyed drawing was measured in a real project: traps A5 |
| `rhino_check.py` | The same sources on the real RhinoCommon (Rhino.Inside, no window): real extrusions and solids, Rhino's triangulation, a baked mesh with material in a `.3dm` | Passed on Rhino 8 |
| `blender_check.py` | The picture in Blender: by the mesh's texture coordinates, and from the sidecar alone on bare vertices and faces | Passed on Blender 5 without a window |
| `ortho.py sheet` | The institute's 25 cm orthophoto of one sheet, by its own metadata, against four points of a 1:1,000 drawing (2026-12-14) | About a metre off by the sheet's number alone; about one pixel after `--shift`. One sheet only |
| `site_model.py` | From the two map folders to a `.3dm` that is read back and checked, as `rhino_check.py` section 7 and from the command line | Passed on Rhino 8 on 2026-12-14, on made-up data: 8 s, and 18 s for a sheet of 20,000 buildings. Also passed on a real download: under a minute with every fetch. Parcels, building outlines and roads lay where the maps have them |
| `register.py` | The matching on made-up buildings, and through `site_model.py` on Rhino 8; then on a real download | Passed. Heights taken from the register agreed with other sources; many buildings stay estimates, because the register has no height, no row, or a row that does not fit. Those are marked, and the doubtful ones are listed to look at |
| A live Grasshopper canvas | How values are passed into a script component (traps C1 to C4), the Value List of `make_list`, the wires | Components 1 to 3: proven by the source set. **`4_terrain`, the `_xyz` attribute of points, and `bake` on a live document were not run on a canvas** |

When 4_terrain runs on a canvas for the first time, go through its `[check]` lines in the playbook and add
what turns up to `references/traps.md`.

## Languages

`code-manager`'s `references/languages.md` asks for the record when a part is Python.

| Part | Language | Why |
|---|---|---|
| `components/` | Python 3 | The host requires it: a Script component of Rhino 8's Grasshopper, run in one document, with no plugin to install |
| `scripts/` | Python 3 | Tools of that part: they run the component sources unchanged (stand-ins, Rhino.Inside, Blender's own Python) and pack the importer. `parcels.py` writes what the importer reads, and is tested by running the importer on it. `ortho.py` is kept in the same language so that its arithmetic and the component's are tested together; it uses Pillow for reading and writing pictures |

## What the project provides

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md
says): the folder downloads go to, the folders of the topographic and the cadastral map in it, the site's lot or PNU, the work folder for
the built importer and the picture, and the picture's source and credit line. Read that file first. When a
value is missing, ask once and write it there. Paths that must stay off a shared repository go into a local
file that `SKILLS.md` names. The download itself stays out of git.

## Never

- Never write the set again from nothing, and never "fix" a rule of Six rules away because no error shows.
- Never write into the skill folder, and never paste the unbuilt importer.
- Never fetch tiles or pictures from a map service, keep a capture of its screen, use one as a texture, collect from it in
  bulk, or use a key that is not the user's. Never read Kakao's or Google's street view yourself, since their terms forbid
  a program to: the person looks there. Naver's and V-World's you read without asking, place by place
  (`references/street-view.md`).
  (The parcels of V-World's data API are no picture: Data and licences.)
- Never send map files, aerial pictures or models made from them to a server abroad without the user's decision for that
  project (Data and licences).
- Never put real map data, a real lot or address of a project, `ortho.json`, or a terrain in real
  coordinates into a public repository or page.
- Never leave diagnostic components on the user's canvas.
- Never start or close the user's Rhino for a check; `rhino_check.py` loads its own Rhino inside Python and
  opens no document of the user's.
