"""Tests for fixed documents (a deck page, a sheet), the capture's address, the font checks and naming by order.
Nothing here calls Figma.

  uv run --no-project --with beautifulsoup4 --with pytest --with playwright python -X utf8 -B -m pytest -p no:cacheprovider "<skill dir>/scripts/tests"

The deck is built the way Figma to HTML builds one (rules section 4): every page a <main class="fth-page"> with a stage
the size of its Figma frame, all pages in one file, the pages after the first `hidden`, and its own stage.css and
stage.js. The browser tests are skipped without Playwright.
"""
import json
import pathlib
import shutil
import sys
import urllib.parse

import pytest

TESTS = pathlib.Path(__file__).resolve().parent
SKILL = TESTS.parents[1]
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))
sys.path.insert(0, str(TESTS))

import html_to_figma as H  # noqa: E402
import prepare_page as P  # noqa: E402
from test_html_to_figma import run  # noqa: E402

STAGE = SKILL.parent / "figma-to-html" / "scripts" / "js"

DECK = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Deck</title>
<link rel="stylesheet" href="styles/stage.css">
<style>.t{position:absolute;font:700 64px/1.2 'NoSuchFont Zz', serif;color:#111}
.b{position:absolute;left:1600px;top:60px;width:200px;height:80px;background:#eee}
.b img{display:block;width:200px;height:80px}.c{position:absolute;left:100px;top:400px;width:900px;height:300px}
.c div{height:100px}</style></head>
<body class="fth-doc">
<main class="fth-page" id="one" data-page="one"><div class="fth-stage" style="width:1920px;height:1080px">
<h1 id="one--title" class="t" style="left:100px;top:100px;width:1200px">First page</h1></div></main>
<main class="fth-page" id="two" data-page="two" hidden><div class="fth-stage" style="width:1920px;height:1080px">
<h1 id="two--title" class="t" style="left:100px;top:100px;width:1200px">Second page</h1>
<button id="two--logo" class="b"><img id="two--mark" src="mark.png" alt=""></button>
<div id="two--rows" class="c"><div id="two--row-a"></div><div id="two--row-b"></div><div id="two--row-c"></div></div>
</div></main>
<script src="scripts/stage.js"></script></body></html>
"""


def element(i, role, name, box=None):
    return {"id": i, "role": role, "name": name, "node": None, "href": None, "alt": "" if role == "img" else None,
            "box": {"pc": box, "pad": None, "phone": None}}


@pytest.fixture
def deck(tmp_path):
    d = tmp_path / "deck"
    (d / "styles").mkdir(parents=True)
    (d / "scripts").mkdir()
    shutil.copy(STAGE / "stage.css", d / "styles" / "stage.css")
    shutil.copy(STAGE / "stage.js", d / "scripts" / "stage.js")
    from test_html_to_figma import png
    (d / "mark.png").write_bytes(png())
    (d / "deck.html").write_text(DECK, encoding="utf-8")
    pages = [
        {"name": "one", "kind": "document", "html": "deck.html", "anchor": "one", "size": [1920, 1080], "units": "stage",
         "frames": {"pc": None, "pad": None, "phone": None}, "elements": [element("one--title", "h1", "title")]},
        {"name": "two", "kind": "document", "html": "deck.html", "anchor": "two", "size": [1920, 1080], "units": "stage",
         "frames": {"pc": None, "pad": None, "phone": None},
         "elements": [element("two--title", "h1", "title"), element("two--logo", "button", "logo"),
                      element("two--mark", "img", "mark"), element("two--rows", "list", "rows"),
                      element("two--row-a", "item", "row-a"), element("two--row-b", "item", "row-b"),
                      element("two--row-c", "item", "row-c")]},
    ]
    (d / "figma-map.json").write_text(json.dumps({"version": 1, "figma": {"fileKey": "EXAMPLE", "page": "deck"},
                                                  "pages": pages}), encoding="utf-8")
    return d


def doc(out, name):
    from bs4 import BeautifulSoup
    return BeautifulSoup((out / name).read_text(encoding="utf-8"), "html.parser")


def test_a_deck_page_is_one_fixed_sheet_showing_only_itself(deck, tmp_path):
    out = tmp_path / "run"
    code, said = run("prepare", "--map", deck / "figma-map.json", "--out", out)
    assert code == 0, said
    assert sorted(p.name for p in out.glob("*.html")) == ["one@pc.html", "two@pc.html"]   # one layout, pc only
    s = doc(out, "two@pc.html")
    assert not s.find(id="two").has_attr("hidden") and s.find(id="one").has_attr("hidden")
    pin = s.find("style", attrs={"data-html-to-figma": "width"}).string
    assert "html{width:1920px" in pin and "height:1080px" in pin and "#two{position:absolute!important" in pin
    prep = json.loads((out / "prepare.json").read_text(encoding="utf-8"))
    two = next(d for d in prep["docs"] if d["page"] == "two")
    assert (two["px"], two["height"], two["anchor"]) == (1920, 1080, "two")
    # the place of each element among its parent's children, for name-js --by-order
    assert two["elements"]["two--row-b"]["order"] == ["two--rows", 1, 3]
    assert two["elements"]["two--mark"]["order"] == ["two--logo", 0, 1]
    assert "order" not in two["elements"]["two--title"]   # its parent is not an element of the map
    assert "fonts were not checked against this PC" in said
    code, said = run("prepare", "--map", deck / "figma-map.json", "--out", out, "--widths", "phone,pc")
    assert code == 0 and "has one layout; only pc is made" in said


def test_a_sheet_frame_is_named_with_its_own_width(deck):
    m = H.load_map(str(deck / "figma-map.json"))
    m["figma"]["frameName"] = "Deck / {page} / {px}"
    assert H.frame_name(m["pages"][1], "pc", False, m) == "Deck / two / 1920"


def test_the_capture_address_gets_variable_binding_off():
    end = "https://mcp.figma.com/mcp/capture/abc/submit?token=x&bindVariables=true"
    url = f"http://localhost:4175/home@pc.html#figmacapture=abc&figmaendpoint={urllib.parse.quote(end, safe='')}&figmadelay=0"
    got = H.capture_url(url)
    base, _, frag = got.partition("#")
    q = dict(urllib.parse.parse_qsl(frag))
    assert base == "http://localhost:4175/home@pc.html" and q["figmacapture"] == "abc" and q["figmadelay"] == "0"
    endq = urllib.parse.parse_qs(urllib.parse.urlsplit(q["figmaendpoint"]).query)
    assert endq == {"token": ["x"], "bindVariables": ["false"]}
    plain = H.capture_url(url.replace(urllib.parse.quote("&bindVariables=true", safe=""), ""))   # not there: added
    assert "bindVariables%3Dfalse" in plain
    code, said = run("capture-url", "--url", "http://localhost:4175/home@pc.html")
    assert code == 1 and "not a capture address" in said


def test_fonts_js_asks_figma_for_the_families_of_the_page(deck, tmp_path):
    out = tmp_path / "run"
    run("prepare", "--map", deck / "figma-map.json", "--out", out)
    code, said = run("fonts-js", "--out", out)
    assert code == 0, said
    js = (out / "fonts.js").read_text(encoding="utf-8")
    assert '"families": ["NoSuchFont Zz"]' in js and "listAvailableFontsAsync" in js


def layer(i, parent, name, box, kind="FRAME", **kw):
    return {"frame": "1:1", "id": i, "parent": parent, "name": name, "type": kind, "box": box, **kw}


def order_case():
    """A list whose three items the capture left unnamed (no boxes known: a fixed document measured nowhere)."""
    m = {"version": 1, "figma": {"page": "deck"}, "widths": dict(H.DEFAULT_PX),
         "pages": [{"name": "two", "kind": "screen", "html": "deck.html", "frames": {"pc": None, "pad": None, "phone": None},
                    "elements": [element("two--rows", "list", "rows"), element("two--row-a", "item", "row-a"),
                                 element("two--row-b", "item", "row-b"), element("two--row-c", "item", "row-c")]}]}
    for el in m["pages"][0]["elements"]:
        el["box"] = {"pc": None, "pad": None, "phone": None}
    read = {"frames": [{"id": "1:1", "name": "Frame", "page": "deck", "top": True, "box": [0, 0, 1440, 900], "count": 5}],
            "tops": [], "layers": [layer("1:2", "1:1", "List - list:rows", [100, 400, 900, 300]),
                                   layer("1:3", "1:2", "item:row-a", [100, 400, 900, 100]),
                                   layer("1:4", "1:2", "Container", [100, 500, 900, 100]),
                                   layer("1:6", "1:2", "Container:margin", [100, 600, 900, 100]),
                                   layer("1:5", "1:6", "Container", [100, 600, 900, 100])]}
    prep = {"docs": [{"page": "two", "width": "pc", "elements": {
        "two--rows": {"tag": "div"}, "two--row-a": {"tag": "div", "order": ["two--rows", 0, 3]},
        "two--row-b": {"tag": "div", "order": ["two--rows", 1, 3]}, "two--row-c": {"tag": "div", "order": ["two--rows", 2, 3]}}}]}
    up = {"version": 1, "frames": [{"page": "two", "width": "pc", "node": "1:1", "derived": None}]}
    return m, up, read, prep


def test_layers_that_lost_their_names_are_found_by_order_only_when_asked():
    m, up, read, prep = order_case()
    plan = H.make_plan(m, up, read, prep, 4)
    assert [j["element"] for j in plan["jobs"]] == ["two--rows", "two--row-a"]
    assert all("name-js --by-order names it so" in u["why"] for u in plan["unmatched"])
    plan = H.make_plan(m, up, read, prep, 4, by_place=True)
    got = {j["element"]: (j["id"], j["how"]) for j in plan["jobs"]}
    assert got["two--row-b"] == ("1:4", "order (child 2 of 3 of two--rows)")
    assert got["two--row-c"][0] == "1:5"   # the margin wrapper of the capture stands for the layer inside it
    assert not plan["unmatched"]


def test_naming_by_order_stops_when_the_counts_or_places_disagree():
    m, up, read, prep = order_case()
    read["layers"].append(layer("1:7", "1:2", "Container", [100, 700, 900, 10]))   # a fourth layer: counts differ
    plan = H.make_plan(m, up, read, prep, 4, by_place=True)
    assert {u["element"] for u in plan["unmatched"]} == {"two--row-b", "two--row-c"}
    m, up, read, prep = order_case()
    read["layers"][1]["parent"], read["layers"][1]["name"] = "1:2", "Container"
    read["layers"][2]["name"] = "item:row-a"   # the found sibling sits at another place than the page's
    plan = H.make_plan(m, up, read, prep, 4, by_place=True)
    assert {u["element"] for u in plan["unmatched"]} == {"two--row-b", "two--row-c"}


def has_browser():
    try:
        import playwright.sync_api  # noqa: F401
    except ImportError:
        return False
    try:
        with P.browser():
            return True
    except (Exception, SystemExit):
        return False


@pytest.mark.skipif(not has_browser(), reason="needs Playwright and a browser")
def test_a_deck_page_renders_at_its_size_with_its_fonts_checked(deck, tmp_path):
    out = tmp_path / "run"
    code, said = run("prepare", "--map", deck / "figma-map.json", "--out", out, "--page", "two", "--svg")
    assert code == 0, said
    assert "font not on this PC: NoSuchFont Zz" in said
    prep = json.loads((out / "prepare.json").read_text(encoding="utf-8"))
    d = prep["docs"][0]
    assert d["fonts_here"][0]["family"] == "NoSuchFont Zz" and d["fonts_here"][0]["drawn"]
    assert d["elements"]["two--title"]["box"][:2] == [100, 100]   # stage units: the stage was not scaled
    assert d["elements"]["two--logo"]["box"] == [1600, 60, 200, 80]
    svg = (out / "two@pc.svg").read_text(encoding="utf-8")
    assert 'width="1920"' in svg and 'height="1080"' in svg
    # the SVG keeps a wrapper and its only child apart, which the capture makes one layer of
    assert 'id="button:logo"' in svg and 'id="img:mark"' in svg
    assert "First page" not in svg and "Second page" in svg
