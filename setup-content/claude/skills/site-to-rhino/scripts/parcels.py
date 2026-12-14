"""Parcels of the continuous cadastral map from V-World's data API, in a plane coordinate system, for the importer.

The answer is GeoJSON; the importer (components/1_importer.py) reads SHP. So both are written into --out:

    parcels.geojson            the answer's parcels, with their coordinate system named
    LSMD_CONT_LDREG_vworld.*   the same parcels as .shp .shx .dbf .prj .cpg: give this folder to the importer

S = this folder. Only Python is needed. The key comes from AccountSwitch's 키 tab through the secret-store skill,
as an environment variable; it is never an argument and never printed:

    node <secret-store>/scripts/secret.mjs run VWORLD_KEY VWORLD_DOMAIN -- python -B -X utf8 "S/parcels.py" fetch \
        --lot "<address with the lot number>" --lot <PNU> --out <dir> [--crs 5186] [--around 50]
    python -B -X utf8 "S/parcels.py" convert <answer.json> [<page 2> ...] --crs <the CRS it was asked in> --out <dir>

fetch    one or more --lot, each an address with its lot number or a PNU of 19 digits. The parcels are asked for in
         the plane system of --crs, so nothing is converted here; without --crs it is the belt the site lies in.
         --around adds the neighbouring parcels within that many metres of the site's box.
convert  an answer saved earlier (the API's whole answer or a plain GeoJSON FeatureCollection). One in longitude
         and latitude (--crs 4326) is projected with the full formulas into --to.

Leave VWORLD_DOMAIN out of the command when the 키 tab has none (a key that is not bound to an address).
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, HERE)
import ortho                                             # noqa: E402
import shp_write                                         # noqa: E402

API = "https://api.vworld.kr/req/"
LAYER = "LP_PA_CBND_BUBUN"                               # the continuous cadastral map in the 2D data API
NAME = "LSMD_CONT_LDREG_vworld"
BELTS = ("5185", "5186", "5187", "5188")
PLANE = ("5179",) + BELTS                                # what the importer knows
PAGE = 1000                                              # the API's largest page
MAX_BOX = 2.0e6                                          # and its largest search box, m2
LOT_RE = re.compile(r"(산)?\s*(\d+)(?:\s*-\s*(\d+))?")


class Stop(Exception):
    """A message for the user. Never holds a request address: the key is in it."""


# --- the API ------------------------------------------------------------------------------------------------------
def ask(path, **params):
    """One request -> the answer's `response` object. status is OK or NOT_FOUND; anything else stops."""
    key = os.environ.get("VWORLD_KEY", "").strip()
    domain = os.environ.get("VWORLD_DOMAIN", "").strip()
    if not key:
        raise Stop("VWORLD_KEY is not set. Run this through secret-store's `secret.mjs run VWORLD_KEY VWORLD_DOMAIN "
                   "-- ...`; the user enters the key in AccountSwitch's 키 tab.")
    params.update(version="2.0", format="json", errorformat="json", key=key)
    if domain:
        params["domain"] = domain
    answer, failed = None, ""
    try:
        with urllib.request.urlopen(API + path + "?" + urllib.parse.urlencode(params), timeout=60) as r:
            answer = json.loads(r.read().decode("utf-8"))["response"]
    except urllib.error.HTTPError as e:
        failed = "HTTP %d" % e.code
    except (OSError, ValueError, KeyError) as e:
        failed = type(e).__name__
    if failed:                                           # raised here, so that no address rides along in a traceback
        raise Stop("V-World did not answer the %s request (%s)" % (path, failed))
    if answer.get("status") not in ("OK", "NOT_FOUND"):
        err = answer.get("error") or {}
        text = "%s %s" % (err.get("code", "?"), err.get("text", ""))
        for secret in (key, domain):
            text = text.replace(secret, "***") if secret else text
        raise Stop("V-World refused the %s request: %s" % (path, text))
    return answer


def get_features(crs, **filters):
    """Every page of a GetFeature request in crs -> a list of GeoJSON features."""
    out, page = [], 1
    while True:
        a = ask("data", service="data", request="GetFeature", data=LAYER, crs="EPSG:" + crs, size=PAGE, page=page,
                **filters)
        if a["status"] == "NOT_FOUND":
            return out
        out += a["result"]["featureCollection"]["features"]
        if page >= int(a["page"]["total"]):
            return out
        page += 1


def lot_key(text):
    """The last lot number in an address: ('산' or '', main, sub), or None."""
    ms = list(LOT_RE.finditer(text))
    return (ms[-1].group(1) or "", int(ms[-1].group(2)), int(ms[-1].group(3) or 0)) if ms else None


def find_pnu(lot):
    """An address with its lot number, or a PNU -> (PNU, longitude or None)."""
    digits = re.sub(r"[\s-]", "", lot)
    if re.fullmatch(r"\d{19}", digits):
        return digits, None
    key = lot_key(lot)
    if key is None or not re.search(r"[가-힣]", lot.replace("산", "")):
        raise Stop("%r: give the address with its neighbourhood and lot number, or the PNU (19 digits)" % lot)
    a = ask("search", service="search", request="search", type="address", category="parcel", query=lot,
            crs="EPSG:4326", size=PAGE, page=1)
    items = a["result"]["items"] if a["status"] == "OK" else []
    # The search also returns lots that only begin alike (45 finds 45-1, 45-12), so the lot itself is compared.
    same = {i["id"]: i for i in items if lot_key(i["address"]["parcel"]) == key}
    if not same:
        raise Stop("%r: no parcel found (the search gave %d other lots)" % (lot, len(items)))
    if len(same) > 1:
        raise Stop("%r matches %d parcels; give one of these, or its PNU:\n%s"
                   % (lot, len(same), "\n".join("  %s  %s" % (p, i["address"]["parcel"])
                                                 for p, i in sorted(same.items())[:20])))
    (pnu, item), = same.items()
    return pnu, float(item["point"]["x"])


def belt_of(lon):
    """The belt whose central meridian (125, 127, 129, 131) is nearest."""
    return min(BELTS, key=lambda c: abs(ortho.TM[c]["lon0"] - lon))


# --- GeoJSON ------------------------------------------------------------------------------------------------------
def features_of(data):
    """The features of the API's whole answer, or of a plain FeatureCollection, and the CRS it names ('' if none)."""
    if "response" in data:
        r = data["response"]
        if r.get("status") != "OK":
            raise Stop("the saved answer holds no parcels: status %s" % r.get("status"))
        data = r["result"]["featureCollection"]
    if data.get("type") != "FeatureCollection":
        raise Stop("not a GeoJSON FeatureCollection nor an answer of the V-World data API")
    name = str(((data.get("crs") or {}).get("properties") or {}).get("name", ""))
    m = re.search(r"EPSG:.*?(\d{4,6})$", name)
    return data["features"], m.group(1) if m else ""


def polygons(feature):
    """-> [[outer ring, hole, ...], ...], each ring a list of (x, y)."""
    g = feature.get("geometry") or {}
    if g.get("type") == "Polygon":
        polys = [g["coordinates"]]
    elif g.get("type") == "MultiPolygon":
        polys = g["coordinates"]
    else:
        raise Stop("a parcel with the geometry %s: only Polygon and MultiPolygon are known" % g.get("type"))
    return [[[(p[0], p[1]) for p in ring] for ring in poly] for poly in polys]


def signed_area(ring):
    x0, y0 = ring[0]                                     # from the first point, so that large coordinates lose no digits
    return sum((a[0] - x0) * (b[1] - y0) - (b[0] - x0) * (a[1] - y0) for a, b in zip(ring, ring[1:])) / 2.0


def shp_parts(polys):
    """A shapefile's parts: every ring closed, outer rings clockwise, holes counter-clockwise (the specification)."""
    parts = []
    for poly in polys:
        for k, ring in enumerate(poly):
            if ring[0] != ring[-1]:
                ring = ring + [ring[0]]
            if (signed_area(ring) < 0) != (k == 0):
                ring = ring[::-1]
            parts.append(ring)
    return parts


def unique(features):
    seen, out = set(), []
    for f in features:
        k = f["properties"].get("pnu") or f["properties"].get("PNU") or f.get("id") or id(f)
        if k not in seen:
            seen.add(k)
            out.append(f)
    return out


def check_place(features, crs):
    """The coordinates must lie in Korea in the CRS they are said to be in. -> the longitude of the first point."""
    first = None
    for f in features:
        lon, lat = ortho.to_lonlat(crs, *polygons(f)[0][0][0])
        if not (123.0 < lon < 133.0 and 33.0 < lat < 39.5):
            raise Stop("the coordinates do not lie in Korea as EPSG:%s; --crs must name the system the answer was "
                       "asked in" % crs)
        first = lon if first is None else first
    return first


def write(features, crs, out):
    """Both files into out. The coordinates are written as they are, in crs (a plane system)."""
    out = os.path.abspath(out)
    if out == ROOT or out.startswith(ROOT + os.sep):
        raise Stop("--out must lie outside the skill folder")
    features = unique(features)
    if not features:
        raise Stop("no parcels to write")
    shapes, rows, names = [], [], []
    for f in features:
        shapes.append(shp_parts(polygons(f)))
        row = {str(k).upper()[:10]: ("" if v is None else str(v)) for k, v in f["properties"].items()}
        # The register kind of the downloaded cadastral map, which the API leaves out: digit 11 of the PNU.
        if re.fullmatch(r"\d{19}", row.get("PNU", "")):
            row.setdefault("BCHK", row["PNU"][10])
        rows.append(row)
        names += [k for k in row if k not in names]
    fields = [(n, "C", max(1, min(254, max(len(r.get(n, "").encode("utf-8")) for r in rows))), 0) for n in names]
    shp_write.write(out, NAME, 5, shapes, fields, [[r.get(n, "") for n in names] for r in rows],
                    shp_write.prj_text(crs), "UTF-8")
    with open(os.path.join(out, "parcels.geojson"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump({"type": "FeatureCollection", "name": NAME,
                   "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::" + crs}},
                   "features": features}, fh, ensure_ascii=False)
    return features


# --- commands -----------------------------------------------------------------------------------------------------
def fetch(lots, out, crs=None, around=0.0):
    """-> dict(crs, pnus, features). The command line only prints it, so another script can call it."""
    if crs and crs not in PLANE:
        raise Stop("--crs is one of %s" % ", ".join(PLANE))
    found = [find_pnu(lot) for lot in lots]
    pnus = list(dict.fromkeys(p for p, _ in found))
    if not crs:
        lon = next((x for _, x in found if x is not None), None)
        if lon is None:                                  # PNUs only: where the first one lies, asked in UTM-K
            lon = check_place(get_features("5179", attrFilter="pnu:=:" + pnus[0]), "5179")
        crs = belt_of(lon) if lon is not None else "5186"
    features = []
    for p in pnus:
        got = get_features(crs, attrFilter="pnu:=:" + p)
        if not got:
            raise Stop("PNU %s: no such parcel" % p)
        features += got
    if around > 0:
        pts = [p for f in features for poly in polygons(f) for ring in poly for p in ring]
        box = (min(p[0] for p in pts) - around, min(p[1] for p in pts) - around,
               max(p[0] for p in pts) + around, max(p[1] for p in pts) + around)
        if (box[2] - box[0]) * (box[3] - box[1]) > MAX_BOX:
            raise Stop("the box around the site is larger than the 2 km2 the API searches: a smaller --around")
        features += get_features(crs, geomFilter="BOX(%.3f,%.3f,%.3f,%.3f)" % box)
    check_place(features, crs)
    return dict(crs=crs, pnus=pnus, features=write(features, crs, out))


def convert(paths, out, crs=None, to=None):
    """Saved answers -> dict(crs, asked, features)."""
    features, named = [], set()
    for p in paths:
        with open(p, encoding="utf-8-sig") as f:
            got, name = features_of(json.load(f))
        features += got
        named |= {name} if name else set()
    named |= {ortho.norm_crs(crs)} if crs else set()
    if not named:
        raise Stop("--crs is needed: the API's answer does not say which system its coordinates are in")
    if len(named) > 1:
        raise Stop("the files and --crs name different systems: %s" % ", ".join(sorted(named)))
    crs = ortho.norm_crs(named.pop())
    lon = check_place(features, crs)
    if to and to not in PLANE:
        raise Stop("--to is one of %s" % ", ".join(PLANE))
    to = to or (crs if crs in PLANE or lon is None else belt_of(lon))
    if to != crs:
        features = [dict(f, geometry={"type": "MultiPolygon", "coordinates": [
            [[list(ortho.transform(crs, to, x, y)) for x, y in ring] for ring in poly] for poly in polygons(f)]})
            for f in features]
    return dict(crs=to, asked=crs, features=write(features, to, out))


def code(text):
    return text.upper().replace("EPSG:", "").strip()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch")
    f.add_argument("--lot", action="append", required=True, help="an address with its lot number, or a PNU; repeat it")
    f.add_argument("--crs", type=code, help="5179, 5185, 5186, 5187 or 5188; without it the belt the site lies in")
    f.add_argument("--around", type=float, default=0.0, help="also the parcels within this many metres")
    f.add_argument("--out", required=True)
    c = sub.add_parser("convert")
    c.add_argument("file", nargs="+")
    c.add_argument("--crs", type=code, help="the system the answer was asked in")
    c.add_argument("--to", type=code, help="write in another plane system")
    c.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    if a.cmd == "fetch":
        r = fetch(a.lot, a.out, a.crs, a.around)
        print("site      %d parcels: %s" % (len(r["pnus"]), ", ".join(r["pnus"])))
        print("CRS       EPSG:%s, %s; asked for in it, nothing converted"
              % (r["crs"], "as given" if a.crs else "the belt the site lies in (--crs takes another)"))
    else:
        r = convert(a.file, a.out, a.crs, a.to)
        print("CRS       EPSG:%s%s" % (r["crs"], "" if r["asked"] == r["crs"] else ", projected from EPSG:" + r["asked"]))
    print("written   %d parcels, %s.shp and parcels.geojson" % (len(r["features"]), NAME))
    print("next      the importer's folder: %s" % os.path.abspath(a.out))
    print("keep      inside the project, never in a public place; source line: 국토교통부, 브이월드 (연속지적도)")


if __name__ == "__main__":
    try:
        main()
    except (Stop, ValueError) as e:
        sys.exit("parcels.py: %s" % e)
