"""Detailed fronts on a model's plain masses, with Rhino 8 and no window. S = this folder, W a folder of the project:

    RUN = uv run --no-project --python 3.13 --with rhinoinside --with pythonnet --with pillow python -X utf8 "S/fronts.py"

    RUN list  <model.3dm> --out W [--around X Y R] [--masses LAYER ...] [--terrain LAYER]
    RUN build <model.3dm> --out W --photos W/photos.json [--fronts W/fronts] [--street W/street.json] [--name street] [--force] [...as list]

list   writes W/masses.json and W/masses.svg: every mass with a point in it (`at`), its blocks, and each wall's number, width
       and bearing. Those numbers are what a reading names.
build  reads every .json of --fronts (references/readings.md) and the things of --street (references/street.md), and writes into W:
         <name>.3dm             a copy of the model with the buildings in detail; their masses go to a hidden layer
         <name>.txt, .json      what was made, what to look at, and every check
         <name>-walls/          the photographs on walls, when a reading names one: walls.json for rhino-to-render and the pictures
         <name>-materials.yaml  the lines rhino-to-render needs in render_materials.yaml

The model itself is only read. X, Y and R are metres in the model's own frame. --masses: layers (with what is under them) that
hold the masses; left out, site-to-rhino's building layers, or in a model without them every closed solid taller than 2 m on
a visible layer. --terrain: the layer of the ground mesh (default site-to-rhino::terrain); without one a building's street
level is the bottom of its mass.

Exit code 0: written and every check passed. 1: written, a check failed. 2: nothing written; the message says why."""
import argparse
import glob
import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)
import plates                                            # noqa: E402
import readings                                          # noqa: E402
import shapes                                            # noqa: E402
import street                                            # noqa: E402

TOP = "photo-to-rhino::"
REPLACED = TOP + "replaced mass"
STREET = "거리"                                          # the record's name for what stands on the street
SITE = ("site-to-rhino::site building", "site-to-rhino::building")
RULES = """# Lines for render_materials.yaml of rhino-to-render: the colours read from the photographs. Put them before the project's own.
- ["photo-to-rhino::glass", glass, "user:colour"]
- ["photo-to-rhino::roof", roof, "user:colour"]
- ["photo-to-rhino::street::glass", glass, "user:colour"]
- ["photo-to-rhino::street::leaves", tree, "user:colour"]
- ["photo-to-rhino::", mass, "user:colour"]
"""


class Model:
    """A copy of the model, open in a Rhino without a window."""

    def __init__(self, path, rhino_system):
        if not os.path.isfile(path):
            raise readings.Wrong("no such model: %s" % path)
        if not os.path.isdir(rhino_system):
            raise readings.Wrong("Rhino 8 is not at %s: give its System folder with --rhino-system" % rhino_system)
        import rhinoinside
        rhinoinside.load(rhino_system)
        import Rhino
        import System
        self.R, self.G, self.System = Rhino, Rhino.Geometry, System
        self.copy = os.path.join(tempfile.mkdtemp(prefix="photo-to-rhino-"), "model.3dm")
        shutil.copyfile(path, self.copy)
        self.doc = Rhino.RhinoDoc.OpenHeadless(self.copy)
        if self.doc is None:
            raise readings.Wrong("Rhino could not open %s" % path)
        self.us = Rhino.RhinoMath.UnitScale(Rhino.UnitSystem.Meters, self.doc.ModelUnitSystem)   # document units in a metre
        self.tol = self.doc.ModelAbsoluteTolerance

    def close(self):
        if getattr(self, "doc", None):
            self.doc.Dispose()
        shutil.rmtree(os.path.dirname(self.copy), ignore_errors=True)

    def path(self, o):
        return self.doc.Layers[o.Attributes.LayerIndex].FullPath

    def shown(self, o):
        layer = self.doc.Layers[o.Attributes.LayerIndex]
        while layer is not None:
            if not layer.IsVisible:
                return False
            layer = self.doc.Layers.FindId(layer.ParentLayerId) if layer.ParentLayerId != self.System.Guid.Empty else None
        return o.Attributes.Visible

    def solid(self, o):
        """The object's closed shape as a Brep or a Mesh, or None."""
        g = o.Geometry
        if isinstance(g, self.G.Extrusion):
            g = g.ToBrep()
        if isinstance(g, self.G.Brep):
            return g if g.IsSolid else None
        return g if isinstance(g, self.G.Mesh) and g.IsClosed else None

    def masses(self, layers):
        """[(object, shape)] of the objects that are buildings."""
        def under(path, tops):
            return any(path == t or path.startswith(t + "::") for t in tops)

        shown = [o for o in self.doc.Objects if self.shown(o) and not self.path(o).startswith(TOP)]
        tops = layers or [t for t in SITE if any(under(self.path(o), [t]) for o in shown)]
        out = []
        for o in shown:
            if tops and not under(self.path(o), tops):
                continue
            g = self.solid(o)
            box = g.GetBoundingBox(True) if g else None
            if g and (box.Max.Z - box.Min.Z) / self.us > 2.0:
                out.append((o, g))
        return out

    def section(self, g, z):
        """The outline rings of the shape at height z (metres), as lists of points."""
        plane = self.G.Plane(self.G.Point3d(0, 0, z * self.us), self.G.Vector3d.ZAxis)
        cut = self.G.Intersect.Intersection
        if isinstance(g, self.G.Mesh):
            rings = [list(pl) for pl in (cut.MeshPlane(g, plane) or [])]
        else:
            got = cut.BrepPlane(g, plane, self.tol, None, None)
            rings = []
            for c in self.G.Curve.JoinCurves(got[1], self.tol * 10) if got[0] else []:
                ok, pl = c.TryGetPolyline()
                if not ok:                               # a round wall becomes short straight ones
                    made = c.ToPolyline(0.02 * self.us, 0.2, 0.3 * self.us, 0.0)
                    pl = made.ToPolyline() if made else []
                rings.append(list(pl))
        return [[(p.X / self.us, p.Y / self.us) for p in r] for r in rings if len(r) > 3]

    def blocks(self, g):
        """The mass as upright blocks, [{loops, z0, z1, kept}]: cut at every height where its corners lie. Where the outline
        changes between two such heights the top is sloped: from there up the mass is kept as it is."""
        pts = [v.Location for v in g.Vertices] if isinstance(g, self.G.Brep) else list(g.Vertices)
        zs = []
        for z in sorted(p.Z / self.us for p in pts):
            if not zs or z - zs[-1] > 0.25:
                zs.append(z)
        zs[-1] = max(p.Z / self.us for p in pts)
        out = []
        for a, b in zip(zs, zs[1:]):
            cuts = []
            for k in (0.2, 0.8):
                rings = [r for r in self.section(g, a + (b - a) * k) if abs(shapes.area(r)) > 1.0]
                rings.sort(key=lambda r: -abs(shapes.area(r)))
                groups = []                              # an outer ring with its courtyards
                for r in rings:
                    home = [q for q in groups if shapes.inside(shapes.inner_point(r), q[0])]
                    if home:
                        home[-1].append(shapes.clean(r, hole=True))
                    else:
                        groups.append([shapes.clean(r)])
                cuts.append(sorted(groups, key=lambda q: shapes.inner_point(q[0])))
            size = [sum(abs(shapes.area(r)) for q in c for r in q) for c in cuts]
            if not cuts[0]:
                continue
            if abs(size[0] - size[1]) > 0.01 * size[0] or [len(q) for q in cuts[0]] != [len(q) for q in cuts[1]]:
                out.append(dict(loops=cuts[0][0], z0=a, z1=zs[-1], kept=True))
                break
            for loops in cuts[0]:
                same = [o for o in out if abs(o["z1"] - a) < 1e-6 and len(o["loops"]) == len(loops) and all(
                    len(p) == len(q) and all(abs(i - j) < 0.03 for m, n in zip(p, q) for i, j in zip(m, n))
                    for p, q in zip(o["loops"], loops))]
                if same:
                    same[0]["z1"] = b
                else:
                    out.append(dict(loops=loops, z0=a, z1=b, kept=False))
        return out

    def building(self, members):
        """The numbered blocks of the masses that make one building, the lowest first."""
        blocks = [dict(b, mass=k) for k, (_, g) in enumerate(members) for b in self.blocks(g)]
        blocks.sort(key=lambda b: (round(b["z0"], 2), -round(shapes.area(b["loops"][0]), 1), shapes.inner_point(b["loops"][0])))
        for b in blocks:                                 # a tower drawn down to the ground inside its podium starts on top of it
            for o in blocks:
                if o is not b and o["mass"] != b["mass"] and b["z0"] < o["z1"] - 0.05 < b["z1"] - 0.1 \
                        and shapes.area(b["loops"][0]) < shapes.area(o["loops"][0]) and shapes.within(b["loops"][0], o["loops"][0]):
                    b["z0"] = o["z1"]
        blocks.sort(key=lambda b: (round(b["z0"], 2), -round(shapes.area(b["loops"][0]), 1), shapes.inner_point(b["loops"][0])))
        for n, b in enumerate(blocks, 1):
            b["block"], b["edges"] = n, shapes.edges(b["loops"], n)
        return blocks

    def holding(self, masses, at):
        """The masses that stand over the point."""
        out = []
        for o, g in masses:
            box = g.GetBoundingBox(True)
            if box.Min.X / self.us <= at[0] <= box.Max.X / self.us and box.Min.Y / self.us <= at[1] <= box.Max.Y / self.us:
                low, high = box.Min.Z / self.us, box.Max.Z / self.us
                if any(sum(shapes.inside(at, r) for r in self.section(g, low + (high - low) * k)) % 2 for k in (0.03, 0.4)):
                    out.append((o, g))
        return out

    def ground(self, layer):
        """Two functions that give the terrain's height or None: (edge, x, d) before a wall, and (p) at a plan point."""
        meshes = [o.Geometry for o in self.doc.Objects if self.path(o) == layer and isinstance(o.Geometry, self.G.Mesh)]
        ray = self.G.Intersect.Intersection.MeshRay

        def at(p):
            for m in meshes:
                top = m.GetBoundingBox(True).Max.Z + self.us
                for off in (0.0, 1e-4):                  # a ray exactly through an edge of the mesh can miss
                    start = self.G.Point3d((p[0] + off) * self.us, (p[1] + 0.7 * off) * self.us, top)
                    t = ray(m, self.G.Ray3d(start, self.G.Vector3d(0, 0, -1)))
                    if t >= 0.0:
                        return (top - t) / self.us
            return None
        return lambda edge, x=None, d=-0.5: at(edge.at(edge.w / 2.0 if x is None else x, d)), at

    # --- writing
    def array(self, kind, things):
        """A .NET array: Rhino's methods do not take a Python list."""
        return self.System.Array[kind](list(things))

    def brep(self, solid):
        """A closed solid from a pair of loop lists (shapes.py), or None."""
        a, b = ([[self.G.Point3d(*(v * self.us for v in p)) for p in loop] for loop in side] for side in solid)
        faces = []
        for side in (a, b):
            curves = [self.G.PolylineCurve(self.array(self.G.Point3d, loop + loop[:1])) for loop in side]
            cap = self.G.Brep.CreatePlanarBreps(self.array(self.G.Curve, curves), self.tol)
            if not cap or len(cap) != 1:
                return None
            faces.append(cap[0])
        for p, q in zip(a, b):
            for i in range(len(p)):
                j = (i + 1) % len(p)
                f = self.G.Brep.CreateFromCornerPoints(p[i], p[j], q[j], q[i], self.tol)
                if f is None:
                    return None
                faces.append(f)
        made = self.G.Brep.JoinBreps(self.array(self.G.Brep, faces), self.tol * 2)
        if not made or len(made) != 1 or not made[0].IsSolid:
            return None
        if made[0].SolidOrientation == self.G.BrepSolidOrientation.Inward:
            made[0].Flip()
        return made[0]

    def rounded(self, rings):
        """A closed mesh from loops one over the other, or None."""
        m, n = self.G.Mesh(), len(rings[0])
        for p in [p for r in rings for p in r] + [tuple(sum(c) / n for c in zip(*r)) for r in (rings[0], rings[-1])]:
            m.Vertices.Add(*(v * self.us for v in p))
        for k in range(len(rings) - 1):
            for i in range(n):
                a, b = k * n + i, k * n + (i + 1) % n
                m.Faces.AddFace(a, b, b + n)
                m.Faces.AddFace(a, b + n, a + n)
        low, top = len(rings) * n, (len(rings) - 1) * n
        for i in range(n):
            m.Faces.AddFace(low, (i + 1) % n, i)
            m.Faces.AddFace(low + 1, top + i, top + (i + 1) % n)
        m.Normals.ComputeNormals()
        m.Compact()
        if not m.IsClosed or not m.IsValid:
            return None
        if m.SolidOrientation() < 0:
            m.Flip(True, True, True)
        return m

    def layer(self, full, colour=(200, 200, 200), visible=True):
        parent, index = None, -1
        names = full.split("::")
        for k, name in enumerate(names):
            index = self.doc.Layers.FindByFullPath("::".join(names[:k + 1]), -1)
            if index < 0:
                lay = self.R.DocObjects.Layer()
                lay.Name = name
                lay.Color = self.System.Drawing.Color.FromArgb(*colour)
                if parent is not None:
                    lay.ParentLayerId = parent
                lay.IsVisible = visible or k < len(names) - 1
                index = self.doc.Layers.Add(lay)
            parent = self.doc.Layers[index].Id
        return index

    def add(self, g, part):
        at = self.R.DocObjects.ObjectAttributes()
        at.LayerIndex = self.layer(TOP + part["layer"])
        at.Name = part["name"]
        rgb = [int(part["colour"][i:i + 2], 16) for i in (1, 3, 5)]
        at.ObjectColor = self.System.Drawing.Color.FromArgb(*rgb)
        at.ColorSource = self.R.DocObjects.ObjectColorSource.ColorFromObject
        for key in ("colour", "building", "edge", "kind", "source", "read", "guessed", "picture"):
            if part.get(key):
                at.SetUserString(key, part[key])
        return self.doc.Objects.Add(g, at)

    def upper(self, g, z):
        """The part of a mass over the height z, closed."""
        if isinstance(g, self.G.Mesh):
            g = self.G.Brep.CreateFromMesh(g, True)
        plane = self.G.Plane(self.G.Point3d(0, 0, z * self.us), self.G.Vector3d(0, 0, -1))
        got = g.Trim(plane, self.tol)
        if not got:                                      # nothing under it to cut away
            return g.DuplicateBrep()
        joined = self.G.Brep.JoinBreps(got, self.tol * 2)
        capped = joined[0].CapPlanarHoles(self.tol * 2)
        return capped or joined[0]


def svg(buildings):
    """The plan with every wall's number at its outside, for finding the wall a photograph shows."""
    pts = [p for b in buildings for k in b["blocks"] for r in k["_loops"] for p in r]
    x0, y0 = min(p[0] for p in pts) - 4, min(p[1] for p in pts) - 4
    x1, y1 = max(p[0] for p in pts) + 4, max(p[1] for p in pts) + 4
    out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %.2f %.2f" font-family="sans-serif"><rect width="100%%" '
           'height="100%%" fill="#fff"/>' % (x1 - x0, y1 - y0)]
    for b in buildings:
        for k in b["blocks"]:
            d = " ".join("M" + " L".join("%.2f %.2f" % (x - x0, y1 - y) for x, y in r) + " Z" for r in k["_loops"])
            out.append('<path d="%s" fill="#ddd" fill-opacity=".5" fill-rule="evenodd" stroke="#000" stroke-width=".08"/>' % d)
            for e in k["_edges"]:
                x, y = e.at(e.w / 2.0, -0.7 if k["block"] == 1 else 0.7)
                out.append('<text x="%.2f" y="%.2f" font-size=".8" text-anchor="middle">%s</text>' % (x - x0, y1 - y + .3, e.id))
        out.append('<text x="%.2f" y="%.2f" font-size="1.6" font-weight="bold" text-anchor="middle">%s</text>'
                   % (b["at"][0] - x0, y1 - b["at"][1], b["mass"]))
    return "\n".join(out + ["</svg>", ""])


def list_masses(model, a):
    masses, (z, _) = model.masses(a.masses), model.ground(a.terrain)
    buildings, seen, odd = [], set(), []
    for o, g in masses:
        box = g.GetBoundingBox(True)
        mid = ((box.Min.X + box.Max.X) / 2 / model.us, (box.Min.Y + box.Max.Y) / 2 / model.us)
        if str(o.Id) in seen or (a.around and shapes.math.dist(mid, a.around[:2]) > a.around[2]):
            continue
        own = model.blocks(g)
        if not own:
            odd.append(str(o.Id))
            continue
        at = shapes.inner_point(max((b["loops"][0] for b in own), key=shapes.area))
        members = model.holding(masses, at)
        seen |= {str(m.Id) for m, _ in members} | {str(o.Id)}
        blocks = model.building(members)
        row = dict(mass=len(buildings) + 1, at=[round(v, 2) for v in at], name=o.Attributes.Name or "", layer=model.path(o),
                   objects=len(members), blocks=[])
        for b in blocks:
            row["blocks"].append(dict(
                block=b["block"], z0=round(b["z0"], 2), z1=round(b["z1"], 2), top="sloped, kept as it is" if b["kept"] else "flat",
                walls=[dict(edge=e.id, width_m=round(e.w, 2), faces_deg=round(e.bearing), street_z=None if z(e) is None else round(z(e), 2),
                            middle=[round(v, 2) for v in e.at(e.w / 2.0)]) for e in b["edges"]], _loops=b["loops"], _edges=b["edges"]))
        buildings.append(row)
    if not buildings:
        raise readings.Wrong("no mass was found: closed solids taller than 2 m on visible layers, not in blocks. Name their layer "
                             "with --masses")
    with open(os.path.join(a.out, "masses.svg"), "w", encoding="utf-8") as f:
        f.write(svg(buildings))
    for b in buildings:
        for k in b["blocks"]:
            del k["_loops"], k["_edges"]
    with open(os.path.join(a.out, "masses.json"), "w", encoding="utf-8") as f:
        json.dump(dict(units="metres, the model's own frame", masses=buildings, not_read=odd), f, ensure_ascii=False, indent=1)
    for b in buildings:
        print("%3d  at %s  %s  %d block(s), %d wall(s), %.1f m" % (b["mass"], b["at"], b["name"] or b["layer"], len(b["blocks"]),
              sum(len(k["walls"]) for k in b["blocks"]), b["blocks"][-1]["z1"] - b["blocks"][0]["z0"]))
    print("masses.json and masses.svg in %s%s" % (a.out, "; %d mass(es) could not be read" % len(odd) if odd else ""))
    return 0


def build(model, a):
    target = os.path.join(a.out, a.name + ".3dm")
    if os.path.exists(target) and not a.force:
        raise readings.Wrong("%s is there already; --force replaces it, --name writes another" % target)
    if os.path.exists(target) and os.path.samefile(target, a.model):
        raise readings.Wrong("the result would replace the model it is made from: give another --name")
    photos = readings.check_photos(readings.load(a.photos))
    files = sorted(glob.glob(os.path.join(a.fronts, "*.json"))) if a.fronts else []
    if a.fronts and not files:
        raise readings.Wrong("no .json in %s" % a.fronts)
    masses, (z, under) = model.masses(a.masses), model.ground(a.terrain)
    stood = {}
    parts, notes, replaced, names, kept, per, papers = [], [], {}, {}, [], {}, []
    for f in files:                                      # everything is worked out before the copy is changed
        reading = readings.load(f)
        name, at = reading.get("building"), reading.get("at")
        if not name or name in names or name == STREET:
            raise readings.Wrong("%s: building needs a name of its own" % f)
        if not (isinstance(at, list) and len(at) == 2):
            raise readings.Wrong("%s: at is a point [x, y] inside the mass, as masses.json gives it" % f)
        members = model.holding(masses, at)
        if not members:
            raise readings.Wrong("%s: no mass stands at %s" % (name, at))
        for o, _ in members:
            if str(o.Id) in replaced:
                raise readings.Wrong("%s and %s stand at the same mass" % (name, replaced[str(o.Id)]))
            replaced[str(o.Id)] = name
        stood[name] = blocks = model.building(members)
        made, said, per[name], paper = readings.parts_of(reading, blocks, photos, z)
        for b in blocks:
            if b["kept"]:
                kept.append((model.upper(members[b["mass"]][1], b["z0"]), dict(
                    layer="roof", name="roof of the mass", colour=readings.ROOF["colour"], building=name, edge="", source="model",
                    read="", guessed="colour")))
        parts, notes, papers = parts + made, notes + said, papers + paper
        names[name] = [o for o, _ in members]

    if a.street:
        def foot(p):
            """The terrain; without one the bottom of the nearest building of this build."""
            near = [(min(shapes.to_line(p, e.p, e.q) for e in b[0]["edges"]), b[0]["z0"]) for b in stood.values()]
            got = under(p)
            return got if got is not None or not near else min(near)[1]

        made, said, per[STREET] = street.parts_of(readings.load(a.street), stood, photos, foot, lambda p: bool(model.holding(masses, p)))
        parts, notes = parts + [dict(p, building=STREET) for p in made], notes + said

    folder, walls = os.path.join(a.out, a.name + "-walls"), []
    if papers:
        walls, said = plates.write([dict(p, layer=TOP + p["layer"]) for p in papers], a.photos, folder, a.name + ".3dm")
        notes += said
    elif os.path.exists(os.path.join(folder, "walls.json")):
        os.remove(os.path.join(folder, "walls.json"))    # of an earlier build: no front names a picture now

    failed, checks = [], []

    def check(label, ok, detail=""):
        checks.append(dict(label=label, ok=bool(ok), detail=str(detail)))
        print("   %s  %s  %s" % ("OK  " if ok else "FAIL", label, detail))

    tally, bad, groups = {}, [], {}
    for part in parts:
        g = model.rounded(part["rings"]) if "rings" in part else model.brep(part["solid"])
        if g is None:
            bad.append("%s %s %s" % (part["building"], part["edge"], part["name"]))
            continue
        made = model.add(g, part)
        if "group" in part:
            groups.setdefault(part["group"], []).append(made)
        kept_by = tally.setdefault(part["building"], {})
        kept_by[part["layer"]] = kept_by.get(part["layer"], 0) + 1
    for g, part in kept:
        model.add(g, part)
        if not g.IsSolid:
            notes.append("%s: the mass's own roof is not closed" % part["building"])
        tally[part["building"]]["roof"] = tally[part["building"]].get("roof", 0) + 1
    for name, ids in groups.items():                     # one click takes the whole thing
        model.doc.Groups.Add("street " + name, model.array(model.System.Guid, ids))
    hidden = model.layer(REPLACED, visible=False)
    moved = 0
    for objects in names.values():
        for o in objects:
            at = o.Attributes.Duplicate()
            at.LayerIndex = hidden
            moved += bool(model.doc.Objects.ModifyAttributes(o.Id, at, True))
    check("모든 부재가 닫힌 입체이다", not bad, "; ".join(bad[:5]) or "%d개" % len(parts))
    check("바꾼 매스를 숨긴 레이어로 옮겼다", moved == len(replaced), moved)
    check("모델 파일을 썼다", model.doc.Write3dmFile(target, model.R.FileIO.FileWriteOptions()) and os.path.exists(target))

    back = model.R.FileIO.File3dm.Read(target)
    layers = {lay.Index: lay.FullPath for lay in back.AllLayers}
    mine = [o for o in back.Objects if layers[o.Attributes.LayerIndex].startswith(TOP) and layers[o.Attributes.LayerIndex] != REPLACED]
    check("다시 읽어 보니 넣은 것이 모두 있다", len(mine) == len(parts) - len(bad) + len(kept), len(mine))
    check("모든 부재에 색과 출처가 있다", all(o.Attributes.GetUserString("colour") and o.Attributes.GetUserString("source")
                                  and (o.Attributes.GetUserString("read") or o.Attributes.GetUserString("guessed")) for o in mine))
    hide = [lay for lay in back.AllLayers if lay.FullPath == REPLACED]
    check("바꾼 매스의 레이어가 꺼져 있다", len(hide) == 1 and not hide[0].IsVisible)
    there = {layers[o.Attributes.LayerIndex] for o in mine}
    if papers:
        check("사진을 입힐 벽이 모델에 있다", all(w["layer"] in there for w in walls), "%d곳" % len(walls))
    back.Dispose()

    with open(os.path.join(a.out, a.name + "-materials.yaml"), "w", encoding="utf-8") as f:
        f.write(RULES)
    failed = [c["label"] for c in checks if not c["ok"]]
    record = dict(model=os.path.basename(a.model), rhino=str(model.R.RhinoApp.Version), buildings={
        k: dict(parts=tally[k], values_read=per[k][0], values_guessed=per[k][1]) for k in tally}, pictures=[w["id"] for w in walls], look_at=notes, checks=checks, failed=failed)
    with open(os.path.join(a.out, a.name + ".json"), "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=1)
    lines = ["모델     %s (원본 %s 은 그대로입니다)" % (os.path.basename(target), os.path.basename(a.model)), ""]
    if notes:
        lines += ["[먼저 볼 것]"] + ["  " + n for n in notes] + [""]
    lines += ["[건물]"] + ["  %s: 부재 %d개, 사진에서 읽은 값 %d개, 추정한 값 %d개" % (k, sum(tally[k].values()), *per[k]) for k in tally]
    if walls:
        lines += ["", "[벽에 입힌 사진]", "  %s (git에서 빠지는 폴더 %s-walls)" % (", ".join(w["id"] for w in walls), a.name)]
    lines += ["", "[확인]"] + ["  %s  %s  %s" % ("통과" if c["ok"] else "!! 실패", c["label"], c["detail"]) for c in checks]
    with open(os.path.join(a.out, a.name + ".txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    for n in notes:
        print("   look at: " + n)
    print("%s: %d building(s), %d thing(s) on the street, %d part(s)%s" % (target, len(names), len(groups), len(mine), "; FAILED" if failed else ""))
    return 1 if failed else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("list", "build"))
    ap.add_argument("model")
    ap.add_argument("--out", required=True)
    ap.add_argument("--masses", action="append")
    ap.add_argument("--terrain", default="site-to-rhino::terrain")
    ap.add_argument("--around", type=float, nargs=3, metavar=("X", "Y", "R"))
    ap.add_argument("--photos")
    ap.add_argument("--fronts")
    ap.add_argument("--street")
    ap.add_argument("--name", default="street")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--rhino-system", default=r"C:\Program Files\Rhino 8\System")
    a = ap.parse_args()
    if a.command == "build" and not (a.photos and (a.fronts or a.street)):
        ap.error("build needs --photos, and --fronts or --street")
    a.out = os.path.abspath(a.out)
    skill = os.path.dirname(HERE)
    if a.out == skill or a.out.startswith(skill + os.sep):
        ap.error("--out must lie outside the skill folder")
    os.makedirs(a.out, exist_ok=True)
    model, code = None, 2
    try:
        model = Model(a.model, a.rhino_system)
        code = (list_masses if a.command == "list" else build)(model, a)
    except readings.Wrong as e:
        print("stopped: %s" % e)
    except Exception:                                    # printed here, because the process ends by os._exit
        import traceback
        traceback.print_exc()
    if model and getattr(model, "doc", None):
        model.close()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)                                       # with Rhino loaded, Python's own shutdown can throw and lose the code


if __name__ == "__main__":
    main()
