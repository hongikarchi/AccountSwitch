"""data/ngii_spec.json + components/1_importer.py  ->  <out>/1_importer.py, the copy that is pasted into Grasshopper.

The importer source holds no dictionary, only the placeholder __SPEC_BLOB__. This packs the dictionary (zlib, then
base64) into that place, so that the pasted component depends on no file and a .gh file that holds it opens on a
PC without this skill. Run it once before the first paste, and again after the dictionary or the importer changed.

    python -X utf8 build.py --out <folder outside the skill>

Nothing is written into the skill folder.
"""
import argparse
import base64
import json
import os
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SPEC = os.path.join(ROOT, "data", "ngii_spec.json")
SOURCE = os.path.join(ROOT, "components", "1_importer.py")
MARK = "__SPEC_BLOB__"


def build(out_dir, spec_path=SPEC):
    """Write <out_dir>/1_importer.py and return its path."""
    if os.path.abspath(out_dir).startswith(os.path.abspath(ROOT) + os.sep) or \
            os.path.abspath(out_dir) == os.path.abspath(ROOT):
        raise SystemExit("--out must lie outside the skill folder")
    with open(spec_path, "r", encoding="utf-8") as f:
        spec = json.load(f)
    for key in ("layers", "fields", "codes", "scls"):
        if key not in spec:
            raise SystemExit("the dictionary has no '%s' key: %s" % (key, spec_path))
    raw = json.dumps(spec, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    blob = base64.b64encode(zlib.compress(raw, 9)).decode("ascii")
    with open(SOURCE, "r", encoding="utf-8") as f:
        src = f.read()
    if src.count(MARK) != 1:
        raise SystemExit("components/1_importer.py must hold the placeholder %s exactly once" % MARK)
    src = src.replace(MARK, blob)
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, "1_importer.py")
    compile(src, out, "exec")                            # a syntax check
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(src)
    return out, spec, len(raw), len(blob)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", required=True, help="folder for the built 1_importer.py, outside the skill folder")
    ap.add_argument("--spec", default=SPEC, help="another dictionary file (default: data/ngii_spec.json)")
    a = ap.parse_args(argv)
    out, spec, n_raw, n_blob = build(a.out, a.spec)
    print("dictionary  %d layers, %d attribute items, %d code values, %d unified codes"
          % (len(spec["layers"]), len(spec["fields"]), len(spec["codes"]), len(spec["scls"])))
    print("packed      %d bytes -> %d characters" % (n_raw, n_blob))
    print("built       %s" % out)
    print("next        python -X utf8 %s" % os.path.join(HERE, "selftest.py"))


if __name__ == "__main__":
    sys.exit(main())
