"""The site as a .3dm in one command: terrain, parcels, buildings and roads, with Rhino 8 and no window.

It runs the four components, unchanged, in the order of the playbook, seats the buildings on the terrain, writes the
model, reads it back and checks it. S = this folder, W a folder of the project:

    uv run --no-project --python 3.13 --with rhinoinside --with pythonnet python -X utf8 "S/site_model.py" \
        --topo "<topographic folder>" --cadastral "<cadastral folder>" --query "45-6" --query "45-7" --out "W/site"

--query    one for each parcel of the site: lot number, address, PNU or building name. A term that matches several
           parcels stops the run: nobody looks at the screen here to notice.
--cadastral  left out, the parcels come from V-World's data API (parcels.py), in the topographic map's CRS. Then
           --query is an address or a PNU, and the command is run through secret-store:
           node <secret-store>/scripts/secret.mjs run VWORLD_KEY VWORLD_DOMAIN -- uv run ... (as above)

Into --out (outside the skill folder):

    <name>.3dm       layers site-to-rhino:: site, site on ground, site building, building, canopy, road, terrain.
                     Each object carries its map attributes as user text; CRS and anchor are in the document's text
    <name>.txt       what each component reported, in Korean, for the person
    <name>.json      the same run as numbers: CRS, anchor, counts, every check

An existing <name>.3dm is not replaced without --force: somebody may have worked in it.
Exit code 0: written and every check passed. 1: a check failed (the files are there to look at). 2: nothing written.
"""
import argparse
import datetime
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)
import build                                             # noqa: E402
import parcels                                           # noqa: E402
import rhino_host                                        # noqa: E402

COMP = os.path.join(ROOT, "components")
# The layers the model is made of. A whole download holds about a hundred; the others are not read.
PICK = ["B0010000", "A0010000", "A0020000", "F0010000", "F0020000"]
TOP = "site-to-rhino::"
COLOUR = {"site": (230, 60, 40), "site on ground": (230, 60, 40), "site building": (240, 180, 160),
          "building": (225, 225, 225), "canopy": (160, 200, 230), "road": (120, 120, 120)}


class Stop(Exception):
    """Nothing was written; the message says why."""


class Ground:
    """Heights of the terrain mesh, in document units."""

    def __init__(self, host, mesh):
        from Rhino.Geometry.Intersect import Intersection
        self.rg, self.ray, self.mesh = host.Rhino.Geometry, Intersection.MeshRay, mesh
        self.box = mesh.GetBoundingBox(True)
        self.top = self.box.Max.Z + 1.0

    def z(self, x, y):
        down = self.rg.Vector3d(0.0, 0.0, -1.0)
        t = self.ray(self.mesh, self.rg.Ray3d(self.rg.Point3d(x, y, self.top), down))
        return self.top - t if t >= 0.0 else None        # None: off the terrain

    def drape(self, curve, step):
        """The curve laid on the ground, a point at least every step; what lies off the terrain is left out."""
        ok, pl = curve.TryGetPolyline()
        if not ok:
            return None
        out = self.rg.Polyline()
        for i in range(pl.Count):
            p, q = pl[i], pl[min(i + 1, pl.Count - 1)]
            n = max(1, int(math.ceil(p.DistanceTo(q) / step))) if i + 1 < pl.Count else 1
            for k in range(n):
                x, y = p.X + (q.X - p.X) * k / n, p.Y + (q.Y - p.Y) * k / n
                z = self.z(x, y)
                if z is not None:
                    out.Add(self.rg.Point3d(x, y, z))
        return self.rg.PolylineCurve(out) if out.Count > 1 else None

    def seat(self, brep):
        """Move a mass from Z = 0 up to the lowest ground under its footprint. -> that height, or None.

        A corner beyond the terrain's edge takes the height of the edge."""
        lo, hi, eps = self.box.Min, self.box.Max, 1e-6 * (self.box.Max.X - self.box.Min.X)
        zs = [self.z(min(max(v.Location.X, lo.X + eps), hi.X - eps), min(max(v.Location.Y, lo.Y + eps), hi.Y - eps))
              for v in brep.Vertices if abs(v.Location.Z) < 1e-6]
        zs = [z for z in zs if z is not None]
        if not zs:
            return None
        brep.Transform(self.rg.Transform.Translation(0.0, 0.0, min(zs)))
        return min(zs)


def make(host, topo, queries, out, name="site", cadastral=None, around=150.0, step=5.0, units="mm", crs=None,
         anchor=None, flat=False, ortho=None, rules=None, floor_h=None, force=False):
    """-> the record, which is also <out>/<name>.json."""
    out = os.path.abspath(out)
    if out == ROOT or out.startswith(ROOT + os.sep):
        raise Stop("--out must lie outside the skill folder")
    model = os.path.join(out, name + ".3dm")
    if os.path.exists(model) and not force:
        raise Stop("%s is there already; --force replaces it, --name writes another" % model)
    os.makedirs(out, exist_ok=True)
    us = rhino_host.UNITS[units][1]
    doc = host.new_document(units)
    del host.warnings[:]
    record = {"made": datetime.datetime.now().isoformat(timespec="seconds"), "rhino": host.version, "units": units,
              "query": list(queries), "checks": [], "failed": []}
    text = []

    def check(label, ok, detail=""):
        print("   %s  %s%s" % ("OK  " if ok else "FAIL", label, ("   %s" % detail) if detail != "" else ""))
        record["checks"].append({"label": label, "ok": bool(ok), "detail": str(detail)})
        if not ok:
            record["failed"].append(label)

    importer = build.build(os.path.join(out, "built"))[0]
    A = host.run(importer, folder=topo, pick=PICK, crs=crs, anchor=anchor)
    if not cadastral:
        got = parcels.fetch(queries, os.path.join(out, "parcels"), crs=A["epsg"])
        cadastral, queries = os.path.join(out, "parcels"), got["pnus"]
    B = host.run(importer, folder=cadastral, crs=A["epsg"], anchor=A["origin"])
    S = host.run(os.path.join(COMP, "2_site.py"), parcel=B["geo"], parcel_attr=B["attr"], topo=A["geo"],
                 topo_attr=A["attr"], query=list(queries), radius=around)
    text += ["[지도]", A["info"], "", "[지적도]", B["info"], "", "[대지]", S["report"]]
    if not len(S["site"]):
        raise Stop("no parcel was found:\n" + S["report"])
    if S["wide"]:
        raise Stop("a search term matches several parcels, so the site is not certain:\n" + S["report"])
    if S["missing"]:
        raise Stop("no parcel for: %s" % ", ".join(S["missing"]))

    opts = dict(rules=rules, floor_h=floor_h)
    own = host.run(os.path.join(COMP, "3_mass.py"), bldg=host.tree(S["bldg"]), attr=host.tree(S["bldg_attr"]), **opts) \
        if len(S["bldg"]) else None
    ctx = host.run(os.path.join(COMP, "3_mass.py"), bldg=S["ctx"], attr=S["ctx_attr"], **opts)
    T = host.run(os.path.join(COMP, "4_terrain.py"), topo=A["geo"], topo_attr=A["attr"], site=S["site"], radius=around,
                 step=step, ortho=ortho, anchor=A["origin"], crs=A["epsg"], bake=True)
    if own:
        text += ["", "[대지 위 건물]", own["report"]]
    text += ["", "[주변 건물]", ctx["report"], "", "[지형]", T["report"]]

    ground = Ground(host, T["mesh"]) if T["mesh"] is not None and not flat else None
    counts, off, lifts = {}, 0, []

    def add(layer, geometry, attr=None, **more):
        at = host.Rhino.DocObjects.ObjectAttributes()
        at.LayerIndex = host.layer(TOP + layer, COLOUR[layer])
        d = dict(json.loads(str(attr)) if attr else {}, **more)
        for k, v in d.items():
            if v not in ("", None):
                at.SetUserString(str(k), str(v))
        at.Name = str(d.get("명칭") or d.get("지번") or "")
        doc.Objects.Add(geometry, at)
        counts[layer] = counts.get(layer, 0) + 1

    for g, a in zip(S["site"], S["site_attr"]):
        add("site", g, a)
        draped = ground.drape(g, step * us) if ground else None
        if draped:
            add("site on ground", draped, a)
    for g, a in zip(S["road"], S["road_attr"]):
        add("road", (ground.drape(g, step * us) if ground else None) or g, a)
    for M, layer in ((own, "site building"), (ctx, "building")):
        if M is None:
            continue
        for trees, where in ((("mass", "mass_attr"), layer), (("canopy", "canopy_attr"), "canopy")):
            for brep, a in zip(host.items(M[trees[0]]), host.items(M[trees[1]])):
                z = ground.seat(brep) if ground else None
                if z is None:
                    off += 1
                    add(where, brep, a)
                else:
                    lifts.append(z / us)
                    add(where, brep, a, _ground_m=round(z / us, 2))
    if T["mesh"] is not None:
        counts["terrain"] = 1
    for k, v in (("crs", "EPSG:" + A["epsg"]), ("anchor", "%r %r" % tuple(float(t) for t in A["origin"])),
                 ("units", units)):
        doc.Strings.SetString("site-to-rhino", k, v)

    record.update(crs=A["epsg"], anchor=[float(t) for t in A["origin"]], counts=counts,
                  pnu=[lot.pnu for lot, _ in S["hits"]],
                  site_area_m2=round(sum(lot.area() for lot, _ in S["hits"]), 2),
                  map_fit_m=round(S["over"], 3) if S["b_rows"] else None, map_fit_limit_m=S["FIT_M"],
                  not_lifted=list(own["bad"] if own else []) + list(ctx["bad"]),
                  seated=len(lifts), on_zero=off, terrain_extent_m=[float(v) for v in T["extent"]],
                  warnings=list(host.warnings))

    print("\n[checks]")
    check("모델 파일을 썼다", doc.Write3dmFile(model, host.Rhino.FileIO.FileWriteOptions())
          and os.path.exists(model))
    doc.Dispose()
    back = host.Rhino.FileIO.File3dm.Read(model)
    layers = {lay.Index: lay.FullPath for lay in back.AllLayers}
    found, solid, low, high = {}, True, [], []
    for o in back.Objects:
        layer = layers[o.Attributes.LayerIndex].replace(TOP, "")
        found[layer] = found.get(layer, 0) + 1
        if layer in ("site building", "building", "canopy"):
            g = o.Geometry
            if isinstance(g, host.Rhino.Geometry.Extrusion):
                g = g.ToBrep()
            box = g.GetBoundingBox(True)
            solid = solid and g.IsSolid
            low.append(box.Min.Z / us)
            high.append((box.Max.Z - box.Min.Z) / us)
    check("다시 읽어 보니 넣은 것이 모두 있다", found == counts, found)
    check("필지의 면적이 있다", record["site_area_m2"] > 0, "%.1f m2" % record["site_area_m2"])
    check("지형이 있다", counts.get("terrain") == 1, "Z %.1f ~ %.1f m" % (min(T["zs"]), max(T["zs"])) if
          counts.get("terrain") else "지도 자료에 등고선(F0010000)과 표고점(F0020000)이 있는지 확인하세요")
    check("건물이 있다", bool(high), len(high))
    if high:
        check("모든 건물이 닫힌 입체이고 위로 솟았다", solid and min(high) > 1.0,
              "높이 %.1f ~ %.1f m" % (min(high), max(high)))
        want = sorted(round(z, 3) for z in lifts + [0.0] * off)
        check("모든 건물이 놓은 높이에 서 있다", want == sorted(round(abs(z), 3) for z in low),
              "지형 위 %d동, Z = 0 에 %d동" % (len(lifts), off))
    if ground:
        check("지형에 앉히지 못한 건물이 없다", off == 0, off)
    check("매스로 올리지 못한 건물이 없다", not record["not_lifted"], record["not_lifted"][:3])
    if record["map_fit_m"] is not None:
        check("지형도와 지적도가 맞는다 (건물이 대지 밖으로 %.1f m 안)" % S["FIT_M"],
              record["map_fit_m"] <= S["FIT_M"], "%.2f m" % record["map_fit_m"])

    text = ["만든 때  %s    Rhino %s" % (record["made"], host.version), "모델     %s" % os.path.basename(model), ""] + text
    text += ["", "[확인]"] + ["  %s  %s  %s" % ("통과" if c["ok"] else "!! 실패", c["label"], c["detail"])
                            for c in record["checks"]]
    with open(os.path.join(out, name + ".txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(text) + "\n")
    with open(os.path.join(out, name + ".json"), "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=1)
    return record


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--topo", required=True, help="folder of the continuous digital topographic map (.shp files)")
    ap.add_argument("--cadastral", help="folder of the cadastral map; left out, the parcels come from V-World's API")
    ap.add_argument("--query", action="append", required=True, help="a parcel of the site; repeat it")
    ap.add_argument("--out", required=True, help="a folder of the project")
    ap.add_argument("--name", default="site", help="file name without its ending (default: site)")
    ap.add_argument("--around", type=float, default=150.0, help="metres around the site (default 150)")
    ap.add_argument("--step", type=float, default=5.0, help="metres between points along a contour (default 5)")
    ap.add_argument("--units", choices=sorted(rhino_host.UNITS), default="mm", help="the model's unit (default mm)")
    ap.add_argument("--crs", help="the model's CRS; left out, the topographic map's own")
    ap.add_argument("--anchor", type=float, nargs=2, metavar=("E", "N"), help="to match a model made before")
    ap.add_argument("--flat", action="store_true", help="leave buildings and roads on Z = 0")
    ap.add_argument("--ortho", help="ortho.json of ortho.py, made for the same CRS and anchor")
    ap.add_argument("--rules", action="append", help="a storey height, such as BDS002=4.2; repeat it")
    ap.add_argument("--floor-h", type=float, help="storey height of uses without a code")
    ap.add_argument("--force", action="store_true", help="replace <name>.3dm")
    ap.add_argument("--rhino-system", default=rhino_host.DEFAULT_RHINO, help="Rhino 8's System folder")
    a = vars(ap.parse_args(argv))
    host = rhino_host.Host(a.pop("rhino_system"))
    print("Rhino %s, no window" % host.version)
    try:
        r = make(host, a.pop("topo"), a.pop("query"), a.pop("out"), **a)
    except (Stop, parcels.Stop, ValueError) as e:
        print("site_model.py: nothing was written. %s" % e, file=sys.stderr)
        host.leave(2)
    print("\n" + ("FAILED %d: %s" % (len(r["failed"]), r["failed"]) if r["failed"] else "all passed"))
    host.leave(1 if r["failed"] else 0)


if __name__ == "__main__":
    main()
