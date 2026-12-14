# =============================================================================
# Terrain -- a triangulated mesh from the topographic map's contours (등고선, F0010000) and
# spot heights (표고점, F0020000), with an orthophoto laid on it by world coordinates
#
#   topo/topo_attr  <- geo/attr of the topographic map's importer (the whole trees are fine:
#                      only the two terrain layers are used)
#   site, radius    <- 2_site's site and a distance in metres: the terrain is cut to the site's
#                      bounding box grown by radius. Without site the whole data is used.
#   ortho           <- path of the ortho.json that scripts/ortho.py wrote (optional)
#   anchor, crs     <- the importer's origin and epsg, so that a picture made for another
#                      anchor or CRS is refused instead of landing in the wrong place
#   bake            <- True adds the mesh to the Rhino document on the layer
#                      site-to-rhino::terrain, with a material that shows the picture
#
#   Heights come from the attributes (CONT of a contour, NUME of a spot height); a file whose
#   geometry carries Z is read from the geometry when the attribute is empty.
#   Spot heights are read from the attribute tree alone (the importer writes each point's
#   coordinates there as _xyz), so they do not depend on how the canvas passes points.
#
#   Texture coordinates are set per vertex:  u = a*x + b*y + c,  v = d*x + e*y + f,  with x, y
#   in metres from the anchor. The six numbers are in ortho.json, so the picture can be placed
#   again by any program that keeps the model's coordinates.
# =============================================================================
import json, math, os

import Rhino
import Rhino.Geometry as rg
import scriptcontext as sc
import Grasshopper as gh
from Grasshopper import DataTree
from Grasshopper.Kernel.Data import GH_Path

CONTOUR_KEYS = ("등고수치", "등심수치", "CONT", "표고", "ALTI", "높이", "HEIG")
SPOT_KEYS = ("수치", "NUME", "표고", "ALTI", "높이", "HEIG")
BAKE_LAYER = ("site-to-rhino", "terrain")


def warn(msg):
    ghenv.Component.AddRuntimeMessage(
        gh.Kernel.GH_RuntimeMessageLevel.Warning, msg)


def kind_of(d):
    """'contour', 'spot' or '' from the file name (always kept) or the decoded layer name."""
    f = str(d.get("_파일") or d.get("_file") or "").upper()
    l = str(d.get("_레이어") or d.get("_layer") or "")
    if "F0010000" in f or "등고선" in l:
        return "contour"
    if "F0020000" in f or "표고점" in l:
        return "spot"
    return ""


def height_of(d, keys):
    """First attribute among keys that holds a number, else None."""
    for k in keys:
        v = d.get(k)
        if v in ("", None):
            continue
        try:
            return float(str(v).split()[0])
        except ValueError:
            continue
    return None


# --- setup ------------------------------------------------------------------
M = Rhino.RhinoMath.UnitScale(Rhino.UnitSystem.Meters, sc.doc.ModelUnitSystem)    # 1 m -> doc
STEP = float(step) if step else 5.0                 # metres between sample points on a contour
RAD = float(radius) if radius else 150.0

mesh = None
extent = []
lines = []

# --- 1) the extent, in metres from the anchor --------------------------------
site_pts = []
for c in (site or []):
    if isinstance(c, rg.Curve):
        ok, pl = c.TryGetPolyline()
        if ok and pl is not None:
            site_pts += [pl[i] for i in range(pl.Count)]
if site_pts:
    box = [min(p.X for p in site_pts) / M - RAD, min(p.Y for p in site_pts) / M - RAD,
           max(p.X for p in site_pts) / M + RAD, max(p.Y for p in site_pts) / M + RAD]
else:
    box = None                                      # set from the data below

# --- 2) samples: (x, y, z) in metres ------------------------------------------
samples = {}                                        # (x, y) rounded to a millimetre -> z, inside the extent
around = {}                                         # the same, outside it: they shape the heights near the border
n_contour = n_spot = n_noheight = n_zgeom = n_border = n_grid = n_beyond = 0
MARGIN = 500.0                                      # fixed, so that the same place has the same height at any radius
GRID = 10.0                                         # metres between the points read from the wide surface


def add(x, y, z):
    if box and not (box[0] <= x <= box[2] and box[1] <= y <= box[3]):
        if box[0] - MARGIN <= x <= box[2] + MARGIN and box[1] - MARGIN <= y <= box[3] + MARGIN:
            around[(round(x, 3), round(y, 3))] = z
        return
    samples[(round(x, 3), round(y, 3))] = z


def surface(known, places):
    """Heights at places on the triangulation of every known point. -> {place: z}; none beyond its hull.

    The terrain inside the extent is read from this wider surface, so cutting it elsewhere does not change it."""
    pts = Rhino.Collections.Point3dList()
    for x, y in known:
        pts.Add(x * M, y * M, 0.0)
    wide = rg.Mesh.CreateFromTessellation(pts, None, rg.Plane.WorldXY, False) if len(known) > 2 else None
    out = {}
    if wide is None:
        return out
    cells = {}
    for q in places:
        cells.setdefault((int(q[0] // 50.0), int(q[1] // 50.0)), []).append(q)
    v = []
    for i in range(wide.Vertices.Count):
        a = wide.Vertices[i]
        xy = (round(a.X / M, 3), round(a.Y / M, 3))
        v.append((xy[0], xy[1], known.get(xy)))
    for i in range(wide.Faces.Count):
        f = wide.Faces[i]
        for ids in ((f.A, f.B, f.C),) + (((f.A, f.C, f.D),) if f.C != f.D else ()):
            a, b, c = (v[k] for k in ids)
            det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
            if abs(det) < 1e-9 or None in (a[2], b[2], c[2]):
                continue
            for cx in range(int(min(a[0], b[0], c[0]) // 50.0), int(max(a[0], b[0], c[0]) // 50.0) + 1):
                for cy in range(int(min(a[1], b[1], c[1]) // 50.0), int(max(a[1], b[1], c[1]) // 50.0) + 1):
                    for q in cells.get((cx, cy), ()):
                        s = ((b[1] - c[1]) * (q[0] - c[0]) + (c[0] - b[0]) * (q[1] - c[1])) / det
                        t = ((c[1] - a[1]) * (q[0] - c[0]) + (a[0] - c[0]) * (q[1] - c[1])) / det
                        if s >= -1e-9 and t >= -1e-9 and s + t <= 1.0 + 1e-9:
                            out[q] = s * a[2] + t * b[2] + (1.0 - s - t) * c[2]
    return out


def height_at(x, y, known):
    """Height from the six nearest known points, weighted by 1 / distance squared."""
    near = sorted(((px - x) ** 2 + (py - y) ** 2, pz) for px, py, pz in known)[:6]
    if near[0][0] < 1e-9:
        return near[0][1]
    return sum(pz / d2 for d2, pz in near) / sum(1.0 / d2 for d2, pz in near)


if topo_attr is not None:
    geo_paths = list(topo.Paths) if topo is not None else []
    for path in topo_attr.Paths:
        attrs = list(topo_attr.Branch(path))
        curves = list(topo.Branch(path)) if path in geo_paths else []
        for i, a in enumerate(attrs):
            try:
                d = json.loads(str(a))
            except Exception:
                continue
            kind = kind_of(d)
            if kind == "spot":
                xyz = d.get("_xyz")
                z = height_of(d, SPOT_KEYS)
                if not xyz or len(xyz) < 3:
                    continue
                if z is None:
                    z = float(xyz[2]) / M
                    n_zgeom += 1
                add(float(xyz[0]) / M, float(xyz[1]) / M, z)
                n_spot += 1
            elif kind == "contour":
                c = curves[i] if i < len(curves) else None
                if not isinstance(c, rg.Curve):
                    continue
                ok, pl = c.TryGetPolyline()
                if not ok or pl is None:
                    continue
                z = height_of(d, CONTOUR_KEYS)
                ps = [pl[k] for k in range(pl.Count)]
                if z is None:
                    if not any(abs(p.Z) > 1e-9 for p in ps):
                        n_noheight += 1
                        continue
                    n_zgeom += 1
                n_contour += 1
                for k in range(len(ps)):
                    p = ps[k]
                    add(p.X / M, p.Y / M, z if z is not None else p.Z / M)
                    if k + 1 < len(ps):             # long segments get points in between
                        q = ps[k + 1]
                        seg = math.hypot(q.X - p.X, q.Y - p.Y) / M
                        for s in range(1, int(seg / STEP) + 1):
                            t = s * STEP / seg
                            if t >= 1.0:
                                break
                            add((p.X + t * (q.X - p.X)) / M, (p.Y + t * (q.Y - p.Y)) / M,
                                z if z is not None else (p.Z + t * (q.Z - p.Z)) / M)

if not samples and not around:
    warn("등고선(F0010000)·표고점(F0020000)을 찾지 못했습니다. 수치지형도를 받을 때 두 레이어를 "
         "포함했는지, topo / topo_attr 에 importer 의 geo / attr 을 연결했는지 확인하세요.")
    report = "지형을 만들 자료가 없습니다 (등고선 0, 표고점 0)."
else:
    xs = [k[0] for k in samples]
    ys = [k[1] for k in samples]
    if box is None:
        box = [min(xs), min(ys), max(xs), max(ys)]
    extent = [float(v) for v in box]

    # The triangulation covers only the hull of its points, and where contours are far apart its long triangles change
    # with the place it is cut. So the surface is made once from everything within MARGIN, and the extent's edge and a
    # grid inside it (at round coordinates, the same for every radius) take their heights from it.
    known = dict(around)
    known.update(samples)
    nx = max(1, int(math.ceil((box[2] - box[0]) / GRID)))
    ny = max(1, int(math.ceil((box[3] - box[1]) / GRID)))
    edge = [(box[0] + (box[2] - box[0]) * i / float(nx), y) for i in range(nx + 1) for y in (box[1], box[3])]
    edge += [(x, box[1] + (box[3] - box[1]) * j / float(ny)) for j in range(1, ny) for x in (box[0], box[2])]
    grid = [(i * GRID, j * GRID) for i in range(int(math.ceil(box[0] / GRID)), int(box[2] // GRID) + 1)
            for j in range(int(math.ceil(box[1] / GRID)), int(box[3] // GRID) + 1)] if site_pts else []
    edge = [q for q in dict.fromkeys((round(x, 3), round(y, 3)) for x, y in edge) if q not in samples]
    taken = set(edge)
    grid = [q for q in grid if q not in samples and q not in taken]
    read = surface(known, edge + grid)
    flat = None
    for q in edge:
        if q not in read:                           # beyond the map's data: the nearest known heights
            flat = flat or [(k[0], k[1], z) for k, z in known.items()]
            n_beyond += 1
        samples[q] = read[q] if q in read else height_at(q[0], q[1], flat)
        n_border += 1
    for q in grid:
        if q in read:
            samples[q] = read[q]
            n_grid += 1

    # --- 3) triangulate ------------------------------------------------------
    keys = list(samples)
    pts = Rhino.Collections.Point3dList()
    for x, y in keys:
        pts.Add(x * M, y * M, samples[(x, y)] * M)
    mesh = rg.Mesh.CreateFromTessellation(pts, None, rg.Plane.WorldXY, False)
    if mesh is None or mesh.Vertices.Count == 0:
        raise ValueError("삼각망을 만들지 못했습니다 (점 %d개). step 을 키우거나 radius 를 줄여 보세요." % len(keys))

    # The triangulation works on the plane: give every vertex its height back by its place.
    lost = 0
    zs = []
    for i in range(mesh.Vertices.Count):
        v = mesh.Vertices[i]
        z = samples.get((round(v.X / M, 3), round(v.Y / M, 3)))
        if z is None:
            lost += 1
            z = v.Z / M
        else:
            mesh.Vertices.SetVertex(i, float(v.X), float(v.Y), z * M)
        zs.append(z)

    # --- 4) the picture, by world coordinates ---------------------------------
    pic = None
    outside = 0
    if ortho and str(ortho).strip():
        opath = str(ortho).strip().strip('"')
        if not os.path.exists(opath):
            raise ValueError("ortho 파일을 찾을 수 없습니다: %s" % opath)
        with open(opath, "r", encoding="utf-8") as f:
            pic = json.load(f)
        want = str(crs or "").upper().replace("EPSG:", "").strip()
        have = str(pic["model"]["crs"]).upper().replace("EPSG:", "").strip()
        if want and want != have:
            raise ValueError("사진은 EPSG:%s 기준으로 만들었는데 이 모델은 EPSG:%s 입니다. "
                             "ortho.py 를 --model-crs %s 로 다시 돌리세요." % (have, want, want))
        if anchor and len(anchor) >= 2:
            dx = float(anchor[0]) - float(pic["model"]["anchor"][0])
            dy = float(anchor[1]) - float(pic["model"]["anchor"][1])
            if abs(dx) > 1e-6 or abs(dy) > 1e-6:
                raise ValueError("사진을 만든 앵커가 이 모델의 앵커와 %.3f m, %.3f m 다릅니다. "
                                 "ortho.py 를 이 importer 의 origin 으로 다시 돌리세요." % (dx, dy))
        else:
            warn("anchor / crs 에 importer 의 origin / epsg 를 연결하면 사진이 다른 기준으로 "
                 "만들어졌을 때 알려 줍니다.")
        uv = pic["uv"]
        mesh.TextureCoordinates.Clear()
        for i in range(mesh.Vertices.Count):
            v = mesh.Vertices[i]
            x, y = v.X / M, v.Y / M
            tu = uv["a"] * x + uv["b"] * y + uv["c"]
            tv = uv["d"] * x + uv["e"] * y + uv["f"]
            if not (-1e-6 <= tu <= 1.0 + 1e-6 and -1e-6 <= tv <= 1.0 + 1e-6):
                outside += 1
            mesh.TextureCoordinates.Add(float(tu), float(tv))
        pic["_path"] = os.path.join(os.path.dirname(os.path.abspath(opath)), pic["image"])

    mesh.Normals.ComputeNormals()
    mesh.Compact()

    # --- 5) bake ---------------------------------------------------------------
    baked = ""
    if bake:
        doc = Rhino.RhinoDoc.ActiveDoc or sc.doc    # no active document: a headless run (rhino_check.py)
        li = -1
        parent = None
        for depth, name in enumerate(BAKE_LAYER):
            full = "::".join(BAKE_LAYER[:depth + 1])
            li = doc.Layers.FindByFullPath(full, -1)
            if li < 0:
                lay = Rhino.DocObjects.Layer()
                lay.Name = name
                if parent is not None:
                    lay.ParentLayerId = parent
                li = doc.Layers.Add(lay)
            parent = doc.Layers[li].Id
        at = Rhino.DocObjects.ObjectAttributes()
        at.LayerIndex = li
        at.Name = "terrain"
        if pic:
            mat = Rhino.DocObjects.Material()
            mat.Name = "site-to-rhino ortho"
            mat.SetBitmapTexture(pic["_path"])
            at.MaterialIndex = doc.Materials.Add(mat)
            at.MaterialSource = Rhino.DocObjects.ObjectMaterialSource.MaterialFromObject
        key = "site_to_rhino_terrain_%s" % ghenv.Component.InstanceGuid
        old = sc.sticky.get(key)
        if old is not None:                         # replace the mesh this component baked before
            doc.Objects.Delete(old, True)
        sc.sticky[key] = doc.Objects.AddMesh(mesh, at)
        doc.Views.Redraw()
        baked = "::".join(BAKE_LAYER)

    # --- report -----------------------------------------------------------------
    lines.append("지형  --  등고선·표고점으로 만든 삼각망 (측량값이 아니라 지도 등고선 사이를 곧게 이은 면)")
    lines.append("  자료       등고선 %d개, 표고점 %d개  ->  점 %d개 (가장자리에 채운 점 %d개 포함)"
                 % (n_contour, n_spot, len(keys), n_border))
    if n_grid:
        lines.append("  격자       %.0f m 간격 %d점: 범위 밖 %.0f m까지의 자료로 만든 면에서 읽은 높이 (반경을 바꿔도 거의 같음)"
                     % (GRID, n_grid, MARGIN))
    if n_beyond:
        lines.append("  참고       가장자리 %d점은 지도의 등고선·표고점 바깥이라 가까운 높이로 어림했습니다" % n_beyond)
    lines.append("  메시       꼭짓점 %d개, 면 %d개" % (mesh.Vertices.Count, mesh.Faces.Count))
    lines.append("  높이       %.1f ~ %.1f m" % (min(zs), max(zs)))
    lines.append("  범위       X %.1f ~ %.1f,  Y %.1f ~ %.1f  (앵커에서 m)   %s"
                 % (extent[0], extent[2], extent[1], extent[3],
                    "대지 + 반경 %.0f m" % RAD if site_pts else "자료 전체"))
    lines.append("             ortho.py 의 --extent 에 넣을 값:  %.1f %.1f %.1f %.1f" % tuple(extent))
    if n_zgeom:
        lines.append("  참고       높이 속성이 비어 있어 도형의 Z 를 쓴 것 %d개" % n_zgeom)
    if n_noheight:
        lines.append("  !! 높이를 알 수 없어 뺀 등고선 %d개 (속성도 Z 도 없음)" % n_noheight)
    if lost:
        lines.append("  !! 삼각망이 새로 만든 꼭짓점 %d개는 높이를 되돌리지 못했습니다" % lost)
    if pic:
        lines.append("")
        lines.append("  사진       %s   %d x %d px,  1 px = %.2f m"
                     % (pic["image"], pic["width"], pic["height"], pic["pixel_size_m"]))
        lines.append("  맞춤 오차   최대 %.3f m  (모델 좌표 -> 사진 좌표를 직선식으로 맞춘 오차)"
                     % pic["max_residual_m"])
        if pic.get("credit"):
            lines.append("  출처       %s" % pic["credit"])
        if outside:
            lines.append("  !! 꼭짓점 %d개가 사진 밖입니다. 그 부분은 사진 가장자리 색이 늘어나 보입니다. "
                         "ortho.py 의 --extent 를 위 범위로 다시 주세요." % outside)
    else:
        lines.append("")
        lines.append("  사진       없음.  ortho 에 ortho.json 경로를 넣으면 항공사진을 입힙니다.")
    if baked:
        lines.append("  문서에 넣음  레이어 %s" % baked)
    report = "\n".join(lines)
