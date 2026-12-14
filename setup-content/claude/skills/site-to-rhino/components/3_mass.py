# =============================================================================
# Building masses -- lifts the topographic map's building polygons by storey count
#
#   The map holds no measured height, only the storey count (nmly). So
#   height = storeys x storey height, unless the attributes carry _대장높이, the height in
#   metres that scripts/site_model.py found in the building register. The storey height
#   differs by the kind (BDK) and use (BDS) codes.  The ground is the plane Z = 0; 4_terrain.py makes the terrain.
#
#   mass  = solids of ordinary buildings,  canopy = wall-less buildings (parking canopies,
#   pilotis) apart,  mass_attr / canopy_attr = their attributes with _높이 (m) and _높이출처,
#   rules = "BDS002=3.6" to set a code's storey height by hand
# =============================================================================
import json, re, math

import Rhino
import Rhino.Geometry as rg
import scriptcontext as sc
import Grasshopper as gh
from Grasshopper import DataTree
from Grasshopper.Kernel.Data import GH_Path

# Storey height per code (m). Usual values, not measured: override with rules.
FLOOR_H = {
    "BDK001": 3.0,   # 일반주택          BDK002 연립주택
    "BDK002": 2.9,
    "BDK003": 2.9,   # 아파트
    "BDK006": 4.0,   # 온실
    "BDK008": 3.0,   # 가건물
    "BDS001": 2.9,   # 주택
    "BDS002": 3.6,   # 근린생활시설 (ground-floor shops are tall)
    "BDS003": 4.5,   # 문화및집회시설
    "BDS004": 4.5,   # 종교시설
    "BDS005": 4.0,   # 판매시설
    "BDS007": 3.6,   # 의료시설
    "BDS008": 3.6,   # 교육연구시설
    "BDS011": 5.0,   # 운동시설
    "BDS012": 3.6,   # 업무시설
    "BDS013": 3.2,   # 숙박시설
    "BDS015": 4.5,   # 공장
    "BDS016": 4.5,   # 창고시설
    "BDS018": 3.6,   # 자동차관련시설
}
CODE_RE = re.compile(r"^([A-Z]{3}\d{3})")


def warn(msg):
    ghenv.Component.AddRuntimeMessage(
        gh.Kernel.GH_RuntimeMessageLevel.Warning, msg)


def code_of(v):
    m = CODE_RE.match(str(v or "").strip())
    return m.group(1) if m else ""


def get(d, *keys):
    for k in keys:
        if k in d and d[k] not in ("", None):
            return d[k]
    return None


def as_int(v):
    try:
        return int(float(str(v).strip()))
    except (TypeError, ValueError):
        return 0


# --- setup ------------------------------------------------------------------
M = Rhino.RhinoMath.UnitScale(Rhino.UnitSystem.Meters, sc.doc.ModelUnitSystem)
tol = max(sc.doc.ModelAbsoluteTolerance, 1e-9)
FH = float(floor_h) if floor_h else 3.3
MINH = float(min_h) if min_h else FH

over = {}
for r in (rules or []):
    if "=" in str(r):
        k, _, v = str(r).partition("=")
        try:
            over[k.strip().upper()] = float(v)
        except ValueError:
            warn("rules 항목을 읽지 못했습니다: %s  (형식: BDS002=3.6)" % r)

mass = DataTree[object]()
canopy = DataTree[object]()
mass_attr = DataTree[object]()      # 1:1 with mass: the map's attributes, the height and where it came from
canopy_attr = DataTree[object]()    # 1:1 with canopy
height = DataTree[object]()
bad = []
lines = []

HAVE = bldg is not None and len(list(bldg.Paths)) > 0
if not HAVE:
    warn("bldg 에 건물 폴리곤을 연결하세요 (importer 의 geo, 또는 필지 검색의 bldg)")

# --- masses -----------------------------------------------------------------
n_ok = n_open = n_bad = n_skip = n_reg = 0
skipped = {}
foot_total = 0.0        # sum of footprints (m2)
gfa_total = 0.0         # estimated total floor area (m2)
floors = {}
hmax, hmax_name = 0.0, ""
used_h = {}

for path in (bldg.Paths if HAVE else []):
    curves = list(bldg.Branch(path))
    attrs = []
    if attr is not None and path in list(attr.Paths):
        attrs = list(attr.Branch(path))

    for i, crv in enumerate(curves):
        d = {}
        if i < len(attrs):
            try:
                d = json.loads(str(attrs[i]))
            except Exception:
                d = {}

        # Only building layers are lifted, so that a whole geo tree can be wired in and a closed
        # polygon such as a road surface never becomes a mass. Without attributes it goes on.
        lname = str(d.get("_레이어") or d.get("_layer") or "")
        if lname and ("건물" not in lname or "담장" in lname):
            n_skip += 1
            skipped[lname] = skipped.get(lname, 0) + 1
            continue

        nm = str(get(d, "명칭", "NAME", "주기", "ANNO") or "(무명)")
        kind = code_of(get(d, "종류", "KIND"))
        serv = code_of(get(d, "용도", "SERV"))
        nfl = as_int(get(d, "층수", "NMLY"))

        if crv is None or not isinstance(crv, rg.Curve):
            bad.append("%s: 커브가 아님" % nm)
            n_bad += 1
            continue
        if not crv.IsClosed:
            bad.append("%s: 열린 커브 - 매스로 올릴 수 없음" % nm)
            n_bad += 1
            continue

        # Storey height: rules > kind (BDK) > use (BDS) > floor_h. Which code gave it is recorded.
        if over.get(kind):
            h1, src, lab = over[kind], kind, str(get(d, "종류", "KIND") or kind)
        elif over.get(serv):
            h1, src, lab = over[serv], serv, str(get(d, "용도", "SERV") or serv)
        elif FLOOR_H.get(kind):
            h1, src, lab = FLOOR_H[kind], kind, str(get(d, "종류", "KIND") or kind)
        elif FLOOR_H.get(serv):
            h1, src, lab = FLOOR_H[serv], serv, str(get(d, "용도", "SERV") or serv)
        else:
            h1, src, lab = FH, "", "(floor_h 기본값)"
        h = (nfl * h1) if nfl > 0 else MINH
        how = "추정: 층수 x 층고" if nfl > 0 else "추정: 층수 모름"
        try:
            reg = float(d.get("_대장높이") or 0.0)
        except (TypeError, ValueError):
            reg = 0.0
        if reg > 0.0:
            h, how = reg, "건축물대장"
            n_reg += 1
        else:
            e = used_h.setdefault(src or "~", [h1, lab, 0])
            e[2] += 1

        # A shapefile's outer ring runs clockwise, so its plane normal is -Z and a plain
        # extrusion goes underground. Turn it counter-clockwise, then lift along +Z.
        c = crv.DuplicateCurve()
        if c.ClosedCurveOrientation(rg.Plane.WorldXY) == rg.CurveOrientation.Clockwise:
            c.Reverse()

        ex = rg.Extrusion.Create(c, h * M, True)
        if ex is None:
            bad.append("%s: 돌출 실패 (평면이 아니거나 자기교차)" % nm)
            n_bad += 1
            continue
        brep = ex.ToBrep()

        area = 0.0
        amp = rg.AreaMassProperties.Compute(c, tol)
        if amp:
            area = abs(amp.Area) / (M * M)

        is_open = (kind == "BDK005")            # 무벽건물 (wall-less building)
        (canopy if is_open else mass).Add(brep, path)
        (canopy_attr if is_open else mass_attr).Add(json.dumps(
            dict(d, _높이=round(h, 2), _높이출처=how),
            ensure_ascii=False), path)
        height.Add(h * M, path)
        if is_open:
            n_open += 1
        else:
            n_ok += 1
            foot_total += area
            gfa_total += area * max(1, nfl)
            floors[nfl] = floors.get(nfl, 0) + 1
            if h > hmax:
                hmax, hmax_name = h, nm

# --- report -----------------------------------------------------------------
lines.append("건물 매스  --  높이 = 층수 x 층고 (수치지형도에 실측 높이가 없음)")
if n_reg:
    lines.append("  높이 출처   건축물대장 %d동, 나머지 %d동은 층수로 추정" % (n_reg, n_ok + n_open - n_reg))
lines.append("  지반       Z = 0 평면 (지형은 4_terrain 이 따로 만듭니다)")
lines.append("  일반 건물   %d 동" % n_ok)
lines.append("  무벽건물    %d 동  -> canopy 출력으로 분리 (주차 캐노피/필로티 등)" % n_open)
if n_bad:
    lines.append("  실패       %d 개  -> bad 출력 참조" % n_bad)
if n_skip:
    lines.append("  건너뜀      %d 개  (건물 레이어가 아님: %s)"
                 % (n_skip, ", ".join("%s %d" % (k, v) for k, v in
                                      sorted(skipped.items(), key=lambda t: -t[1]))))
lines.append("")
lines.append("  바닥면적 합  {:,.0f} m2".format(foot_total))
lines.append("  연면적 추정  {:,.0f} m2   (바닥면적 x 층수)".format(gfa_total))
if hmax:
    lines.append("  최고 높이   %.1f m   (%s)" % (hmax, hmax_name))
if floors:
    lines.append("")
    lines.append("  층수 분포")
    top = max(floors.values())
    for k in sorted(floors):
        lines.append("     %2d층  %4d동  %s"
                     % (k, floors[k], "#" * max(1, int(round(40.0 * floors[k] / top)))))
if used_h:
    lines.append("")
    lines.append("  적용한 층고  (어느 코드가 값을 줬는지)")
    for k in sorted(used_h, key=lambda x: -used_h[x][2]):
        h1, lab, cnt = used_h[k]
        lines.append("     %.1f m   %4d동   %s" % (h1, cnt, lab))
lines.append("")
lines.append("  층고를 바꾸려면 rules 에 'BDS002=3.6' 처럼 넣으세요 (종류 BDK / 용도 BDS 코드).")
lines.append("  층수가 0/공란인 동은 min_h = %.1f m 로 올렸습니다." % MINH)

report = "\n".join(lines)
