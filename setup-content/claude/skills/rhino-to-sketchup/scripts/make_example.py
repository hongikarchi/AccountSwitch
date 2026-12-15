"""A made-up two-storey building on a made-up site, to prove this skill on a PC before a real one. No Rhino is started.

    uv run --no-project --with rhino3dm python -X utf8 "S/make_example.py" <new folder>

Writes sketchup.json (a copy of config-example) and site.3dm and building.3dm in millimetres: a terrain, two neighbours,
kept walls and slabs, one wall to demolish, two windows of a frame and a pane each, a door block placed four times,
identical columns, a roof, a rooftop unit with its faces turned inward, look-alike materials, a table, a person and a grid line the rules leave out. Every number is invented."""
import json
import pathlib
import sys

import rhino3dm as r

SKILL = pathlib.Path(__file__).resolve().parents[1]
LAYERS = {}                                              # model id -> full layer path -> index


def model():
    m = r.File3dm()
    m.Settings.ModelUnitSystem = r.UnitSystem.Millimeters
    return m


def layer(m, path, colour=(200, 200, 200, 255)):
    """Add every missing level of a `a::b::c` path; return the leaf's index."""
    known = LAYERS.setdefault(id(m), {})
    parent = None
    for depth, name in enumerate(path.split("::")):
        full = "::".join(path.split("::")[:depth + 1])
        if full not in known:
            new = r.Layer()
            new.Name = name
            new.Color = colour
            if parent is not None:
                new.ParentLayerId = m.Layers[parent].Id
            m.Layers.Add(new)
            known[full] = len(m.Layers) - 1
        parent = known[full]
    return parent


def attrs(m, path, name=None, **user):
    a = r.ObjectAttributes()
    a.LayerIndex = layer(m, path)
    if name:
        a.Name = name
    for key, value in user.items():
        a.SetUserString(key, value)
    return a


def box(lo, hi):
    return r.Brep.CreateFromBox(r.BoundingBox(r.Point3d(*lo), r.Point3d(*hi)))


def add_box(m, path, lo, hi, name=None, material=None, **user):
    a = attrs(m, path, name, **user)
    if material is not None:
        a.MaterialSource = r.ObjectMaterialSource.MaterialFromObject
        a.MaterialIndex = material
    m.Objects.AddBrep(box(lo, hi), a)


def material(m, name, colour):
    new = r.Material()
    new.Name = name
    new.DiffuseColor = colour
    m.Materials.Add(new)
    return len(m.Materials) - 1


def inside_out(lo, hi):
    """A closed mesh box whose faces all look inward, as imported meshes sometimes do."""
    mesh = r.Mesh()
    for z in (lo[2], hi[2]):
        for x, y in ((lo[0], lo[1]), (hi[0], lo[1]), (hi[0], hi[1]), (lo[0], hi[1])):
            mesh.Vertices.Add(x, y, z)
    for a, b, c, d in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
        mesh.Faces.AddFace(d, c, b, a)
    return mesh


def site():
    m = model()
    terrain = r.Mesh()
    for x, y, z in ((-20000, -20000, -200), (32000, -20000, 0), (32000, 28000, 300), (-20000, 28000, 100)):
        terrain.Vertices.Add(x, y, z)
    terrain.Faces.AddFace(0, 1, 2, 3)
    m.Objects.AddMesh(terrain, attrs(m, "site::terrain", "terrain"))
    add_box(m, "site::neighbour", (-14000, 0, 0), (-4000, 9000, 9500), "neighbour west")
    add_box(m, "site::neighbour", (16000, 0, 0), (26000, 7000, 6000), "neighbour east")
    m.Objects.AddLine(r.Point3d(-2000, -3000, 0), r.Point3d(14000, -3000, 0), attrs(m, "site::kerb", "kerb"))
    return m


def building():
    m = model()
    for floor, z in (("1F", 0), ("2F", 3600)):
        add_box(m, "existing::structure::slab", (0, 0, z - 250), (12000, 8000, z), f"slab {floor}")
        add_box(m, "existing::envelope::wall", (0, 8000, z), (12000, 8250, z + 3350), f"back wall {floor}")
        for x in (0, 5800, 11600):
            add_box(m, "existing::structure::column", (x, 0, z), (x + 400, 400, z + 3350), part="column")
    add_box(m, "existing::envelope::removed", (0, -250, 0), (12000, 0, 3350), "front wall 1F")
    for i, x in enumerate((1500, 7500)):
        opening = f"window {i + 1}"
        add_box(m, "existing::envelope::frame", (x, 8000, 4500), (x + 1800, 8250, 6300), f"frame {opening}",
                opening=opening, part="window-frame")
        add_box(m, "existing::envelope::glazing", (x + 60, 8100, 4560), (x + 1740, 8120, 6240), f"pane {opening}",
                opening=opening, part="window-pane")
    add_box(m, "new::roof", (-300, -300, 7200), (12300, 8550, 7500), "roof", material(m, "Metal", (90, 95, 100, 255)))
    # The same look under another name becomes one material; the same name with another look stays two.
    add_box(m, "new::canopy", (3000, -2200, 3000), (9000, 0, 3150), "canopy", material(m, "Metal copy", (90, 95, 100, 255)))
    add_box(m, "new::gutter", (-300, 8550, 7200), (12300, 8700, 7350), "gutter", material(m, "Metal", (150, 60, 40, 255)))
    m.Objects.AddMesh(inside_out((2000, 5000, 7500), (3500, 6500, 8600)), attrs(m, "new::rooftop unit", "rooftop unit"))
    m.Objects.AddLine(r.Point3d(0, -5000, 0), r.Point3d(0, 12000, 0), attrs(m, "existing::grid", "grid A"))

    leaf = [box((0, 0, 0), (900, 50, 2100)), box((-40, -10, 0), (940, 60, 2160))]
    door_layer = layer(m, "interior::doors")
    leaf_attrs = []
    for _ in leaf:
        a = r.ObjectAttributes()
        a.LayerIndex = door_layer
        leaf_attrs.append(a)
    door = m.InstanceDefinitions.Add("door-900 low", "", "", "", r.Point3d(0, 0, 0), leaf, leaf_attrs)
    for x, z in ((2000, 0), (8000, 0), (2000, 3600), (8000, 3600)):
        m.Objects.AddInstanceObject(door, r.Transform.Translation(x, 4000, z), attrs(m, "interior::doors"))
    add_box(m, "interior::furniture", (4000, 2000, 3600), (6400, 3000, 4350), "table 2F", part="table")
    add_box(m, "interior::people", (9000, 2000, 0), (9450, 2300, 1750), "person 1F", part="person")
    return m


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    folder = pathlib.Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=False)
    cfg = json.loads((SKILL / "config-example" / "sketchup.json").read_text("utf-8"))
    (folder / "sketchup.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for key, make in (("site", site), ("building", building)):
        if not make().Write(str(folder / cfg["models"][key]), 8):
            raise RuntimeError(f"Could not write {cfg['models'][key]}")
    print("wrote", folder)


if __name__ == "__main__":
    main()
