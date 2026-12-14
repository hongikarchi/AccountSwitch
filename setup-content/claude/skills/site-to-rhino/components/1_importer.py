# =============================================================================
# Korean SHP importer -- continuous digital topographic map / continuous cadastral map,
# Korea 2000 plane coordinate systems
#
#   CRS   : reads each .prj and tells the system itself (5179 UTM-K, or the belts 5185, 5186,
#           5187, 5188). With crs empty nothing is reprojected: no rotation, no distortion.
#           With crs given everything is projected into that system (the same GRS80 /
#           Korea 2000 datum, so no datum shift; error below a millimetre).
#           Either way one anchor for the whole folder is subtracted, so layers never drift
#           apart.  >> To overlay two folders give both the same crs and anchor.
#   Names : carries a dictionary taken from the institute's "연속수치지형도 데이터 설명서
#           Ver 5.1.1" (107 layers, 66 attribute items, 503 code values, 423 unified codes)
#           and turns file names and abbreviations into Korean. Some cadastral fields too.
#   Pick  : switch make_list to True once and a Value List (check list) of this folder's
#           layers is made and wired to pick. The menu output, on a Panel, shows everything
#           the folder holds.
#   Attrs : kept twice: a JSON tree aligned 1:1 with geo, and each geometry's UserDictionary.
#           The .cpg is obeyed, so UTF-8 (topographic) and EUC-KR (cadastral) both read right.
#   No package is needed (shp, dbf, cpg and prj are parsed here).
#
#   * This file is the SOURCE. The dictionary is not in it: scripts/build.py packs
#     data/ngii_spec.json (zlib + base64) into the copy that is pasted into Grasshopper.
# =============================================================================
import os, re, glob, json, math, struct, base64, zlib

import Rhino
import Rhino.Geometry as rg
import scriptcontext as sc
import Grasshopper as gh
from Grasshopper import DataTree
from Grasshopper.Kernel.Data import GH_Path

_SPEC_B64 = "__SPEC_BLOB__"
if _SPEC_B64.startswith("__SPEC"):
    raise ValueError("이 파일은 사전이 들어가기 전의 원본입니다. 스킬 폴더의 scripts/build.py 로 "
                     "만든 1_importer.py 를 붙여 넣으세요.")
SPEC = json.loads(zlib.decompress(base64.b64decode(_SPEC_B64)).decode("utf-8"))
L_TAB, F_TAB, C_TAB, S_TAB = SPEC["layers"], SPEC["fields"], SPEC["codes"], SPEC["scls"]

# The cadastral map (LSMD_CONT_LDREG) is another product and not in the specification: its own table.
F_TAB.update({
    "PNU": "필지고유번호(19)", "JIBUN": "지번", "BCHK": "대장구분",
    "SGG_OID": "시군구 객체ID", "COL_ADM_SE": "제공기관 코드",
    "A0": "코드", "A1": "명칭", "A2": "구분",
    # What V-World's data API adds (scripts/parcels.py)
    "BONBUN": "본번", "BUBUN": "부번", "ADDR": "주소", "JIGA": "공시지가",
    "GOSI_YEAR": "기준년", "GOSI_MONTH": "기준월",
})
# Code tables of one field only (the global table stays clean: a value like "1" turns up everywhere)
FIELD_CODES = {"BCHK": {"1": "토지대장", "2": "임야대장"}}

GEOM_KR = {"A": "면", "L": "선", "P": "점"}
SCALE_KR = {"1": "1:1,000", "3": "1:5,000", "4": "1:25,000"}

# --- Korean plane systems (all TM on GRS80 / Korea 2000: no datum shift) ------
GRS80 = dict(a=6378137.0, f=1.0 / 298.257222101)
EPSG = {
    "5179": dict(name="UTM-K (통합)", lat0=38.0, lon0=127.5, k0=0.9996,
                 fe=1000000.0, fn=2000000.0),
    "5185": dict(name="서부원점", lat0=38.0, lon0=125.0, k0=1.0, fe=200000.0, fn=600000.0),
    "5186": dict(name="중부원점", lat0=38.0, lon0=127.0, k0=1.0, fe=200000.0, fn=600000.0),
    "5187": dict(name="동부원점", lat0=38.0, lon0=129.0, k0=1.0, fe=200000.0, fn=600000.0),
    "5188": dict(name="동해(울릉)원점", lat0=38.0, lon0=131.0, k0=1.0, fe=200000.0, fn=600000.0),
    "5178": dict(name="UTM-K (구, Bessel 아님)", lat0=38.0, lon0=127.5, k0=0.9996,
                 fe=1000000.0, fn=2000000.0),
}


def parse_prj(base):
    """.prj -> TM parameters and the EPSG code it matches. None when unreadable."""
    p = base + ".prj"
    if not os.path.exists(p):
        return None
    try:
        with open(p, "r", encoding="utf-8", errors="replace") as f:
            w = f.read()
    except Exception:
        return None

    def num(key, dflt=None):
        m = re.search(r'PARAMETER\s*\[\s*"%s"\s*,\s*([-\d.eE+]+)' % key, w, re.I)
        return float(m.group(1)) if m else dflt

    sph = re.search(r'SPHEROID\s*\[\s*"([^"]+)"', w, re.I)
    prm = dict(lat0=num("Latitude_Of_Origin", 38.0), lon0=num("Central_Meridian"),
               k0=num("Scale_Factor", 1.0), fe=num("False_Easting", 0.0),
               fn=num("False_Northing", 0.0))
    if prm["lon0"] is None or not re.search(r"Transverse_Mercator", w, re.I):
        return None
    prm["spheroid"] = sph.group(1) if sph else "?"
    prm["bessel"] = "bessel" in prm["spheroid"].lower()
    prm["epsg"] = ""
    for code, d in EPSG.items():
        if (abs(d["lon0"] - prm["lon0"]) < 1e-9 and abs(d["k0"] - prm["k0"]) < 1e-12
                and abs(d["fe"] - prm["fe"]) < 1e-6 and abs(d["fn"] - prm["fn"]) < 1e-6):
            prm["epsg"], prm["name"] = code, d["name"]
            break
    prm.setdefault("name", "사용자 정의 TM")
    prm["label"] = ("EPSG:%s %s" % (prm["epsg"], prm["name"])) if prm["epsg"] else \
                   ("TM CM=%g k0=%g FE=%g FN=%g" % (prm["lon0"], prm["k0"], prm["fe"], prm["fn"]))
    return prm


# Default kept for older callers (the topographic map)
CRS = dict(GRS80, **EPSG["5179"])

SHAPE_NAME = {0: "Null", 1: "Point", 3: "PolyLine", 5: "Polygon", 8: "MultiPoint",
              11: "PointZ", 13: "PolyLineZ", 15: "PolygonZ", 18: "MultiPointZ"}


# --- shapefile parsing (plain Python) ---------------------------------------
def read_cpg(base):
    p = base + ".cpg"
    if os.path.exists(p):
        try:
            with open(p, "r", encoding="ascii", errors="ignore") as f:
                enc = f.read().strip()
            if enc:
                return enc
        except Exception:
            pass
    return "utf-8"


def read_dbf(path, encoding):
    """-> (field_names, [record dict | None, ...]);  None = a record marked as deleted."""
    with open(path, "rb") as f:
        raw = f.read()
    nrec = struct.unpack_from("<I", raw, 4)[0]
    hlen = struct.unpack_from("<H", raw, 8)[0]
    rlen = struct.unpack_from("<H", raw, 10)[0]

    fields, off = [], 32
    while off + 32 <= hlen and raw[off] != 0x0D:
        fd = raw[off:off + 32]
        nm = fd[:11].split(b"\x00")[0].decode("ascii", "replace").strip()
        fields.append((nm, chr(fd[11]), fd[16], fd[17]))
        off += 32

    recs = []
    for i in range(nrec):
        s = hlen + i * rlen
        if s + rlen > len(raw):
            break
        rec = raw[s:s + rlen]
        if rec[:1] == b"*":
            recs.append(None)
            continue
        d, o = {}, 1
        for nm, ty, ln, dec in fields:
            v = rec[o:o + ln]
            o += ln
            try:
                t = v.decode(encoding, "replace").strip()
            except Exception:
                t = v.decode("latin-1", "replace").strip()
            if ty in "NF" and t:
                try:
                    d[nm] = int(t) if (dec == 0 and "." not in t) else float(t)
                except ValueError:
                    d[nm] = t
            elif ty == "L":
                d[nm] = t.upper() in ("Y", "T")
            else:
                d[nm] = t
        recs.append(d)
    return [f[0] for f in fields], recs


def read_shp(path):
    """-> (header_shape_type, bbox, [ [part[(x, y, z), ...], ...], ... ])"""
    with open(path, "rb") as f:
        raw = f.read()
    if len(raw) < 100 or struct.unpack_from(">i", raw, 0)[0] != 9994:
        raise ValueError("올바른 .shp 파일이 아닙니다: %s" % os.path.basename(path))

    htype = struct.unpack_from("<i", raw, 32)[0]
    bbox = struct.unpack_from("<4d", raw, 36)
    n, off, shapes = len(raw), 100, []

    while off + 8 <= n:
        clen = struct.unpack_from(">i", raw, off + 4)[0] * 2
        c = off + 8
        off = c + clen
        if clen <= 0 or c + clen > n:
            shapes.append([])
            continue
        st = struct.unpack_from("<i", raw, c)[0]

        if st == 0:
            shapes.append([])
        elif st in (1, 11, 21):                        # Point / PointZ / PointM
            x, y = struct.unpack_from("<2d", raw, c + 4)
            z = struct.unpack_from("<d", raw, c + 20)[0] if st == 11 else 0.0
            shapes.append([[(x, y, z)]])
        elif st in (8, 18, 28):                        # MultiPoint (+Z / +M)
            np_ = struct.unpack_from("<i", raw, c + 36)[0]
            xy = struct.unpack_from("<%dd" % (np_ * 2), raw, c + 40)
            zs = [0.0] * np_
            if st == 18:
                zs = list(struct.unpack_from("<%dd" % np_, raw, c + 40 + np_ * 16 + 16))
            shapes.append([[(xy[2 * i], xy[2 * i + 1], zs[i])] for i in range(np_)])
        elif st in (3, 5, 13, 15, 23, 25):             # PolyLine / Polygon (+Z / +M)
            nparts, npts = struct.unpack_from("<2i", raw, c + 36)
            po = c + 44
            parts = list(struct.unpack_from("<%di" % nparts, raw, po))
            xo = po + nparts * 4
            xy = struct.unpack_from("<%dd" % (npts * 2), raw, xo)
            zs = [0.0] * npts
            if st in (13, 15):
                zs = list(struct.unpack_from("<%dd" % npts, raw, xo + npts * 16 + 16))
            parts.append(npts)
            shapes.append([[(xy[2 * i], xy[2 * i + 1], zs[i])
                            for i in range(parts[k], parts[k + 1])]
                           for k in range(nparts)])
        else:
            shapes.append([])

    return htype, bbox, shapes


# --- TM forward and inverse (GRS80). One datum, so no datum shift ------------
def _meridian_arc(phi, a, f):
    n = f / (2.0 - f)
    B = a / (1.0 + n) * (1.0 + n * n / 4.0 + n ** 4 / 64.0)
    return B * (phi
                - (3.0 * n / 2.0 - 9.0 * n ** 3 / 16.0) * math.sin(2.0 * phi)
                + (15.0 * n * n / 16.0 - 15.0 * n ** 4 / 64.0) * math.sin(4.0 * phi)
                - (35.0 * n ** 3 / 48.0) * math.sin(6.0 * phi)
                + (315.0 * n ** 4 / 512.0) * math.sin(8.0 * phi))


def tm_fwd(lat, lon, C):
    """latitude, longitude -> plane coordinates (C: lat0/lon0/k0/fe/fn)"""
    a, f = GRS80["a"], GRS80["f"]
    e2 = f * (2.0 - f)
    ep2 = e2 / (1.0 - e2)
    p, l = math.radians(lat), math.radians(lon)
    p0, l0 = math.radians(C["lat0"]), math.radians(C["lon0"])
    N = a / math.sqrt(1.0 - e2 * math.sin(p) ** 2)
    T = math.tan(p) ** 2
    Cc = ep2 * math.cos(p) ** 2
    A = (l - l0) * math.cos(p)
    M, M0 = _meridian_arc(p, a, f), _meridian_arc(p0, a, f)
    x = C["k0"] * N * (A + (1.0 - T + Cc) * A ** 3 / 6.0
                       + (5.0 - 18.0 * T + T * T + 72.0 * Cc - 58.0 * ep2) * A ** 5 / 120.0) + C["fe"]
    y = C["k0"] * (M - M0 + N * math.tan(p) * (
        A * A / 2.0 + (5.0 - T + 9.0 * Cc + 4.0 * Cc * Cc) * A ** 4 / 24.0
        + (61.0 - 58.0 * T + T * T + 600.0 * Cc - 330.0 * ep2) * A ** 6 / 720.0)) + C["fn"]
    return x, y


def tm_inv(x, y, C):
    """plane coordinates -> latitude, longitude"""
    return _tm_inverse_impl(x, y, C)


def tm_inverse(x, y, C=None):
    return _tm_inverse_impl(x, y, C or CRS)


def _tm_inverse_impl(x, y, CRS):
    a, f = GRS80["a"], GRS80["f"]
    e2 = f * (2.0 - f)
    ep2 = e2 / (1.0 - e2)
    p0 = math.radians(CRS["lat0"])
    n = f / (2.0 - f)
    B = a / (1.0 + n) * (1.0 + n * n / 4.0 + n ** 4 / 64.0)
    m0 = B * (p0 - (3.0 * n / 2.0 - 9.0 * n ** 3 / 16.0) * math.sin(2.0 * p0)
              + (15.0 * n * n / 16.0 - 15.0 * n ** 4 / 64.0) * math.sin(4.0 * p0)
              - (35.0 * n ** 3 / 48.0) * math.sin(6.0 * p0))
    M = (y - CRS["fn"]) / CRS["k0"] + m0
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
    mu = M / (a * (1.0 - e2 / 4.0 - 3.0 * e2 * e2 / 64.0 - 5.0 * e2 ** 3 / 256.0))
    p1 = (mu + (3.0 * e1 / 2.0 - 27.0 * e1 ** 3 / 32.0) * math.sin(2.0 * mu)
          + (21.0 * e1 * e1 / 16.0 - 55.0 * e1 ** 4 / 32.0) * math.sin(4.0 * mu)
          + (151.0 * e1 ** 3 / 96.0) * math.sin(6.0 * mu)
          + (1097.0 * e1 ** 4 / 512.0) * math.sin(8.0 * mu))
    C1, T1 = ep2 * math.cos(p1) ** 2, math.tan(p1) ** 2
    N1 = a / math.sqrt(1.0 - e2 * math.sin(p1) ** 2)
    R1 = a * (1.0 - e2) / (1.0 - e2 * math.sin(p1) ** 2) ** 1.5
    D = (x - CRS["fe"]) / (N1 * CRS["k0"])
    lat = p1 - (N1 * math.tan(p1) / R1) * (
        D * D / 2.0
        - (5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * C1 * C1 - 9.0 * ep2) * D ** 4 / 24.0
        + (61.0 + 90.0 * T1 + 298.0 * C1 + 45.0 * T1 * T1
           - 252.0 * ep2 - 3.0 * C1 * C1) * D ** 6 / 720.0)
    lon = math.radians(CRS["lon0"]) + (
        D - (1.0 + 2.0 * T1 + C1) * D ** 3 / 6.0
        + (5.0 - 2.0 * C1 + 28.0 * T1 - 3.0 * C1 * C1
           + 8.0 * ep2 + 24.0 * T1 * T1) * D ** 5 / 120.0) / math.cos(p1)
    return math.degrees(lat), math.degrees(lon)


# --- file name to words: N3A_A0010000 -> 교통 · 도로경계 (면) -----------------
def describe(fname):
    """-> dict(file, scale, geom, code, cat, name, label, key)"""
    d = {"file": fname, "scale": "", "geom": "", "code": "",
         "cat": "", "name": fname, "label": fname}
    m = re.match(r"^N([134])([PLA])_([A-H]\d{7})$", fname.upper())
    if m:
        d["scale"], d["geom"], d["code"] = m.group(1), m.group(2), m.group(3)
        spec = L_TAB.get(d["code"])
        if spec:
            d["cat"], d["name"] = spec["cat"], spec["name"]
            d["label"] = "%s · %s (%s)" % (spec["cat"], spec["name"],
                                           GEOM_KR.get(d["geom"], "?"))
        else:
            d["label"] = "%s (설명서 미등재 · %s)" % (fname, GEOM_KR.get(d["geom"], "?"))
    d["key"] = ("%s|%s|%s|%s|%s|%s" % (fname, d["code"], d["cat"], d["name"],
                                       GEOM_KR.get(d["geom"], ""), d["label"])
                ).lower().replace(" ", "")
    return d


def decode_value(fid, val):
    """A code value as 'code (Korean)'. Anything that is no code stays as it is."""
    if not isinstance(val, str) or not val:
        return val
    if fid in FIELD_CODES:
        kr = FIELD_CODES[fid].get(val)
    elif fid == "SCLS":
        kr = S_TAB.get(val)
    else:
        kr = C_TAB.get(val) or S_TAB.get(val)
    return ("%s (%s)" % (val, kr)) if kr else val


def lookup_code(fid, val):
    """For menu: the same rule as decode_value, the Korean only."""
    if fid in FIELD_CODES:
        return FIELD_CODES[fid].get(val)
    if fid == "SCLS":
        return S_TAB.get(val)
    return C_TAB.get(val) or S_TAB.get(val)


# --- inputs -----------------------------------------------------------------
if not folder or not str(folder).strip():
    raise ValueError("folder 를 지정하세요 - .shp 들이 있는 폴더, 또는 .shp 파일 하나의 경로")

_f = str(folder).strip().strip('"')
root = os.path.dirname(_f) if _f.lower().endswith(".shp") else _f
if not os.path.isdir(root):
    raise ValueError("폴더를 찾을 수 없습니다: %s" % root)

all_shp = sorted(glob.glob(os.path.join(root, "*.shp")))
if not all_shp:
    raise ValueError(".shp 파일이 하나도 없습니다: %s" % root)

catalog = [describe(os.path.basename(p)[:-4]) for p in all_shp]
for c in catalog:
    c["prj"] = parse_prj(os.path.join(root, c["file"]))

# --- target CRS -------------------------------------------------------------
_req = re.sub(r"(?i)^epsg[:\s]*", "", str(crs).strip()) if crs else ""
if _req:
    if _req not in EPSG:
        raise ValueError("crs 는 %s 중 하나여야 합니다 (비워두면 폴더의 .prj 를 그대로 씁니다)"
                         % ", ".join(sorted(EPSG)))
    TGT = dict(EPSG[_req], epsg=_req)
    TGT["label"] = "EPSG:%s %s" % (_req, TGT["name"])
    tgt_src = "crs 입력으로 지정"
else:
    _have = [c["prj"] for c in catalog if c["prj"]]
    if not _have:
        raise ValueError(".prj 를 읽을 수 없어 좌표계를 알 수 없습니다.\n"
                         "crs 입력으로 지정하세요 (5179 / 5185 / 5186 / 5187 / 5188)")
    TGT = _have[0]
    tgt_src = "폴더의 .prj 그대로 (재투영 없음)"

_bessel = sorted({c["file"] for c in catalog if c["prj"] and c["prj"]["bessel"]})
_noprj = sorted({c["file"] for c in catalog if not c["prj"]})


def same_crs(s):
    return s is not None and all(
        abs(s[k] - TGT[k]) < (1e-12 if k == "k0" else 1e-6)
        for k in ("lat0", "lon0", "k0", "fe", "fn"))


def make_xform(s):
    """Converter from s to TGT. None when they are the same system (nothing is converted)."""
    if same_crs(s) or s is None:
        return None
    def _t(x, y, _s=s):
        la, lo = tm_inv(x, y, _s)
        return tm_fwd(la, lo, TGT)
    return _t


# The anchor comes from the WHOLE folder, so changing pick never moves the coordinates.
# Between systems the sheet turns, so all four bbox corners are converted before the minimum is taken.
_cx, _cy = [], []
for c in catalog:
    with open(os.path.join(root, c["file"] + ".shp"), "rb") as f:
        x0, y0, x1, y1 = struct.unpack_from("<4d", f.read(100), 36)
    t = make_xform(c["prj"])
    for px, py in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
        if t:
            px, py = t(px, py)
        _cx.append(px)
        _cy.append(py)
gx, gy = min(_cx), min(_cy)

if anchor and len(anchor) >= 2:
    ax, ay = float(anchor[0]), float(anchor[1])
    anchor_src = "사용자 지정"
else:
    ax = math.floor(gx / 100.0) * 100.0
    ay = math.floor(gy / 100.0) * 100.0
    anchor_src = "자동 - 폴더 전체 최소 모서리를 100 m 단위로 내림"

# pick: file name, unified code, Korean feature name, category or label, matched in part
want = [str(s).strip().lower().replace(" ", "") for s in (pick or []) if str(s).strip()]
sel = [i for i, c in enumerate(catalog) if not want or any(w in c["key"] for w in want)]
if not sel:
    raise ValueError("pick 에 맞는 레이어가 없습니다: %s\n(menu 출력에서 넣을 수 있는 값을 확인하세요)"
                     % ", ".join(want))

DECODE = decode is not False
us = 1.0 if doc_units is False else Rhino.RhinoMath.UnitScale(
    Rhino.UnitSystem.Meters, sc.doc.ModelUnitSystem)
tol = max(sc.doc.ModelAbsoluteTolerance, 1e-9)

# --- build ------------------------------------------------------------------
geo = DataTree[object]()
attr = DataTree[object]()
fields = DataTree[object]()
layer, notes, crs_warn = [], [], []
n_feat = n_geo = n_multi = n_skip = 0
seen = {}          # per layer {field id: {raw value: count}}, for menu's list of code values

for bi, ci in enumerate(sel):
    cat = catalog[ci]
    path = os.path.join(root, cat["file"] + ".shp")
    base = path[:-4]
    xf = make_xform(cat["prj"])
    if cat["prj"] is None:
        crs_warn.append("%s (.prj 없음 - 좌표를 그대로 사용)" % cat["file"])
    elif cat["prj"]["bessel"]:
        crs_warn.append("%s (%s - Bessel 데이텀, 데이텀 변환 미적용)"
                        % (cat["file"], cat["prj"]["spheroid"]))
    elif xf:
        crs_warn.append("%s (%s -> %s 재투영)"
                        % (cat["file"], cat["prj"]["label"], TGT["label"]))

    htype, _bbox, shapes = read_shp(path)
    dbf = base + ".dbf"
    fnames, recs = read_dbf(dbf, read_cpg(base)) if os.path.exists(dbf) else ([], [])

    pth = GH_Path(bi)
    layer.append(cat["label"])
    for fn in fnames:
        fields.Add(F_TAB.get(fn.upper(), fn) if DECODE else fn, pth)

    tally = seen.setdefault(ci, {})
    closed = htype in (5, 15, 25)
    made = 0

    for si, parts in enumerate(shapes):
        rec = recs[si] if si < len(recs) else None
        if rec is None and si < len(recs):
            continue
        n_feat += 1
        if len(parts) > 1:
            n_multi += 1

        for k, v in (rec or {}).items():
            if v != "" and v is not None:
                t = tally.setdefault(k.upper(), {})
                t[v] = t.get(v, 0) + 1

        for pi, ring in enumerate(parts):
            if not ring:
                continue
            if len(ring) == 1:
                x, y, z = ring[0]
                if xf:
                    x, y = xf(x, y)
                g = rg.Point3d((x - ax) * us, (y - ay) * us, z * us)
            else:
                pl = rg.Polyline()
                for x, y, z in ring:
                    if xf:
                        x, y = xf(x, y)
                    p = rg.Point3d((x - ax) * us, (y - ay) * us, z * us)
                    if pl.Count == 0 or pl[pl.Count - 1].DistanceTo(p) > tol:
                        pl.Add(p)
                if closed and pl.Count > 2 and pl[0].DistanceTo(pl[pl.Count - 1]) > tol:
                    pl.Add(pl[0])
                if pl.Count < 2:
                    n_skip += 1
                    continue
                g = rg.PolylineCurve(pl)

            meta = {}
            for k, v in (rec or {}).items():
                fid = k.upper()
                if DECODE:
                    meta[F_TAB.get(fid, k)] = decode_value(fid, v)
                else:
                    meta[k] = v
            meta["_레이어" if DECODE else "_layer"] = cat["label"] if DECODE else cat["file"]
            meta["_파일" if DECODE else "_file"] = cat["file"]
            meta["_fid"] = si
            if len(parts) > 1:
                meta["_part"] = pi
            if len(ring) == 1:
                # A point's place travels in the attributes too, so that a component downstream
                # can read point layers from strings alone (4_terrain reads spot heights so).
                meta["_xyz"] = [g.X, g.Y, g.Z]

            if isinstance(g, rg.GeometryBase):
                ud = g.UserDictionary
                for k, v in meta.items():
                    try:
                        # Not ud.Set(...): choosing among its overloads gets slower with every
                        # call, and a whole map sheet then takes minutes (traps F6).
                        ud[str(k)] = "" if v is None else str(v)
                    except Exception:
                        pass

            geo.Add(g, pth)
            attr.Add(json.dumps(meta, ensure_ascii=False), pth)
            made += 1
            n_geo += 1

    notes.append("  {%d} %-14s %-22s %-9s %5d -> %5d"
                 % (bi, cat["file"], cat["label"], SHAPE_NAME.get(htype, str(htype)),
                    len(shapes), made))


# --- the Value List (runs once when make_list is switched to True) -----------
vl_note = ""
try:
    _comp = ghenv.Component
    _pick_idx = [i for i, p in enumerate(_comp.Params.Input) if p.NickName == "pick"][0]
    _sig = "|".join(c["file"] for c in catalog)
    _key = "ngii_vl_%s" % _comp.InstanceGuid

    def _build_value_list(_doc=None):
        VL = gh.Kernel.Special.GH_ValueList
        tgt = None
        for s in _comp.Params.Input[_pick_idx].Sources:
            if isinstance(s, VL):
                tgt = s
                break
        fresh = tgt is None
        if fresh:
            tgt = VL()
            tgt.CreateAttributes()
        tgt.Name = "Value List"
        tgt.NickName = "레이어 선택"
        tgt.ListMode = gh.Kernel.Special.GH_ValueListMode.CheckList
        tgt.ListItems.Clear()
        for c in catalog:
            it = gh.Kernel.Special.GH_ValueListItem(c["label"], '"%s"' % c["file"])
            it.Selected = True          # all ticked at first; the user unticks what is not needed
            tgt.ListItems.Add(it)
        if fresh:
            import System.Drawing as sd
            pv = _comp.Attributes.Pivot
            tgt.Attributes.Pivot = sd.PointF(pv.X - 300.0, pv.Y + 10.0)
            ghenv.Component.OnPingDocument().AddObject(tgt, False)
            _comp.Params.Input[_pick_idx].AddSource(tgt)
        tgt.ExpireSolution(True)

    if make_list and sc.sticky.get(_key) != _sig:
        sc.sticky[_key] = _sig            # no re-entry: made once per folder
        _gdoc = _comp.OnPingDocument()
        try:
            _gdoc.ScheduleSolution(
                10, gh.Kernel.GH_Document.GH_ScheduleDelegate(_build_value_list))
        except Exception:
            _build_value_list()
        vl_note = "Value List '레이어 선택' 을 만들어 pick 에 연결했습니다 (%d개 항목)." % len(catalog)
    elif make_list:
        vl_note = "Value List 는 이미 이 폴더 기준으로 만들어져 있습니다."
except Exception as _e:
    if make_list:
        vl_note = "Value List 자동 생성 실패 (%s: %s) - menu 의 값을 pick 에 직접 넣어 쓰세요." \
                  % (type(_e).__name__, _e)


# --- menu: what this folder holds and what each attribute means --------------
sel_set = set(sel)
m = ["=" * 78,
     "이 폴더의 레이어  (%d개, ● = 지금 불러온 것)" % len(catalog),
     "   %s" % root,
     "=" * 78,
     "   pick 에 넣을 값   분류 · 지형지물 (형태)              축척       피처  좌표계"]
for i, c in enumerate(catalog):
    _dbf = os.path.join(root, c["file"] + ".dbf")
    nrec = 0
    if os.path.exists(_dbf):
        with open(_dbf, "rb") as f:
            nrec = struct.unpack_from("<I", f.read(8), 4)[0]
    _cr = c["prj"]["label"] if c["prj"] else ".prj 없음"
    if c["prj"] and not same_crs(c["prj"]):
        _cr += "  -> 재투영"
    m.append(" %s %-15s %-34s %-9s %5d  %s"
             % ("●" if i in sel_set else " ", c["file"], c["label"],
                SCALE_KR.get(c["scale"], "?"), nrec, _cr))
m += ["",
      "   pick 에는 파일명 말고 한글도 됩니다 - '건물', '도로중심선', '인도',",
      "   분류만 줘도 됩니다 - '교통' / '건물' / '시설' / '식생' / '수계' / '지형' / '경계' / '주기'.",
      "   비워두면 폴더 전체를 불러옵니다.",
      ""]

m += ["=" * 78, "불러온 레이어의 속성 항목 (약어 -> 뜻, 실제 들어있는 값)", "=" * 78]
for bi, ci in enumerate(sel):
    c = catalog[ci]
    m.append("")
    m.append("{%d}  %s   [%s]" % (bi, c["label"], c["file"]))
    dbf = os.path.join(root, c["file"] + ".dbf")
    if not os.path.exists(dbf):
        m.append("      (.dbf 없음)")
        continue
    fnames, _ = read_dbf(dbf, read_cpg(dbf[:-4]))
    for fn in fnames:
        fid = fn.upper()
        kr = F_TAB.get(fid, "(설명서 미등재)")
        vals = seen.get(ci, {}).get(fid, {})
        if not vals:
            tail = "-  (전부 비어 있음)"
        elif fid in ("UFID", "FMTA", "GID"):
            # object identifiers: listing their values says nothing
            tail = "식별자 · 고유값 %d종" % len(vals)
        elif all(isinstance(v, (int, float)) for v in vals):
            lo, hi = min(vals), max(vals)
            tail = "숫자 · %g ~ %g  (값 있는 피처 %d개)" % (lo, hi, sum(vals.values()))
        else:
            top = sorted(vals.items(), key=lambda kv: -kv[1])
            dec, shown = [], 0
            for v, cnt in top:
                k2 = lookup_code(fid, v)
                lim = 8 if k2 else 5
                if shown >= lim:
                    break
                dec.append("%s=%s(%d)" % (v, k2, cnt) if k2 else "%s(%d)" % (v, cnt))
                shown += 1
            tail = "  ".join(dec)
            if len(vals) > shown:
                tail += "  ... 외 %d종" % (len(vals) - shown)
        m.append("      %-6s %-18s %s" % (fn, kr, tail))
if vl_note:
    m += ["", "=" * 78, vl_note]
menu = "\n".join(m)


# --- info -------------------------------------------------------------------
# These two outputs are wired into another importer to share CRS and anchor:
#   A.origin -> B.anchor,  A.epsg -> B.crs   two wires, and two folders overlay exactly.
origin = [ax, ay]
epsg = TGT.get("epsg", "")

_cxm, _cym = (gx + max(_cx)) / 2.0, (gy + max(_cy)) / 2.0
alat, alon = tm_inv(ax, ay, TGT)
clat, clon = tm_inv(_cxm, _cym, TGT)
conv = math.degrees(math.atan(math.tan(math.radians(clon - TGT["lon0"]))
                              * math.sin(math.radians(clat))))
kfac = TGT["k0"] * (1.0 + ((_cxm - TGT["fe"]) / 6371000.0) ** 2 / 2.0)

info = "\n".join([
    "좌표계   %s   (%s)" % (TGT["label"], tgt_src),
    "         평행이동만 적용 - 이 좌표계 기준 회전 0, 스케일 왜곡 0",
    "폴더     %s" % root,
    "레이어   %d / %d 개 로드   (속성 해석 %s)"
    % (len(sel), len(catalog), "켜짐" if DECODE else "꺼짐"),
    "앵커     E %.1f   N %.1f   (%s)" % (ax, ay, anchor_src),
    "         = 위도 %.7f   경도 %.7f" % (alat, alon),
    "         >> 다른 폴더를 같은 자리에 겹치려면 이 컴포넌트의 origin -> 저쪽 anchor,",
    "            epsg -> 저쪽 crs 로 연결하세요. 두 선이면 정확히 포개집니다.",
    "단위     1 m -> %g doc unit  (%s)" % (us, sc.doc.ModelUnitSystem),
    "피처     %d 개 -> 지오메트리 %d 개   (multipart %d, skip %d)"
    % (n_feat, n_geo, n_multi, n_skip),
    "격자     수렴각 %.4f deg,  축척계수 %.6f   (지상거리 = 격자거리 / %.6f)"
    % (conv, kfac, kfac),
    "",
    "브랜치   파일           레이어                 형태       피처 -> 지오메트리",
] + notes
    + (["", "좌표계 처리"] + ["  " + w for w in crs_warn] if crs_warn else [])
    + (["", "!! Bessel 데이텀(구 좌표계) 파일이 있습니다: " + ", ".join(_bessel),
        "   Korea 2000 계열과 100~200 m 어긋납니다. 데이텀 변환은 적용하지 않았으니",
        "   원본을 Korea 2000 계열로 변환해서 다시 받으세요."] if _bessel else [])
    + (["", "!! .prj 가 없어 좌표계를 알 수 없는 파일: " + ", ".join(_noprj)]
       if _noprj else []))
