"""Orthophoto to a texture for the terrain mesh of 4_terrain.py.

It takes a picture of the site seen straight down, cuts out the part that covers the site and writes two files
into --out:

    ortho.jpg     the cut-out, never resampled into another grid (only made smaller when it passes --max-px)
    ortho.json    where that picture lies in MODEL coordinates: the importer's CRS and anchor, in metres

The picture is not warped into the model's CRS. Instead ortho.json holds the affine map from model metres to the
picture's (u, v), fitted over the site, with the largest error of that fit in metres. 4_terrain.py sets each mesh
vertex's texture coordinate from it, so the picture lands by world coordinates and loses no sharpness. Any program
that keeps the model's coordinates (Blender included) can place the picture again from the same six numbers.

    S = this folder.  The arithmetic needs only Python; reading and writing pictures needs Pillow:

    uv run --no-project --with pillow python -X utf8 "S/ortho.py" info <image> [--crs 5186]
    uv run --no-project --with pillow python -X utf8 "S/ortho.py" crop <image> [--crs 5186] \
        --model-crs 5179 --anchor <E> <N> --extent <xmin> <ymin> <xmax> <ymax> --out <dir>
    uv run --no-project --with pillow python -X utf8 "S/ortho.py" fit  <image> \
        --pair <col>,<row>=<x>,<y> --pair ... \
        --model-crs 5179 --anchor <E> <N> --extent <xmin> <ymin> <xmax> <ymax> --out <dir>

    uv run --no-project --with pillow python -X utf8 "S/ortho.py" sheet <image> [--sheet 36715098] [--crs 5186] \
        [--gsd 0.25] [--meta <xml>] [--check <col>,<row>=<x>,<y> --check ... [--shift]] \
        --model-crs 5179 --anchor <E> <N> --extent <xmin> <ymin> <xmax> <ymax> --out <dir>
    python -X utf8 "S/ortho.py" sheets --model-crs 5179 --anchor <E> <N> --extent <xmin> <ymin> <xmax> <ymax>

crop  a georeferenced picture: a GeoTIFF, or a picture with a world file (.tfw, .jgw, .pgw) and its CRS.
fit   a picture WITHOUT coordinates: two or more points picked in the picture (pixel column and row) and in the
      model (metres from the anchor) place it by one scale, one turn and one move.
sheet a picture of ONE 1:5,000 map sheet without coordinates (the institute's 25 cm orthophoto): the sheet's number
      says where its centre lies, the metadata gives the CRS and the metres per pixel. What is not found in the
      metadata is given by hand. --check compares points picked in both and prints the move they have in common;
      --shift makes that move. Without points the picture can lie a metre off.
      references/orthophoto.md says what to tell the user before this is run on the institute's picture.
sheets the numbers of the 1:5,000 sheets an extent lies on: what to download.

--model-crs and --anchor are the importer's `epsg` and `origin` outputs; --extent is 4_terrain's `extent` output
(metres from the anchor). Nothing is written into the skill folder. No map service is called: where a picture may
lawfully come from, and why tiles of a map service are not fetched, is in references/orthophoto.md.
"""
import argparse
import json
import math
import os
import re
import sys

# --- coordinate systems -----------------------------------------------------------------------------------------
# Korea 2000 plane systems are Transverse Mercator on GRS80, so going between them needs no datum shift.
GRS80_A = 6378137.0
GRS80_F = 1.0 / 298.257222101
TM = {
    "5179": dict(lat0=38.0, lon0=127.5, k0=0.9996, fe=1000000.0, fn=2000000.0),
    "5185": dict(lat0=38.0, lon0=125.0, k0=1.0, fe=200000.0, fn=600000.0),
    "5186": dict(lat0=38.0, lon0=127.0, k0=1.0, fe=200000.0, fn=600000.0),
    "5187": dict(lat0=38.0, lon0=129.0, k0=1.0, fe=200000.0, fn=600000.0),
    "5188": dict(lat0=38.0, lon0=131.0, k0=1.0, fe=200000.0, fn=600000.0),
}
# Old Bessel systems: about 100 to 200 m off without a datum shift, which this tool does not do.
BESSEL = {"5174", "5173", "5175", "5176", "5177", "2096", "2097", "2098"}
MERC_R = 6378137.0


def norm_crs(code):
    c = str(code or "").strip().upper().replace("EPSG:", "").strip()
    if c == "900913":
        c = "3857"
    if c in BESSEL:
        raise ValueError("EPSG:%s is an old Bessel system; get the data again in a Korea 2000 system" % c)
    if c not in TM and c not in ("3857", "4326"):
        raise ValueError("unknown CRS %r: use 5179, 5185, 5186, 5187, 5188, 3857 or 4326" % code)
    return c


def _arc(phi):
    n = GRS80_F / (2.0 - GRS80_F)
    b = GRS80_A / (1.0 + n) * (1.0 + n * n / 4.0 + n ** 4 / 64.0)
    return b * (phi
                - (3.0 * n / 2.0 - 9.0 * n ** 3 / 16.0) * math.sin(2.0 * phi)
                + (15.0 * n * n / 16.0 - 15.0 * n ** 4 / 64.0) * math.sin(4.0 * phi)
                - (35.0 * n ** 3 / 48.0) * math.sin(6.0 * phi)
                + (315.0 * n ** 4 / 512.0) * math.sin(8.0 * phi))


def tm_forward(lon, lat, c):
    e2 = GRS80_F * (2.0 - GRS80_F)
    ep2 = e2 / (1.0 - e2)
    p, p0 = math.radians(lat), math.radians(c["lat0"])
    n = GRS80_A / math.sqrt(1.0 - e2 * math.sin(p) ** 2)
    t = math.tan(p) ** 2
    cc = ep2 * math.cos(p) ** 2
    a = math.radians(lon - c["lon0"]) * math.cos(p)
    x = c["k0"] * n * (a + (1.0 - t + cc) * a ** 3 / 6.0
                       + (5.0 - 18.0 * t + t * t + 72.0 * cc - 58.0 * ep2) * a ** 5 / 120.0) + c["fe"]
    y = c["k0"] * (_arc(p) - _arc(p0) + n * math.tan(p) * (
        a * a / 2.0 + (5.0 - t + 9.0 * cc + 4.0 * cc * cc) * a ** 4 / 24.0
        + (61.0 - 58.0 * t + t * t + 600.0 * cc - 330.0 * ep2) * a ** 6 / 720.0)) + c["fn"]
    return x, y


def tm_inverse(x, y, c):
    e2 = GRS80_F * (2.0 - GRS80_F)
    ep2 = e2 / (1.0 - e2)
    m = (y - c["fn"]) / c["k0"] + _arc(math.radians(c["lat0"]))
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
    mu = m / (GRS80_A * (1.0 - e2 / 4.0 - 3.0 * e2 * e2 / 64.0 - 5.0 * e2 ** 3 / 256.0))
    p1 = (mu + (3.0 * e1 / 2.0 - 27.0 * e1 ** 3 / 32.0) * math.sin(2.0 * mu)
          + (21.0 * e1 * e1 / 16.0 - 55.0 * e1 ** 4 / 32.0) * math.sin(4.0 * mu)
          + (151.0 * e1 ** 3 / 96.0) * math.sin(6.0 * mu)
          + (1097.0 * e1 ** 4 / 512.0) * math.sin(8.0 * mu))
    c1, t1 = ep2 * math.cos(p1) ** 2, math.tan(p1) ** 2
    n1 = GRS80_A / math.sqrt(1.0 - e2 * math.sin(p1) ** 2)
    r1 = GRS80_A * (1.0 - e2) / (1.0 - e2 * math.sin(p1) ** 2) ** 1.5
    d = (x - c["fe"]) / (n1 * c["k0"])
    lat = p1 - (n1 * math.tan(p1) / r1) * (
        d * d / 2.0
        - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * ep2) * d ** 4 / 24.0
        + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * ep2 - 3.0 * c1 * c1) * d ** 6 / 720.0)
    lon = math.radians(c["lon0"]) + (
        d - (1.0 + 2.0 * t1 + c1) * d ** 3 / 6.0
        + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * ep2 + 24.0 * t1 * t1) * d ** 5 / 120.0) / math.cos(p1)
    return math.degrees(lon), math.degrees(lat)


def to_lonlat(crs, x, y):
    crs = norm_crs(crs)
    if crs == "4326":
        return x, y
    if crs == "3857":
        return math.degrees(x / MERC_R), math.degrees(2.0 * math.atan(math.exp(y / MERC_R)) - math.pi / 2.0)
    return tm_inverse(x, y, TM[crs])


def from_lonlat(crs, lon, lat):
    crs = norm_crs(crs)
    if crs == "4326":
        return lon, lat
    if crs == "3857":
        return (MERC_R * math.radians(lon),
                MERC_R * math.log(math.tan(math.pi / 4.0 + math.radians(lat) / 2.0)))
    return tm_forward(lon, lat, TM[crs])


def transform(src, dst, x, y):
    """A point of CRS src in CRS dst. The Korea 2000 systems and WGS84 are treated as one datum (below 1 m apart)."""
    src, dst = norm_crs(src), norm_crs(dst)
    if src == dst:
        return x, y
    lon, lat = to_lonlat(src, x, y)
    return from_lonlat(dst, lon, lat)


# --- georeference: pixel corner (col, row) -> world -------------------------------------------------------------
# X = a*col + b*row + c,  Y = d*col + e*row + f.  (0, 0) is the outer corner of the upper-left pixel.
def affine_from_world_file(text):
    """The six lines of a world file (.tfw, .jgw, .pgw, .wld). Its C and F name the CENTRE of the upper-left pixel."""
    v = [float(t.replace(",", ".")) for t in text.split()[:6]]
    if len(v) != 6:
        raise ValueError("a world file has six numbers")
    a, d, b, e, cx, fy = v
    return (a, b, cx - a / 2.0 - b / 2.0, d, e, fy - d / 2.0 - e / 2.0)


def affine_from_geotiff(scale, tiepoint, matrix=None, pixel_is_point=False):
    """GeoTIFF tags ModelPixelScale (33550) with ModelTiepoint (33922), or ModelTransformation (34264)."""
    if matrix and len(matrix) >= 8:
        aff = (matrix[0], matrix[1], matrix[3], matrix[4], matrix[5], matrix[7])
    elif scale and tiepoint and len(scale) >= 2 and len(tiepoint) >= 6:
        sx, sy = float(scale[0]), float(scale[1])
        i, j, _k, x, y = [float(t) for t in tiepoint[:5]]
        aff = (sx, 0.0, x - i * sx, 0.0, -sy, y + j * sy)
    else:
        return None
    if pixel_is_point:                    # the tie point names a pixel centre: move half a pixel to the corner
        a, b, c, d, e, f = aff
        aff = (a, b, c - a / 2.0 - b / 2.0, d, e, f - d / 2.0 - e / 2.0)
    return aff


def geokeys(directory):
    """GeoKeyDirectory (34735) -> {key id: value} for the keys stored as short values."""
    out = {}
    d = list(directory or [])
    for k in range(4, len(d) - 3, 4):
        if d[k + 1] == 0:
            out[d[k]] = d[k + 3]
    return out


def crs_from_geokeys(keys):
    """EPSG code of a GeoTIFF, or '' when the file names none (user-defined 32767 included)."""
    for kid in (3072, 2048):              # ProjectedCSTypeGeoKey, GeographicTypeGeoKey
        v = keys.get(kid)
        if v and v != 32767:
            return str(v)
    return ""


def affine_apply(aff, col, row):
    a, b, c, d, e, f = aff
    return a * col + b * row + c, d * col + e * row + f


def affine_invert(aff):
    a, b, c, d, e, f = aff
    det = a * e - b * d
    if abs(det) < 1e-30:
        raise ValueError("the georeference is degenerate (zero pixel size)")
    return (e / det, -b / det, (b * f - e * c) / det, -d / det, a / det, (d * c - a * f) / det)


def pixel_size(aff):
    a, b, _c, d, e, _f = aff
    return math.hypot(a, d), math.hypot(b, e)


# --- 1:5,000 map sheets -------------------------------------------------------------------------------------------
# The numbering is the annex to article 5(2) of the digital map rules (수치지도작성 작업규칙, 별표 "도엽코드 및 도곽의
# 크기"): a cell of one degree is cut into 4 x 4 sheets of 15' (01 to 16, rows from the north-west), and each of those
# into 10 x 10 sheets of 1'30" (001 to 100, the same way). 36715098 is latitude 36, longitude 127 (its last digit),
# sheet 15, part 098.
SHEET_DEG = 1.5 / 60.0


def sheet_bounds(number):
    """-> (west, south, east, north) of a 1:5,000 sheet, in degrees."""
    n = str(number).strip()
    if not (len(n) == 8 and n.isdigit()):
        raise ValueError("a 1:5,000 sheet has a number of 8 digits: %r" % number)
    lat, last, big, small = int(n[:2]), int(n[2]), int(n[3:5]), int(n[5:])
    lon = (120 if last >= 4 else 130) + last             # Korea lies between 124 and 132 degrees east
    if not (33 <= lat <= 38 and 1 <= big <= 16 and 1 <= small <= 100):
        raise ValueError("no such 1:5,000 sheet: %s" % n)
    west = lon + 0.25 * ((big - 1) % 4) + SHEET_DEG * ((small - 1) % 10)
    north = lat + 1.0 - 0.25 * ((big - 1) // 4) - SHEET_DEG * ((small - 1) // 10)
    return west, north - SHEET_DEG, west + SHEET_DEG, north


def sheet_of(lon, lat):
    """The number of the 1:5,000 sheet that holds a point."""
    col, row = int((lon - math.floor(lon)) / SHEET_DEG + 1e-9), int((math.floor(lat) + 1 - lat) / SHEET_DEG - 1e-9)
    return "%02d%d%02d%03d" % (math.floor(lat), int(math.floor(lon)) % 10, row // 10 * 4 + col // 10 + 1,
                               row % 10 * 10 + col % 10 + 1)


def sheets_of(extent, model_crs, anchor):
    """Every sheet a model extent touches, sorted."""
    xmin, ymin, xmax, ymax = extent
    n = max(2, int(max(xmax - xmin, ymax - ymin) / 500.0) + 2)        # a sheet is over 2 km: 500 m misses none
    return sorted({sheet_of(*to_lonlat(model_crs, xmin + (xmax - xmin) * i / n + anchor[0],
                                       ymin + (ymax - ymin) * j / n + anchor[1]))
                   for i in range(n + 1) for j in range(n + 1)})


MARGIN_MAX = 0.25                                        # a picture may be this much larger than its sheet
SHIFT_WARN_M = 0.5                                       # two pixels of the 25 cm picture


def sheet_affine(number, crs, gsd, size):
    """The affine of a picture whose centre is its sheet's centre, squared to the grid of crs.

    -> (affine, (margin columns, margin rows)): how many pixels the picture is larger than the sheet, both sides
    together. A picture smaller than its sheet, or much larger, is another sheet, another pixel size or a cut-out.
    """
    crs = norm_crs(crs)
    west, south, east, north = sheet_bounds(number)
    cx, cy = from_lonlat(crs, (west + east) / 2.0, (south + north) / 2.0)
    pts = [from_lonlat(crs, x, y) for x in (west, east) for y in (south, north)]
    need = [(max(p[k] for p in pts) - min(p[k] for p in pts)) / gsd for k in (0, 1)]
    margin = (size[0] - need[0], size[1] - need[1])
    if any(m < -2.0 or m > MARGIN_MAX * want for m, want in zip(margin, need)):
        raise ValueError("the picture is %d x %d pixels, but sheet %s at %g m a pixel needs %d x %d and a small margin. "
                         "Check the sheet number, the CRS and the pixel size; a picture that was cut or shrunk cannot "
                         "be placed this way." % (size[0], size[1], number, gsd, need[0], need[1]))
    return (gsd, 0.0, cx - size[0] * gsd / 2.0, 0.0, -gsd, cy + size[1] * gsd / 2.0), margin


BELT_WORDS = (("5185", "서부"), ("5186", "중부"), ("5187", "동부"), ("5188", "동해"), ("5188", "울릉"),
              ("5185", "west belt"), ("5186", "central belt"), ("5187", "east belt"), ("5188", "east sea belt"),
              ("5179", "utm-k"), ("5179", "utmk"), ("5179", "통합"), ("5179", "unified"))


def read_metadata(text):
    """What a metadata XML says: dict(sheet, crs, gsd), each a set of the values found.

    The file's schema is not published where it could be checked, so this reads values, not tag names: a number of
    8 digits that is a sheet, an EPSG code or a belt's name, and a number beside a word for the pixel size. The
    caller uses a value only when exactly one was found. Two things were learnt from a real file (2026-12-14): the belt
    stands alone in a tag of its own (투영원점: 동부), and Easting and Northing are the projection's false origin, not
    a corner of the picture. They tell an old system, which must not be taken for its Korea 2000 namesake.
    """
    import xml.etree.ElementTree as ET
    found = dict(sheet=set(), crs=set(), gsd=set())
    for el in ET.fromstring(text).iter():
        tag = str(el.tag).rsplit("}", 1)[-1]
        values = [el.text or ""] + list(el.attrib.values())
        if re.search(r"타원체|ellipsoid|datum", tag, re.I) and "bessel" in values[0].lower() or (
                tag.lower() == "northing" and re.fullmatch(r"\s*500000(\.0*)?\s*", values[0])):
            raise ValueError("the metadata names an older coordinate system (%s: %s), which lies elsewhere than EPSG:5185 "
                             "to 5188: get the picture again in a Korea 2000 system" % (tag, values[0].strip()))
        for v in (t.strip() for t in values):
            for n in re.findall(r"(?<!\d)\d{8}(?!\d)", v):
                try:
                    sheet_bounds(n)
                except ValueError:
                    continue
                if not re.search(r"date|일자|날짜|time|일시", tag, re.I):
                    found["sheet"].add(n)
            for n in re.findall(r"(?:EPSG\D{0,12})(\d{4})(?!\d)", v, re.I):
                if n in TM:
                    found["crs"].add(n)
            low = v.lower()
            if len(low) < 120 and (re.search(r"원점|belt|utm|통합|unified|tm", low) or "원점" in tag):
                hit = {c for c, w in BELT_WORDS if w in low}
                if hit == {"5187", "5188"} and "east sea" in low:
                    hit = {"5188"}
                found["crs"] |= hit
            m = re.match(r"^([\d.]+)\s*(cm|m|미터|센티미터)?$", low)
            if m and re.search(r"gsd|resolution|distance|지상표본거리|해상도|표본", tag, re.I):
                g = float(m.group(1)) if m.group(1).count(".") <= 1 and m.group(1) != "." else 0.0
                unit = (m.group(2) or "") + " " + " ".join(el.attrib.values()).lower()
                if "cm" in unit or "센티" in unit or g >= 5.0:
                    g /= 100.0
                if 0.02 <= g <= 2.0:
                    found["gsd"].add(round(g, 4))
    return found


# --- the site's window in the picture ---------------------------------------------------------------------------
# to_pixel(x, y) maps model metres (from the anchor) to pixel corner coordinates (col, row) of the picture.
def georef_mapper(model_crs, anchor, image_crs, aff):
    """to_pixel for a georeferenced picture: model -> the picture's CRS -> its pixel grid."""
    inv = affine_invert(aff)

    def to_pixel(x, y):
        wx, wy = transform(model_crs, image_crs, x + anchor[0], y + anchor[1])
        return affine_apply(inv, wx, wy)
    return to_pixel


def fit_pairs(pairs):
    """to_pixel for a picture WITHOUT coordinates, from points picked in both: [((col, row), (x, y)), ...].

    An orthophoto is a plan seen straight down, so the fit is a similarity: one scale, one turn, one move
    (least squares when there are more than two pairs). Returns (to_pixel, metres per pixel, turn in degrees,
    [each pair's error in metres]).
    """
    if len(pairs) < 2:
        raise ValueError("at least two point pairs are needed, far apart; three or four show a wrong pick")
    pix = [complex(c, -r) for (c, r), _m in pairs]       # rows run downwards
    mod = [complex(x, y) for _p, (x, y) in pairs]
    pm, mm = sum(pix) / len(pix), sum(mod) / len(mod)
    den = sum(abs(p - pm) ** 2 for p in pix)
    if den < 1e-12:
        raise ValueError("the picked pixels are all the same point")
    alpha = sum((p - pm).conjugate() * (m - mm) for p, m in zip(pix, mod)) / den
    if abs(alpha) < 1e-12:
        raise ValueError("the picked model points are all the same point")
    beta = mm - alpha * pm
    errors = [abs(alpha * p + beta - m) for p, m in zip(pix, mod)]

    def to_pixel(x, y):
        z = (complex(x, y) - beta) / alpha
        return z.real, -z.imag
    return to_pixel, abs(alpha), math.degrees(math.atan2(alpha.imag, alpha.real)), errors


def site_window(extent, to_pixel, size, margin_px=2):
    """The pixel window (c0, r0, c1, r1) that covers the model extent, and how much of the extent the picture has.

    The rectangle's edges are sampled, because between two systems it turns by the grid convergence (about 0.3
    degrees between 5179 and 5186) and its sides are no longer parallel to the picture's.
    """
    xmin, ymin, xmax, ymax = extent
    if not (xmax > xmin and ymax > ymin):
        raise ValueError("--extent is xmin ymin xmax ymax, in metres from the anchor")
    n = 16
    cols, rows = [], []
    for k in range(n + 1):
        t = k / float(n)
        for x, y in ((xmin + t * (xmax - xmin), ymin), (xmin + t * (xmax - xmin), ymax),
                     (xmin, ymin + t * (ymax - ymin)), (xmax, ymin + t * (ymax - ymin))):
            c, r = to_pixel(x, y)
            cols.append(c)
            rows.append(r)
    w, h = size
    want = (math.floor(min(cols)) - margin_px, math.floor(min(rows)) - margin_px,
            math.ceil(max(cols)) + margin_px, math.ceil(max(rows)) + margin_px)
    got = (max(0, want[0]), max(0, want[1]), min(w, want[2]), min(h, want[3]))
    if got[2] <= got[0] or got[3] <= got[1]:
        raise ValueError("the picture does not cover the site: the site falls at columns %d to %d and rows %d to %d "
                         "of a %d x %d picture. Check the picture's CRS, --model-crs and --anchor."
                         % (want[0], want[2], want[1], want[3], w, h))
    area = float((want[2] - want[0]) * (want[3] - want[1]))
    return got, ((got[2] - got[0]) * (got[3] - got[1])) / area


def fit_uv(extent, to_pixel, window, n=9):
    """Least-squares affine from model metres to (u, v) of the cut-out.

    u = a*x + b*y + c,  v = d*x + e*y + f, with v = 0 at the picture's lower edge (Rhino's and Blender's way).
    Returns (the six numbers, metres per pixel, the fit's largest error in metres). The fit is made about the
    extent's centre so that the sums stay small.
    """
    xmin, ymin, xmax, ymax = extent
    c0, r0, c1, r1 = window
    w, h = float(c1 - c0), float(r1 - r0)
    mx, my = (xmin + xmax) / 2.0, (ymin + ymax) / 2.0
    pts = []
    for i in range(n):
        for j in range(n):
            x = xmin + (xmax - xmin) * i / float(n - 1)
            y = ymin + (ymax - ymin) * j / float(n - 1)
            c, r = to_pixel(x, y)
            pts.append((x - mx, y - my, (c - c0) / w, 1.0 - (r - r0) / h))
    sxx = sum(p[0] * p[0] for p in pts)
    sxy = sum(p[0] * p[1] for p in pts)
    syy = sum(p[1] * p[1] for p in pts)
    sx = sum(p[0] for p in pts)
    sy = sum(p[1] for p in pts)
    m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, float(len(pts))]]

    def solve(k):
        rhs = [sum(p[0] * p[k] for p in pts), sum(p[1] * p[k] for p in pts), sum(p[k] for p in pts)]
        a = [row[:] + [rhs[i]] for i, row in enumerate(m)]
        for i in range(3):
            piv = max(range(i, 3), key=lambda q: abs(a[q][i]))
            a[i], a[piv] = a[piv], a[i]
            for q in range(3):
                if q != i:
                    fct = a[q][i] / a[i][i]
                    a[q] = [a[q][t] - fct * a[i][t] for t in range(4)]
        return [a[i][3] / a[i][i] for i in range(3)]

    ua, ub, uc = solve(2)
    va, vb, vc = solve(3)
    px_m = 2.0 / (math.hypot(ua * w, va * h) + math.hypot(ub * w, vb * h))      # ground metres per pixel
    worst = 0.0
    for x, y, u, v in pts:
        worst = max(worst, math.hypot((ua * x + ub * y + uc - u) * w, (va * x + vb * y + vc - v) * h) * px_m)
    uv = dict(a=ua, b=ub, c=uc - ua * mx - ub * my, d=va, e=vb, f=vc - va * mx - vb * my)
    return uv, px_m, worst


def model_corners_of(uv):
    """Where the cut-out's corners lie in the model (metres from the anchor), in the order
    (u, v) = (0, 0) lower left, (1, 0) lower right, (1, 1) upper right, (0, 1) upper left."""
    det = uv["a"] * uv["e"] - uv["b"] * uv["d"]
    return [[(uv["e"] * (u - uv["c"]) - uv["b"] * (v - uv["f"])) / det,
             (-uv["d"] * (u - uv["c"]) + uv["a"] * (v - uv["f"])) / det]
            for u, v in ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))]


def model_extent_of(uv):
    """The model rectangle (metres from the anchor) that holds the whole cut-out: the box around its corners."""
    xs, ys = zip(*model_corners_of(uv))
    return [min(xs), min(ys), max(xs), max(ys)]


def turn_of(uv):
    """Degrees by which the picture's lower edge is turned from the model's X axis, counter-clockwise."""
    (x0, y0), (x1, y1) = model_corners_of(uv)[:2]
    return math.degrees(math.atan2(y1 - y0, x1 - x0))


# The sidecar: ortho.json beside ortho.jpg. references/orthophoto.md states the format; a reader in another
# program needs `image`, `layer` and `uv` and nothing else.
SIDECAR_FORMAT = "site-to-rhino/ortho"
SIDECAR_VERSION = 1
TERRAIN_LAYER = "site-to-rhino::terrain"          # where 4_terrain.py bakes the mesh this picture belongs on


def outside_skill(path):
    """Results never go into the skill folder."""
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    full = os.path.abspath(path)
    if full == root or full.startswith(root + os.sep):
        raise ValueError("--out must lie outside the skill folder")
    return full


# --- pictures (Pillow) --------------------------------------------------------------------------------------------
def _pil():
    try:
        from PIL import Image
    except ImportError:
        sys.exit("Pillow is needed to read and write pictures: run with  uv run --no-project --with pillow python ...")
    Image.MAX_IMAGE_PIXELS = None         # one map sheet at 25 cm is past Pillow's default guard
    return Image


WORLD_EXT = {".tif": ".tfw", ".tiff": ".tfw", ".jpg": ".jgw", ".jpeg": ".jgw", ".png": ".pgw", ".bmp": ".bpw"}


def read_georeference(path, crs=None):
    """-> (size, affine, crs, how). The world file beside the picture wins over the tags, as GIS programs do."""
    image = _pil()
    with image.open(path) as im:
        size = im.size
        tags = getattr(im, "tag_v2", None) or {}
        scale, tie, matrix = tags.get(33550), tags.get(33922), tags.get(34264)
        keys = geokeys(tags.get(34735))
    stem, ext = os.path.splitext(path)
    aff, how = None, ""
    for cand in (stem + WORLD_EXT.get(ext.lower(), ".wld"), stem + ".wld", path + "w"):
        if os.path.exists(cand):
            with open(cand, "r", encoding="ascii", errors="replace") as f:
                aff, how = affine_from_world_file(f.read()), "world file " + os.path.basename(cand)
            break
    if aff is None:
        aff = affine_from_geotiff(scale, tie, matrix, pixel_is_point=(keys.get(1025) == 2))
        how = "GeoTIFF tags"
    if aff is None:
        raise ValueError("no georeference: %s has neither GeoTIFF tags nor a world file beside it. For a picture "
                         "without coordinates use the fit command." % os.path.basename(path))
    found = crs_from_geokeys(keys)
    if crs:
        crs = norm_crs(crs)
    elif found:
        crs = norm_crs(found)
    else:
        raise ValueError("the picture does not say its CRS: give --crs (the download page or a .prj names it)")
    return size, aff, crs, how


def sidecar(uv, pixel_size_m, max_residual_m, model_crs, anchor, source="", source_crs="", credit=""):
    """What ortho.json holds besides the picture's name and size (write_pair adds those)."""
    return dict(format=SIDECAR_FORMAT, version=SIDECAR_VERSION, layer=TERRAIN_LAYER, units="m",
                model=dict(crs=model_crs, anchor=[anchor[0], anchor[1]]),
                uv=uv, corners=model_corners_of(uv), extent=model_extent_of(uv), turn_deg=turn_of(uv),
                pixel_size_m=pixel_size_m, max_residual_m=max_residual_m,
                source=source, source_crs=source_crs, credit=credit or "")


def write_pair(im, out_dir, meta, quality=92):
    out_dir = outside_skill(out_dir)
    os.makedirs(out_dir, exist_ok=True)
    if im.mode not in ("RGB", "L"):
        im = im.convert("RGB")
    name = "ortho.jpg"
    im.save(os.path.join(out_dir, name), quality=quality)
    meta = dict(meta, image=name, width=im.size[0], height=im.size[1])
    with open(os.path.join(out_dir, "ortho.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    return meta


def cut_and_write(a, to_pixel, source, source_crs, extra=None):
    """Cut the site's window out of the picture, shrink it when asked, and write ortho.jpg with ortho.json."""
    image = _pil()
    with image.open(a.image) as im:
        window, covered = site_window(a.extent, to_pixel, im.size)
        cut = im.crop(window)
        cut.load()
    if covered < 0.999:
        print("note: the picture holds only %.0f%% of the extent; the rest of the terrain gets no picture."
              % (covered * 100.0), file=sys.stderr)
    uv, px, worst = fit_uv(a.extent, to_pixel, window)
    if a.max_px and max(cut.size) > a.max_px:
        k = a.max_px / float(max(cut.size))
        cut = cut.resize((max(1, int(round(cut.size[0] * k))), max(1, int(round(cut.size[1] * k)))), image.LANCZOS)
        px /= k
    meta = sidecar(uv, px, worst, "EPSG:" + norm_crs(a.model_crs), a.anchor, source, source_crs, a.credit)
    meta.update(extra or {})
    meta = write_pair(cut, a.out, meta)
    size_mb = os.path.getsize(os.path.join(a.out, meta["image"])) / 1e6
    print(json.dumps(dict(out=os.path.join(a.out, "ortho.json"), width=meta["width"], height=meta["height"],
                          pixel_size_m=round(px, 4), max_residual_m=round(worst, 4), file_mb=round(size_mb, 2),
                          extent=[round(v, 2) for v in meta["extent"]], **(extra or {})), ensure_ascii=False))
    if worst > px / 2.0:
        print("note: the straight-line fit is off by up to %.2f m, more than half a pixel (%.2f m). "
              "Use a smaller extent, or a picture in the model's own CRS." % (worst, px), file=sys.stderr)
    return meta


def cmd_info(a):
    size, aff, crs, how = read_georeference(a.image, a.crs)
    x0, y0 = affine_apply(aff, 0, 0)
    x1, y1 = affine_apply(aff, size[0], size[1])
    print(json.dumps(dict(width=size[0], height=size[1], crs="EPSG:" + crs, georeference=how,
                          pixel_size=[round(v, 6) for v in pixel_size(aff)],
                          world_extent=[min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)]), ensure_ascii=False))


def cmd_crop(a):
    _size, aff, crs, _how = read_georeference(a.image, a.crs)
    cut_and_write(a, georef_mapper(a.model_crs, a.anchor, crs, aff), os.path.basename(a.image), "EPSG:" + crs)


def parse_pair(text):
    """'col,row=x,y' -> ((col, row), (x, y))."""
    try:
        left, right = text.split("=")
        c, r = [float(t) for t in left.split(",")]
        x, y = [float(t) for t in right.split(",")]
    except ValueError:
        raise ValueError("a pair is written col,row=x,y (pixel in the picture = metres from the anchor): %r" % text)
    return (c, r), (x, y)


def cmd_fit(a):
    pairs = [parse_pair(t) for t in a.pair]
    to_pixel, scale, turn, errors = fit_pairs(pairs)
    if max(errors) > a.tolerance:
        raise ValueError("the pairs disagree by up to %.2f m (pair %d), more than --tolerance %.2f m: a point was "
                         "picked wrong, or the picture is not a plan seen straight down"
                         % (max(errors), errors.index(max(errors)) + 1, a.tolerance))
    cut_and_write(a, to_pixel, os.path.basename(a.image), "fitted by %d point pairs" % len(pairs),
                  dict(fit=dict(pairs=len(pairs), pixel_size_m=round(scale, 4), turn_deg=round(turn, 4),
                                errors_m=[round(e, 3) for e in errors])))


def cmd_sheet(a):
    meta = a.meta
    if not meta:                                         # the file of the same name, else the only one in the folder
        folder = os.path.dirname(os.path.abspath(a.image))
        same = os.path.splitext(a.image)[0] + ".xml"
        all_xml = [os.path.join(folder, f) for f in os.listdir(folder) if f.lower().endswith(".xml")]
        meta = same if os.path.exists(same) else (all_xml[0] if len(all_xml) == 1 else None)
    said = dict(sheet=set(), crs=set(), gsd=set())
    if meta:
        with open(meta, "rb") as f:
            said = read_metadata(f.read())
    name = set(re.findall(r"(?<!\d)\d{8}(?!\d)", os.path.basename(a.image)))

    def pick(key, given, flag, extra=()):
        if given:
            return given
        values = said[key] or set(extra)
        if len(values) != 1:
            raise ValueError("%s %s: give %s" % ("the metadata names several values for" if values else
                                                 "nothing says", key, flag))
        return next(iter(values))

    number = str(pick("sheet", a.sheet, "--sheet", name))
    crs, gsd = norm_crs(pick("crs", a.crs, "--crs")), float(pick("gsd", a.gsd, "--gsd"))
    image = _pil()
    with image.open(a.image) as im:
        size = im.size
    aff, margin = sheet_affine(number, crs, gsd, size)
    to_pixel = georef_mapper(a.model_crs, a.anchor, crs, aff)
    other = [n for n in sheets_of(a.extent, a.model_crs, a.anchor) if n != number]
    if other:
        print("note: part of the extent lies on sheet %s. Beyond the sheet's edge the picture has only its margin, "
              "which may be blank." % ", ".join(other), file=sys.stderr)
    placed = dict(number=number, pixel_size_m=gsd, margin_px=[round(m, 1) for m in margin],
                  metadata=os.path.basename(meta) if meta else "")
    inv = affine_invert(georef_to_model(to_pixel, a.extent))
    moves = []                                           # what each point asks the picture to be moved by
    for (c, rw), (x, y) in (parse_pair(t) for t in a.check or []):
        mx, my = affine_apply(inv, c, rw)
        moves.append((x - mx, y - my))
    if a.shift and len(moves) < 2:
        raise ValueError("--shift needs two or more --check points: one wrong pick would move the whole picture")
    if moves:
        errors = [math.hypot(*m) for m in moves]
        sx, sy = (sum(m[k] for m in moves) / len(moves) for k in (0, 1))
        left = [math.hypot(m[0] - sx, m[1] - sy) for m in moves]
        placed.update(check_errors_m=[round(e, 3) for e in errors], common_shift_m=[round(sx, 3), round(sy, 3)],
                      errors_after_shift_m=[round(e, 3) for e in left], shifted=bool(a.shift))
        if max(errors) > a.tolerance:
            raise ValueError("placed by its sheet number the picture is off by up to %.2f m at the --check points "
                             "(%s), more than --tolerance %.2f m. Place it by those points: fit"
                             % (max(errors), ", ".join("%.2f" % e for e in errors), a.tolerance))
        if a.shift:
            by_number = to_pixel

            def to_pixel(x, y):
                return by_number(x - sx, y - sy)
    meta = cut_and_write(a, to_pixel, os.path.basename(a.image), "EPSG:" + crs + ", by sheet number"
                         + (" and moved onto %d points" % len(moves) if a.shift else ""), dict(sheet=placed))
    if not moves:
        print("note: NOT CHECKED against the map: placed by its number alone a picture was 1 m off on a real sheet. Pick "
              "two or more points in the picture and the model and run again with --check.", file=sys.stderr)
        return meta
    size_of = "%.2f m (%+.2f east, %+.2f north)" % (math.hypot(sx, sy), sx, sy)
    if a.shift:
        print("note: moved by %s. The points are then off by up to %.2f m." % (size_of, max(left)), file=sys.stderr)
    elif len(moves) > 1:
        print("note: the points ask for a common move of %s; after it they are off by up to %.2f m instead of %.2f m. "
              "--shift makes it." % (size_of, max(left), max(errors)), file=sys.stderr)
    worst = max(left if a.shift else errors)
    if worst > SHIFT_WARN_M:
        print("WARNING: the picture lies up to %.2f m beside the map, more than %.1f m. %s" % (worst, SHIFT_WARN_M, (
            "The points do not agree on one move: look for a wrong pick, or place the picture by them with fit."
            if a.shift or max(left) > SHIFT_WARN_M else "Run again with --shift." if len(moves) > 1 else
            "Pick a second point, then --shift.")), file=sys.stderr)
    return meta


def georef_to_model(to_pixel, extent):
    """The affine model metres -> pixels over the extent (its straight-line error is far below a pixel)."""
    xmin, ymin, xmax, ymax = extent
    mx, my, dx, dy = (xmin + xmax) / 2.0, (ymin + ymax) / 2.0, (xmax - xmin) / 2.0, (ymax - ymin) / 2.0
    e, w, n, s = to_pixel(mx + dx, my), to_pixel(mx - dx, my), to_pixel(mx, my + dy), to_pixel(mx, my - dy)
    c0, r0 = to_pixel(mx, my)
    a, b = (e[0] - w[0]) / (2 * dx), (n[0] - s[0]) / (2 * dy)
    d, f = (e[1] - w[1]) / (2 * dx), (n[1] - s[1]) / (2 * dy)
    return a, b, c0 - a * mx - b * my, d, f, r0 - d * mx - f * my


def cmd_sheets(a):
    print("\n".join(sheets_of(a.extent, a.model_crs, a.anchor)))


def parser():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    def place_args(p):
        p.add_argument("--model-crs", required=True, help="the importer's epsg output, such as 5179")
        p.add_argument("--anchor", nargs=2, type=float, required=True, metavar=("E", "N"),
                       help="the importer's origin output")
        p.add_argument("--extent", nargs=4, type=float, required=True,
                       metavar=("XMIN", "YMIN", "XMAX", "YMAX"), help="metres from the anchor (4_terrain's extent)")

    def site_args(p):
        place_args(p)
        p.add_argument("--out", required=True, help="folder for ortho.jpg and ortho.json, outside the skill folder")
        p.add_argument("--max-px", type=int, default=8192, help="longest side of the written picture (0: no limit)")
        p.add_argument("--credit", default="", help="the source line to keep with the picture")

    p = sub.add_parser("info", help="size, CRS and extent of a georeferenced picture")
    p.add_argument("image")
    p.add_argument("--crs")
    p = sub.add_parser("crop", help="cut the site out of a georeferenced picture")
    p.add_argument("image")
    p.add_argument("--crs", help="the picture's EPSG code when the file does not say it")
    site_args(p)
    p = sub.add_parser("fit", help="place a picture without coordinates by points picked in the picture and the model")
    p.add_argument("image")
    p.add_argument("--pair", action="append", required=True, metavar="COL,ROW=X,Y",
                   help="one picked point: its pixel in the picture = its place in metres from the anchor; "
                        "give the option two or more times")
    p.add_argument("--tolerance", type=float, default=2.0, help="largest disagreement of a pair, in metres")
    site_args(p)
    p = sub.add_parser("sheet", help="place a picture of one 1:5,000 sheet by its sheet number")
    p.add_argument("image")
    p.add_argument("--sheet", help="the sheet's number, 8 digits, when the metadata and the file's name do not say it")
    p.add_argument("--crs", help="the CRS the metadata names, when it is not found there")
    p.add_argument("--gsd", type=float, help="metres a pixel, such as 0.25")
    p.add_argument("--meta", help="the metadata XML; without it the one beside the picture")
    p.add_argument("--check", action="append", metavar="COL,ROW=X,Y", help="a picked point to compare; repeat it")
    p.add_argument("--shift", action="store_true", help="move the picture by what the --check points have in common")
    p.add_argument("--tolerance", type=float, default=2.0, help="largest error at a --check point, in metres")
    site_args(p)
    p = sub.add_parser("sheets", help="the 1:5,000 sheets an extent lies on")
    place_args(p)

    return ap


def main(argv=None):
    a = parser().parse_args(argv)
    try:
        {"info": cmd_info, "crop": cmd_crop, "fit": cmd_fit, "sheet": cmd_sheet, "sheets": cmd_sheets}[a.cmd](a)
    except ValueError as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
