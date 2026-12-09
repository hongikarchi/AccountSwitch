"""A plot's PDF page as SVG for Figma, or a 300 dpi PNG where the SVG would pass Figma's limits.

Used by dwg_to_figma.py; no command of its own.

- MuPDF writes a PDF line of width 0 with no stroke-width, which SVG reads as 1 user unit; and SVG draws width 0 as
  nothing. So every stroke thinner than a floor (MIN_STROKE_PT, 0.1 mm, or the table's pen floor) is set to it,
  measured through the element's transforms.
- The root's width and height are set in pt with the viewBox kept.
- Over MAX_SVG_BYTES or MAX_SVG_ELEMENTS (Figma takes 10 MB a file, and gets very slow past about 60,000 paths) the
  page is written as a PNG at FALLBACK_DPI with a transparent ground instead.
"""
import math
import re

MIN_STROKE_PT = 0.1 / 25.4 * 72
MAX_SVG_BYTES = 9_500_000
MAX_SVG_ELEMENTS = 60_000
FALLBACK_DPI = 300

_TAG = re.compile(r"<(/?)([A-Za-z][\w:.-]*)((?:[^>\"']|\"[^\"]*\"|'[^']*')*?)(/?)>")
_ATTR = re.compile(r"""\s([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')""")
_FN = re.compile(r"(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)")
_NUM = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def _mul(m, n):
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
    return math.sqrt(abs(m[0] * m[3] - m[1] * m[2])) or 1.0


def _fmt(x):
    return f"{x:.6g}"


def fix_hairlines(svg, min_width=MIN_STROKE_PT):
    """Every stroke thinner than min_width (root user units = PDF pt) set to min_width. Returns (svg, count)."""
    out, pos, fixed = [], 0, 0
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


def _set_root_size(svg, w_pt, h_pt):
    m = re.search(r"<svg\b[^>]*>", svg)
    if not m:
        return svg
    tag = m.group(0)
    if "viewBox" not in tag:
        tag = tag[:-1] + f' viewBox="0 0 {_fmt(w_pt)} {_fmt(h_pt)}">'
    tag = re.sub(r"""\s(width|height)\s*=\s*("[^"]*"|'[^']*')""", "", tag)
    tag = tag.replace("<svg", f'<svg width="{_fmt(w_pt)}pt" height="{_fmt(h_pt)}pt"', 1)
    return svg[:m.start()] + tag + svg[m.end():]


def make_svg(page, min_stroke_pt=MIN_STROKE_PT):
    """A PyMuPDF page as SVG text (text as outlines), hairlines fixed. Returns (svg, fixed count)."""
    import pymupdf
    pymupdf.TOOLS.set_graphics_min_line_width(0.0)
    svg = page.get_svg_image(text_as_path=True)
    svg, fixed = fix_hairlines(svg, min_stroke_pt)
    if not re.search(r"<g\b[^>]*stroke-line(?:cap|join)", svg):     # MuPDF repeats the defaults on every path
        svg = svg.replace(' stroke-linecap="butt"', "").replace(' stroke-linejoin="miter"', "")
    return _set_root_size(svg, page.rect.width, page.rect.height), fixed


def count_elements(svg):
    return len(re.findall(r"<(?:path|use)\b", svg))


def figma_form(pdf_path, min_stroke_pt=None):
    """<stem>.svg beside the PDF when within the limits, else <stem>.png at FALLBACK_DPI. Returns (file, kind, why)."""
    import pymupdf
    with pymupdf.open(pdf_path) as d:
        page = d[0]
        svg, _ = make_svg(page, min_stroke_pt=min_stroke_pt or MIN_STROKE_PT)
        n = count_elements(svg)
        data = svg.encode("utf-8")
        if len(data) <= MAX_SVG_BYTES and n <= MAX_SVG_ELEMENTS:
            p = pdf_path.with_suffix(".svg")
            p.write_bytes(data)
            pdf_path.with_suffix(".png").unlink(missing_ok=True)
            return p, "svg", f"{len(data) / 1e6:.2f} MB, {n} paths"
        pix = page.get_pixmap(dpi=FALLBACK_DPI, alpha=True)
        p = pdf_path.with_suffix(".png")
        pix.save(p)
        pdf_path.with_suffix(".svg").unlink(missing_ok=True)
        return p, "png", (f"SVG would be {len(data) / 1e6:.1f} MB, {n} paths (limits {MAX_SVG_BYTES / 1e6:.1f} MB, "
                          f"{MAX_SVG_ELEMENTS} paths)")
