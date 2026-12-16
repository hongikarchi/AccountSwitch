"""Draw a project's sheets onto the office's CAD standard, at full size, as CAD objects.

Reads each sheet's list (references/sheet-list.md) and draws it into a document that already holds the office's layers, styles and
blocks (export_dwg.py). What a mark is comes from cad.json, which layer a part of the building lies on from the project's file
(office.py); nothing is named here.

- A sheet at 1/100 fills one cell, the cells side by side. A sheet of several plans gives each a cell, at the place a lone plan has in
  its own. Details are drawn at their real size, a broken section put together again at its true levels.
- What stands on a floor or closes an opening is a block: a fixture, a machine, a plant, a door. Two that are alike share one
  definition, turned as each stands. A mark is the office's block with its attributes, or one of ours made from its record.
- A word is text in the office's style, justified at its middle as the office justifies, and its starting point is worked out from
  the font: a CAD program draws justified text from that point until the text is edited.
"""
import math
import os
import re
from collections import Counter
from dataclasses import dataclass

from ezdxf import bbox
from fontTools.ttLib import TTCollection, TTFont
from shapely import STRtree, constrained_delaunay_triangles, make_valid
from shapely.affinity import rotate
from shapely.geometry import LineString, MultiLineString, MultiPoint, Point, Polygon
from shapely.ops import unary_union

from office import BLACK, Missing

NUMBER = re.compile(r"[-+]?\d*\.?\d+(?:e[-+]?\d+)?")
HALIGN = {"start": 0, "middle": 1, "end": 2}


@dataclass(frozen=True)
class Place:
    """Paper to model: a paper point, the model point it lands on, the view's scale, and the scale its notes are sized for."""
    px: float
    py: float
    x: float
    y: float
    k: float
    note: float

    def at(self, p):
        return self.x + (p[0] - self.px) * self.k, self.y - (p[1] - self.py) * self.k

    def off(self, p, dx, dy):
        """A point moved by paper millimetres of the notes' scale (down is +, as on the sheet)."""
        x, y = self.at(p)
        return x + dx * self.note, y - dy * self.note

    def n(self, v):
        """A size the office gives for 1/100."""
        return v * self.note / 100.0


class Fonts:
    """How long a word is in a text style: the font's own advances, and the letters as high as a capital, as CAD sizes a
    TrueType font. doc: the drawing whose text styles name the fonts."""

    def __init__(self, doc):
        self.doc, self.fonts = doc, {}

    def font(self, style):
        if style not in self.fonts:
            s = self.doc.styles.get(style)
            family = s.get_extended_font_data()[0] if s.has_extended_font_data else ""
            font = find(s.dxf.font, family)
            if font is None:
                raise Missing("the font of the text style %s (%s %s) is not on this PC" % (style, s.dxf.font, family))
            cmap = font.getBestCmap()
            self.fonts[style] = (cmap, font["hmtx"], font["glyf"][cmap[ord("H")]].yMax)
        return self.fonts[style]

    def width(self, style, s, h):
        cmap, hmtx, cap = self.font(style)
        return sum(hmtx[cmap.get(ord(c), ".notdef")][0] for c in s) * h / cap


def find(name, family):
    """The TrueType font of a file name, or of a family: a text style may name a file Windows keeps inside a collection
    (Dotum.ttf is a face of gulim.ttc)."""
    folders = [os.path.join(os.environ.get("WINDIR", ""), "Fonts"),
               os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "Windows", "Fonts")]
    files = [os.path.join(folder, f) for folder in folders if os.path.isdir(folder) for f in sorted(os.listdir(folder))]
    for path in files:
        if os.path.basename(path).lower() == name.lower() and name.lower().endswith(".ttf"):
            return TTFont(path)
    for path in sorted(files, key=lambda f: not f.lower().endswith(".ttc")):
        if family and path.lower().endswith((".ttc", ".ttf")):
            for font in TTCollection(path).fonts if path.lower().endswith(".ttc") else [TTFont(path, lazy=True)]:
                if "glyf" in font and any(n.nameID == 1 and n.toUnicode() == family for n in font["name"].names):
                    return font
    return None


def paths(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == "Polygon":
        yield geometry
    elif hasattr(geometry, "geoms"):
        for part in geometry.geoms:
            yield from paths(part)


def rings(d):
    """The subpaths of a path of straight pieces: [(points, closed)]."""
    out = []
    for piece in d.split("M")[1:]:
        if re.search(r"[a-zA-Y]", piece.replace("L", " ").replace("Z", " ")):
            raise ValueError("a path with curves: " + piece[:60])
        v = [float(t) for t in NUMBER.findall(piece)]
        out.append(([(v[i], v[i + 1]) for i in range(0, len(v), 2)], "Z" in piece))
    return out


def turn(p, deg, about=(0.0, 0.0)):
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    x, y = p[0] - about[0], p[1] - about[1]
    return about[0] + x * c - y * s, about[1] + x * s + y * c


class Drawing:
    def __init__(self, doc, office, detail=False, keys=False):
        """keys: draw the sheets' key maps too. They belong to the paper: the sheet file draws them, an X file leaves them out."""
        self.doc, self.msp, self.office, self.keys, self.detail = doc, doc.modelspace(), office, keys, detail
        self.style = office.style
        self.fonts = Fonts(doc)
        self.used = Counter()
        self.plain = {layer.dxf.name for layer in doc.layers if layer.dxf.linetype.lower() == "continuous"}
        self.family = office.family
        self.shapes = {}               # (family, kind) -> [(block name, its lines)]: the definitions made so far

    # ---- which layer
    def layer(self, rec):
        return self.office.layer(rec, self.detail)

    def attribs(self, how, place, dash):
        """Layer and linetype of one line: a dashed line takes the office's linetype of the scale, never short strokes."""
        a = {"layer": how["layer"]}
        if "width" in how:
            a["const_width"] = how["width"]
        family = how.get("linetype")
        if family == "ByLayer" or (dash and not family and how["layer"] not in self.plain):
            return a
        if family or dash:
            if not (family or self.office.dash):
                raise Missing("a dashed line on %s, and neither its part nor `dash_linetype` names a linetype" % how["layer"])
            a["linetype"] = "%s-%02d" % (family or self.office.dash, place.note)
            if a["linetype"] not in self.doc.linetypes:
                raise Missing("the office has no linetype " + a["linetype"])
            if "ltscale" in how:
                a["ltscale"] = how["ltscale"]
        elif how["layer"] not in self.plain:
            a["linetype"] = "Continuous"
        return a

    # ---- lines and areas
    def count(self, e):
        self.used[(e.dxf.layer, e.dxftype())] += 1
        return e

    def polyline(self, pts, closed, a, space=None):
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts, closed = pts[:-1], True
        if len(pts) < 2 or all(math.dist(p, pts[0]) < 1e-6 for p in pts):
            return
        space = self.msp if space is None else space
        if len(pts) == 2 and "const_width" not in a:
            e = space.add_line(pts[0], pts[1], dxfattribs=a)
        else:
            e = space.add_lwpolyline(pts, close=closed, dxfattribs=a)
        return self.count(e) if space is self.msp else e

    def solid(self, rows, layer, color=256):
        """Areas as solid hatches; a path fills by the even-odd rule, a hatch wants an outer loop for every island."""
        area = Polygon()
        for row in rows:
            if len(row) >= 3:
                for polygon in paths(make_valid(Polygon(row))):
                    area = area.symmetric_difference(polygon)
        for face in paths(area):
            # a hole that touches the outer loop is no simple loop: fill that face in triangles
            parts = paths(constrained_delaunay_triangles(face)) if any(h.intersects(face.exterior) for h in face.interiors) else [face]
            for part in parts:
                hatch = self.count(self.msp.add_hatch(color=color, dxfattribs={"layer": layer}))
                hatch.paths.add_polyline_path(list(part.exterior.coords)[:-1], is_closed=True, flags=1)
                for hole in part.interiors:
                    hatch.paths.add_polyline_path(list(hole.coords)[:-1], is_closed=True, flags=0)

    def callout(self, rec, place):
        lines = self.office.of(rec)["lines"]
        area = lines["area"]
        scale = min(area["scales"], key=lambda s: abs(s - place.k))
        linetype = area["linetype"].format(s=scale)
        if linetype not in self.doc.linetypes:
            raise Missing("the template has no linetype " + linetype)
        self.polyline([place.at(p) for p in rec["area"]], True, {"layer": area["layer"], "linetype": linetype})
        for a, b in zip(rec["leader"], rec["leader"][1:]):
            self.count(self.msp.add_line(place.at(a), place.at(b), dxfattribs={"layer": lines["leader"]["layer"]}))
        self.mark(rec, place.at((rec["x"], rec["y"])), place, {"top": rec["top"], "ref": rec["ref"]})

    def hatch(self, rec, place):
        layer, band = self.office.pattern(rec, place.k)
        points = [place.at(p) for p in rec["area"]]
        if not band["hatch"]:
            self.polyline(points, True, {"layer": layer})
        for h in band["hatch"]:
            color = h.get("color", 256)
            hatch = self.count(self.msp.add_hatch(color=color, dxfattribs={"layer": layer}))
            if h["pattern"] != "SOLID":
                scale = h["scale"] * place.k / self.office.standard["patternScale"]["base"]
                hatch.set_pattern_fill(h["pattern"], color=color, scale=scale, angle=h["angle"])
            hatch.paths.add_polyline_path(points, is_closed=True, flags=1)
        if "line" in band:
            if band["line"] not in self.doc.linetypes:
                raise Missing("the template has no linetype " + band["line"])
            self.polyline([place.at(p) for p in rec["line"]], False, {"layer": layer, "linetype": band["line"]})

    # ---- words
    def justified(self, s, at, height, halign, middle, rot, style=None):
        """The DXF attributes of a word justified at `at`: left, centre or right, at its middle or on its baseline, with the point the
        word starts from."""
        long = self.fonts.width(style or self.style, s, height)
        start = turn((-long * halign / 2, -height / 2 if middle else 0.0), rot)
        a = {"style": style or self.style, "height": height, "rotation": rot, "insert": (at[0] + start[0], at[1] + start[1])}
        if halign or middle:
            a.update(halign=halign, valign=2 if middle else 0, align_point=at)
        return a

    def text(self, s, at, height, layer, halign=0, rot=0.0, baseline=False):
        """A word at its middle, as the office justifies: middle left, middle centre, middle right. baseline: `at` is the point on the
        word's baseline instead, and the middle lies half its height over it."""
        if not s.strip():
            return
        if baseline:
            up = turn((0.0, height / 2), rot)
            at = (at[0] + up[0], at[1] + up[1])
        a = self.justified(s, at, height, halign, True, rot)
        self.count(self.msp.add_text(s, dxfattribs=dict(a, layer=layer)))

    def words(self, rec, place):
        size = next(s for s in self.office.standard["textSizes"] if rec["size"] <= s["upTo"])
        layer, height = self.office.groups.get(rec["layer"], size["layer"]), size["height"]
        self.text(rec["s"], place.at((rec["x"], rec["y"])), place.n(height), layer, HALIGN[rec["anchor"]], -rec["rot"], baseline=True)

    # ---- blocks
    def mark(self, rec, at, place, values, rot=0.0, size=1.0, wide=1.0, anchors=()):
        """A mark of the list as its record's block. values: {what fills an attribute (the record's `from`): the word}."""
        r = self.office.of(rec)
        words = []
        for a in r["attributes"]:
            if a["from"] not in values:
                raise Missing("%s asks for %r, and the sheet's list gives %s" % (r["block"], a["from"], ", ".join(values)))
            words.append(a.get("format", "{value}").replace("{value}", values[a["from"]]))
        how = r["insert"]
        self.insert(r["block"], at, place.n(how["scale"]) * size, r["layer"], words, rot=rot, wide=wide, fixed=how.get("upright") == "place-stays", anchors=anchors)

    def drawn(self, rec):
        """(x0, y0, x1, y1) of what the mark's block draws, its words left out, in block units."""
        shapes = [e for e in self.doc.blocks[self.office.of(rec)["block"]] if e.dxftype() not in ("ATTDEF", "TEXT")]
        box = bbox.extents(shapes, fast=True)
        return box.extmin.x, box.extmin.y, box.extmax.x, box.extmax.y

    def insert(self, name, at, scale, layer, values, rot=0.0, wide=1.0, fixed=False, anchors=()):
        """A block with its attributes filled, in the block's own order. The words stand upright whatever way the block is turned,
        each justified as its definition says, at the place the definition gives it. fixed: that place does not turn with the
        block (a name over a number stays so). anchors: the model point of an attribute that stands where its sheet put it."""
        ref = self.count(self.msp.add_blockref(name, at, dxfattribs={"layer": layer, "xscale": scale * wide, "yscale": scale, "zscale": scale, "rotation": rot % 360.0}))
        self.used[("block", name)] += 1
        for i, (attdef, value) in enumerate(zip(self.doc.blocks[name].query("ATTDEF"), values, strict=True)):
            d = attdef.dxf
            halign, valign = d.get("halign", 0), d.get("valign", 0)
            anchor = d.align_point if halign or valign else d.insert
            anchor = (anchor.x * scale * wide, anchor.y * scale)
            anchor = anchor if fixed else turn(anchor, rot)
            point = anchors[i] if i < len(anchors) and anchors[i] else (at[0] + anchor[0], at[1] + anchor[1])
            a = self.justified(value, point, d.height * scale, halign if halign < 3 else 1, valign == 2, 0.0)
            ref.add_attrib(d.tag, value, a.pop("insert"), dict(a, layer=d.layer))

    def block(self, family, kind, specs):
        """One object as a block reference. specs: its lines in the model, [("line", points, closed, attributes) or ("circle",
        centre, radius, attributes) or ("arc", centre, radius, from, to, attributes)]. An object like one drawn before, turned or
        not, refers to that one's definition."""
        points = [p for s in specs for p in (s[1] if s[0] == "line" else [(s[1][0] - s[2], s[1][1] - s[2]), (s[1][0] + s[2], s[1][1] + s[2])])]
        box = MultiPoint(points).minimum_rotated_rectangle
        angle, centre = 0.0, (box.centroid.x, box.centroid.y)
        if box.geom_type == "Polygon":
            a, b, c = list(box.exterior.coords)[:3]
            long = (a, b) if math.dist(a, b) >= math.dist(b, c) else (b, c)
            angle = math.degrees(math.atan2(long[1][1] - long[0][1], long[1][0] - long[0][0])) % 180.0
            if min(angle % 90, 90 - angle % 90) < 0.05:               # square to the axes: no stray hundredth of a degree
                angle = round(angle / 90) * 90.0 % 180.0
        local = [self.moved(s, centre, -angle) for s in specs]
        shape = MultiLineString([self.outline(s) for s in local])
        layer = self.office.families[family]["layer"]
        for quarter in range(4):
            seen = rotate(shape, 90 * quarter, origin=(0, 0))
            for name, known in self.shapes.get((family, kind), []):
                if abs(seen.length - known.length) < 4 and seen.hausdorff_distance(known) < self.office.project["blocks"]["alike"]:
                    return self.refer(name, centre, angle - 90 * quarter, layer)
        name = self.office.families[family]["name"].replace("%s", kind)
        taken = {b.name.lower() for b in self.doc.blocks}
        name = next(n for n in [name] + ["%s-%d" % (name, i) for i in range(2, 9999)] if n.lower() not in taken)
        definition = self.doc.blocks.new(name)
        for s in local:
            if s[0] == "line":
                self.polyline(list(s[1]), s[2], s[3], definition)
            elif s[0] == "circle":
                definition.add_circle(s[1], s[2], dxfattribs=s[3])
            else:
                definition.add_arc(s[1], s[2], s[3], s[4], dxfattribs=s[5])
        self.shapes.setdefault((family, kind), []).append((name, shape))
        self.refer(name, centre, angle, layer)

    def refer(self, name, at, rot, layer):
        self.count(self.msp.add_blockref(name, at, dxfattribs={"layer": layer, "rotation": rot % 360.0}))
        self.used[("block", name)] += 1

    @staticmethod
    def moved(spec, centre, deg):
        """A spec in the block's own frame: the object's middle at 0, its long side along x."""
        local = lambda p: turn((p[0] - centre[0], p[1] - centre[1]), deg)
        if spec[0] == "line":
            return ("line", [local(p) for p in spec[1]], spec[2], spec[3])
        if spec[0] == "circle":
            return ("circle", local(spec[1]), spec[2], spec[3])
        return ("arc", local(spec[1]), spec[2], (spec[3] + deg) % 360.0, (spec[4] + deg) % 360.0, spec[5])

    @staticmethod
    def outline(spec):
        if spec[0] == "line":
            return LineString(list(spec[1]) + ([spec[1][0]] if spec[2] else []))
        if spec[0] == "circle":
            return LineString(Point(spec[1]).buffer(spec[2], 8).exterior.coords)
        a0, a1 = spec[3], spec[4] if spec[4] > spec[3] else spec[4] + 360.0
        return LineString([(spec[1][0] + spec[2] * math.cos(math.radians(a0 + (a1 - a0) * i / 12)), spec[1][1] + spec[2] * math.sin(math.radians(a0 + (a1 - a0) * i / 12))) for i in range(13)])

    def specs(self, rec, pick):
        """The lines of one entry of a sheet's list, in the model, for a block."""
        how = self.layer(rec)
        if how is None:
            return []
        kind = rec["kind"]
        if kind == "path":
            if not (rec["pen"] or rec["fill"] in BLACK):
                return []
            place = pick(rings(rec["d"])[0][0][0])
            a = self.attribs(how, place, None)
            return [("line", [place.at(p) for p in pts], closed, a) for pts, closed in rings(rec["d"]) if len(pts) > 1]
        if kind == "lines":
            return [("line", [pick(row[0]).at(p) for p in row], False, self.attribs(how, pick(row[0]), rec["dash"])) for row in rec["rows"]]
        if kind == "circle":
            place = pick((rec["x"], rec["y"]))
            return [("circle", place.at((rec["x"], rec["y"])), rec["r"] * place.k, self.attribs(how, place, None))] if rec["pen"] else []
        if kind == "arc":
            place = pick(rec["c"])
            a0, a1 = sorted((rec["a0"], rec["a1"]))
            return [("arc", place.at(rec["c"]), rec["r"] * place.k, a0, a1, self.attribs(how, place, rec["dash"]))]
        raise ValueError("no block from " + kind)

    def clusters(self, loose):
        """What was drawn without saying which object it is, on the layers where everything is a block (a door's frame, a machine in
        a section): what touches is one object."""
        for family in sorted({f for f, _, _ in loose}):
            rows = [(kind, s) for f, kind, s in loose if f == family]
            shapes = [self.outline(s).buffer(self.office.project["blocks"]["touch"]) for _, s in rows]
            lumps = list(paths(unary_union(shapes)))
            tree = STRtree(lumps)
            members = {}
            for (kind, s), shape in zip(rows, shapes):
                i = next(int(i) for i in tree.query(shape) if lumps[int(i)].intersects(shape.representative_point()))
                members.setdefault(i, []).append((kind, s))
            for i in sorted(members):
                kinds = Counter(kind for kind, _ in members[i])
                self.block(family, kinds.most_common(1)[0][0], [s for _, s in members[i]])

    # ---- one sheet
    def sheet(self, data, pick):
        """pick: the place of a paper point."""
        items = data["items"]
        bubbles = [(r["x"], r["y"], r["r"]) for r in items if r["kind"] == "bubble"]
        tails = {}                         # bubble -> the way its axis leaves it, on the paper
        for rec in items:
            if rec["kind"] == "lines" and rec["part"] in ("axis", "axis-tail"):
                for row in rec["rows"]:
                    for end in (row[0], row[-1]):
                        hit = next((b for b in bubbles if abs(math.dist(end, b[:2]) - b[2]) < 0.6), None)
                        if hit:
                            d = math.dist(end, hit[:2])
                            tails[hit] = ((end[0] - hit[0]) / d, -(end[1] - hit[1]) / d)
        loose = []
        for rec in items:
            kind = rec["kind"]
            if kind == "view":
                continue
            if kind == "group" and rec["part"] == "key":
                if self.keys:
                    self.sheet({"items": rec["items"]}, pick)
                continue
            if kind == "group":
                specs = [s for item in rec["items"] for s in self.specs(item, pick)]
                if specs:
                    self.block(self.family[rec["part"]], rec["hint"], specs)
                continue
            if kind in ("path", "lines", "circle", "arc"):
                how = self.layer(rec)
                if how is None:
                    continue
                if rec["part"] in self.family and rec["layer"] not in self.office.groups:
                    loose += [(self.family[rec["part"]], rec["part"], s) for s in self.specs(rec, pick)]
                    continue
            if kind == "path":
                rows = rings(rec["d"])
                place = pick(rows[0][0][0])
                rows = [([place.at(p) for p in pts], closed) for pts, closed in rows]
                fill = rec["fill"]
                black = fill in BLACK
                if black and rec["part"] in self.office.fills["black"]:
                    self.solid([pts for pts, _ in rows], how["layer"])
                elif black:                                           # steel, glass: the outline alone, as the office draws them
                    pass
                elif fill:
                    area = self.office.fill(fill, how)
                    if area:
                        self.solid([pts for pts, _ in rows], *area)
                if rec["pen"] or (black and rec["part"] not in self.office.fills["black"]):
                    a = self.attribs(how, place, None)
                    for pts, closed in rows:
                        self.polyline(pts, closed, a)
            elif kind == "lines":
                for row in rec["rows"]:
                    place = pick(row[0])
                    pts = [place.at(p) for p in row]
                    a = self.attribs(how, place, rec["dash"])
                    if rec["part"] in ("axis", "axis-tail"):
                        pts = self.at_bubble(row, pts, place, bubbles, next(r for r in items if r["kind"] == "bubble")) if bubbles else pts
                    self.polyline(pts, False, a)
            elif kind == "circle":
                place = pick((rec["x"], rec["y"]))
                if rec["pen"]:
                    self.count(self.msp.add_circle(place.at((rec["x"], rec["y"])), rec["r"] * place.k, dxfattribs=self.attribs(how, place, None)))
            elif kind == "arc":
                place = pick(rec["c"])
                a0, a1 = sorted((rec["a0"], rec["a1"]))
                self.count(self.msp.add_arc(place.at(rec["c"]), rec["r"] * place.k, a0, a1, dxfattribs=self.attribs(how, place, rec["dash"])))
            elif kind == "text":
                self.words(rec, pick((rec["x"], rec["y"])))
            elif kind == "callout":
                self.callout(rec, pick((rec["x"], rec["y"])))
            elif kind == "hatch":
                self.hatch(rec, pick(rec["area"][0]))
            elif kind == "bubble":
                place = pick((rec["x"], rec["y"]))
                way = tails.get((rec["x"], rec["y"], rec["r"]), (0.0, -1.0))
                self.mark(rec, place.at((rec["x"], rec["y"])), place, {"label": rec["s"]}, rot=math.degrees(math.atan2(way[1], way[0])) + 90.0)
            elif kind == "dim":
                self.dim(rec, pick((rec["a"], rec["at"]) if rec["axis"] == "x" else (rec["at"], rec["a"])))
            elif kind == "room":
                place, how = pick((rec["x"], rec["y"])), self.office.of(rec)
                x, y = place.at((rec["x"], rec["y"]))
                scale = place.n(how["insert"]["scale"])
                _, _, w, h = self.drawn(rec)
                height = self.doc.blocks[how["block"]].query("ATTDEF").first.dxf.height
                margin = self.office.standard["insert"]["numbers"]["box-to-name"]
                wide = max(1.0, (self.fonts.width(self.style, rec["s"], height * scale) + place.n(margin)) / (w * scale))
                self.mark(rec, (x - w * scale * wide / 2, y - h * scale / 2), place, {"name": rec["s"], "area": rec["sub"]}, wide=wide)
            elif kind == "level":
                place = pick((rec["x"], rec["y"]))
                x, y = place.at((rec["x"], rec["y"]))
                scale = place.n(self.office.of(rec)["insert"]["scale"])
                self.mark(rec, (x - self.office.standard["insert"]["numbers"]["level-plan"] * scale, y), place, {"height": rec["down"], "name": rec["up"]})
            elif kind == "level-mark":
                place = pick((rec["x"], rec["y"]))
                x, y = place.at((rec["x"], rec["y"]))
                scale = place.n(self.office.of(rec)["insert"]["scale"])
                both = "%s %s" % (rec["name"], rec["h"])
                name, height = (rec["name"], rec["h"]) if not rec["one"] else (both, "") if rec["one"] == "over" else ("", both)
                self.mark(rec, (x - self.office.standard["insert"]["numbers"]["level-apex"] * scale, y), place, {"name": name, "height": height})
            elif kind == "section-mark":
                place = pick((rec["x"], rec["y"]))
                look = {"up": 0.0, "left": 90.0, "down": 180.0, "right": 270.0}[rec["look"]]
                self.mark(rec, place.at((rec["x"], rec["y"])), place, {"top": rec["name"], "ref": rec["sheet"]}, rot=look, size=rec["size"])
            elif kind == "entrance":
                place, note = pick((rec["x"], rec["y"])), rec.get("note")     # a side entrance's name stands where the sheet put it
                beside = [place.off((note[1], note[2]), 0, -0.75)] if note else []
                word = rec["name"] if rec["main"] else note[0] if note else ""
                self.mark(rec, place.at((rec["x"], rec["y"])), place, {"value:the entrance name": word}, rot=-rec["deg"], anchors=beside)
            elif kind == "north":
                place = pick((rec["x"], rec["y"]))
                size = rec["r"] * 100.0 / self.drawn(rec)[2]                  # the circle as large as on the sheet
                self.mark(rec, place.at((rec["x"], rec["y"])), place, {}, rot=math.degrees(math.atan2(-rec["vec"][1], rec["vec"][0])) - 90.0, size=size)
            elif kind == "leader":
                self.leader(rec, pick(rec["pts"][0]))
            elif kind == "title":
                place = pick((rec["x"], rec["y"]))
                self.mark(rec, place.at((rec["x"], rec["y"])), place, {"number": rec["no"], "name": rec["name"], "scale": scale_of(rec, place)})
            else:
                raise ValueError("unknown entry " + kind)
        self.clusters(loose)

    def at_bubble(self, row, pts, place, bubbles, one):
        """An axis ends at the tail of its bubble, as the office draws it: the circle, a tail of its radius, then the axis."""
        reach = -place.n(self.drawn(one)[1])                                  # the tail points down in the block
        for i in (0, -1):
            hit = next((b for b in bubbles if abs(math.dist(row[i], b[:2]) - b[2]) < 0.6), None)
            if hit:
                c, p = place.at(hit[:2]), pts[i]
                d = math.dist(c, p)
                pts[i] = (c[0] + (p[0] - c[0]) / d * reach, c[1] + (p[1] - c[1]) / d * reach)
        return pts

    def dim(self, rec, place):
        """A dimension object in the office's style of the scale. Its ends stand where the set's chains settled them, on the 10 mm, so
        that the measured figure is the printed one and every chain adds up."""
        m = self.office.of(rec)
        move = [said - end for said, end in zip(rec["said"], rec["ends"])]
        reach = rec["ext"] + math.copysign(1.0, rec["ext"])           # the witness line starts 1 mm off the point it measures (DIMEXO)
        ends = []
        for v, shift in zip((rec["a"], rec["b"]), move):
            x, y = place.at((v, rec["at"] + reach) if rec["axis"] == "x" else (rec["at"] + reach, v))
            ends.append((x + shift, y) if rec["axis"] == "x" else (x, y + shift))
        base = place.at(((rec["a"] + rec["b"]) / 2, rec["at"]) if rec["axis"] == "x" else (rec["at"], (rec["a"] + rec["b"]) / 2))
        d = self.msp.add_linear_dim(base=base, p1=ends[0], p2=ends[1], angle=0 if rec["axis"] == "x" else 90, dimstyle=self.office.dimstyle(m, place.note),
                                    dxfattribs={"layer": m["layer"]})
        measured = abs(ends[1][0] - ends[0][0]) if rec["axis"] == "x" else abs(ends[1][1] - ends[0][1])
        if "%d" % round(measured) != rec["s"] or abs(measured - round(measured)) > 0.05:
            raise ValueError("a dimension measures %.2f where the sheet prints %s" % (measured, rec["s"]))
        if abs(rec["mid"] - (rec["a"] + rec["b"]) / 2) > 0.01:        # a figure moved aside where its space is too small
            up = 0.65 + 0.7
            d.set_location(place.at((rec["mid"], rec["at"] - up) if rec["axis"] == "x" else (rec["at"] - up, rec["mid"])), leader=False, relative=False)
        d.render()
        self.used[(d.dimension.dxf.layer, "DIMENSION")] += 1

    def leader(self, rec, place):
        """A leader object as the office's: the dimension style of the scale with the arrow's size given on the object. A dot is
        the same object with a dot for its arrow."""
        m = self.office.of(rec)
        layer = self.office.groups.get(rec["layer"], m["layer"])
        dot = rec["head"] == "dot"
        override = {"dimscale": 1.0, "dimasz": place.n(m["leader"]["dot" if dot else "arrow"])}
        if dot:
            override["dimldrblk"] = m["leader"]["dotBlock"]
        self.count(self.msp.add_leader([place.at(p) for p in rec["pts"]], dimstyle=self.office.dimstyle(m, place.note), override=override,
                                       dxfattribs={"layer": layer}))
        side = 1 if rec["side"] == "start" else -1
        text_layer = self.office.groups.get(rec["layer"], m["text"]["layer"])
        for i, row in enumerate(rec["s"].split("\n") if rec["s"] else []):
            self.text(row, place.off(rec["pts"][-1], 0.9 * side, i * self.office.paper["leader_line"]), place.n(m["text"]["height"]), text_layer, HALIGN[rec["side"]])


def marks(doc, office, blocks):
    """The blocks of ours (cad.json, `source` ours), made from their records at their size for 1/100 where the template lacks them."""
    fonts, halign = Fonts(doc), {"left": 0, "center": 1, "right": 2}

    def word(of, text, style):
        """A word of a definition: its attributes, justified at its middle."""
        x, y = of["at"]
        long = fonts.width(style, text, of["height"]) if of["justify"] != "left" else 0.0
        return {"layer": of["layer"], "style": style, "height": of["height"], "halign": halign[of["justify"]], "valign": 2, "align_point": (x, y),
                "insert": (x - long * halign[of["justify"]] / 2, y - of["height"] / 2)}

    for r in office.blocks():
        if r.get("source") != "ours" or r["block"] not in blocks or r["block"] in doc.blocks:
            continue
        block, on, style = doc.blocks.new(r["block"]), {"layer": r["lineLayer"]}, r["text"]["style"]
        for piece in r["definition"]:
            if "circle" in piece:
                x, y, radius = piece["circle"]
                block.add_circle((x, y), radius, dxfattribs=on)
            elif "line" in piece:
                block.add_line(*piece["line"], dxfattribs=on)
            elif "polyline" in piece:
                block.add_lwpolyline(piece["polyline"], close=piece.get("closed", False), dxfattribs=dict(on, color=piece.get("color", 256)))
            elif "solid" in piece:
                area = Polygon(piece["solid"])
                if "minus" in piece:
                    x, y, radius = piece["minus"]
                    area = area.difference(Point(x, y).buffer(radius, 24))
                hatch = block.add_hatch(color=256, dxfattribs=on)
                for part in paths(area):
                    hatch.paths.add_polyline_path(list(part.exterior.coords)[:-1], is_closed=True, flags=1)
            elif "text" in piece:
                block.add_text(piece["text"], dxfattribs=word(piece, piece["text"], style))
            else:
                raise Missing("%s: an unknown piece of a definition: %s" % (r["block"], sorted(piece)))
        for a in r["attributes"]:
            how = word(a, a["tag"], style)
            block.add_attdef(a["tag"], how.pop("insert"), text=a["tag"], dxfattribs=dict(how, prompt=a["tag"]))


def scale_of(title, place):
    """The scale a title names: the sheet's, or the cell's where a view is drawn larger than on its sheet."""
    return title["scale"] if place.k == place.note else "1/%d" % place.note


def views(data):
    return [r for r in data["items"] if r["kind"] == "view"]


def cell(office, col, row):
    return col * office.cell[0], row * office.cell[1]


def whole(office, col, row):
    """A sheet at 1/100 in its cell: the paper's lower left corner is the cell's."""
    x, y = cell(office, col, row)
    place = Place(0.0, office.paper["height"], x, y, 100.0, 100.0)
    return lambda p: place


def quarters(office, data, col, row):
    """A sheet of several plans: each in a cell of its own, where a lone plan lies in its. `plan_origin` of the project's file is the
    model point at the upper left corner of a plan's field. Returns the place of a paper point."""
    note, field, plan = office.larger.get(data["id"]), office.paper["field"], office.plan_origin
    places = []
    for i, v in enumerate(views(data)):
        x, y = cell(office, col + i, row)
        places.append((v, Place(v["at"][0], v["at"][1], x + field[0] * 100 + v["u0"] - plan[0], y + (office.paper["height"] - field[1]) * 100 + v["v1"] - plan[1], v["k"], note or v["k"])))

    def pick(p):
        """The view whose corner is the last one left of and above the point: a view's notes and title lie right of and under it."""
        inside = [q for q in places if q[0]["at"][0] <= p[0] + 1 and q[0]["at"][1] <= p[1] + 1] or places[:1]
        return max(inside, key=lambda q: (q[0]["at"][1], q[0]["at"][0]))[1]
    return pick


def columns(data):
    """The detail sheet's views: the pieces of the section at the smaller scale, one over the other, what stands beside them, the
    paper's line between the two and the lines between the pieces."""
    rows = sorted(views(data), key=lambda v: (-v["k"], v["at"][1]))
    column, beside = [v for v in rows if v["k"] == rows[0]["k"]], [v for v in rows if v["k"] != rows[0]["k"]]
    left = (max(v["at"][0] + v["size"][0] for v in column) + min(v["at"][0] for v in beside)) / 2 if beside else math.inf
    return column, beside, left, [(a["at"][1] + a["size"][1] + b["at"][1]) / 2 for a, b in zip(column, column[1:])]


def pieces(spec, data):
    """The detail sheet: the section's pieces one over the other at their true levels, the other detail beside them, `beside` to the
    right. `zero`: the model's height that is the details' 0."""
    column, beside, left, edges = columns(data)
    places = [Place(v["at"][0], v["at"][1], 0.0 if v in column else spec["beside"], v["v1"] - spec["zero"], v["k"], v["k"]) for v in column + beside]
    edges = edges + [math.inf]

    def pick(p):
        return places[-1] if p[0] >= left else places[next(i for i, edge in enumerate(edges) if p[1] < edge)]
    return pick


def regions(office, spec, no, data):
    """Where a sheet's drawings lie on its paper: [(the place of a drawing in its X file, its part of the paper (x0, y0, x1, y1))].
    The sheet file refers to the X file once for each, cut to that part."""
    field = office.paper["field"]
    vs = views(data)
    if "free" in spec:
        pick = pieces(spec, data)
        column, beside, left, between = columns(data)
        edges = [field[1]] + between + [field[3]]
        out = [(pick(v["at"]), (field[0], lo, min(left, field[2]), hi)) for v, lo, hi in zip(column, edges, edges[1:])]
        return out + [(pick(v["at"]), (left, field[1], field[2], field[3])) for v in beside]
    col, row = next((c, r) for n, c, r in spec["cells"] if n == no)
    if len(vs) > 1:
        pick = quarters(office, data, col, row)
        xs, ys = sorted({v["at"][0] for v in vs}) + [field[2]], sorted({v["at"][1] for v in vs}) + [field[3]]
        return [(pick(v["at"]), (v["at"][0], v["at"][1], xs[xs.index(v["at"][0]) + 1], ys[ys.index(v["at"][1]) + 1])) for v in vs]
    return [(whole(office, col, row)(None), tuple(field))]


def frame(drawing, office, col, row):
    x, y = cell(office, col, row)
    w, h = office.cell
    drawing.polyline([(x, y), (x + w, y), (x + w, y + h), (x, y + h)], True, {"layer": office.project["layers"]["cell"]})


def placement(office, spec, data, col=0, row=0):
    """Pick a view for a paper point. For checking scales alone the cell offset is immaterial."""
    if "free" in spec:
        return pieces(spec, data)
    return quarters(office, data, col, row) if len(views(data)) > 1 else whole(office, col, row)


def populate(doc, spec, lists, office):
    """One X file. lists: {sheet number: its list}. Returns what was drawn: by layer and kind of object, and ("block", name) by block."""
    drawing = Drawing(doc, office, detail="free" in spec)
    if "free" in spec:
        data = lists[spec["free"]]
        drawing.sheet(data, pieces(spec, data))
        return drawing.used
    for no, col, row in spec["cells"]:
        data = lists[no]
        for i in range(len(views(data)) or 1):
            frame(drawing, office, col + i, row)
        drawing.sheet(data, placement(office, spec, data, col, row))
    return drawing.used
