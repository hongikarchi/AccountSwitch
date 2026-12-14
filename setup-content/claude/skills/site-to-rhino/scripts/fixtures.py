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
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)
import ortho                                             # noqa: E402  (the same TM formulas, written separately)
import shp_write                                         # noqa: E402

# The made-up map sheet: 600 x 600 m, lower-left corner at this EPSG:5179 coordinate.
BASE_E, BASE_N = 955230.0, 1952170.0
SHEET = 600.0
HILL = dict(x=300.0, y=300.0, base=40.0, height=30.0, sigma=150.0)      # a round hill, top at 70 m

LOT = "45-6"
DONG = "새말동2가"                                       # a made-up neighbourhood whose name holds a digit
DONG_CODE = "9999010100"                                 # a made-up 10-digit legal-dong code
PNU = DONG_CODE + "1" + "0045" + "0006"
BUILDING = "한빛빌딩"

# An old Bessel system, which the skill's own writer refuses to name: the importer must recognise it.
PRJ_BESSEL = (shp_write.WKT_TM % ("Korean_1985_Modified_Korea_Central_Belt", 200000.0, 500000.0, 127.0028902777778, "1.0")
              ).replace("GRS_1980", "Bessel_1841").replace("6378137.0,298.257222101", "6377397.155,299.1528128")


def hill_z(x, y):
    d2 = (x - HILL["x"]) ** 2 + (y - HILL["y"]) ** 2
    return HILL["base"] + HILL["height"] * math.exp(-d2 / (2.0 * HILL["sigma"] ** 2))


def layer(folder, name, shape_type, shapes, fields, rows, prj, cpg):
    shp_write.write(folder, name, shape_type, shapes, fields, rows,
                    PRJ_BESSEL if prj == "bessel" else shp_write.prj_text(prj), cpg)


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
MAP_YEAR = 2024                                          # in the buildings' 제작정보, as a real map had it
ROAD_CODE = "7654321"                                    # a made-up road; building i has the number 10 + i on it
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
                      ("ANNO", "C", 60, 0), ("RDNM", "C", 7, 0), ("BONU", "N", 5, 0), ("BUNU", "N", 5, 0)],
          [["1000%030d" % i, "B0014111", "R%02d000001" % (MAP_YEAR % 100), b[0], b[1], b[2], b[3], "", ROAD_CODE, 10 + i, 0]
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


# The same block as V-World's data API answers it. The site's building (x 146 to 166, y 136 to 152, centre 156, 144)
# stands across a big lot and a small one, and its centre falls on the small one.
API_LOTS = [(DONG_CODE + "100450006", "45-6대", "새말시 %s 45-6" % DONG),
            (DONG_CODE + "100450007", "45-7대", "새말시 %s 45-7" % DONG),
            (DONG_CODE + "100770000", "77대", "새말시 %s 77" % DONG),
            ("9999010200" + "100770000", "77대", "새말시 새말동3가 77")]
API_RING_AREA = 40.0 * 30.0 - 10.0 * 10.0 + 15.0 * 10.0  # lot 77: a part with a hole, and a second part


def api_answer(crs="5186"):
    """An answer of the API's shape: names in small letters, all values text, MultiPolygon, no CRS named."""
    geoms = [
        [[rect_cw(100.0, 130.0, 52.0, 30.0)]],
        [[rect_cw(152.0, 130.0, 16.0, 30.0)]],
        [[rect_cw(180.0, 130.0, 40.0, 30.0), rect_cw(190.0, 140.0, 10.0, 10.0)], [rect_cw(180.0, 165.0, 15.0, 10.0)]],
        [[rect_cw(230.0, 130.0, 40.0, 30.0)[::-1]]],
    ]
    feats = []
    for i, ((pnu, jibun, addr), polys) in enumerate(zip(API_LOTS, geoms)):
        feats.append({"type": "Feature", "id": "LP_PA_CBND_BUBUN.%d" % i, "geometry": {
            "type": "MultiPolygon",
            "coordinates": [[[list(ortho.transform("5179", crs, x, y)) for x, y in _abs(r)] for r in p] for p in polys]},
            "properties": {"gosi_year": "2026", "pnu": pnu, "jibun": jibun, "bonbun": str(int(pnu[11:15])),
                           "bubun": str(int(pnu[15:])), "addr": addr, "gosi_month": "01", "jiga": "1000000"}})
    feats.append(feats[0])                               # a parcel on the edge of two requests comes twice
    return {"response": {"status": "OK", "record": {"total": "5", "current": "5"},
                         "page": {"total": "1", "current": "1", "size": "1000"},
                         "result": {"featureCollection": {"type": "FeatureCollection", "features": feats}}}}


def register_rows():
    """Title rows of the made-up block in the register's shape: {pnu: [row]}. Lots are 40 x 30 m (write_cadastral)."""
    row = register_row
    site, shop, flat = PNU, DONG_CODE + "100460005", DONG_CODE + "100470007"
    house, church = DONG_CODE + "100440006", DONG_CODE + "100460007"
    return {
        site: [row(1, site, 47.3, 12, 318.0, BUILDING), row(2, site, 4.0, 1, 30.0)],    # the tower, and a shed
        shop: [row(3, shop, 0, 4, 430.0)],                                              # no height stated
        flat: [row(4, flat, 41.2, 15, 395.0)],
        house: [row(5, house, 7.1, 2, 118.0, bylotCnt=1)],                              # it stands on 44-5, attached
        church: [row(6, church, 66.0, 20, 900.0, useAprDay="20251101")],                # newer than the map
    }


def register_row(pk, pnu, heit, floors, area, name=" ", **more):
    return dict(dict(mgmBldrgstPk=pk, platGbCd="0", bun=pnu[11:15], ji=pnu[15:], bldNm=name, dongNm=" ", mainAtchGbCd="0",
                     heit=heit, grndFlrCnt=floors, archArea=area, useAprDay="20100101", platPlc="made up", bylotCnt=0,
                     naRoadCd=" ", naUgrndCd="0", naMainBun=0, naSubBun=0), **more)


def register_ask(what, pageNo=1, **q):
    """Stands in for register.ask: the service's two operations on the made-up block."""
    place = q["sigunguCd"] + q["bjdongCd"] + str(int(q["platGbCd"]) + 1) + q.get("bun", "") + q.get("ji", "")
    if what == "getBrAtchJibunInfo":
        rows = [dict(mgmBldrgstPk=5, atchSigunguCd=DONG_CODE[:5], atchBjdongCd=DONG_CODE[5:], atchPlatGbCd="0",
                     atchBun="0044", atchJi="0005")] if place == DONG_CODE + "100440006" else []
    else:
        rows = [r for p, rs in register_rows().items() for r in rs if p.startswith(place)]
    return rows, len(rows)


# Metadata of a made-up orthophoto, with the tags a real file had for the same things on 2026-12-14: the belt's name
# alone, the false origin, the pixel size, the sheet, and no corner. The sheet is the rule's own example.
ORTHO_SHEET = "36715098"
ORTHO_XML = """<?xml version="1.0"?>
<메타데이터><메타데이터파일식별자>ORTHO_%s</메타데이터파일식별자><제작일자>37605012</제작일자>
<사업지구명>새말동부권역 25cm</사업지구명><투영원점>중부</투영원점><기준타원체>GRS80</기준타원체><투영법>TM</투영법>
<Easting>200000</Easting><Northing>600000</Northing><지상표본거리>0.25</지상표본거리>
<해당도엽번호>%s</해당도엽번호></메타데이터>
""" % (ORTHO_SHEET, ORTHO_SHEET)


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
