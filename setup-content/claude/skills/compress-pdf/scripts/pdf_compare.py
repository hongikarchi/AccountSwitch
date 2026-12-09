"""Check a lightened PDF against the full one it was made from, page by page, before it leaves.

    uv run --no-project --with pymupdf --with pillow python -X utf8 pdf_compare.py <full.pdf> <light.pdf> [--sheet out.png]

Prints: pages whose words differ (text must stay text: an empty list is a pass); per page the share of pixels that
differ by more than 24 levels at 150 dpi and the mean difference, worst first (resampled pictures give up to about
1 %, a page of detailed photographs up to 4 %, as scattered specks; something moved, cut or recoloured shows as a
solid area: always look at the worst page); and how long each file takes to draw all pages at 100 dpi. --sheet writes
the worst page of both files side by side with their difference.
"""
import argparse
import pathlib
import time

import fitz
from PIL import Image, ImageChops, ImageStat


def shot(page, dpi):
    pm = page.get_pixmap(dpi=dpi, alpha=False)
    return Image.frombytes("RGB", (pm.width, pm.height), pm.samples)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("full"); ap.add_argument("light")
    ap.add_argument("--sheet", help="write the worst page of both files and their difference to this picture")
    a = ap.parse_args()
    f, g = fitz.open(a.full), fitz.open(a.light)
    if f.page_count != g.page_count:
        raise SystemExit(f"page counts differ: {f.page_count} and {g.page_count}")
    words = [i + 1 for i in range(f.page_count)
             if sorted(w[4] for w in f[i].get_text("words")) != sorted(w[4] for w in g[i].get_text("words"))]
    print("pages", g.page_count, "; pages whose words differ:", words)
    rows = []
    for i in range(f.page_count):
        df = ImageChops.difference(shot(f[i], 150), shot(g[i], 150)).convert("L")
        h = df.histogram()
        rows.append((round(100 * sum(h[25:]) / sum(h), 3), round(ImageStat.Stat(df).mean[0], 2), i + 1))
    rows.sort(reverse=True)
    print("page: % of pixels off by more than 24 levels, mean difference (0-255)")
    for off, mean, no in rows[:8]:
        print(f" page {no}: {off} %, {mean}")
    for name, d in ((a.full, f), (a.light, g)):
        t0 = time.time()
        for pg in d:
            pg.get_pixmap(dpi=100)
        print(f"{pathlib.Path(name).name}: {pathlib.Path(name).stat().st_size / 1e6:.1f} MB, draws all pages in {time.time() - t0:.1f} s")
    if a.sheet:
        no = rows[0][2] - 1
        x, y = shot(f[no], 58), shot(g[no], 58)
        df = ImageChops.difference(x, y).convert("L").point(lambda t: 255 if t > 24 else 0).convert("RGB")
        s = Image.new("RGB", (x.width * 3 + 20, x.height), (255, 0, 255))
        for k, im in enumerate((x, y, df)):
            s.paste(im, (k * (x.width + 10), 0))
        s.save(a.sheet)
        print("sheet of page", no + 1, "->", a.sheet)


if __name__ == "__main__":
    main()
