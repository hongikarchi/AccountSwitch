"""Merge page PDFs exported from Figma (one frame a file) into one document, in file-name order.

    uv run --no-project --with pymupdf python -X utf8 pdf_merge.py <pages folder> <out.pdf> [--pages N] [--size WxH]

The files are named NN_<frame id>.pdf so that their names sort in page order. Nothing is recompressed here: the
result is the full-quality source, and the compress-pdf skill makes the copy that is sent.
--pages N   stop unless there are exactly N files
--size WxH  stop unless every page is W x H pt (for example 1191x842 for A3 landscape). Without it, every page must be
            the size of the first one.
"""
import argparse
import pathlib
import sys

import fitz


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pages"); ap.add_argument("dst")
    ap.add_argument("--pages", dest="count", type=int, default=0, help="the number of files expected (0: any)")
    ap.add_argument("--size", help="every page's size in pt, as WxH (default: the first page's)")
    a = ap.parse_args()
    files = sorted(pathlib.Path(a.pages).glob("*.pdf"))
    if not files or (a.count and len(files) != a.count):
        sys.exit(f"{len(files)} page files in {a.pages}, expected {a.count or 'at least one'}")
    want = tuple(float(v) for v in a.size.lower().split("x")) if a.size else None
    out, bad = fitz.open(), []
    for p in files:
        d = fitz.open(p)
        r = d[0].rect
        want = want or (r.width, r.height)
        if d.page_count != 1 or abs(r.width - want[0]) > 0.5 or abs(r.height - want[1]) > 0.5:
            bad.append((p.name, d.page_count, round(r.width, 1), round(r.height, 1)))
        out.insert_pdf(d)
        d.close()
    if bad:
        sys.exit(f"not one page of {want[0]:g} x {want[1]:g} pt each: {bad}")
    dst = pathlib.Path(a.dst)
    out.save(dst, garbage=3, deflate=True)
    print(f"merged {len(files)} pages of {want[0]:g} x {want[1]:g} pt, {dst.stat().st_size / 1e6:.1f} MB: {files[0].name} ... {files[-1].name}")


if __name__ == "__main__":
    main()
