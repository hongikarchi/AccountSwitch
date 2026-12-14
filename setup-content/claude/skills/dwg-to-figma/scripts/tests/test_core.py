"""Tests of the parts that need no CAD file, no ctb and no Figma.

    uv run --no-project --with ezdxf --with pymupdf --with pillow --with pyyaml --with numpy --with pytest \
        python -X utf8 -B -m pytest -q -p no:cacheprovider "<skill dir>/scripts/tests"
"""
import pathlib
import sys

import pytest

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import ctb_scale  # noqa: E402
import dwg_to_figma as d2f  # noqa: E402
import svg_out  # noqa: E402


def test_match_ignores_case_and_takes_prefixes():
    assert d2f.match("a-con", ["A-CON"])
    assert d2f.match("LS-tree", ["ls-"])
    assert not d2f.match("A-CONX", ["B-"])


def test_window_rotate_90_swaps_extents():
    fr = (1000.0, 2000.0, 0, 0)
    row = {"scale": 100, "anchor_mm": [500, 600], "rotate": 90}
    x0, y0, x1, y1 = d2f.window_of(fr, row, (40.0, 20.0))
    assert (x0 + x1) / 2 == pytest.approx(1500) and (y0 + y1) / 2 == pytest.approx(2600)
    assert x1 - x0 == pytest.approx(2000) and y1 - y0 == pytest.approx(4000)   # page up = CAD x


def test_window_rotate_0():
    row = {"scale": 10, "anchor_mm": [0, 0], "rotate": 0}
    x0, y0, x1, y1 = d2f.window_of((0, 0, 0, 0), row, (40.0, 20.0))
    assert (x1 - x0, y1 - y0) == pytest.approx((400, 200))


def test_paper_rect_of_the_window_is_the_page():
    row = {"scale": 100, "rotate": 0}
    win = (0.0, 0.0, 100 * 72 * d2f.MM_PER_PT, 50 * 72 * d2f.MM_PER_PT)   # 72 x 36 pt
    r = d2f.paper_rect(win, win, row)
    assert r == pytest.approx((0, 0, 72, 36))
    row["rotate"] = 90
    r = d2f.paper_rect(win, win, row)
    assert r[2] - r[0] == pytest.approx(36) and r[3] - r[1] == pytest.approx(72)


def test_fix_hairlines_sets_the_floor():
    svg = '<svg><g transform="scale(2)"><path d="M0 0L1 1" stroke="#000"/><path d="M0 0" stroke="#000" stroke-width="5"/></g></svg>'
    out, n = svg_out.fix_hairlines(svg, 1.0)
    assert n == 1 and 'stroke-width="0.5"' in out and 'stroke-width="5"' in out


CTB_TEXT = "x\ncustom_lineweight_table{\n 0=0.0\n 1=0.05\n 2=0.13\n 3=0.01\n}\ny"


def test_ctb_rules():
    assert ctb_scale.derive(CTB_TEXT, "A", 1200, 1200) == CTB_TEXT.replace("0.0\n", "0\n")
    a = ctb_scale.derive(CTB_TEXT, "A", 2400, 1200)
    assert " 2=0.065" in a and " 3=0.01" in a          # halved; a weight under the floor stays
    b = ctb_scale.derive(CTB_TEXT, "B", 4800, 1200)
    assert " 2=0.065" in b                              # sqrt(1/4) = 1/2


def test_load_table_defaults_from(tmp_path):
    (tmp_path / "base.yaml").write_text("ctb: {A: 'a-{scale}.ctb'}\ndefaults: {fade: {screen: 30}}\nrows: [{key: x}]\n",
                                        encoding="utf-8")
    (tmp_path / "side.yaml").write_text("defaults_from: base.yaml\nwork_dir: runs\nrows: [{key: y}]\n", encoding="utf-8")
    t = d2f.load_table(tmp_path / "side.yaml")
    assert t["defaults"]["fade"]["screen"] == 30 and [r["key"] for r in t["rows"]] == ["y"]
    assert d2f.ctb_path(t, "A", 800) == tmp_path / "a-800.ctb"

    class A:
        out = None
    assert d2f.out_root(t, A()) == (tmp_path / "runs").resolve()


def _doc():
    import ezdxf
    doc = ezdxf.new()
    msp = doc.modelspace()
    for i, name in enumerate(["plan_A", "plan_B"]):
        x = i * 50000
        msp.add_lwpolyline([(x, 0), (x + 40000, 0), (x + 40000, 30000), (x, 30000)], close=True,
                           dxfattribs={"layer": "PLOT_BOX"})
        msp.add_text(name, dxfattribs={"layer": "PLOT_NAME", "insert": (x + 100, 30500)})
        msp.add_text(f"EL+{240 + i}", dxfattribs={"insert": (x + 1000, 1000)})
        msp.add_line((x + 5000, 5000), (x + 35000, 25000), dxfattribs={"layer": "WALL", "color": 7})
        msp.add_line((x + 5000, 25000), (x + 35000, 5000), dxfattribs={"layer": "OFF-ME", "color": 1})
    return doc


def test_frames_by_name_and_from_text():
    doc = _doc()
    f = d2f.frames_by_name(doc, {})
    assert f["plan_B"][0] == pytest.approx(50000)
    for t in doc.modelspace().query('TEXT[layer=="PLOT_NAME"]'):
        doc.modelspace().delete_entity(t)
    assert d2f.frames_by_name(doc, {}) == {}
    tb = {"frames": {"name_from_text": {"pattern": r"EL\+(\d{3})", "name": "lvl_{0}"}}}
    f = d2f.frames_by_name(doc, tb)
    assert set(f) == {"lvl_240", "lvl_241"} and f["lvl_241"][0] == pytest.approx(50000)


def test_render_without_ctb_draws_lines(tmp_path):
    import pymupdf

    class D:
        pass
    D.doc = _doc()
    D.aci_of = d2f.rgb_to_aci()
    table = {"_path": tmp_path / "t.yaml", "defaults": {"layers_off": ["PLOT_BOX", "OFF-ME"]}, "ctb": {}}
    fr = d2f.frames_by_name(D.doc, table)["plan_A"]
    row = {"key": "r", "cad_frame": "plan_A", "anchor_mm": [20000, 15000], "scale": 200, "rotate": 0, "ink": "black"}
    paper = (200.0, 150.0)
    pdf = d2f.render(D, table, row, paper, d2f.window_of(fr, row, paper), frame=fr)
    with pymupdf.open(stream=pdf, filetype="pdf") as d:
        page = d[0]
        assert page.rect.width == pytest.approx(200 / d2f.MM_PER_PT, abs=1)   # ezdxf rounds the page to whole pt
        paths = page.get_drawings()
    assert len(paths) == 1                              # the WALL line; OFF-ME and the frame left out
