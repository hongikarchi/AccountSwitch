"""Tests for print_check.py: planted faults must be caught, a clean page must pass, config values must take effect.

Runs as a plain script or under pytest:
  uv run --no-project --with pyyaml --with pillow --with pymupdf --with pytest python -X utf8 -B -m pytest -p no:cacheprovider \
      "<skill dir>/scripts/tests/test_print_check.py"
The Figma half uses fixtures/figma-planted.json, a read of a scratch Figma page holding one A3 frame with a 400 x 300 px
picture in a 500 x 375 pt box, text overflowing a fixed box, text past the frame edge, 4 pt text, an empty `slot`, a
layer at 40 % opacity and a leftover nav mark. The PDF half builds its PDF in a temporary folder.
Every result is written to a temporary folder, never into the skill folder.
"""
import io
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

TESTS = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))
import print_check as pc  # noqa: E402

FONT = pathlib.Path("C:/Windows/Fonts/malgun.ttf")
FIXTURE = TESTS / "fixtures" / "figma-planted.json"


def _need_font():
    if not FONT.exists():
        try:
            import pytest
            pytest.skip("malgun.ttf not found")
        except ImportError:
            raise SystemExit("skip: malgun.ttf not found")


def _jpeg(w, h):
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (w, h), (90, 120, 150))
    d = ImageDraw.Draw(im)
    for x in range(0, w, max(1, w // 10)):
        d.line([(x, 0), (x, h)], fill=(255, 255, 255), width=2)
    b = io.BytesIO()
    im.save(b, "JPEG", quality=90)
    return b.getvalue()


def make_pdf(work):
    """Page 1: A3 with planted faults. Page 2: A4 landscape (wrong size). Page 3: a clean A3 page."""
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    doc = fitz.open()
    p = doc.new_page(width=1190.55, height=841.89)
    p.insert_image(fitz.Rect(60, 150, 560, 525), stream=_jpeg(400, 300))          # 57 dpi
    p.insert_font(fontname="mg", fontfile=str(FONT))
    p.insert_text((620, 320), "4 pt 글자", fontname="mg", fontsize=4)             # too small
    p.insert_text((1100, 620), "쪽 오른쪽 끝을 넘어가는 글자입니다", fontname="mg", fontsize=18)   # past the edge
    p.insert_text((620, 700), "Helvetica, not embedded", fontname="helv", fontsize=12)
    doc.new_page(width=842, height=595)                                             # A4 landscape
    q = doc.new_page(width=1190.55, height=841.89)
    q.insert_font(fontname="mg", fontfile=str(FONT))
    q.insert_image(fitz.Rect(60, 150, 360, 375), stream=_jpeg(1300, 975))           # 312 dpi
    q.insert_text((60, 100), "깨끗한 쪽", fontname="mg", fontsize=24)
    f = work / "planted.pdf"
    doc.save(f)
    doc.close()
    return f


def _rows(rd):
    return json.loads((rd / "result.json").read_text(encoding="utf-8"))


def test_pdf_planted():
    _need_font()
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        rd = pc.check(pdf=str(make_pdf(t)), label="test_pdf", out=t / "out")
        d = _rows(rd)
        whats = [[i["what"] for i in r["items"]] for r in d["rows"]]
        assert any("PDF 그림 해상도 57 dpi" in w for w in whats[0]), whats[0]
        assert any("6 pt 미만" in w for w in whats[0]), whats[0]
        assert any("쪽 밖으로" in w for w in whats[0]), whats[0]
        assert any("쪽 크기" in w for w in whats[1]), whats[1]
        assert not [w for w in whats[2] if "dpi" in w or "쪽 크기" in w], whats[2]
        heads = [x["what"] for x in d["head"]]
        assert any("들어 있지 않은 글꼴" in h and "Helvetica" in h for h in heads), heads
        assert any((rd / f"c{n:03d}.png").exists() for n in range(1, 4)), "crops"
        assert (rd / "review.html").exists() and (rd / "summary.md").exists()


def test_figma_planted():
    with tempfile.TemporaryDirectory() as t:
        rd = pc.check(figma=str(FIXTURE), label="test_figma", out=pathlib.Path(t))
        items = _rows(rd)["rows"][0]["items"]
        fixes = [i["what"] for i in items if i["level"] == "fix"]
        checks = [i["what"] for i in items if i["level"] == "check"]
        assert any("그림 해상도 57 dpi" in w for w in fixes), fixes        # 400 px over 500 pt
        assert any("칸을 넘침" in w for w in fixes), fixes
        assert any("잘림" in w for w in fixes), fixes
        assert any("빈 그림 자리" in w for w in fixes), fixes
        assert any("웹 전용 표시" in w for w in fixes), fixes
        assert any("4 pt" in w for w in checks), checks
        assert any("불투명도 0.4" in w for w in checks), checks
        assert not any("프레임 크기" in w for w in fixes), fixes            # 1191 x 842 is A3 landscape


def test_dpi_in_box():
    img = {"w": 500, "h": 500, "mode": "CROP", "t": [[0.4, 0, 0.35], [0, 0.6, 0.2]], "sf": 1}
    assert round(pc.dpi_in_box(img, (6000, 4000))) == 346            # the crop counts: 0.4 x 6000 px over 500 pt
    fill = {"w": 620.3, "h": 588.7, "mode": "FILL", "t": None, "sf": None}
    assert int(pc.dpi_in_box(fill, (720, 1280))) == 83                # cover: the narrow side decides


def test_config_paper_and_thresholds():
    _need_font()
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        pdf = make_pdf(t)
        cfg = pc.load_config(paper={"size": "A4", "orientation": "landscape"}, dpi={"fix": 50, "check": 60},
                             min_text_pt=3)
        rd = pc.check(pdf=str(pdf), label="cfg", out=t / "out", cfg=cfg)
        whats = [[(i["level"], i["what"]) for i in r["items"]] for r in _rows(rd)["rows"]]
        assert any("쪽 크기" in w for _, w in whats[0]), whats[0]         # A3 is now the wrong size
        assert not any("쪽 크기" in w for _, w in whats[1]), whats[1]     # A4 landscape is right
        assert ("check", "PDF 그림 해상도 57 dpi (60 미만)") in [(lv, w.split(":")[0]) for lv, w in whats[0]], whats[0]
        assert not any("pt 미만" in w for _, w in whats[0]), whats[0]     # 4 pt passes a 3 pt minimum
    cfg = pc.load_config(paper={"width_mm": 200, "height_mm": 100})
    assert cfg["paper_mm"] == (200.0, 100.0)
    assert abs(cfg["paper_pt"][0] - 566.93) < 0.01


def test_figma_frame_size_and_page_count():
    with tempfile.TemporaryDirectory() as t:
        cfg = pc.load_config(paper={"size": "A3", "orientation": "portrait"}, not_counted="시험",
                             not_counted_label="시험 쪽", page_limit=0)
        rd = pc.check(figma=str(FIXTURE), label="cfg2", out=pathlib.Path(t), cfg=cfg)
        d = _rows(rd)
        fixes = [i["what"] for i in d["rows"][0]["items"] if i["level"] == "fix"]
        assert any("프레임 크기" in w for w in fixes), fixes
        heads = [x["what"] for x in d["head"]]
        assert any("쪽수에 드는 쪽 0쪽: 시험 쪽 제외" in h for h in heads), heads


def test_js_takes_config():
    cfg = pc.load_config(print_frames=r"^P\d+\s", min_text_pt=7.5, min_box_pt=30, title_layer="heading")
    js = pc.render_js("Body", cfg)
    c = json.loads(js.split("\n", 1)[0][len("const C="):-1])
    assert c["print"] == r"^P\d+\s" and c["minPt"] == 7.5 and c["minBox"] == 30.0 and c["title"] == "heading"
    assert c["page"] == "Body"
    node = shutil.which("node")
    if node:   # syntax check only; the read itself needs Figma
        with tempfile.TemporaryDirectory() as t:
            f = pathlib.Path(t) / "read.js"
            f.write_text("(async()=>{" + js + "\n})", encoding="utf-8")
            r = subprocess.run([node, "--check", str(f)], capture_output=True, text=True)
            assert r.returncode == 0, r.stderr


def test_out_never_in_skill():
    try:
        pc.out_dir(str(TESTS), pc.load_config())
    except SystemExit:
        return
    raise AssertionError("an out folder inside the skill was accepted")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
