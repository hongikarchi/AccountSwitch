"""DWG to DXF without a CAD window: Rhino 8 loaded headless (Rhino.Inside) imports the DWG into a headless document
and exports it as DXF. Rhino's DWG reader keeps model-space entities, layers (colour, on/off), blocks, hatches, texts
and linetypes; paper-space layouts come out empty.

    uv run --no-project --python 3.13 --with rhinoinside --with pythonnet python -X utf8 dwg2dxf_rhino.py \
        <in.dwg> <out.dxf> [--rhino-system "C:\\Program Files\\Rhino 8\\System"]

Python 3.13: pythonnet does not load on 3.14 yet. Work on local copies of a firm's drawings only. dwg_to_figma.py
calls this by itself when it is given a DWG.
"""
import argparse
import pathlib
import sys
import time

DEFAULT_RHINO = r"C:\Program Files\Rhino 8\System"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--rhino-system", default=DEFAULT_RHINO, help="Rhino 8's System folder")
    a = ap.parse_args()
    import rhinoinside
    rhinoinside.load(a.rhino_system)
    import Rhino  # noqa: E402

    t0 = time.time()
    doc = Rhino.RhinoDoc.CreateHeadless(None)
    if not doc.Import(a.src):
        sys.exit(f"import failed: {a.src}")
    n = doc.Objects.Count
    if not doc.Export(a.dst):
        sys.exit(f"export failed: {a.dst}")
    doc.Dispose()
    bak = pathlib.Path(a.dst + "bak")
    if bak.exists():
        bak.unlink()
    print(f"dwg2dxf {pathlib.Path(a.src).name}: {n} objects, {time.time() - t0:.1f} s")


if __name__ == "__main__":
    main()
