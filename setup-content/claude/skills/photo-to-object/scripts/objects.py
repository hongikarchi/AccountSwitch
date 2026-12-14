"""Objects from files of parts: closed solids in blocks, with Rhino 8 and no window. S = this folder, W a folder of the project:

    uv run --no-project --python 3.13 --with rhinoinside --with pythonnet python -X utf8 "S/objects.py" --objects W/objects
        --sources W/sources.json --out W [--model <room.3dm> --places W/places.json] [--name objects] [--force]

Reads every .json of --objects (references/object-file.md) and writes into W:

    <name>.3dm             every object as a block. Without --model each stands once in a row, to be looked at. With --model, a copy
                           of that model with the objects placed as --places says; the model itself is only read
    <name>.txt, .json      what was made, what to look at, and every check
    <name>-materials.yaml  the lines rhino-to-render needs in render_materials.yaml

Exit code 0: written and every check passed. 1: written, a check failed. 2: nothing written; the message says why."""
import argparse
import glob
import json
import math
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)
from parts import MATERIALS, Wrong, check_sources, clash, load, read_object, read_places  # noqa: E402

TOP = "photo-to-object::"
TOL, ANGLE = 0.01, 0.02                                  # millimetres and radians, for building
EXACT = 0.05                                             # the outer size is kept to this, in millimetres
RULES = "# Lines for render_materials.yaml of rhino-to-render: the objects' materials. Put them before the project's own.\n" + "".join(
    '- ["%s%s", %s, "user:colour"]\n' % (TOP, m, kind) for m, (kind, _) in MATERIALS.items())


class Shop:
    """A Rhino without a window that makes the parts, in millimetres, each with its own zero."""

    def __init__(self, rhino_system):
        if not os.path.isdir(rhino_system):
            raise Wrong("Rhino 8 is not at %s: give its System folder with --rhino-system" % rhino_system)
        import rhinoinside
        rhinoinside.load(rhino_system)
        import Rhino
        import System
        self.R, self.G, self.System = Rhino, Rhino.Geometry, System

    def array(self, kind, things):
        return self.System.Array[kind](list(things))     # Rhino's methods take no Python list

    def curve(self, pts, corner=0.0, close=True):
        pts = [self.G.Point3d(*p) for p in pts]
        c = self.G.PolylineCurve(self.array(self.G.Point3d, pts + (pts[:1] if close else [])))
        if corner > 0:
            c = self.G.Curve.CreateFilletCornersCurve(c, corner, TOL, ANGLE)
            run = list(c.DuplicateSegments()) if c else []
            for a, b in zip(run, run[1:] + (run[:1] if close else [])):
                if self.G.Vector3d.VectorAngle(a.TangentAtEnd, b.TangentAtStart) > 2 * ANGLE:
                    return None                          # Rhino leaves a corner sharp where the radius finds no room
        return c

    def raw(self, p):
        """One part without its rounded edges, or None."""
        G = self.G
        if p["shape"] == "box":
            return G.Box(G.BoundingBox(G.Point3d(*p["from"]), G.Point3d(*p["to"]))).ToBrep()
        if p["shape"] in ("cylinder", "plate"):
            def lift(u, v, w):                           # the two numbers of a point across the axis, in the order x, y, z
                return {"x": (w, u, v), "y": (u, w, v), "z": (u, v, w)}[p["axis"]]
            low, high = p["span"]
            way = G.Vector3d(*lift(0.0, 0.0, high - low))
            if p["shape"] == "cylinder":
                plane = G.Plane(G.Point3d(*lift(*p["centre"], low)), way)
                return G.Cylinder(G.Circle(plane, p["dia"] / 2), high - low).ToBrep(True, True)
            curves = [self.curve([lift(*q, low) for q in ring], p["corner"] if k == 0 else 0.0) for k, ring in enumerate(p["rings"])]
            if any(c is None for c in curves):
                return None
            flat = G.Brep.CreatePlanarBreps(self.array(G.Curve, curves), TOL)
            if not flat or len(flat) != 1:
                return None
            path = G.LineCurve(G.Point3d(*lift(0.0, 0.0, low)), G.Point3d(*lift(0.0, 0.0, high)))
            return flat[0].Faces[0].CreateExtrusion(path, True)
        if p["shape"] == "turned":
            x, y = p["centre"]
            line = [q for q in p["profile"]]
            c = self.curve([(x + r, y, z) for r, z in line], p["corner"], False)
            if c is None:
                return None
            ends = [G.LineCurve(G.Point3d(x, y, z), G.Point3d(x + r, y, z)) for r, z in (line[0], line[-1]) if r > TOL]
            joined = G.Curve.JoinCurves(self.array(G.Curve, [c] + ends), TOL)
            if len(joined) != 1:
                return None
            axis = G.Line(G.Point3d(x, y, line[0][1]), G.Point3d(x, y, line[-1][1]))
            made = G.Brep.CreateFromRevSurface(G.RevSurface.Create(joined[0], axis), False, False)
            made.Faces.SplitKinkyFaces(ANGLE, True)
            return made
        c = self.curve(p["path"], p["bend"], False)
        made = G.Brep.CreatePipe(c, p["dia"] / 2, False, G.PipeCapMode.Flat, True, TOL, ANGLE) if c else None
        return made[0] if made and len(made) == 1 else None

    def rounded(self, b, r, which):
        """The edges that meet at an angle and are asked for, rounded. None when Rhino cannot."""
        box = b.GetBoundingBox(True)
        picked = []
        for e in b.Edges:
            if len(e.AdjacentFaces()) != 2 or e.IsSmoothManifoldEdge(ANGLE):
                continue
            a, c, m = e.PointAtStart, e.PointAtEnd, e.PointAtNormalizedLength(0.5)
            upright = abs(a.X - c.X) < TOL and abs(a.Y - c.Y) < TOL and abs(a.Z - c.Z) > TOL
            if which == "all" or (which == "upright" and upright) or (which == "top" and min(a.Z, c.Z, m.Z) > box.Max.Z - TOL) \
                    or (which == "front" and max(a.Y, c.Y, m.Y) < box.Min.Y + TOL):
                picked.append(e.EdgeIndex)
        if not picked:
            return None
        radii = self.array(self.System.Double, [r] * len(picked))
        made = self.G.Brep.CreateFilletEdges(b, self.array(self.System.Int32, picked), radii, radii, self.G.BlendType.Fillet,
                                             self.G.RailType.RollingBall, TOL)
        return made[0] if made and len(made) == 1 else None

    def solids(self, p, size):
        """Every copy of a part: closed, looking outward. -> (breps, why not)."""
        b = self.raw(p)
        if b is None or not b.IsSolid:
            return [], "no closed solid comes of it" + (": is corner_mm or bend_mm too large for its shortest side?" if p.get("corner") or p.get("bend") else "")
        if p["round"] > 0:
            before = b.GetBoundingBox(True)
            b = self.rounded(b, p["round"], p["edges"])
            after = b.GetBoundingBox(True) if b else None
            if b is None or not b.IsSolid or (before.Min - after.Min).Length > EXACT or (before.Max - after.Max).Length > EXACT:
                return [], "its edges cannot be rounded by %.1f mm" % p["round"]
        if b.SolidOrientation == self.G.BrepSolidOrientation.Inward:
            b.Flip()
        out = []
        for step in p["copies"]:
            c = b.DuplicateBrep()
            c.Translate(self.G.Vector3d(*step))
            row = [c]
            for axis, middle in (("x", size[0] / 2), ("y", size[1] / 2)):
                if axis in p["mirror"]:
                    at = self.G.Point3d(*((middle, 0, 0) if axis == "x" else (0, middle, 0)))
                    flip = self.G.Transform.Mirror(at, self.G.Vector3d.XAxis if axis == "x" else self.G.Vector3d.YAxis)
                    for d in [g.DuplicateBrep() for g in row]:
                        d.Transform(flip)
                        if d.SolidOrientation == self.G.BrepSolidOrientation.Inward:
                            d.Flip()
                        row.append(d)
            out += row
        return out, None

    # --- what is checked on a finished object
    def box_of(self, breps):
        total = self.G.BoundingBox.Empty
        for b in breps:
            total.Union(b.GetBoundingBox(True))
        return total

    def loose(self, made):
        """Names of parts that hang on nothing: groups apart from the largest, by their boxes."""
        boxes = []
        for p, b in made:
            box = b.GetBoundingBox(True)
            box.Inflate(0.5)
            boxes.append(box)
        group = list(range(len(made)))
        for i in range(len(made)):
            for j in range(i):
                if self.G.BoundingBox.Intersection(boxes[i], boxes[j]).IsValid and group[i] != group[j]:
                    old = group[i]
                    group = [group[j] if g == old else g for g in group]
        main = max(set(group), key=group.count)
        return sorted({made[i][0]["name"] for i, g in enumerate(group) if g != main})

    def flicker(self, made):
        """Pairs of parts of different look whose flat faces look the same way in one plane, one over the other."""
        flats, out = [], set()
        for k, (p, b) in enumerate(made):
            for f in b.Faces:
                ok, plane = f.TryGetPlane(self.G.Plane.WorldXY, TOL)
                if ok:
                    n = f.NormalAt(f.Domain(0).Mid, f.Domain(1).Mid)     # out of the part; the plane's own can point inward
                    flats.append((k, p, n, n * self.G.Vector3d(plane.Origin), f.DuplicateFace(False).GetBoundingBox(True)))
        for i, (k, p, n, d, box) in enumerate(flats):
            for k2, q, n2, d2, box2 in flats[:i]:
                if k == k2 or (p["material"], p["colour"]) == (q["material"], q["colour"]) or n * n2 < 0.9999 or abs(d - d2) > 0.05:
                    continue
                both = self.G.BoundingBox.Intersection(box, box2)
                if both.IsValid and sorted(both.Diagonal[a] for a in range(3))[1] > 1.0:
                    out.add(" / ".join(sorted({p["name"], q["name"]})))
        return sorted(out)


class Paper:
    """The model that is written."""

    def __init__(self, shop, model):
        self.shop, self.R, self.G = shop, shop.R, shop.G
        self.copy = None
        if model:
            if not os.path.isfile(model):
                raise Wrong("no such model: %s" % model)
            self.copy = os.path.join(tempfile.mkdtemp(prefix="photo-to-object-"), "model.3dm")
            shutil.copyfile(model, self.copy)
            self.doc = self.R.RhinoDoc.OpenHeadless(self.copy)
            if self.doc is None:
                raise Wrong("Rhino could not open %s" % model)
        else:
            self.doc = self.R.RhinoDoc.CreateHeadless(None)
            self.doc.ModelUnitSystem = self.R.UnitSystem.Millimeters
        self.mm = self.R.RhinoMath.UnitScale(self.R.UnitSystem.Millimeters, self.doc.ModelUnitSystem)   # document units in a millimetre

    def close(self):
        self.doc.Dispose()
        if self.copy:
            shutil.rmtree(os.path.dirname(self.copy), ignore_errors=True)

    def layer(self, full, colour="#c8c8c8"):
        parent, index, names = None, -1, full.split("::")
        for k, name in enumerate(names):
            index = self.doc.Layers.FindByFullPath("::".join(names[:k + 1]), -1)
            if index < 0:
                lay = self.R.DocObjects.Layer()
                lay.Name, lay.Color = name, self.colour(colour)
                if parent is not None:
                    lay.ParentLayerId = parent
                index = self.doc.Layers.Add(lay)
            parent = self.doc.Layers[index].Id
        return index

    def colour(self, text):
        return self.shop.System.Drawing.Color.FromArgb(*(int(text[i:i + 2], 16) for i in (1, 3, 5)))

    def note(self, layer, name, texts, colour=None):
        at = self.R.DocObjects.ObjectAttributes()
        at.LayerIndex, at.Name = self.layer(layer, colour or "#c8c8c8"), name
        if colour:
            at.ObjectColor = self.colour(colour)
            at.ColorSource = self.R.DocObjects.ObjectColorSource.ColorFromObject
        for k, v in texts.items():
            if v:
                at.SetUserString(k, v)
        return at

    def block(self, thing, made):
        """The object as a block definition whose base point is the middle of its footprint, on the floor."""
        name = "photo-to-object " + thing["name"]
        if self.doc.InstanceDefinitions.Find(name) is not None:
            raise Wrong("the model already holds the block \"%s\": start from the model without it" % name)
        move = self.G.Transform.Translation(-thing["size"][0] / 2, -thing["size"][1] / 2, 0.0)
        fit = self.G.Transform.Scale(self.G.Point3d.Origin, self.mm)
        shapes, notes = [], []
        for p, b in made:
            c = b.DuplicateBrep()
            c.Transform(fit * move)
            shapes.append(c)
            notes.append(self.note("%s%s::%s" % (TOP, p["material"], thing["name"]), p["name"], dict(
                object=thing["name"], material=p["material"], colour=p["colour"], source=p["source"], read=p["read"], guessed=p["guessed"]), p["colour"]))
        index = self.doc.InstanceDefinitions.Add(name, "outer size %g x %g x %g mm" % tuple(thing["size"]), self.G.Point3d.Origin,
                                                 self.shop.array(self.G.GeometryBase, shapes),
                                                 self.shop.array(self.R.DocObjects.ObjectAttributes, notes))
        if index < 0:
            raise Wrong("Rhino took no block for %s" % thing["name"])
        return index

    def place(self, index, thing, at_mm, turn, texts):
        xf = self.G.Transform.Translation(*(v * self.mm for v in at_mm)) * self.G.Transform.Rotation(turn, self.G.Point3d.Origin)
        size = " x ".join("%g" % v for v in thing["size"]) + " mm"
        return self.doc.Objects.AddInstanceObject(index, xf, self.note(TOP + "placed", thing["name"], dict(
            object=thing["name"], outer_size=size, size_source=thing["size_source"], **texts)))


def build(a):
    target = os.path.join(a.out, a.name + ".3dm")
    if os.path.exists(target) and not a.force:
        raise Wrong("%s is there already; --force replaces it, --name writes another" % target)
    if a.model and os.path.exists(target) and os.path.samefile(target, a.model):
        raise Wrong("the result would replace the model it is made from: give another --name")
    sources = check_sources(load(a.sources))
    files = sorted(glob.glob(os.path.join(a.objects, "*.json")))
    if not files:
        raise Wrong("no .json in %s" % a.objects)
    things, notes = {}, []
    for f in files:                                      # all the files are read before Rhino starts
        thing, said = read_object(load(f), sources)
        if thing["name"] in things:
            raise Wrong("two files are called %s" % thing["name"])
        things[thing["name"]], notes = thing, notes + said
    places = read_places(load(a.places), things, sources) if a.places else None
    for i, p in enumerate(places or []):
        for q in places[:i]:
            if clash(p, things[p["object"]]["size"], q, things[q["object"]]["size"]):
                notes.append("%s at %s runs into %s at %s" % (p["object"], [round(v, 2) for v in p["at"]], q["object"], [round(v, 2) for v in q["at"]]))

    shop = Shop(a.rhino_system)
    made, wrong = {}, []
    for name, thing in things.items():
        made[name] = []
        for p in thing["parts"]:
            breps, why = shop.solids(p, thing["size"])
            if why:
                wrong.append("%s, %s: %s" % (name, p["name"], why))
            made[name] += [(p, b) for b in breps]
    if wrong:
        raise Wrong("\n   ".join(["these parts cannot be made"] + wrong))
    for name, thing in things.items():                   # the size the user gave, on all six sides
        box = shop.box_of([b for _, b in made[name]])
        low, high = [box.Min.X, box.Min.Y, box.Min.Z], [box.Max.X, box.Max.Y, box.Max.Z]
        for axis, want, lo, hi in zip(("width (x)", "depth (y)", "height (z)"), thing["size"], low, high):
            if abs(lo) > EXACT or abs(hi - want) > EXACT:
                wrong.append("%s: its parts run from %.1f to %.1f in %s, and the outer size says 0 to %g" % (name, lo, hi, axis, want))
        notes += ["%s: %s touches no other part" % (name, n) for n in shop.loose(made[name])]
        notes += ["%s: two faces lie in one plane and will flicker in a render: %s" % (name, n) for n in shop.flicker(made[name])]
    if wrong:
        raise Wrong("\n   ".join(["the outer size is not kept"] + wrong))

    paper, checks = Paper(shop, a.model), []

    def check(label, ok, detail=""):
        checks.append(dict(label=label, ok=bool(ok), detail=str(detail)))
        print("   %s  %s  %s" % ("OK  " if ok else "FAIL", label, detail))

    try:
        blocks = {name: paper.block(thing, made[name]) for name, thing in things.items()}
        if places is None:
            x = 0.0
            for name, thing in things.items():
                paper.place(blocks[name], thing, (x + thing["size"][0] / 2, 0.0, 0.0), 0.0, dict(source="guess", guessed="at_m, faces_deg"))
                x += thing["size"][0] + 400.0
        for p in places or []:
            paper.place(blocks[p["object"]], things[p["object"]], [v * 1000.0 for v in p["at"]], p["turn"], {k: p[k] for k in ("source", "read", "guessed")})
        count = len(places) if places else len(things)
        check("모델 파일을 썼다", paper.doc.Write3dmFile(target, shop.R.FileIO.FileWriteOptions()) and os.path.exists(target))
    finally:
        paper.close()

    back = shop.R.FileIO.File3dm.Read(target)
    layers = {lay.Index: lay.FullPath for lay in back.AllLayers}
    total = sum(len(v) for v in made.values())
    inside = [o for o in back.Objects if layers[o.Attributes.LayerIndex].startswith(TOP) and layers[o.Attributes.LayerIndex] != TOP + "placed"]
    stand = [o for o in back.Objects if layers[o.Attributes.LayerIndex] == TOP + "placed"]
    check("모든 부재가 닫힌 입체이다", len(inside) == total and all(o.Geometry.IsSolid for o in inside), "%d개" % len(inside))
    check("모든 부재에 색과 출처가 있다", all(o.Attributes.GetUserString("colour") and o.Attributes.GetUserString("source") for o in inside))
    check("놓은 물건이 모두 블록이다", len(stand) == count and all(isinstance(o.Geometry, shop.G.InstanceReferenceGeometry) for o in stand), "%d개" % count)
    back.Dispose()
    check("바깥 크기가 받은 값과 같다", True, "; ".join("%s %g x %g x %g mm" % (n, *t["size"]) for n, t in things.items()))   # or it stopped above

    with open(os.path.join(a.out, a.name + "-materials.yaml"), "w", encoding="utf-8") as f:
        f.write(RULES)
    failed = [c["label"] for c in checks if not c["ok"]]
    tally = {n: dict(parts=len(made[n]), values_read=sum(len([k for k in p["read"].split(", ") if k]) for p in t["parts"]),
                     values_guessed=sum(len([k for k in p["guessed"].split(", ") if k]) for p in t["parts"]),
                     placed=len([p for p in places or [] if p["object"] == n]) if places else 1) for n, t in things.items()}
    with open(os.path.join(a.out, a.name + ".json"), "w", encoding="utf-8") as f:
        json.dump(dict(objects=tally, bytes=os.path.getsize(target), look_at=notes, checks=checks, failed=failed), f, ensure_ascii=False, indent=1)
    lines = ["모델     %s  (%.1f MB)" % (os.path.basename(target), os.path.getsize(target) / 1e6), ""]
    lines += ["[먼저 볼 것]"] + ["  " + n for n in notes] + [""] if notes else []
    lines += ["[물건]"] + ["  %s: 부재 %d개, 놓은 수 %d, 읽은 값 %d개, 추정한 값 %d개" % (n, t["parts"], t["placed"], t["values_read"], t["values_guessed"])
                         for n, t in tally.items()]
    lines += ["", "[확인]"] + ["  %s  %s  %s" % ("통과" if c["ok"] else "!! 실패", c["label"], c["detail"]) for c in checks]
    with open(os.path.join(a.out, a.name + ".txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    for n in notes:
        print("   look at: " + n)
    print("%s: %d object(s), %d placed, %.1f MB%s" % (target, len(things), count, os.path.getsize(target) / 1e6, "; FAILED" if failed else ""))
    return 1 if failed else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--objects", required=True)
    ap.add_argument("--sources", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--model")
    ap.add_argument("--places")
    ap.add_argument("--name", default="objects")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--rhino-system", default=r"C:\Program Files\Rhino 8\System")
    a = ap.parse_args()
    if bool(a.model) != bool(a.places):
        ap.error("--model and --places go together")
    a.out = os.path.abspath(a.out)
    skill = os.path.dirname(HERE)
    if a.out == skill or a.out.startswith(skill + os.sep):
        ap.error("--out must lie outside the skill folder")
    os.makedirs(a.out, exist_ok=True)
    code = 2
    try:
        code = build(a)
    except Wrong as e:
        print("stopped: %s" % e)
    except Exception:                                    # printed here, because the process ends by os._exit
        import traceback
        traceback.print_exc()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)                                       # with Rhino loaded, Python's own shutdown can throw and lose the code


if __name__ == "__main__":
    main()
