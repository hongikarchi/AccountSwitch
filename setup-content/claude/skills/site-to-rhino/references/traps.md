# Traps: the mistakes this work has already made

Sections A to E were each met and fixed on a live Grasshopper canvas, except A5 and B4, which came from real use of
the cadastral map without a canvas. Section F came with the terrain and the
orthophoto and says where each was measured. Most of them raise no error and give a wrong result quietly, which is
what makes them dangerous; those are marked ★.

Skim this file before debugging. When the symptom is here, the search for the cause can be skipped.

---

## A. Coordinates and fit

### A1. The importer takes a new origin for every file ★ the most common

**Symptom** Buildings, roads and pavements lie tens of metres apart. It looks like a wrong CRS.

**Cause** Urbano's `Import SHP File` reprojects a shapefile to UTM 52N and then takes *that file's own*
`(minLat, minLon)` as its local origin. Each file covers another area, so each has another lower-left corner.
Measured: the pavement layer (`N3L_A0033320`) lay **70.5 m** from the building layer.

**Fix**
- Quick: wire the first importer's `Coordinate Reference` **output** into the **input** of the same name of the
  others. The origin is then shared.
- Proper: use this set's importer. It computes one anchor for the *whole folder*.

**The same trap again** Two importers of this set each take their own anchor too. Always wire
`origin` -> `anchor` and `epsg` -> `crs`.

---

### A2. Each product has its own CRS

**Symptom** An importer set up for the topographic map puts the cadastral map somewhere else.

**Cause**

| Product | EPSG | Central meridian | Scale factor | False easting / northing | .cpg |
|---|---|---|---|---|---|
| 연속수치지형도 (continuous digital topographic map) | **5179** UTM-K | 127.5 | 0.9996 | 1,000,000 / 2,000,000 | UTF-8 |
| 연속지적도 (continuous cadastral map) | **5186** central belt | 127.0 | 1.0 | 200,000 / 600,000 | **EUC-KR** |

Between the two there is also a **turn of about 0.30 degrees**, the difference of their grid convergence.

**Fix** Read `PARAMETER["Central_Meridian"...]` and the others from the `.prj` and decide from them.
The Korea 2000 systems share the GRS80 datum, so an inverse and a forward TM projection are enough, to below a
millimetre.

**Mind** A `SPHEROID` of Bessel means an old system (5174 and the like). It needs a datum shift (about 100 to
200 m), which this set does **not** do: it warns and leaves the coordinates. Get the data again.

---

### A3. The anchor moves with the filter

**Symptom** One layer was left out and everything moved.

**Cause** An anchor taken as "the lowest corner of the layers loaded now" changes whenever the choice changes.

**Fix** The anchor comes from **every `.shp` in the folder**, whatever the filter, rounded down to 100 m so that
it is a number people can read.

---

### A4. A scale slider that corrects the unit

**Symptom** A `Scale` with a `Number Slider(1000)` hangs behind the importer.

**Cause** The Rhino document is in mm and the importer gives m. That is a unit conversion, not a correction of
coordinates.

**Fix** The script does it:
```python
us = Rhino.RhinoMath.UnitScale(Rhino.UnitSystem.Meters, sc.doc.ModelUnitSystem)
```

---

### A5. Parcels from an API that lie off by a little

**Symptom** Parcels fetched from V-World lie beside the map or the survey drawing.

**Cause** The API's default answer is longitude and latitude (EPSG:4326). A script then turns it into metres, and
without a projection library falls back on an approximation.

**Fix** Ask for a plane system: the API takes `crs=EPSG:5185` to `5188` and `5179`. `scripts/parcels.py` always
does. Measured 2026-12-14:

| How | Difference |
|---|---|
| Asked in 5186 and 5187, against a cadastral CAD drawing (a real project) | at most 1.8 mm |
| The same parcel asked in 5179, 5186 and 5187, brought together with this skill's formulas | below 0.1 mm |
| Asked in 4326, then the full projection | 4 mm |

So the API is not what is off. An offset of metres is an approximation, a wrong anchor (A1) or a wrong belt.

**Mind** The answer does **not say** which system its coordinates are in: write it down when saving an answer.
`parcels.geojson` names it.

---

## B. Geometry

### B1. A shapefile's outer ring runs clockwise -> the mass goes underground ★

**Symptom** The extrusion succeeds and no building shows. They are below the viewport.

**Cause** By the shapefile specification a polygon's outer ring runs **clockwise**. The curve's plane normal is
then **-Z**, and `Extrusion.Create(crv, +h, True)` pushes along the normal, so downwards.

**Fix** Turn it counter-clockwise first.
```python
c = crv.DuplicateCurve()
if c.ClosedCurveOrientation(rg.Plane.WorldXY) == rg.CurveOrientation.Clockwise:
    c.Reverse()
ex = rg.Extrusion.Create(c, h, True)
```
**Check** Print the Z range of the resulting Breps' bounding boxes. It must start at 0.
(`scripts/rhino_check.py` measures exactly this on the real RhinoCommon.)

---

### B2. A road surface becomes a building mass

**Symptom** After lifting the masses, flat slabs lie all over the roads.

**Cause** `N3A_A0010000` (도로경계, a road's surface) is a closed polygon too. A whole `geo` tree wired into the
extrusion goes up as it is.

**Fix** Filter by the attribute `_레이어`.
```python
lname = str(d.get("_레이어") or d.get("_layer") or "")
if lname and ("건물" not in lname or "담장" in lname):
    continue
```
Print how many were left out, so that it can be seen.

---

### B3. Wall-less buildings (BDK005) inflate the floor area

**Symptom** The estimated total floor area is absurdly large.

**Cause** On one map sheet of a dense part of Seoul, **242 of 889 buildings (27%)** were `BDK005 무벽건물`:
parking canopies, pilotis, rain shelters. They must not count as floor area.

**Fix** A separate output, switched on only when wanted.

---

### B4. A parcel is more than one curve ★

**Symptom** Part of a parcel is missing, a courtyard that belongs to a neighbour counts as site, or the main
building of a site is listed under a small lot beside it.

**Cause** The importer gives **one curve per ring**. A parcel of two parts, or with a hole, arrives as several curves
with the same attributes. And a building has one centre: on a site of several parcels it falls on one of them.

**Fix** `2_site` gathers the rings by PNU, counts a point inside by all rings together (a hole is outside), and
looks for buildings on all the parcels asked for at once. A hole's curve carries `"_hole": true` in `site_attr`:
leave it out when the boundary is extruded.

---

## C. Grasshopper and Wireify

### C1. A tree input without a type hint -> System.Guid -> nothing comes out ★

**Symptom** No error and an empty result. The offline test passes and only the canvas gives nothing.

**Cause** A geometry input without `typeHint` in `set_io` gets `object`, and the geometry arrives as
**`System.Guid`** (a reference into the script's document). Every `isinstance(g, rg.Curve)` is False, and
everything is skipped quietly.

**Fix** `{"name": "bldg", "access": "tree", "typeHint": "Curve"}`
**An `object` hint does not pass geometry through.** The same holds when the value comes from another Python
component's output.

**How to tell** Print the `type()` of the first item.

---

### C2. Geometry and attributes lose each other ★

**Symptom** Every building is one storey high.

**Cause** The geometry tree was wired and the matching attribute tree was not sent out. Without attributes the
storey count cannot be read and the default applies.

**Fix** Every output that carries geometry has a **partner output of attributes, aligned 1:1**: the same
`GH_Path`, the same order of `Add`. The tests assert that the branches are equally long.

---

### C3. `set_io` cuts the wires downstream

**Symptom** One output was added and the Panel and Geometry wired below fell off.

**Cause** `set_io` makes the parameters anew. Inputs are restored by name, but **the recipients of an output are
not kept.**

**Fix** Before `set_io`, record the recipients with `introspect_component`; wire them again afterwards.
`wire` is `Strict` by default and refuses an input that is already wired, which protects against a wrong wire.
The refusal says what that input was receiving.

---

### C4. `out` is reserved

Declaring `out` as an output, or assigning `out = ...`, **does nothing.** Rhino 8's Python 3 script component
always has `out` for standard output. What `print()` writes lands there: use it for a diagnostic line.

---

### C5. A 30 KB source does not fit on a command line

**Symptom** `FileNotFoundError: [WinError 206]` (the file name or extension is too long)

**Cause** A source passed as a command-line argument runs into Windows' limit on the length of a command line.

**Fix** POST it to the MCP server over HTTP, or pass the file's path and let the script read it.

---

### C6. The importer source was pasted instead of the built copy

**Symptom** The importer stops at once with "이 파일은 사전이 들어가기 전의 원본입니다".

**Cause** `components/1_importer.py` holds no dictionary, only a placeholder. The copy to paste is the one
`scripts/build.py --out <folder>` writes (measured offline: the source refuses to run).

**Fix** Build, then paste `<folder>/1_importer.py`.

---

## D. Data and encoding

### D1. The .cpg is ignored and the file is read as cp949

**Symptom** Korean attributes are garbled.

**Cause** The belief that "a ministry shapefile is cp949". **The topographic map of current downloads is UTF-8**,
the cadastral map is EUC-KR. It differs by product.

**Fix** Always read the `.cpg` and obey it. Without one, try UTF-8 and fall back.

---

### D2. Parsing the specification PDF: `\b` does not work after Korean

**Symptom** Most code values are missing (34 caught of 503).

**Cause** The extracted text glues Korean and Latin together (`미분류SWQ001`). In Python's `re` Korean is `\w`
too, so there is **no word boundary** between `류` and `S`.

**Fix** Instead of `\b`, cut the code tokens out with `re.split(r"([A-Z]{3}\d{3})", body)`.

---

### D3. The specification PDF: a group's last code swallows the next item's name

**Symptom** `CSU002 -> "무일방통행일방통행 또는 양방향 통행을..."`

**Cause** After the last entry of a code group the next attribute's name and description follow at once.
Cutting at the next code token takes all of it along.

**Fix** Use the **list of Korean item names** already extracted as a dictionary: find an item name that starts
after the value's first character and cut there. Item names hold special characters such as `․` (U+2024):
compare without them.

---

## E. Method

### E1. Run it locally before it goes onto the canvas

With stand-ins for the Rhino and Grasshopper modules the component sources run locally **as they are**
(`scripts/gh_stubs.py`, `scripts/selftest.py`). Every bug of parsing, coordinates and counting is caught there.
The canvas then only has to show what Rhino's interface does (the direction of an extrusion, how values are
passed in).

What the local test caught in this work: a lot number parsed wrong, a broken report format, a histogram that
saturated, a crash on empty input, an anchor that moved.
What only the canvas showed: the `System.Guid` values of C1.

### E2. Suspect a quiet failure

That is what the ★ marks. **No error does not mean right.** Check the number of results, the bounding box and
the alignment of the trees every time.

### E3. Check your own arithmetic against someone else's output

The TM projection was written here and then compared with the `Coordinate Reference` output of Urbano: the
difference of grid convergence, -1.1837 degrees, agreed. Without such a cross-check coordinate code stays
plausibly wrong. (The self-test keeps one: the fixture is projected with the formulas of `scripts/ortho.py` and
read back with the importer's, two separate writings that must agree to a millimetre.)

---

## F. Terrain and orthophoto

### F1. A picture made for another anchor or CRS lands in the wrong place ★

**Symptom** The picture is on the terrain and shifted, by metres or by kilometres.

**Cause** `ortho.json` holds the picture's place in metres **from one anchor, in one CRS**. A second importer
folder, another download, or an anchor typed by hand changes the anchor, and the old six numbers are then wrong
without any error.

**Fix** Wire the importer's `origin` and `epsg` into `4_terrain`'s `anchor` and `crs`. The component then refuses
a picture made for another anchor or CRS and says by how much it differs. Run `ortho.py` again with the
importer's values. (Measured offline and on the real RhinoCommon.)

---

### F2. The picture is not parallel to the model

**Symptom** A picture placed as a rectangle fits at one corner and is off by metres at the other.

**Cause** A picture in EPSG:5186 seen in a model of EPSG:5179 is **turned by about 0.3 degrees** (A2): over
1 km that is about 5 m. Stretching the picture over the site's box ignores the turn.

**Fix** Never place the picture by its corners alone. `ortho.py` fits the map from model metres to the
picture, the turn included, and `4_terrain` sets each vertex's texture coordinate from it.

---

### F3. Spot heights are points, and a Curve hint does not carry points

**Symptom** The terrain has no peaks: the hill tops are flat at the last contour.

**Cause** `4_terrain`'s `topo` input has the hint `Curve` (C1), and a point is no curve.

**Fix** Nothing to wire: the importer writes each point's place into its attributes (`_xyz`), and `4_terrain`
reads spot heights from `topo_attr` alone. An importer built before this skill does not write `_xyz`: build it
again. (Measured offline and on the real RhinoCommon; **not yet seen on a live canvas**.)

---

### F4. The terrain is only as fine as the map

The mesh joins the map's contours (5 m apart on the 1:5,000 map) and spot heights with flat triangles. Between
two contours it is a straight slope; a flat lot, a retaining wall or a cut is not in it. It is a setting for the
buildings, not a survey. Say so when the terrain matters for the design.

On flat land with few contours the triangles are long, and the same place used to change its height with the radius: up to
0.88 m between radius 150 and 200 in a real city block, because the points along the edge were guessed from the nearest
heights (2026-12-14). Since then the surface is made once from everything within 500 m of the extent, and the edge and a
10 m grid read their heights from it: at most 0.04 m on the same block, at radii from 100 to 300. What is left: where the
map's data ends inside the extent (a coast, the edge of the download) the edge is still filled from the nearest heights,
and the report counts those points. A download cut close around the site has nothing to read beyond it.

---

### F5. `DataTree[object]` outside Rhino's own Python

**Symptom** `TypeError: type(s) expected` at `DataTree[object]()` when a component source is run through
Rhino.Inside.

**Cause** Rhino's own Python reads `DataTree[object]` as a tree of `System.Object`; plain pythonnet does not.

**Fix** `scripts/rhino_check.py` puts a small module in front of `Grasshopper` that answers that one name. Do
not change the component sources for it: on the canvas they are right as they are.

---

### F6. `UserDictionary.Set` gets slower with every call

**Symptom** The importer takes minutes on a whole map sheet.

**Cause** `ArchivableDictionary.Set` has many overloads, and Python (pythonnet) chooses among them anew each time,
slower and slower. Measured in Rhino.Inside: a sheet of 20,000 buildings to the finished model, 131 s.

**Fix** Assign by key: `ud[str(k)] = v`. The same sheet: 18 s. The importer does so since 2026-12-14; whether a canvas
was equally slow was not measured.
