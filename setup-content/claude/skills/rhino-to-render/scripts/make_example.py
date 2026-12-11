"""A made-up project to prove this skill on a PC before a real model: a copy of config.example/ and a tiny Rhino model written
with the rhino3dm library (no Rhino is started). Nothing in it is a real place or building.

    uv run --no-project --with rhino3dm --with pyyaml python -X utf8 make_example.py <new folder>

Writes <new folder>/render.yaml and the other example configs, and <new folder>/example.3dm: a small pavilion in millimetres,
as a hand model is (walls and paving as Breps, the roof as an extrusion, the ground and stand-in trees as meshes, a scale
figure on its own layer, five boxes whose base colour comes from the object), with one perspective named view, `approach`. The folder must be new or empty, and outside the skill."""
import math
import pathlib
import shutil
import sys

import rhino3dm as r

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill's folder
from r2r_project import SKILL

MM = 1000.0
VIEW = {"name": "approach", "eye": (-16.0, -24.0, 2.2), "target": (0.0, 0.0, 1.8), "lens": 35.0, "aspect": 1.5}   # metres
LAYERS = [  # full path, colour
    ("terrain", (120, 140, 90)),
    ("building", (200, 200, 200)),
    ("building::wall", (180, 150, 120)),
    ("building::roof", (60, 60, 70)),
    ("building::glass", (150, 200, 220)),
    ("site", (160, 160, 160)),
    ("site::court", (170, 170, 165)),
    ("site::trees", (70, 130, 60)),
    ("site::figures", (220, 60, 60)),
    ("site::colour", (160, 160, 160)),               # boxes whose base colour comes from the object (render_materials.yaml)
    ("site::colour::painted", (160, 160, 160)),      # each box's own display colour
    ("site::colour::banner", (230, 120, 170)),       # the layer's colour
    ("site::colour::tagged", (160, 160, 160)),       # a colour written in the user text `colour`
    ("site::colour::tinted", (160, 160, 160)),       # a glass box tinted by its display colour
]
COLOUR_BOXES = [  # layer, x of the box's centre (metres, on the court), display colour or user text
    ("site::colour::painted", -6.0, {"colour": (200, 40, 40)}),
    ("site::colour::painted", -4.2, {"colour": (120, 60, 170)}),
    ("site::colour::banner", -2.4, {}),
    ("site::colour::tagged", -0.6, {"text": "40,90,220"}),
    ("site::colour::tinted", 1.2, {"colour": (60, 170, 90)}),
]


def box(lo, hi):
    return r.BoundingBox(r.Point3d(*(v * MM for v in lo)), r.Point3d(*(v * MM for v in hi)))


def ground_z(x, y):
    """Level around the pavilion, rising to a low hill behind it (metres)."""
    return max(0.0, y - 8.0) * 0.18 + 2.5 * math.exp(-((x - 16.0) ** 2 + (y - 20.0) ** 2) / 120.0)


def ground_mesh(half=30.0, step=3.0):
    mesh = r.Mesh()
    n = int(2 * half / step) + 1
    for j in range(n):
        for i in range(n):
            x, y = -half + i * step, -half + j * step
            mesh.Vertices.Add(x * MM, y * MM, ground_z(x, y) * MM)
    for j in range(n - 1):
        for i in range(n - 1):
            a = j * n + i
            mesh.Faces.AddFace(a, a + 1, a + n + 1, a + n)
    mesh.Normals.ComputeNormals()
    return mesh


def prism_mesh(x, y, side, height):
    """A stand-in tree: a square prism on the ground."""
    z0 = ground_z(x, y)
    mesh = r.Mesh()
    for z in (z0, z0 + height):
        for dx, dy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            mesh.Vertices.Add((x + dx * side / 2) * MM, (y + dy * side / 2) * MM, z * MM)
    for face in ((0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7)):
        mesh.Faces.AddFace(*face)
    mesh.Normals.ComputeNormals()
    return mesh


def named_view(view):
    info = r.ViewInfo()
    info.Name = view["name"]
    vp = info.Viewport   # the view's own viewport: it is set in place
    vp.IsPerspectiveProjection = True
    eye, target = view["eye"], view["target"]
    vp.SetCameraLocation(r.Point3d(*(v * MM for v in eye)))
    vp.SetCameraDirection(r.Vector3d(*((t - e) * MM for e, t in zip(eye, target))))
    vp.SetCameraUp(r.Vector3d(0, 0, 1))
    half_h = 12.0 / view["lens"]   # the 35 mm frame's 24 mm side on the picture's shorter side, at a near plane of 1
    half_w = half_h * view["aspect"]
    near = 100.0
    vp.SetFrustum(-half_w * near, half_w * near, -half_h * near, half_h * near, near, 1000.0 * MM)
    return info


def write_model(path):
    model = r.File3dm()
    model.Settings.ModelUnitSystem = r.UnitSystem.Millimeters
    index = {}
    for full, colour in LAYERS:
        layer = r.Layer()
        layer.Name = full.split("::")[-1]
        layer.Color = (*colour, 255)
        if "::" in full:
            layer.ParentLayerId = model.Layers[index[full.rsplit("::", 1)[0]]].Id
        model.Layers.Add(layer)
        index[full] = model.Layers.Count - 1

    def on(full):
        attrs = r.ObjectAttributes()
        attrs.LayerIndex = index[full]
        return attrs

    model.Objects.AddMesh(ground_mesh(), on("terrain"))
    model.Objects.AddBrep(r.Brep.CreateFromBox(box((-6, -3, 0), (6, 3, 3))), on("building::wall"))
    model.Objects.AddBrep(r.Brep.CreateFromBox(box((-5, -3.06, 0.3), (5, -2.98, 2.7))), on("building::glass"))
    model.Objects.AddExtrusion(r.Extrusion.CreateBoxExtrusion(r.Box(box((-7, -4.6, 3.0), (7, 3.6, 3.3))), True), on("building::roof"))
    model.Objects.AddBrep(r.Brep.CreateFromBox(box((-8, -10, 0), (8, -3, 0.05))), on("site::court"))
    for x, y, side, height in ((-14, 6, 2.4, 9), (-11, 12, 2.0, 7), (13, 4, 2.6, 10), (18, 14, 2.2, 8), (9, 16, 2.0, 7.5)):
        model.Objects.AddMesh(prism_mesh(x, y, side, height), on("site::trees"))
    model.Objects.AddBrep(r.Brep.CreateFromBox(box((2.0, -6.2, 0.05), (2.5, -5.9, 1.75))), on("site::figures"))
    for full, x, how in COLOUR_BOXES:
        attrs = on(full)
        if "colour" in how:
            attrs.ColorSource = r.ObjectColorSource.ColorFromObject
            attrs.ObjectColor = (*how["colour"], 255)
        if "text" in how:
            attrs.SetUserString("colour", how["text"])
        model.Objects.AddBrep(r.Brep.CreateFromBox(box((x - 0.6, -8.4, 0.05), (x + 0.6, -7.2, 1.85))), attrs)
    model.NamedViews.Add(named_view(VIEW))
    if not model.Write(str(path), 8):
        sys.exit(f"could not write {path}")
    return path


def main():
    if len(sys.argv) != 2 or sys.argv[1] in ("--help", "-h"):
        print(__doc__)
        sys.exit(0 if sys.argv[1:2] in (["--help"], ["-h"]) else 2)
    out = pathlib.Path(sys.argv[1]).resolve()
    if out == SKILL or SKILL in out.parents:
        sys.exit("Not inside the skill's folder: give a new folder in a project or a scratch place")
    if out.exists() and any(out.iterdir()):
        sys.exit(f"{out} is not empty: give a new folder")
    shutil.copytree(SKILL / "config.example", out, dirs_exist_ok=True)
    (out / "README.md").unlink()
    model = write_model(out / "example.3dm")
    print(f"example project: {out}\nmodel: {model.name} ({model.stat().st_size / 1e3:.0f} kB), named view {VIEW['name']}", flush=True)


if __name__ == "__main__":
    main()
