# =============================================================================
# Parcel search -- finds the site by lot number, PNU or building name
#
#   parcel/parcel_attr  <- geo/attr of the cadastral map's importer
#   topo/topo_attr      <- geo/attr of the topographic map's importer
#   (Both importers must share CRS and anchor: wire origin and epsg across.)
#
#   query examples:  45-6  /  새말동2가 45-6  /  9999010100100450006  /  한빛빌딩
#                    Several queries are all searched, and their parcels together are ONE site.
#                    When one query alone matches several parcels, all are sent out and the
#                    report asks for a narrower one.
#
#   site  = the parcels' boundaries (one curve per ring; a hole carries _hole in its attributes),
#   bldg  = the buildings whose centre lies in any of the parcels,  road = roads within radius,
#   ctx   = the other features within radius (one branch per layer),  plane = at the centre
# =============================================================================
import json, math, re

import Rhino
import Rhino.Geometry as rg
import scriptcontext as sc
import Grasshopper as gh
from Grasshopper import DataTree
from Grasshopper.Kernel.Data import GH_Path


def warn(msg):
    ghenv.Component.AddRuntimeMessage(
        gh.Kernel.GH_RuntimeMessageLevel.Warning, msg)


def flatten(geo_tree, attr_tree):
    """List of (curve, attr dict). geo and attr must be aligned 1:1."""
    out = []
    if geo_tree is None:
        return out
    for path in geo_tree.Paths:
        gs = list(geo_tree.Branch(path))
        as_ = list(attr_tree.Branch(path)) if (
            attr_tree is not None and path in list(attr_tree.Paths)) else []
        for i, g in enumerate(gs):
            d = {}
            if i < len(as_):
                try:
                    d = json.loads(str(as_[i]))
                except Exception:
                    d = {}
            out.append((g, d))
    return out


def layer_of(d):
    return str(d.get("_레이어") or d.get("_layer") or "?")


def pts_of(g):
    """Curve or point -> list of Point3d (a closed curve ends where it starts)."""
    if isinstance(g, rg.Point3d):
        return [g]
    if isinstance(g, rg.Curve):
        ok, pl = g.TryGetPolyline()
        if ok and pl is not None:
            return [pl[i] for i in range(pl.Count)]
        n = 64                                   # not a polyline: approximate by even division
        return [g.PointAt(g.Domain.ParameterAt(i / float(n))) for i in range(n + 1)]
    return []


JIBUN_RE = re.compile(r"(산)?\s*(\d+)(?:\s*-\s*(\d+))?")


def jibun_key(s, last=False):
    """'45-6대' -> ('', 45, 6).  '산' in front marks a forest-register lot.
          last=True is for a query: the LAST lot pattern is taken, so that the '2가' of
          '새말동2가 45-6' is not read as the lot number."""
    ms = list(JIBUN_RE.finditer(str(s or "")))
    if not ms:
        return None
    m = ms[-1] if last else ms[0]
    return (m.group(1) or "", int(m.group(2)), int(m.group(3) or 0))


def ring_area(ps):
    s = 0.0
    for i in range(len(ps) - 1):
        s += ps[i].X * ps[i + 1].Y - ps[i + 1].X * ps[i].Y
    return abs(s) / 2.0


def centroid(ps):
    n = len(ps) - 1 if (len(ps) > 1 and ps[0].DistanceTo(ps[-1]) < tolU) else len(ps)
    n = max(1, n)
    return (sum(p.X for p in ps[:n]) / n, sum(p.Y for p in ps[:n]) / n)


def inside(x, y, ring):
    c = False
    for i in range(len(ring) - 1):
        x1, y1, x2, y2 = ring[i].X, ring[i].Y, ring[i + 1].X, ring[i + 1].Y
        if (y1 > y) != (y2 > y):
            if x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
                c = not c
    return c


def seg_dist(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    L2 = dx * dx + dy * dy
    t = 0.0 if L2 == 0.0 else max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / L2))
    return math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))


def _v2s(ps_v, ps_s):
    """Shortest distance from the vertices of ps_v to the segments of ps_s."""
    if len(ps_s) < 2:
        return min(math.hypot(q.X - ps_s[0].X, q.Y - ps_s[0].Y) for q in ps_v)
    return min(seg_dist(q.X, q.Y, ps_s[i].X, ps_s[i].Y, ps_s[i + 1].X, ps_s[i + 1].Y)
               for q in ps_v for i in range(len(ps_s) - 1))


def min_dist(ps_a, ps_b):
    """Shortest distance between two polylines. Both directions are needed: with one side's
          vertices alone, a segment that passes the middle of a long edge is judged too far."""
    if not ps_a or not ps_b:
        return 1e18
    return min(_v2s(ps_a, ps_b), _v2s(ps_b, ps_a))


# --- setup ------------------------------------------------------------------
tolU = max(sc.doc.ModelAbsoluteTolerance, 1e-9)
M = Rhino.RhinoMath.UnitScale(Rhino.UnitSystem.Meters, sc.doc.ModelUnitSystem)  # 1 m -> doc
R = (float(radius) if radius else 30.0) * M
FIT_M = 2.0                       # m a building may stick out of the site before the report asks for a look

parcels = flatten(parcel, parcel_attr)
topos = flatten(topo, topo_attr)

site = []
site_attr = []
bldg = []
bldg_attr = []
road = []
road_attr = []
ctx = DataTree[object]()
ctx_attr = DataTree[object]()     # aligned 1:1 with ctx: the mass component reads storeys from it
plane = None
lines = []

qs = [str(q).strip() for q in (query or []) if str(q).strip()]
if not parcels:
    warn("parcel / parcel_attr 에 연속지적도 importer 의 geo / attr 을 연결하세요")
if not qs:
    warn("query 에 지번(45-6), PNU, 또는 건물명을 넣으세요")

# --- 1) query -> parcels -----------------------------------------------------
class Lot:
    """One parcel with all its rings. The importer gives one curve per ring, so a parcel of
          several parts, or with a hole, arrives as several curves with the same attributes."""

    def __init__(self, d):
        self.d, self.curves, self._rings = d, [], None
        self.jibun = str(d.get("지번") or d.get("JIBUN") or "")
        self.pnu = str(d.get("필지고유번호(19)") or d.get("PNU") or "")

    @property
    def rings(self):
        """[(curve, points, is it a hole)]. Read late: a city's map holds tens of thousands."""
        if self._rings is None:
            own = []
            for g in self.curves:
                ps = pts_of(g)
                twin = any(len(o) == len(ps) and o[0].DistanceTo(ps[0]) < tolU for _, o in own)
                if len(ps) > 2 and not twin:     # a record kept twice in the file counts once
                    own.append((g, ps))
            self._rings = [(g, ps, sum(inside(ps[0].X, ps[0].Y, o) for _, o in own if o is not ps) % 2 == 1)
                           for g, ps in own]
        return self._rings

    def area(self):
        return sum(-ring_area(ps) if hole else ring_area(ps) for _, ps, hole in self.rings) / (M * M)

    def holds(self, x, y):
        return sum(inside(x, y, ps) for _, ps, _ in self.rings) % 2 == 1


lots = {}
for g, d in parcels:
    pnu = d.get("필지고유번호(19)") or d.get("PNU")
    src = d.get("_파일") or d.get("_file")
    lots.setdefault((src, pnu or d.get("_fid") or id(g)), Lot(d)).curves.append(g)

picked = {}                                      # parcel -> (Lot, the query that found it first)
wide = []                                        # queries that alone match several parcels
missing = []                                     # queries that match none
if qs and parcels:
    for q in qs:
        qn = q.replace(" ", "")
        qk = jibun_key(q, last=True)             # ('', 45, 6)
        qdong = re.search(r"\b(\d{10})\b", q)   # a legal-dong code given along: '9999010100 45-6'
        got = []
        for lot in lots.values():
            if lot.pnu and (qn == lot.pnu or (len(qn) >= 12 and lot.pnu.startswith(qn))):
                got.append((lot, q))
            elif qk and jibun_key(lot.jibun) == qk and not (
                    qdong and lot.pnu and not lot.pnu.startswith(qdong.group(1))):
                got.append((lot, q))
        # No lot matched: try as a building name -> the parcel that holds that building
        if not got:
            for tg, td in topos:
                nm = "%s %s" % (td.get("명칭") or td.get("NAME") or "",
                                td.get("주기") or td.get("ANNO") or "")
                if qn and qn in nm.replace(" ", ""):
                    tps = pts_of(tg)
                    if not tps:
                        continue
                    cx, cy = centroid(tps)
                    for lot in lots.values():
                        if lot.holds(cx, cy):
                            got.append((lot, "%s (건물명 '%s' 로 찾음)" % (q, nm.strip())))
                            break
        # Drop repeats: one parcel can match twice, or lie in two files
        found = {}
        for lot, why in got:
            if lot.rings:
                found.setdefault(lot.pnu or id(lot), (lot, why))
        if not found:
            missing.append(q)
            lines.append("!! '%s' 에 해당하는 필지를 찾지 못했습니다." % q)
        if len(found) > 1:
            wide.append((q, len(found)))
        for k, v in found.items():
            picked.setdefault(k, v)
hits = list(picked.values())

# --- 2) the parcels ----------------------------------------------------------
for lot, q in hits:
    d = lot.d
    exs = [p.X for _, ps, _ in lot.rings for p in ps]
    eys = [p.Y for _, ps, _ in lot.rings for p in ps]
    cx, cy = centroid(max((ps for _, ps, _ in lot.rings), key=ring_area))
    for g, _, hole in lot.rings:
        site.append(g)
        site_attr.append(json.dumps(dict(d, _hole=True) if hole else d, ensure_ascii=False))
    lines.append("=" * 68)
    lines.append("필지  %s" % (lot.jibun or "?"))
    lines.append("  질의       %s" % q)
    lines.append("  PNU        %s" % (lot.pnu or "-"))
    lines.append("  대장구분     %s" % (d.get("대장구분") or d.get("BCHK") or "-"))
    lines.append("  면적        %.1f m2  (%.1f 평)" % (lot.area(), lot.area() / 3.305785))
    if len(lot.rings) > 1:
        n_hole = sum(1 for _, _, hole in lot.rings if hole)
        lines.append("  도형        바깥 경계 %d개, 안쪽 빈 곳 %d개" % (len(lot.rings) - n_hole, n_hole))
    lines.append("  외접        %.1f x %.1f m"
                 % ((max(exs) - min(exs)) / M, (max(eys) - min(eys)) / M))
    lines.append("  모델 좌표    X %.0f  Y %.0f   (%s)"
                 % (cx, cy, sc.doc.ModelUnitSystem))

# --- 3) buildings, roads, surroundings: once, for the parcels together -------
# A site of several parcels is one piece of land: a building that stands across two of them
# belongs to the site, whichever parcel its centre happens to fall in.
ctx_layers = []
if hits:
    rings = [ps for lot, _ in hits for _, ps, _ in lot.rings]
    if len(hits) == 1:
        px, py = centroid(max(rings, key=ring_area))
    else:
        exs, eys = [p.X for ps in rings for p in ps], [p.Y for ps in rings for p in ps]
        px, py = (min(exs) + max(exs)) / 2.0, (min(eys) + max(eys)) / 2.0
    plane = rg.Plane(rg.Point3d(px, py, 0.0), rg.Vector3d.ZAxis)

    def off_site(x, y):
        """How far a point lies outside the site's parcels; 0 inside any of them."""
        if any(lot.holds(x, y) for lot, _ in hits):
            return 0.0
        return min(_v2s([rg.Point3d(x, y, 0.0)], ps) for ps in rings)

    # Features whose box lies farther than R cannot be nearer: on a whole map sheet this spares
    # the exact distance for nearly all of them.
    x0, x1 = min(p.X for ps in rings for p in ps) - R, max(p.X for ps in rings for p in ps) + R
    y0, y1 = min(p.Y for ps in rings for p in ps) - R, max(p.Y for ps in rings for p in ps) + R

    b_rows, r_rows = [], []
    for tg, td in topos:
        tps = pts_of(tg)
        if not tps:
            continue
        if (max(p.X for p in tps) < x0 or min(p.X for p in tps) > x1
                or max(p.Y for p in tps) < y0 or min(p.Y for p in tps) > y1):
            continue
        lname = layer_of(td)
        tcx, tcy = centroid(tps)

        if ("건물" in lname and "담장" not in lname
                and any(lot.holds(tcx, tcy) for lot, _ in hits)):
            b_rows.append((tg, td, tps))
            continue

        dm = min(min_dist(ps, tps) for ps in rings)
        if dm > R:
            continue
        if "도로" in lname:
            r_rows.append((dm, tg, td, lname))
        else:
            if lname not in ctx_layers:
                ctx_layers.append(lname)
            _p = GH_Path(ctx_layers.index(lname))
            ctx.Add(tg, _p)
            ctx_attr.Add(json.dumps(td, ensure_ascii=False), _p)

    b_rows.sort(key=lambda t: -(t[1].get("층수") or 0)
                if isinstance(t[1].get("층수"), (int, float)) else 0)
    r_rows.sort(key=lambda t: t[0])

    lines.append("=" * 68)
    lines.append("대지  필지 %d개, 면적 합 %.1f m2" % (len(hits), sum(lot.area() for lot, _ in hits)))
    lines.append("  --- 대지 위 건물 %d개 ---" % len(b_rows))
    for tg, td, _ in b_rows:
        bldg.append(tg)
        bldg_attr.append(json.dumps(td, ensure_ascii=False))
        lines.append("     %-14s %3s층  %-20s %s"
                     % (td.get("명칭") or td.get("주기") or "(무명)",
                        td.get("층수") if td.get("층수") not in (None, "") else "?",
                        td.get("종류") or "", td.get("용도") or ""))
    # The two maps come from different surveys. How far a building of the topographic map sticks
    # out of the cadastral map's parcels is the plainest sign that they do not lie on each other.
    if b_rows:
        over = max(off_site(p.X, p.Y) for _, _, tps in b_rows for p in tps) / M
        lines.append("  지형도 대조   건물이 대지 경계 밖으로 최대 %.2f m  (%s)"
                     % (over, "기준 %.1f m 안" % FIT_M if over <= FIT_M else
                        "!! 기준 %.1f m 를 넘음: 좌표계, 앵커, 빠진 필지를 확인하세요" % FIT_M))
    else:
        lines.append("  지형도 대조   대지 위 건물이 없어 대조하지 못했습니다.")

    lines.append("  --- 반경 %.0f m 안 도로 %d개 (가까운 순) ---" % (R / M, len(r_rows)))
    for k, (dm, tg, td, lname) in enumerate(r_rows):
        road.append(tg)
        road_attr.append(json.dumps(td, ensure_ascii=False))
        if k < 8:
            lines.append("     %5.1f m  %-16s 폭 %-5s 차로 %-3s %s"
                         % (dm / M, lname.split("·")[-1].strip(),
                            td.get("도로폭") or td.get("폭") or "-",
                            td.get("차로수") or "-", td.get("일방통행") or ""))
    if len(r_rows) > 8:
        lines.append("     ... 외 %d개 (road 출력에는 전부 들어 있습니다)" % (len(r_rows) - 8))

    lines.append("=" * 68)
    lines.append("ctx 브랜치: " + (", ".join("{%d} %s" % (i, n)
                                           for i, n in enumerate(ctx_layers)) or "(없음)"))
    for q, n in wide:
        lines.append("!! '%s' 하나에 %d개 필지가 걸렸습니다. 법정동코드 10자리를 함께 넣거나"
                     " PNU 19자리로 좁히세요." % (q, n))
elif qs and parcels:
    lines.append("찾은 필지가 없습니다. 지번은 '45-6', PNU 는 19자리 전체로 넣어보세요.")

report = "\n".join(lines) if lines else "query 를 입력하세요."
