"""From the readings of one building (a JSON file, references/readings.md) to its parts. Standard library only, no Rhino.

parts_of(reading, blocks, photos, ground) -> (parts, notes, (values read, values guessed), plates). A part is a dict: layer, name, colour, solid (shapes.py), and
the texts building, edge, source, read, guessed. Every value is one or the other: what the file states from a photograph is
read unless its name stands in `guessed`, and whatever this program fills in is guessed. A plate is what plates.py needs to lay a
photograph on one front."""
import json
import math
import re

import shapes as s

NEEDED = object()
DARK, GREY, STEEL = "#23272b", "#c9c6bf", "#5d6166"
PLACE = {"floors": None, "repeat": None, "what": None}
ELEMENTS = {                                             # the values of each kind, with the guess that fills a gap
    "opening": dict(x_m=NEEDED, z_m=NEEDED, cols=1, rows=1, frame_m=0.07, recess_m=0.16, fill="glass", colour=STEEL,
                    glass_colour="#a9bcc2"),
    "finish": dict(x_m=None, z_m=NEEDED, colour=NEEDED),
    "band": dict(x_m=None, z_m=NEEDED, out_m=0.1, colour=NEEDED, turns_corner=False),
    "sign": dict(x_m=NEEDED, z_m=NEEDED, out_m=0.28, gap_m=0.08, colour=NEEDED),
    "canopy": dict(x_m=None, z_m=NEEDED, out_m=1.2, drop_m=0.0, thick_m=0.09, posts=0, colour=NEEDED),
    "balcony": dict(x_m=None, z_m=NEEDED, out_m=1.2, rail_m=1.1, rail="solid", colour=GREY),
}
ROOF = dict(block=None, form="flat", height_m=None, parapet_m=0.7, pitch_deg=30.0, eaves=None, overhang_m=0.35, colour="#8d8f8e")
ON_ROOF = dict(edge=NEEDED, x_m=NEEDED, back_m=NEEDED, h_m=NEEDED, round=False, colour=GREY, what=None)
FRONT = dict(edge=NEEDED, width_m=None, floors_m=None, ground_z=None, colour=GREY, elements=(), picture=None)
PICTURE = dict(photo=NEEDED, corners=NEEDED, on=NEEDED, cover=(), private=None)
BUILDING = dict(building=NEEDED, at=NEEDED, colour=GREY, fronts=(), roofs=(), on_roof=(), note=None)
MARKS = ("source", "guessed", "kind")
NO_VALUE = ("edge", "block", "elements", "what", "building", "at", "fronts", "roofs", "on_roof", "note", "floors", "repeat", "eaves", "picture")
PERSON_ONLY = ("kakao", "google")                        # their terms let no program read the pictures (site-to-rhino, street-view.md)
SERVICES = PERSON_ONLY + ("naver", "vworld")
RIGHTS = ("own", "permission", "look only", "unknown")
FINISH_M = 0.015
MAY_SHOW = ("own", "permission")                        # the rights with which a photograph may lie on a wall
ASIDE = 0.8                                              # what stands out hides this much wall beside it, for each metre it stands out


class Wrong(Exception):
    """What the files say cannot be built; the message says where and why."""


def load(path):
    with open(path, encoding="utf-8-sig") as f:
        try:
            return json.load(f)
        except ValueError as e:
            raise Wrong("%s is not readable JSON: %s" % (path, e))


def check_photos(rows):
    """The list of photographs -> {id: row}. A view in a map service has no file here, and two of them need a person's eyes.

    With {"asked": ..., "photos": [...]} it holds the user's answer on whose photographs they are, which pictures on walls need."""
    asked = False
    if isinstance(rows, dict):
        answer = rows.get("asked")
        if answer is not None and not (isinstance(answer, dict) and answer.get("whose") and answer.get("date")):
            raise Wrong("photos: asked is {\"whose\": what the user said, \"date\": when}")
        asked, rows = answer is not None, rows.get("photos")
    if not isinstance(rows, list):
        raise Wrong("photos: a list of rows, or {\"asked\": {...}, \"photos\": [rows]}")
    out = {}
    for r in rows:
        name = r.get("id")
        if not name or name in out or name == "guess":
            raise Wrong("photos: every row needs an id of its own (found %r)" % name)
        if not r.get("date"):
            raise Wrong("photos: %s has no date (write \"unknown\" when nobody knows)" % name)
        service = r.get("service")
        if service:
            if service not in SERVICES:
                raise Wrong("photos: %s: service is one of %s" % (name, ", ".join(SERVICES)))
            if r.get("file"):
                raise Wrong("photos: %s: no picture of a map service is kept, so it has no file" % name)
            if service in PERSON_ONLY and r.get("seen_by") != "person":
                raise Wrong("photos: %s: only a person may read %s's street view; write \"seen_by\": \"person\" when one did"
                            % (name, service))
        elif not r.get("file") or r.get("rights") not in RIGHTS:
            raise Wrong("photos: %s needs a file, and rights: one of %s" % (name, ", ".join(RIGHTS)))
        out[name] = dict(r, asked=asked)
    return out


def settle(given, form, where, photos, source=None):
    """-> (values with every gap filled, the part's texts source, read, guessed)."""
    strange = set(given) - set(form) - set(MARKS)
    if strange:
        raise Wrong("%s: unknown key %s; known: %s" % (where, ", ".join(sorted(strange)), ", ".join(sorted(form))))
    source = given.get("source", source)
    if source is None:
        raise Wrong("%s: no source: the id of a photograph, or \"guess\"" % where)
    if source != "guess" and source not in photos:
        raise Wrong("%s: source %s is not in the list of photographs" % (where, source))
    marked = given.get("guessed", [])
    if not isinstance(marked, list) or set(marked) - set(given):
        raise Wrong("%s: guessed is a list of keys that stand beside it" % where)
    values, read, guessed = {}, [], []
    for key, gap in form.items():
        v = given.get(key)
        if v is None and gap is NEEDED:
            raise Wrong("%s: %s is missing" % (where, key))
        values[key] = gap if v is None else v
        if key in NO_VALUE or (v is None and gap is None):
            continue
        (guessed if v is None or source == "guess" or key in marked else read).append(key)
        if key == "colour" or key.endswith("_colour"):
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(values[key])):
                raise Wrong("%s: %s is written #RRGGBB" % (where, key))
    return values, dict(source=source, read=", ".join(read), guessed=", ".join(guessed))


def storeys(v, where):
    """floors_m -> the levels of the floors over the street. A list, or {"first", "others", "count"}."""
    if v is None:
        return [0.0]
    if isinstance(v, dict):
        try:
            return [0.0] + [v["first"] + v["others"] * k for k in range(int(v["count"]) - 1)]
        except (KeyError, TypeError):
            raise Wrong("%s: floors_m is a list of levels, or {\"first\", \"others\", \"count\"}" % where)
    if sorted(v) != list(v) or len(set(v)) != len(v):
        raise Wrong("%s: floors_m rises from floor to floor" % where)
    return [float(z) for z in v]


def floor_list(v, count, where):
    """ "2-5", "2-", 3 or [2, 4] -> floor numbers; the ground floor is 1."""
    if isinstance(v, str) and re.fullmatch(r"\d+-\d*", v):
        a, b = v.split("-")
        v = list(range(int(a), int(b or count) + 1))
    v = [v] if isinstance(v, int) else v
    if not isinstance(v, list) or not v or any(not isinstance(k, int) or not 1 <= k <= count for k in v):
        raise Wrong("%s: floors %r, but the front has %d floor(s)" % (where, v, count))
    return v


def copies(el, floors, wall, stretch, where):
    """Every (x0, x1, z0, z1) of an element; x in the model's metres, z over the street."""
    x = [v * stretch for v in el["x_m"]] if el["x_m"] else [0.0, wall]
    z = el["z_m"] if isinstance(el["z_m"], list) else [el["z_m"], el["z_m"]]
    if len(x) != 2 or len(z) != 2 or x[0] >= x[1] or z[0] > z[1]:
        raise Wrong("%s: x_m and z_m are [from, to]" % where)
    rep = el["repeat"] or {"n": 1, "pitch_m": 0.0}
    if set(rep) != {"n", "pitch_m"}:
        raise Wrong("%s: repeat is {\"n\", \"pitch_m\"}" % where)
    levels = [floors[k - 1] for k in floor_list(el["floors"], len(floors), where)] if el["floors"] else [0.0]
    out = []
    for level in levels:
        for i in range(int(rep["n"])):
            a, b = (v + i * rep["pitch_m"] * stretch for v in x)
            if a < -0.15 or b > wall + 0.15:
                raise Wrong("%s: x %.2f to %.2f m, but the wall is %.2f m wide" % (where, a, b, wall))
            a, b = (0.0 if a < 0.05 else a), (wall if b > wall - 0.05 else b)
            out.append((a, b, z[0] + level, z[1] + level))
    return out


def overlap(a, b):
    return min(a[1], b[1]) - max(a[0], b[0]) > 0.01 and min(a[3], b[3]) - max(a[2], b[2]) > 0.01


class Builder:
    def __init__(self, reading, blocks, photos, ground):
        self.photos, self.ground, self.notes, self.parts, self.count, self.plates = photos, ground, [], [], [0, 0], []
        self.b, self.marks = self.settle(reading, BUILDING, str(reading.get("building")), photos, reading.get("source"))
        self.name, self.blocks = self.b["building"], blocks
        self.edges = {e.id: (e, b) for b in blocks for e in b["edges"]}

    def put(self, layer, solid, colour, marks, name="", edge=""):
        self.parts.append(dict(marks, layer=layer, solid=solid, colour=colour.lower(), name=name or layer, edge=edge,
                               building=self.name))

    def build(self):
        self.roofs()
        fronts = {}
        for f in self.b["fronts"]:
            where = "%s, front %s" % (self.name, f.get("edge"))
            if f.get("edge") not in self.edges:
                raise Wrong("%s: no such wall; the building has %s" % (where, ", ".join(self.edges)))
            if f["edge"] in fronts:
                raise Wrong("%s: the wall stands twice in the file" % where)
            fronts[f["edge"]] = f
        for name, (edge, block) in self.edges.items():
            if block["kept"]:
                if name in fronts:
                    raise Wrong("%s: wall %s belongs to the sloped top, which is kept as the mass has it" % (self.name, name))
                continue
            if name in fronts:
                self.front(edge, block, fronts[name], "%s, front %s" % (self.name, name))
            else:                                        # no photograph of this wall: plain, in the building's colour
                self.wall(edge, block, [], self.b["colour"], dict(source="guess", read="", guessed="colour"), s.WALL)
        self.on_roof()
        return self.parts, self.notes, tuple(self.count), self.plates

    def settle(self, *given):
        values, marks = settle(*given)
        for i, side in enumerate(("read", "guessed")):
            self.count[i] += len([k for k in marks[side].split(", ") if k])
        return values, marks

    # --- roofs: they settle how high each block's walls stand
    def roofs(self):
        given = {}
        for r in self.b["roofs"]:
            k = r.get("block", self.blocks[-1]["block"] if len(self.blocks) == 1 else None)
            if k not in [b["block"] for b in self.blocks] or k in given:
                raise Wrong("%s: roofs: give each its block, one of %s" % (self.name, [b["block"] for b in self.blocks]))
            given[k] = r
        for b in self.blocks:
            where = "%s, roof of block %d" % (self.name, b["block"])
            b["carries"] = [o for o in self.blocks if o is not b and abs(o["z0"] - b["z1"]) < 0.05
                            and s.inside(s.inner_point(o["loops"][0]), b["loops"][0])]
            mine = given.get(b["block"])
            if b["kept"]:
                if mine:
                    raise Wrong("%s: block %d is the mass's own sloped top, kept as it is; leave its roof out, or model the mass "
                                "with a flat top" % (where, b["block"]))
                continue
            r, marks = self.settle(mine or {}, ROOF, where, self.photos, "guess" if mine is None else self.marks["source"])
            if r["form"] not in ("flat", "pitched"):
                raise Wrong("%s: form is flat or pitched" % where)
            flat = r["form"] == "flat"
            parapet = r["parapet_m"] if flat and not any(o["kept"] for o in b["carries"]) else 0.0
            if r["height_m"] is not None:
                if b["carries"]:
                    raise Wrong("%s: another block stands on it, so its height stays the model's" % where)
                b["z1"] = self.street(b["edges"][0], b) + r["height_m"] - parapet
                if b["z1"] < b["z0"] + 1.0:
                    raise Wrong("%s: height_m leaves nothing of the block" % where)
            b["wall_top"] = b["z1"] + parapet
            b["height_read"] = "height_m" in marks["read"]     # else it is the mass's, itself an estimate, or a guess
            if flat:
                if b["carries"] and len(b["loops"]) == 1 and all(
                        any(s.to_line(p, e.p, e.q) < 0.12 for o in b["carries"] for e in o["edges"]) for p in b["loops"][0]):
                    continue                             # the block above covers it
                top = b["z1"] - (0.02 if parapet < 0.02 else 0.0)
                loops = [s.offset(ring, 0.04) for ring in b["loops"]]
                self.put("roof", s.prism(loops, top - 0.15, top), r["colour"], marks, "roof deck")
                continue
            if len(b["loops"]) > 1 or b["carries"]:
                raise Wrong("%s: a pitched roof needs a block without a courtyard and with nothing on it" % where)
            names = [e.id for e in b["edges"]] if r["eaves"] in (None, "all") else r["eaves"]
            if not set(names) <= {e.id for e in b["edges"]} or not names:
                raise Wrong("%s: eaves: walls of this block (%s), or \"all\"" % (where, ", ".join(e.id for e in b["edges"])))
            try:
                roof = s.Pitched(b["loops"][0], [e for e in b["edges"] if e.id in names], r["pitch_deg"])
            except ValueError as e:
                raise Wrong("%s: %s" % (where, e))
            b["pitched"] = roof
            for plate in roof.plates(r["overhang_m"], 0.16, b["z1"]):
                self.put("roof", plate, r["colour"], marks, "pitched roof")

    def street(self, edge, block):
        z = self.ground(edge)
        return self.blocks[0]["z0"] if z is None else z

    # --- walls
    def wall(self, edge, block, openings, colour, marks, t, layer="wall"):
        """openings: rectangles over the block's own base. -> the height of the gable over the wall, or 0."""
        up, side = block["wall_top"] - block["z0"], "read" if block["height_read"] else "guessed"
        marks = dict(marks, **{side: ", ".join(k for k in (marks[side], "height_m") if k)})
        holes = list(openings)
        for o in block["carries"]:                       # no parapet where the block above stands on this very wall
            for e in o["edges"]:
                a, b = (((p[0] - edge.p[0]) * edge.u[0] + (p[1] - edge.p[1]) * edge.u[1]) for p in (e.p, e.q))
                off = max(abs((p[0] - edge.p[0]) * edge.n[0] + (p[1] - edge.p[1]) * edge.n[1]) for p in (e.p, e.q))
                if off < 0.12 and min(max(a, b), edge.w) - max(min(a, b), 0.0) > 0.1:
                    holes.append((min(a, b) - 0.01, max(a, b) + 0.01, block["z1"] - block["z0"], up + 1.0))
        ways = [m for m in (edge.left, edge.right) if m > 0]
        if sum(ways) > 0:
            t = min(t, 0.9 * edge.w / sum(ways))
        for loops in s.regions((0.0, edge.w, 0.0, up), holes):
            self.put(layer, s.slab(edge, loops, 0.0, t, block["z0"]), colour, marks, "wall", edge.id)
        if block.get("pitched") and edge not in block["pitched"].eaves:
            gable = block["pitched"].fill(edge, block["z1"], t)
            if gable:
                self.put(layer, gable, colour, marks, "gable", edge.id)
                return max(p[2] for p in gable[0][0]) - block["z1"]
        return 0.0

    def front(self, edge, block, given, where):
        f, marks = self.settle(given, dict(FRONT, colour=self.b["colour"]), where, self.photos, self.marks["source"])
        stretch = 1.0
        if f["width_m"]:
            stretch = edge.w / f["width_m"]
            if abs(stretch - 1.0) > 0.08:
                self.notes.append("%s: the photograph gives %.2f m of width, the model %.2f m" % (where, f["width_m"], edge.w))
        z = f["ground_z"] if f["ground_z"] is not None else self.street(edge, block)
        low, high = block["z0"] - z, block["wall_top"] - z   # the wall, counted from the street
        floors = storeys(f["floors_m"], where)
        if floors[-1] > high - 1.0:
            raise Wrong("%s: floor %d lies at %.2f m, but the wall ends at %.2f m" % (where, len(floors), floors[-1], high))

        groups = {k: [] for k in ELEMENTS}
        for i, el in enumerate(f["elements"]):
            kind = el.get("kind")
            if kind not in ELEMENTS:
                raise Wrong("%s, element %d: kind is one of %s" % (where, i + 1, ", ".join(ELEMENTS)))
            here = "%s, element %d (%s%s)" % (where, i + 1, kind, " " + el["what"] if el.get("what") else "")
            v, m = self.settle(el, dict(ELEMENTS[kind], **PLACE), here, self.photos, marks["source"])
            for c in copies(v, floors, edge.w, stretch, here):
                if c[2] < low - 0.05 or c[3] > high + (0.02 if kind in ("opening", "finish") else 3.0):
                    raise Wrong("%s: z %.2f to %.2f m, but the wall runs from %.2f to %.2f m over the street" % (here, c[2], c[3], low, high))
                if c[3] - c[2] < 0.02 and kind not in ("canopy", "balcony"):
                    raise Wrong("%s: z_m needs a height" % here)
                groups[kind].append((c, v, m, here))

        holes = [c for c, *_ in groups["opening"]]
        for i, a in enumerate(groups["opening"]):
            for b in groups["opening"][:i]:
                if overlap(a[0], b[0]):
                    raise Wrong("%s overlaps %s" % (a[3], b[3]))
        standing = groups["band"] + groups["sign"]
        for i, a in enumerate(standing):
            for b in standing[:i]:
                if overlap(a[0], b[0]) and abs(a[1]["out_m"] - b[1]["out_m"]) < 0.005:
                    raise Wrong("%s and %s end in the same plane, one over the other: give one more out_m" % (a[3], b[3]))

        t = s.WALL                                       # thinner where an opening starts close to a corner
        for c in holes:
            for gap, tan in ((c[0], edge.left), (edge.w - c[1], edge.right)):
                if gap > 0.0 and tan > 0.0:
                    t = min(t, (gap - 0.01) / tan)
        if t < s.THIN:
            raise Wrong("%s: an opening ends %.2f m from the corner: let it reach the corner, or keep more wall" % (where, t))
        picture = self.picture(edge, f["picture"], stretch, where) if f["picture"] else None
        used = bool(picture and picture["private"])      # until somebody has looked at it, the wall keeps its colour
        layer, paper = (picture["layer"], dict(picture=picture["photo"]["id"])) if used else (None, {})
        try:
            gable = self.wall(edge, block, [(a, b, c + z - block["z0"], d + z - block["z0"]) for a, b, c, d in holes], f["colour"], dict(marks, **paper), t, layer or "wall")
            for i, (c, v, m, _) in enumerate(groups["finish"]):
                later = [g[0] for g in groups["finish"][i + 1:]]
                for loops in s.regions(c, holes + later) if c[2] < c[3] else []:
                    self.put(layer or "finish", s.slab(edge, loops, -FINISH_M, 0.0, z), v["colour"], dict(m, **paper), v["what"] or "finish", edge.id)
        except ValueError as e:
            raise Wrong("%s: %s" % (where, e))
        if picture:
            tall = high - low + gable
            hide = [(a - 0.06, b - 0.06, c + 0.06, d + 0.06) for a, b, c, d in ((c[0], c[2], c[1], c[3]) for c in holes)]
            for c, v, *_ in groups["band"] + groups["sign"]:
                hide.append((c[0], c[2], c[1], c[3], v["out_m"]))
            for c, v, *_ in groups["canopy"]:
                hide.append((c[0], c[3] - v["drop_m"] - v["thick_m"], c[1], c[3], v["out_m"]))
            for c, v, *_ in groups["balcony"]:
                hide.append((c[0], c[3] - 0.16, c[1], c[3] + v["rail_m"], v["out_m"]))
            hide = [c if len(c) == 4 else (c[0] - ASIDE * c[4], c[1] - ASIDE * c[4], c[2] + ASIDE * c[4], c[3] + ASIDE * c[4]) for c in hide]
            hide += [tuple(c) for c in picture["cover"]] + [(-1.0, low - 1.0, edge.w + 1.0, 0.0)]   # under the street's level it shows the street
            x0, z0, x1, z1 = picture["on"]
            foot = edge.at(0.0)
            self.plates.append(dict(
                picture, size=(edge.w, tall), low=low, colour=f["colour"], on=(x0, z0 - low, x1, z1 - low),
                hide=[(a, b - low, c, d - low) for a, b, c, d in hide], origin=[foot[0], foot[1], z + low],
                width=[edge.u[0] * edge.w, edge.u[1] * edge.w, 0.0], height=[0.0, 0.0, tall], normal=[edge.n[0], edge.n[1], 0.0]))
        for c, v, m, here in groups["opening"]:
            self.opening(edge, c, v, m, z, t, here)
        for c, v, m, _ in groups["band"]:
            self.put("band", s.box(edge, *c, -v["out_m"], 0.0, z, v["turns_corner"]), v["colour"], m, v["what"], edge.id)
        for c, v, m, here in groups["sign"]:
            self.sign(edge, c, v, m, z, here)
        for c, v, m, _ in groups["canopy"]:
            self.canopy(edge, c, v, m, z)
        for c, v, m, here in groups["balcony"]:
            self.balcony(edge, c, v, m, z, here)

    def picture(self, edge, given, stretch, where):
        """The front's photograph, checked: the user's right to it, what it shows, and whether somebody has looked."""
        where += ", picture"
        strange = set(given) - set(PICTURE)
        if strange:
            raise Wrong("%s: unknown key %s; known: %s" % (where, ", ".join(sorted(strange)), ", ".join(PICTURE)))
        p = dict(PICTURE, **given)
        for key in ("photo", "corners", "on"):
            if p[key] is NEEDED:
                raise Wrong("%s: %s is missing" % (where, key))
        row = self.photos.get(p["photo"])
        if row is None:
            raise Wrong("%s: %s is not in the list of photographs" % (where, p["photo"]))
        if not row.get("file"):
            raise Wrong("%s: a view in a map service is never laid on a wall" % where)
        if row["rights"] not in MAY_SHOW:
            raise Wrong("%s: the rights of %s are \"%s\"; only %s may lie on a wall" % (where, p["photo"], row["rights"], " or ".join(MAY_SHOW)))
        if not row["asked"]:
            raise Wrong("%s: ask the user once whose photographs these are and whether they may be used, and write the answer into the list "
                        "as \"asked\" (references/readings.md)" % where)

        def patch(v, key):
            if not (isinstance(v, list) and len(v) == 4 and all(isinstance(c, (int, float)) for c in v) and v[0] < v[2] and v[1] < v[3]):
                raise Wrong("%s: %s is [x from, z from, x to, z to] in metres" % (where, key))
            return (v[0] * stretch, v[1], v[2] * stretch, v[3])
        c = p["corners"]
        if not (isinstance(c, list) and len(c) == 4 and all(isinstance(q, list) and len(q) == 2 for q in c)):
            raise Wrong("%s: corners are four pixels [x, y]: lower left, lower right, upper right, upper left" % where)
        cover = [patch(v, "a row of cover") for v in p["cover"]]
        if p["private"] not in (None, "none", "covered") or (p["private"] == "covered") and not cover:
            raise Wrong("%s: private is \"none\", or \"covered\" with the patches in cover" % where)
        name = "%s %s" % (self.name, edge.id)
        return dict(id=name, layer="photo wall::" + name.replace("::", " "), file=re.sub(r"[^\w.-]+", "-", name), photo=row, corners=[tuple(q) for q in c],
                    on=patch(p["on"], "on"), cover=cover, private=p["private"])

    def opening(self, edge, c, v, m, z, t, here):
        if v["fill"] not in ("glass", "solid"):
            raise Wrong("%s: fill is glass or solid" % here)
        x0, x1, z0, z1 = c
        recess = max(0.01, min(v["recess_m"], t - 0.045))
        if v["fill"] == "solid":                         # a door leaf, a shutter, a blind window
            self.put("door", s.box(edge, *c, recess, recess + 0.04, z, True), v["colour"], m, v["what"] or "door", edge.id)
            return
        w, cols, rows = v["frame_m"], int(v["cols"]), int(v["rows"])
        if x0 == 0.0:                                    # a glazed corner: the post stands inside the mitre
            x0 += max(0.0, (recess + 0.02) * edge.left)
        if x1 == edge.w:
            x1 -= max(0.0, (recess + 0.02) * edge.right)
        pw, ph = (x1 - x0 - w * (cols + 1)) / cols, (z1 - z0 - w * (rows + 1)) / rows
        if min(pw, ph) < 0.05:
            raise Wrong("%s: the frame leaves no glass: fewer cols or rows, or a thinner frame_m" % here)
        panes = [(x0 + w + i * (pw + w), x0 + w + i * (pw + w) + pw, z0 + w + j * (ph + w), z0 + w + j * (ph + w) + ph)
                 for i in range(cols) for j in range(rows)]
        for loops in s.regions(c, panes):
            self.put("frame", s.slab(edge, loops, recess - 0.008, recess + 0.02, z), v["colour"], m, v["what"] or "frame", edge.id)
        self.put("glass", s.box(edge, *c, recess, recess + 0.008, z, True), v["glass_colour"], m, v["what"] or "glass", edge.id)
        self.put("inside", s.box(edge, *c, t - 0.015, t, z, True), DARK, dict(source="guess", read="", guessed="colour"),
                 "behind the glass", edge.id)

    def sign(self, edge, c, v, m, z, here):
        x0, x1, z0, z1 = c
        out, gap = v["out_m"], v["gap_m"]
        if out - gap < 0.02:
            raise Wrong("%s: out_m counts from the wall and has to be more than gap_m" % here)
        self.put("sign", s.box(edge, *c, -out, -gap, z), v["colour"], m, v["what"] or "sign", edge.id)
        if gap < 0.005:
            return
        wide = x1 - x0 > z1 - z0
        r = min(0.03, (x1 - x0) / 4.0, (z1 - z0) / 4.0)
        for k in (0.2, 0.8):                             # what holds it to the wall
            x = x0 + (x1 - x0) * (k if wide else 0.5)
            h = z0 + (z1 - z0) * (0.5 if wide else k)
            self.put("bracket", s.box(edge, x - r, x + r, h - r, h + r, -gap, 0.0, z), STEEL,
                     dict(source="guess", read="", guessed="x_m, z_m, colour"), "bracket", edge.id)

    def canopy(self, edge, c, v, m, z):
        x0, x1, _, top = c
        out, drop, thick = v["out_m"], v["drop_m"], v["thick_m"]
        self.put("canopy", s.profile(edge, [(0.0, top), (-out, top - drop), (-out, top - drop - thick), (0.0, top - thick)], x0, x1, z),
                 v["colour"], m, v["what"] or "canopy", edge.id)
        n = int(v["posts"])
        for i in range(n):
            x = x0 + 0.06 + (x1 - x0 - 0.12) * (i / (n - 1) if n > 1 else 0.5)
            d = -out + 0.1
            foot = self.ground(edge, x, d)
            foot = z if foot is None else foot
            under = z + top - thick - drop * (-d) / out
            self.put("canopy", s.prism([[edge.at(x + a, d + b) for a, b in ((-.04, .04), (.04, .04), (.04, -.04), (-.04, -.04))]],
                                       foot, under), STEEL, dict(m, guessed="x_m, colour", read="posts"), "post", edge.id)

    def balcony(self, edge, c, v, m, z, here):
        if v["rail"] not in ("solid", "glass"):
            raise Wrong("%s: rail is solid or glass" % here)
        x0, x1, _, floor = c
        out, thick = v["out_m"], 0.08
        name = v["what"] or "balcony"
        self.put("balcony", s.box(edge, x0, x1, floor - 0.16, floor, -out, 0.0, z), v["colour"], m, name, edge.id)
        layer, colour = ("balcony", v["colour"]) if v["rail"] == "solid" else ("glass", "#a9bcc2")
        for a, b, d0, d1 in ((x0, x1, -out, -out + thick), (x0, x0 + thick, -out + thick, 0.0), (x1 - thick, x1, -out + thick, 0.0)):
            self.put(layer, s.box(edge, a, b, floor, floor + v["rail_m"], d0, d1, z), colour, m, name + " rail", edge.id)

    def on_roof(self):
        for i, given in enumerate(self.b["on_roof"]):
            where = "%s, on_roof %d" % (self.name, i + 1)
            v, m = self.settle(given, ON_ROOF, where, self.photos, self.marks["source"])
            if v["edge"] not in self.edges:
                raise Wrong("%s: no such wall" % where)
            edge, block = self.edges[v["edge"]]
            if block["kept"] or block.get("pitched"):
                raise Wrong("%s: only on a flat roof" % where)
            (x0, x1), (d0, d1) = v["x_m"], v["back_m"]
            plan = [edge.at(x, d) for x, d in ((x0, d1), (x0, d0), (x1, d0), (x1, d1))]
            if not s.within(plan, block["loops"][0], 0.02):
                raise Wrong("%s: it reaches over the roof's edge (x_m and back_m count from wall %s)" % (where, v["edge"]))
            if v["round"]:
                r = min(x1 - x0, d1 - d0) / 2.0
                mid = edge.at((x0 + x1) / 2.0, (d0 + d1) / 2.0)
                plan = [(mid[0] + r * math.cos(k * math.pi / 12), mid[1] + r * math.sin(k * math.pi / 12)) for k in range(24)]
            self.put("equipment", s.prism([plan], block["z1"] - 0.02, block["z1"] + v["h_m"]), v["colour"], m,
                     v["what"] or "on the roof", edge.id)


def parts_of(reading, blocks, photos, ground=lambda edge, x=None, d=-0.5: None):
    """blocks: dicts with block (its number), loops, z0, z1, edges, kept (a sloped top left as the mass has it)."""
    return Builder(reading, blocks, photos, ground).build()
