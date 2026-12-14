"""Proof that the render lays a photograph on its wall, and only there (SKILL.md, Photographs on walls). Needs Blender, so pytest does
not collect it. Run by hand, into an empty folder outside the skill:

    uv run --no-project --with pillow --with numpy --with pyyaml python -X utf8 -B blender_walls_check.py <folder> [--blender <blender.exe>]

Everything is made up: a wall turned against the axes, as a slab with a back and ends, a picture of coloured blocks of which one is
see-through, and its sidecar. It renders, small, a review, a final, and a final with the switch on, and reads the colour of every
block where a camera rule worked out here puts it. Writes <folder>/walls_check.json; exit 0 when every check passes."""
import json
import math
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parent))
PALETTE = [(220, 40, 40), (40, 200, 40), (40, 60, 220), (230, 210, 40), (210, 40, 200), (40, 200, 210)]
COLS, ROWS, CLEAR = 6, 4, (2, 1)                         # the block that is see-through, column and row from the lower left
WIDE, HIGH, TURN, FOOT = 12.0, 8.0, math.radians(37.0), (5.0, -3.0, 0.4)
U, N = (math.cos(TURN), math.sin(TURN), 0.0), (math.sin(TURN), -math.cos(TURN), 0.0)
LAYER = "photo-to-rhino::photo wall::made up"
OWN = (128, 128, 128)
SIZE = (720, 480)


def at(x, z, d=0.0):
    """A point of the wall: x along it, z up, d out of it."""
    return [FOOT[i] + U[i] * x + N[i] * d + (z if i == 2 else 0.0) for i in range(3)]


VIEWS = {"front": {"title": "front", "eye": at(3.0, 6.0, 16.0), "target": at(6.0, 4.0), "lens": 24.0, "aspect": 1.5},
         "back": {"title": "back", "eye": at(6.0, 4.0, -18.0), "target": at(6.0, 4.0), "lens": 24.0, "aspect": 1.5}}


def pixel(view, p):
    """Where a point lands: the 35 mm frame's 24 mm side on the picture's shorter side, up is up."""
    eye, target = view["eye"], view["target"]
    look = [t - e for t, e in zip(target, eye)]
    n = math.sqrt(sum(c * c for c in look))
    look = [c / n for c in look]
    right = [look[1], -look[0], 0.0]
    n = math.hypot(*right)
    right = [c / n for c in right]
    up = [right[1] * look[2] - right[2] * look[1], right[2] * look[0] - right[0] * look[2], right[0] * look[1] - right[1] * look[0]]
    rel = [a - b for a, b in zip(p, eye)]
    x, y, z = (sum(a * b for a, b in zip(rel, axis)) for axis in (right, up, look))
    f = view["lens"] / 24.0 * SIZE[1]
    return SIZE[0] / 2 + f * x / z, SIZE[1] / 2 - f * y / z


def make(out, blender):
    import numpy as np
    from PIL import Image
    from wall_sidecar import mark_png
    street = out / "street"
    street.mkdir(parents=True)
    k = 50
    image = Image.new("RGBA", (int(WIDE * k), int(HIGH * k)))
    cw, ch = image.width // COLS, image.height // ROWS
    for i in range(COLS):
        for j in range(ROWS):
            image.paste((*PALETTE[(i + 2 * j) % 6], 0 if (i, j) == CLEAR else 255), (i * cw, image.height - (j + 1) * ch, (i + 1) * cw, image.height - j * ch))
    image.save(street / "wall.png")
    mark_png(street / "wall.png")
    (street / "walls.json").write_text(json.dumps({"format": "photo-to-rhino/walls", "version": 1, "units": "m", "walls": [
        {"id": "made up", "layer": LAYER, "image": "wall.png", "origin": list(FOOT), "width": [c * WIDE for c in U], "height": [0, 0, HIGH],
         "normal": list(N)}]}), encoding="utf-8")
    render = out / "render"
    mesh = render / "work" / "fixture" / "mesh"
    mesh.mkdir(parents=True)
    verts = [at(x, z, d) for d in (0.0, -0.4) for x, z in ((0, 0), (WIDE, 0), (WIDE, HIGH), (0, HIGH))]
    faces = [[0, 1, 2], [0, 2, 3], [5, 4, 7], [5, 7, 6], [1, 5, 6], [1, 6, 2], [4, 0, 3], [4, 3, 7], [3, 2, 6], [3, 6, 7], [4, 5, 1], [4, 1, 0]]
    np.savez(mesh / "000.npz", verts=np.array(verts, np.float32), faces=np.array(faces, np.int32))
    (mesh / "layers.json").write_text(json.dumps({"000": {"layer": LAYER, "color": [200, 200, 200], "object_color": list(OWN), "faces": 12}}), encoding="utf-8")
    (mesh / "views.json").write_text(json.dumps({"views": VIEWS}), encoding="utf-8")
    (render / "render_materials.yaml").write_text('- ["photo-to-rhino::", mass, "user:colour"]\n', encoding="utf-8")
    (render / "render.yaml").write_text(f"model: fixture.3dm\nblender: {blender}\nwalls: {{sidecar: ../street/walls.json, to_generator: false}}\n",
                                        encoding="utf-8")
    return render


def main():
    import r2r_project as rp
    import render_rhino_views as rv
    from PIL import Image
    from wall_sidecar import marked
    out = pathlib.Path(sys.argv[1]).resolve()
    blender = sys.argv[sys.argv.index("--blender") + 1] if "--blender" in sys.argv else rp.BLENDER
    render = make(out, blender)
    project = rp.load_project(render)
    work = project.work / "fixture"
    views_file = work / "views_all.json"
    views_file.write_text(json.dumps({"views": {k: dict(v, sun=[50, 180 - math.degrees(TURN)]) for k, v in VIEWS.items()}}), encoding="utf-8")
    checks = []

    def check(label, ok, detail=""):
        checks.append({"label": label, "ok": bool(ok), "detail": str(detail)})
        print("   %s  %s   %s" % ("OK  " if ok else "FAIL", label, detail), flush=True)

    def run(name, final, send):
        walls = dict(project.walls(), to_generator=send)
        rv.check_walls(walls, work / "mesh")
        cmd = rv.render_command(project, work / "mesh", views_file, work / name, list(VIEWS), SIZE[0], 8, "3:2", final, None, None, None, walls)
        with (work / f"{name}.log").open("w", encoding="utf-8", errors="replace") as f:
            if subprocess.run(cmd, stdout=f, stderr=subprocess.STDOUT, timeout=900).returncode:
                sys.exit(f"render failed, see {work / (name + '.log')}")

    def blocks(picture, view):
        """{(column, row): palette number, or None for a grey} read off a render."""
        with Image.open(picture) as im:
            im = im.convert("RGB")
            got = {}
            for i in range(COLS):
                for j in range(ROWS):
                    x, y = pixel(VIEWS[view], at((i + 0.5) * WIDE / COLS, (j + 0.5) * HIGH / ROWS, 0.0 if view == "front" else -0.4))
                    rgb = im.getpixel((round(x), round(y)))
                    low, high = min(rgb), max(rgb)
                    if high - low < 0.33 * high:         # a grey, also one that the sky tints in the shade
                        got[(i, j)] = None
                        continue
                    stretched = [(c - low) / (high - low) for c in rgb]
                    got[(i, j)] = min(range(6), key=lambda n: sum((a - (b - min(PALETTE[n])) / (max(PALETTE[n]) - min(PALETTE[n]))) ** 2
                                                                  for a, b in zip(stretched, PALETTE[n])))
        return got

    want = {(i, j): None if (i, j) == CLEAR else (i + 2 * j) % 6 for i in range(COLS) for j in range(ROWS)}
    plain = {k: None for k in want}
    run("review", False, False)
    run("final", True, False)
    run("sent", True, True)
    for name, shown, hidden in (("review", "front-720.png", None), ("final", "front-720-photos.png", "front-720.png"), ("sent", "front-720.png", None)):
        folder = work / name / "front"
        note = json.loads((folder / "front-720.json").read_text(encoding="utf-8"))
        got = blocks(folder / shown, "front")
        check(f"{name}: every block lies where the sidecar puts it, the see-through one shows the wall", got == want,
              [k for k in want if got[k] != want[k]])
        check(f"{name}: the picture that shows it is marked and named", marked(folder / shown) and note["picture_with_all"] == shown, note)
        if hidden:
            check("final: the picture a generator step sends shows the plain wall and has no mark",
                  blocks(folder / hidden, "front") == plain and not marked(folder / hidden) and note["wall_pictures"] is False)
    check("the back of the wall takes no picture", blocks(work / "review" / "back" / "back-720.png", "back") == plain)
    (out / "walls_check.json").write_text(json.dumps(checks, indent=1), encoding="utf-8")
    failed = [c["label"] for c in checks if not c["ok"]]
    print("all passed" if not failed else f"FAILED: {failed}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
