"""Index the memos of a review so that each remark of the talk can be tied to a place.

    uv run --no-project --with pymupdf --with pillow python -X utf8 memo_index.py <memo files ...> --out <dir> [--base <original.pdf>]

Memo files: PDFs (with comment annotations, or flattened with handwriting on them), and pictures (photos of marked-up
prints, sketches, screenshots). For each PDF page it writes an overview picture; for each mark a numbered crop:
- annotations of the PDF (notes, highlights, ink, shapes, free text) with their text and author;
- with --base (the same document before it was marked up), the places where the memo differs from it: handwriting and
  sketches drawn onto a flattened PDF, found by comparing the pages. Pages are matched by their number.
Pictures are listed with a reduced copy to look at.
Writes index.json and index.md (a table: file, page, mark, kind, text, crop) into --out. Nothing is interpreted here:
reading handwriting and sketches is done by looking at the crops.
A box is drawn wherever the memo differs from the base, so a base that is a later or earlier version of the document
also gives boxes where the document itself changed: tell the pen from the page by looking.
"""
import argparse
import json
import pathlib

import fitz
from PIL import Image, ImageChops, ImageDraw

BOX = (0, 190, 255)            # the boxes drawn on the overviews: light blue, since pens are mostly red, pink or black
PIC = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}


def shot(page, dpi, clip=None):
    pm = page.get_pixmap(dpi=dpi, clip=clip, alpha=False)
    return Image.frombytes("RGB", (pm.width, pm.height), pm.samples)


def diff_boxes(a, b, cell=8, level=40):
    """Rectangles (in pixels of the two same-sized pictures) around the groups of cells where they differ."""
    df = ImageChops.difference(a, b).convert("L").point(lambda t: 255 if t > level else 0)
    w, h = df.size
    gw, gh = (w + cell - 1) // cell, (h + cell - 1) // cell
    small = df.resize((gw, gh), Image.BOX).point(lambda t: 255 if t > 6 else 0)
    px = small.load()
    on = {(x, y) for y in range(gh) for x in range(gw) if px[x, y]}
    seen, boxes = set(), []
    for start in sorted(on):
        if start in seen:
            continue
        stack, cells = [start], []
        seen.add(start)
        while stack:
            x, y = stack.pop()
            cells.append((x, y))
            for dx in (-2, -1, 0, 1, 2):                 # cells up to two apart belong to one mark
                for dy in (-2, -1, 0, 1, 2):
                    q = (x + dx, y + dy)
                    if q in on and q not in seen:
                        seen.add(q)
                        stack.append(q)
        if len(cells) < 2:
            continue                                      # a speck
        xs, ys = [c[0] for c in cells], [c[1] for c in cells]
        boxes.append((min(xs) * cell, min(ys) * cell, (max(xs) + 1) * cell, (max(ys) + 1) * cell))
    return boxes


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("files", nargs="+")
    ap.add_argument("--out", required=True)
    ap.add_argument("--base", help="the document before it was marked up, to find handwriting on a flattened memo")
    a = ap.parse_args()
    out = pathlib.Path(a.out)
    (out / "pages").mkdir(parents=True, exist_ok=True)
    (out / "marks").mkdir(exist_ok=True)
    base = fitz.open(a.base) if a.base else None
    rows, notes = [], []
    for name in a.files:
        p = pathlib.Path(name)
        if p.suffix.lower() in PIC:
            im = Image.open(p).convert("RGB")
            im.thumbnail((2000, 2000))
            dst = out / "pages" / f"{p.stem}.jpg"
            im.save(dst, quality=88)
            rows.append({"file": p.name, "page": None, "mark": None, "kind": "picture", "text": "", "crop": str(dst.relative_to(out))})
            continue
        d = fitz.open(p)
        if base is not None and base.page_count != d.page_count:
            notes.append(f"{p.name}: {d.page_count} pages, the base has {base.page_count}; pages are matched by number")
        for i, pg in enumerate(d):
            over = shot(pg, 80)
            draw = ImageDraw.Draw(over)
            k = 80 / 72
            marks = []
            for an in pg.annots() or []:
                info = an.info or {}
                marks.append({"kind": an.type[1], "rect": fitz.Rect(an.rect), "text": (info.get("content") or "").strip(), "author": info.get("title") or ""})
            if base is not None and i < base.page_count:
                x, y = shot(pg, 50), shot(base[i], 50)
                if x.size == y.size:
                    for b in diff_boxes(x, y):
                        r = fitz.Rect(*(v * 72 / 50 for v in b))
                        if not any((m["rect"] & r).get_area() > 0.5 * r.get_area() for m in marks):
                            marks.append({"kind": "drawn on the page", "rect": r, "text": "", "author": ""})
                else:
                    notes.append(f"{p.name} page {i + 1}: another size than the base page, not compared")
            marks.sort(key=lambda m: (round(m["rect"].y0 / 40), m["rect"].x0))
            for n, m in enumerate(marks, 1):
                r = m["rect"]
                clip = fitz.Rect(r.x0 - 40, r.y0 - 40, r.x1 + 40, r.y1 + 40) & pg.rect
                crop = out / "marks" / f"{p.stem}_p{i + 1:02d}_m{n:02d}.jpg"
                if not clip.is_empty:
                    shot(pg, 150, clip).save(crop, quality=88)
                draw.rectangle([r.x0 * k, r.y0 * k, r.x1 * k, r.y1 * k], outline=BOX, width=2)
                draw.text((r.x0 * k + 3, max(0, r.y0 * k - 12)), str(n), fill=BOX)
                rows.append({"file": p.name, "page": i + 1, "mark": n, "kind": m["kind"], "text": m["text"], "author": m["author"],
                             "at_pt": [round(v, 1) for v in r], "crop": str(crop.relative_to(out))})
            if marks or base is None:
                over.save(out / "pages" / f"{p.stem}_p{i + 1:02d}.jpg", quality=85)
            if not marks:
                rows.append({"file": p.name, "page": i + 1, "mark": None, "kind": "no mark found", "text": "",
                             "crop": f"pages/{p.stem}_p{i + 1:02d}.jpg" if base is None else ""})
    (out / "index.json").write_text(json.dumps({"rows": rows, "notes": notes}, ensure_ascii=False, indent=1), encoding="utf-8")
    md = ["| file | page | mark | kind | text | crop |", "|---|---|---|---|---|---|"]
    for r in rows:
        md.append(f"| {r['file']} | {r['page'] or ''} | {r['mark'] or ''} | {r['kind']} | {r['text'][:120].replace('|', '/')} | {r['crop']} |")
    (out / "index.md").write_text("\n".join(md + [""] + notes) + "\n", encoding="utf-8")
    marked = sum(1 for r in rows if r["mark"])
    print(f"{len(a.files)} files, {marked} marks on {len({(r['file'], r['page']) for r in rows if r['mark']})} pages -> {out / 'index.md'}")
    for n in notes:
        print("note:", n)


if __name__ == "__main__":
    main()
