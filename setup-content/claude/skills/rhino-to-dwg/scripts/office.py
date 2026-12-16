"""What the CAD scripts of this skill read: the design system's CAD records (cad.json), the project's file, this PC's paths.

cad.json says what each drawing part is in the office's files: block, attributes, layer, text, styles. The project's file says what
only the project knows: which sheets go where, which layer a part of its building lies on, its frame's words. Nothing is guessed: what
neither says, and what cad.json lists under `missing`, stops the run before anything is written, all of it named at once (`refuse`).
"""
import hashlib
import json
import os
from pathlib import Path

import yaml
from ezdxf import DXFError
from ezdxf.tools.pattern import ISO_PATTERN
from shapely.geometry import Polygon

# An entry of a sheet's list -> the catalogue part it is, and the form of that part its records are told apart by
PARTS = {
    "bubble": lambda r: ("grid-bubble", {}),
    "section-mark": lambda r: ("section-mark", {}),
    "level-mark": lambda r: ("level-mark", {"view": "section"}),
    "level": lambda r: ("level-mark", {"view": "plan"}),
    "room": lambda r: ("room-name", {"mode": "inside", "lines": "two" if r.get("sub") else "one"}),
    "title": lambda r: ("view-title", {"form": "firm"}),
    "north": lambda r: ("north-arrow", {"form": "firm"}),
    "entrance": lambda r: ("entry-mark", {"medium": "firm", "kind": "main" if r["main"] else "secondary"}),
    "dim": lambda r: ("dimension", {"side": "inner" if r["part"] == "dim-in" else "outer"}),
    "leader": lambda r: ("leader-label", {"medium": "firm"}),
    "callout": lambda r: ("callout", {}),
    "hatch": lambda r: ("material", {}),
}
LINES = ("path", "lines", "circle", "arc")
PEN_WHITE = ["#fff", "#ffffff", "none"]


class Missing(SystemExit):
    """What has to be answered before a file can be written."""


class Office:
    def __init__(self, cad, project):
        if cad.get("version") != 1:
            raise Missing("cad.json: version %r, and this skill reads version 1" % cad.get("version"))
        self.standard, self.parts, p = cad["standard"], cad["parts"], project
        if self.standard["version"] != "AC1027":
            raise Missing("cad.json asks for %s files; this skill writes AC1027 (AutoCAD 2013)" % self.standard["version"])
        self.project = p
        self.cell, self.style = self.standard["cell"], self.standard["textStyle"]
        self.paper = p["paper"]
        self.elements, self.details = p["elements"], p.get("detail_elements", {})
        self.pens = {key: {"layer": v} if isinstance(v, str) else v for key, v in p.get("pens", {}).items()}
        self.groups = p.get("groups", {})
        self.fills = dict({"skip": [], "black": ["key"]}, **p.get("fills", {}))
        self.fills["skip"] = self.fills["skip"] + PEN_WHITE
        self.families = p["blocks"]["families"]
        self.family = {part: name for name, family in self.families.items() for part in family["parts"]}
        self.dash = p.get("dash_linetype")
        self.plan_origin = p.get("plan_origin", [0, 0])
        self.larger = p.get("annotation_scale", {})
        self.pitch = p["sheet_pitch"]
        order = self.standard["delivery"]["files"]
        unknown = set(p["files"]) - set(order)
        if unknown:
            raise Missing("files %s are not in the office's delivery (%s)" % (sorted(unknown), ", ".join(order)))
        self.files = {name: p["files"][name] for name in order if name in p["files"]}

    # ---- records
    def record(self, part, when=None, uses=None):
        """The one record of a catalogue part for a form of it. uses: the fields that are needed, where not all are; what cad.json
        says is missing stops only what needs it. A block of the office's is filled in the order of its own attribute
        definitions, so a tag that was not handed over is not needed."""
        when = when or {}
        found = [r for r in self.parts.get(part, []) if all(when.get(k) == v for k, v in r.get("when", {}).items())]
        if len(found) != 1:
            raise Missing("cad.json has %d records for %s %s" % (len(found), part, when or ""))
        lacking = [m for m in found[0].get("missing", []) if m != "attributes.tag" and (uses is None or m.split(".")[0] in uses)]
        if lacking:
            raise Missing("cad.json lacks %s of %s %s" % (", ".join(lacking), part, when or ""))
        return found[0]

    def of(self, rec):
        """The record of one mark of a sheet's list."""
        return self.record(*PARTS[rec["kind"]](rec))

    def blocks(self):
        """Every block record of the marks, the frame left out."""
        return [r for part, rows in self.parts.items() if part not in ("sheet-frame", "title-block") for r in rows if r["object"] == "block" and "block" in r]

    @property
    def frame(self):
        return self.record("sheet-frame")

    def dimstyle(self, record, note):
        """The dimension style of a scale: the nearest of the office's."""
        return record["dimstyle"].replace("{s}", "%d" % min(self.standard["dimScales"], key=lambda v: abs(v - note)))

    def pattern(self, rec, scale):
        """The material's layer and the one band that covers this drawing scale."""
        r, name = self.of(rec), rec["material"]
        bands = [b for b in r["patterns"].get(name, []) if b.get("min", 0) <= scale <= b.get("max", scale)]
        if len(bands) != 1:
            raise Missing("cad.json has %d pattern bands for %s at 1/%g" % (len(bands), name, scale))
        band = bands[0]
        for h in band["hatch"]:
            if h["pattern"] != "SOLID":
                if h["pattern"] not in ISO_PATTERN:  # ezdxf silently substitutes ANSI31
                    raise Missing("unknown hatch pattern " + h["pattern"])
                if h["scale"] <= 0 or self.standard["patternScale"]["base"] <= 0:
                    raise Missing("invalid pattern scale for " + name)
        if "line" in band:
            if band["line"] != "BATTING":
                raise Missing("unsupported hatch line %s" % band["line"])
            if len(rec.get("line", [])) != 2 or rec["line"][0] == rec["line"][1]:
                raise Missing("hatch %s needs a BATTING line with two ends" % name)
        return r.get("layers", {}).get(name, r["layer"]), band

    def fill(self, colour, how):
        """(layer, ACI) of a grey area: a solid hatch. None where it is left out."""
        if colour in self.fills["skip"]:
            return None
        r = self.record("material", uses=("layer", "fills"))
        colours = dict(r["fills"], **self.fills.get("grey", {}))
        if colour not in colours:
            raise Missing("no colour number for the fill %s (cad.json material.fills, or `fills.grey` of the project's file)" % colour)
        return how.get("fill", r["layer"]), colours[colour]

    # ---- which layer
    def layer(self, rec, detail=False):
        """{"layer", "linetype", "ltscale", "width", "fill"} of a line, or None where it belongs to the paper alone."""
        group, part = rec["layer"], rec["part"]
        if group in self.groups:
            return {"layer": self.groups[group]}
        if detail and part in self.details:
            return self.details[part]
        if part in self.elements:
            return self.elements[part]
        if rec.get("pen") in self.pens:
            return self.pens[rec["pen"]]
        if part == "key":                      # a filled shape of a key map, without a line round it
            return {"layer": self.project["layers"]["key"]}
        raise Missing("no layer for the part %r (pen %r, group %r): `elements`, `pens` or `groups` of the project's file" % (part, rec.get("pen"), group))

    # ---- before anything is written
    def refuse(self, lists, prepare=None):
        """Collect list errors and per-file block names. The exporter also prepares the whole set in memory here."""
        from cad_views import placement, rings
        told, layers = set(), set()
        blocks = {name: set() for name in self.files}
        blocks["main"] = set()

        def ask(label, what, *args):
            try:
                return what(*args)
            except (Missing, DXFError, LookupError, TypeError, ValueError, ArithmeticError, StopIteration, AttributeError) as e:
                told.add("%s: %s" % (label, str(e) or type(e).__name__))

        def walk(items, target, group=False):
            for rec in items:
                ask("sheet %s, %s" % (no, rec.get("kind")), entry, rec, target, group)

        def entry(rec, target, group):
            kind = rec["kind"]
            if group and kind not in LINES:
                raise Missing("cannot be drawn inside a block")
            if kind == "group":
                key = rec["part"] == "key"
                if not key and rec["part"] not in self.family:
                    told.add("no block family for the part %r (`blocks.families` of the project's file)" % rec["part"])
                walk(rec["items"], "main" if key else target, not key)
            elif kind in LINES:
                how = self.layer(rec, "free" in spec)
                if how:
                    if kind == "path":
                        rings(rec["d"])
                    layers.add(how["layer"])
                    if rec.get("fill") and rec["fill"] not in BLACK:
                        row = self.fill(rec["fill"], how)
                        if row:
                            layers.add(row[0])
            elif kind in PARTS:
                r = self.of(rec)
                if kind in ("callout", "hatch") and (not rec.get("area") or not Polygon(rec["area"]).is_valid):
                    raise Missing("invalid area")
                if kind == "hatch":
                    layer, _ = self.pattern(rec, pick(rec["area"][0]).k)
                    layers.add(layer)
                    return
                layers.add(r["layer"])
                if r["object"] == "block":
                    blocks[target].add(r["block"])
                if kind == "callout":
                    if not all(k in rec for k in ("x", "y")) or not all(rec.get(k) for k in ("top", "ref")) or len(rec.get("leader", [])) < 2:
                        raise Missing("callout needs x, y, top, ref and a leader")
                    layers.update(r["lines"][k]["layer"] for k in ("area", "leader"))
                if kind == "leader" and rec["head"] == "dot":
                    blocks[target].add(r["leader"]["dotBlock"])
            elif kind not in ("text", "view"):
                raise Missing("unknown entry")

        placed = set()
        for name, spec in self.files.items():
            for no in numbers(spec):
                placed.add(no)
                if no not in lists:
                    told.add("sheet %s of %s has no list" % (no, name))
                else:
                    pick = ask("sheet " + no, placement, self, spec, lists[no])
                    walk(lists[no]["items"], name)
        told.update("sheet %s is in none of `files`" % no for no in lists if no not in placed)
        frame = ask("sheet-frame", lambda: self.frame)
        layers.update(family["layer"] for family in self.families.values())
        if prepare and not told:
            blocks["main"].add(frame["block"])
            result = ask("drawing set", prepare, layers, blocks)
        if told:
            raise Missing("Stopped before writing anything:\n- " + "\n- ".join(sorted(told)))
        return result if prepare else layers


BLACK = ("#000", "#000000")


def numbers(spec):
    """The sheets of one X file, in their order."""
    return [spec["free"]] if "free" in spec else [c[0] for c in spec["cells"]]


def load(project, cad):
    """The project's file (YAML) with the design system's records."""
    raw = Path(cad).read_bytes()
    office = Office(json.loads(raw), yaml.safe_load(Path(project).read_text(encoding="utf-8")))
    office.cad_hash = hashlib.sha256(raw).hexdigest()
    return office


def local(project, given=None, keys=("template", "ctb", "acadsharp", "layers_from")):
    """This PC's paths: `<project file>.local.yaml` beside the project's file, kept out of git."""
    path = Path(given) if given else Path(project).with_suffix(".local.yaml")
    if not path.exists():
        raise Missing("%s is missing: it names this PC's copies of the office's DWG and CTB (SKILL.md, This PC)" % path)
    rows = yaml.safe_load(path.read_text(encoding="utf-8"))
    out = {key: Path(os.path.expandvars(value)).expanduser() for key, value in rows.items() if value and key in keys}
    for key in keys:
        if key != "layers_from" and key not in out:
            raise Missing("%s does not say `%s`" % (path, key))
    gone = ["%s: %s" % row for row in out.items() if not row[1].is_file()]
    if gone:
        raise Missing("not found on this PC:\n- " + "\n- ".join(gone))
    return out


def sheets(folder):
    """{sheet number: its list} of a folder of <number>.json."""
    return {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in sorted(Path(folder).glob("*.json"))}
