# Playbook: from the download to the model

Rhino 8 with Grasshopper. Four components go onto the canvas in order and are wired. S is the skill's folder,
W a work folder of the project (never inside S).

Do not skip the **[check]** at the end of a step. The failures of this work mostly come quietly.

---

## 0. The data

**Continuous digital topographic map (연속수치지형도)**, from 국토정보플랫폼: `references/download.md` has the
steps from the sign-in to the files in the project's folder, and where to stop for the user's consent. Unzipped it
gives `N3A_*.shp`, `N3L_*.shp`, `N3P_*.shp`, each with `.dbf .shx .prj .cpg`.

**The site's parcels (연속지적도)**, two ways. Read SKILL.md, Data and licences, first: what the terms say.

1. *By the API, the usual way*, when `VWORLD_KEY` is in the 키 tab (`node <secret-store>/scripts/secret.mjs list`
   shows the names). One `--lot` for each parcel of the site, as an address or a PNU:

   ```
   node "<secret-store>/scripts/secret.mjs" run VWORLD_KEY VWORLD_DOMAIN -- python -B -X utf8 "S/scripts/parcels.py" fetch ^
       --lot "<address with the lot number>" --lot "<the next one>" --out "W/parcels"
   ```

   The parcels are asked for **in a plane coordinate system**: the belt the site lies in (5185 to 5188), or the one
   of `--crs`. Never ask for longitude and latitude and convert with a formula found somewhere (traps A5).
   `--around 50` adds the neighbours. The folder is then the cadastral importer's `folder`. An answer that was
   saved before goes through `parcels.py convert <file> --crs <the CRS it was asked in> --out "W/parcels"`.
2. *By download*: V-World's download service (it took over the national spatial data portal's downloads),
   `LSMD_CONT_LDREG_*.shp` per city or district. For a whole district, or without a key.

**For a terrain** include the contours `F0010000` (등고선) and the spot heights `F0020000` (표고점) when
downloading. Getting them later means downloading again.

The data is the user's and stays in the project. Never copy it into the skill folder or into a public
repository (SKILL.md, Data and licences).

> **[check]** Open a `.prj` and read `Central_Meridian`: `127.5` is EPSG:5179, the topographic map; `127.0` is
> EPSG:5186, the cadastral map. `Bessel` in `SPHEROID` is an old system: get the data again (traps A2).

---

## In one command, without a window

```
uv run --no-project --python 3.13 --with rhinoinside --with pythonnet python -X utf8 "S/scripts/site_model.py" ^
    --topo "<topographic folder>" --cadastral "<cadastral folder>" --query "45-6" --query "45-7" --out "W/site"
```

One `--query` for each parcel of the site. Without `--cadastral` the parcels come from V-World's API: put
`node "<secret-store>/scripts/secret.mjs" run VWORLD_KEY VWORLD_DOMAIN -- ` in front, and give addresses or PNUs. The
rest (`--around`, `--units`, `--anchor` to match an earlier model, `--flat`, `--ortho`, `--rules`) is in the script's
docstring.

**Keep the output folder out of git.** It receives the model, the parcels, the register's rows of a whole neighbourhood and
the picture with its coordinates. Add the folder to the project's `.gitignore` before the first run; the run checks this
and says so when the folder is open (`GIT does not ignore ...`, and `[git]` at the top of `site.txt`).

**The CRS** is the belt the map lies in (5185 to 5188) when `--crs` is left out: the system that drawings and the cadastral
map of the place are in. The topographic map's own, EPSG:5179, makes areas up to 0.08 % too small. Models made before
2026-12-14 without `--crs` are in 5179: match one with its `--crs` and `--anchor` together.

It writes `site.3dm`, `site.txt` (the reports and checks in Korean, for the person) and `site.json` (the same as
numbers). Each building stands on the lowest ground under its footprint; roads and a second copy of the parcels are
laid on the terrain, the first copy stays flat on Z = 0 for areas. A building's user text holds its map attributes,
`_높이`, `_높이출처` (how the height was found) and `_ground_m`.

> **[check]** Exit code 0 and no `!! 실패` in `site.txt`. 1: the files are there, a check failed: read it. 2: nothing
> was written; the message says why (a term that matches several parcels stops here, instead of a guess).
> Then show the user the model once: the checks cannot see whether the right place was asked for. `--views` (with
> `--with numpy --with pillow`) writes two pictures for this, without a Rhino window: `site-top.png`, from above with north
> up, over the orthophoto when there is one, and `site-axo.png`, from the south-east. The colours are the model's own:
> darker is a height from the register, orange a height in doubt, red the site. Give the user the files. An agent that
> opens them sends them to its model's provider: first `references/download.md`, its last section.

**Heights from the building register**: add `--heights`, with `DATA_GO_KR_KEY` in the `secret.mjs run` in front (and
`VWORLD_KEY VWORLD_DOMAIN` when the parcels come from the API too). The cadastral folder must hold the neighbours'
lots; without `--cadastral` they are fetched. How a building is matched:

| Step | Rule |
|---|---|
| 1. Its own lot (필지) | the lot under the building's centre; for a building of the site, every lot of the site. Footprint within 1.5 times and storeys within one (a tenth, for a tall one); two that fit alike with other heights: none is taken |
| 2. Attached lots (부속지번) | a building on several lots is registered under one of them, the representative lot. The register is asked which lots are attached to the representative lots around; one call a lot, only for those that could fit a building still without a row |
| 3. Road-name address (도로명주소) | the same road code and number in the map and the register |
| 4. Name (이름) | the same name, the same storeys and a footprint within 1.25 times |
| For 2 to 4 | the storeys must be the same (a tenth for a tall one), the footprint must fit, and exactly one row and one building must fit each other. A wall-less building is left out: a canopy shares its address with the building beside it |
| Stated height | used when it is there and comes to 2 to 10 m a storey |
| Everything else | stays storeys times a storey height, with the reason counted in `site.txt` |

**A height that is there but not used.** When the register states a height more than 3 m from the estimate on the
building's lots or address, and the rules above do not tie it to the building, the estimate stays. The building is then
orange in the model, carries `_대장에_있는_다른높이`, and is listed under `[먼저 볼 것]` at the top of `site.txt`; the run
ends with `LOOK AT n buildings`. The exit code is still 0: nothing failed, but the model is not finished. Most of them
are buildings newer than the map (a tower where the map has a site office) or a wrong storey count in the map.

The answers are kept in `register.json` beside the model for 30 days, so that a second run asks nothing. A whole
neighbourhood is asked for at once when that takes fewer calls than its lots; `--max-calls` (100) is the limit of a run.

> **[check]** `[먼저 볼 것]` in `site.txt`: show the user that list and ask what stands there; never settle it alone. Then
> `[건물 높이]`: how many came from the register, and why the others did not, wall-less buildings apart. Compare the
> tallest building with what the user knows.

**With the institute's orthophoto, in one run** (first what `references/orthophoto.md`, What follows for this skill, point
2 says to tell the user): add `--picture "<the sheet's TIFF>" --picture-credit "<source line>"`, and `--with pillow` to
the `uv run`. `ortho.py sheets` names the sheet to download; its XML stays beside the picture. The order when no points
are known yet:

1. Run with `--picture`. The picture is placed by its sheet number and can lie about a metre off; the run ends with
   `LOOK AT the picture`.
2. Pick two or more points on the ground, far apart, that can be found in the picture (its pixel column and row in the
   TIFF, not in the cut-out) and on the map or a drawing of the place (metres from the anchor).
3. Run again with `--force`, a `--picture-check <col>,<row>=<x>,<y>` for each, and `--picture-shift`. The register's and
   the API's answers are not asked for again when `--cadastral` names the parcels of the first run (`W/site/parcels`).

A picture with coordinates, or one placed by hand: step 8, then `--ortho "<ortho.json>"`. That needs the terrain's extent
(`terrain_extent_m` in `site.json`), so the model is made once before and once after.

> **[check]** `[정사영상]` in `site.txt`: the largest error at the points, without `!!`.

The steps below do the same by hand on a Grasshopper canvas, for a person who wants to see and change them.

---

## 1. Build and test, before the canvas

```
python -X utf8 "S/scripts/build.py" --out "W/site-to-rhino"
python -X utf8 "S/scripts/selftest.py" --topo "<topographic folder>" --cadastral "<cadastral folder>" --query "<lot>"
```

`build.py` writes `W/site-to-rhino/1_importer.py`, the importer with its dictionary packed in. That copy is the
one to paste; the source in `S/components` refuses to run (traps C6). `selftest.py` first runs everything on
made-up data and then the same checks on the user's folders, read only.

> **[check]** `all passed`. A failure on the user's folders with a pass on the made-up data is a property of
> that download (a missing layer, an old CRS): read the failing line.

---

## 2. The importer

### With Wireify

```
create_python_component  {"runtime": "CPython3"}
set_io                   the "1_importer" block of S/components/io.json as it is (plus the id)
set_source               the content of W/site-to-rhino/1_importer.py
```

> The source is about 40 KB. **Do not pass it as a command-line argument**: Windows' limit on a command line
> stops it (traps C5). POST it to the MCP server over HTTP, or pass the file's path.

### By hand

1. Put a **Python 3 Script** component on the canvas.
2. Open `W/site-to-rhino/1_importer.py` and paste all of it. (Wireify adds the first line `#! python 3` itself;
   by hand it **must be typed**.)
3. Make the inputs and outputs as `io.json` says: name, order, access (item, list, tree) and type hint. Add them
   with the zoom-in icon, then right-click each for Access and Type hint.

Whether the `rhino` MCP's Grasshopper tools can create a script component and set its source and type hints was
not tried from this skill. Until it is, treat that route as "by hand" and check every type hint on the canvas.

### Wiring

`folder` takes the folder of the .shp files: a Panel with the path, or a `File Path` parameter naming one `.shp`
(its folder is used).

> **[check]** Wire `info` to a Panel:
> - the `좌표계` line names the EPSG you expect
> - the `단위` line's factor fits the document (a mm document: `1 m -> 1000`)
> - in `피처 N개 -> 지오메트리 M개` the skip count is 0
>
> `menu` on a Panel shows everything the folder holds and what each attribute means.

---

## 3. The layer check list

Wire a Boolean Toggle to `make_list` and switch it to **True once**.

A Value List named `레이어 선택` appears, wired to `pick`. Its entries read like `교통 · 도로중심선 (선)`, all
ticked at first. Untick what is not needed.

For another folder switch it on once more (the same folder makes no second list).

`pick` also takes typed text: `건물`, `도로중심선`, `인도`, or a category alone (`교통`).

> **[check]** Untick a few and see the `layer` output shrink. The anchor in `info` **must not change**
> (traps A3).

---

## 4. Two folders: one CRS, one anchor

To overlay another folder (the cadastral map), copy the importer and change only `folder`. Then wire **two more
wires, always**:

```
importer A (the reference).origin  ->  importer B.anchor
importer A (the reference).epsg    ->  importer B.crs
```

B reprojects from its own `.prj` (5186) into A's CRS (5179) and uses A's anchor. When A's folder or anchor
changes, B follows.

**Without these two wires each takes its own origin and they drift apart.** It is the most common failure of
this whole work.

> **[check]** B's `info` holds lines like:
> ```
> 앵커     E <the same as A>   (사용자 지정)
> 좌표계 처리
>   <file> (EPSG:5186 중부원점 -> EPSG:5179 UTM-K (통합) 재투영)
> ```
> And look in the viewport: the two data sets' bounding boxes must sit where the land says they do.

---

## 5. Finding the site (2_site)

1. A Python 3 component, `S/components/2_site.py`, the `2_site` block of `io.json`.
2. Wire:
   - the cadastral importer's `geo` / `attr` -> `parcel` / `parcel_attr`
   - the topographic importer's `geo` / `attr` -> `topo` / `topo_attr`
3. A Panel with the lot number -> `query`.

`query` takes:

| Example | What |
|---|---|
| `45-6` | a lot number |
| `새말동2가 45-6` | an address (the digit in the neighbourhood's name is ignored) |
| `9999010100100450006` | a PNU, 19 digits |
| `한빛빌딩` | a building name: the parcel that holds that building |

**A site of several parcels**: one line in the Panel for each. Together they are one site: a building that stands
across two of them belongs to it, and buildings, roads and surroundings come once. When **one** line alone matches
several parcels, all are sent out and `report` names the line and says how to narrow it down (a legal-dong code in
front, `9999010100 45-6`, or the PNU).

> **[check]** `report` shows each parcel (lot, PNU, area, coordinates), then the site: parcels, total area, buildings.
> - `site` holds one curve for a plain parcel, more for one of several parts; `bldg` as many as expected.
>   **`site` empty without an error**: suspect the type hint (traps C1).
> - `지형도 대조` is how far a building of the topographic map sticks out over the edge of the parcels: the two
>   maps against each other. Up to 2 m passes. That number is this skill's own, not an official tolerance: the map
>   is 1:5,000 and the continuous cadastral map is joined from sheets. Above it the report says `!!`: a missing
>   parcel, a missing wire (step 4), or a cadastral map that lies off there. Look in the Top view.
> - `!! … 하나에 N개 필지`: narrow the search before anything else; the buildings listed belong to all N.

---

## 6. Masses (3_mass)

1. A Python 3 component, `S/components/3_mass.py`, the `3_mass` block of `io.json`.
2. Wire one of two, by purpose:

   **The whole sheet**: the importer's `geo` / `attr` -> `bldg` / `attr` (it filters the layers itself).

   **Around the site only**: 2_site's `ctx` / `ctx_attr` -> `bldg` / `attr` (2_site's `radius` sets how far; a
   Number Slider is handy).

3. Storey heights are changed in `rules`: `BDS002=4.2`.

> **[check]** Three things, always.
> 1. **The bounding box of `mass` starts at Z = 0.** Negative means the extrusion went down (traps B1).
> 2. The `건너뜀` line of `report`: layers that are no buildings were left out.
> 3. `적용한 층고` in `report`: which code gave which height to how many. 3.3 m for all means the attributes
>    are not read (traps C2).

---

## 7. Terrain (4_terrain)

1. A Python 3 component, `S/components/4_terrain.py`, the `4_terrain` block of `io.json`.
2. Wire:
   - the topographic importer's `geo` / `attr` -> `topo` / `topo_attr`
   - 2_site's `site` -> `site`, and a number of metres -> `radius` (how far around the site)
   - the topographic importer's `origin` / `epsg` -> `anchor` / `crs`
3. `step` (default 5 m) sets how close the points along a contour lie. Larger is lighter.

The building masses stand on Z = 0, the terrain has real heights: in a model that shows both, move the masses
up to the terrain or keep the terrain as a separate layer for the setting. The components do not seat buildings on
the terrain; `site_model.py` does.

> **[check]** `report`:
> - `등고선` and `표고점` counts are not 0 (0 means the two layers were not downloaded, step 0)
> - the `높이` range is the land's real one, in metres above sea level
> - no `!!` line
>
> The `범위` line ends with the four numbers for the next step.

---

## 8. A picture on the terrain (orthophoto)

Where a picture may come from, and what its terms allow, is `references/orthophoto.md`. Read it first: most
map services do not allow their pictures in a model.

**A picture with coordinates** (a GeoTIFF, or a picture with a world file `.tfw` / `.jgw` / `.pgw`):

```
uv run --no-project --with pillow python -X utf8 "S/scripts/ortho.py" info "<picture>" [--crs 5186]
uv run --no-project --with pillow python -X utf8 "S/scripts/ortho.py" crop "<picture>" [--crs 5186] ^
    --model-crs <importer epsg> --anchor <importer origin E N> --extent <the four numbers of 4_terrain> ^
    --out "W/site-to-rhino/ortho" --credit "<source line>"
```

`--crs` is needed when the picture does not name its CRS (a world file never does).

**A picture of one whole 1:5,000 sheet without coordinates** (the institute's orthophoto; first tell the user what `references/orthophoto.md`, What follows for this skill, point 2 says):
`ortho.py sheet` places it by its sheet number; `references/orthophoto.md` has the command. Give `--check` points:
by the number alone it was 1 m off on a real sheet.

**Any other picture without coordinates**: pick two or more points, far apart, that can be found in the picture and in
the model (building corners, a road crossing), three or four to catch a wrong pick. For each: its pixel column
and row in the picture, and its place in the model in metres from the anchor (a point's Rhino coordinates
divided by the unit factor of `info`):

```
uv run --no-project --with pillow python -X utf8 "S/scripts/ortho.py" fit "<picture>" ^
    --pair <col>,<row>=<x>,<y> --pair <col>,<row>=<x>,<y> --pair ... ^
    --model-crs <importer epsg> --anchor <E N> --extent <the four numbers> --out "W/site-to-rhino/ortho"
```

Both write `ortho.jpg` and `ortho.json`. Then on the canvas: a Panel with the path of `ortho.json` -> `ortho`,
and a Toggle -> `bake`. Bake puts the mesh on layer `site-to-rhino::terrain` with a material that shows the
picture; switch the viewport to Rendered to see it. Baking again replaces the mesh that component baked before.

> **[check]**
> - `ortho.py` prints `max_residual_m`: below half of `pixel_size_m`. Larger: a smaller extent.
> - `fit` prints each pair's error in metres: all small, and no pair far off.
> - `sheet` prints the move its points have in common, and no `WARNING` (over 0.5 m) after `--shift`.
> - `4_terrain`'s `report` has no `사진 밖` line.
> - In the viewport, Top view: building footprints of the map lie on the buildings of the picture, at two far
>   corners of the site. A constant shift means a wrong anchor (traps F1); a fit at one corner only means the
>   turn was lost (traps F2).

Limits: SKILL.md, Limits.

---

## 9. Into Blender

SKILL.md, Into Blender, says what must hold. `scripts/blender_check.py` is the worked example of both ways to
show the picture there.

---

## 10. The wiring, whole

```
                         ┌─ menu ──► Panel (the folder's catalogue)
File Path ─► folder      │─ info ──► Panel (CRS, anchor)
Toggle ──► make_list     │─ geo ───┬──────────────► 2_site.topo      ─► 4_terrain.topo
                         │─ attr ──┼──────────────► 2_site.topo_attr ─► 4_terrain.topo_attr
 [topographic importer]  │─ origin ┼──┬───────────────────────────────► 4_terrain.anchor
                         └─ epsg ──┼─┬┼───────────────────────────────► 4_terrain.crs
                                   │ ││
File Path ─► folder ───────────────┘ ││
       crs ◄─────────────────────────┘│
    anchor ◄──────────────────────────┘
                         ┌─ geo ───────────────────► 2_site.parcel
 [cadastral importer]    └─ attr ──────────────────► 2_site.parcel_attr

Panel("45-6") ─► query      ┌─ report ──► Panel
Slider ────────► radius     │─ site ────► (the site's boundary) ─► 4_terrain.site
        [2_site]            │─ bldg ────► (buildings on it)
                            │─ road ────► (roads near it)
                            │─ ctx ─────┬─► 3_mass.bldg
                            └─ ctx_attr ┴─► 3_mass.attr

        [3_mass] ─► mass ──► (solids of the surroundings)
                 └─ canopy ► (wall-less buildings, usually off)

Panel(ortho.json) ─► ortho   ┌─ mesh ───► (terrain)
Toggle ────────────► bake    │─ extent ─► (the four numbers for ortho.py)
        [4_terrain]          └─ report ─► Panel
```

---

## 11. Changing and extending

### The dictionary
Edit a copy of `S/data/ngii_spec.json`, then build with it:
```
python -X utf8 "S/scripts/build.py" --spec "<the edited copy>" --out "W/site-to-rhino"
```
A fix that everyone should get goes into the skill's own file, in the repository the skill is published from.

### The dictionary again from the specification PDF
```
uv run --no-project --with pypdf python -X utf8 "S/scripts/parse_spec.py" --pdf "<설명서.pdf>" --text "W/spec.txt"
python -X utf8 "S/scripts/parse_spec.py" --text "W/spec.txt" --out "W/ngii_spec.json"
```
SKILL.md, Data and licences, says where the PDF is published. Run on that PDF on 2026-12-10 this gave the
shipped dictionary again, the same counts and values, but for a space in four names (the PDF reader's version
decides where a line break becomes a space).

### A component was changed: before the canvas
```
python -X utf8 "S/scripts/selftest.py"
```
It runs the component sources **as they are**, without Rhino, and catches regressions of parsing, coordinates,
counting and texture coordinates. With Rhino 8 on the PC, `scripts/rhino_check.py` then runs the same sources on
the real RhinoCommon without a window (its docstring has the command). What only a live canvas shows stays:
type hints and wires (traps C1 to C4).

### On the canvas
- **`set_io` cuts the wires of outputs.** Record the recipients with `introspect_component` before changing an
  output and wire them again (traps C3).
- **The canvas is the user's document.** Make no diagnostic components. To see a value, put one `print()` into
  the script (it lands in `out`), look, and take it out again. `out` is reserved: never declare or assign it
  (traps C4).
