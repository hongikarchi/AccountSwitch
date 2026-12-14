"""Writes one layer as a shapefile set (.shp .shx .dbf .prj .cpg) in plain Python.

Used by parcels.py (parcels of the V-World data API for the importer) and by fixtures.py (the tests' made-up maps).
"""
import os
import struct

import ortho

WKT_TM = ('PROJCS["%s",GEOGCS["GCS_Korea_2000",DATUM["D_Korea_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]],'
          'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],'
          'PARAMETER["False_Easting",%.1f],PARAMETER["False_Northing",%.1f],PARAMETER["Central_Meridian",%s],'
          'PARAMETER["Scale_Factor",%s],PARAMETER["Latitude_Of_Origin",38.0],UNIT["Meter",1.0]]')
NAMES = {
    "5179": "Korea_2000_Korea_Unified_Coordinate_System",
    "5185": "Korea_2000_Korea_West_Belt_2010",
    "5186": "Korea_2000_Korea_Central_Belt_2010",
    "5187": "Korea_2000_Korea_East_Belt_2010",
    "5188": "Korea_2000_Korea_East_Sea_Belt_2010",
}


def prj_text(epsg):
    """The .prj of one of the Korea 2000 plane systems the importer knows."""
    c = ortho.TM[epsg]
    return WKT_TM % (NAMES[epsg], c["fe"], c["fn"], c["lon0"], c["k0"])


def fit_bytes(text, length, encoding):
    """text in encoding, at most length bytes, never cut in the middle of a letter."""
    raw = text.encode(encoding, "replace")
    while len(raw) > length:
        text = text[:-1]
        raw = text.encode(encoding, "replace")
    return raw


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
                raw = fit_bytes("" if v is None else str(v), length, encoding)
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


def write(folder, name, shape_type, shapes, fields, rows, prj, cpg):
    """One layer into folder. prj is the text of the .prj, cpg the encoding of the attributes ("UTF-8", "EUC-KR")."""
    os.makedirs(folder, exist_ok=True)
    base = os.path.join(folder, name)
    _shp(base, shape_type, shapes)
    _dbf(base + ".dbf", fields, rows, "euc-kr" if cpg.upper() == "EUC-KR" else "utf-8")
    with open(base + ".prj", "w", encoding="ascii") as f:
        f.write(prj)
    with open(base + ".cpg", "w", encoding="ascii") as f:
        f.write(cpg)
