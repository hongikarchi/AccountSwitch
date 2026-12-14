"""Made-up map data in the schema of the real products, for tests that run on any PC.

Nothing here is the institute's data: the place, the lots, the buildings and the hill are invented. Only the file
names, the field names, the code values, the CRS of each product and the text encoding follow the real products
(continuous digital topographic map: EPSG:5179, UTF-8; continuous cadastral map: EPSG:5186, EUC-KR), because those
are what the components must get right.

    python -X utf8 fixtures.py <out dir>      writes <out>/topo, <out>/cadastral and <out>/bessel

    from fixtures import write_all, FACTS     the numbers the tests compare against
"""
import math
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)
import ortho                                             # noqa: E402  (the same TM formulas, written separately)

# The made-up map sheet: 600 x 600 m, lower-left corner at this EPSG:5179 coordinate.
BASE_E, BASE_N = 955230.0, 1952170.0
SHEET = 600.0
HILL = dict(x=300.0, y=300.0, base=40.0, height=30.0, sigma=150.0)      # a round hill, top at 70 m

LOT = "45-6"
DONG = "새말동2가"                                       # a made-up neighbourhood whose name holds a digit
DONG_CODE = "9999010100"                                 # a made-up 10-digit legal-dong code
PNU = DONG_CODE + "1" + "0045" + "0006"
BUILDING = "한빛빌딩"

WKT_TM = ('PROJCS["%s",GEOGCS["GCS_Korea_2000",DATUM["D_Korea_2000",SPHEROID["%s",%s,%s]],'
          'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],'
          'PARAMETER["False_Easting",%.1f],PARAMETER["False_Northing",%.1f],PARAMETER["Central_Meridian",%.1f],'
          'PARAMETER["Scale_Factor",%s],PARAMETER["Latitude_Of_Origin",38.0],UNIT["Meter",1.0]]')
PRJ = {
    "5179": WKT_TM % ("Korea_2000_Korea_Unified_Coordinate_System", "GRS_1980", "6378137.0", "298.257222101",
                      1000000.0, 2000000.0, 127.5, "0.9996"),
    "5186": WKT_TM % ("Korea_2000_Korea_Central_Belt_2010", "GRS_1980", "6378137.0", "298.257222101",
                      200000.0, 600000.0, 127.0, "1.0"),
    "bessel": WKT_TM % ("Korean_1985_Modified_Korea_Central_Belt", "Bessel_1841", "6377397.155", "299.1528128",
                        200000.0, 500000.0, 127.0028902777778, "1.0"),
}


def hill_z(x, y):
    d2 = (x - HILL["x"]) ** 2 + (y - HILL["y"]) ** 2
    return HILL["base"] + HILL["height"] * math.exp(-d2 / (2.0 * HILL["sigma"] ** 2))


# --- writers ------------------------------------------------------------------------------------------------------
def _dbf(path, fields, rows, encoding):
    """fields: (name, 'C' or 'N', length, decimals)."""
    rlen = 1 + sum(f[2] for f in fields)
    head = struct.pack("<BBBBIHH20x", 3, 126, 12, 10, len(rows), 32 + 32 * len(fields) + 1, rlen)
    for name, kind, length, dec in fields:
        head += struct.pack("<11sc4xBB14x", name.encode("ascii"), kind.encode("ascii"), length, dec)
    body = b""
    for row in rows:
        body += b" "
        for (name, kind, length, dec), v in zip(fields, row):
            if kind == "N":
                t = "" if v is None else (("%%.%df" % dec) % v if dec else "%d" % v)
                body += t.rjust(length).encode("ascii")[:length]
            else:
                raw = ("" if v is None else str(v)).encode(encoding)[:length]
                body += raw + b" " * (length - len(raw))
    with open(path, "wb") as f:
        f.write(head + b"\x0d" + body + b"\x1a")


def _shp(base, shape_type, shapes):
    """shapes: for points [(x, y)] (one point each); otherwise a list of parts, each a list of (x, y)."""
    recs, xs, ys = [], [], []
    for i, parts in enumerate(shapes):
        if shape_type == 1:
            x, y = parts[0]
            content = struct.pack("<i2d", 1, x, y)
            px, py = [x], [y]
        else:
            pts = [p for part in parts for p in part]
            px, py = [p[0] for p in pts], [p[1] for p in pts]
            starts, n = [], 0
            for part in parts:
                starts.append(n)
                n += len(part)
            content = struct.pack("<i4d2i", shape_type, min(px), min(py), max(px), max(py), len(parts), len(pts))
            content += struct.pack("<%di" % len(parts), *starts)
            content += b"".join(struct.pack("<2d", x, y) for x, y in pts)
        xs += px
        ys += py
        recs.append(struct.pack(">2i", i + 1, len(content) // 2) + content)
    body = b"".join(recs)

    def header(total_bytes):
        return (struct.pack(">i5i", 9994, 0, 0, 0, 0, 0) + struct.pack(">i", total_bytes // 2)
                + struct.pack("<2i", 1000, shape_type)
                + struct.pack("<8d", min(xs), min(ys), max(xs), max(ys), 0.0, 0.0, 0.0, 0.0))

    with open(base + ".shp", "wb") as f:
        f.write(header(100 + len(body)) + body)
    index, off = b"", 50
    for r in recs:
        index += struct.pack(">2i", off, (len(r) - 8) // 2)
        off += len(r) // 2
    with open(base + ".shx", "wb") as f:
        f.write(header(100 + len(index)) + index)


def layer(folder, name, shape_type, shapes, fields, rows, prj, cpg):
    os.makedirs(folder, exist_ok=True)
    base = os.path.join(folder, name)
    _shp(base, shape_type, shapes)
    _dbf(base + ".dbf", fields, rows, "euc-kr" if cpg.upper() == "EUC-KR" else "utf-8")
    with open(base + ".prj", "w", encoding="ascii") as f:
        f.write(PRJ[prj])
    with open(base + ".cpg", "w", encoding="ascii") as f:
        f.write(cpg)


def rect_cw(x, y, w, h):
    """A closed ring, clockwise, as the shapefile specification asks of an outer ring (TRAPS B1)."""
    return [(x, y), (x, y + h), (x + w, y + h), (x + w, y), (x, y)]


def _abs(pts):
    return [(BASE_E + x, BASE_N + y) for x, y in pts]


# --- the made-up place ------------------------------------------------------------------------------------------
# Parcels: a 4 x 3 block of 40 x 30 m lots; the site is the lot at column 1, row 1.
PARCEL_X0, PARCEL_Y0, PARCEL_W, PARCEL_H = 100.0, 100.0, 40.0, 30.0
SITE_COL, SITE_ROW = 1, 1
SITE_RECT = (PARCEL_X0 + SITE_COL * PARCEL_W, PARCEL_Y0 + SITE_ROW * PARCEL_H, PARCEL_W, PARCEL_H)

# name, KIND, SERV, floors, rectangle (x, y, w, h) in sheet metres
BUILDINGS = [
    (BUILDING, "BDK004", "BDS012", 12, (146.0, 136.0, 20.0, 16.0)),          # on the site
    ("", "BDK001", "BDS001", 2, (106.0, 104.0, 12.0, 10.0)),
    ("새말상가", "BDK004", "BDS002", 4, (186.0, 104.0, 24.0, 18.0)),
    ("", "BDK003", "BDS001", 15, (226.0, 166.0, 28.0, 14.0)),
    ("", "BDK005", "BDS018", 1, (150.0, 168.0, 10.0, 6.0)),                  # a canopy: wall-less building
    ("새말공장", "BDK004", "BDS015", 3, (400.0, 420.0, 40.0, 30.0)),          # far from the site
    ("", "BDK001", "BDS001", 0, (108.0, 166.0, 10.0, 8.0)),                  # storeys unknown
    ("새말교회", "BDK004", "BDS004", 1, (190.0, 164.0, 18.0, 14.0)),
]
ROAD_AREA = (90.0, 80.0, 190.0, 16.0)                    # a road surface, a closed polygon that is no building
ROAD_LINE = [(60.0, 88.0), (300.0, 88.0)]                # its centre line, 42 m south of the site's lot
CONTOURS = [45.0, 50.0, 55.0, 60.0, 65.0]
SPOTS = [(300.0, 300.0), (20.0, 20.0), (580.0, 20.0), (580.0, 580.0), (20.0, 580.0), (300.0, 20.0),
         (580.0, 300.0), (300.0, 580.0), (20.0, 300.0)]

FACTS = dict(
    lot=LOT, pnu=PNU, dong=DONG, building=BUILDING,
    site_area=PARCEL_W * PARCEL_H,
    site_centre=(SITE_RECT[0] + SITE_RECT[2] / 2.0, SITE_RECT[1] + SITE_RECT[3] / 2.0),
    anchor=(math.floor(BASE_E / 100.0) * 100.0, math.floor(BASE_N / 100.0) * 100.0),
    offset=(BASE_E - math.floor(BASE_E / 100.0) * 100.0, BASE_N - math.floor(BASE_N / 100.0) * 100.0),
    buildings=len(BUILDINGS), canopies=1, top=HILL["base"] + HILL["height"],
)


def write_topo(folder):
    f_common = [("UFID", "C", 34, 0), ("SCLS", "C", 8, 0), ("FMTA", "C", 9, 0)]
    layer(folder, "N3A_B0010000", 5, [[_abs(rect_cw(*b[4]))] for b in BUILDINGS],
          f_common + [("NAME", "C", 60, 0), ("KIND", "C", 6, 0), ("SERV", "C", 6, 0), ("NMLY", "N", 4, 0),
                      ("ANNO", "C", 60, 0)],
          [["1000%030d" % i, "B0014111", "FTM000001", b[0], b[1], b[2], b[3], ""]
           for i, b in enumerate(BUILDINGS)], "5179", "UTF-8")
    layer(folder, "N3A_A0010000", 5, [[_abs(rect_cw(*ROAD_AREA))]],
          f_common + [("NAME", "C", 60, 0)], [["2000%030d" % 0, "A0013110", "FTM000001", "새말로"]],
          "5179", "UTF-8")
    layer(folder, "N3L_A0020000", 3, [[_abs(ROAD_LINE)]],
          f_common + [("NAME", "C", 60, 0), ("RDLN", "N", 3, 0), ("RVWD", "N", 6, 1), ("ONSD", "C", 6, 0)],
          [["3000%030d" % 0, "A0023210", "FTM000001", "새말로", 2, 12.0, "CSU002"]], "5179", "UTF-8")
    rings = []
    for z in CONTOURS:
        r = HILL["sigma"] * math.sqrt(-2.0 * math.log((z - HILL["base"]) / HILL["height"]))
        rings.append([_abs([(HILL["x"] + r * math.cos(2.0 * math.pi * k / 48.0),
                             HILL["y"] + r * math.sin(2.0 * math.pi * k / 48.0)) for k in range(49)])])
    layer(folder, "N3L_F0010000", 3, rings, f_common + [("CONT", "N", 9, 2), ("DIVI", "C", 6, 0)],
          [["4000%030d" % i, "F0017111", "FTM000001", z, "HCK001"] for i, z in enumerate(CONTOURS)],
          "5179", "UTF-8")
    layer(folder, "N3P_F0020000", 1, [[_abs([p])[0]] for p in SPOTS], f_common + [("NUME", "N", 9, 2)],
          [["5000%030d" % i, "F0027217", "FTM000001", round(hill_z(*p), 2)] for i, p in enumerate(SPOTS)],
          "5179", "UTF-8")


def write_cadastral(folder):
    shapes, rows = [], []
    for row in range(3):
        for col in range(4):
            ring = _abs(rect_cw(PARCEL_X0 + col * PARCEL_W, PARCEL_Y0 + row * PARCEL_H, PARCEL_W, PARCEL_H))
            shapes.append([[ortho.transform("5179", "5186", x, y) for x, y in ring]])
            main, sub = 44 + col, 5 + row                # column 1, row 1 is lot 45-6
            rows.append([DONG_CODE + "1" + "%04d%04d" % (main, sub), "%d-%d대" % (main, sub), "1",
                         "%d" % (row * 4 + col + 1), "99990"])
    layer(folder, "LSMD_CONT_LDREG_fixture", 5, shapes,
          [("PNU", "C", 19, 0), ("JIBUN", "C", 30, 0), ("BCHK", "C", 1, 0), ("SGG_OID", "C", 12, 0),
           ("COL_ADM_SE", "C", 5, 0)], rows, "5186", "EUC-KR")


def write_bessel(folder):
    """One layer in an old Bessel system: the importer must warn and must not shift it (TRAPS A2)."""
    layer(folder, "N3A_B0010000", 5, [[[(200000.0 + x, 450000.0 + y) for x, y in rect_cw(0, 0, 10, 10)]]],
          [("NAME", "C", 60, 0)], [["옛 좌표계"]], "bessel", "UTF-8")


def write_all(out):
    paths = dict(topo=os.path.join(out, "topo"), cadastral=os.path.join(out, "cadastral"),
                 bessel=os.path.join(out, "bessel"))
    write_topo(paths["topo"])
    write_cadastral(paths["cadastral"])
    write_bessel(paths["bessel"])
    return paths


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    for k, v in write_all(sys.argv[1]).items():
        print("%-10s %s" % (k, v))
