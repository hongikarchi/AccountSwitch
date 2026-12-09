"""Convert one uploaded drawing PDF into an SVG (or a 300 dpi PNG) and check the result.

Drawings arrive as one-page PDFs (AutoCAD/ZWCAD with a CTB plot style, or Rhino). link_to_figma.py puts each
drawing into Figma (SVG imports as editable vectors); the same SVG also shows in a browser (`<img src=...svg>`).
Conversion is checked, not trusted: the converted picture is rendered and compared with a render of the PDF itself.
Tests: tests/test_pdf_drawing.py.

    convert(pdf, out_dir, box_pt=None) -> dict

The caller's rule: ``ok`` True means apply at once; ``ok`` False means hold for the user. ``ok`` is True only when the
SVG passed every check and the PDF itself has no problem a person must see. It is False when
- the PDF cannot be read, has no page, or the page is empty;
- a font is not embedded (the PDF then depends on the viewer's fonts);
- the SVG was over a size limit or failed the check, so a PNG was placed instead (a person looks once);
- the PNG could not be made either (then ``file`` is "").
When the PDF cannot be read or its page is empty, nothing is written: ``file`` and ``check_png`` are "" (``kind``
stays "png" only to keep the type). ``<stem>_check.png`` has one row per render compared: the failed SVG's row first
when there is one, then the placed file's row.

Method
1. PyMuPDF opens the PDF; page 1 is used. Fonts without an embedded file are reported (Type3 fonts are glyph
   procedures inside the PDF, such as AutoCAD SHX text, and count as embedded).
2. ``page.get_svg_image(text_as_path=True)`` writes the SVG; text becomes outlines, so Figma and browsers show the
   same glyphs. Hairlines are fixed (see MIN_STROKE_PT). The root width/height are set in pt with the viewBox kept.
3. An SVG over MAX_SVG_BYTES or with more than MAX_SVG_ELEMENTS path/use elements falls back to a PNG.
4. Check: the PDF is rendered by MuPDF and the SVG by Chromium (Playwright, an <img> at exact pixel size on white),
   both at the same pixel size, then compared in grayscale (see ``compare``). The PNG fallback is checked the same
   way; this guards the code and should pass trivially.

What the MuPDF version in use (1.28) does with hairlines, found while writing this module:
- A PDF line of width 0 ("0 w") is written to the SVG with no stroke-width attribute, which SVG reads as 1 user
  unit: 1 pt under an identity transform (the line gets thicker) or e.g. 0.072 pt under a CAD-style scaled
  transform (the line nearly vanishes). MuPDF writes stroke-width="1" for a real 1 pt line, so a stroked element
  with no stroke-width anywhere up its tree is a hairline.
- MuPDF's own rasterizer draws a 0-width line at about 0.2 px of ink, not one full pixel. The reference render
  therefore sets MuPDF's graphics minimum line width to MIN_STROKE_PT, so the reference shows the PDF as it prints
  under the same rule the SVG gets. That setting is process-wide; it is always reset to 0 afterwards and is never
  active while the SVG is written.

Known limits: lineweights and colours come from the PDF as exported (the CTB is applied at export); layer names are
not kept; the check is grayscale, so a colour change of equal darkness is not caught.
"""
from __future__ import annotations

import contextlib
import math
import pathlib
import re
import time
import urllib.parse

import numpy as np
from PIL import Image

try:
    import pymupdf as fitz
except ImportError:  # older PyMuPDF
    import fitz

# The thinnest line the converted drawing may hold, in PDF units (pt). 0.1 mm = 0.1 / 25.4 * 72 = 0.283 pt: the
# thinnest pen of a usual CTB, about one 300 dpi printer dot, and the width at which a line still shows on screen and
# on paper. PDF hairlines (width 0) mean "one device pixel" and have no width of their own; SVG has no such idea and
# draws width 0 as nothing, so every stroke thinner than this (0 included) is set to this. It assumes the PDF page
# prints at its own size (an A3 PDF on an A3 page); a big sheet shrunk into a small box prints its lines thinner.
MIN_STROKE_PT = 0.1 / 25.4 * 72

MAX_SVG_BYTES = 9_500_000      # Figma takes 10 MB per uploaded file; keep a margin.
MAX_SVG_ELEMENTS = 60_000      # <path> + <use> elements; beyond this Figma becomes very slow.
FALLBACK_DPI = 300             # the PNG fallback, at the printed size of the box (or of the page)

INK_LEVEL = 200                # a gray value below this is ink
EMPTY_LEVEL = 250              # a page with no pixel below this is empty
COVERAGE_MIN, COVERAGE_MAX = 0.85, 1.15   # converted ink / PDF ink
MAX_MISSING = 0.01             # ink in the PDF render absent from the converted render, share of PDF ink pixels
MAX_EXTRA = 0.01               # ink in the converted render absent from the PDF render, same base
CHECK_LONG_MIN, CHECK_LONG_MAX = 3000, 6000   # pixel size of the check renders, long side
PANEL_LONG = 1600              # long side of each panel in <stem>_check.png


# --- SVG ---------------------------------------------------------------------------------------------------------
_TAG = re.compile(r"<(/?)([A-Za-z][\w:.-]*)((?:[^>\"']|\"[^\"]*\"|'[^']*')*?)(/?)>")
_ATTR = re.compile(r"""\s([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')""")
_FN = re.compile(r"(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)")
_NUM = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def _mul(m, n):
    """m then n: the affine product of two (a, b, c, d, e, f) matrices, as in SVG."""
    a, b, c, d, e, f = m
    A, B, C, D, E, F = n
    return (a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f)


def _parse_transform(s):
    m = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    for fn, args in _FN.findall(s or ""):
        v = [float(x) for x in _NUM.findall(args)]
        if fn == "matrix" and len(v) == 6:
            n = tuple(v)
        elif fn == "translate":
            n = (1, 0, 0, 1, v[0], v[1] if len(v) > 1 else 0)
        elif fn == "scale":
            n = (v[0], 0, 0, v[1] if len(v) > 1 else v[0], 0, 0)
        elif fn == "rotate":
            r = math.radians(v[0])
            n = (math.cos(r), math.sin(r), -math.sin(r), math.cos(r), 0, 0)
            if len(v) == 3:
                n = _mul(_mul((1, 0, 0, 1, v[1], v[2]), n), (1, 0, 0, 1, -v[1], -v[2]))
        elif fn == "skewX":
            n = (1, 0, math.tan(math.radians(v[0])), 1, 0, 0)
        elif fn == "skewY":
            n = (1, math.tan(math.radians(v[0])), 0, 1, 0, 0)
        else:
            continue
        m = _mul(m, n)
    return m


def _expansion(m):
    """How much a matrix scales a length (the square root of its area scale), as MuPDF uses for line widths."""
    return math.sqrt(abs(m[0] * m[3] - m[1] * m[2])) or 1.0


def _fmt(x):
    return f"{x:.6g}"


def fix_hairlines(svg: str, min_width: float = MIN_STROKE_PT) -> tuple[str, int]:
    """Set every stroke thinner than min_width (in root user units, = PDF pt) to min_width.

    A stroked element with no stroke-width on itself or any ancestor is a PDF hairline (MuPDF leaves the attribute
    out for width 0) and is fixed too. Widths are measured through the element's and its ancestors' transforms.
    Elements inside <defs>, <clipPath>, <mask>, <symbol> or <pattern> are reached through references whose
    transform is not known here; they are measured with their own transforms only. Returns (svg, fixed count).
    """
    out = []
    pos = 0
    fixed = 0
    # stack entries: (tag name, matrix, stroke, stroke-width or None)
    stack = [("", (1.0, 0.0, 0.0, 1.0, 0.0, 0.0), None, None)]
    for t in _TAG.finditer(svg):
        closing, name, attrs, selfclose = t.group(1), t.group(2), t.group(3), t.group(4)
        if closing:
            if len(stack) > 1:
                stack.pop()
            continue
        if name.startswith(("!", "?")):
            continue
        a = {k: v[1:-1] for k, v in _ATTR.findall(" " + attrs)}
        _, pm, pstroke, psw = stack[-1]
        m = _mul(pm, _parse_transform(a["transform"])) if "transform" in a else pm
        stroke = a.get("stroke", pstroke)
        sw = a.get("stroke-width", psw)
        if stroke and stroke != "none" and name in ("path", "line", "polyline", "polygon", "rect", "circle",
                                                    "ellipse", "use"):
            try:
                w = float(sw) if sw is not None else 0.0
            except ValueError:
                w = 0.0
            e = _expansion(m)
            if w * e < min_width - 1e-9:
                new = _fmt(min_width / e)
                tag = t.group(0)
                if "stroke-width" in a:
                    tag = re.sub(r"""(\sstroke-width\s*=\s*)("[^"]*"|'[^']*')""", rf'\g<1>"{new}"', tag, count=1)
                else:
                    tag = tag[:len(name) + 1] + f' stroke-width="{new}"' + tag[len(name) + 1:]
                out.append(svg[pos:t.start()])
                out.append(tag)
                pos = t.end()
                fixed += 1
                sw = new
        if not selfclose:
            stack.append((name, m, stroke, sw))
    out.append(svg[pos:])
    return "".join(out), fixed


def _set_root_size(svg: str, w_pt: float, h_pt: float) -> str:
    """Root <svg>: width/height in pt matching the page, viewBox kept (added if absent)."""
    m = re.search(r"<svg\b[^>]*>", svg)
    if not m:
        return svg
    tag = m.group(0)
    if "viewBox" not in tag:
        tag = tag[:-1] + f' viewBox="0 0 {_fmt(w_pt)} {_fmt(h_pt)}">'
    tag = re.sub(r"""\s(width|height)\s*=\s*("[^"]*"|'[^']*')""", "", tag)
    tag = tag.replace("<svg", f'<svg width="{_fmt(w_pt)}pt" height="{_fmt(h_pt)}pt"', 1)
    return svg[:m.start()] + tag + svg[m.end():]


def make_svg(page, fix: bool = True, min_stroke_pt: float = MIN_STROKE_PT) -> tuple[str, int]:
    """The page as SVG text with outlined text; fix=False skips the hairline fix (for tests). Returns (svg, fixed).
    min_stroke_pt: the thinnest stroke written (default 0.1 mm; a caller may set its own floor)."""
    with _min_line_width(0.0):          # never let a reference-render setting leak into the SVG
        svg = page.get_svg_image(text_as_path=True)
    fixed = 0
    if fix:
        svg, fixed = fix_hairlines(svg, min_stroke_pt)
    # MuPDF repeats the SVG defaults on every path; dropping them saves about a quarter of the file. Only when no
    # group sets them, so nothing inherits a different value.
    if not re.search(r"<g\b[^>]*stroke-line(?:cap|join)", svg):
        svg = svg.replace(' stroke-linecap="butt"', "").replace(' stroke-linejoin="miter"', "")
    return _set_root_size(svg, page.rect.width, page.rect.height), fixed


def count_elements(svg: str) -> int:
    return len(re.findall(r"<(?:path|use)\b", svg))


# --- rendering -----------------------------------------------------------------------------------------------------
@contextlib.contextmanager
def _min_line_width(px: float):
    """MuPDF's minimum stroke width in device pixels; process-wide, so always reset to 0."""
    fitz.TOOLS.set_graphics_min_line_width(px)
    try:
        yield
    finally:
        fitz.TOOLS.set_graphics_min_line_width(0.0)


def render_pdf(page, zoom: float, gray: bool = True):
    """The page by MuPDF with hairlines at MIN_STROKE_PT, as a numpy array (H, W) gray or (H, W, 3) RGB."""
    with _min_line_width(MIN_STROKE_PT * zoom):
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False,
                              colorspace=fitz.csGRAY if gray else fitz.csRGB)
    a = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, pix.n)
    return a[:, :, 0].copy() if gray else a.copy()


def check_zoom(page_w: float, page_h: float) -> float:
    """Pixels per pt for the check renders: MIN_STROKE_PT at one pixel, within the long-side limits."""
    long_pt = max(page_w, page_h)
    px = min(max(long_pt / MIN_STROKE_PT, CHECK_LONG_MIN), CHECK_LONG_MAX)
    return px / long_pt


@contextlib.contextmanager
def _browser():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b = None
        for ch in ("msedge", "chrome"):
            try:
                b = pw.chromium.launch(channel=ch)
                b.used_channel = ch
                break
            except Exception:
                pass
        if b is None:
            b = pw.chromium.launch()
            b.used_channel = "chromium"
        try:
            yield b
        finally:
            b.close()


def render_in_browser(browser, image: pathlib.Path, w: int, h: int):
    """An image file shown as <img> at exactly w x h CSS px on white, screenshot at 1 px per CSS px, gray array."""
    html = image.with_name("_render_check.html")
    html.write_text(
        '<!doctype html><html><head><meta charset="utf-8">'
        "<style>html,body{margin:0;padding:0;background:#fff;overflow:hidden}"
        f"img{{display:block;width:{w}px;height:{h}px}}</style></head>"
        f'<body><img src="{urllib.parse.quote(image.name)}"></body></html>', encoding="utf-8")
    try:
        pg = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=1)
        try:
            pg.goto(html.as_uri())
            pg.evaluate("document.querySelector('img').decode()")
            ok = pg.evaluate("document.querySelector('img').naturalWidth > 0")
            if not ok:
                raise RuntimeError(f"the browser could not show {image.name}")
            png = pg.screenshot(clip={"x": 0, "y": 0, "width": w, "height": h}, type="png")
        finally:
            pg.close()
    finally:
        html.unlink(missing_ok=True)
    import io
    return np.asarray(Image.open(io.BytesIO(png)).convert("L"))


# --- comparison ------------------------------------------------------------------------------------------------------
def _dilate(mask):
    """A boolean mask grown by one pixel in all eight directions."""
    p = np.pad(mask, 1)
    h, w = mask.shape
    out = np.zeros_like(mask)
    for dy in range(3):
        for dx in range(3):
            out |= p[dy:dy + h, dx:dx + w]
    return out


def compare(ref, got) -> dict:
    """Numbers comparing the converted render with the PDF render (same size, gray uint8).

    coverage: integrated ink of the converted render / of the PDF render, where ink is (255 - gray) summed. Thickened
    lines push it up, vanished lines push it down. It gates the check (COVERAGE_MIN..COVERAGE_MAX). The plain count of
    ink pixels (gray < INK_LEVEL) is kept as coverage_count; it was tried as the gate and is less steady for lines of
    one or two pixels, whose pixel count depends on where the line falls on the pixel grid.
    missing / extra: ink pixels present in one render and absent within one pixel in the other, as a share of the
    PDF render's ink pixels; the one-pixel tolerance keeps antialiasing offsets from counting.
    """
    if ref.shape != got.shape:
        got = np.asarray(Image.fromarray(got).resize((ref.shape[1], ref.shape[0]), Image.LANCZOS))
    ri = ref < INK_LEVEL
    gi = got < INK_LEVEL
    n_ref = int(ri.sum())
    ink_ref = float((255 - ref.astype(np.int64)).sum())
    ink_got = float((255 - got.astype(np.int64)).sum())
    missing = ri & ~_dilate(gi)
    extra = gi & ~_dilate(ri)
    base = max(n_ref, 1)
    return {
        "coverage": round(ink_got / ink_ref, 4) if ink_ref else None,
        "coverage_count": round(int(gi.sum()) / n_ref, 4) if n_ref else None,
        "missing": round(int(missing.sum()) / base, 5),
        "extra": round(int(extra.sum()) / base, 5),
        "ink_pixels": n_ref,
        "_missing_mask": missing,
        "_extra_mask": extra,
    }


def passes(c: dict) -> tuple[bool, str]:
    """Whether comparison numbers pass, and the first reason they do not."""
    cov = c.get("coverage")
    if cov is None:
        return False, "nothing to compare"
    if not COVERAGE_MIN <= cov <= COVERAGE_MAX:
        return False, f"coverage {cov:.2f}"
    if c["missing"] >= MAX_MISSING:
        return False, f"missing {c['missing'] * 100:.1f}%"
    if c["extra"] >= MAX_EXTRA:
        return False, f"extra {c['extra'] * 100:.1f}%"
    return True, ""


def _public(c: dict) -> dict:
    return {k: v for k, v in c.items() if not k.startswith("_")}


def _panel(a, long_px):
    h, w = a.shape[:2]
    s = long_px / max(h, w)
    return (max(1, round(w * s)), max(1, round(h * s)))


def write_check_png(path: pathlib.Path, ref, rows) -> None:
    """One row per (render, comparison): original | converted | difference (gray: ink in both; red: missing;
    blue: extra). When the SVG failed, its row comes first and the placed PNG's row second."""
    sheets = [_check_row(ref, got, c) for got, c in rows]
    gap = 12
    out = Image.new("RGB", (sheets[0].width, sum(s.height for s in sheets) + gap * (len(sheets) - 1)),
                    (120, 120, 120))
    y = 0
    for s in sheets:
        out.paste(s, (0, y))
        y += s.height + gap
    out.save(path)


def _check_row(ref, got, c):
    size = _panel(ref, PANEL_LONG)
    a = Image.fromarray(ref).resize(size, Image.LANCZOS).convert("RGB")
    b = Image.fromarray(got if got.shape == ref.shape else
                        np.asarray(Image.fromarray(got).resize((ref.shape[1], ref.shape[0])))).resize(
        size, Image.LANCZOS).convert("RGB")

    def shrink(mask):  # keep any marked pixel visible after shrinking
        return np.asarray(Image.fromarray(mask.astype(np.uint8) * 255).resize(size, Image.BOX)) > 0

    d = np.full((size[1], size[0], 3), 255, np.uint8)
    d[shrink(ref < INK_LEVEL)] = (200, 200, 200)
    d[shrink(c["_extra_mask"])] = (40, 90, 255)
    d[shrink(c["_missing_mask"])] = (230, 20, 20)
    gap = 12
    sheet = Image.new("RGB", (size[0] * 3 + gap * 2, size[1]), (120, 120, 120))
    sheet.paste(a, (0, 0))
    sheet.paste(b, (size[0] + gap, 0))
    sheet.paste(Image.fromarray(d), (2 * (size[0] + gap), 0))
    return sheet


# --- PNG fallback ------------------------------------------------------------------------------------------------
def write_png(page, path: pathlib.Path, box_pt) -> float:
    """The page as a PNG at FALLBACK_DPI of the box it fills (or of the page without a box). Returns that dpi.

    The box scale is the larger of width and height ratios, so the picture keeps 300 dpi whether the box fits or
    crops it. A drawing without colour is saved as grayscale, which is about a third of the size.
    """
    pw, ph = page.rect.width, page.rect.height
    s = max(box_pt[0] / pw, box_pt[1] / ph) if box_pt else 1.0
    zoom = s * FALLBACK_DPI / 72
    zoom = math.ceil(max(pw, ph) * zoom) / max(pw, ph)     # whole pixels, never below the dpi
    rgb = render_pdf(page, zoom, gray=False)
    img = Image.fromarray(rgb)
    if int(np.ptp(rgb.astype(np.int16), axis=2).max()) <= 2:
        img = img.convert("L")
    img.save(path)
    return rgb.shape[1] / (pw * s / 72)


# --- main --------------------------------------------------------------------------------------------------------
def _font_problems(page) -> list[str]:
    out = []
    seen = set()
    for f in page.get_fonts(full=True):
        ext, ftype, base, name = f[1], f[2], f[3], f[4]
        if ftype == "Type3":
            continue
        if not ext or ext == "n/a":
            label = base or name
            if label not in seen:
                seen.add(label)
                out.append(f"font {label} is not embedded; export with fonts embedded or text as outlines")
    return out


def convert(pdf: pathlib.Path, out_dir: pathlib.Path, box_pt: tuple[float, float] | None = None, *,
            fix_hairlines_: bool = True) -> dict:
    """Convert page 1 of pdf into out_dir/<stem>.svg (or .png) and out_dir/<stem>_check.png; see the module doc.

    fix_hairlines_ is for tests only: False writes the SVG without the hairline fix, to show what the check measures.
    """
    t0 = time.perf_counter()
    pdf = pathlib.Path(pdf)
    out_dir = pathlib.Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = pdf.stem
    svg_path, png_path, check_path = out_dir / f"{stem}.svg", out_dir / f"{stem}.png", out_dir / f"{stem}_check.png"
    res = {"ok": False, "kind": "png", "file": "", "dpi": None, "page_pt": [0.0, 0.0], "size_bytes": 0,
           "warnings": [], "checks": {}, "check_png": ""}
    warn = res["warnings"]
    problem = False

    try:
        doc = fitz.open(pdf)
    except Exception:
        warn.append("the PDF cannot be read")
        return res
    if doc.needs_pass or doc.page_count < 1:
        warn.append("the PDF is password protected" if doc.needs_pass else "the PDF has no pages")
        doc.close()
        return res
    page = doc[0]

    with doc:
        if doc.page_count > 1:
            warn.append(f"pages: {doc.page_count}, only the first is used")
        pw, ph = page.rect.width, page.rect.height
        res["page_pt"] = [round(pw, 2), round(ph, 2)]
        fonts = _font_problems(page)
        if fonts:
            warn.extend(fonts)
            problem = True

        zoom = check_zoom(pw, ph)
        ref = render_pdf(page, zoom)
        checks = res["checks"]
        checks["check_px"] = [int(ref.shape[1]), int(ref.shape[0])]
        if not (ref < EMPTY_LEVEL).any():
            warn.append("the page is empty")
            svg_path.unlink(missing_ok=True)
            png_path.unlink(missing_ok=True)
            check_path.unlink(missing_ok=True)
            checks["seconds"] = round(time.perf_counter() - t0, 2)
            return res

        # SVG
        t1 = time.perf_counter()
        svg, fixed = make_svg(page, fix=fix_hairlines_)
        data = svg.encode("utf-8")
        n_el = count_elements(svg)
        checks.update(svg_bytes=len(data), svg_elements=n_el, hairlines_fixed=fixed,
                      t_svg=round(time.perf_counter() - t1, 2))
        over = []
        if len(data) > MAX_SVG_BYTES:
            over.append(f"{len(data) / 1e6:.1f} MB, over the {MAX_SVG_BYTES / 1e6:.1f} MB limit")
        if n_el > MAX_SVG_ELEMENTS:
            over.append(f"{n_el} paths, over the {MAX_SVG_ELEMENTS} limit")
        if over:
            warn.append(f"the vector file would be {' and '.join(over)}; placed as a {FALLBACK_DPI} dpi picture")
        use_svg = not over

        with _browser() as br:
            h, w = ref.shape
            rows = []
            checks["browser"] = getattr(br, "used_channel", "")
            if use_svg:
                svg_path.write_bytes(data)
                t1 = time.perf_counter()
                try:
                    got = render_in_browser(br, svg_path, w, h)
                except Exception:
                    got = None
                if got is None:
                    good, why = False, "the browser could not show it"
                else:
                    c = compare(ref, got)
                    checks["svg"] = _public(c)
                    good, why = passes(c)
                checks["t_check"] = round(time.perf_counter() - t1, 2)
                if good:
                    png_path.unlink(missing_ok=True)
                    write_check_png(check_path, ref, [(got, c)])
                    res.update(kind="svg", file=str(svg_path), size_bytes=len(data), check_png=str(check_path))
                    res["ok"] = not problem
                    res["checks"]["seconds"] = round(time.perf_counter() - t0, 2)
                    return res
                warn.append(f"vector conversion failed the check ({why}), placed as a {FALLBACK_DPI} dpi picture")
                svg_path.unlink(missing_ok=True)
                if got is not None:
                    rows.append((got, c))
            else:
                svg_path.unlink(missing_ok=True)

            # PNG fallback
            try:
                dpi = write_png(page, png_path, box_pt)
            except Exception as e:
                warn.append(f"the picture could not be made ({e})")
                res["checks"]["seconds"] = round(time.perf_counter() - t0, 2)
                return res
            try:
                got = render_in_browser(br, png_path, w, h)
            except Exception:
                got = None
                warn.append("the picture could not be checked (the browser could not show it)")
            if got is not None:
                c = compare(ref, got)
                checks["png"] = _public(c)
                good, why = passes(c)
                if not good:
                    warn.append(f"the picture failed the check too ({why})")
                rows.append((got, c))
            if rows:
                write_check_png(check_path, ref, rows)
            else:
                check_path.unlink(missing_ok=True)
            size = png_path.stat().st_size
            if size > 10_000_000:
                warn.append(f"the picture is {size / 1e6:.1f} MB, over Figma's 10 MB limit")
            res.update(kind="png", file=str(png_path), dpi=round(dpi, 1), size_bytes=size,
                       check_png=str(check_path) if rows else "", ok=False)
            res["checks"]["seconds"] = round(time.perf_counter() - t0, 2)
            return res
