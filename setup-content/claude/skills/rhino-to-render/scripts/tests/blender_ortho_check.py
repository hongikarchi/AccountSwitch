"""Proof that the render lays the orthophoto where the sidecar's six numbers put it (SKILL.md, The orthophoto on the terrain).
Needs Blender, so pytest does not collect it. Run by hand, into an empty folder outside the skill:

    uv run --no-project --with pillow --with numpy --with pyyaml python -X utf8 -B blender_ortho_check.py <folder> [--blender <blender.exe>]

It makes up everything: a 240 m terrain of gentle hills on the layer site-to-rhino writes (meshes as mesh_3dm_layers.py
leaves them: no texture coordinates), one box of a building, a picture of coloured blocks turned 3 degrees from the model's
X, and its sidecar. No real map, picture or file of the user's. Through render_rhino_views.render_command it renders, small
and with few samples, a review and a final of two views: `top` (straight down, for the precision) and `aerial` (oblique).
Then Blender runs this file again on the scene the final saved, `-- --sample <folder>`: for points on the terrain it finds
the pixel each lands on, reads the colour there, and compares it with the source picture's colour at the (u, v) the six
numbers give. Points lie 1 m inside a block's edge (top view) or 3 m (aerial), so a placement off by more than that fails.
It also counts how many of those points the picture's extent alone would put in the wrong block, and checks that the
final's <view>-<width>.png is plain, its -ortho.png carries the picture, and the mask shows the terrain as one region.
Writes <folder>/ortho_check.json; exit 0 when every check passes."""
import json
import math
import os
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
SCRIPTS = HERE.parent
SKILL = SCRIPTS.parent
PALETTE = [(220, 40, 40), (40, 200, 40), (40, 60, 220), (230, 210, 40), (210, 40, 200), (40, 200, 210)]
BLOCKS, SIDE_M, TURN_DEG, CENTRE = 8, 250.0, 3.0, (5.0, -3.0)
LAYER = "site-to-rhino::terrain"
VIEWS = {"top": {"title": "top", "eye": [0.0, 0.0, 600.0], "target": [0.0, 0.0, 0.0], "lens": 50.0, "aspect": 1.5},
         "aerial": {"title": "aerial", "eye": [-170.0, -230.0, 190.0], "target": [0.0, 10.0, 0.0], "lens": 35.0, "aspect": 1.5}}
REVIEW, FINAL = (640, 4), (1280, 8)


def six_numbers():
    """The picture's square, SIDE_M wide, turned TURN_DEG about CENTRE: u, v from model x, y."""
    t = math.radians(TURN_DEG)
    c, s = math.cos(t), math.sin(t)
    x0 = CENTRE[0] - (c * SIDE_M / 2 - s * SIDE_M / 2)
    y0 = CENTRE[1] - (s * SIDE_M / 2 + c * SIDE_M / 2)
    a, b, d, e = c / SIDE_M, s / SIDE_M, -s / SIDE_M, c / SIDE_M
    return {"a": a, "b": b, "c": -(a * x0 + b * y0), "d": d, "e": e, "f": -(d * x0 + e * y0)}


def block_of(u, v):
    """The palette index of the block at (u, v), or None outside the picture."""
    if not (0 <= u < 1 and 0 <= v < 1):
        return None
    i, j = int(u * BLOCKS), int((1 - v) * BLOCKS)   # j counts rows from the top, as the picture is drawn
    return (i + 2 * j) % len(PALETTE)


# ---------------- host: the made-up project, the renders ----------------

def make_fixture(out):
    import numpy as np
    from PIL import Image
    site = out / "site"
    site.mkdir(parents=True)
    px = 600
    image = Image.new("RGB", (px, px))
    cell = px // BLOCKS
    for j in range(BLOCKS):
        for i in range(BLOCKS):
            image.paste(PALETTE[(i + 2 * j) % len(PALETTE)], (i * cell, j * cell, (i + 1) * cell, (j + 1) * cell))
    image.save(site / "ortho.jpg", quality=95)
    uv = six_numbers()
    corners = []
    m = np.array([[uv["a"], uv["b"]], [uv["d"], uv["e"]]])
    for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
        corners.append([float(c) for c in np.linalg.solve(m, [u - uv["c"], v - uv["f"]])])
    xs, ys = [c[0] for c in corners], [c[1] for c in corners]
    (site / "ortho.json").write_text(json.dumps({
        "format": "site-to-rhino/ortho", "version": 1, "image": "ortho.jpg", "width": px, "height": px, "layer": LAYER, "units": "m",
        "uv": uv, "corners": corners, "extent": [min(xs), min(ys), max(xs), max(ys)], "turn_deg": TURN_DEG,
        "model": {"crs": 0, "anchor": [0, 0]}, "source": "made up by blender_ortho_check.py", "credit": ""}, indent=1), encoding="utf-8")

    render = out / "render"
    render.mkdir()
    blender = os.environ.get("R2R_BLENDER", "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe")
    (render / "render.yaml").write_text(
        f"confidential: false\nmodel: fixture.3dm\nblender: {blender}\nterrain:\n  layers: [site-to-rhino]\n"
        "ortho:\n  sidecar: ../site/ortho.json\n  to_generator: false\n", encoding="utf-8")
    mesh = render / "work" / "fixture" / "mesh"
    mesh.mkdir(parents=True)
    n = 49
    g = np.linspace(-120.0, 120.0, n)
    X, Y = np.meshgrid(g, g)
    Z = 8 * np.sin(X / 40.0) + 6 * np.cos(Y / 55.0)
    verts = np.stack([X.ravel(), Y.ravel(), Z.ravel()], 1).astype(np.float32)
    faces = []
    for r in range(n - 1):
        for c in range(n - 1):
            k = r * n + c
            faces += [[k, k + 1, k + n + 1], [k, k + n + 1, k + n]]
    np.savez(mesh / "000.npz", verts=verts, faces=np.array(faces, np.int32))
    bx = [(x, y, z) for z in (0.0, 25.0) for x, y in ((50, 50), (75, 50), (75, 75), (50, 75))]
    box_faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
    np.savez(mesh / "001.npz", verts=np.array(bx, np.float32), faces=np.array(box_faces, np.int32))
    (mesh / "layers.json").write_text(json.dumps({
        "000": {"layer": LAYER + "@site-to-rhino ortho", "color": [120, 120, 120], "faces": len(faces)},
        "001": {"layer": "building::wall", "color": [200, 200, 200], "faces": 12}}, indent=1), encoding="utf-8")
    (mesh / "views.json").write_text(json.dumps({"views": VIEWS}, indent=1), encoding="utf-8")
    return render


def host(out, blender):
    sys.path.insert(0, str(SCRIPTS))
    sys.dont_write_bytecode = True
    import r2r_project as rp
    import render_rhino_views as rv
    if blender:
        os.environ["R2R_BLENDER"] = blender
    render = make_fixture(out)
    project = rp.load_project(render)
    ortho = project.ortho()
    work = project.work / "fixture"
    rv.check_ortho(ortho, work / "mesh")
    views_file = work / "views_all.json"
    views_file.write_text(json.dumps({"views": rv.all_views(project, VIEWS)}), encoding="utf-8")
    names = list(VIEWS)
    for final, (width, samples) in ((False, REVIEW), (True, FINAL)):
        folder = work / ("final" if final else "review")
        cmd = rv.render_command(project, work / "mesh", views_file, folder, names, width, samples, "3:2", final, None,
                                work / "fixture.blend" if final else None, ortho)
        print(rv.ortho_note(ortho, final, width), flush=True)
        log = work / f"render-{folder.name}.log"
        with log.open("w", encoding="utf-8", errors="replace") as f:
            code = subprocess.run(cmd, stdout=f, stderr=subprocess.STDOUT, timeout=900).returncode
        print(folder.name, "render exit", code, flush=True)
        if code != 0:
            sys.exit(f"render failed, see {log}")
    cmd = [project.blender, "-b", "--factory-startup", str(work / "fixture.blend"), "--python-exit-code", "1", "--python", str(pathlib.Path(__file__).resolve()),
           "--", "--sample", str(out)]
    code = subprocess.run(cmd, timeout=900).returncode
    result = json.loads((out / "ortho_check.json").read_text(encoding="utf-8"))
    print("\n" + ("all passed" if not result["failed"] else f"FAILED: {result['failed']}"))
    sys.exit(0 if code == 0 and not result["failed"] else 1)


# ---------------- inside Blender: sample the renders ----------------

def sample(out):
    import bpy
    import numpy as np
    from bpy_extras.object_utils import world_to_camera_view
    from mathutils import Vector
    side_file = out / "site" / "ortho.json"
    side = json.loads(side_file.read_text(encoding="utf-8"))
    uv = side["uv"]
    work = out / "render" / "work" / "fixture"
    sc = bpy.context.scene
    dg = bpy.context.evaluated_depsgraph_get()
    terrain = next(o for o in sc.objects if o.get("layer", "").startswith(LAYER))
    result = {"blender": bpy.app.version_string, "checks": [], "failed": [], "points": {}}

    def check(label, ok, detail=""):
        print("   %s  %s   %s" % ("OK  " if ok else "FAIL", label, detail), flush=True)
        result["checks"].append({"label": label, "ok": bool(ok), "detail": str(detail)})
        if not ok:
            result["failed"].append(label)

    def pixels(path):
        img = bpy.data.images.load(str(path))
        img.colorspace_settings.name = "Non-Color"
        w, h = img.size
        a = np.empty(w * h * 4, np.float32)
        img.pixels.foreach_get(a)
        bpy.data.images.remove(img)
        return a.reshape(h, w, 4)[..., :3] * 255.0   # rows from the bottom

    def hue(rgb):
        """Hue in degrees of what is left after the white is taken out: light and the view transform pale a colour, not turn it."""
        r, g, b = (float(c) for c in np.asarray(rgb, float) - min(rgb))
        return math.degrees(math.atan2(math.sqrt(3) * (g - b), 2 * r - g - b)) % 360

    palette_hues = [hue(p) for p in PALETTE]

    def nearest(rgb):
        h = hue(rgb)
        return int(np.argmin([min(abs(h - p), 360 - abs(h - p)) for p in palette_hues]))

    source = pixels(out / "site" / side["image"])
    sh, sw = source.shape[:2]
    m = np.array([[uv["a"], uv["b"]], [uv["d"], uv["e"]]])
    x0, y0, x1, y1 = side["extent"]

    def model_xy(u, v):
        return np.linalg.solve(m, [u - uv["c"], v - uv["f"]])

    def surface(x, y):
        hit, loc, _n, _i, ob, _mx = sc.ray_cast(dg, Vector((x, y, 1000.0)), Vector((0, 0, -1)))
        return loc if hit and ob.name == terrain.name else None

    def points_of(cam):
        """Points on the terrain the camera sees, 1 m and 3 m inside each block's edges: (margin, u, v, x, y, where in the frame,
        the margin's length in the frame's width)."""
        found = []
        for j in range(BLOCKS):
            for i in range(BLOCKS):
                for margin in (1.0, 3.0):
                    edge = margin / SIDE_M   # in (u, v)
                    lo_u, hi_u = i / BLOCKS + edge, (i + 1) / BLOCKS - edge
                    lo_v, hi_v = 1 - (j + 1) / BLOCKS + edge, 1 - j / BLOCKS - edge
                    mid_u, mid_v = (lo_u + hi_u) / 2, (lo_v + hi_v) / 2
                    for u, v in ((lo_u, mid_v), (hi_u, mid_v), (mid_u, lo_v), (mid_u, hi_v)) + (((mid_u, mid_v),) if margin == 3.0 else ()):
                        x, y = model_xy(u, v)
                        p = surface(x, y)
                        if p is None:
                            continue
                        hit, loc, *_ = sc.ray_cast(dg, cam.location, (p - cam.location).normalized())
                        if not hit or (loc - p).length > 0.3:
                            continue   # the building stands in front
                        ndc = world_to_camera_view(sc, cam, p)
                        if not (0.02 < ndc.x < 0.98 and 0.02 < ndc.y < 0.98 and ndc.z > 0):
                            continue
                        reach = min((world_to_camera_view(sc, cam, p + Vector(d)) - ndc).xy.length
                                    for d in ((margin, 0, 0), (0, margin, 0), (-margin, 0, 0), (0, -margin, 0)))
                        found.append((margin, u, v, x, y, ndc, reach))
        return found

    for vid in VIEWS:
        points = points_of(bpy.data.objects[vid])
        print(f"\n[{vid}] {len(points)} points on the terrain in view, 1 m and 3 m inside the edges of the blocks", flush=True)
        for kind, (width, _s) in (("review", REVIEW), ("final", FINAL)):
            folder = work / kind / vid
            record = json.loads((folder / f"{vid}-{width}.json").read_text(encoding="utf-8"))
            picture = record["orthophoto_picture"]
            shot = pixels(folder / picture)
            h, w = shot.shape[:2]
            kept, wrong, by_extent = {1.0: 0, 3.0: 0}, [], 0
            for margin, u, v, x, y, ndc, reach in points:
                if reach * w < 2.0:
                    continue   # here the margin is under two pixels of this picture: too fine to judge
                got = nearest(shot[int(ndc.y * h), int(ndc.x * w)])
                want = nearest(source[min(sh - 1, int(v * sh)), min(sw - 1, int(u * sw))])
                kept[margin] += 1
                if got != want:
                    wrong.append([margin, round(x, 2), round(y, 2), want, got])
                ue, ve = (x - x0) / (x1 - x0), (y - y0) / (y1 - y0)   # the picture stretched over its extent instead
                if block_of(ue, ve) != block_of(u, v):
                    by_extent += 1
            total = sum(kept.values())
            result["points"][f"{vid} {kind}"] = {"sampled_1m": kept[1.0], "sampled_3m": kept[3.0], "wrong": wrong, "wrong_by_extent_alone": by_extent}
            check(f"{vid} {kind}: {picture} shows the source's block at every sampled point", total >= 40 and not wrong,
                  f"{kept[1.0]} points 1 m and {kept[3.0]} points 3 m inside an edge, {len(wrong)} wrong; "
                  f"the extent alone would put {by_extent} in the wrong block")
            if kind == "review":
                check(f"{vid} review: the review render carries the picture", record["orthophoto"] and picture == record["picture"], record)
                continue
            if vid == "top":
                check("top final: placed within 1 m (at least 100 points 1 m inside an edge, two pixels or more from it)", kept[1.0] >= 100, kept[1.0])
            check(f"{vid} final: the picture a generator would get is rendered without the orthophoto",
                  record["orthophoto"] is False and picture == f"{vid}-{width}-ortho.png", record)
            spots = [(int(n.y * h), int(n.x * w)) for *_rest, n, _r in points]
            plain_shot = pixels(folder / record["picture"])
            plain_kinds = {nearest(plain_shot[r, c]) for r, c in spots}   # a pale yellow-green: its hue sits between two blocks' hues
            ortho_kinds = {nearest(shot[r, c]) for r, c in spots}
            check(f"{vid} final: {record['picture']} shows the terrain plain, {picture} all six block colours",
                  len(ortho_kinds) == len(PALETTE) and plain_kinds <= {1, 3},
                  f"block colours read in the plain picture {sorted(plain_kinds)} (1 green, 3 yellow), with the picture {sorted(ortho_kinds)}")
            mask = pixels(folder / f"{vid}-mask.png")
            colours = {tuple(int(round(k)) for k in mask[r, c]) for r, c in spots}
            check(f"{vid} final: the mask shows the terrain as one region", len(colours) == 1, colours)
            inputs = json.loads((folder / f"{vid}-inputs.json").read_text(encoding="utf-8"))
            check(f"{vid} final: the line picture exists and the mask legend names the terrain's group",
                  (folder / f"{vid}-line.png").exists() and any(e["group"] == "forest" for e in inputs["mask"]), [e["group"] for e in inputs["mask"]])
    (out / "ortho_check.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
    sys.exit(1 if result["failed"] else 0)


def main():
    if "--sample" in sys.argv:
        sample(pathlib.Path(sys.argv[sys.argv.index("--sample") + 1]).resolve())
        return
    args = sys.argv[1:]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__)
        sys.exit(0 if args else 2)
    out = pathlib.Path(args[0]).resolve()
    if out == SKILL or SKILL in out.parents:
        sys.exit("the folder must lie outside the skill folder")
    if out.exists() and any(out.iterdir()):
        sys.exit(f"{out} is not empty")
    out.mkdir(parents=True, exist_ok=True)
    host(out, args[args.index("--blender") + 1] if "--blender" in args else None)


if __name__ == "__main__":
    main()
