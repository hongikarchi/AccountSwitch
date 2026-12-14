"""The four components on the REAL RhinoCommon, without a Rhino window.

selftest.py runs the component sources on stand-ins. This runs the same sources, unchanged, inside Rhino 8 loaded
into Python (Rhino.Inside) with a headless document, on the made-up map data of fixtures.py. It shows what the
stand-ins cannot: real extrusions (do the masses stand on Z = 0 and go up?), real closed solids, Rhino's own
triangulation, and a real document with the terrain mesh, its texture coordinates and its material.

    uv run --no-project --python 3.13 --with rhinoinside --with pythonnet --with numpy --with pillow python -X utf8 \
        rhino_check.py --out <folder outside the skill> [--rhino-system "C:\\Program Files\\Rhino 8\\System"]

It writes into --out: model.3dm (masses, site, terrain with the made-up picture), terrain.obj with terrain.mtl
(the terrain alone, with its texture coordinates, for a check in another program) and check.json.
It needs Rhino 8 on this PC and uses its licence; it opens no file of the user's and no window.

What it does NOT show: how a live Grasshopper canvas passes values into a script component (type hints,
references/traps.md C1 to C4), and the Value List that make_list builds. Only a canvas shows those.
"""
import argparse
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)

RESULT = {"checks": [], "failed": []}


def check(label, cond, detail=""):
    print("   %s  %s%s" % ("OK  " if cond else "FAIL", label, ("   " + str(detail)) if detail != "" else ""))
    RESULT["checks"].append({"label": label, "ok": bool(cond), "detail": str(detail)})
    if not cond:
        RESULT["failed"].append(label)


def site_model_extent(record):
    return record["terrain_extent_m"]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", required=True)
    ap.add_argument("--rhino-system", default=r"C:\Program Files\Rhino 8\System", help="Rhino 8's System folder")
    a = ap.parse_args(argv)
    out = os.path.abspath(a.out)
    if out == ROOT or out.startswith(ROOT + os.sep):
        sys.exit("--out must lie outside the skill folder")
    os.makedirs(out, exist_ok=True)

    import build
    import fixtures
    import ortho
    import rhino_host
    import site_model

    host = rhino_host.Host(a.rhino_system)
    Rhino, System, run, items = host.Rhino, host.System, host.run, host.items
    rg = Rhino.Geometry
    doc, us = host.new_document("mm"), rhino_host.UNITS["mm"][1]
    RESULT["rhino"] = host.version
    print("Rhino %s, headless document in %s" % (RESULT["rhino"], doc.ModelUnitSystem))

    comp = os.path.join(ROOT, "components")
    importer = build.build(os.path.join(out, "built"))[0]
    paths = fixtures.write_all(os.path.join(out, "fixture"))
    facts = fixtures.FACTS

    print("\n[1] importer")
    A = run(importer, folder=paths["topo"])
    B = run(importer, folder=paths["cadastral"], crs=A["epsg"], anchor=A["origin"])
    curves = [g for g in items(A["geo"]) if isinstance(g, rg.Curve)]
    check("real curves and points come out", len(curves) == 15 and len(items(A["geo"])) == 24,
          "%d curves of %d items" % (len(curves), len(items(A["geo"]))))
    check("attributes ride on the geometry too", curves[0].UserDictionary.Count > 3, curves[0].UserDictionary.Count)
    ring = [g for g in items(A["geo"]) if isinstance(g, rg.Curve) and g.IsClosed][0]
    check("a shapefile ring arrives clockwise (traps B1)",
          ring.ClosedCurveOrientation(rg.Plane.WorldXY) == rg.CurveOrientation.Clockwise)

    print("\n[2] parcel search")
    S = run(os.path.join(comp, "2_site.py"), parcel=B["geo"], parcel_attr=B["attr"], topo=A["geo"],
            topo_attr=A["attr"], query=[facts["lot"]], radius=50.0)
    check("the parcel, its building and the road", len(S["site"]) == 1 and len(S["bldg"]) == 1 and len(S["road"]) >= 1,
          "%d / %d / %d" % (len(S["site"]), len(S["bldg"]), len(S["road"])))
    amp = rg.AreaMassProperties.Compute(S["site"][0])
    check("the parcel's real area", abs(amp.Area / us / us - facts["site_area"]) < 0.01, "%.3f m2" % (amp.Area / us / us))

    print("\n[3] building masses")
    M = run(os.path.join(comp, "3_mass.py"), bldg=A["geo"], attr=A["attr"])
    solids = items(M["mass"])
    boxes = [b.GetBoundingBox(True) for b in solids]
    check("every mass is a closed solid", len(solids) == 7 and all(b.IsSolid for b in solids), len(solids))
    check("every mass stands on Z = 0 and goes up (traps B1)",
          all(abs(b.Min.Z) < 1e-6 and b.Max.Z > 1000.0 for b in boxes),
          "Z %.0f to %.0f mm" % (min(b.Min.Z for b in boxes), max(b.Max.Z for b in boxes)))
    check("the tallest is 15 storeys of flats, 43.5 m", abs(max(b.Max.Z for b in boxes) - 43500.0) < 1e-6)
    check("nothing failed", len(M["bad"]) == 0, list(M["bad"]))

    print("\n[4] terrain")
    T = run(os.path.join(comp, "4_terrain.py"), topo=A["geo"], topo_attr=A["attr"], site=S["site"], radius=100.0)
    extent = [float(v) for v in T["extent"]]
    mesh = T["mesh"]
    zs = [mesh.Vertices[i].Z / us for i in range(mesh.Vertices.Count)]
    check("Rhino's triangulation made a mesh", mesh.Vertices.Count > 100 and mesh.Faces.Count > 100 and mesh.IsValid,
          "%d vertices, %d faces" % (mesh.Vertices.Count, mesh.Faces.Count))
    def inner(i):                                        # not one of the points filled in along the edge
        x, y = mesh.Vertices[i].X / us, mesh.Vertices[i].Y / us
        return extent[0] + 1e-3 < x < extent[2] - 1e-3 and extent[1] + 1e-3 < y < extent[3] - 1e-3

    def on_grid(i):                                      # read from the surface between the contours
        return all(abs(v / us - round(v / us / 10.0) * 10.0) < 1e-3 for v in (mesh.Vertices[i].X, mesh.Vertices[i].Y))

    off = [(on_grid(i), abs(z - fixtures.hill_z(mesh.Vertices[i].X / us - facts["offset"][0],
                                                mesh.Vertices[i].Y / us - facts["offset"][1])))
           for i, z in enumerate(zs) if inner(i)]
    worst, between = (max(d for g, d in off if g == k) for k in (False, True))
    box = mesh.GetBoundingBox(True)
    check("the mesh fills the whole extent", abs(box.Min.X / us - extent[0]) < 1e-3
          and abs(box.Max.X / us - extent[2]) < 1e-3 and abs(box.Min.Y / us - extent[1]) < 1e-3
          and abs(box.Max.Y / us - extent[3]) < 1e-3)
    check("the grid between the contours stays within half their spacing of the hill", between < 2.5, "worst %.2f m" % between)
    check("every vertex of the map's own points has the hill's height", worst < 0.1 and "되돌리지 못했습니다" not in T["report"],
          "worst %.4f m (points added between a contour's vertices lie on its chords)" % worst)

    print("\n[5] the picture")
    from PIL import Image, ImageDraw
    px = 0.5
    cs = [ortho.transform("5179", "5186", fixtures.BASE_E + dx, fixtures.BASE_N + dy)
          for dx in (-20.0, fixtures.SHEET + 20.0) for dy in (-20.0, fixtures.SHEET + 20.0)]
    left, top = min(c[0] for c in cs), max(c[1] for c in cs)
    w, h = int((max(c[0] for c in cs) - left) / px) + 1, int((top - min(c[1] for c in cs)) / px) + 1
    to_pixel = ortho.georef_mapper("5179", A["origin"], "5186", (px, 0.0, left, 0.0, -px, top))
    im = Image.new("RGB", (w, h), (120, 150, 110))
    draw = ImageDraw.Draw(im)
    for k in range(0, w, 40):                            # a 20 m grid, so that a wrong turn or scale shows
        draw.line([(k, 0), (k, h)], fill=(150, 175, 140))
        draw.line([(0, k), (w, k)], fill=(150, 175, 140))
    ox, oy = facts["offset"]

    def poly(rect, colour):
        x, y, rw, rh = rect
        draw.polygon([to_pixel(ox + px_, oy + py_) for px_, py_ in
                      ((x, y), (x + rw, y), (x + rw, y + rh), (x, y + rh))], fill=colour)

    poly(fixtures.ROAD_AREA, (90, 90, 95))
    poly(fixtures.SITE_RECT, (235, 205, 80))             # the site's lot in yellow
    for b in fixtures.BUILDINGS:
        poly(b[4], (200, 60, 50))                        # building footprints in red
    src = os.path.join(out, "picture")
    os.makedirs(src, exist_ok=True)
    tif = os.path.join(src, "made_up_orthophoto.tif")
    im.save(tif)
    with open(os.path.join(src, "made_up_orthophoto.tfw"), "w", encoding="ascii") as f:
        f.write("%r\n0.0\n0.0\n%r\n%r\n%r\n" % (px, -px, left + px / 2.0, top - px / 2.0))
    odir = os.path.join(out, "ortho")
    ortho.main(["crop", tif, "--crs", "5186", "--model-crs", A["epsg"], "--anchor", str(A["origin"][0]),
                str(A["origin"][1]), "--extent"] + [str(v) for v in extent]
               + ["--out", odir, "--credit", "made-up picture, no real place"])
    T2 = run(os.path.join(comp, "4_terrain.py"), topo=A["geo"], topo_attr=A["attr"], site=S["site"], radius=100.0,
             ortho=os.path.join(odir, "ortho.json"), anchor=A["origin"], crs=A["epsg"], bake=True)
    mesh = T2["mesh"]
    with open(os.path.join(odir, "ortho.json"), encoding="utf-8") as f:
        meta = json.load(f)
    pic = Image.open(os.path.join(odir, meta["image"])).convert("RGB")
    check("one texture coordinate per vertex", mesh.TextureCoordinates.Count == mesh.Vertices.Count)
    cx, cy = ox + facts["site_centre"][0], oy + facts["site_centre"][1]
    best = min(range(mesh.Vertices.Count),
               key=lambda i: (mesh.Vertices[i].X / us - cx) ** 2 + (mesh.Vertices[i].Y / us - cy) ** 2)
    hits = 0
    for i in range(mesh.Vertices.Count):                 # the colour under each vertex against the drawn plan
        v, tc = mesh.Vertices[i], mesh.TextureCoordinates[i]
        x, y = v.X / us - ox, v.Y / us - oy
        sx, sy, sw, sh = fixtures.SITE_RECT
        on_lot = sx + 2 < x < sx + sw - 2 and sy + 2 < y < sy + sh - 2
        on_bld = any(b[4][0] - 2 < x < b[4][0] + b[4][2] + 2 and b[4][1] - 2 < y < b[4][1] + b[4][3] + 2
                     for b in fixtures.BUILDINGS)
        if on_lot and not on_bld:
            r, g, b_ = pic.getpixel((min(meta["width"] - 1, int(tc.X * meta["width"])),
                                     min(meta["height"] - 1, int((1.0 - tc.Y) * meta["height"]))))
            hits += 1 if (r > 200 and g > 170 and b_ < 130) else -1000
    check("vertices on the site's lot point at the yellow lot of the picture", hits > 0,
          "%d vertices; nearest to the centre: u %.4f v %.4f" % (hits, mesh.TextureCoordinates[best].X,
                                                              mesh.TextureCoordinates[best].Y))

    print("\n[6] the document")
    baked = [o for o in doc.Objects if o.Attributes.Name == "terrain"]
    check("bake put one terrain mesh on the layer the sidecar names", len(baked) == 1
          and doc.Layers[baked[0].Attributes.LayerIndex].FullPath == meta["layer"] == "site-to-rhino::terrain")
    mat = doc.Materials[baked[0].Attributes.MaterialIndex] if baked else None
    tex = mat.GetBitmapTexture() if mat else None
    check("its material shows the picture", tex is not None and os.path.basename(tex.FileName) == "ortho.jpg",
          tex.FileName if tex else "")

    def layer(name, colour):
        lay = Rhino.DocObjects.Layer()
        lay.Name = name
        lay.Color = System.Drawing.Color.FromArgb(*colour)
        return doc.Layers.Add(lay)

    for name, colour, geos in (("site-to-rhino mass", (230, 230, 230), solids),
                               ("site-to-rhino canopy", (160, 200, 230), items(M["canopy"])),
                               ("site-to-rhino site", (230, 60, 40), list(S["site"]))):
        at = Rhino.DocObjects.ObjectAttributes()
        at.LayerIndex = layer(name, colour)
        for g in geos:
            doc.Objects.Add(g, at)
    model = os.path.join(out, "model.3dm")
    check("the document is written", doc.Write3dmFile(model, Rhino.FileIO.FileWriteOptions())
          and os.path.getsize(model) > 10000, "%.0f KB" % (os.path.getsize(model) / 1e3))

    # The terrain alone as OBJ with its texture coordinates, written by hand: a plain, known format that
    # another program (Blender) reads, with no setting of an exporter in between.
    obj = os.path.join(out, "terrain.obj")
    with open(obj, "w", encoding="utf-8", newline="\n") as f:
        f.write("mtllib terrain.mtl\no terrain\n")
        for i in range(mesh.Vertices.Count):
            v = mesh.Vertices[i]
            f.write("v %.6f %.6f %.6f\n" % (v.X / us, v.Y / us, v.Z / us))        # metres from the anchor
        for i in range(mesh.TextureCoordinates.Count):
            tc = mesh.TextureCoordinates[i]
            f.write("vt %.8f %.8f\n" % (tc.X, tc.Y))
        f.write("usemtl ortho\n")
        for i in range(mesh.Faces.Count):
            fc = mesh.Faces[i]
            ids = [fc.A, fc.B, fc.C] + ([fc.D] if fc.IsQuad else [])
            f.write("f " + " ".join("%d/%d" % (k + 1, k + 1) for k in ids) + "\n")
    with open(os.path.join(out, "terrain.mtl"), "w", encoding="utf-8", newline="\n") as f:
        f.write("newmtl ortho\nKd 1 1 1\nmap_Kd ortho/ortho.jpg\n")

    RESULT["out"] = out
    RESULT["site_centre_m"] = [cx, cy]
    RESULT["terrain"] = {"vertices": mesh.Vertices.Count, "faces": mesh.Faces.Count,
                         "extent_m": extent, "picture": meta["image"], "uv": meta["uv"]}
    with open(os.path.join(out, "check.json"), "w", encoding="utf-8") as f:
        json.dump(RESULT, f, ensure_ascii=False, indent=1)
    doc.Dispose()

    print("\n[7] the model in one command (site_model.py)")
    one = os.path.join(out, "one")
    r = site_model.make(host, paths["topo"], [facts["lot"]], one, cadastral=paths["cadastral"], around=100.0,
                        force=True)
    check("it passes its own checks", not r["failed"], r["failed"])
    check("terrain, parcel, the building on it, the surroundings", r["counts"].get("terrain") == 1
          and r["counts"].get("site") == 1 and r["counts"].get("site building") == 1
          and r["counts"].get("building", 0) >= 4 and r["counts"].get("canopy") == 1, r["counts"])
    back = Rhino.FileIO.File3dm.Read(os.path.join(one, "site.3dm"))
    tall = [o for o in back.Objects if o.Attributes.Name == facts["building"]][0]
    x, y, w, h = fixtures.BUILDINGS[0][4]
    low = min(fixtures.hill_z(px_, py_) for px_ in (x, x + w) for py_ in (y, y + h))
    z0 = tall.Geometry.GetBoundingBox(True).Min.Z / us
    check("the building stands on the hill, at the lowest ground under it", abs(z0 - low) < 1.0,
          "%.2f m, the hill %.2f m" % (z0, low))
    check("map attributes travel as user text", tall.Attributes.GetUserString("층수") == "12"
          and tall.Attributes.GetUserString("_높이출처") == "추정: 층수 x 층고", tall.Attributes.GetUserString("_높이"))
    check("the CRS is the belt the map lies in, and is in the file with the anchor",
          back.Strings.GetValue("site-to-rhino\\crs") == "EPSG:5186",
          back.Strings.GetValue("site-to-rhino\\anchor"))

    def stopped(word, **kw):
        try:
            site_model.make(host, paths["topo"], kw.pop("q", [facts["lot"]]), one, cadastral=paths["cadastral"], **kw)
        except site_model.Stop as e:
            return word in str(e)
        return False

    check("a model that is there is not replaced without force", stopped("--force"))
    import shutil
    import subprocess
    if shutil.which("git"):
        repo = os.path.join(out, "저장소 repo")
        os.makedirs(os.path.join(repo, "대지 out"), exist_ok=True)
        subprocess.run(["git", "init", "-q", repo], check=True)
        files = [os.path.join(repo, "대지 out", f) for f in ("site.3dm", "register.json")]
        open_ = site_model.not_ignored(files)
        with open(os.path.join(repo, ".gitignore"), "w", encoding="utf-8") as f:
            f.write("/대지 out/\n")
        check("an output folder that git would take in is named, an ignored one is not",
              open_ == files and site_model.not_ignored(files) == [], open_)
        os.remove(os.path.join(repo, ".gitignore"))
    check("an anchor without its CRS is refused", stopped("needs --crs", name="none", anchor=facts["anchor"]))
    surface, (x0, y0) = site_model.Ground(host, T["mesh"]), (math.ceil(T["extent"][k] / 10.0) * 10.0 for k in (0, 1))
    lost = [(i, j) for i in range(10, 200, 10) for j in range(10, 200, 10) if surface.z((x0 + i) * us, (y0 + j) * us) is None]
    check("the ground is found exactly at the mesh's own vertices too", not lost, lost[:5])
    check("an unknown lot writes nothing", stopped("no parcel", q=["99999-1"], name="none")
          and stopped("no parcel for: 99999-1", q=[facts["lot"], "99999-1"], name="none")
          and not os.path.exists(os.path.join(one, "none.3dm")))
    flat = site_model.make(host, paths["topo"], [facts["lot"]], one, cadastral=paths["cadastral"], around=100.0,
                           name="flat", units="m", flat=True, force=True)
    check("flat, in metres: everything on Z = 0", not flat["failed"] and flat["seated"] == 0, flat["failed"])
    # a picture of one whole sheet without coordinates, placed in the same run: a red mark 1 m beside where the number puts it
    sheet = ortho.sheet_of(*ortho.to_lonlat("5179", fixtures.BASE_E + 160.0, fixtures.BASE_N + 145.0))
    b, g = ortho.sheet_bounds(sheet), 2.0
    corner = [ortho.from_lonlat("5186", px_, py_) for px_ in (b[0], b[2]) for py_ in (b[1], b[3])]
    wide, high = (int((max(c[k] for c in corner) - min(c[k] for c in corner)) / g) + 60 for k in (0, 1))
    centre = ortho.from_lonlat("5186", (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0)
    points = []
    im = Image.new("RGB", (wide, high), (120, 140, 110))
    for px_, py_ in ((160.0, 145.0), (200.0, 110.0)):
        e, n = ortho.transform("5179", "5186", fixtures.BASE_E + px_, fixtures.BASE_N + py_)
        c, rw = (e - 1.0 - centre[0]) / g + wide / 2.0, (centre[1] - n) / g + high / 2.0
        ImageDraw.Draw(im).rectangle([c - 4, rw - 4, c + 4, rw + 4], fill=(255, 0, 0))
        points.append("%r,%r=%r,%r" % (c, rw, facts["offset"][0] + px_, facts["offset"][1] + py_))
    photo = os.path.join(out, "photo")
    os.makedirs(photo, exist_ok=True)
    im.save(os.path.join(photo, "photo.tif"))
    with open(os.path.join(photo, "photo.xml"), "w", encoding="utf-8") as f:
        f.write(fixtures.ORTHO_XML.replace(">0.25<", ">2.0<").replace(fixtures.ORTHO_SHEET, sheet))
    asked = dict(cadastral=paths["cadastral"], around=100.0, crs="5179", force=True, picture=os.path.join(photo, "photo.tif"))
    bare = site_model.make(host, paths["topo"], [facts["lot"]], one, name="picture", **asked)
    laid = site_model.make(host, paths["topo"], [facts["lot"]], one, name="picture", picture_check=points, picture_shift=True,
                           views=True, **asked)
    seen = Image.open(os.path.join(one, "picture-top.png")).convert("RGB")
    ex = laid["terrain_extent_m"]
    pad = 0.03 * max(ex[2] - ex[0], ex[3] - ex[1])
    metre = seen.width / (ex[2] - ex[0] + 2 * pad)
    red, grass = (seen.getpixel((int((facts["offset"][0] + px_ - ex[0] + pad) * metre),
                                 int((ex[3] + pad - facts["offset"][1] - 110.0) * metre))) for px_ in (200.0, 215.0))
    check("from above the model shows the picture, each mark in its place", red[0] > 200 and red[1] < 60
          and abs(grass[1] - 140) < 8 and grass[0] < 140, "%s %s" % (red, grass))
    check("picture and model in one run, the picture moved onto the points", not laid["failed"] and laid["picture"]["shifted"]
          and abs(laid["picture"]["common_shift_m"][0] - 1.0) < 0.02 and not laid["picture_to_check"], laid["picture"])
    check("placed by its number alone: the run says that nobody checked it", not bare["failed"] and bare["picture_to_check"])
    textured = Rhino.FileIO.File3dm.Read(os.path.join(one, "picture.3dm"))
    mesh = [o.Geometry for o in textured.Objects if isinstance(o.Geometry, rg.Mesh)][0]
    check("the terrain in the file carries the picture", mesh.TextureCoordinates.Count == mesh.Vertices.Count
          and textured.AllMaterials.Count >= 1)
    import register
    real, register.ask = register.ask, fixtures.register_ask
    try:
        hr = site_model.make(host, paths["topo"], [facts["lot"]], one, cadastral=paths["cadastral"], around=100.0,
                             name="heights", heights=True, force=True, views=True)
    finally:
        register.ask = real
    objects = list(Rhino.FileIO.File3dm.Read(os.path.join(one, "heights.3dm")).Objects)
    tall = [o for o in objects if o.Attributes.Name == facts["building"]][0]
    box = tall.Geometry.GetBoundingBox(True)
    check("heights from the register stand in the model, the rest is marked as estimated", not hr["failed"]
          and abs((box.Max.Z - box.Min.Z) / us - 47.3) < 1e-6
          and hr["heights"]["found_by"] == {"필지": 2, "부속지번": 1} and hr["heights"]["walls"]["register"] == 3
          and hr["heights"]["wall_less"]["buildings"] == 1, hr["heights"])
    church = [o for o in objects if o.Attributes.Name == "새말교회"][0]
    box = church.Geometry.GetBoundingBox(True)
    import views
    top, axo = (Image.open(os.path.join(one, "heights-%s.png" % k)).convert("RGB") for k in ("top", "axo"))

    def count(im, colour, within=12):                    # pixels near a colour, the strip with the legend left out
        return sum(n for n, c in im.crop((0, 0, im.width, im.height - 84)).getcolors(1 << 24)
                   if all(abs(a - b_) <= within for a, b_ in zip(c, colour)))
    check("two pictures of the model without a window", hr["views"] == ["heights-top.png", "heights-axo.png"]
          and max(top.width, top.height - 84) >= views.WIDE - 2 and all(count(im, views.SITE) > 200 for im in (top, axo)),
          "%s %s" % (top.size, axo.size))
    lit = 0.62 + 0.38 * views.LIGHT[2] / math.sqrt(sum(v * v for v in views.LIGHT))
    roof = [int(v * lit) for v in site_model.LOOK]
    area = count(top, roof) * ((site_model_extent(hr)[2] - site_model_extent(hr)[0]) * 1.06 / top.width) ** 2
    check("the building in doubt is orange from above, as large as it is", abs(area - 18.0 * 14.0) < 0.12 * 18 * 14, "%.0f m2" % area)
    with open(os.path.join(one, "heights.txt"), encoding="utf-8") as f:
        told = f.read()
    check("a register height that may not be this building's is shown first, not used", len(hr["look_at"]) == 1
          and hr["look_at"][0]["newer_than_map"] and abs((box.Max.Z - box.Min.Z) / us - 4.5) < 1e-6
          and "66.0 m, 20층" in str(church.Attributes.GetUserString("_대장에_있는_다른높이"))
          and told.index("[먼저 볼 것]") < told.index("[지도]") and "2024년 자료로 보임" in told, hr["look_at"])
    with open(os.path.join(out, "check.json"), "w", encoding="utf-8") as f:
        json.dump(RESULT, f, ensure_ascii=False, indent=1)
    print("\n" + "=" * 60)
    print("FAILED %d: %s" % (len(RESULT["failed"]), RESULT["failed"]) if RESULT["failed"] else "all passed")
    print("written: %s" % out)
    return 1 if RESULT["failed"] else 0


if __name__ == "__main__":
    code = main()
    from rhino_host import Host
    Host.leave(code)
