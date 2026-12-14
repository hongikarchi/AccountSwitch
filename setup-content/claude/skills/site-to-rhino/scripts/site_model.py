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

--heights takes the buildings' heights from the building register (register.py), for the buildings that can be told
apart there with certainty; the others stay storeys times a storey height. It needs DATA_GO_KR_KEY (the command is run
through secret-store as above) and a cadastral map that holds the neighbours too: without --cadastral they are fetched
with the site's parcels. Buildings with a height from the register are darker, and `_높이출처` says which is which.
Where the register states a height far from the estimate but nothing proves that it means this building (a map older
than the building, a wrong storey count), the estimate stays, the building is orange, and `<name>.txt` lists it first.

--picture takes the institute's orthophoto of the site's 1:5,000 sheet, without coordinates, and lays it on the terrain in
the same run (ortho.py sheet, whose result goes to <out>/ortho; references/orthophoto.md first). Add --with pillow to the
command. --picture-check and --picture-shift are that command's --check and --shift: without them the picture can lie a
metre off, and the run says so. A picture placed before, or of another kind, goes in with --ortho.

--views draws the finished model from above and from an angle, without a window (views.py): <name>-top.png and
<name>-axo.png. Add --with numpy --with pillow to the command.

The model's CRS is the belt the map's data lies in (EPSG:5185 to 5188), the one drawings and the cadastral map of the
place use, not the topographic map's own UTM-K, whose areas come out up to 0.08 % smaller. --crs takes another. To match a
model made before, give its --crs with its --anchor.

What lands in --out is map data and stays out of git: the run says so when a repository does not ignore the folder.

An existing <name>.3dm is not replaced without --force: somebody may have worked in it.
Exit code 0: written and every check passed; the last line then says whether buildings are left to look at. 1: a check
failed (the files are there to look at). 2: nothing written.
"""
import argparse
import datetime
import json
import math
import os
import re
import struct
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)
import build                                             # noqa: E402
import ortho as ortho_tool                               # noqa: E402
import parcels                                           # noqa: E402
import register                                          # noqa: E402
import rhino_host                                        # noqa: E402
import views as views_tool                               # noqa: E402

COMP = os.path.join(ROOT, "components")
# The layers the model is made of. A whole download holds about a hundred; the others are not read.
PICK = ["B0010000", "A0010000", "A0020000", "F0010000", "F0020000"]
TOP = "site-to-rhino::"
COLOUR = {"site": (230, 60, 40), "site on ground": (230, 60, 40), "site building": (240, 180, 160),
          "building": (225, 225, 225), "canopy": (160, 200, 230), "road": (120, 120, 120)}
LOOK = (245, 150, 40)                                    # a building whose height is in doubt


class Stop(Exception):
    """Nothing was written; the message says why."""


def box_of(points):
    xs, ys = [p.X for p in points], [p.Y for p in points]
    return min(xs), min(ys), max(xs), max(ys)


def belt_of_map(folder):
    """The belt (5185 to 5188) the middle of the topographic map's data lies in. None: no .prj that says where."""
    for code in PICK:
        for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
            if code not in name.upper() or not name.lower().endswith(".shp"):
                continue
            try:
                with open(os.path.join(folder, name[:-4] + ".prj"), encoding="utf-8", errors="replace") as f:
                    said = {k.lower(): float(v) for k, v in re.findall(r'PARAMETER\["(\w+)",\s*([-\d.eE+]+)', f.read())}
                with open(os.path.join(folder, name), "rb") as f:
                    x0, y0, x1, y1 = struct.unpack_from("<4d", f.read(100), 36)
            except (OSError, struct.error):
                continue
            crs = [k for k, t in ortho_tool.TM.items() if abs(said.get("central_meridian", 0.0) - t["lon0"]) < 1e-9
                   and said.get("false_northing") == t["fn"] and x1 > x0]
            if crs:
                return parcels.belt_of(ortho_tool.to_lonlat(crs[0], (x0 + x1) / 2.0, (y0 + y1) / 2.0)[0])
    return None


def not_ignored(paths):
    """Those of the paths that a git repository would take in. [] outside a repository, or without git."""
    try:                                                 # -z and bytes: no line ends and no quoting of Korean paths
        done = subprocess.run(["git", "-C", os.path.dirname(paths[0]), "check-ignore", "-z", "--stdin"],
                              input="\0".join(paths).encode("utf-8"), capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return []
    if done.returncode not in (0, 1):                    # 128: no repository
        return []
    hidden = set(done.stdout.decode("utf-8", "replace").split("\0"))
    return [p for p in paths if p not in hidden]


def item_of(text):
    """What names one item of the map in its attributes, before and after a component added to them."""
    d = json.loads(str(text))
    return d.get("_파일"), d.get("_fid")


def map_year(d):
    """The year of the map's data, read from 제작정보 (a letter, two digits of the year, a number). The specification
    does not explain the field; on the one real map seen it was the map's year. None: written another way."""
    m = re.fullmatch(r"[A-Z](\d\d)\d{6}", str(d.get("제작정보") or ""))
    return 2000 + int(m.group(1)) if m and 10 <= int(m.group(1)) <= datetime.date.today().year % 100 else None


def register_heights(S, us, cache, max_calls):
    """Look the site's and the surroundings' buildings up in the register.

    -> (buildings, what register.look_up found, the map's year). A building's key is item_of its attributes."""
    from_tree = [(g, a) for p in S["ctx"].Paths for g, a in zip(S["ctx"].Branch(p), S["ctx_attr"].Branch(p))]
    buildings, seen, years = [], set(), set()
    items = [(g, str(a), True) for g, a in zip(S["bldg"], S["bldg_attr"])] + [(g, str(a), False) for g, a in from_tree]
    boxes = [(lot, box_of([p for _, ps, _ in lot.rings for p in ps])) for lot in S["lots"].values()
             if lot.pnu and lot.rings]
    site = [lot.pnu for lot, _ in S["hits"]]
    for g, text, own in items:
        d = json.loads(text)
        name, key = S["layer_of"](d), item_of(text)
        if "건물" not in name or "담장" in name or key in seen:
            continue
        seen.add(key)
        years.add(map_year(d))
        ps = S["pts_of"](g)
        x0, y0, x1, y1 = box_of(ps)
        near = [lot for lot, b in boxes if b[0] <= x1 and b[2] >= x0 and b[1] <= y1 and b[3] >= y0]
        cx, cy = S["centroid"](ps)
        pnus = [lot.pnu for lot in near if lot.holds(cx, cy)]      # the lot its centre is on
        if own:                                          # a site's building is registered under one of the site's lots
            pnus += site
        elif not pnus:                                   # its centre in a gap or a yard: the lots under its corners
            pnus = [lot.pnu for lot in near if any(lot.holds(p.X, p.Y) for p in ps)]
        road, main = str(d.get("도로명") or "").strip(), int(register.number(d.get("건물번호본번")))
        if len(road) == 7 and pnus:                      # the map leaves out the district's five digits
            road = pnus[0][:5] + road
        buildings.append(dict(
            key=key, pnus=list(dict.fromkeys(pnus)), area=S["ring_area"](ps) / us / us, at=[round(cx, 3), round(cy, 3)],
            floors=int(register.number(d.get("층수"))), names=[d.get("명칭"), d.get("주기")],
            road=(road, main, int(register.number(d.get("건물번호부번")))) if len(road) == 12 and main > 0 else None,
            wall_less=str(d.get("종류") or "").startswith("BDK005")))
    found = register.look_up(buildings, [lot.pnu for lot, _ in boxes], cache, max_calls)
    return buildings, found, max(years - {None}, default=None)


def tally(buildings, found):
    """The counts of the record. Wall-less buildings are apart: hardly any of them is in the register."""
    def count(some):
        why = {}
        for b in some:
            if b["key"] in found.why:
                why[found.why[b["key"]]] = why.get(found.why[b["key"]], 0) + 1
        n = sum(b["key"] in found.rows for b in some)
        return dict(buildings=len(some), register=n, estimated=len(some) - n, why_estimated=why)

    how = {}
    for way in found.how.values():
        how[way] = how.get(way, 0) + 1
    return dict(count(buildings), calls=found.calls, lots_not_asked=found.missed, found_by=how,
                walls=count([b for b in buildings if not b["wall_less"]]),
                wall_less=count([b for b in buildings if b["wall_less"]]))


def tally_text(r):
    out = ["", "[건물 높이]"]
    for label, c in (("벽 있는 건물", r["walls"]), ("무벽건물(주차 지붕, 필로티 등)", r["wall_less"])):
        out.append("%s %d동 가운데 %d동은 건축물대장의 높이, %d동은 층수로 추정한 높이입니다."
                   % (label, c["buildings"], c["register"], c["estimated"]))
        out += ["  추정한 까닭: %s  %d동" % kv for kv in sorted(c["why_estimated"].items())]
    out.append("대장을 찾은 방법: " + (", ".join("%s %d동" % kv for kv in sorted(r["found_by"].items())) or "없음"))
    if r["lots_not_asked"]:
        out.append("호출 한도(--max-calls) 때문에 부속지번을 묻지 못한 대표 지번이 %d곳 있습니다." % r["lots_not_asked"])
    return out


def look_text(look, year):
    """The part of <name>.txt that comes first: buildings whose height is in doubt."""
    if not look:
        return []
    out = ["[먼저 볼 것]  높이가 크게 틀렸을 수 있는 건물 %d동 (모델에서 주황색)" % len(look),
           "  대장에 다른 높이가 있지만, 그 대장이 이 건물의 것인지 확실하지 않아 쓰지 않고 추정값으로 두었습니다."]
    for d in look:
        day = d["approved"]
        out.append("  모델 %.1f m (지도 %d층)  /  대장 %.1f m (%d층, 사용승인 %s)%s   모델 좌표 %s" % (
            d["model_m"], d["map_storeys"], d["register_m"], d["register_storeys"],
            "%s-%s-%s" % (day[:4], day[4:6], day[6:]) if len(day) == 8 else "모름",
            "  지도(%d년 자료로 보임)보다 새 건물" % year if d["newer_than_map"] else "",
            ", ".join("%g" % v for v in d["at"])))
    return out + [""]


def place_picture(picture, epsg, anchor, extent, out, points, shift, credit):
    """ortho.py sheet with this run's CRS, anchor and extent. -> (path of ortho.json, what it says of the placing)"""
    argv = ["sheet", picture, "--model-crs", epsg, "--out", out, "--credit", credit, "--anchor"] + [repr(v) for v in anchor]
    argv += ["--extent"] + [repr(float(v)) for v in extent] + ["--check=" + c for c in points or []]
    meta = ortho_tool.cmd_sheet(ortho_tool.parser().parse_args(argv + (["--shift"] if shift else [])))
    return os.path.join(out, "ortho.json"), meta["sheet"]


def picture_text(p):
    """-> (lines of the report, whether somebody has to look)."""
    if "check_errors_m" not in p:
        return ["[정사영상]", "!! 도엽 번호만으로 놓았고 지도와 맞는지 확인하지 않았습니다. 1 m쯤 어긋날 수 있습니다.",
                "   사진과 모델에서 같은 바닥의 점을 두 개 이상 골라 --picture-check 로 넣고 다시 돌리세요."], True
    left = max(p["errors_after_shift_m" if p["shifted"] else "check_errors_m"])
    far = left > ortho_tool.SHIFT_WARN_M
    out = ["[정사영상]", "%s확인점 %d개에서 최대 %.2f m 어긋납니다." % ("!! " if far else "", len(p["check_errors_m"]), left)]
    east, north = p["common_shift_m"]
    if p["shifted"]:
        out.append("   도엽 번호로 놓은 뒤 확인점에 맞춰 동쪽 %+.2f m, 북쪽 %+.2f m 옮겼습니다." % (east, north))
    elif far:
        out.append("   공통 어긋남은 동쪽 %+.2f m, 북쪽 %+.2f m 입니다. 점이 두 개 이상이면 --picture-shift 로 옮깁니다."
                   % (east, north))
    return out, far


class Ground:
    """Heights of the terrain mesh, in document units."""

    def __init__(self, host, mesh):
        from Rhino.Geometry.Intersect import Intersection
        self.rg, self.ray, self.mesh = host.Rhino.Geometry, Intersection.MeshRay, mesh
        self.box = mesh.GetBoundingBox(True)
        self.top = self.box.Max.Z + 1.0

    def z(self, x, y):
        down = self.rg.Vector3d(0.0, 0.0, -1.0)
        for off in (0.0, 1e-6, -1e-6):                   # a ray exactly through a vertex or an edge can miss
            d = off * (self.box.Max.X - self.box.Min.X)
            t = self.ray(self.mesh, self.rg.Ray3d(self.rg.Point3d(x + d, y + 0.7 * d, self.top), down))
            if t >= 0.0:
                return self.top - t
        return None                                      # off the terrain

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
         anchor=None, flat=False, ortho=None, rules=None, floor_h=None, force=False, heights=False, max_calls=100,
         picture=None, picture_check=None, picture_shift=False, picture_credit="", views=False):
    """-> the record, which is also <out>/<name>.json."""
    out = os.path.abspath(out)
    if out == ROOT or out.startswith(ROOT + os.sep):
        raise Stop("--out must lie outside the skill folder")
    model = os.path.join(out, name + ".3dm")
    if os.path.exists(model) and not force:
        raise Stop("%s is there already; --force replaces it, --name writes another" % model)
    if picture and ortho:
        raise Stop("--picture places a picture, --ortho takes one that is placed: give one of them")
    if anchor and not crs and not ortho:
        raise Stop("--anchor needs --crs: the CRS of the model it was taken from (in that model's document text, or its .json)")
    if picture and not os.path.exists(picture):
        raise Stop("no such picture: %s" % picture)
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

    if crs:
        why = "지정한 좌표계"
    elif ortho:
        with open(ortho, encoding="utf-8") as f:
            crs, why = json.load(f)["model"]["crs"], "정사영상(ortho.json)과 같은 좌표계"
    else:
        crs = belt_of_map(topo)
        why = "지도 자료가 놓인 원점의 좌표계" if crs else "지형도의 좌표계 그대로"
    importer = build.build(os.path.join(out, "built"))[0]
    A = host.run(importer, folder=topo, pick=PICK, crs=crs, anchor=anchor)
    if not cadastral:
        got = parcels.fetch(queries, os.path.join(out, "parcels"), crs=A["epsg"], around=around if heights else 0.0)
        cadastral, queries = os.path.join(out, "parcels"), got["pnus"]
    B = host.run(importer, folder=cadastral, crs=A["epsg"], anchor=A["origin"])
    S = host.run(os.path.join(COMP, "2_site.py"), parcel=B["geo"], parcel_attr=B["attr"], topo=A["geo"],
                 topo_attr=A["attr"], query=list(queries), radius=around)
    text += ["[좌표계]", "EPSG:%s  (%s)" % (A["epsg"], why), "면적과 거리는 이 좌표계의 평면에서 잰 값입니다. 다른 좌표계(특히 "
             "EPSG:5179)로 만든 모델과는 최대 0.1 %쯤 다를 수 있습니다.", ""]
    text += ["[지도]", A["info"], "", "[지적도]", B["info"], "", "[대지]", S["report"]]
    if not len(S["site"]):
        raise Stop("no parcel was found:\n" + S["report"])
    if S["wide"]:
        raise Stop("a search term matches several parcels, so the site is not certain:\n" + S["report"])
    if S["missing"]:
        raise Stop("no parcel for: %s" % ", ".join(S["missing"]))

    ctx_attr, own_attr = S["ctx_attr"], list(S["bldg_attr"])
    look, year = [], None
    if heights:
        buildings, found, year = register_heights(S, us, os.path.join(out, "register.json"), max_calls)
        known = {k: register.stated(row) for k, row in found.rows.items()}

        def told(a):
            h = known.get(item_of(a))
            return json.dumps(dict(json.loads(str(a)), _대장높이=h), ensure_ascii=False) if h else str(a)

        own_attr = [told(a) for a in own_attr]
        ctx_attr = host.DataTree[object]()
        for p in S["ctx_attr"].Paths:
            for a in S["ctx_attr"].Branch(p):
                ctx_attr.Add(told(a), p)
        r = record["heights"] = tally(buildings, found)
        text += tally_text(r)
        print("heights   %d of %d buildings with walls from the register (and %d of %d wall-less), %d calls"
              % (r["walls"]["register"], r["walls"]["buildings"], r["wall_less"]["register"],
                 r["wall_less"]["buildings"], r["calls"]))

    opts = dict(rules=rules, floor_h=floor_h)
    own = host.run(os.path.join(COMP, "3_mass.py"), bldg=host.tree(S["bldg"]), attr=host.tree(own_attr), **opts) \
        if len(S["bldg"]) else None
    ctx = host.run(os.path.join(COMP, "3_mass.py"), bldg=S["ctx"], attr=ctx_attr, **opts)
    ground_of = dict(topo=A["geo"], topo_attr=A["attr"], site=S["site"], radius=around, step=step, anchor=A["origin"],
                     crs=A["epsg"])
    unsure = False
    if picture:                                          # the picture needs the terrain's extent, the terrain the picture
        extent = host.run(os.path.join(COMP, "4_terrain.py"), **ground_of)["extent"]
        if not len(extent):
            raise Stop("no terrain to lay the picture on: the map data has no contours and no spot heights")
        ortho, record["picture"] = place_picture(picture, A["epsg"], [float(t) for t in A["origin"]], extent,
                                                 os.path.join(out, "ortho"), picture_check, picture_shift, picture_credit)
        lines, unsure = picture_text(record["picture"])
        text += [""] + lines
    record["picture_to_check"] = unsure
    T = host.run(os.path.join(COMP, "4_terrain.py"), ortho=ortho, bake=True, **ground_of)
    if own:
        text += ["", "[대지 위 건물]", own["report"]]
    text += ["", "[주변 건물]", ctx["report"], "", "[지형]", T["report"]]

    if heights:
        stands = {item_of(a): json.loads(str(a))["_높이"] for m in (own, ctx) if m
                  for t in ("mass_attr", "canopy_attr") for a in host.items(m[t])}
        at = {b["key"]: b["at"] for b in buildings}
        look = register.to_look_at([b for b in buildings if b["key"] in stands], found.unused, stands, year)
        look = [dict(d, at=at[d["key"]]) for d in look]
    doubt = {d["key"]: d for d in look}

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
        seen = doubt.get((d.get("_파일"), d.get("_fid")))
        if seen:
            at.SetUserString("_대장에_있는_다른높이", "%.1f m, %d층, 사용승인 %s"
                             % (seen["register_m"], seen["register_storeys"], seen["approved"] or "모름"))
            at.ObjectColor = host.System.Drawing.Color.FromArgb(*LOOK)
            at.ColorSource = host.Rhino.DocObjects.ObjectColorSource.ColorFromObject
        if d.get("_높이출처") == "건축물대장":
            at.ObjectColor = host.System.Drawing.Color.FromArgb(*(int(0.7 * c) for c in COLOUR[layer]))
            at.ColorSource = host.Rhino.DocObjects.ObjectColorSource.ColorFromObject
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
                  look_at=[{k: v for k, v in d.items() if k != "key"} for d in look], map_year=year,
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
    if heights:
        def told_by(field, value=None):
            """The map's items that carry this note. One item can be several solids."""
            return len({(at.GetUserString("_파일"), at.GetUserString("_fid")) for at in (o.Attributes for o in back.Objects)
                        if at.GetUserString(field) and value in (None, at.GetUserString(field))})

        marked = told_by("_높이출처", "건축물대장")
        check("대장 높이를 쓴 건물이 모델에 표시되어 있다", marked == record["heights"]["register"],
              "%d동, 나머지 %d동은 추정" % (marked, record["heights"]["estimated"]))
        orange = told_by("_대장에_있는_다른높이")
        check("높이가 의심스러운 건물이 모델에 표시되어 있다", orange == len(doubt), "%d동" % orange)
    if record["map_fit_m"] is not None:
        check("지형도와 지적도가 맞는다 (건물이 대지 밖으로 %.1f m 안)" % S["FIT_M"],
              record["map_fit_m"] <= S["FIT_M"], "%.2f m" % record["map_fit_m"])

    record["views"] = []
    if views:
        legend = [(COLOUR["building"], "건물"), (COLOUR["canopy"], "무벽건물")]
        if heights:
            legend[0] = (COLOUR["building"], "건물, 높이 추정")
            legend += [(tuple(int(0.7 * v) for v in COLOUR["building"]), "높이가 건축물대장에서 온 건물")]
        legend += [(LOOK, "높이 확인 필요")] if look else []
        files = views_tool.draw(host, model, out, name, us, ortho, legend + [(views_tool.SITE, "대지")])
        record["views"] = [os.path.basename(f) for f in files]
        text = ["그림     %s" % ", ".join(record["views"]), ""] + text
    made = [model, os.path.join(out, name + ".json"), os.path.join(out, "parcels", "parcels.geojson"),
            os.path.join(out, "register.json"), os.path.join(out, "ortho", "ortho.json")]
    record["not_ignored"] = open_ = [os.path.relpath(p, out) for p in not_ignored(made)]
    if open_:
        text = ["[git]", "!! 이 폴더는 git에서 빠져 있지 않습니다: %s" % ", ".join(open_),
                "   필지, 대장, 좌표가 있는 사진이 저장소에 올라가지 않게 .gitignore 에 이 폴더를 적으세요.", ""] + text
    text = ["만든 때  %s    Rhino %s" % (record["made"], host.version), "모델     %s" % os.path.basename(model), ""] \
        + look_text(look, year) + text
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
    ap.add_argument("--crs", help="the model's CRS; left out, the belt the map lies in (5185 to 5188)")
    ap.add_argument("--anchor", type=float, nargs=2, metavar=("E", "N"), help="to match a model made before; with --crs")
    ap.add_argument("--flat", action="store_true", help="leave buildings and roads on Z = 0")
    ap.add_argument("--ortho", help="ortho.json of ortho.py, made for the same CRS and anchor")
    ap.add_argument("--picture", help="an orthophoto of one 1:5,000 sheet without coordinates, placed in this run")
    ap.add_argument("--picture-check", action="append", metavar="COL,ROW=X,Y",
                    help="a point picked in the picture and in the model (metres from the anchor); repeat it")
    ap.add_argument("--picture-shift", action="store_true", help="move the picture by what those points have in common")
    ap.add_argument("--picture-credit", default="", help="the source line to keep with the picture")
    ap.add_argument("--views", action="store_true", help="also two pictures of the model: from above, and from an angle")
    ap.add_argument("--rules", action="append", help="a storey height, such as BDS002=4.2; repeat it")
    ap.add_argument("--floor-h", type=float, help="storey height of uses without a code")
    ap.add_argument("--heights", action="store_true", help="heights from the building register where they are certain")
    ap.add_argument("--max-calls", type=int, default=100, help="most calls to the register in this run (default 100)")
    ap.add_argument("--force", action="store_true", help="replace <name>.3dm")
    ap.add_argument("--rhino-system", default=rhino_host.DEFAULT_RHINO, help="Rhino 8's System folder")
    a = vars(ap.parse_args(argv))
    if a["views"]:
        views_tool.need()
    if a["picture"]:
        ortho_tool._pil()                                # says how to run with Pillow, before Rhino is loaded
    host = rhino_host.Host(a.pop("rhino_system"))
    print("Rhino %s, no window" % host.version)
    try:
        r = make(host, a.pop("topo"), a.pop("query"), a.pop("out"), **a)
    except (Stop, parcels.Stop, register.Stop, ValueError) as e:
        print("site_model.py: nothing was written. %s" % e, file=sys.stderr)
        host.leave(2)
    print("\n" + ("FAILED %d: %s" % (len(r["failed"]), r["failed"]) if r["failed"] else "all checks passed"))
    if r["views"]:
        print("pictures  %s" % ", ".join(r["views"]))
    if r["look_at"]:
        print("LOOK AT %d buildings before the model is used: the register states another height, up to %.1f m against "
              "%.1f m in the model. They are listed first in the .txt and orange in the model."
              % (len(r["look_at"]), r["look_at"][0]["register_m"], r["look_at"][0]["model_m"]))
    if r["not_ignored"]:
        print("GIT does not ignore the output folder: add it to .gitignore before anything is committed. It holds parcels, "
              "register rows and coordinates (%s)." % ", ".join(r["not_ignored"]))
    if r["picture_to_check"]:
        print("LOOK AT the picture before the model is used: it is not known to lie within %.1f m of the map ([정사영상] in "
              "the .txt)." % ortho_tool.SHIFT_WARN_M)
    host.leave(1 if r["failed"] else 0)


if __name__ == "__main__":
    main()
