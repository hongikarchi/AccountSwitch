# Site to Rhino: notes

Past checks and the reasons for the language. The instructions are in `SKILL.md`; nothing here is needed to do the work.

## Into Blender: how it was checked

Checked 2026-12-10 against the `rhino-to-render` skill (its SKILL.md, "From Rhino to Blender: what is kept").

Both ways into Blender (by the mesh's texture coordinates, and from the sidecar alone) were run in Blender without a window on the made-up terrain, the second on a mesh of bare vertices and faces named after its layer, with the sidecar as the only other input: the two renders are the same picture, pixel for pixel to one shade of 255. `rhino-to-render` reads the sidecar the second way.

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

## Languages

`code-manager`'s `references/languages.md` asks for the record when a part is Python.

| Part | Language | Why |
|---|---|---|
| `components/` | Python 3 | The host requires it: a Script component of Rhino 8's Grasshopper, run in one document, with no plugin to install |
| `scripts/` | Python 3 | Tools of that part: they run the component sources unchanged (stand-ins, Rhino.Inside, Blender's own Python) and pack the importer. `parcels.py` writes what the importer reads, and is tested by running the importer on it. `ortho.py` is kept in the same language so that its arithmetic and the component's are tested together; it uses Pillow for reading and writing pictures |
