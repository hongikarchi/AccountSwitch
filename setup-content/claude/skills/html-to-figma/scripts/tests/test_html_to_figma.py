"""Tests for html_to_figma.py and prepare_page.py. Nothing here calls Figma.

  uv run --no-project --with beautifulsoup4 --with pytest python -X utf8 -B -m pytest -p no:cacheprovider "<skill dir>/scripts/tests"

(-B and -p no:cacheprovider keep bytecode and cache folders out of the skill folder.) Three kinds:
- the page side (media queries, viewport units, inlining) on the example site copied into a temporary folder;
- the offline chain on the saved fixtures of examples/fixtures: prepare -> uploaded -> read-js -> name-js -> verify ->
  record, and the faults verify must catch;
- the two Figma scripts, run by Node against fake_figma.mjs, a stand-in for the plugin API (skipped without Node). Their
  returns must equal the saved fixtures, so the fixtures cannot drift from the scripts.

The fixtures are made up: canvas.json is a canvas as an importer might leave it (one frame a person drew, six frames
from the example pages, three of them on another page), built by fake_canvas() below from the example map. They were
not read from a real Figma file. `python test_html_to_figma.py --write-fixtures` writes them again (needs Node).
"""
import contextlib
import copy
import io
import json
import pathlib
import shutil
import struct
import subprocess
import sys
import zlib

import pytest

TESTS = pathlib.Path(__file__).resolve().parent
SKILL = TESTS.parents[1]
sys.path.insert(0, str(TESTS.parent))

import html_to_figma as H  # noqa: E402
import prepare_page as P  # noqa: E402

SITE = SKILL / "examples" / "site"
FIX = SKILL / "examples" / "fixtures"
NODE = shutil.which("node")
TAGS = {"header": "header", "nav": "nav", "footer": "footer", "section": "section", "page": "main", "link": "a",
        "button": "button", "list": "ul", "item": "li"}


def run(*args):
    """(exit code, what the command printed)."""
    buf = io.StringIO()
    code = 0
    with contextlib.redirect_stdout(buf):
        try:
            H.main([str(a) for a in args])
        except SystemExit as e:
            code = e.code if isinstance(e.code, int) else 1
            if not isinstance(e.code, int) and e.code:
                print(e.code)
    return code, buf.getvalue()


def png(w=4, h=4):
    """A small valid PNG, so a binary picture is inlined in the test without one stored in the skill."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    raw = b"".join(b"\x00" + b"\x80\x90\xa0" * w for _ in range(h))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


@pytest.fixture
def site(tmp_path):
    shutil.copytree(SITE, tmp_path / "site")
    return tmp_path / "site"


def rep():
    return P.new_report()


# --- the page side --------------------------------------------------------------------------------------------------
def test_media_queries_are_decided_by_the_width_alone():
    assert P.media_matches("(max-width: 599px)", 390) is True
    assert P.media_matches("(max-width: 599px)", 820) is False
    assert P.media_matches("screen and (min-width: 600px) and (max-width: 1023px)", 820) is True
    assert P.media_matches("(min-width: 64em)", 1440) is True
    assert P.media_matches("(width >= 600px)", 390) is False
    assert P.media_matches("(600px <= width < 1024px)", 820) is True
    assert P.media_matches("print", 1440) is False
    assert P.media_matches("not screen", 1440) is False
    assert P.media_matches("print, (max-width: 599px)", 390) is True
    assert P.media_matches("(prefers-color-scheme: dark)", 390) is None
    assert P.media_matches("(max-width: 599px) and (hover: hover)", 1440) is False
    assert P.media_matches("(max-width: 599px) and (hover: hover)", 390) is None


def test_media_blocks_are_unwrapped_dropped_or_kept():
    css = ("a{color:red}@media (max-width:599px){a{color:blue}}@media (min-width:600px){a{color:green}}"
           "@media (hover:hover){a:hover{color:black}}@supports (display:grid){@media (max-width:599px){b{top:0}}}"
           ".c{color:red;@media (max-width:599px){color:blue}}@font-face{font-family:X;src:url(x.woff2)}"
           "/* @media (max-width:1px){gone{}} */ d::after{content:\"@media {\"}")
    r = rep()
    out = P.resolve_media(css, 390, r)
    assert "a{color:blue}" in out and "color:green" not in out
    assert "@media (hover:hover){a:hover{color:black}}" in out
    assert "@supports (display:grid){b{top:0}}" in out
    assert ".c{color:red;color:blue}" in out
    assert "@font-face{font-family:X;src:url(x.woff2)}" in out and 'content:"@media {"' in out
    assert out.count("@media") == 3   # the hover rule, the comment and the string
    assert any("hover" in n for n in r["notes"])
    assert "color:green" in P.resolve_media(css, 1440, rep())


def test_viewport_width_units_become_px():
    r = rep()
    out = P.fix_viewport_units("a{width:50vw;margin:calc(100vw - 20px);height:100vh;background:url(a50vw.png)}", 390, r)
    assert "width:195px" in out and "calc(390px - 20px)" in out and "url(a50vw.png)" in out and "100vh" in out
    assert any("viewport-height" in n for n in r["notes"])


def test_prepare_writes_one_self_contained_document_per_width(site, tmp_path):
    (site / "media" / "dot.png").write_bytes(png())
    css = site / "styles" / "site.css"
    (site / "styles" / "small.css").write_text(".only-small{color:red}", encoding="utf-8")
    css.write_text('@import url("small.css") (max-width: 599px);\n' + css.read_text(encoding="utf-8")
                   + "\nfooter{background:url(../media/dot.png)}\n", encoding="utf-8")
    page = site / "index.html"
    page.write_text(page.read_text(encoding="utf-8").replace(
        "</body>", '<img src="https://example.org/far.png" alt=""><script>document.title = 1</script></body>'), encoding="utf-8")
    out = tmp_path / "run"
    code, said = run("prepare", "--map", site / "figma-map.json", "--out", out)
    assert code == 0, said
    assert sorted(p.name for p in out.glob("*.html")) == [f"{p}@{w}.html" for p in ("about", "home") for w in ("pad", "pc", "phone")]
    docs = {(d["page"], d["width"]): d for d in json.loads((out / "prepare.json").read_text(encoding="utf-8"))["docs"]}
    for w, px in (("phone", 390), ("pad", 820), ("pc", 1440)):
        text = (out / f"home@{w}.html").read_text(encoding="utf-8")
        assert "<script" not in text and "<link" not in text and "@media print" not in text
        assert 'src="media/' not in text and "url(../media" not in text
        assert "data:image/svg+xml;base64," in text and "data:image/png;base64," in text
        assert f'content="width={px}"' in text and f"html{{width:{px}px" in text
        assert 'data-name="title"' in text and 'id="title"' in text
        d = docs[("home", w)]
        assert d["px"] == px and d["bytes"] == (out / f"home@{w}.html").stat().st_size and d["fonts"] == ["Inter"]
        assert {p["src"] for p in d["pictures"]} == {"media/reading-room.svg", "../media/dot.png"}
        assert d["external"] == ["https://example.org/far.png"] and d["missing"] == [] and d["browser"] is False
        assert d["elements"]["title"] == {"tag": "h1", "text": "A quiet room by the water", "src": None}
        assert d["elements"]["reading-room"]["src"] == "media/reading-room.svg"
        assert any("script" in n for n in d["notes"])
    phone, pc = (out / "home@phone.html").read_text(encoding="utf-8"), (out / "home@pc.html").read_text(encoding="utf-8")
    assert "#nav-about" in phone and "#nav-about" not in pc
    assert ".only-small{color:red}" in phone and "only-small" not in pc and "@import" not in phone + pc
    assert "far.png" in said and "another host" in said


def test_prepare_stops_on_an_element_whose_id_is_not_in_the_page(site, tmp_path):
    page = site / "index.html"
    page.write_text(page.read_text(encoding="utf-8").replace('id="join"', 'id="join-now"'), encoding="utf-8")
    code, said = run("prepare", "--map", site / "figma-map.json", "--out", tmp_path / "run", "--page", "home", "--widths", "pc")
    assert code == 1 and "no element with this id in the page: join" in said
    assert (tmp_path / "run" / "home@pc.html").exists()


def test_the_map_is_checked_and_outputs_stay_out_of_the_skill(site, tmp_path):
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    m["pages"][0]["elements"][0]["role"] = "banner"
    m["pages"][0]["elements"][1]["name"] = "Main Menu"
    (site / "bad.json").write_text(json.dumps(m), encoding="utf-8")
    code, said = run("prepare", "--map", site / "bad.json", "--out", tmp_path / "run")
    assert code == 1 and "'banner' is not a role" in said and "'Main Menu'" in said
    code, said = run("prepare", "--map", site / "figma-map.json", "--out", SKILL / "examples" / "out")
    assert code == 1 and "inside the skill folder" in said


# --- finding layers -------------------------------------------------------------------------------------------------
def L(i, name, kind, box, parent="f", **more):
    return {"frame": "f", "id": i, "parent": parent, "name": name, "type": kind, "box": box, **more}


def el(i, role, **more):
    return {"id": i, "role": role, "name": i, "node": None, "href": None, "alt": None, **more}


def test_a_layer_is_found_by_name_then_words_then_box():
    layers = [L("1", "title", "TEXT", [20, 20, 296, 40], text="Other"), L("2", "A title", "TEXT", [20, 20, 200, 40], text="A  title"),
              L("3", "Frame 9", "FRAME", [0, 100, 300, 50]), L("4", "Rectangle", "RECTANGLE", [0, 200, 100, 100], images=["aa"]),
              L("5", "wrap", "FRAME", [0, 200, 100, 100]), L("6", "hidden", "FRAME", [0, 400, 50, 50], visible=False)]
    assert H.match_layer(el("title", "h1"), [20, 20, 300, 40], {"text": "A title"}, layers, 4)[:2] == (layers[0], "name")
    assert H.match_layer(el("head", "h1"), [20, 20, 300, 40], {"text": "A title"}, layers, 4)[:2] == (layers[1], "text")
    alone = layers[1:]
    assert H.match_layer(el("head", "h1"), [18, 18, 300, 44], None, alone, 4)[:2] == (layers[1], "the one text layer in its box")
    # a layer named like the id but somewhere else is an importer's tag name, not this element (`main`, `title`)
    assert H.match_layer(el("title", "section"), [0, 100, 300, 50], None, layers, 4)[:2] == (layers[2], "box")
    assert H.match_layer(el("title", "section"), None, None, layers, 4)[0] is None
    assert H.match_layer(el("x", "section"), None, None, [L("9", "section:x", "FRAME", [0, 0, 5, 5])], 4)[1] == "name"
    assert H.match_layer(el("box", "section"), [1, 101, 299, 52], None, layers, 4)[:2] == (layers[2], "box")
    assert H.match_layer(el("pic", "img"), [0, 200, 100, 100], None, layers, 4)[:2] == (layers[3], "box, picture")
    assert H.match_layer(el("gone", "button"), [0, 400, 50, 50], None, layers, 4)[0] is None
    assert H.match_layer(el("nobox", "button"), None, None, layers, 4)[1].startswith("no box known")
    assert H.match_layer(el("head", "h2"), [0, 600, 10, 10], {"text": "Other words"}, layers, 4)[1] == "no text layer found for it"


def test_layers_with_one_box_are_settled_only_when_nested():
    nested = [L("1", "div", "FRAME", [0, 0, 100, 50]), L("2", "nav", "FRAME", [0, 0, 100, 50], parent="1"),
              L("3", "a", "FRAME", [0, 0, 100, 50], parent="2")]
    got = H.match_layer(el("menu", "nav"), [0, 0, 100, 50], None, nested, 4)
    assert got[0] == nested[0] and "outermost of 3" in got[1]
    side = [L("1", "one", "FRAME", [0, 0, 100, 50]), L("2", "two", "FRAME", [1, 0, 100, 50])]
    got = H.match_layer(el("menu", "nav"), [0, 0, 100, 50], None, side, 4)
    assert got[0] is None and got[1] == "2 layers share its box" and len(got[2]) == 2
    twins = [L("1", "Home", "TEXT", [0, 0, 40, 20], text="Home"), L("2", "Home", "TEXT", [0, 500, 40, 20], text="Home")]
    assert H.match_layer(el("t", "text"), None, {"text": "Home"}, twins, 4)[1] == "2 text layers hold its words"
    assert H.match_layer(el("t", "text"), [0, 498, 60, 24], {"text": "Home"}, twins, 4)[0] == twins[1]


def test_an_href_becomes_a_frame_or_a_url():
    m = H.load_map(SITE / "figma-map.json")
    home, about = m["pages"]
    new = {("about", "pc"): "9:1", ("home", "pc"): "9:2", ("home", "phone"): "9:3"}
    assert H.resolve_link(m, home, "pc", "about.html", new) == ({"frame": "9:1", "page": "about"}, None)
    assert H.resolve_link(m, home, "phone", "./about", new) == ({"frame": "9:1", "page": "about"}, None)   # no phone frame: the widest
    assert H.resolve_link(m, about, "pc", "index.html#hours", new) == ({"frame": "9:2", "page": "home"}, "#hours has no place in a prototype link")
    assert H.resolve_link(m, about, "phone", "/", new) == ({"frame": "9:3", "page": "home"}, None)
    assert H.resolve_link(m, home, "pc", "https://example.org/catalog", new) == ({"url": "https://example.org/catalog"}, None)
    assert H.resolve_link(m, home, "pc", "#hours", new) == ({"url": "#hours"}, None)
    assert H.resolve_link(m, home, "pc", "other.html", new) == ({"url": "other.html"}, None)
    assert H.resolve_link(m, home, "pc", "about.html", {}) == (None, "its target page about has no frame in Figma yet")
    about["frames"]["pc"] = "3:3"
    assert H.resolve_link(m, home, "pad", "about.html", {}) == ({"frame": "3:3", "page": "about"}, None)


def test_frames_are_derived_only_beside_a_frame_someone_drew():
    m = H.load_map(SITE / "figma-map.json")
    home = m["pages"][0]
    assert H.frame_name(home, "pad", H.is_derived(home, "pad", {})) == "home@pad"            # code first: nothing drawn
    home["frames"]["pc"] = "3:1"
    assert H.frame_name(home, "pad", H.is_derived(home, "pad", {})) == "home@pad (derived)"  # the PC frame was drawn
    assert H.frame_name(home, "pc", H.is_derived(home, "pc", {})) == "home@pc"               # a new build of a width that has a frame
    assert H.is_derived(home, "pad", {"derived": False}) is False


# --- the made-up canvas ---------------------------------------------------------------------------------------------
def site_words():
    """The words of each element of the example pages, as prepare reads them."""
    words = {}
    for pg in H.load_map(SITE / "figma-map.json")["pages"]:
        src = P.Source(SITE)
        _, _, hints = P.build_document((SITE / pg["html"]).read_text(encoding="utf-8"), src.page(pg["html"]), 1440, pg["elements"], src)
        words[pg["name"]] = {k: v["text"] or "" for k, v in hints.items()}
    return words


def imported(pg, w, px, words):
    """One page at one width as an importer might draw it: a frame per box, text layers a little narrower than their
    element, a picture as a rectangle with an image fill, and two layers the map does not know."""
    boxed = [(e, e["box"][w]) for e in pg["elements"] if e["box"][w]]
    root = {"name": "body", "type": "FRAME", "abs": [0, 0, px, round(max(b[1] + b[3] for _, b in boxed))], "children": []}
    nodes = []
    for e, b in boxed:
        t = words[pg["name"]][e["id"]]
        if e["role"] in H.TEXT_ROLES:
            nodes.append({"name": t[:24], "type": "TEXT", "abs": [b[0], b[1], max(b[2] - 24, 8), b[3]], "text": t, "children": []})
        elif e["role"] == "img":
            nodes.append({"name": "img", "type": "RECTANGLE", "abs": b, "children": [],
                          "fills": [{"type": "IMAGE", "imageHash": "0f" * 20, "scaleMode": "FILL"}]})
        else:
            nodes.append({"name": TAGS[e["role"]], "type": "FRAME", "abs": b, "children": []})
            if e["role"] in ("link", "button", "item"):
                nodes.append({"name": t[:24], "type": "TEXT", "abs": [b[0] + 12, b[1] + 8, b[2] - 24, b[3] - 16], "text": t, "children": []})
    if pg["name"] == "home":
        top, bottom = (next(b for e, b in boxed if e["id"] == i) for i in ("top", "bottom"))
        nodes.append({"name": "Harbor Reading Room", "type": "TEXT", "abs": [top[0] + 16, top[1] + 22, 180, 28], "text": "Harbor Reading Room", "children": []})
        nodes.append({"name": "A made-up place", "type": "TEXT", "abs": [bottom[0] + 16, bottom[1] + 24, 300, 28],
                      "text": "A made-up place for an example page.", "children": []})
    placed = [root]
    for n in sorted(nodes, key=lambda n: -n["abs"][2] * n["abs"][3]):
        a = n["abs"]
        holds = [p for p in placed if p["type"] == "FRAME" and H.inside(a, p["abs"], 0.05)]
        min(holds, key=lambda p: p["abs"][2] * p["abs"][3])["children"].append(n)
        placed.append(n)
    return root


def fake_canvas():
    """(canvas, uploads): the page 'Screens' with a frame a person drew and the three `about` frames dropped on top of
    it, and a page 'html import' with the three `home` frames, as if Figma had put them on a new page."""
    m = H.load_map(SITE / "figma-map.json")
    words = site_words()
    count = [100]

    def finish(n, parent_abs, at=None):
        count[0] += 1
        n["id"] = f"7:{count[0]}"
        a = n.pop("abs")
        n["x"], n["y"] = (at if at else (round(a[0] - parent_abs[0], 1), round(a[1] - parent_abs[1], 1)))
        n["w"], n["h"] = a[2], a[3]
        for c in n["children"]:
            finish(c, a)
        return n
    sketch = {"id": "1:2", "name": "sketch by hand", "type": "FRAME", "x": 0, "y": 0, "w": 1440, "h": 900, "children": [
        {"id": "1:3", "name": "note", "type": "TEXT", "x": 40, "y": 40, "w": 300, "h": 24, "text": "Do not move"},
        {"id": "1:4", "name": "img:old-plan", "type": "RECTANGLE", "x": 40, "y": 100, "w": 400, "h": 300,
         "annotations": [{"label": "an old plan"}]}]}
    home, about = m["pages"]
    uploads, tops = [], {"home": [], "about": []}
    for pg, xs in ((home, {"pc": 0, "pad": 1640, "phone": 2660}), (about, {"pc": 0, "pad": 0, "phone": 0})):
        for w in ("pc", "pad", "phone"):
            fr = finish(imported(pg, w, m["widths"][w], words), [0, 0], at=(xs[w], 0))
            tops[pg["name"]].append(fr)
            uploads.append({"page": pg["name"], "width": w, "node": fr["id"], "derived": None})
    canvas = {"pages": [{"id": "0:1", "name": "Screens", "children": [sketch] + tops["about"]},
                        {"id": "0:2", "name": "html import", "children": tops["home"]}]}
    return canvas, {"version": 1, "frames": uploads}


def node(canvas_file, *scripts):
    got = subprocess.run([NODE, str(TESTS / "fake_figma.mjs"), str(canvas_file), *map(str, scripts)],
                         capture_output=True, text=True, encoding="utf-8")
    assert got.returncode == 0, got.stderr
    return json.loads(got.stdout)


def chain(site, out, before=None, after=None):
    """prepare, uploaded x 6, read-js, name-js on the saved read; then verify when `after` is given."""
    assert run("prepare", "--map", site / "figma-map.json", "--out", out)[0] == 0
    for f in json.loads((FIX / "uploads.json").read_text(encoding="utf-8"))["frames"]:
        assert run("uploaded", "--map", site / "figma-map.json", "--out", out, "--page", f["page"], "--width", f["width"], "--node", f["node"])[0] == 0
    assert run("read-js", "--map", site / "figma-map.json", "--out", out)[0] == 0
    code, said = run("name-js", "--map", site / "figma-map.json", "--out", out, "--read", before or FIX / "before.json")
    assert code == 0, said
    if after:
        return run("verify", "--map", site / "figma-map.json", "--out", out, "--before", before or FIX / "before.json", "--after", after)
    return code, said


def write_fixtures(work):
    canvas, uploads = fake_canvas()
    FIX.mkdir(parents=True, exist_ok=True)
    H.write(FIX / "canvas.json", H.dump(canvas))
    H.write(FIX / "uploads.json", H.dump(uploads))
    shutil.copytree(SITE, work / "site")
    out = work / "run"
    before = out / "before.json"
    assert run("prepare", "--map", work / "site" / "figma-map.json", "--out", out)[0] == 0
    for f in uploads["frames"]:
        run("uploaded", "--map", work / "site" / "figma-map.json", "--out", out, "--page", f["page"], "--width", f["width"], "--node", f["node"])
    run("read-js", "--map", work / "site" / "figma-map.json", "--out", out)
    H.write(before, H.dump(node(FIX / "canvas.json", out / "read.js")[0]))
    print(run("name-js", "--map", work / "site" / "figma-map.json", "--out", out, "--read", before)[1])
    named, after = node(FIX / "canvas.json", out / "name.js", out / "read.js")
    for name, data in (("before.json", json.loads(before.read_text(encoding="utf-8"))), ("named.json", named), ("after.json", after)):
        H.write(FIX / name, H.dump(data))
    print(f"fixtures written to {FIX}")


# --- the offline chain on the saved fixtures ------------------------------------------------------------------------
def test_the_chain_runs_offline_and_fills_the_map(site, tmp_path):
    out = tmp_path / "run"
    code, said = chain(site, out, after=FIX / "after.json")
    assert code == 0, said
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    assert [f["name"] for f in plan["frames"]] == ["home@pc", "home@pad", "home@phone", "about@pc", "about@pad", "about@phone"]
    assert plan["unmatched"] == [] and len(plan["jobs"]) == 17 + 17 + 16 + 4 * 3   # nav-about is not shown on a phone
    jobs = {(j["page"], j["width"], j["element"]): j for j in plan["jobs"]}
    ids = {(f["page"], f["width"]): f["id"] for f in plan["frames"]}
    assert jobs[("home", "pc", "title")]["name"] == "h1:title" and jobs[("home", "pc", "title")]["how"] == "text"
    assert jobs[("home", "pad", "reading-room")]["alt"] == "A long table with lamps under three tall windows"
    assert jobs[("home", "pad", "reading-room")]["how"] == "box, picture"
    assert jobs[("home", "pad", "nav-about")]["link"] == {"frame": ids[("about", "pad")], "page": "about"}
    assert jobs[("home", "pc", "nav-catalog")]["link"] == {"url": "https://example.org/catalog"}
    assert jobs[("about", "phone", "back")]["link"] == {"frame": ids[("home", "phone")], "page": "home"}
    js = (out / "name.js").read_text(encoding="utf-8")
    assert js.startswith("const C={") and '"name":"h1:title"' in js and "setReactionsAsync" in js
    result = json.loads((out / "verify" / "result.json").read_text(encoding="utf-8"))
    assert result["ok"] and result["counts"]["fix"] == 0 and len(result["matched"]) == len(plan["jobs"])
    review = (out / "verify" / "review.html").read_text(encoding="utf-8")
    assert "통과" in review and "home@phone" in review

    code, said = run("record", "--map", site / "figma-map.json", "--out", out)
    assert code == 0 and "6 frames and 21 layer ids written" in said
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    assert m["pages"][0]["frames"] == {"pc": ids[("home", "pc")], "pad": ids[("home", "pad")], "phone": ids[("home", "phone")]}
    assert list(m["pages"][0]["frames"]) == ["pc", "pad", "phone"]   # the map's own key order is kept
    assert all(e["node"] == jobs[("home", "pc", e["id"])]["id"] for e in m["pages"][0]["elements"])
    assert m["pages"][1]["elements"][3]["node"] == jobs[("about", "pc", "back")]["id"]
    assert run("record", "--map", site / "figma-map.json", "--out", out)[1].startswith("nothing to write")


def test_verify_lists_what_does_not_match(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    m = H.load_map(site / "figma-map.json")
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    before = json.loads((FIX / "before.json").read_text(encoding="utf-8"))
    good = json.loads((FIX / "after.json").read_text(encoding="utf-8"))
    assert [x for x in H.check(m, plan, before, good, 2)[0] if x["level"] != "info"] == []
    by = {(j["page"], j["width"], j["element"]): j["id"] for j in plan["jobs"]}

    def faults(change):
        after = copy.deepcopy(good)
        change(after, {x["id"]: x for x in after["layers"]}, {t["id"]: t for t in after["tops"]})
        return [(x["level"], x["what"]) for x in H.check(m, plan, before, after, 2)[0] if x["level"] != "info"]

    def touched(after, layers, tops):
        tops["1:2"]["hash"] = "changed"
    assert faults(touched) == [("fix", "원래 있던 층의 안쪽이 바뀌었습니다: sketch by hand")]

    def moved(after, layers, tops):
        tops["1:2"]["box"][0] = 10
    assert ("fix", "원래 있던 층의 위치나 크기가 바뀌었습니다: sketch by hand") in faults(moved)

    def deleted(after, layers, tops):
        after["tops"] = [t for t in after["tops"] if t["id"] != "1:2"]
    assert faults(deleted) == [("fix", "원래 있던 층이 없어졌습니다: sketch by hand")]

    def unnamed(after, layers, tops):
        layers[by[("home", "pc", "title")]]["name"] = "A quiet room by the water"
    assert faults(unnamed) == [("fix", "h1:title: 이름이 붙지 않았습니다")]

    def no_alt(after, layers, tops):
        del layers[by[("home", "phone", "reading-room")]]["annotations"]
    assert faults(no_alt) == [("fix", "img:reading-room: 그림 설명이 주석에 없습니다")]

    def no_link(after, layers, tops):
        layers[by[("home", "pad", "nav-about")]]["reactions"] = [["ON_CLICK", "URL", "https://example.org/elsewhere", None]]
    assert faults(no_link) == [("fix", "link:nav-about: 링크가 걸리지 않았습니다")]

    def shifted(after, layers, tops):
        layers[by[("home", "pc", "join")]]["box"][1] += 9
    got = faults(shifted)
    assert ("check", "button:join: 위치나 크기가 다릅니다") in got and ("fix", "층의 위치·크기나 글자가 바뀌었습니다: button:join") in got

    def stray(after, layers, tops):
        extra = next(x for x in after["layers"] if x["name"] == "Harbor Reading Room")
        extra["name"] = "text:brand"
    assert faults(stray) == [("fix", "연결 표에 없는 층의 이름이 바뀌었습니다: Harbor Reading Room → text:brand")]

    def stacked(after, layers, tops):
        fr = next(f for f in after["frames"] if f["name"] == "about@pc")
        fr["box"][0] = tops[fr["id"]]["box"][0] = 100
    assert ("fix", "다른 층과 겹쳐 있습니다: sketch by hand") in faults(stacked)

    def wide(after, layers, tops):
        next(f for f in after["frames"] if f["name"] == "home@phone")["box"][2] = 1440
    assert ("fix", "화면 폭이 다릅니다") in faults(wide)

    bad = tmp_path / "bad.json"
    after = copy.deepcopy(good)
    unnamed(after, {x["id"]: x for x in after["layers"]}, None)
    bad.write_text(json.dumps(after), encoding="utf-8")
    code, said = run("verify", "--map", site / "figma-map.json", "--out", out, "--before", FIX / "before.json", "--after", bad)
    assert code == 1 and "고칠 것  home@pc: h1:title: 이름이 붙지 않았습니다" in said
    assert "고칠 것 1건" in (out / "verify" / "review.html").read_text(encoding="utf-8")
    assert run("record", "--map", site / "figma-map.json", "--out", out)[0] == 1


def test_an_element_with_no_layer_is_reported_not_guessed(site, tmp_path):
    out = tmp_path / "run"
    before = json.loads((FIX / "before.json").read_text(encoding="utf-8"))
    title = next(x for x in before["layers"] if x.get("text") == "A quiet room by the water")
    before["layers"] = [x for x in before["layers"] if x["id"] != title["id"]]
    join = next(x for x in before["layers"] if x["name"] == "button" and x["frame"] == title["frame"])
    before["layers"].append({**join, "id": "7:999"})   # a second layer on the button's box, not nested in the first
    cut = tmp_path / "before.json"
    cut.write_text(json.dumps(before), encoding="utf-8")
    code, said = chain(site, out, before=cut)
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    assert {(u["element"], u["why"]) for u in plan["unmatched"]} == {("title", "no text layer found for it"), ("join", "2 layers share its box")}
    assert "not found: home@pc h1:title" in said and "--pick" in said
    code, said = run("name-js", "--map", site / "figma-map.json", "--out", out, "--read", cut, "--pick", f"home/pc/join={join['id']}")
    assert [u["element"] for u in json.loads((out / "plan.json").read_text(encoding="utf-8"))["unmatched"]] == ["title"]
    code, said = run("verify", "--map", site / "figma-map.json", "--out", out, "--before", cut, "--after", FIX / "after.json")
    assert code == 1 and "h1:title: 층을 찾지 못했습니다" in said


def test_a_long_plan_is_split_into_several_scripts():
    plan = {"page": "Screens", "frames": [{"id": "1:1", "name": "home@pc", "page": "home", "ref": None}],
            "jobs": [{"frame": "1:1", "id": f"2:{i}", "was": "div", "name": f"section:s{i}", "alt": None, "link": None} for i in range(60)]}
    parts = H.name_scripts(plan, 200, max_chars=len(H.NAMEJS) + 1500)
    assert len(parts) > 2 and all('"name":"home@pc"' in p for p in parts)
    assert sum(p.count('"was":"div"') for p in parts) == 60 and '"part":2' in parts[1]


# --- the Figma scripts, on the stand-in -----------------------------------------------------------------------------
needs_node = pytest.mark.skipif(not NODE, reason="Node is not installed")


@needs_node
def test_the_scripts_give_the_saved_fixtures(site, tmp_path):
    canvas, uploads = fake_canvas()
    assert canvas == json.loads((FIX / "canvas.json").read_text(encoding="utf-8"))
    assert uploads == json.loads((FIX / "uploads.json").read_text(encoding="utf-8"))
    out = tmp_path / "run"
    chain(site, out)
    assert node(FIX / "canvas.json", out / "read.js")[0] == json.loads((FIX / "before.json").read_text(encoding="utf-8"))
    named, after, again, last = node(FIX / "canvas.json", out / "name.js", out / "read.js", out / "name.js", out / "read.js")
    assert named == json.loads((FIX / "named.json").read_text(encoding="utf-8"))
    assert after == json.loads((FIX / "after.json").read_text(encoding="utf-8"))
    assert named["errors"] == [] and named["skipped"] == [] and len(named["named"]) == 62
    assert len(named["annotated"]) == 3 and len(named["linked"]) == 2 + 3 + 3 + 3
    frames = {f["name"]: f for f in named["frames"]}
    assert frames["home@pc"]["from"] == "html import" and frames["home@pc"]["box"][:2] == [1640, 0]   # beside the sketch, 200 apart
    assert [frames[n]["box"][0] for n in ("home@pad", "home@phone", "about@pc", "about@pad", "about@phone")] == [3280, 4300, 4890, 6530, 7550]
    assert all(f["moved"] and f["box"][1] == 0 for f in named["frames"])
    # a second run changes nothing: no frame moves, no layer is renamed, annotated or linked again
    assert not any(f["moved"] for f in again["frames"]) and again["named"] == again["annotated"] == again["linked"] == []
    assert len(again["kept"]) == 62 and last == after


@needs_node
def test_a_large_read_comes_in_parts(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    m = H.load_map(site / "figma-map.json")
    up = H.load_uploads(out)
    parts, start = [], 0
    while start is not None:
        f = tmp_path / f"read{start}.js"
        f.write_text(H.read_js(m, up, start, budget=6000), encoding="utf-8")
        got = node(FIX / "canvas.json", f)[0]
        assert len(json.dumps(got, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) <= 6000
        p = tmp_path / f"part{start}.json"
        p.write_text(json.dumps(got), encoding="utf-8")
        parts.append(p)
        start = got["next"]
    assert len(parts) > 2
    whole = json.loads((FIX / "before.json").read_text(encoding="utf-8"))
    merged = H.load_read(parts)
    assert merged["layers"] == whole["layers"] and merged["tops"] == whole["tops"]
    code, said = run("name-js", "--map", site / "figma-map.json", "--out", out, "--read", parts[0])
    assert code == 1 and "read-js --from" in said


@needs_node
def test_name_js_leaves_what_it_cannot_settle(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    canvas = json.loads((FIX / "canvas.json").read_text(encoding="utf-8"))
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    by = {(j["page"], j["width"], j["element"]): j["id"] for j in plan["jobs"]}

    def find(n, i):
        if n.get("id") == i:
            return n
        return next((hit for c in n.get("children", []) if (hit := find(c, i))), None)
    root = {"children": canvas["pages"]}
    find(root, by[("home", "pc", "title")])["name"] = "renamed by a person"
    find(root, by[("home", "pc", "reading-room")])["annotations"] = [{"label": "a person's note"}]
    find(root, by[("home", "pc", "nav-catalog")])["reactions"] = [{"trigger": {"type": "ON_CLICK"}, "actions": [{"type": "URL", "url": "https://example.org/other"}]}]
    find(root, by[("home", "pc", "join")])["type"] = "GROUP"
    plan["jobs"].append({"frame": plan["frames"][0]["id"], "id": "1:3", "was": "note", "name": "text:note", "alt": None, "link": None})
    plan["jobs"].append({"frame": plan["frames"][0]["id"], "id": by[("home", "pc", "join")], "was": "button:join", "name": "button:join", "alt": "x", "link": None})
    changed = tmp_path / "canvas.json"
    changed.write_text(json.dumps(canvas), encoding="utf-8")
    js = tmp_path / "name.js"
    js.write_text(H.name_scripts(plan, 200)[0], encoding="utf-8")
    named = node(changed, js)[0]
    why = {(s[1], s[2].split(":")[0]) for s in named["skipped"]}
    assert why == {("h1:title", "renamed since the read"), ("img:reading-room", "another annotation is on it, kept"),
                   ("link:nav-catalog", "another prototype link is on it, kept"), ("text:note", "layer is outside its frame")}
    assert [e[2] for e in named["errors"]] == ["this kind of layer (GROUP) takes no annotation"]


if __name__ == "__main__":
    if "--write-fixtures" in sys.argv:
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            write_fixtures(pathlib.Path(d))
    else:
        sys.exit(pytest.main(["-p", "no:cacheprovider", str(TESTS)]))
