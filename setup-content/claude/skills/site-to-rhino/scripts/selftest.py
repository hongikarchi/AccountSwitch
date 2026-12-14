"""Regression test of the four components and the orthophoto tool. Runs without Rhino.

    python -X utf8 selftest.py
        everything on made-up map data written into a temp folder (fixtures.py)
    uv run --no-project --with pillow python -X utf8 selftest.py
        the same, and the picture steps too (they are skipped without Pillow)
    python -X utf8 selftest.py --topo <folder> [--cadastral <folder> --query <lot>]
        the same checks on the user's own downloads as well (read only)

Pass this before anything goes onto the canvas: parsing, coordinates, counting and texture coordinates are all
caught here. What it cannot show is in gh_stubs.py; the [check] lines of references/playbook.md cover that.
"""
import argparse
import contextlib
import io
import json
import math
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)

import build                                             # noqa: E402
import fixtures                                          # noqa: E402
import gh_stubs                                          # noqa: E402
import ortho                                             # noqa: E402
import parcels                                           # noqa: E402
import register                                          # noqa: E402

gh_stubs.install(unit_system="Millimeters")
run = gh_stubs.run
US = 1000.0                                              # 1 m in the stand-in document (millimetres)

SITE = os.path.join(ROOT, "components", "2_site.py")
MASS = os.path.join(ROOT, "components", "3_mass.py")
TERRAIN = os.path.join(ROOT, "components", "4_terrain.py")
FAIL = []


def check(label, cond, detail=""):
    if detail != "" and not isinstance(detail, str):
        detail = str(detail)
    print("   %s  %s%s" % ("OK  " if cond else "FAIL", label, ("   " + detail) if detail else ""))
    if not cond:
        FAIL.append(label)


def raises(fn, word=""):
    try:
        fn()
    except BaseException as e:                           # SystemExit included
        return word in str(e)
    return False


def tree_count(t):
    return sum(len(t.Branch(p)) for p in t.Paths)


def aligned(a, b):
    return (set(map(repr, a.Paths)) == set(map(repr, b.Paths))
            and all(len(a.Branch(p)) == len(b.Branch(p)) for p in a.Paths))


def near(a, b, tol):
    return abs(a - b) <= tol


def component_checks(importer, topo, cadastral, query, facts=None, radius=30.0):
    """The checks that hold for any download; with facts, the made-up data's own numbers too."""
    print("\n[1] importer: the topographic map")
    A = run(importer, folder=topo)
    print("   " + "\n   ".join(A["info"].split("브랜치")[0].rstrip().splitlines()[:6]))
    check("geo and attr aligned 1:1", aligned(A["geo"], A["attr"]))
    check("one branch per layer", len(A["layer"]) == len(A["geo"].Paths),
          "%d / %d" % (len(A["layer"]), len(A["geo"].Paths)))
    check("origin is [E, N]", len(A["origin"]) == 2, str(A["origin"]))
    check("CRS told from the .prj", bool(A["epsg"]), A["epsg"])
    check("no feature skipped", "skip 0" in A["info"])
    check("layer names read in Korean", any("건물" in n or "교통" in n for n in A["layer"]), A["layer"][0])
    sub = run(importer, folder=topo, pick=[A["layer"][0].split("·")[-1].strip()])
    check("the anchor stays when pick changes (traps A3)", sub["origin"] == A["origin"],
          "%s vs %s" % (sub["origin"], A["origin"]))
    d0 = json.loads(A["attr"].Branch(A["attr"].Paths[0])[0])
    check("attribute keys in Korean", any("가" <= c <= "힣" for c in "".join(d0.keys())),
          list(d0.keys())[:4])
    raw = run(importer, folder=topo, decode=False)
    r0 = json.loads(raw["attr"].Branch(raw["attr"].Paths[0])[0])
    check("decode off keeps the file's own keys", "_layer" in r0 and "_레이어" not in r0)
    if facts:
        check("anchor is the folder's corner rounded down to 100 m", tuple(A["origin"]) == facts["anchor"],
              str(A["origin"]))
        check("CRS is 5179", A["epsg"] == "5179", A["epsg"])
        bi = [i for i, n in enumerate(A["layer"]) if n.startswith("건물")][0]
        p = A["geo"].Branch(A["geo"].Paths[bi])[0].pts[0]
        bx, by = fixtures.BUILDINGS[0][4][:2]
        check("metres become document units (traps A4)",
              near(p.X, (facts["offset"][0] + bx) * US, 1e-3) and near(p.Y, (facts["offset"][1] + by) * US, 1e-3),
              "%.1f, %.1f" % (p.X, p.Y))
        spots = [json.loads(a) for pth in A["attr"].Paths for a in A["attr"].Branch(pth)
                 if "F0020000" in a]
        check("a point carries its place in the attributes", len(spots) == len(fixtures.SPOTS)
              and all(len(s.get("_xyz", [])) == 3 for s in spots), len(spots))

    B2 = S = None
    print("\n[2] importer: the cadastral map, and the two brought together")
    if cadastral:
        B = run(importer, folder=cadastral)
        check("the cadastral map's CRS told on its own", B["epsg"] and B["epsg"] != A["epsg"],
              "%s vs %s" % (B["epsg"], A["epsg"]))
        B2 = run(importer, folder=cadastral, crs=A["epsg"], anchor=A["origin"])
        check("same CRS after wiring epsg -> crs", B2["epsg"] == A["epsg"], B2["epsg"])
        check("same anchor after wiring origin -> anchor (traps A1)", B2["origin"] == A["origin"], str(B2["origin"]))
        check("the report says that it reprojected", "재투영" in B2["info"])
        jb = [json.loads(a).get("지번", "") for p in B2["attr"].Paths for a in B2["attr"].Branch(p)]
        check("lot numbers read in the .cpg's encoding (traps D1)",
              any("가" <= c <= "힣" for c in "".join(jb)), jb[:2])
        if facts:
            hit = [(g, json.loads(a)) for p in B2["geo"].Paths
                   for g, a in zip(B2["geo"].Branch(p), B2["attr"].Branch(p)) if facts["pnu"] in a]
            xs = [q.X for q in hit[0][0].pts[:4]]
            ys = [q.Y for q in hit[0][0].pts[:4]]
            cx, cy = sum(xs) / 4.0 / US, sum(ys) / 4.0 / US
            ex, ey = facts["offset"][0] + facts["site_centre"][0], facts["offset"][1] + facts["site_centre"][1]
            # The fixture was projected into 5186 with ortho.py's formulas and comes back through the importer's:
            # two separate writings of the same mathematics must agree (traps E3).
            check("5186 -> 5179 lands within a millimetre", near(cx, ex, 1e-3) and near(cy, ey, 1e-3),
                  "%.4f, %.4f vs %.4f, %.4f" % (cx, cy, ex, ey))
    else:
        print("   SKIP  no cadastral folder")

    print("\n[3] parcel search")
    if B2 is not None and query:
        S = run(SITE, parcel=B2["geo"], parcel_attr=B2["attr"], topo=A["geo"], topo_attr=A["attr"],
                query=[query], radius=radius)
        check("parcel found", len(S["site"]) >= 1, "%d" % len(S["site"]))
        check("site / site_attr 1:1", len(S["site"]) == len(S["site_attr"]))
        check("bldg / bldg_attr 1:1", len(S["bldg"]) == len(S["bldg_attr"]))
        check("road / road_attr 1:1", len(S["road"]) == len(S["road_attr"]))
        check("ctx / ctx_attr aligned 1:1 (traps C2)", aligned(S["ctx"], S["ctx_attr"]),
              "%d / %d" % (tree_count(S["ctx"]), tree_count(S["ctx_attr"])))
        check("plane made", S["plane"] is not None)
        pnu = json.loads(S["site_attr"][0]).get("필지고유번호(19)", "") if S["site_attr"] else ""
        forms = [([pnu], "PNU")]
        if facts:
            forms += [(["%s %s" % (facts["dong"], query)], "address, the digit in the dong name ignored"),
                      ([facts["building"]], "building name")]
        for q, why in forms:
            if q[0]:
                r = run(SITE, parcel=B2["geo"], parcel_attr=B2["attr"], topo=A["geo"], topo_attr=A["attr"],
                        query=q, radius=radius)
                check("query form: %s" % why, len(r["site"]) == 1, repr(q[0])[:40])
        bad = run(SITE, parcel=B2["geo"], parcel_attr=B2["attr"], topo=A["geo"], topo_attr=A["attr"],
                  query=["99999-1"])
        check("an unknown lot gives nothing and says so", len(bad["site"]) == 0 and "못" in bad["report"])
        if facts:
            check("exactly the one parcel", len(S["site"]) == 1)
            check("its area in the report", "%.1f m2" % facts["site_area"] in S["report"])
            check("the building on it", len(S["bldg"]) == 1 and facts["building"] in S["report"])
            check("the road within the radius", len(S["road"]) >= 1, len(S["road"]))
    else:
        print("   SKIP  no cadastral folder or no query")

    print("\n[4] building masses")
    M = run(MASS, bldg=A["geo"], attr=A["attr"])
    print("   " + "\n   ".join(M["report"].splitlines()[:5]))
    check("masses made", tree_count(M["mass"]) > 0, "%d" % tree_count(M["mass"]))
    check("wall-less buildings kept apart (traps B3)", tree_count(M["canopy"]) > 0, "%d" % tree_count(M["canopy"]))
    check("layers that are no buildings left out (traps B2)", "건너뜀" in M["report"])
    check("nothing failed", len(M["bad"]) == 0, str(M["bad"][:2]))
    check("mass / mass_attr and canopy / canopy_attr aligned 1:1 (traps C2)", aligned(M["mass"], M["mass_attr"])
          and aligned(M["canopy"], M["canopy_attr"]))
    heights = set(h for p in M["height"].Paths for h in M["height"].Branch(p))
    check("heights follow the storeys (all equal means the attributes were not read)", len(heights) > 3,
          len(heights))
    check("the report says which code gave each storey height", "적용한 층고" in M["report"])
    M2 = run(MASS, bldg=A["geo"], attr=A["attr"], rules=["BDS002=4.2"])
    check("rules override a storey height", "4.2 m" in M2["report"])
    if S is not None:
        MC = run(MASS, bldg=S["ctx"], attr=S["ctx_attr"])
        check("ctx gives the surroundings only", 0 < tree_count(MC["mass"]) < tree_count(M["mass"]),
              "%d of %d" % (tree_count(MC["mass"]), tree_count(M["mass"])))
    if facts:
        check("the counts of the made-up sheet",
              tree_count(M["mass"]) == facts["buildings"] - facts["canopies"]
              and tree_count(M["canopy"]) == facts["canopies"])
        check("12 storeys of offices are 43.2 m", 12 * 3.6 * US in heights, sorted(heights)[-2:])
    return A, B2, S


def terrain_checks(A, S, facts, work):
    print("\n[5] terrain")
    T = run(TERRAIN, topo=A["geo"], topo_attr=A["attr"], step=10.0)
    m = T["mesh"]
    zs = [v.Z / US for v in m.Vertices]
    print("   " + "\n   ".join(T["report"].splitlines()[:5]))
    check("a mesh from contours and spot heights", m.Vertices.Count > 100 and m.Faces.Count > 100,
          "%d vertices, %d faces" % (m.Vertices.Count, m.Faces.Count))
    check("heights given back to the vertices", near(max(zs), facts["top"], 1e-6) and min(zs) >= 40.0,
          "%.2f to %.2f m" % (min(zs), max(zs)))
    check("no picture, no texture coordinates", m.TextureCoordinates.Count == 0)
    ox, oy = facts["offset"]
    check("without a site the extent is the data's", near(T["extent"][0], ox + 16.0, 0.5)
          and near(T["extent"][2], ox + 584.0, 0.5), [round(v, 1) for v in T["extent"]])

    T2 = run(TERRAIN, topo=A["geo"], topo_attr=A["attr"], site=S["site"], radius=100.0, step=10.0)
    sx, sy, sw, sh = fixtures.SITE_RECT
    want = [ox + sx - 100.0, oy + sy - 100.0, ox + sx + sw + 100.0, oy + sy + sh + 100.0]
    check("with a site the extent is its box grown by radius",
          all(near(a, b, 1e-3) for a, b in zip(T2["extent"], want)), [round(v, 1) for v in T2["extent"]])
    inside = all(want[0] - 1e-3 <= v.X / US <= want[2] + 1e-3 and want[1] - 1e-3 <= v.Y / US <= want[3] + 1e-3
                 for v in T2["mesh"].Vertices)
    check("and the mesh stays inside it", inside and 0 < T2["mesh"].Vertices.Count < m.Vertices.Count)

    def ground(radius):
        t = run(TERRAIN, topo=A["geo"], topo_attr=A["attr"], site=S["site"], radius=radius, step=10.0)
        return {(round(v.X / US, 3), round(v.Y / US, 3)): v.Z / US for v in t["mesh"].Vertices}, t
    (small, _), (wide, t150) = ground(60.0), ground(150.0)
    both = [abs(small[p] - wide[p]) for p in small if p in wide and not (p[0] % 10.0 or p[1] % 10.0)]
    check("the same place has the same height at any radius", len(both) > 100 and max(both) < 0.01 and "격자" in t150["report"],
          "%d places, at most %.4f m" % (len(both), max(both)))
    only_g, only_a = gh_stubs._DataTree(), gh_stubs._DataTree()      # a download without the two terrain layers
    for pth, name in zip(A["geo"].Paths, A["layer"]):
        if name.startswith("건물"):
            for g, at in zip(A["geo"].Branch(pth), A["attr"].Branch(pth)):
                only_g.Add(g, pth)
                only_a.Add(at, pth)
    empty = run(TERRAIN, topo=only_g, topo_attr=only_a)
    check("no terrain layers: no mesh, and it says so", empty["mesh"] is None and "없습니다" in empty["report"])

    print("\n[6] orthophoto arithmetic")
    aff = ortho.affine_from_world_file("0.5\n0\n0\n-0.5\n1000.25\n2000.75\n")
    check("a world file names the pixel centre", aff == (0.5, 0.0, 1000.0, 0.0, -0.5, 2001.0), aff)
    check("GeoTIFF tags, tie point at a corner",
          ortho.affine_from_geotiff((0.5, 0.5, 0), (0, 0, 0, 1000.0, 2001.0, 0)) == aff)
    check("GeoTIFF tags, tie point at a pixel centre",
          ortho.affine_from_geotiff((0.5, 0.5, 0), (0, 0, 0, 1000.25, 2000.75, 0), pixel_is_point=True) == aff)
    keys = ortho.geokeys([1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 5186])
    check("the CRS from the GeoTIFF keys", ortho.crs_from_geokeys(keys) == "5186", keys)
    check("an old Bessel CRS is refused", raises(lambda: ortho.norm_crs("EPSG:5174"), "Bessel"))
    e, n = fixtures.BASE_E + 123.4, fixtures.BASE_N + 456.7
    x6, y6 = ortho.transform("5179", "5186", e, n)
    xb, yb = ortho.transform("5186", "5179", x6, y6)
    check("5179 -> 5186 -> 5179 comes back within a millimetre", near(xb, e, 1e-3) and near(yb, n, 1e-3),
          "%.6f, %.6f" % (xb - e, yb - n))
    la, lo = A["tm_inv"](e, n, A["EPSG"]["5179"])
    xi, yi = A["tm_fwd"](la, lo, A["EPSG"]["5186"])
    check("the importer's formulas agree with ortho.py's (traps E3)", near(xi, x6, 1e-4) and near(yi, y6, 1e-4),
          "%.6f, %.6f" % (xi - x6, yi - y6))
    lon, lat = ortho.to_lonlat("5179", 1000000.0, 2000000.0)
    check("the 5179 origin is 127.5 E, 38 N", near(lon, 127.5, 1e-9) and near(lat, 38.0, 1e-9))

    # A made-up picture grid: the whole sheet at 0.5 m in EPSG:5186, as an orthophoto of a 5186 sheet would be.
    anchor = list(A["origin"])
    px = 0.5
    corners = [ortho.transform("5179", "5186", fixtures.BASE_E + dx, fixtures.BASE_N + dy)
               for dx in (-20.0, fixtures.SHEET + 20.0) for dy in (-20.0, fixtures.SHEET + 20.0)]
    left, top = min(c[0] for c in corners), max(c[1] for c in corners)
    size = (int((max(c[0] for c in corners) - left) / px) + 1, int((top - min(c[1] for c in corners)) / px) + 1)
    img_aff = (px, 0.0, left, 0.0, -px, top)
    to_pixel = ortho.georef_mapper("5179", anchor, "5186", img_aff)
    window, covered = ortho.site_window(want, to_pixel, size)
    check("the site's window lies in the picture", covered == 1.0 and window[2] - window[0] > 400,
          "%s of %s" % (window, size))
    check("a site off the picture is refused",
          raises(lambda: ortho.site_window([5000.0, 5000.0, 5100.0, 5100.0], to_pixel, size), "does not cover"))
    uv, px_m, worst = ortho.fit_uv(want, to_pixel, window)
    check("the straight-line fit is exact to a millimetre here", worst < 1e-3, "%.6f m" % worst)
    check("metres per pixel found from the fit", near(px_m, px, 1e-3), "%.5f" % px_m)
    cx, cy = ox + facts["site_centre"][0], oy + facts["site_centre"][1]
    col, row = to_pixel(cx, cy)
    u = uv["a"] * cx + uv["b"] * cy + uv["c"]
    v = uv["d"] * cx + uv["e"] * cy + uv["f"]
    check("the site's centre lands on its own pixel",
          near(u * (window[2] - window[0]) + window[0], col, 1e-3)
          and near((1.0 - v) * (window[3] - window[1]) + window[1], row, 1e-3), "u %.5f v %.5f" % (u, v))
    box = ortho.model_extent_of(uv)
    check("the cut-out holds the whole extent", box[0] <= want[0] and box[1] <= want[1]
          and box[2] >= want[2] and box[3] >= want[3], [round(t, 1) for t in box])
    turn = ortho.turn_of(uv)
    check("the picture is turned by the grid convergence, not straight", 0.05 < abs(turn) < 1.0, "%.3f deg" % turn)
    corners = ortho.model_corners_of(uv)
    back = [(uv["a"] * x + uv["b"] * y + uv["c"], uv["d"] * x + uv["e"] * y + uv["f"]) for x, y in corners]
    check("the corners are where u and v are 0 and 1, lower left first",
          all(near(u, eu, 1e-9) and near(v, ev, 1e-9)
              for (u, v), (eu, ev) in zip(back, ((0, 0), (1, 0), (1, 1), (0, 1)))))
    # What a reader gets wrong when it takes only the box around a turned picture (min and max of X and Y).
    off = 0.0
    for x, y in ((want[0], want[1]), (want[2], want[1]), (want[2], want[3]), (want[0], want[3])):
        bu, bv = (x - box[0]) / (box[2] - box[0]), (y - box[1]) / (box[3] - box[1])
        eu, ev = uv["a"] * x + uv["b"] * y + uv["c"], uv["d"] * x + uv["e"] * y + uv["f"]
        off = max(off, math.hypot((bu - eu) * (window[2] - window[0]), (bv - ev) * (window[3] - window[1])) * px_m)
    check("the box alone would misplace a turned picture by more than a pixel, the six numbers do not",
          off > px_m and worst < px_m / 2.0, "box %.2f m, six numbers %.4f m, pixel %.2f m" % (off, worst, px_m))

    pairs = [((c, r), (x, y)) for (x, y) in ((want[0], want[1]), (want[2], want[1]), (want[2], want[3]),
                                             (want[0], want[3])) for (c, r) in [to_pixel(x, y)]]
    fit_px, scale, deg, errs = ortho.fit_pairs(pairs)
    c2, r2 = fit_px(cx, cy)
    check("points picked in picture and model place it the same", near(c2, col, 0.05) and near(r2, row, 0.05)
          and near(scale, px, 1e-3) and max(errs) < 0.01, "scale %.4f, turn %.3f deg" % (scale, deg))
    wrong = pairs[:3] + [((pairs[3][0][0] + 40.0, pairs[3][0][1]), pairs[3][1])]
    check("a wrongly picked point shows as a large error", max(ortho.fit_pairs(wrong)[3]) > 5.0)
    check("one pair is not enough", raises(lambda: ortho.fit_pairs(pairs[:1]), "two"))

    print("\n[6b] 1:5,000 sheets by number")
    b = ortho.sheet_bounds("36715098")                   # the example of the rule's own annex
    check("the annex's example: the last row, eighth of sheet 15 of 36 N 127 E",
          all(near(v, w, 1e-9) for v, w in zip(b, (127.675, 36.0, 127.7, 36.025))), b)
    check("sheet 37705001 begins at 127 E, 37.75 N", near(ortho.sheet_bounds("37705001")[0], 127.0, 1e-9)
          and near(ortho.sheet_bounds("37705001")[3], 37.75, 1e-9))
    back = [n for n in ("36715098", "37705001", "37608100", "33609050", "37013001", "38816055")
            if ortho.sheet_of((ortho.sheet_bounds(n)[0] + ortho.sheet_bounds(n)[2]) / 2.0,
                              (ortho.sheet_bounds(n)[1] + ortho.sheet_bounds(n)[3]) / 2.0) != n]
    check("number to place and back", not back, back)
    check("a number that is no sheet is refused", raises(lambda: ortho.sheet_bounds("36717001"), "no such")
          and raises(lambda: ortho.sheet_bounds("3671509"), "8 digits"))
    w84 = [ortho.from_lonlat("5186", *p) for p in ((b[0], b[1]), (b[2], b[3]))]
    anchor_s = [math.floor(w84[0][0]), math.floor(w84[0][1])]
    many = ortho.sheets_of([-100.0, 200.0, 300.0, 600.0], "5186", anchor_s)
    check("an extent over a sheet's edge names both sheets", many == ["36715097", "36715098"], many)
    said = ortho.read_metadata(fixtures.ORTHO_XML)
    check("metadata: sheet, belt and pixel size, a date is no sheet",
          said == dict(sheet={fixtures.ORTHO_SHEET}, crs={"5186"}, gsd={0.25}), said)
    check("metadata: the belt's name alone, or in a sentence of another tag",
          ortho.read_metadata("<a><투영원점>동부</투영원점></a>")["crs"] == {"5187"}
          and ortho.read_metadata("<a><referenceSystem>GRS80 중부원점</referenceSystem></a>")["crs"] == {"5186"}
          and ortho.read_metadata("<a><사업지구명>동부</사업지구명></a>")["crs"] == set())
    check("metadata of an older system is refused, not read as its namesake",
          raises(lambda: ortho.read_metadata(fixtures.ORTHO_XML.replace("600000", "500000")), "older")
          and raises(lambda: ortho.read_metadata(fixtures.ORTHO_XML.replace("GRS80", "Bessel")), "older"))
    need = ortho.sheet_affine(fixtures.ORTHO_SHEET, "5186", 2.0, (1200, 1450))
    check("a picture much larger or smaller than its sheet is refused",
          raises(lambda: ortho.sheet_affine(fixtures.ORTHO_SHEET, "5186", 2.0, (600, 700)), "Check the sheet")
          and raises(lambda: ortho.sheet_affine(fixtures.ORTHO_SHEET, "5186", 1.0, (1200, 1450)), "Check the sheet"),
          "margin %s" % (need[1],))

    print("\n[7] terrain with a picture")
    side = os.path.join(work, "ortho_side")
    os.makedirs(side, exist_ok=True)
    meta = dict(ortho.sidecar(uv, px_m, worst, "EPSG:5179", anchor, "made-up", "EPSG:5186", "made-up picture"),
                image="ortho.jpg", width=window[2] - window[0], height=window[3] - window[1])
    opath = os.path.join(side, "ortho.json")
    with open(opath, "w", encoding="utf-8") as f:
        json.dump(meta, f)
    args = dict(topo=A["geo"], topo_attr=A["attr"], site=S["site"], radius=100.0, step=10.0, ortho=opath)
    T3 = run(TERRAIN, anchor=A["origin"], crs=A["epsg"], **args)
    m3 = T3["mesh"]
    check("one texture coordinate per vertex", m3.TextureCoordinates.Count == m3.Vertices.Count > 0)
    ok = True
    for vtx, (tu, tv) in zip(m3.Vertices, m3.TextureCoordinates):
        c, r = to_pixel(vtx.X / US, vtx.Y / US)
        ok = ok and near(tu * meta["width"] + window[0], c, 0.01) and near((1 - tv) * meta["height"] + window[1], r, 0.01)
    check("every vertex points at its own place in the picture (to 1/100 pixel)", ok)
    check("all inside the picture", all(0.0 <= tu <= 1.0 and 0.0 <= tv <= 1.0 for tu, tv in m3.TextureCoordinates)
          and "사진 밖" not in T3["report"])
    check("a picture made for another anchor is refused",
          raises(lambda: run(TERRAIN, anchor=[A["origin"][0] + 100.0, A["origin"][1]], crs=A["epsg"], **args),
                 "앵커"))
    check("a picture made for another CRS is refused",
          raises(lambda: run(TERRAIN, anchor=A["origin"], crs="5186", **args), "EPSG"))
    doc = sys.modules["Rhino"].RhinoDoc.ActiveDoc
    run(TERRAIN, anchor=A["origin"], crs=A["epsg"], bake=True, **args)
    run(TERRAIN, anchor=A["origin"], crs=A["epsg"], bake=True, **args)
    (mesh_b, attr_b), = doc.Objects.values()
    check("bake: one mesh on the layer the sidecar names, replaced on the next run",
          doc.Layers.path(attr_b.LayerIndex) == meta["layer"] == "site-to-rhino::terrain" and len(doc.Objects) == 1)
    check("bake: the material shows the picture beside ortho.json",
          doc.Materials[attr_b.MaterialIndex].bitmap == os.path.join(side, "ortho.jpg")
          and attr_b.MaterialSource == "object")
    return dict(want=want, anchor=anchor, to_pixel=to_pixel, img_aff=img_aff, size=size, centre=(cx, cy))


def parcel_checks(importer, A, B2, work):
    print("\n[8] a site of several parcels, and parcels from the data API")
    facts = fixtures.FACTS

    def search(cad, query, topo=A):
        return run(SITE, parcel=cad["geo"], parcel_attr=cad["attr"], topo=topo["geo"], topo_attr=topo["attr"],
                   query=query, radius=50.0)

    both = search(B2, ["45-6", "46-6"])                  # two neighbours, asked for on purpose
    keys = [a for p in both["ctx_attr"].Paths for a in both["ctx_attr"].Branch(p)]    # each holds its own UFID
    check("two lots asked for: both found, no call to narrow down", len(both["site"]) == 2
          and "좁히세요" not in both["report"])
    check("their areas are added up", "필지 2개, 면적 합 %.1f m2" % (2 * facts["site_area"]) in both["report"])
    check("surroundings and roads come once, not once per parcel", len(keys) == len(set(keys))
          and len(both["road_attr"]) == len(set(both["road_attr"])), "%d / %d" % (len(keys), len(both["road_attr"])))
    dong = search(B2, ["%s 45-6" % fixtures.DONG_CODE])
    other = search(B2, ["1111010100 45-6"])
    check("a legal-dong code in front of the lot narrows the search", len(dong["site"]) == 1 and not other["site"])

    answer = os.path.join(work, "answer.json")
    with open(answer, "w", encoding="utf-8") as f:
        json.dump(fixtures.api_answer(), f, ensure_ascii=False)
    out = os.path.join(work, "api")
    r = parcels.convert([answer], out, crs="5186")
    check("the API's answer becomes a layer, a repeated parcel once", len(r["features"]) == 4 and r["crs"] == "5186")
    check("no CRS given: refused, the answer does not name it",
          raises(lambda: parcels.convert([answer], out), "--crs"))
    check("coordinates that are not in Korea in the CRS given are refused",
          raises(lambda: parcels.convert([answer], out, crs="5179"), "Korea"))
    check("nothing may be written into the skill folder",
          raises(lambda: parcels.convert([answer], os.path.join(ROOT, "x"), crs="5186"), "outside the skill"))
    raw = run(importer, folder=out, decode=False)
    r0 = json.loads(raw["attr"].Branch(raw["attr"].Paths[0])[0])
    check("attribute names in capitals, Korean whole, the register kind from the PNU",
          r0["PNU"].startswith(fixtures.DONG_CODE) and fixtures.DONG in r0["ADDR"] and r0["BCHK"] == "1", r0)
    src = {f["properties"]["pnu"]: parcels.polygons(f) for f in r["features"]}
    ok, turns = True, set()
    for p in raw["geo"].Paths:
        for g, at in zip(raw["geo"].Branch(p), raw["attr"].Branch(p)):
            d = json.loads(at)
            rings = [(k == 0, ring) for poly in src[d["PNU"]] for k, ring in enumerate(poly)]
            outer, ring = rings[d.get("_part", 0)]
            got = sorted((round(q.X / US + raw["origin"][0], 4), round(q.Y / US + raw["origin"][1], 4)) for q in g.pts[:-1])
            want = sorted((round(x, 4), round(y, 4)) for x, y in ring[:-1])
            ok = ok and got == want
            turns.add((outer, g.ClosedCurveOrientation()))
    check("every ring comes back where the answer had it", ok)
    check("outer rings clockwise, holes counter-clockwise", turns == {(True, "CW"), (False, "CCW")}, turns)
    again = parcels.convert([os.path.join(out, "parcels.geojson")], os.path.join(work, "api2"))
    check("parcels.geojson names its CRS and is read again without --crs", again["crs"] == "5186")
    ll = parcels.convert([answer_in("4326", work)], os.path.join(work, "api3"), crs="4326")
    off = max(math.hypot(a[0] - b[0], a[1] - b[1]) for fa, fb in zip(ll["features"], r["features"])
              for pa, pb in zip(parcels.polygons(fa), parcels.polygons(fb)) for ra, rb in zip(pa, pb)
              for a, b in zip(ra, rb))
    check("longitude and latitude are projected into the site's belt", ll["crs"] == "5186" and off < 1e-3, "%.6f m" % off)

    C = run(importer, folder=out, crs=A["epsg"], anchor=A["origin"])
    big, small = fixtures.API_LOTS[0][0], fixtures.API_LOTS[1][0]
    one = search(C, [big])
    two = search(C, [big, small])
    check("a building whose centre falls on the small lot belongs to the two lots' site",
          len(one["bldg"]) == 0 and len(two["bldg"]) == 1 and fixtures.BUILDING in two["report"])
    check("the report compares the two maps: the building inside its site", "최대 0.00 m  (기준" in two["report"])
    cut = search(C, [small])
    check("a missing parcel shows there as a building far over the edge", "!! 기준" in cut["report"])
    ring = search(C, [fixtures.API_LOTS[2][0]])
    check("a parcel of two parts with a hole: all rings, the hole marked and taken off the area",
          len(ring["site"]) == 3 and sum("_hole" in a for a in ring["site_attr"]) == 1
          and "%.1f m2" % fixtures.API_RING_AREA in ring["report"], ring["report"].splitlines()[5])
    wide = search(C, ["77"])                             # two neighbourhoods have a lot 77
    check("one term that matches two parcels asks for a narrower one, and names the term",
          len(set(json.loads(a)["필지고유번호(19)"] for a in wide["site_attr"])) == 2 and "'77' 하나에 2개" in wide["report"])
    asked = search(C, [fixtures.API_LOTS[2][0], fixtures.API_LOTS[3][0]])
    check("the same two by PNU do not", "좁히세요" not in asked["report"])

    print("\n[9] the data API, with made-up answers")
    calls = []

    def fake(path, **q):
        calls.append(q)
        if path == "search":
            items = [{"id": p, "address": {"parcel": addr}, "point": {"x": "127.0", "y": "37.5"}}
                     for p, _j, addr in fixtures.API_LOTS]
            return {"status": "OK", "result": {"items": items}}
        feats = fixtures.api_answer(q["crs"][5:])["response"]["result"]["featureCollection"]["features"]
        if "attrFilter" in q:
            feats = [f for f in feats if q["attrFilter"] == "pnu:=:" + f["properties"]["pnu"]][:1]
            return {"status": "OK" if feats else "NOT_FOUND", "page": {"total": "1"},
                    "result": {"featureCollection": {"features": feats}}}
        k = q["page"]                                    # the neighbours in two pages
        return {"status": "OK", "page": {"total": "2"},
                "result": {"featureCollection": {"features": feats[:3] if k == 1 else feats[3:]}}}

    real, parcels.ask = parcels.ask, fake
    try:
        r = parcels.fetch(["%s 45-6" % fixtures.DONG], os.path.join(work, "f1"))
        asked_in = [q["crs"] for q in calls if "attrFilter" in q]
        check("an address: the exact lot, asked for in the site's belt", r["pnus"] == [big]
              and asked_in == ["EPSG:5186"] and len(r["features"]) == 1, asked_in)
        r = parcels.fetch([big, small], os.path.join(work, "f2"), crs="5179", around=20.0)
        check("PNUs with neighbours: every page, each parcel once, in the CRS given",
              r["crs"] == "5179" and len(r["features"]) == 4)
        check("an address that matches two parcels stops with both named",
              raises(lambda: parcels.fetch(["새말동 77"], work), fixtures.API_LOTS[3][0]))
        check("a lot that only begins alike is not taken",
              raises(lambda: parcels.fetch(["%s 45" % fixtures.DONG], work), "no parcel found"))
        check("a bare lot number is refused", raises(lambda: parcels.fetch(["45-6"], work), "neighbourhood"))
        check("a PNU the map does not hold stops", raises(lambda: parcels.fetch(["9" * 19], work, crs="5186"), "no such"))
    finally:
        parcels.ask = real
    check("the belt is the nearest central meridian",
          [parcels.belt_of(x) for x in (126.4, 127.9, 128.1, 130.9)] == ["5186", "5186", "5187", "5188"])
    kept = {k: os.environ.pop(k, None) for k in ("VWORLD_KEY", "VWORLD_DOMAIN")}
    real_open = parcels.urllib.request.urlopen

    def refuse(url, timeout=None):
        raise parcels.urllib.error.HTTPError(url, 502, "bad " + url, None, None)

    try:
        check("no key: says where the user enters it", raises(lambda: parcels.ask("data"), "키 tab"))
        os.environ["VWORLD_KEY"] = "made-up-key"
        parcels.urllib.request.urlopen = refuse
        said = ""
        try:
            parcels.ask("data")
        except parcels.Stop as e:
            said = "%s %r %r" % (e, e.__cause__, e.__context__)
        check("a failed request never shows the key", "502" in said and "made-up-key" not in said, said)
    finally:
        parcels.urllib.request.urlopen = real_open
        for k, v in kept.items():
            os.environ.pop(k, None)
            if v is not None:
                os.environ[k] = v


def register_checks(A, work):
    print("\n[9b] heights from the building register, with made-up answers")
    rows = fixtures.register_rows()
    site, shop, flat = lots = list(rows)[:3]

    def b(key, pnu, area, floors):
        return dict(key=key, pnus=[pnu], area=area, floors=floors)

    got = register.match([b("tower", site, 320.0, 12), b("shop", shop, 432.0, 4), b("flats", flat, 392.0, 15),
                          b("none", "9" * 19, 100.0, 2)], rows)
    check("the tower is told from the shed beside it", got["tower"][0]["heit"] == 47.3)
    check("no height, or no register: estimated, with the reason", "비어" in got["shop"][1] and "없음" in got["none"][1])
    check("flats matched", got["flats"][0]["heit"] == 41.2)
    old = register.match([b("new", flat, 392.0, 5)], rows)
    check("another building stands there now: not taken", old["new"][0] is None and "다름" in old["new"][1])
    twin = {flat: [dict(rows[flat][0], mgmBldrgstPk=k, heit=h) for k, h in ((7, 41.2), (8, 44.8))]}
    two = [b("a", flat, 392.0, 15), b("b", flat, 392.0, 15)]
    check("two rows that fit alike with other heights: none is guessed",
          all(r is None for r, _ in register.match(two, twin).values()))
    twin[flat][1]["heit"] = 41.2
    check("the same height: both taken, each row once",
          len({r["mgmBldrgstPk"] for r, _ in register.match(two, twin).values()}) == 2)
    odd = {flat: [dict(rows[flat][0], heit=412.0)]}
    check("a height that cannot be (a slipped decimal point) is not taken",
          register.match([b("x", flat, 392.0, 15)], odd)["x"][0] is None)

    asked = []

    def fake(what, pageNo, **q):
        asked.append(q)
        here = [r for p, rs in rows.items() for r in rs if p.startswith(q["sigunguCd"] + q["bjdongCd"])
                and ("bun" not in q or p[11:] == q["bun"] + q["ji"])]
        return here, (5000 if "bun" not in q and crowded else len(here))

    real, register.ask = register.ask, fake
    cache = os.path.join(work, "register.json")
    try:
        crowded = False

        def ask_rows(pnus, cache, max_calls=100, today=None):
            book = register.Book(cache, max_calls, today)
            got = book.rows(pnus)
            book.save()
            return got, book.calls

        out, calls = ask_rows(lots, cache)
        check("a small neighbourhood is asked for once, as a whole", calls == 1 and len(out[site]) == 2
              and asked[0] == dict(sigunguCd="99990", bjdongCd="10100", platGbCd="0"), asked)
        check("again: nothing is asked", ask_rows(lots, cache)[1] == 0)
        with open(cache, encoding="utf-8") as f:
            kept = json.load(f)
        for entry in kept.values():
            entry["rows"] = [{k: v for k, v in r.items() if k != "naRoadCd"} for r in entry["rows"]]
        with open(cache + ".old", "w", encoding="utf-8") as f:
            json.dump(kept, f)
        check("answers kept by a version that kept fewer fields are asked again", ask_rows(lots, cache + ".old")[1] == 1)
        later = __import__("datetime").date.today() + __import__("datetime").timedelta(days=register.KEEP_DAYS + 1)
        check("after a month it is asked again", ask_rows([site], cache, today=later)[1] == 1)
        crowded = True
        out, calls = ask_rows(lots, None)
        check("a large one lot by lot", calls == 4 and len(out[flat]) == 1, calls)
        check("never more calls than allowed", raises(lambda: ask_rows(lots, None, max_calls=2), "max-calls"))
        check("a forest lot asks with the register's own digit", ask_rows([site[:10] + "2" + site[11:]], None)
              and asked[-1]["platGbCd"] == "1")
    finally:
        register.ask = real
    register_look_up(rows)
    M = run(MASS, bldg=A["geo"], attr=_with_height(A, fixtures.BUILDING, 47.3))
    told = [json.loads(a) for p in M["mass_attr"].Paths for a in M["mass_attr"].Branch(p)]
    tower = [d for d in told if d.get("명칭") == fixtures.BUILDING][0]
    check("3_mass uses the stated height and says so", tower["_높이"] == 47.3 and tower["_높이출처"] == "건축물대장"
          and sum(d["_높이출처"] == "건축물대장" for d in told) == 1 and "건축물대장 1동" in M["report"])

    kept = os.environ.pop("DATA_GO_KR_KEY", None)
    real_open = register.urllib.request.urlopen

    class Answer:
        def __init__(self, text):
            self.text = text

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

        def read(self):
            return self.text.encode("utf-8")

    def says(text):
        register.urllib.request.urlopen = lambda url, timeout=None: Answer(text)
        try:
            return register.ask(register.TITLE, pageNo=1)
        except register.Stop as e:
            return str(e)

    try:
        check("no key: says where the user enters it", raises(lambda: register.ask(register.TITLE, pageNo=1), "키 tab"))
        os.environ["DATA_GO_KR_KEY"] = "made%2Bup%3D"
        ok = '{"response":{"header":{"resultCode":"00"},"body":{"items":%s,"totalCount":"%d"}}}'
        check("an empty answer in either shape, and one single row", says(ok % ('""', 0)) == ([], 0)
              and says(ok % ('{"item":[]}', 0)) == ([], 0) and says(ok % ('{"item":{"bun":"0001"}}', 1))[1] == 1)
        bad = says("<x><errMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR made+up= made%2Bup%3D</errMsg></x>")
        check("a refused key is explained and not shown", "NOT_REGISTERED" in bad and "made" not in bad, bad[:90])
        tries, register.PAUSE_S = [], 0.0

        def busy(url, timeout=None):
            tries.append(1)
            if len(tries) in (2, 5):
                return Answer(ok % ('""', 0))
            raise register.urllib.error.HTTPError("http://x/?serviceKey=made", 503, "busy", {}, None)

        register.urllib.request.urlopen = busy
        check("a busy service is asked again", register.ask(register.TITLE, pageNo=1) == ([], 0) and len(tries) == 2)
        tries[:] = [1] * 5
        check("and when it stays busy, the key is not blamed", raises(lambda: register.ask(register.TITLE, pageNo=1), "busy or down"))
    finally:
        register.urllib.request.urlopen = real_open
        os.environ.pop("DATA_GO_KR_KEY", None)
        if kept is not None:
            os.environ["DATA_GO_KR_KEY"] = kept


def register_look_up(rows):
    """The ways to find a building whose own lot has no row, and what is refused. Every case is made up."""
    dong, road = fixtures.DONG_CODE + "1", ("99990" + fixtures.ROAD_CODE, 12, 0)
    own, main, third = dong + "00100001", dong + "00100002", dong + "00100003"

    def b(key="b", pnu=own, area=1100.0, floors=32, **more):
        return dict(dict(key=key, pnus=[pnu], area=area, floors=floors, road=None, names=["", ""], wall_less=False), **more)

    def look(buildings, title, attached=(), **kw):
        def fake(what, pageNo, **q):
            if what == register.ATTACHED:
                here = [dict(mgmBldrgstPk=pk, atchSigunguCd=p[:5], atchBjdongCd=p[5:10], atchPlatGbCd="0",
                             atchBun=p[11:15], atchJi=p[15:]) for pk, p in attached]
            else:
                here = [r for r in title if "bun" not in q or (r["bun"], r["ji"]) == (q["bun"], q["ji"])]
            return here, len(here)

        real, register.ask = register.ask, fake
        try:
            # a second building far off, so that the neighbourhood is asked for as a whole, as in a real run
            return register.look_up(list(buildings) + [b("far", dong + "09990001", 50.0, 1)], [own, main, third], **kw)
        finally:
            register.ask = real

    def row(pk=1, pnu=main, heit=124.6, floors=32, area=1097.0, name=" ", addr=None, **more):
        code = dict(naRoadCd=addr[0], naMainBun=addr[1], naSubBun=addr[2]) if addr else {}
        return fixtures.register_row(pk, pnu, heit, floors, area, name, **dict(code, **more))

    f = look([b()], [row(bylotCnt=1)], [(1, own)])
    check("registered under another lot: found by the register's attached lots", f.how == {"b": "부속지번"}
          and f.rows["b"]["heit"] == 124.6 and f.calls == 2)
    f = look([b()], [row(bylotCnt=1)], [(1, third)])
    check("attached to other lots than the building's: not taken, however well it fits", not f.rows and f.why["b"] == register.NONE)
    f = look([b()], [row(bylotCnt=1)], [(1, own)], max_calls=1)
    check("over the limit of calls: left out and counted, the run goes on", not f.rows and f.missed == 1)
    f = look([b(road=road)], [row(addr=road)])
    check("found by the road-name address", f.how == {"b": "도로명주소"})
    check("another number on the road, or underground: not taken", not look([b(road=road)], [row(addr=(road[0], 13, 0))]).rows
          and not look([b(road=road)], [row(addr=road, naUgrndCd="1")]).rows)
    check("the address alone is not enough: storeys and footprint must fit",
          not look([b(road=road)], [row(addr=road, floors=20)]).rows
          and not look([b(road=road)], [row(addr=road, area=3000.0)]).rows
          and not look([b(road=road, floors=2, area=90.0)], [row(addr=road, heit=4.0, floors=1, area=88.0)]).rows)
    two = [row(1, addr=road), row(2, third, 110.0, addr=road)]
    check("two rows at the address with other heights, or two buildings for one row: none is guessed",
          look([b(road=road)], two).why["b"] == register.TWO
          and not look([b(road=road), b("c", third, road=road)], [row(addr=road)]).rows)
    check("a canopy never takes the height of the building at its address",
          not look([b(road=road, wall_less=True)], [row(addr=road)]).rows)
    named = dict(names=["", "(주)한빛 호텔"])
    check("by name only with the same storeys and a near footprint", look([b(**named)], [row(name="한빛호텔")]).how == {"b": "이름"}
          and not look([b(**named)], [row(name="한빛호텔", area=800.0)]).rows
          and not look([b(**named)], [row(name="한빛호텔", floors=31)]).rows
          and not look([b(**named)], [row(name="한빛호텔"), row(2, third, 99.0, name="한빛호텔")]).rows)
    f = look([b(road=road)], [row(addr=road, heit=0)])
    check("found, but no height stated: an estimate, with that reason", f.why["b"] == register.EMPTY)

    site, flat = b(floors=1, area=1187.0), b("shed", floors=1, area=40.0)
    f = look([site, flat], [row(pnu=own, heit=142.9, floors=41, area=1800.0, useAprDay="20251106")])
    est = dict(b=3.3, shed=3.3, far=3.3)
    shown = register.to_look_at([site, flat], f.unused, est, 2024)
    check("a tower newer than the map: not used, shown once with the largest building on its lot", not f.rows
          and [(d["key"], d["register_m"], d["model_m"], d["newer_than_map"]) for d in shown] == [("b", 142.9, 3.3, True)], shown)
    check("near the estimate, or a height that cannot be: not shown",
          not register.to_look_at([site], f.unused, dict(b=141.0), 2024)
          and not look([site], [row(pnu=own, heit=142.9, floors=4, area=9000.0)]).unused["b"])


def _with_height(A, name, h):
    t = gh_stubs._DataTree()
    for p in A["attr"].Paths:
        for a in A["attr"].Branch(p):
            d = json.loads(a)
            t.Add(json.dumps(dict(d, _대장높이=h), ensure_ascii=False) if d.get("명칭") == name else a, p)
    return t


def answer_in(crs, work):
    path = os.path.join(work, "answer_%s.json" % crs)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(fixtures.api_answer(crs), f, ensure_ascii=False)
    return path


def picture_checks(ctx, work):
    print("\n[10] pictures (Pillow)")
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        print("   SKIP  Pillow is not here: run with  uv run --no-project --with pillow python -X utf8 selftest.py")
        return
    w, h = ctx["size"]
    im = Image.new("RGB", (w, h), (128, 128, 128))
    col, row = ctx["to_pixel"](*ctx["centre"])
    ImageDraw.Draw(im).rectangle([col - 5, row - 5, col + 5, row + 5], fill=(255, 0, 0))   # a mark on the site
    src = os.path.join(work, "pictures")
    os.makedirs(src, exist_ok=True)
    tif = os.path.join(src, "sheet.tif")
    im.save(tif)
    a, b, c, d, e, f = ctx["img_aff"]
    with open(os.path.join(src, "sheet.tfw"), "w", encoding="ascii") as fh:
        fh.write("%r\n%r\n%r\n%r\n%r\n%r\n" % (a, d, b, e, c + a / 2.0, f + e / 2.0))
    site = ["--model-crs", "5179", "--anchor", str(ctx["anchor"][0]), str(ctx["anchor"][1]),
            "--extent"] + [str(v) for v in ctx["want"]]

    def marked(out):
        with open(os.path.join(out, "ortho.json"), encoding="utf-8") as fh:
            meta = json.load(fh)
        pic = Image.open(os.path.join(out, meta["image"])).convert("RGB")
        u = meta["uv"]["a"] * ctx["centre"][0] + meta["uv"]["b"] * ctx["centre"][1] + meta["uv"]["c"]
        v = meta["uv"]["d"] * ctx["centre"][0] + meta["uv"]["e"] * ctx["centre"][1] + meta["uv"]["f"]
        x, y = int(u * meta["width"]), int((1.0 - v) * meta["height"])
        k = meta["width"] / float(meta.get("_cut", meta["width"]))
        on, off = pic.getpixel((x, y)), pic.getpixel((x + int(14 * k) + 3, y))
        return meta, on[0] > 200 and on[1] < 80, off[0] < 170 and off[1] > 90

    out1 = os.path.join(work, "out_crop")
    ortho.main(["crop", tif, "--crs", "5186", "--out", out1, "--credit", "made-up picture"] + site)
    meta, on, off = marked(out1)
    check("crop: a picture with a world file is cut to the site", meta["width"] < w and meta["source_crs"] == "EPSG:5186",
          "%d x %d of %d x %d" % (meta["width"], meta["height"], w, h))
    check("crop: the mark drawn on the site is under the site's texture coordinate", on and off)
    check("crop: the credit line is kept with the picture", meta["credit"] == "made-up picture")
    check("crop: ortho.json is the sidecar another program reads",
          meta["format"] == "site-to-rhino/ortho" and meta["version"] == 1 and meta["units"] == "m"
          and meta["layer"] == "site-to-rhino::terrain" and meta["image"] == "ortho.jpg"
          and len(meta["corners"]) == 4 and set(meta["uv"]) == set("abcdef")
          and os.path.exists(os.path.join(out1, meta["image"])))
    check("crop: nothing is written into the skill folder",
          raises(lambda: ortho.main(["crop", tif, "--crs", "5186", "--out", os.path.join(ROOT, "x")] + site),
                 "outside the skill")
          and not os.path.exists(os.path.join(ROOT, "x")))

    out2 = os.path.join(work, "out_small")
    ortho.main(["crop", tif, "--crs", "5186", "--out", out2, "--max-px", "256"] + site)
    meta2, on2, _off = marked(out2)
    check("crop: --max-px shrinks the picture and the mark stays in place",
          max(meta2["width"], meta2["height"]) == 256 and on2 and meta2["pixel_size_m"] > meta["pixel_size_m"],
          "1 px = %.2f m" % meta2["pixel_size_m"])

    gtif = os.path.join(src, "tagged.tif")
    from PIL.TiffImagePlugin import ImageFileDirectory_v2
    ifd = ImageFileDirectory_v2()
    ifd[33550] = (a, -e, 0.0)
    ifd.tagtype[33550] = 12
    ifd[33922] = (0.0, 0.0, 0.0, c, f, 0.0)
    ifd.tagtype[33922] = 12
    ifd[34735] = (1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 5186)
    ifd.tagtype[34735] = 3
    im.save(gtif, tiffinfo=ifd)
    out3 = os.path.join(work, "out_geotiff")
    ortho.main(["crop", gtif, "--out", out3] + site)
    meta3, on3, off3 = marked(out3)
    check("crop: a GeoTIFF is read by its own tags, CRS included",
          on3 and off3 and meta3["source_crs"] == "EPSG:5186" and meta3["width"] == meta["width"])

    # A picture of a whole made-up sheet, larger than the sheet, with a mark at a known place.
    crs, g = "5186", 2.0
    west, south, east, north = ortho.sheet_bounds(fixtures.ORTHO_SHEET)
    mx, my = ortho.from_lonlat(crs, west + 0.3 * (east - west), south + 0.6 * (north - south))
    cx, cy = ortho.from_lonlat(crs, (west + east) / 2.0, (south + north) / 2.0)
    wide, tall = 1200, 1450
    sc, sr = (mx - cx) / g + wide / 2.0, (cy - my) / g + tall / 2.0
    sim = Image.new("RGB", (wide, tall), (128, 128, 128))
    ImageDraw.Draw(sim).rectangle([sc - 5, sr - 5, sc + 5, sr + 5], fill=(255, 0, 0))
    sdir = os.path.join(src, "sheet_by_number")
    os.makedirs(sdir, exist_ok=True)
    spath = os.path.join(sdir, "photo.tif")
    sim.save(spath)
    with open(os.path.join(sdir, "meta.xml"), "w", encoding="utf-8") as fh:
        fh.write(fixtures.ORTHO_XML.replace(">0.25<", ">2.0<"))
    ux, uy = ortho.transform(crs, "5179", mx, my)
    anchor5 = [math.floor(ux / 100) * 100.0, math.floor(uy / 100) * 100.0]
    lx, ly = ux - anchor5[0], uy - anchor5[1]
    place = ["--model-crs", "5179", "--anchor", str(anchor5[0]), str(anchor5[1]), "--extent"] + [
        str(v) for v in (lx - 100, ly - 100, lx + 100, ly + 100)]
    out5 = os.path.join(work, "out_sheet")
    ortho.main(["sheet", spath, "--out", out5, "--check", "%f,%f=%f,%f" % (sc, sr, lx, ly)] + place)
    with open(os.path.join(out5, "ortho.json"), encoding="utf-8") as fh:
        m5 = json.load(fh)
    pic5 = Image.open(os.path.join(out5, "ortho.jpg")).convert("RGB")
    at5 = pic5.getpixel((int((m5["uv"]["a"] * lx + m5["uv"]["b"] * ly + m5["uv"]["c"]) * m5["width"]),
                         int((1 - m5["uv"]["d"] * lx - m5["uv"]["e"] * ly - m5["uv"]["f"]) * m5["height"])))
    check("sheet: placed by the number and the metadata alone, the mark under its own coordinate",
          at5[0] > 200 and at5[1] < 80 and m5["sheet"]["check_errors_m"][0] < 0.01, m5["sheet"])
    check("sheet: a check point that does not fit stops it",
          raises(lambda: ortho.main(["sheet", spath, "--out", out5, "--check",
                                     "%f,%f=%f,%f" % (sc, sr, lx + 3, ly)] + place), "off by up to 3.00"))

    def sheet_run(*more):
        said = io.StringIO()
        with contextlib.redirect_stderr(said):
            ortho.main(["sheet", spath, "--out", out5] + list(more) + place)
        with open(os.path.join(out5, "ortho.json"), encoding="utf-8") as fh:
            return json.load(fh), said.getvalue()

    # Two points that both say: 1 m further east, 0.2 m south. The second lies 40 m beside the mark.
    px2 = [(v - w) / g for v, w in zip(ortho.transform("5179", crs, ux + 40.0, uy), (cx, cy))]
    c2, r2 = px2[0] + wide / 2.0, tall / 2.0 - px2[1]
    points = ["--check", "%f,%f=%f,%f" % (sc, sr, lx + 1.0, ly - 0.2), "--check", "%f,%f=%f,%f" % (c2, r2, lx + 41.0, ly - 0.2)]
    still, told = sheet_run(*points)
    check("sheet: the move the points have in common is printed and kept, over 0.5 m with a warning",
          near(still["sheet"]["common_shift_m"][0], 1.0, 0.01) and near(still["sheet"]["common_shift_m"][1], -0.2, 0.01)
          and not still["sheet"]["shifted"] and still["uv"] == m5["uv"] and "+1.00 east" in told and "WARNING" in told, told)
    moved, told = sheet_run("--shift", *points)

    def lands(meta, x, y):
        uv = meta["uv"]
        return (uv["a"] * x + uv["b"] * y + uv["c"]) * meta["width"], (uv["d"] * x + uv["e"] * y + uv["f"]) * meta["height"]

    picture = Image.open(os.path.join(out5, "ortho.jpg")).convert("RGB")
    u, v = lands(moved, lx + 1.0, ly - 0.2)
    check("sheet: --shift lays the mark where the points say", moved["sheet"]["shifted"] and "WARNING" not in told
          and max(moved["sheet"]["errors_after_shift_m"]) < 0.01 and picture.getpixel((int(u), int(moved["height"] - v)))[0] > 200
          and near(moved["uv"]["c"] - still["uv"]["c"], -still["uv"]["a"] + 0.2 * still["uv"]["b"], 0.011), told)
    check("sheet: one point is not enough for --shift", raises(lambda: sheet_run("--shift", *points[:2]), "two or more"))
    check("sheet: points that do not agree on a move are named", "do not agree" in sheet_run(
        "--shift", *points[:2], "--check", "%f,%f=%f,%f" % (c2, r2, lx + 39.0, ly))[1])
    check("sheet: without points it says that nothing was checked", "NOT CHECKED" in sheet_run()[1])
    os.remove(os.path.join(sdir, "meta.xml"))
    check("sheet: what nothing says is asked for", raises(lambda: ortho.main(["sheet", spath, "--out", out5] + place),
                                                           "--sheet"))

    bare = os.path.join(src, "bare.png")
    im.save(bare)
    x0, y0, x1, y1 = ctx["want"]
    pairs = []
    for x, y in ((x0, y0), (x1, y0), (x1, y1)):
        pc, pr = ctx["to_pixel"](x, y)
        pairs += ["--pair", "%.3f,%.3f=%.3f,%.3f" % (pc, pr, x, y)]
    out4 = os.path.join(work, "out_fit")
    ortho.main(["fit", bare, "--out", out4] + pairs + site)
    meta4, on4, off4 = marked(out4)
    check("fit: a picture without coordinates is placed by picked points", on4 and off4
          and meta4["fit"]["pairs"] == 3 and max(meta4["fit"]["errors_m"]) < 0.05, meta4["fit"])
    check("fit: a wrong pick stops it",
          raises(lambda: ortho.main(["fit", bare, "--out", out4, "--pair", "10,10=%f,%f" % (x1, y1)] + pairs + site),
                 "disagree"))
    check("crop: a picture without coordinates is refused",
          raises(lambda: ortho.main(["crop", bare, "--crs", "5186", "--out", out4] + site), "no georeference"))


def skill_caches():
    return sorted(d for d, _, _ in os.walk(ROOT) if os.path.basename(d) == "__pycache__")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--topo", help="a folder of the user's continuous digital topographic map (.shp files)")
    ap.add_argument("--cadastral", help="a folder of the user's continuous cadastral map")
    ap.add_argument("--query", help="a lot number that exists in the cadastral folder")
    ap.add_argument("--keep", action="store_true", help="keep the temp folder and print where it is")
    a = ap.parse_args(argv)

    work = tempfile.mkdtemp(prefix="site-to-rhino-")
    try:
        caches = skill_caches()
        print("[0] build")
        importer = build.build(os.path.join(work, "built"))[0]
        check("the importer is built with its dictionary", os.path.getsize(importer) > 30000)
        check("the unbuilt source refuses to run",
              raises(lambda: run(os.path.join(ROOT, "components", "1_importer.py"), folder=work), "build.py"))
        check("nothing may be built into the skill folder", raises(lambda: build.build(os.path.join(ROOT, "x"))))
        paths = fixtures.write_all(os.path.join(work, "fixture"))
        A, B2, S = component_checks(importer, paths["topo"], paths["cadastral"], fixtures.LOT,
                                     fixtures.FACTS, radius=50.0)
        old = run(importer, folder=paths["bessel"])
        check("an old Bessel file is warned about and not shifted (traps A2)", "Bessel" in old["info"])
        ctx = terrain_checks(A, S, fixtures.FACTS, work)
        parcel_checks(importer, A, B2, work)
        register_checks(A, work)
        picture_checks(ctx, work)
        check("the run left no __pycache__ in the skill folder", skill_caches() == caches)
        if a.topo:
            print("\n" + "=" * 60 + "\nthe user's own data")
            component_checks(importer, a.topo, a.cadastral, a.query)
    finally:
        if a.keep:
            print("\nkept: %s" % work)
        else:
            shutil.rmtree(work, ignore_errors=True)

    print("\n" + "=" * 60)
    if FAIL:
        print("FAILED %d:" % len(FAIL))
        for f in FAIL:
            print("   - %s" % f)
        return 1
    print("all passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
