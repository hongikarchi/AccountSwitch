"""A made-up street to prove this skill on a PC before a real one. No Rhino is started; nothing in it is a real place.

    uv run --no-project --with rhino3dm --with pillow python -X utf8 "S/make_example.py" <new folder>

Writes masses.3dm (millimetres, the street turned against the axes, on sloping ground: a corner building with a cut-off corner,
a gabled one, a tower drawn down to the ground through its podium, an L, a house whose mass has its own hipped top, and one
that nobody read), photos.json, fronts/*.json, street.json and photo-1.png, a picture of one front drawn by this program."""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
sys.path.insert(0, HERE)
import measure                                           # noqa: E402
import shapes                                            # noqa: E402

TURN, RISE = math.radians(31.0), 0.02
MASSES = {                                               # outline along and across the street, height
    "corner": ([(2.6, 0), (13.4, 0), (13.4, 11.2), (0, 11.2), (0, 2.6)], 17.6),
    "gable": ([(14.2, 0.4), (21.6, 0.4), (21.6, 12.9), (14.2, 12.9)], 6.3),
    "podium": ([(22.4, 0), (40.8, 0), (40.8, 16.5), (22.4, 16.5)], 8.7),
    "tower": ([(26.1, 0), (38.3, 0), (38.3, 12.1), (26.1, 12.1)], 43.1),
    "ell": ([(3.1, -29.3), (19.4, -29.3), (19.4, -22.8), (11.7, -22.8), (11.7, -17.2), (3.1, -17.2)], 10.4),
    "unread": ([(36.5, -28.4), (46.2, -28.4), (46.2, -17.2), (36.5, -17.2)], 13.3),
}
HOUSE = ([(24.3, -26.6), (33.7, -26.6), (33.7, -17.2), (24.3, -17.2)], 3.4, 5.9)   # its mass is a mesh with a point on top


def place(s, d):
    return (s * math.cos(TURN) - d * math.sin(TURN), s * math.sin(TURN) + d * math.cos(TURN))


def level(s):
    return s * RISE


def ring(name):
    return shapes.clean([place(*p) for p in (HOUSE[0] if name == "house" else MASSES[name][0])])


def wall(name, s, d, block=1):
    """The number of the wall whose middle lies at (s, d)."""
    return min(shapes.edges([ring(name)], block), key=lambda e: math.dist(e.at(e.w / 2.0), place(s, d))).id


def at(name):
    return [round(v, 2) for v in shapes.inner_point(ring(name))]


CORNERS = [(152, 868), (1105, 790), (1060, 118), (212, 60)]   # where the drawn picture shows the long front's corners
PASSER = [9.95, 0.0, 10.75, 2.0]                         # somebody who walks past in it
SKIN = "#e8b48c"


def fronts():
    upper = dict(kind="opening", x_m=[0.9, 2.5], z_m=[0.9, 2.5], cols=2, colour="#f0f0ec", glass_colour="#7fa3ad",
                 guessed=["glass_colour"])
    return [
        dict(building="corner", at=at("corner"), source="p1", colour="#b9552f", guessed=["colour"],
             fronts=[
                 dict(edge=wall("corner", 8.0, 0), width_m=10.8, colour="#b9552f",
                      picture=dict(photo="p1", corners=[list(c) for c in CORNERS], on=[0.0, 0.0, 10.8, 18.4], cover=[PASSER], private="covered"), floors_m={"first": 4.25, "others": 3.2, "count": 5},
                      elements=[
                          dict(kind="opening", what="shopfront", x_m=[0.5, 9.9], z_m=[0.3, 3.0], cols=4, frame_m=0.08, colour="#1f2a33"),
                          dict(upper, floors="2-5", repeat=dict(n=4, pitch_m=2.45)),
                          dict(kind="sign", what="long sign", x_m=[0.6, 8.8], z_m=[3.15, 3.95], out_m=0.35, colour="#1f6fd1", guessed=["out_m"]),
                          dict(kind="sign", what="blade sign", x_m=[10.1, 10.35], z_m=[5.2, 9.6], out_m=1.15, colour="#f5d90f", guessed=["out_m"]),
                          dict(kind="finish", what="pale base", z_m=[0.0, 3.55], colour="#d8d2c4")]),
                 dict(edge=wall("corner", 1.3, 1.3), floors_m={"first": 4.25, "others": 3.2, "count": 5}, colour="#b9552f", elements=[
                     dict(kind="opening", what="corner door", x_m=[0.9, 2.7], z_m=[0.0, 2.75], fill="solid", colour="#234d3c"),
                     dict(kind="opening", x_m=[0.6, 3.0], z_m=[0.75, 2.55], floors="2-", cols=3, colour="#f0f0ec")]),
                 dict(edge=wall("corner", 0, 6.9), floors_m={"first": 4.25, "others": 3.2, "count": 5}, colour="#b9552f", source="p2", elements=[
                     dict(upper, floors=[2, 3, 4, 5], repeat=dict(n=3, pitch_m=2.6))])],
             roofs=[dict(form="flat", height_m=18.4, parapet_m=0.9, guessed=["parapet_m"])],
             on_roof=[dict(what="water tank", edge=wall("corner", 8.0, 0), x_m=[6.5, 8.7], back_m=[5.0, 7.2], h_m=2.1, round=True,
                           colour="#e6b800", source="p2", guessed=["back_m", "h_m"])]),
        dict(building="gable", at=at("gable"), source="p1", colour="#e9e3d2",
             fronts=[dict(edge=wall("gable", 17.9, 0.4), colour="#e9e3d2", floors_m=[0.0, 3.3], elements=[
                 dict(kind="opening", what="shop window", x_m=[0.4, 4.4], z_m=[0.4, 2.5], cols=3, colour="#6b3f22"),
                 dict(kind="opening", what="door", x_m=[5.2, 6.2], z_m=[0.0, 2.25], fill="solid", colour="#6b3f22"),
                 dict(kind="opening", x_m=[1.1, 2.9], z_m=[0.8, 2.3], floors=2, cols=2, repeat=dict(n=2, pitch_m=3.3), colour="#6b3f22"),
                 dict(kind="canopy", what="awning", x_m=[0.2, 4.7], z_m=2.95, out_m=1.4, drop_m=0.45, colour="#c8322b", guessed=["out_m", "drop_m"])])],
             roofs=[dict(form="pitched", eaves=[wall("gable", 14.2, 6.6), wall("gable", 21.6, 6.6)], pitch_deg=34, colour="#5a6470",
                         guessed=["pitch_deg"])]),
        dict(building="tower", at=at("tower"), source="p2", colour="#dfe3e6",
             fronts=[
                 dict(edge=wall("podium", 31.6, 0), colour="#8b9097", floors_m=[0.0, 4.6], elements=[
                     dict(kind="opening", what="glazed corner", x_m=[0.0, 17.2], z_m=[0.2, 3.9], cols=8, colour="#2c2f33"),
                     dict(kind="band", z_m=[4.05, 4.55], out_m=0.45, colour="#6a2c8f", turns_corner=True),
                     dict(kind="canopy", what="entrance canopy", x_m=[6.0, 12.0], z_m=3.4, out_m=2.2, posts=2, colour="#3d4248", guessed=["out_m"]),
                     dict(kind="opening", x_m=[1.2, 5.6], z_m=[0.9, 3.0], floors=2, cols=3, repeat=dict(n=3, pitch_m=5.6), colour="#2c2f33")]),
                 dict(edge=wall("podium", 22.4, 8.2), colour="#8b9097", elements=[
                     dict(kind="opening", what="glazed corner", x_m=[10.4, 16.5], z_m=[0.2, 3.9], cols=3, colour="#2c2f33"),
                     dict(kind="band", z_m=[4.05, 4.55], out_m=0.45, colour="#6a2c8f", turns_corner=True)]),
                 dict(edge=wall("tower", 32.2, 0, 2), colour="#dfe3e6", floors_m=[0.0] + [8.9 + 2.85 * k for k in range(12)], elements=[
                     dict(kind="opening", x_m=[0.8, 3.1], z_m=[0.9, 2.3], floors="2-", cols=2, repeat=dict(n=3, pitch_m=4.15), colour="#f0f0ec"),
                     dict(kind="balcony", x_m=[4.6, 7.6], z_m=0.15, floors="3-", out_m=1.1, rail="glass", colour="#c3c8cc", guessed=["out_m"])])],
             roofs=[dict(block=2, colour="#777b7d"), dict(block=1, parapet_m=1.0, colour="#8d8f8e", guessed=["parapet_m"])]),
        dict(building="ell", at=at("ell"), source="p3", colour="#7d8f6a",
             fronts=[dict(edge=wall("ell", 7.4, -17.2), colour="#7d8f6a", floors_m=[0.0, 3.75, 7.15], elements=[
                 dict(kind="opening", what="shutter", x_m=[1.0, 5.2], z_m=[0.0, 2.8], fill="solid", colour="#9aa0a6"),
                 dict(kind="opening", x_m=[1.0, 3.0], z_m=[0.8, 2.4], floors="2-3", cols=2, repeat=dict(n=3, pitch_m=2.5), colour="#f0f0ec"),
                 dict(kind="band", what="cornice", z_m=[10.0, 10.3], out_m=0.25, colour="#e8e8e0")])]),
        dict(building="house", at=at("house"), source="guess", colour="#d9b38c",
             fronts=[dict(edge=wall("house", 29.0, -17.2), elements=[
                 dict(kind="opening", x_m=[1.4, 3.4], z_m=[0.8, 2.2], cols=2, repeat=dict(n=2, pitch_m=4.6))])]),
    ]


def street():
    """Things along the made-up street, one or a row of every kind."""
    def before(name, s, d, x, out):
        return dict(building=name, edge=wall(name, s, d), x_m=x, out_m=out)
    across = 180.0 - math.degrees(TURN)                  # the bearing from the long fronts to the far side
    return [
        dict(kind="tree", source="p1", stands=before("corner", 8.0, 0, 1.0, 3.4), to=list(place(38.0, -3.4)), n=5, height_m=5.8, crown_m=2.9,
             colour="#6f8f3c", guessed=["to", "crown_m"]),
        dict(kind="lamp", source="p1", stands=list(place(0.5, -4.1)), to=list(place(40.5, -4.1)), n=3, faces_deg=across, height_m=8.2,
             colour="#3f4a52"),
        dict(kind="bollard", source="p2", stands=list(place(-1.6, -3.0)), to=list(place(-1.6, 2.2)), n=5, colour="#c9b037"),
        dict(kind="bench", source="p1", stands=list(place(18.5, -3.2)), faces_deg=across, back=True),
        dict(kind="planter", source="p1", stands=list(place(23.4, -2.6)), to=list(place(27.0, -2.6)), n=2, faces_deg=across, plant_colour="#8d5a8f"),
        dict(kind="box", what="switch cabinet", source="p2", stands=before("gable", 17.9, 0.4, 4.9, 0.4), width_m=1.15, height_m=1.45, colour="#3f7d6a",
             guessed=["stands"]),
        dict(kind="pole", what="parking sign", source="p2", stands=list(place(13.8, -3.9)), faces_deg=across, plate_m=[0.55, 0.75]),
        dict(kind="shelter", source="p3", stands=list(place(29.5, -13.6)), faces_deg=(across + 180) % 360),
        dict(kind="rail", source="p3", stands=list(place(3.2, -14.2)), to=list(place(19.2, -14.2)), colour="#e7e7e2"),
        dict(kind="shrub", source="guess", stands=list(place(21.0, -16.0)), to=list(place(23.2, -16.6)), n=3),
        dict(kind="tree", source="p3", stands=list(place(34.6, -20.5)), shape="cone", height_m=7.4, crown_m=3.1, crown_from_m=0.6, colour="#3d5f45"),
    ]


PHOTOS = {"asked": dict(whose="made up: the office took them", date="2031-04-05"), "photos": [
    dict(id="p1", file="photo-1.png", date="2031-04-02", rights="own", shows="the corner building's long front, the gabled shop",
         hidden="the lowest half metre behind a hedge"),
    dict(id="p2", file="not-drawn-2.png", date="2031-04-02", rights="own", shows="the side street and the tower"),
    dict(id="p3", service="kakao", seen_by="person", date="2031-02", rights="look only", shows="the green building across the street"),
]}


def draw(reading):
    """The corner building's long front as a photograph would show it, seen at an angle."""
    from PIL import Image, ImageDraw
    f, scale = reading["fronts"][0], 60
    w, h = f["width_m"], reading["roofs"][0]["height_m"]
    flat = Image.new("RGB", (round(w * scale), round(h * scale)), f["colour"])
    pen = ImageDraw.Draw(flat)
    for row in range(int(h / 0.4) + 1):                  # large bricks, some a little darker, and rain marks
        for k in range(-1, int(w / 0.9) + 1):
            x, y = (k + 0.5 * (row % 2)) * 0.9 * scale, row * 0.4 * scale
            tone = (185, 85, 47) if (row * 7 + k * 5) % 6 else (150, 62, 34)
            pen.rectangle((x + 1, y + 1, x + 0.9 * scale - 1, y + 0.4 * scale - 1), fill=tone, outline="#8f4426")
    for x in (2.95, 5.4, 7.85):
        pen.rectangle((x * scale - 3, 0, x * scale + 3, 9 * scale), fill="#7d3a20")
    levels = [0.0] + [f["floors_m"]["first"] + f["floors_m"]["others"] * k for k in range(f["floors_m"]["count"] - 1)]
    for el in sorted(f["elements"], key=lambda e: e["kind"] != "finish"):
        rep = el.get("repeat", dict(n=1, pitch_m=0))
        x0, x1 = el.get("x_m", [0.0, w])
        for z in levels[1:] if el.get("floors") else [0.0]:
            for k in range(rep["n"]):
                a, b = (x0 + k * rep["pitch_m"]) * scale, (x1 + k * rep["pitch_m"]) * scale
                top, low = (h - z - el["z_m"][1]) * scale, (h - z - el["z_m"][0]) * scale
                pen.rectangle((a, top, b, low), fill=el["colour"])
                if el["kind"] == "opening":
                    pen.rectangle((a + 5, top + 5, b - 5, low - 5), fill=el.get("glass_colour", "#a9bcc2"))
    x, y = PASSER[0] + 0.4, h - 0.9                      # the passer-by: a body and a head
    pen.rectangle(((x - 0.25) * scale, (y - 0.5) * scale, (x + 0.25) * scale, h * scale), fill="#203a8c")
    pen.ellipse(((x - 0.17) * scale, (y - 0.9) * scale, (x + 0.17) * scale, (y - 0.5) * scale), fill=SKIN)
    sides = [(0, flat.height), (flat.width, flat.height), (flat.width, 0), (0, 0)]
    photo = Image.new("RGB", (1240, 930), "#b9cbd8")
    ImageDraw.Draw(photo).rectangle((0, 780, 1240, 930), fill="#6f6f6c")
    back = measure.homography(CORNERS, sides)
    photo.paste(flat.transform(photo.size, Image.Transform.PERSPECTIVE, back, Image.Resampling.BICUBIC), (0, 0),
                Image.new("L", flat.size, 255).transform(photo.size, Image.Transform.PERSPECTIVE, back))
    return photo


def write_masses(path):
    import rhino3dm as r
    model = r.File3dm()
    model.Settings.ModelUnitSystem = r.UnitSystem.Millimeters
    for name, colour in (("masses", (205, 205, 205)), ("ground", (150, 150, 140))):
        layer = r.Layer()
        layer.Name, layer.Color = name, (*colour, 255)
        model.Layers.Add(layer)

    def on(k, name):
        a = r.ObjectAttributes()
        a.LayerIndex, a.Name = k, name
        return a

    def mesh(points, faces):
        m = r.Mesh()
        for p in points:
            m.Vertices.Add(*(v * 1000.0 for v in p))
        for f in faces:
            m.Faces.AddFace(*f)
        m.Normals.ComputeNormals()
        return m

    for name, (plan, height) in MASSES.items():
        z = level(min(p[0] for p in plan)) * 1000.0
        pl = r.Polyline([r.Point3d(*(v * 1000.0 for v in place(*p)), z) for p in plan + plan[:1]])
        body = r.Extrusion.Create(r.PolylineCurve(pl), height * 1000.0, True)
        if abs(body.GetBoundingBox(True).Min.Z - z) > 1.0:
            body = r.Extrusion.Create(r.PolylineCurve(pl), -height * 1000.0, True)
        model.Objects.AddExtrusion(body, on(0, name))
    plan, eaves, top = HOUSE
    z = level(plan[0][0])
    corners = [place(*p) for p in plan]
    tip = (sum(p[0] for p in corners) / 4, sum(p[1] for p in corners) / 4, z + top)
    model.Objects.AddMesh(mesh([p + (z,) for p in corners] + [p + (z + eaves,) for p in corners] + [tip],
                               [(0, 3, 2, 1), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
                                (4, 5, 8), (5, 6, 8), (6, 7, 8), (7, 4, 8)]), on(0, "house"))
    s = [-25, 0, 25, 50, 75]
    d = [-55, -15, 0, 40]
    model.Objects.AddMesh(mesh([place(a, b) + (level(a),) for b in d for a in s],
                               [(j * 5 + i, j * 5 + i + 1, j * 5 + i + 6, j * 5 + i + 5) for j in range(3) for i in range(4)]), on(1, "ground"))
    if not model.Write(path, 8):
        sys.exit("could not write %s" % path)


def main():
    if len(sys.argv) != 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        sys.exit(0 if sys.argv[1:2] in (["-h"], ["--help"]) else 2)
    out, skill = os.path.abspath(sys.argv[1]), os.path.dirname(HERE)
    if out == skill or out.startswith(skill + os.sep) or (os.path.isdir(out) and os.listdir(out)):
        sys.exit("give a new or empty folder outside the skill")
    os.makedirs(os.path.join(out, "fronts"))
    rows = fronts()
    for r in rows:
        with open(os.path.join(out, "fronts", r["building"] + ".json"), "w", encoding="utf-8") as f:
            json.dump(r, f, ensure_ascii=False, indent=1)
    with open(os.path.join(out, "street.json"), "w", encoding="utf-8") as f:
        json.dump(street(), f, ensure_ascii=False, indent=1)
    with open(os.path.join(out, "photos.json"), "w", encoding="utf-8") as f:
        json.dump(PHOTOS, f, ensure_ascii=False, indent=1)
    draw(rows[0]).save(os.path.join(out, "photo-1.png"))
    write_masses(os.path.join(out, "masses.3dm"))
    print("made up in %s; its ground layer is --terrain ground, its masses --masses masses" % out)


if __name__ == "__main__":
    main()
