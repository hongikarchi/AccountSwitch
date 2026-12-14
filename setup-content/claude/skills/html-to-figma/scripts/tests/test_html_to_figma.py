"""Tests for html_to_figma.py and prepare_page.py. Nothing here calls Figma.

  uv run --no-project --with beautifulsoup4 --with pytest python -X utf8 -B -m pytest -p no:cacheprovider "<skill dir>/scripts/tests"

(-B and -p no:cacheprovider keep bytecode and cache folders out of the skill folder.) Three kinds:
- the page side (media queries, viewport units, inlining) on the example site copied into a temporary folder;
- the offline chain on the saved fixtures of examples/fixtures: prepare -> uploaded -> read-js -> name-js -> verify ->
  record, and the faults verify must catch;
- the two Figma scripts, run by Node against fake-figma.mjs, a stand-in for the plugin API (skipped without Node). Their
  returns must equal the saved fixtures, so the stand-in and the scripts cannot drift from what Figma did.

The fixtures are real: they were read from a Figma page on 2026-12-10, where the example site was captured at three
widths beside one frame drawn by hand (references/formats.md, "The example and its fixtures"). before.json, named.json
and after.json are the returns of read.js and name.js as Figma gave them; canvas.json is the same page's layers, which
the stand-in loads. They are not written again by a test: a new set comes from a new run against Figma.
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
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))

import html_to_figma as H  # noqa: E402
import prepare_page as P  # noqa: E402

SITE = SKILL / "examples" / "site"
FIX = SKILL / "examples" / "fixtures"
NODE = shutil.which("node")
SKETCH = "13:2"   # the frame drawn by hand on the fixtures' page; 13:3 is the text layer inside it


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
        # the role name is what Figma's capture writes into the layer's name: aria-label, and alt on a picture
        assert 'aria-label="h1:title"' in text and 'aria-label="link:nav-home"' in text and 'alt="img:reading-room"' in text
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


def test_prepare_adds_the_capture_script_when_asked_and_gives_the_page_no_layer(site, tmp_path):
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    m["pages"][0]["elements"].append({"id": "home", "role": "page", "name": "home", "node": None, "href": None, "alt": None,
                                      "box": {"pc": [0, 72, 1440, 764], "pad": None, "phone": None}})
    (site / "figma-map.json").write_text(json.dumps(m), encoding="utf-8")
    out = tmp_path / "run"
    code, said = run("prepare", "--map", site / "figma-map.json", "--out", out, "--page", "home", "--widths", "pc", "--capture-script")
    assert code == 0, said
    text = (out / "home@pc.html").read_text(encoding="utf-8")
    assert text.count("<script") == 1 and f'src="{H.CAPTURE_SCRIPT}"' in text
    assert "capture script" not in said
    # the frame carries page:<name> (rules section 2): an element with the role `page` marks no layer
    assert "page:home" not in text and 'aria-label="header:top"' in text
    code, said = run("prepare", "--map", site / "figma-map.json", "--out", out, "--page", "home", "--widths", "pc")
    assert "carry no capture script" in said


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


def test_a_layer_is_found_by_the_role_name_the_capture_wrote():
    assert H.carries("link:more", "link:more") and H.carries("Link - link:more", "link:more")
    assert H.carries("Image (img:plan)", "img:plan")
    assert not H.carries("List - list:hours:margin", "list:hours") and not H.carries("Link - link:more-info", "link:more")
    assert not H.carries("Link - link:more", "link:mor") and not H.carries("xlink:more", "nav:more")
    layers = [L("1", "Heading 1 - h1:title", "FRAME", [0, 0, 600, 100]), L("2", "A title", "TEXT", [0, 0, 300, 100], parent="1", text="A title"),
              L("3", "Link - link:more", "FRAME", [0, 200, 90, 44]), L("4", "More", "TEXT", [12, 208, 60, 28], parent="3", text="More"),
              L("5", "Image (img:plan)", "FRAME", [0, 300, 400, 300], images=["aa"]),
              L("6", "Paragraph - text:two", "FRAME", [0, 700, 600, 60]), L("7", "One", "TEXT", [0, 700, 50, 28], parent="6", text="One"),
              L("8", "Two", "TEXT", [0, 730, 50, 28], parent="6", text="Two"), L("9", "Paragraph - text:none", "FRAME", [0, 800, 600, 60])]
    # a text role is a text layer: the name goes to the one text layer inside the layer that carried it
    assert H.match_layer(el("title", "h1"), [0, 0, 600, 100], None, layers, 4)[:2] == (layers[1], "name (the text layer inside)")
    assert H.match_layer(el("more", "link"), None, None, layers, 4)[:2] == (layers[2], "name")   # no box needed
    assert H.match_layer(el("plan", "img"), [9, 9, 9, 9], None, layers, 4)[:2] == (layers[4], "name")   # the name wins over the box
    assert H.match_layer(el("two", "text"), None, None, layers, 4)[1] == "2 text layers lie in the layer that carries its name"
    assert H.match_layer(el("none", "text"), None, None, layers, 4)[1] == "the layer that carries its name holds no text layer"
    # a second run: the text layer has the name already, and the layer that carried it was made plain
    again = [L("1", "Heading 1", "FRAME", [0, 0, 600, 100]), L("2", "h1:title", "TEXT", [0, 0, 300, 100], parent="1", text="A title")]
    assert H.match_layer(el("title", "h1"), None, None, again, 4)[:2] == (again[1], "name")


def test_names_of_the_capture_that_read_as_roles_are_made_plain():
    layers = [L("1", "Heading 1 - h1:title", "FRAME", [0, 0, 600, 100]), L("2", "h1:title", "TEXT", [0, 0, 300, 100], parent="1"),
              L("3", "List - list:hours:margin", "FRAME", [0, 100, 600, 100]), L("4", "List - list:hours", "FRAME", [0, 110, 600, 80], parent="3"),
              L("5", "Container:margin", "FRAME", [0, 300, 10, 10]), L("6", "text:lead:margin", "FRAME", [0, 400, 10, 10]),
              L("7", "Section - section:other", "FRAME", [0, 500, 10, 10]), L("8", "Body", "FRAME", [0, 0, 600, 900]),
              L("9", "https://example.org/catalog", "TEXT", [0, 600, 200, 20], text="https://example.org/catalog"),
              L("10", "note: bring a card", "TEXT", [0, 630, 200, 20], text="note: bring a card"),
              L("11", "link:kept", "FRAME", [0, 660, 200, 20]), L("12", "Open 10:30", "TEXT", [0, 690, 200, 20], text="Open 10:30")]
    got = {t["id"]: t["name"] for t in H.tidy_jobs("f", layers, ["h1:title", "list:hours", "text:lead"], {"2", "4"})}
    # the layers that got a job (2, 4) keep their role names; a name of an element that was not found (7) is left alone;
    # words that read as a role prefix (9) get a space, words that do not (10, 12) and a frame's own role name (11) stay
    assert got == {"1": "Heading 1", "3": "List margin", "5": "Container margin", "6": "Text margin", "9": "https: //example.org/catalog"}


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
    # Figma refuses a navigation to the frame the layer is in (measured): a link to its own page opens its address
    link, note = H.resolve_link(m, home, "pc", "index.html", new)
    assert link == {"url": "index.html"} and "its own page" in note
    assert H.resolve_link(m, about, "pad", "./about.html#history", new)[0] == {"url": "./about.html#history"}
    about["frames"]["pc"] = "3:3"
    assert H.resolve_link(m, home, "pad", "about.html", {}) == ({"frame": "3:3", "page": "about"}, None)


def test_frames_are_derived_only_beside_a_frame_someone_drew():
    m = H.load_map(SITE / "figma-map.json")
    home = m["pages"][0]
    # the top frame carries the page's role (rules section 2)
    assert H.frame_name(home, "pad", H.is_derived(home, "pad", {})) == "page:home@pad"            # code first: nothing drawn
    home["frames"]["pc"] = "3:1"
    assert H.frame_name(home, "pad", H.is_derived(home, "pad", {})) == "page:home@pad (derived)"  # the PC frame was drawn
    assert H.frame_name(home, "pc", H.is_derived(home, "pc", {})) == "page:home@pc"               # a new build of a width that has a frame
    assert H.is_derived(home, "pad", {"derived": False}) is False


# --- the offline chain on the saved fixtures ------------------------------------------------------------------------
def fixture(name):
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def node(canvas_file, *scripts):
    got = subprocess.run([NODE, str(TESTS / "fake-figma.mjs"), str(canvas_file), *map(str, scripts)],
                         capture_output=True, text=True, encoding="utf-8")
    assert got.returncode == 0, got.stderr
    return json.loads(got.stdout)


def chain(site, out, before=None, after=None):
    """prepare, uploaded x 6, read-js, name-js on the saved read; then verify when `after` is given."""
    assert run("prepare", "--map", site / "figma-map.json", "--out", out)[0] == 0
    for f in fixture("uploads.json")["frames"]:
        assert run("uploaded", "--map", site / "figma-map.json", "--out", out, "--page", f["page"], "--width", f["width"], "--node", f["node"])[0] == 0
    assert run("read-js", "--map", site / "figma-map.json", "--out", out)[0] == 0
    code, said = run("name-js", "--map", site / "figma-map.json", "--out", out, "--read", before or FIX / "before.json")
    assert code == 0, said
    if after:
        return run("verify", "--map", site / "figma-map.json", "--out", out, "--before", before or FIX / "before.json", "--after", after)
    return code, said


def test_the_fixtures_hold_no_file_key():
    for f in FIX.glob("*.json"):
        assert "fileKey" not in f.read_text(encoding="utf-8"), f.name
    assert json.loads((SITE / "figma-map.json").read_text(encoding="utf-8"))["figma"]["fileKey"] == "EXAMPLE-FILE-KEY"


def test_the_chain_runs_offline_and_fills_the_map(site, tmp_path):
    out = tmp_path / "run"
    code, said = chain(site, out, after=FIX / "after.json")
    assert code == 0, said
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    assert [f["name"] for f in plan["frames"]] == ["page:home@pc", "page:home@pad", "page:home@phone",
                                                   "page:about@pc", "page:about@pad", "page:about@phone"]
    assert plan["unmatched"] == [] and len(plan["jobs"]) == 16 + 16 + 15 + 3 * 3   # nav-about is not shown on a phone
    assert not any(j["name"].startswith("page:") for j in plan["jobs"])           # no layer inside a frame is the page
    jobs = {(j["page"], j["width"], j["element"]): j for j in plan["jobs"]}
    ids = {(f["page"], f["width"]): f["id"] for f in plan["frames"]}
    title = jobs[("home", "pc", "title")]
    assert title["name"] == "h1:title" and title["how"] == "name (the text layer inside)" and title["was"] == "A quiet room by the water"
    room = jobs[("home", "pad", "reading-room")]
    assert room["alt"] == "A long table with lamps under three tall windows" and room["how"] == "name" and room["was"] == "Image (img:reading-room)"
    assert jobs[("home", "pad", "nav-about")]["link"] == {"frame": ids[("about", "pad")], "page": "about"}
    assert jobs[("home", "pc", "nav-catalog")]["link"] == {"url": "https://example.org/catalog"}
    assert jobs[("home", "pc", "nav-home")]["link"] == {"url": "index.html"}      # a link to its own page
    assert jobs[("about", "phone", "back")]["link"] == {"frame": ids[("home", "phone")], "page": "home"}
    tidy = {t["was"]: t["name"] for t in plan["tidy"]}
    assert len(plan["tidy"]) == 18 and tidy["Heading 1 - h1:title"] == "Heading 1" and tidy["List - list:hours-list:margin"] == "List margin"
    js = (out / "name.js").read_text(encoding="utf-8")
    assert js.startswith("const C={") and '"name":"h1:title"' in js and '"name":"page:home@pc"' in js and "setReactionsAsync" in js
    result = json.loads((out / "verify" / "result.json").read_text(encoding="utf-8"))
    assert result["ok"] and result["counts"]["fix"] == 0 and len(result["matched"]) == len(plan["jobs"])
    review = (out / "verify" / "review.html").read_text(encoding="utf-8")
    assert "통과" in review and "page:home@phone" in review
    # what the real page showed and verify lists without failing: Figma has no Arial, so words are wider and the
    # menu moved; and the three links to their own page
    assert "page:home@pc: Figma에 없는 글꼴이 있습니다: Arial (글자 층 15개)" in said
    assert "page:home@pc: nav:main: 위치나 크기가 다릅니다" in said and result["counts"] == {"fix": 0, "check": 20, "info": 3}

    code, said = run("record", "--map", site / "figma-map.json", "--out", out)
    assert code == 0 and "6 frames and 19 layer ids written" in said
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    assert m["pages"][0]["frames"] == {"pc": ids[("home", "pc")], "pad": ids[("home", "pad")], "phone": ids[("home", "phone")]}
    assert list(m["pages"][0]["frames"]) == ["pc", "pad", "phone"]   # the map's own key order is kept
    assert all(e["node"] == jobs[("home", "pc", e["id"])]["id"] for e in m["pages"][0]["elements"])
    assert m["pages"][1]["elements"][2]["node"] == jobs[("about", "pc", "back")]["id"]
    assert run("record", "--map", site / "figma-map.json", "--out", out)[1].startswith("nothing to write")


def test_a_null_box_means_not_shown_only_where_the_width_was_measured(site, tmp_path):
    """rules section 8: at a width where an element of the page has a box, one without a box is not shown there; a
    width where none has a box was not measured (a fixed document carries PC boxes only), so every element is looked for."""
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    home = m["pages"][0]
    assert next(e for e in home["elements"] if e["id"] == "nav-about")["box"]["phone"] is None
    for e in home["elements"]:
        e["box"]["pad"] = None
    (site / "figma-map.json").write_text(json.dumps(m), encoding="utf-8")
    out = tmp_path / "run"
    code, said = chain(site, out, after=FIX / "after.json")
    assert code == 0, said
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    count = {w: sum(1 for j in plan["jobs"] if (j["page"], j["width"]) == ("home", w)) for w in ("pc", "pad", "phone")}
    assert count == {"pc": 16, "pad": 16, "phone": 15} and plan["unmatched"] == []
    assert all(j["expect"] is None for j in plan["jobs"] if (j["page"], j["width"]) == ("home", "pad"))


def test_verify_lists_what_does_not_match(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    m = H.load_map(site / "figma-map.json")
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    before, good = fixture("before.json"), fixture("after.json")
    base = [(x["level"], x["what"]) for x in H.check(m, plan, before, good, 2)[0]]
    assert not any(level == "fix" for level, _ in base)
    by = {(j["page"], j["width"], j["element"]): j["id"] for j in plan["jobs"]}

    def faults(change):
        """What a change to the real read adds to the findings."""
        after = copy.deepcopy(good)
        change(after, {x["id"]: x for x in after["layers"]}, {t["id"]: t for t in after["tops"]})
        return [f for f in ((x["level"], x["what"]) for x in H.check(m, plan, before, after, 2)[0]) if f not in base]

    def touched(after, layers, tops):
        tops[SKETCH]["hash"] = "changed"
    assert faults(touched) == [("fix", "원래 있던 층의 안쪽이 바뀌었습니다: sketch by hand")]

    def moved(after, layers, tops):
        tops[SKETCH]["box"][0] = 10
    assert ("fix", "원래 있던 층의 위치나 크기가 바뀌었습니다: sketch by hand") in faults(moved)

    def deleted(after, layers, tops):
        after["tops"] = [t for t in after["tops"] if t["id"] != SKETCH]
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

    def not_plain(after, layers, tops):
        layers[next(t["id"] for t in plan["tidy"] if t["was"] == "Heading 1 - h1:title")]["name"] = "Heading 1 - h1:title"
    assert faults(not_plain) == [("check", "가져오기가 붙인 이름이 그대로 남아 있습니다: Heading 1 - h1:title")]

    def stacked(after, layers, tops):
        fr = next(f for f in after["frames"] if f["name"] == "page:about@pc")
        fr["box"][0] = tops[fr["id"]]["box"][0] = 100
    assert ("fix", "다른 층과 겹쳐 있습니다: sketch by hand") in faults(stacked)

    def wide(after, layers, tops):
        next(f for f in after["frames"] if f["name"] == "page:home@phone")["box"][2] = 1440
    assert ("fix", "화면 폭이 다릅니다") in faults(wide)

    def old_name(after, layers, tops):
        next(f for f in after["frames"] if f["name"] == "page:home@pc")["name"] = "home@pc"
    assert faults(old_name) == [("fix", "화면 이름이 다릅니다")]

    bad = tmp_path / "bad.json"
    after = copy.deepcopy(good)
    unnamed(after, {x["id"]: x for x in after["layers"]}, None)
    bad.write_text(json.dumps(after), encoding="utf-8")
    code, said = run("verify", "--map", site / "figma-map.json", "--out", out, "--before", FIX / "before.json", "--after", bad)
    assert code == 1 and "고칠 것  page:home@pc: h1:title: 이름이 붙지 않았습니다" in said
    assert "고칠 것 1건" in (out / "verify" / "review.html").read_text(encoding="utf-8")
    assert run("record", "--map", site / "figma-map.json", "--out", out)[0] == 1


def test_an_element_with_no_layer_is_reported_not_guessed(site, tmp_path):
    out = tmp_path / "run"
    before = fixture("before.json")
    title = next(x for x in before["layers"] if x.get("text") == "A quiet room by the water")
    before["layers"] = [x for x in before["layers"] if x["id"] != title["id"]]
    join = next(x for x in before["layers"] if x["name"] == "Button - button:join" and x["frame"] == title["frame"])
    before["layers"].append({**join, "id": "32:999"})   # a second layer that carries the button's name
    cut = tmp_path / "before.json"
    cut.write_text(json.dumps(before), encoding="utf-8")
    code, said = chain(site, out, before=cut)
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    assert {(u["element"], u["why"]) for u in plan["unmatched"]} == {
        ("title", "the layer that carries its name holds no text layer"), ("join", "2 layers carry its name")}
    assert "not found: home@pc h1:title" in said and "--pick" in said
    code, said = run("name-js", "--map", site / "figma-map.json", "--out", out, "--read", cut, "--pick", f"home/pc/join={join['id']}")
    assert [u["element"] for u in json.loads((out / "plan.json").read_text(encoding="utf-8"))["unmatched"]] == ["title"]
    code, said = run("verify", "--map", site / "figma-map.json", "--out", out, "--before", cut, "--after", FIX / "after.json")
    assert code == 1 and "h1:title: 층을 찾지 못했습니다" in said


def test_one_layer_for_a_wrapper_and_its_child_goes_to_the_name_it_carries(site, tmp_path):
    """Measured: the capture makes one layer of a wrapper and its only child when their boxes are the same, and the
    layer keeps one of the two names. That element has the layer; the other is reported, with the reason."""
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    hours = next(e for e in m["pages"][0]["elements"] if e["id"] == "hours-list")
    m["pages"][0]["elements"].append({**copy.deepcopy(hours), "id": "hours-wrap", "role": "slot", "name": "hours-wrap"})
    (site / "figma-map.json").write_text(json.dumps(m), encoding="utf-8")
    page = site / "index.html"
    text = page.read_text(encoding="utf-8")
    assert 'id="hours-list"' in text
    page.write_text(text.replace("</body>", '<div id="hours-wrap"></div></body>'), encoding="utf-8")
    out = tmp_path / "run"
    chain(site, out)
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    assert sum(1 for j in plan["jobs"] if j["element"] == "hours-list") == 3
    assert {(u["element"], u["why"]) for u in plan["unmatched"]} == {
        ("hours-wrap", "the layer at its box carries the name of hours-list: the capture made one layer of both")}


def test_a_picture_file_named_otherwise_is_noted(site, tmp_path):
    m = json.loads((site / "figma-map.json").read_text(encoding="utf-8"))
    next(e for e in m["pages"][0]["elements"] if e["id"] == "reading-room")["name"] = "room"
    (site / "figma-map.json").write_text(json.dumps(m), encoding="utf-8")
    out = tmp_path / "run"
    before = json.loads((FIX / "before.json").read_text(encoding="utf-8").replace("img:reading-room", "img:room"))
    (tmp_path / "before.json").write_text(json.dumps(before), encoding="utf-8")
    chain(site, out, before=tmp_path / "before.json")
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    notes = {j["element"]: j.get("file_note") for j in plan["jobs"] if j["width"] == "pc" and j["page"] == "home"}
    assert notes["reading-room"] == "the picture's file is reading-room, the layer is named room (rules F5: one name)"
    assert all(v is None for k, v in notes.items() if k != "reading-room")


def test_a_long_plan_is_split_into_several_scripts():
    plan = {"page": "h2f-test", "frames": [{"id": "1:1", "name": "page:home@pc", "page": "home", "ref": None}],
            "jobs": [{"frame": "1:1", "id": f"2:{i}", "was": "div", "name": f"section:s{i}", "alt": None, "link": None} for i in range(60)],
            "tidy": [{"frame": "1:1", "id": f"3:{i}", "was": "List:margin", "name": "List margin"} for i in range(10)]}
    parts = H.name_scripts(plan, 200, max_chars=len(H.NAMEJS) + 1500)
    # the first part places the frame; the others name only the frame their jobs lie in, so a part's cost is its jobs
    assert len(parts) > 2 and '"name":"page:home@pc"' in parts[0]
    assert all('"name":"page:home@pc"' not in p and '"frames":[]' in p and '"near":["1:1"]' in p for p in parts[1:])
    assert sum(p.count('"was":"div"') for p in parts) == 60 and '"part":2' in parts[1]
    assert sum(p.count('"was":"List:margin"') for p in parts) == 10 and '"was":"List:margin"' not in parts[0]   # the jobs first
    assert len(H.name_scripts(plan, 200)) == 1 and H.SCRIPT_CHARS < 50000 and H.READ_BUDGET < H.RETURN_MAX_BYTES == 64000


# --- the Figma scripts, on the stand-in -----------------------------------------------------------------------------
needs_node = pytest.mark.skipif(not NODE, reason="Node is not installed")


@needs_node
def test_the_scripts_give_what_figma_gave(site, tmp_path):
    """read.js and name.js, run on the stand-in loaded with the real page's layers, return what they returned in Figma.
    The fixtures were read with what is now `read-js --hashes` (a hash over every top-level layer's inside)."""
    out = tmp_path / "run"
    chain(site, out)
    assert run("read-js", "--map", site / "figma-map.json", "--out", out, "--hashes")[0] == 0
    assert node(FIX / "canvas.json", out / "read.js")[0] == fixture("before.json")
    named, after, again, last = node(FIX / "canvas.json", out / "name.js", out / "read.js", out / "name.js", out / "read.js")
    assert named == fixture("named.json")
    assert after == fixture("after.json")
    assert named["errors"] == [] and named["skipped"] == [] and len(named["named"]) == 56 and len(named["tidied"]) == 18
    assert len(named["annotated"]) == 3 and len(named["linked"]) == 3 + 3 + 2 + 3
    frames = {f["name"]: f for f in named["frames"]}
    assert frames["page:home@pc"]["was"] == "Harbor Reading Room" and frames["page:home@pc"]["box"][:2] == [1640, 0]   # beside the sketch, 200 apart
    assert [frames[f"page:{n}"]["box"][0] for n in ("home@pad", "home@phone", "about@pc", "about@pad", "about@phone")] == [3280, 4300, 4890, 6530, 7550]
    assert all(f["moved"] and f["box"][1] == 0 for f in named["frames"])
    # a second run changes nothing: no frame moves, no layer is renamed, annotated, linked or made plain again
    assert not any(f["moved"] for f in again["frames"]) and again["named"] == again["annotated"] == again["linked"] == again["tidied"] == []
    assert len(again["kept"]) == 56 and again["errors"] == again["skipped"] == [] and last == after


@needs_node
def test_frames_on_another_page_are_moved_onto_the_map_page(site, tmp_path):
    """Made up from the real canvas: the three `home` frames lie on a page Figma made for the import."""
    out = tmp_path / "run"
    chain(site, out)
    canvas = fixture("canvas.json")
    home = {f["node"] for f in fixture("uploads.json")["frames"] if f["page"] == "home"}
    kids = canvas["pages"][0]["children"]
    canvas["pages"][0]["children"] = [n for n in kids if n["id"] not in home]
    canvas["pages"].append({"id": "0:9", "name": "html import", "children": [n for n in kids if n["id"] in home]})
    elsewhere = tmp_path / "canvas.json"
    elsewhere.write_text(json.dumps(canvas), encoding="utf-8")
    before, named, after = node(elsewhere, out / "read.js", out / "name.js", out / "read.js")
    assert {f["page"] for f in before["frames"]} == {"h2f-test", "html import"}
    assert [f["from"] for f in named["frames"]] == ["html import"] * 3 + ["h2f-test"] * 3
    assert [f["box"] for f in named["frames"]] == [f["box"] for f in fixture("named.json")["frames"]]
    assert {f["page"] for f in after["frames"]} == {"h2f-test"} and all(f["top"] for f in after["frames"])
    assert [t["id"] for t in after["tops"]][0] == SKETCH and len(after["tops"]) == 7


@needs_node
def test_a_large_read_comes_in_parts(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    m = H.load_map(site / "figma-map.json")
    up = H.load_uploads(out)
    parts, start = [], 0
    while start is not None:
        f = tmp_path / f"read{start}.js"
        f.write_text(H.read_js(m, up, start, budget=6000, hashes=True), encoding="utf-8")
        got = node(FIX / "canvas.json", f)[0]
        assert len(json.dumps(got, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) <= 6000
        p = tmp_path / f"part{start}.json"
        p.write_text(json.dumps(got), encoding="utf-8")
        parts.append(p)
        start = got["next"]
    assert len(parts) > 2
    whole = fixture("before.json")
    merged = H.load_read(parts)
    assert merged["layers"] == whole["layers"] and merged["tops"] == whole["tops"]
    code, said = run("name-js", "--map", site / "figma-map.json", "--out", out, "--read", parts[0])
    assert code == 1 and "read-js --from" in said


@needs_node
def test_name_js_leaves_what_it_cannot_settle(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    canvas = fixture("canvas.json")
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    by = {(j["page"], j["width"], j["element"]): j["id"] for j in plan["jobs"]}
    frame = plan["frames"][0]["id"]

    def find(n, i):
        if n.get("id") == i:
            return n
        return next((hit for c in n.get("children", []) if (hit := find(c, i))), None)
    root = {"children": canvas["pages"]}
    find(root, by[("home", "pc", "title")])["name"] = "renamed by a person"
    find(root, by[("home", "pc", "reading-room")])["annotations"] = [{"label": "a person's note"}]
    find(root, by[("home", "pc", "nav-catalog")])["reactions"] = [{"trigger": {"type": "ON_CLICK"}, "actions": [{"type": "URL", "url": "https://example.org/other"}]}]
    find(root, by[("home", "pc", "join")])["noAnnotations"] = True   # a kind of layer that takes no annotation
    plain = next(t for t in plan["tidy"] if t["was"] == "Heading 2 - h2:hours-title" and t["frame"] == frame)
    find(root, plain["id"])["name"] = "My heading"
    plan["jobs"].append({"frame": frame, "id": "13:3", "was": "note", "name": "text:note", "alt": None, "link": None})
    plan["jobs"].append({"frame": frame, "id": by[("home", "pc", "join")], "was": "button:join", "name": "button:join", "alt": "x", "link": None})
    # Figma refuses a navigation to the frame the layer is in (measured), and the stand-in does too
    plan["jobs"].append({"frame": frame, "id": by[("home", "pc", "weekdays")], "was": "item:weekdays", "name": "item:weekdays", "alt": None,
                         "link": {"frame": frame, "page": "home"}})
    changed = tmp_path / "canvas.json"
    changed.write_text(json.dumps(canvas), encoding="utf-8")
    js = tmp_path / "name.js"
    js.write_text(H.name_scripts(plan, 200)[0], encoding="utf-8")
    named = node(changed, js)[0]
    why = {(s[1], s[2].split(":")[0]) for s in named["skipped"]}
    assert why == {("h1:title", "renamed since the read"), ("img:reading-room", "another annotation is on it, kept"),
                   ("link:nav-catalog", "another prototype link is on it, kept"), ("text:note", "layer is outside its frame"),
                   ("Heading 2", "renamed since the read")}
    assert [e[1] for e in named["errors"]] == ["button:join", "item:weekdays"]
    assert named["errors"][0][2] == "this kind of layer (FRAME) takes no annotation"
    assert named["errors"][1][2].startswith("link: ") and "a different top-level frame" in named["errors"][1][2]


if __name__ == "__main__":
    sys.exit(pytest.main(["-p", "no:cacheprovider", str(TESTS)]))
