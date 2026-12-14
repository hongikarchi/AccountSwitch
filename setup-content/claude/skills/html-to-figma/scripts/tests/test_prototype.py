"""Tests for the prototype a run leaves in Figma: links with no href (a button's `target`, a state or a dialog that is
a page of the map), the flows' starting points (`figma.flows`), the frames in rows (`figma.layout`) and name.js sent
in parts. Nothing here calls Figma.

  uv run --no-project --with beautifulsoup4 --with pytest python -X utf8 -B -m pytest -p no:cacheprovider "<skill dir>/scripts/tests"

The chain runs on the example site with its map given these keys, on the stand-in (fake-figma.mjs) loaded with the
real page of the fixtures; what the stand-in does with flows was measured on a scratch file on 2026-12-14.
"""
import json
import pathlib
import shutil
import sys

import pytest

TESTS = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))
sys.path.insert(0, str(TESTS))

import html_to_figma as H  # noqa: E402
from test_html_to_figma import FIX, NODE, SITE, SKETCH, fixture, node, run  # noqa: E402

needs_node = pytest.mark.skipif(not NODE, reason="Node is not installed")


def page(name, html, **kw):
    return {"name": name, "kind": "screen", "html": html, "frames": {"pc": None, "pad": None, "phone": None},
            "elements": [], **kw}


def write_map(tmp_path, pages, **figma):
    m = {"version": 1, "figma": {"fileKey": "", "page": "p", **figma}, "widths": {"phone": 390, "pad": None, "pc": 1440},
         "pages": pages}
    f = tmp_path / "figma-map.json"
    f.write_text(json.dumps(m), encoding="utf-8")
    return f


# --- links ----------------------------------------------------------------------------------------------------------
def test_a_target_names_a_page_by_its_file_its_state_and_its_anchor(tmp_path):
    m = H.load_map(write_map(tmp_path, [
        page("home", "index.html"), page("join", "index.html?dialog=join"), page("about", "pages/about.html"),
        page("p1", "deck.html", anchor="p1"), page("p2", "deck.html", anchor="p2")]))
    frames = {(p["name"], "pc"): f"{i}:1" for i, p in enumerate(m["pages"])}
    pg = {p["name"]: p for p in m["pages"]}

    def go(here, href):
        return H.resolve_link(m, pg[here], "pc", href, frames)
    assert go("about", "../index.html?dialog=join") == ({"frame": "1:1", "page": "join"}, None)   # a state of a page
    assert go("about", "../index.html")[0]["page"] == "home"            # the page itself, not its state
    assert go("join", "pages/about.html")[0]["page"] == "about"         # from a state, as from its page
    assert go("home", "deck.html#p2") == ({"frame": "4:1", "page": "p2"}, None)
    assert go("p1", "#p2")[0]["page"] == "p2"                           # within the deck's file
    assert go("home", "deck.html#p2--title") == ({"frame": "4:1", "page": "p2"}, "#p2--title has no place in a prototype link")
    assert go("home", "deck.html")[0]["page"] == "p1"                   # the file alone: its first page
    assert go("home", "#hours") == ({"url": "#hours"}, None)            # a place in the page it is on
    assert go("join", "index.html?dialog=join")[0] == {"url": "index.html?dialog=join"}   # its own frame: Figma refuses


def test_the_prototype_keys_of_the_map_are_checked(tmp_path):
    f = write_map(tmp_path, [page("home", "index.html")],
                  flows=[{"name": "", "page": "home"}, {"name": "A {nope}", "page": "gone", "width": "tv"}],
                  layout={"rows": [["home", "home"], ["away"]], "perRow": 0, "gap": -1})
    code, said = run("read-js", "--map", f, "--out", tmp_path / "run")
    assert code == 1
    for bit in ("figma.flows[0]: needs a name", "figma.flows[1]: name 'A {nope}'", "page 'gone' is not a page",
                "width 'tv'", "'away' is not a page", "a page stands in one place only", "figma.layout.perRow: 0",
                "figma.layout.gap: -1"):
        assert bit in said, bit


# --- the layout -----------------------------------------------------------------------------------------------------
def test_frames_are_laid_out_in_rows_to_the_right_of_what_is_there(tmp_path):
    m = H.load_map(write_map(tmp_path, [page(n, f"{n}.html") for n in ("a", "b", "c", "d")],
                             layout={"rows": [["c"]], "perRow": 2, "gap": 100}))
    frames = [{"id": f"{i}:1", "page": p, "width": w} for i, (p, w) in enumerate(
        [("a", "pc"), ("a", "phone"), ("b", "pc"), ("c", "pc"), ("d", "pc")])]
    sizes = {"0:1": 900, "1:1": 700, "2:1": 800, "3:1": 500, "4:1": 600}
    read = {"frames": [{"id": i, "box": [5000, 0, 390 if i == "1:1" else 1440, h]} for i, h in sizes.items()],
            "tops": [{"id": "9:9", "box": [-200, -50, 1000, 300]}] + [{"id": i, "box": [5000, 0, 10, 10]} for i in sizes]}
    lay = H.lay_out(m, frames, read, 200)
    assert lay == {"origin": [900, -50], "gap": 100, "rows": [["c"], ["a", "b"], ["d"]]}
    at = {f["id"]: f["at"] for f in frames}
    assert at["3:1"] == [900, -50]                                   # the row the map names first
    assert at["0:1"] == [900, 550] and at["1:1"] == [2440, 550]      # a page's frames side by side, 100 apart
    assert at["2:1"] == [2930, 550]                                  # the next page of the row
    assert at["4:1"] == [900, 550 + 900 + 100]                       # a row as high as its highest frame


# --- the chain on the stand-in ----------------------------------------------------------------------------------------
@pytest.fixture
def proto(tmp_path):
    """The example site, its map given flows, a layout and a button with a target; the fixtures' canvas given two
    flows a person set on the sketch, one of them named as a flow of the map."""
    site = tmp_path / "site"
    shutil.copytree(SITE, site)
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    m["figma"]["flows"] = [{"name": "Visitor {width}", "page": "home"}, {"name": "Phone", "page": "about", "width": "phone"}]
    m["figma"]["layout"] = {"rows": [["about"]], "gap": 100}
    next(e for e in m["pages"][0]["elements"] if e["id"] == "join")["target"] = "about.html"
    (site / "figma-map.json").write_text(json.dumps(m), encoding="utf-8")
    canvas = fixture("canvas.json")
    canvas["pages"][0]["flows"] = [[SKETCH, "Sketch flow"], [SKETCH, "Phone"]]
    (tmp_path / "canvas.json").write_text(json.dumps(canvas), encoding="utf-8")
    return site, tmp_path / "canvas.json", tmp_path / "run"


@needs_node
def test_flows_rows_and_links_are_set_in_parts_and_again_with_nothing_more(proto):
    site, canvas, out = proto
    mp = site / "figma-map.json"
    assert run("prepare", "--map", mp, "--out", out)[0] == 0
    for f in fixture("uploads.json")["frames"]:
        assert run("uploaded", "--map", mp, "--out", out, "--page", f["page"], "--width", f["width"], "--node", f["node"])[0] == 0
    assert run("read-js", "--map", mp, "--out", out)[0] == 0
    before = node(canvas, out / "read.js")[0]
    assert before["flows"] == [[SKETCH, "Sketch flow"], [SKETCH, "Phone"]]
    (out / "before.json").write_text(json.dumps(before), encoding="utf-8")
    code, said = run("name-js", "--map", mp, "--out", out, "--read", out / "before.json", "--script-chars", len(H.NAMEJS) + 2500)
    assert code == 0, said
    assert "flow Visitor pc starts on page:home@pc" in said and "flow Phone starts on page:about@phone" in said
    assert "14 prototype links, 3 of them from a target (no href)" in said
    parts = sorted(out.glob("name.*.js"), key=lambda p: int(p.name.split(".")[1]))
    assert len(parts) > 3 and all(len(p.read_text(encoding="utf-8")) <= len(H.NAMEJS) + 2500 for p in parts)

    got = node(canvas, *parts, out / "read.js", *parts, out / "read.js")   # one canvas: the second run sees the first
    first, after, again, last = got[:len(parts)], got[len(parts)], got[len(parts) + 1:-1], got[-1]
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    # the rows: about first (the map names it), then home, to the right of the sketch, 100 apart
    at = {f["name"]: f["at"] for f in plan["frames"]}
    assert at["page:about@pc"] == [1540, 0] and at["page:about@pad"] == [3080, 0] and at["page:about@phone"] == [4000, 0]
    assert at["page:home@pc"] == [1540, 1000] and at["page:home@pad"] == [3080, 1000]
    assert {f["id"]: f["box"][:2] for f in after["frames"]} == {f["id"]: f["at"] for f in plan["frames"]}
    # the button with a target goes to about's frame at its own width, and the parts together did everything once
    join = {j["width"]: j for j in plan["jobs"] if j["element"] == "join"}
    about = {f["width"]: f["id"] for f in plan["frames"] if f["page"] == "about"}
    assert all(join[w]["link"] == {"frame": about[w], "page": "about"} for w in about)
    assert sum(len(r["linked"]) for r in first) == 14 and sum(len(r["named"]) for r in first) == 56
    assert all(r["errors"] == [] and r["skipped"] == [] for r in first + again)
    # the flows: the map's, beside the person's own; one of the person's had a flow's name of the map and gave way
    assert first[-1]["flows"] == {"set": ["Visitor pc", "Phone"], "kept": 1, "changed": True}
    home = {f["width"]: f["id"] for f in plan["frames"] if f["page"] == "home"}
    assert after["flows"] == [[SKETCH, "Sketch flow"], [home["pc"], "Visitor pc"], [about["phone"], "Phone"]]
    assert "flows" not in first[0]
    # a second run of every part changes nothing
    assert again[-1]["flows"]["changed"] is False
    assert not any(f["moved"] for r in again for f in r["frames"])
    assert all(r["named"] == r["linked"] == r["annotated"] == r["tidied"] == [] for r in again) and last == after
    # verify reads the flows and the places too, and finds nothing to fix
    (out / "after.json").write_text(json.dumps(after), encoding="utf-8")
    code, said = run("verify", "--map", mp, "--out", out, "--before", out / "before.json", "--after", out / "after.json")
    assert code == 0, said
    res = json.loads((out / "verify" / "result.json").read_text(encoding="utf-8"))
    assert not [x for x in res["findings"] if "흐름" in x["what"] or "줄 배치" in x["what"]]


@needs_node
def test_one_part_and_many_parts_leave_the_same_canvas(proto):
    site, canvas, out = proto
    mp = site / "figma-map.json"
    assert run("prepare", "--map", mp, "--out", out)[0] == 0
    for f in fixture("uploads.json")["frames"]:
        assert run("uploaded", "--map", mp, "--out", out, "--page", f["page"], "--width", f["width"], "--node", f["node"])[0] == 0
    assert run("read-js", "--map", mp, "--out", out, "--hashes")[0] == 0   # the hashes of the page too
    before = out / "before.json"
    before.write_text(json.dumps(node(canvas, out / "read.js")[0]), encoding="utf-8")
    ends = []
    for chars in (H.SCRIPT_CHARS, len(H.NAMEJS) + 1500):
        assert run("name-js", "--map", mp, "--out", out, "--read", before, "--script-chars", chars)[0] == 0
        parts = sorted(out.glob("name*.js"), key=lambda p: int(p.name.split(".")[1]) if p.name.count(".") == 2 else 0)
        ends.append((len(parts), node(canvas, *parts, out / "read.js")[-1]))   # each on a fresh copy of the canvas
    (n1, one), (n2, many) = ends
    assert n1 == 1 and n2 > 4 and one == many   # layers, names, links, places, hashes of the page and its flows


@needs_node
def test_verify_says_when_a_flow_is_missing_or_a_persons_flow_is_gone(proto, tmp_path):
    site, canvas, out = proto
    mp = site / "figma-map.json"
    assert run("prepare", "--map", mp, "--out", out)[0] == 0
    for f in fixture("uploads.json")["frames"]:
        assert run("uploaded", "--map", mp, "--out", out, "--page", f["page"], "--width", f["width"], "--node", f["node"])[0] == 0
    assert run("read-js", "--map", mp, "--out", out)[0] == 0
    before = node(canvas, out / "read.js")[0]
    (out / "before.json").write_text(json.dumps(before), encoding="utf-8")
    assert run("name-js", "--map", mp, "--out", out, "--read", out / "before.json")[0] == 0
    after = node(canvas, out / "name.js", out / "read.js")[1]
    after["flows"] = [x for x in after["flows"] if x[1] not in ("Sketch flow", "Phone")]
    (out / "after.json").write_text(json.dumps(after), encoding="utf-8")
    code, said = run("verify", "--map", mp, "--out", out, "--before", out / "before.json", "--after", out / "after.json")
    assert code == 1
    assert "흐름 시작점이 없습니다: Phone" in said and "원래 있던 흐름 시작점이 없어졌습니다: Sketch flow" in said


def test_a_flow_with_no_frame_is_a_note_and_a_target_page_with_none_is_not_linked(tmp_path):
    m = H.load_map(write_map(tmp_path, [page("home", "index.html"), page("about", "about.html")],
                             flows=[{"name": "Start", "page": "about", "width": "phone"}]))
    notes = []
    assert H.plan_flows(m, {("about", "pc"): "5:1"}, notes) == []
    assert notes == ["flow Start: page about has no frame at phone in Figma yet, so the flow has no start"]
    assert H.resolve_link(m, m["pages"][0], "pc", "about.html", {}) == (None, "its target page about has no frame in Figma yet")


def test_a_part_never_passes_what_use_figma_takes(tmp_path, monkeypatch):
    plan = {"page": "p", "frames": [{"id": "1:1", "name": "x" * 60000, "page": "home", "ref": None}], "jobs": [], "tidy": []}
    parts = H.name_scripts(plan, 200, 40000)
    assert len(parts) == 1 and len(parts[0]) > H.CODE_MAX_CHARS
    out = tmp_path / "run"
    out.mkdir()
    monkeypatch.setattr(H, "make_plan", lambda *a, **k: plan)
    (out / "uploads.json").write_text(json.dumps({"version": 1, "frames": [{"page": "home", "width": "pc", "node": "1:1"}]}))
    code, said = run("name-js", "--map", SITE / "figma-map.json", "--out", out, "--read", FIX / "before.json")
    assert code == 1 and "would pass the 50,000 characters" in said
