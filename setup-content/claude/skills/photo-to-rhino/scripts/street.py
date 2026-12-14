"""What stands on the street, from one JSON file (references/street.md) to parts. Standard library only, no Rhino.

parts_of(file, buildings, photos, ground, taken) -> (parts, notes, (values read, values guessed)). A part is what readings.py makes,
with `group` (one thing's parts belong together) and either `solid` (shapes.py) or `rings`: closed loops one over the other, joined
by faces and closed at both ends, for leaves. Each thing is drawn in its own frame: x to its right, y to its front, z up from the
ground under it."""
import math

import shapes as s
from readings import NEEDED, STEEL, Wrong, settle

ROUND = 16                                               # corners of a round post
WHERE = dict(stands=NEEDED, to=None, n=1, faces_deg=None, ground_z=None, what=None)
KINDS = {                                                # the values of each kind, with the guess that fills a gap
    "tree": dict(height_m=6.5, crown_m=3.6, crown_from_m=2.4, trunk_m=0.22, shape="round", colour="#5f7f3f", trunk_colour="#6b5a49"),
    "shrub": dict(height_m=0.9, width_m=1.1, colour="#5b7a41"),
    "planter": dict(width_m=1.3, depth_m=0.65, height_m=0.55, plant_m=0.5, colour="#b5b0a6", plant_colour="#5b7a41"),
    "lamp": dict(height_m=7.5, arm_m=1.3, arms=1, post_m=0.15, head_m=0.65, colour=STEEL),
    "pole": dict(height_m=3.2, post_m=0.09, plate_m=None, plate_colour="#2f5fa8", colour=STEEL),
    "bollard": dict(height_m=0.9, post_m=0.13, colour=STEEL),
    "bench": dict(width_m=1.7, depth_m=0.48, height_m=0.44, back=False, colour="#8a6a4a"),
    "box": dict(width_m=0.9, depth_m=0.45, height_m=1.3, lip_m=0.03, colour="#8f9a94"),
    "shelter": dict(width_m=3.8, depth_m=1.4, height_m=2.45, colour=STEEL, glass_colour="#a9bcc2"),
    "rail": dict(height_m=0.95, post_every_m=1.6, bars=2, colour=STEEL),
}
SHAPES = {                                               # a crown's outline: (height, width) from its foot to its top, both 0 to 1
    "round": ((0.0, 0.35), (0.12, 0.72), (0.32, 0.97), (0.55, 1.0), (0.78, 0.8), (0.93, 0.48), (1.0, 0.16)),
    "column": ((0.0, 0.5), (0.1, 0.85), (0.4, 1.0), (0.75, 0.88), (0.93, 0.5), (1.0, 0.15)),
    "cone": ((0.0, 0.7), (0.07, 1.0), (0.35, 0.72), (0.7, 0.36), (1.0, 0.06)),
}


class Thing:
    """One thing at one place: puts parts in its own frame into the model."""

    def __init__(self, at, faces, z, marks, kind, group, out):
        b = math.radians(faces)
        self.p, self.f, self.r, self.z = at, (math.sin(b), math.cos(b)), (math.cos(b), -math.sin(b)), z
        self.marks, self.kind, self.group, self.out = marks, kind, group, out

    def at(self, x, y, z):
        return (self.p[0] + self.r[0] * x + self.f[0] * y, self.p[1] + self.r[1] * x + self.f[1] * y, self.z + z)

    def put(self, colour, name, layer=None, **shape):
        self.out.append(dict(self.marks, layer="street::" + (layer or self.kind), colour=colour.lower(), name=name, group=self.group,
                             building="", edge="", kind=self.kind, **shape))

    def box(self, colour, name, x0, x1, y0, y1, z0, z1, layer=None, hole=0.0):
        """A block; with hole, only its wall of that thickness."""
        def ring(d):
            return [(x0 + d, y0 + d), (x1 - d, y0 + d), (x1 - d, y1 - d), (x0 + d, y1 - d)]
        loops = [ring(0.0)] + ([ring(hole)[::-1]] if hole else [])
        self.put(colour, name, layer, solid=tuple([[self.at(x, y, z) for x, y in loop] for loop in loops] for z in (z0, z1)))

    def post(self, colour, name, z0, z1, r0, r1=None, x=0.0, y=0.0, layer=None):
        turn = [2 * math.pi * k / ROUND for k in range(ROUND)]
        self.put(colour, name, layer, solid=tuple([[self.at(x + r * math.cos(a), y + r * math.sin(a), z) for a in turn]]
                                                  for z, r in ((z0, r0), (z1, r0 if r1 is None else r1))))

    def leaves(self, colour, name, z0, z1, wide, deep, shape):
        """A crown that is not quite round, the same every time for the same place."""
        seed = (self.p[0] * 1.7 + self.p[1] * 2.3) % (2 * math.pi)
        rings = []
        for k, (up, w) in enumerate(SHAPES[shape]):
            ring = []
            for i in range(14):
                a = 2 * math.pi * i / 14
                r = w * (0.93 + 0.07 * math.sin(3 * a + seed + k) * math.cos(2 * a - seed + 1.9 * k))   # never over the read width
                ring.append(self.at(wide / 2 * r * math.cos(a), deep / 2 * r * math.sin(a), z0 + (z1 - z0) * up))
            rings.append(ring)
        self.put(colour, name, "leaves", rings=rings)


def beam(a, b, size):
    """A square bar between two points, its ends upright."""
    along = (b[0] - a[0], b[1] - a[1])
    n = math.hypot(*along)
    side = (-along[1] / n * size / 2, along[0] / n * size / 2)
    return tuple([[(p[0] + i * side[0], p[1] + i * side[1], p[2] + j * size / 2) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]] for p in (a, b))


def tree(t, v, where):
    if v["shape"] not in SHAPES:
        raise Wrong("%s: shape is one of %s" % (where, ", ".join(SHAPES)))
    if not 0.0 <= v["crown_from_m"] < v["height_m"] - 0.3:
        raise Wrong("%s: crown_from_m lies between the ground and the tree's top" % where)
    low = v["crown_from_m"]
    t.post(v["trunk_colour"], "trunk", -0.1, low + 0.35 * (v["height_m"] - low), v["trunk_m"] / 2, v["trunk_m"] / 3, layer="trunk")
    t.leaves(v["colour"], "crown", low, v["height_m"], v["crown_m"], v["crown_m"], v["shape"])


def shrub(t, v, where):
    t.leaves(v["colour"], "shrub", -0.05, v["height_m"], v["width_m"], v["width_m"], "round")


def planter(t, v, where):
    w, d, h = v["width_m"] / 2, v["depth_m"] / 2, v["height_m"]
    wall = min(0.07, d / 4)
    t.box(v["colour"], "planter", -w, w, -d, d, -0.05, h, hole=wall)
    t.box("#54463a", "soil", -w + wall / 2, w - wall / 2, -d + wall / 2, d - wall / 2, 0.0, h - 0.06)
    if v["plant_m"] > 0.0:
        t.leaves(v["plant_colour"], "plants", h - 0.08, h + v["plant_m"], 2 * w - wall, 2 * d - wall, "round")


def lamp(t, v, where):
    h, r, arms = v["height_m"], v["post_m"] / 2, int(v["arms"])
    if arms not in (0, 1, 2):
        raise Wrong("%s: arms is 0 (a light on top), 1 or 2" % where)
    t.post(v["colour"], "foot", -0.1, 0.12, r * 2.2)
    t.post(v["colour"], "post", 0.12, h, r, r * 0.6)
    if arms == 0:
        t.post("#f2efe4", "light", h, h + v["head_m"] * 0.6, v["head_m"] * 0.22, v["head_m"] * 0.3)
    for way in (1, -1)[:arms]:
        end = way * v["arm_m"]
        t.put(v["colour"], "arm", solid=beam(t.at(0, 0, h - 0.15), t.at(0, end, h - 0.03), 0.07))
        a, b = sorted((end - way * 0.05, end + way * v["head_m"]))
        t.box(v["colour"], "head", -0.12, 0.12, a, b, h - 0.07, h + 0.05)


def pole(t, v, where):
    r = v["post_m"] / 2
    t.post(v["colour"], "post", -0.1, v["height_m"], r)
    if v["plate_m"]:
        w, h = v["plate_m"]
        t.box(v["plate_colour"], "plate", -w / 2, w / 2, r, r + 0.02, v["height_m"] - h - 0.05, v["height_m"] - 0.05)


def bollard(t, v, where):
    r, h = v["post_m"] / 2, v["height_m"]
    t.post(v["colour"], "post", -0.1, h - r * 0.6, r)
    t.post(v["colour"], "cap", h - r * 0.6, h, r, r * 0.55)


def bench(t, v, where):
    w, d, h = v["width_m"] / 2, v["depth_m"] / 2, v["height_m"]
    for x in (-w + 0.15, w - 0.15):
        t.box(STEEL, "leg", x - 0.03, x + 0.03, -d + 0.04, d - 0.04, -0.05, h - 0.05)
    t.box(v["colour"], "seat", -w, w, -d, d, h - 0.05, h)
    if v["back"]:
        t.box(v["colour"], "back", -w, w, -d, -d + 0.04, h + 0.12, h + 0.42)
        for x in (-w + 0.15, w - 0.15):
            t.box(STEEL, "back post", x - 0.02, x + 0.02, -d - 0.03, -d, h - 0.05, h + 0.4)


def a_box(t, v, where):
    w, d, h, lip = v["width_m"] / 2, v["depth_m"] / 2, v["height_m"], v["lip_m"]
    t.box(v["colour"], "box", -w, w, -d, d, -0.05, h - (0.05 if lip > 0 else 0.0))
    if lip > 0:
        t.box(v["colour"], "lid", -w - lip, w + lip, -d - lip, d + lip, h - 0.05, h)


def shelter(t, v, where):
    w, d, h = v["width_m"] / 2, v["depth_m"] / 2, v["height_m"]
    for x in (-w + 0.1, w - 0.1):
        for y in (-d + 0.1, d - 0.1):
            t.box(v["colour"], "post", x - 0.04, x + 0.04, y - 0.04, y + 0.04, -0.05, h - 0.1)
    t.box(v["colour"], "roof", -w, w, -d, d, h - 0.1, h)
    t.box(v["glass_colour"], "glass", -w + 0.15, w - 0.15, -d + 0.095, -d + 0.105, 0.2, h - 0.2, "glass")


MAKE = dict(tree=tree, shrub=shrub, planter=planter, lamp=lamp, pole=pole, bollard=bollard, bench=bench, box=a_box, shelter=shelter)


def rail(v, marks, a, b, ground, group, out):
    """Posts from a to b, each on the ground under it, and bars between them."""
    n = max(1, round(math.dist(a, b) / v["post_every_m"]))
    feet = []
    for k in range(n + 1):
        p = tuple(a[i] + (b[i] - a[i]) * k / n for i in (0, 1))
        feet.append(p + (ground(p),))
        t = Thing(p, math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])), feet[-1][2], marks, "rail", group, out)
        t.box(v["colour"], "post", -0.025, 0.025, -0.025, 0.025, -0.1, v["height_m"])
    for k in range(int(v["bars"])):
        up = v["height_m"] * (1.0 - k / max(1, int(v["bars"]))) - 0.03
        for p, q in zip(feet, feet[1:]):
            t = Thing(p[:2], 0.0, p[2], marks, "rail", group, out)
            t.put(v["colour"], "bar", solid=beam((p[0], p[1], p[2] + up), (q[0], q[1], q[2] + up), 0.04))


def place(v, buildings, where):
    """[x, y], or {"building", "edge", "x_m", "out_m"} -> (the plan point, the bearing the wall looks to or None)."""
    if isinstance(v, dict) and set(v) == {"building", "edge", "x_m", "out_m"}:
        edges = {e.id: e for b in buildings.get(v["building"], []) for e in b["edges"]}
        if v["edge"] not in edges:
            raise Wrong("%s: no wall %s of a building %s among the fronts of this build; give [x, y]" % (where, v["edge"], v["building"]))
        e = edges[v["edge"]]
        return e.at(v["x_m"], -v["out_m"]), e.bearing
    if isinstance(v, list) and len(v) == 2 and all(isinstance(c, (int, float)) for c in v):
        return (float(v[0]), float(v[1])), None
    raise Wrong("%s: a place is [x, y] in the model, or {\"building\", \"edge\", \"x_m\", \"out_m\"}" % where)


def parts_of(things, buildings, photos, ground, taken=lambda p: False):
    """things: the file's list. buildings: {name: its blocks}. ground(p): the street's height there, or None. taken(p): a building
    stands there."""
    out, notes, count = [], [], [0, 0]
    if not isinstance(things, list):
        raise Wrong("street: a list of things")
    for i, given in enumerate(things):
        kind = given.get("kind")
        where = "street, thing %d (%s%s)" % (i + 1, kind, " " + given["what"] if given.get("what") else "")
        if kind not in KINDS:
            raise Wrong("%s: kind is one of %s" % (where, ", ".join(KINDS)))
        v, marks = settle(given, dict(WHERE, **KINDS[kind]), where, photos)
        for k, side in enumerate(("read", "guessed")):
            count[k] += len([x for x in marks[side].split(", ") if x])
        for key, x in v.items():
            if key.endswith("_m") and key != "plate_m" and (not isinstance(x, (int, float)) or x < 0 or (x == 0 and key in (
                    "height_m", "width_m", "depth_m", "post_m", "trunk_m", "crown_m", "post_every_m"))):
                raise Wrong("%s: %s is a length in metres" % (where, key))
        a, bearing = place(v["stands"], buildings, where)
        b = place(v["to"], buildings, where + ", to")[0] if v["to"] else None
        n = int(v["n"])
        if kind == "rail" and (b is None or math.dist(a, b) < 0.3 or n != 1):
            raise Wrong("%s: a rail runs from stands to to, and takes no n" % where)
        if kind != "rail" and (n < 1 or (n > 1) != (b is not None)):
            raise Wrong("%s: a row takes both to and n, at least 2" % where)
        faces = v["faces_deg"] if v["faces_deg"] is not None else bearing
        if faces is None:
            faces = 0.0
            if kind in ("lamp", "pole", "bench", "shelter", "box", "planter"):
                notes.append("%s: faces north, because the file does not say where it faces (faces_deg)" % where)

        def foot(p):
            z = v["ground_z"] if v["ground_z"] is not None else ground(p)
            if z is None:
                raise Wrong("%s: no ground under (%.2f, %.2f): give ground_z, or the terrain's layer" % (where, *p))
            return z
        spots = [a] if n == 1 else [tuple(a[k] + (b[k] - a[k]) * j / (n - 1) for k in (0, 1)) for j in range(n)]
        for p in spots + ([b] if kind == "rail" else []):
            if taken(p):
                raise Wrong("%s: (%.2f, %.2f) lies inside a building" % (where, *p))
        if kind == "rail":
            rail(v, marks, a, b, foot, "%d" % (i + 1), out)
            continue
        for j, p in enumerate(spots):
            MAKE[kind](Thing(p, faces, foot(p), marks, kind, "%d.%d" % (i + 1, j + 1), out), v, where)
    return out, notes, tuple(count)
