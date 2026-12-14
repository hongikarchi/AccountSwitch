"""Tests for pdf_drawing.convert. Plain script (asserts) or pytest.

    uv run --no-project --with pymupdf --with pillow --with numpy --with playwright python -X utf8 "<skill dir>/scripts/tests/test_pdf_drawing.py"

Test PDFs and results go to a temp folder (env LINK_TO_FIGMA_TEST_OUT, default <temp>/link-to-figma-test/pdf).
"""
from __future__ import annotations

import json
import math
import os
import pathlib
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(HERE))

import pdf_drawing as links_pdf  # noqa: E402
from pdf_drawing import fitz  # noqa: E402

OUT = pathlib.Path(os.environ.get("LINK_TO_FIGMA_TEST_OUT") or pathlib.Path(tempfile.gettempdir()) / "link-to-figma-test") / "pdf"
A3 = (1191, 842)
MALGUN = pathlib.Path(r"C:\Windows\Fonts\malgun.ttf")


def _page(doc):
    return doc.new_page(width=A3[0], height=A3[1])


def _append(doc, page, ops: bytes):
    """Append raw content-stream operators to the page (PDF user space, origin bottom left)."""
    if not page.get_contents():
        page.draw_rect(fitz.Rect(0, 0, 1, 1), color=None, fill=(1, 1, 1))   # creates a content stream
    xref = page.get_contents()[-1]
    doc.update_stream(xref, doc.xref_stream(xref) + b"\n" + ops + b"\n")


def _plan(widths=(0.13, 0.25, 0.5)):
    """Raw operators for a plan-like drawing: a grid of walls and thin lines in the given widths."""
    ops = []
    for i, w in enumerate(widths):
        ops.append(b"q %g w 0 0 0 RG" % w)
        for k in range(40):
            x = 80 + k * 25 + i * 7
            ops.append(b"%g 120 m %g 720 l S" % (x, x))
        for k in range(24):
            y = 130 + k * 25 + i * 7
            ops.append(b"80 %g m 1110 %g l S" % (y, y))
        ops.append(b"Q")
    return b"\n".join(ops)


def make_clean(path: pathlib.Path):
    doc = fitz.open()
    p = _page(doc)
    _append(doc, p, _plan())
    p.draw_rect(fitz.Rect(150, 150, 450, 350), width=0.5)
    p.draw_rect(fitz.Rect(700, 400, 1000, 650), width=1.0, color=(0, 0, 0), fill=(0.85, 0.85, 0.85))
    p.draw_circle((600, 420), 120, width=0.35)
    p.draw_circle((300, 600), 40, width=0.25, color=(0.8, 0, 0))
    p.insert_font(fontname="mg", fontfile=str(MALGUN))
    p.insert_text((90, 70), "시험 건물 1층 평면도  SCALE 1:200", fontname="mg", fontsize=18)
    p.insert_text((90, 790), "거실 · 식당 · 테라스  Lobby / Dining / Terrace  EL +12.50", fontname="mg", fontsize=7)
    p.insert_text((700, 790), "도면번호 A-101  Rev.3", fontname="mg", fontsize=4)
    doc.subset_fonts()
    doc.save(path)


def make_hairlines(path: pathlib.Path, cad_scaled: bool):
    """A drawing whose fine lines are PDF hairlines ("0 w"); cad_scaled draws them under a 0.072 cm, as CAD does."""
    doc = fitz.open()
    p = _page(doc)
    ops = [b"q 0.5 w 0 0 0 RG 80 120 1030 600 re S Q"]       # a frame of a real width
    s = 0.072 if cad_scaled else 1.0
    ops.append(b"q %g 0 0 %g 0 0 cm 0 w 0 0 0 RG" % (s, s) if cad_scaled else b"q 0 w 0 0 0 RG")
    for k in range(80):
        x = (90 + k * 12.5) / s
        ops.append(b"%g %g m %g %g l S" % (x, 130 / s, x, 710 / s))
    for k in range(46):
        y = (130 + k * 12.5) / s
        ops.append(b"%g %g m %g %g l S" % (90 / s, y, 1100 / s, y))
    ops.append(b"Q")
    _append(doc, p, b"\n".join(ops))
    doc.save(path)


def make_heavy(path: pathlib.Path, n: int = 70_000):
    doc = fitz.open()
    p = _page(doc)
    ops = [b"q 0.3 w 0 0 0 RG"]
    cols = 350
    for i in range(n):
        x = 60 + (i % cols) * 3.0
        y = 80 + (i // cols) * 3.4
        ops.append(b"%.1f %.1f m %.1f %.1f l S" % (x, y, x + 1.6, y + 1.6))
    ops.append(b"Q")
    _append(doc, p, b"\n".join(ops))
    doc.save(path)


def make_helv(path: pathlib.Path):
    doc = fitz.open()
    p = _page(doc)
    _append(doc, p, _plan((0.5,)))
    p.insert_text((90, 70), "GROUND FLOOR PLAN 1:200", fontname="helv", fontsize=18)
    doc.save(path)


def _show(name, r):
    c = r["checks"]
    parts = [f"{name}: ok={r['ok']} kind={r['kind']} dpi={r['dpi']} size={r['size_bytes'] / 1e6:.2f} MB"
             f" t={c.get('seconds')} s"]
    for k in ("svg", "png"):
        if k in c:
            parts.append(f"  {k}: coverage={c[k]['coverage']} count={c[k]['coverage_count']}"
                         f" missing={c[k]['missing']} extra={c[k]['extra']}")
    parts.append(f"  elements={c.get('svg_elements')} hairlines_fixed={c.get('hairlines_fixed')}"
                 f" warnings={r['warnings']}")
    print("\n".join(parts))


RESULTS: dict = {}     # numbers per test, written to results.json when run as a script


def _keep(name, r):
    RESULTS[name] = r
    _show(name, r)
    return r


def test_clean():
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "t1_clean.pdf"
    make_clean(pdf)
    r = _keep("t1 clean", links_pdf.convert(pdf, OUT / "t1", box_pt=A3))
    assert r["ok"] and r["kind"] == "svg", r
    assert r["page_pt"] == [1191, 842]
    svg = pathlib.Path(r["file"]).read_text(encoding="utf-8")
    assert 'width="1191pt"' in svg and 'viewBox="0 0 1191 842"' in svg
    assert "<text" not in svg                       # text is outlines
    assert pathlib.Path(r["check_png"]).exists()


def test_korean_name_with_space():
    """Slot names are Korean and may hold spaces; the browser render must still find the file."""
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "전체 배치도.pdf"
    make_clean(pdf)
    r = _keep("t1k korean name", links_pdf.convert(pdf, OUT / "t1k 한글", box_pt=A3))
    assert r["ok"] and r["kind"] == "svg", r
    assert pathlib.Path(r["file"]).name == "전체 배치도.svg"


def test_rotated_page():
    """AutoCAD often writes an A3 landscape sheet as a portrait page turned by /Rotate 90."""
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "t1r_rotated.pdf"
    doc = fitz.open()
    p = doc.new_page(width=A3[1], height=A3[0])      # portrait media box
    p.set_rotation(90)
    ops = [b"q 0.5 w 0 0 0 RG 60 60 700 1060 re S Q", b"q 0.25 w 0 0 0 RG"]
    for k in range(30):
        ops.append(b"%g 100 m %g 1100 l S" % (80 + k * 22, 80 + k * 22))
    ops.append(b"Q q 2 w 0 0 0 RG 100 100 m 300 400 l S Q")    # an asymmetric mark
    _append(doc, p, b"\n".join(ops))
    p.insert_font(fontname="mg", fontfile=str(MALGUN))
    p.insert_text((80, 60), "회전된 도면 ROTATE 90", fontname="mg", fontsize=16)
    doc.subset_fonts()
    doc.save(pdf)
    r = _keep("t1r rotated", links_pdf.convert(pdf, OUT / "t1r", box_pt=A3))
    assert r["page_pt"] == [1191, 842], r["page_pt"]
    assert r["ok"] and r["kind"] == "svg", r


def test_cropbox():
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "t1c_cropbox.pdf"
    make_clean(pdf)
    with fitz.open(pdf) as doc:
        doc[0].set_cropbox(fitz.Rect(60, 40, 1131, 802))
        doc.save(OUT / "t1c_cropbox2.pdf")
    r = _keep("t1c cropbox", links_pdf.convert(OUT / "t1c_cropbox2.pdf", OUT / "t1c", box_pt=A3))
    assert r["page_pt"] == [1071, 762], r["page_pt"]
    assert r["ok"] and r["kind"] == "svg", r


def _hair(cad_scaled):
    tag = "t2b_hair_cad" if cad_scaled else "t2a_hair_plain"
    pdf = OUT / f"{tag}.pdf"
    make_hairlines(pdf, cad_scaled)
    fixed = _keep(f"{tag} with fix", links_pdf.convert(pdf, OUT / tag))
    raw = _keep(f"{tag} WITHOUT fix", links_pdf.convert(pdf, OUT / f"{tag}_nofix", fix_hairlines_=False))
    assert fixed["ok"] and fixed["kind"] == "svg", fixed
    assert fixed["checks"]["hairlines_fixed"] >= 126
    # without the fix the check must catch it
    assert not raw["ok"] and raw["kind"] == "png", raw
    assert not links_pdf.passes(raw["checks"]["svg"])[0]


def test_hairlines_plain():
    OUT.mkdir(parents=True, exist_ok=True)
    _hair(False)


def test_hairlines_cad():
    OUT.mkdir(parents=True, exist_ok=True)
    _hair(True)


def test_heavy():
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "t3_heavy.pdf"
    make_heavy(pdf)
    box = (595.0, 421.0)                            # half an A3 sheet
    r = _keep("t3 heavy", links_pdf.convert(pdf, OUT / "t3", box_pt=box))
    assert r["kind"] == "png" and not r["ok"], r
    assert r["dpi"] >= 300, r
    assert any("paths" in w for w in r["warnings"]), r["warnings"]
    from PIL import Image
    with Image.open(r["file"]) as im:
        assert max(im.size) >= math.floor(max(box) * 300 / 72), im.size
    assert links_pdf.passes(r["checks"]["png"])[0], r["checks"]["png"]
    assert not (OUT / "t3" / "t3_heavy.svg").exists()


def test_font_not_embedded():
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "t4_helv.pdf"
    make_helv(pdf)
    r = _keep("t4 helv", links_pdf.convert(pdf, OUT / "t4", box_pt=A3))
    assert not r["ok"], r
    assert any("Helvetica" in w and "not embedded" in w for w in r["warnings"]), r["warnings"]


def test_unreadable():
    OUT.mkdir(parents=True, exist_ok=True)
    bad = OUT / "t5_bad.pdf"
    bad.write_bytes(b"not a pdf at all")
    r = _keep("t5 unreadable", links_pdf.convert(bad, OUT / "t5"))
    assert not r["ok"] and r["file"] == "" and r["warnings"] == ["the PDF cannot be read"], r


def test_empty_page():
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "t6_empty.pdf"
    doc = fitz.open()
    _page(doc)
    doc.save(pdf)
    r = _keep("t6 empty", links_pdf.convert(pdf, OUT / "t6"))
    assert not r["ok"] and r["file"] == "" and r["warnings"] == ["the page is empty"], r


def test_svg_unaffected_by_min_line_width():
    """The reference render's process-wide setting must not change the SVG."""
    OUT.mkdir(parents=True, exist_ok=True)
    pdf = OUT / "t2a_hair_plain.pdf"
    if not pdf.exists():
        make_hairlines(pdf, False)
    with fitz.open(pdf) as doc:
        a = doc[0].get_svg_image(text_as_path=True)
        fitz.TOOLS.set_graphics_min_line_width(5.0)
        try:
            b = doc[0].get_svg_image(text_as_path=True)
        finally:
            fitz.TOOLS.set_graphics_min_line_width(0.0)
    assert a == b


if __name__ == "__main__":
    for fn in (test_clean, test_korean_name_with_space, test_rotated_page, test_cropbox, test_hairlines_plain,
               test_hairlines_cad, test_heavy, test_font_not_embedded, test_unreadable, test_empty_page,
               test_svg_unaffected_by_min_line_width):
        fn()
    print("all passed")
    (OUT / "results.json").write_text(json.dumps(RESULTS, indent=1, ensure_ascii=False, default=str),
                                      encoding="utf-8")
