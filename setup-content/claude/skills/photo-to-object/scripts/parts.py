"""The files of photo-to-object, checked, and the arithmetic of placing. Standard library only, no Rhino.

An object's own frame, in millimetres: x to the right as one faces its front, y from the front (0) to the back, z up from the
floor; the corner of the outer box is the zero. references/object-file.md states the form."""
import json
import math
import re

# material -> (the render kind its layer gets, the colour that fills a gap)
MATERIALS = {"painted": ("mass", "#d5d3ce"), "metal": ("metal", "#8f9499"), "plastic": ("plastic", "#4a4d50"), "wood": ("timber", "#a67c52"),
             "glass": ("glass", "#dfe8ea"), "fabric": ("fabric", "#8d8f93"), "stone": ("stone", "#a9a7a2"), "screen": ("screen", "#9fb6cc"),
             "light": ("lamp", "#ffe9c9")}
# the keys of each shape; True: needed
SHAPES = {
    "box": dict(from_mm=True, to_mm=True),
    "cylinder": dict(axis=False, centre_mm=True, dia_mm=True, span_mm=True),
    "plate": dict(axis=True, outline_mm=True, holes_mm=False, span_mm=True, corner_mm=False),
    "turned": dict(centre_mm=True, profile_mm=True, corner_mm=False),
    "tube": dict(path_mm=True, dia_mm=True, bend_mm=False),
}
EVERY = ("part", "shape", "material", "colour", "round_mm", "round_edges", "repeat", "mirror", "source", "guessed")
EDGES = ("all", "upright", "top", "front")
SIMPLE = ("box", "cylinder")                             # what a part nobody saw may be
SOURCES = ("photo", "drawing", "told")


class Wrong(Exception):
    """What the files say cannot be built; the message says where and why."""


def load(path):
    with open(path, encoding="utf-8-sig") as f:
        try:
            return json.load(f)
        except ValueError as e:
            raise Wrong("%s is not readable JSON: %s" % (path, e))


def numbers(v, n, where, key):
    if not (isinstance(v, list) and len(v) == n and all(isinstance(c, (int, float)) and not isinstance(c, bool) for c in v)):
        raise Wrong("%s: %s is %d numbers" % (where, key, n))
    return [float(c) for c in v]


def length(v, where, key, zero=False):
    if not isinstance(v, (int, float)) or isinstance(v, bool) or v < 0 or (v == 0 and not zero):
        raise Wrong("%s: %s is a length in millimetres" % (where, key))
    return float(v)


def check_sources(rows):
    """The list of photographs, drawings and what the user said -> {id: row}."""
    if not isinstance(rows, list):
        raise Wrong("sources: a list of rows")
    out = {}
    for r in rows:
        name = r.get("id")
        if not name or name in out or name == "guess":
            raise Wrong("sources: every row needs an id of its own (found %r)" % name)
        if r.get("kind") not in SOURCES:
            raise Wrong("sources: %s: kind is one of %s" % (name, ", ".join(SOURCES)))
        if not (r.get("said") if r["kind"] == "told" else r.get("file")):
            raise Wrong("sources: %s needs %s" % (name, "said: what the user told" if r["kind"] == "told" else "a file"))
        out[name] = r
    return out


def provenance(given, keys, source, sources, where):
    """-> (source, the keys read, the keys guessed) of the values given."""
    source = given.get("source", source)
    if source is None:
        raise Wrong("%s: no source: the id of a row in sources, or \"guess\"" % where)
    if source != "guess" and source not in sources:
        raise Wrong("%s: source %s is not in the list of sources" % (where, source))
    marked = given.get("guessed", [])
    if not isinstance(marked, list) or set(marked) - set(given):
        raise Wrong("%s: guessed is a list of keys that stand beside it" % where)
    stated = [k for k in keys if given.get(k) is not None]
    return source, [k for k in stated if source != "guess" and k not in marked], [k for k in stated if source == "guess" or k in marked]


def read_part(given, source, sources, where, notes):
    shape = given.get("shape")
    if shape not in SHAPES:
        raise Wrong("%s: shape is one of %s" % (where, ", ".join(SHAPES)))
    form = SHAPES[shape]
    strange = set(given) - set(form) - set(EVERY)
    if strange:
        raise Wrong("%s: unknown key %s; a %s takes %s" % (where, ", ".join(sorted(strange)), shape, ", ".join(list(form) + list(EVERY))))
    for key, needed in form.items():
        if needed and given.get(key) is None:
            raise Wrong("%s: %s is missing" % (where, key))
    material = given.get("material", "painted")
    if material not in MATERIALS:
        raise Wrong("%s: material is one of %s" % (where, ", ".join(MATERIALS)))
    colour = given.get("colour", MATERIALS[material][1])
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(colour)):
        raise Wrong("%s: colour is written #RRGGBB" % where)
    src, read, guessed = provenance(given, list(form) + ["material", "colour", "round_mm", "repeat", "mirror"], source, sources, where)
    guessed += [k for k in ("material", "colour") if given.get(k) is None]
    if src == "guess" and (shape not in SIMPLE or given.get("round_mm")):
        notes.append("%s: nobody saw this part, yet it is more than a plain box or cylinder: simpler, or name its source" % where)
    p = dict(name=given.get("part") or shape, shape=shape, material=material, colour=colour.lower(), source=src, read=", ".join(read),
             guessed=", ".join(guessed))
    p["round"] = length(given.get("round_mm", 0), where, "round_mm", True)
    p["edges"] = given.get("round_edges", "all")
    if p["edges"] not in EDGES:
        raise Wrong("%s: round_edges is one of %s" % (where, ", ".join(EDGES)))
    for key in ("corner_mm", "bend_mm"):
        if key in form:
            p[key[:-3]] = length(given.get(key, 0), where, key, True)
    if "dia_mm" in form:
        p["dia"] = length(given["dia_mm"], where, "dia_mm")
    if "axis" in form:
        p["axis"] = given.get("axis", "z")
        if p["axis"] not in ("x", "y", "z"):
            raise Wrong("%s: axis is x, y or z" % where)
    if "span_mm" in form:
        p["span"] = numbers(given["span_mm"], 2, where, "span_mm")
        if p["span"][0] >= p["span"][1]:
            raise Wrong("%s: span_mm is [from, to]" % where)
    if shape == "box":
        p["from"], p["to"] = numbers(given["from_mm"], 3, where, "from_mm"), numbers(given["to_mm"], 3, where, "to_mm")
        if any(a >= b for a, b in zip(p["from"], p["to"])):
            raise Wrong("%s: to_mm lies behind, right of and over from_mm" % where)
        thin = min(b - a for a, b in zip(p["from"], p["to"]))
        if p["round"] >= thin / 2:
            raise Wrong("%s: round_mm %.1f does not fit a part %.1f mm thin" % (where, p["round"], thin))
    if "centre_mm" in form:
        p["centre"] = numbers(given["centre_mm"], 2, where, "centre_mm")
    if shape == "plate":
        rings = [given["outline_mm"]] + list(given.get("holes_mm") or [])
        p["rings"] = [[numbers(q, 2, where, "a point of the outline") for q in ring] for ring in rings]
        if any(len(ring) < 3 for ring in p["rings"]):
            raise Wrong("%s: an outline has at least three points" % where)
    if shape == "turned":
        p["profile"] = [numbers(q, 2, where, "a point of the profile, [radius, z],") for q in given["profile_mm"]]
        zs = [z for _, z in p["profile"]]
        if len(zs) < 2 or min(r for r, _ in p["profile"]) < 0 or zs[0] >= zs[-1]:
            raise Wrong("%s: profile_mm runs from the foot to the top, [radius, z]" % where)
    if shape == "tube":
        p["path"] = [numbers(q, 3, where, "a point of the path") for q in given["path_mm"]]
        if len(p["path"]) < 2:
            raise Wrong("%s: path_mm has at least two points" % where)
    rep = given.get("repeat")
    p["copies"] = [(0.0, 0.0, 0.0)]
    if rep is not None:
        if not isinstance(rep, dict) or set(rep) != {"n", "step_mm"} or not isinstance(rep["n"], int) or rep["n"] < 2:
            raise Wrong("%s: repeat is {\"n\": 2 or more, \"step_mm\": [x, y, z]}" % where)
        step = numbers(rep["step_mm"], 3, where, "step_mm")
        p["copies"] = [tuple(c * i for c in step) for i in range(rep["n"])]
    p["mirror"] = given.get("mirror") or ""
    if p["mirror"] not in ("", "x", "y", "xy"):
        raise Wrong("%s: mirror is x (to the other side), y (to the back) or xy (both: four in all)" % where)
    return p


def read_object(given, sources):
    """-> (the object with its parts checked, notes)."""
    name = given.get("object")
    if not name or "::" in str(name):
        raise Wrong("object: a name without ::")
    strange = set(given) - {"object", "size_mm", "size_source", "source", "parts", "note"}
    if strange:
        raise Wrong("%s: unknown key %s" % (name, ", ".join(sorted(strange))))
    size = [length(v, name, "size_mm") for v in numbers(given.get("size_mm"), 3, name, "size_mm (width, depth, height)")]
    if given.get("size_source") not in sources:
        raise Wrong("%s: size_source names the row the outer size comes from; when nobody knows it, ask the user first" % name)
    notes, parts = [], []
    if not given.get("parts"):
        raise Wrong("%s: no parts" % name)
    for i, p in enumerate(given["parts"]):
        parts.append(read_part(p, given.get("source"), sources, "%s, part %d (%s)" % (name, i + 1, p.get("part") or p.get("shape")), notes))
    return dict(name=name, size=size, size_source=given["size_source"], parts=parts), notes


def read_places(rows, objects, sources):
    """The list of places -> [{object, at (m), turn (radians), source, read, guessed}], a row spread out."""
    if not isinstance(rows, list) or not rows:
        raise Wrong("places: a list of rows")
    out = []
    for i, r in enumerate(rows):
        where = "place %d (%s)" % (i + 1, r.get("object"))
        strange = set(r) - {"object", "at_m", "to_m", "n", "faces_deg", "source", "guessed"}
        if strange:
            raise Wrong("%s: unknown key %s" % (where, ", ".join(sorted(strange))))
        if r.get("object") not in objects:
            raise Wrong("%s: no such object; there are %s" % (where, ", ".join(objects)))
        a = numbers(r.get("at_m"), 3, where, "at_m (x, y and the floor's height, in metres)")
        n = r.get("n", 1)
        if not isinstance(n, int) or n < 1 or (n > 1) != (r.get("to_m") is not None):
            raise Wrong("%s: a row takes both to_m and n, at least 2" % where)
        b = numbers(r["to_m"], 3, where, "to_m") if n > 1 else a
        if not isinstance(r.get("faces_deg"), (int, float)):
            raise Wrong("%s: faces_deg is missing: the bearing its front looks to, clockwise from the model's +y" % where)
        src, read, guessed = provenance(r, ["at_m", "to_m", "faces_deg"], None, sources, where)
        for k in range(n):
            t = k / (n - 1) if n > 1 else 0.0
            out.append(dict(object=r["object"], at=[p + (q - p) * t for p, q in zip(a, b)], turn=math.radians(180.0 - r["faces_deg"]),
                            source=src, read=", ".join(read), guessed=", ".join(guessed)))
    return out


def footprint(place, size):
    """The four corners in plan, metres, of an object whose footprint's middle stands at the place."""
    c, s = math.cos(place["turn"]), math.sin(place["turn"])
    w, d = size[0] / 2000.0, size[1] / 2000.0
    return [(place["at"][0] + x * c - y * s, place["at"][1] + x * s + y * c) for x, y in ((-w, -d), (w, -d), (w, d), (-w, d))]


def clash(a, size_a, b, size_b, slack=0.002):
    """Whether two placed objects' outer boxes run into each other by more than `slack` metres."""
    za, zb = a["at"][2], b["at"][2]
    if min(za + size_a[2] / 1000.0, zb + size_b[2] / 1000.0) - max(za, zb) <= slack:
        return False
    pa, pb = footprint(a, size_a), footprint(b, size_b)
    for ring in (pa, pb):
        for i in range(2):                               # a line between them along one of the sides parts them
            nx, ny = ring[i + 1][1] - ring[i][1], ring[i][0] - ring[i + 1][0]
            k = math.hypot(nx, ny)
            ka, kb = ([(p[0] * nx + p[1] * ny) / k for p in r] for r in (pa, pb))
            if min(max(ka), max(kb)) - max(min(ka), min(kb)) <= slack:
                return False
    return True
