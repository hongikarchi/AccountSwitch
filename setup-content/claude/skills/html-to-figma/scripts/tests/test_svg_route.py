"""Tests for the SVG route (svg_page.py; html_to_figma.py prepare --svg, upload, text-js) and for frames named by the
project (figma.frameName, frameNames, a width left out). Nothing here calls Figma: the upload goes to a stand-in
server on this PC. Run as test_html_to_figma.py says.

What Figma did with these SVG files was measured on 2026-12-14 (references/figma-tools.md, "The SVG route"); the
layout below is made by hand in the shape svg_page.LAYOUT returns, so the writer is tested without a browser. One test
renders the example site in a browser and is skipped where Playwright or a browser is missing.
"""
import base64
import contextlib
import http.server
import io
import json
import pathlib
import re
import shutil
import sys
import threading
import xml.etree.ElementTree as ET

import pytest

TESTS = pathlib.Path(__file__).resolve().parent
SKILL = TESTS.parents[1]
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))

import html_to_figma as H  # noqa: E402
import svg_page as S  # noqa: E402

SITE = SKILL / "examples" / "site"
NS = "{http://www.w3.org/2000/svg}"


def run(*args):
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


@pytest.fixture
def site(tmp_path):
    shutil.copytree(SITE, tmp_path / "site")
    return tmp_path / "site"


STYLE = {"families": ["Pretendard", "sans-serif"], "weight": 600, "italic": False, "size": 16, "color": [17, 17, 17, 1],
         "deco": None, "ls": 0.5, "transform": "none"}
DRAWING = "data:image/svg+xml;base64," + base64.b64encode(
    b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>').decode()


def layout():
    """A small page in the shape LAYOUT returns: a card (a map element) holding a heading of two lines with a bold
    run, a picture drawn in SVG, a photo with round corners, and a plain line of text outside any map element."""
    bold = dict(STYLE, weight=700)
    return {
        "width": 390, "height": 300, "background": [255, 255, 255, 1], "notes": [],
        "styles": [STYLE, bold],
        "tree": [
            {"k": "g", "id": "section:card", "opacity": None, "box": [16, 16, 358, 200], "kids": [
                {"k": "rect", "box": [16, 16, 358, 200], "fill": [240, 240, 240, 1], "r": 8, "stroke": [0, 0, 0, 1], "sw": 2},
                {"k": "text", "block": 1, "box": [32, 32, 326, 48], "align": "LEFT", "lh": 24, "lines": [
                    {"x": 32, "top": 32, "base": 50, "w": 300, "h": 24, "join": None, "runs": [["A long ", 0], ["title", 1]]},
                    {"x": 32, "top": 56, "base": 74, "w": 80, "h": 24, "join": " ", "runs": [["here", 1]]}]},
                {"k": "image", "id": "img:plan", "box": [32, 100, 40, 20], "href": DRAWING, "fit": "meet", "r": 0},
                {"k": "image", "id": "img:photo", "box": [100, 100, 60, 60], "href": "data:image/png;base64,AAAA", "fit": "slice", "r": 12},
            ]},
            {"k": "text", "block": 2, "box": [16, 240, 358, 24], "align": "CENTER", "lh": None, "lines": [
                {"x": 150, "top": 240, "base": 258, "w": 90, "h": 24, "join": None, "runs": [["Fine & <print>", 0]]}]},
        ],
    }


def test_the_svg_carries_role_names_areas_and_text_blocks():
    svg, rep = S.svg_document(layout())
    root = ET.fromstring(svg)   # well-formed, with the JSON of each block inside an attribute
    ids = [e.get("id") for e in root.iter() if e.get("id")]
    assert "section:card" in ids and "img:plan" in ids and "img:photo" in ids
    # the map element's group starts with an almost clear rectangle at its box: Figma drops a shape that paints nothing
    card = next(e for e in root.iter(NS + "g") if e.get("id") == "section:card")
    area = list(card)[0]
    assert area.tag == NS + "rect" and area.get("id") == "area-1" and area.get("fill-opacity") == str(S.AREA_OPACITY)
    assert (area.get("x"), area.get("width")) == ("16", "358")
    # a border is drawn inside the box, as CSS draws it
    border = list(card)[1]
    assert (border.get("x"), border.get("width"), border.get("stroke-width"), border.get("rx")) == ("17", "356", "2", "7")
    # text comes after the shapes of its group, one <text> per line, each block in a `tb {...}` group
    tags = [c.tag.replace(NS, "") for c in card]
    assert tags[-1] == "g" and tags.index("g") > tags.index("rect")
    tb = [e for e in root.iter(NS + "g") if (e.get("id") or "").startswith("tb ")]
    assert len(tb) == 2 and len(list(tb[0])) == 2
    b = json.loads(tb[0].get("id")[3:])
    assert b["text"] == "A long title here" and b["lines"] == 2 and b["box"] == [32, 32, 326, 48] and b["lh"] == 24
    # the space between the lines takes the style before it, so the bold run is one run
    assert b["runs"] == [[0, 7, 0], [7, 17, 1]]
    assert b["st"][0]["families"] == ["Pretendard", "Inter"] and b["st"][0]["styles"][:3] == ["Semi Bold", "SemiBold", "Bold"]
    assert b["st"][1]["styles"][0] == "Bold" and b["st"][0]["ls"] == 0.5
    assert json.loads(tb[1].get("id")[3:])["text"] == "Fine & <print>"
    assert "Fine &amp; &lt;print&gt;" in svg
    # a drawing goes in as a nested <svg> (Figma drops an <image> holding SVG), carrying the role name
    nested = next(e for e in root.iter(NS + "svg") if e.get("id") == "img:plan")
    assert (nested.get("x"), nested.get("width"), nested.get("viewBox")) == ("32", "40", "0 0 40 20")
    # a photo carries its role name itself (Figma takes no annotation on a group); its corners go by the background
    photo = next(e for e in root.iter(NS + "image") if e.get("id") == "img:photo")
    assert photo.get("clip-path") is None and photo.get("preserveAspectRatio") == "xMidYMid slice"
    bg = next(e for e in root.iter(NS + "rect") if (e.get("id") or "").startswith("background"))
    assert json.loads(bg.get("id")[len("background "):]) == {"radii": {"img:photo": 12}}
    assert rep["groups"] == 3 and rep["areas"] == 1 and rep["texts"] == 2 and rep["lines"] == 3 and rep["images"] == 2
    assert rep["families"] == {"Pretendard": 3}


def test_a_picture_without_a_role_is_clipped_and_an_svg_picture_is_unpacked():
    lay = layout()
    lay["tree"][0]["kids"][3]["id"] = None
    svg, _ = S.svg_document(lay)
    assert 'clip-path="url(#clip-1)"' in svg and "<clipPath id=\"clip-1\">" in svg and "background {" not in svg
    assert S.svg_markup("data:image/png;base64,AAAA") is None
    assert S.svg_markup("data:image/svg+xml,%3Csvg%20width%3D%222%22%20height%3D%223%22%3E%3C%2Fsvg%3E") == \
        '<svg viewBox="0 0 2 3"></svg>'


def test_fonts_are_named_as_figma_names_them():
    assert S.style_names(400, False) == ["Regular", "Medium", "Light"]
    assert S.style_names(400, True) == ["Italic", "Regular Italic", "Medium Italic", "Light Italic"]
    assert S.style_names(650, False) == ["Semi Bold", "SemiBold", "Bold", "Extra Bold", "ExtraBold"]   # the nearest weight
    # 600 asks for Semi Bold first, in both spellings, so Inter (Figma's has `Semi Bold`) is drawn at 600, not Bold
    assert S.style_names(600, False)[:3] == ["Semi Bold", "SemiBold", "Bold"]
    assert S.style_names(800, True) == ["Extra Bold Italic", "ExtraBold Italic", "Black Italic", "Bold Italic"]
    # a family without the weight falls back as a browser does, in the same family before the next one: Figma's Noto
    # Sans KR has Medium and Bold but no Semi Bold (measured), and the next family (Inter) has no Korean letters
    assert S.weight_order(600)[:2] == [600, 700] and S.weight_order(300)[:2] == [300, 200] and S.weight_order(400)[:3] == [400, 500, 300]
    assert S.figma_styles([dict(STYLE, families=["system-ui", "Inter"])])[0]["families"] == ["Inter"]
    assert S.first_family(["monospace"]) == "Roboto Mono" and S.first_family([]) == "Inter"


# --- frames named by the project (issue 11) ---------------------------------------------------------------------------
def test_frames_take_the_project_names_and_widths(site, tmp_path):
    mp = site / "figma-map.json"
    m = json.loads(mp.read_text(encoding="utf-8"))
    m["figma"]["frameName"] = "Harbor / {page} / {px} / Default"
    m["widths"]["pad"] = None
    m["pages"][1]["frameNames"] = {"pc": "Harbor / About us / Wide"}
    mp.write_text(json.dumps(m), encoding="utf-8")
    mm = H.load_map(mp)
    home, about = mm["pages"]
    assert H.frame_name(home, "pc", False, mm) == "Harbor / home / 1440 / Default"
    assert H.frame_name(home, "phone", True, mm) == "Harbor / home / 390 / Default (derived)"
    assert H.frame_name(about, "pc", False, mm) == "Harbor / About us / Wide"
    assert H.frame_name(home, "pc", False) == "page:home@pc"   # no map: the rule's own name
    out = tmp_path / "run"
    code, said = run("prepare", "--map", mp, "--out", out)
    assert code == 0, said
    assert sorted(p.name for p in out.glob("*.html")) == ["about@pc.html", "about@phone.html", "home@pc.html", "home@phone.html"]
    code, said = run("prepare", "--map", mp, "--out", out, "--widths", "pad")
    assert code == 1 and "leave out" in said
    m["figma"]["frameName"] = "{app} / {page}"
    mp.write_text(json.dumps(m), encoding="utf-8")
    code, said = run("prepare", "--map", mp, "--out", out)
    assert code == 1 and "figma.frameName" in said and "fields are page, px, width" in said


# --- upload (stand-in server) ---------------------------------------------------------------------------------------
class Figma(http.server.BaseHTTPRequestHandler):
    """Answers as upload_assets' addresses did on 2026-12-14: {success, imageHash, placedOnNodeId}."""
    got = []
    next_id = [100]

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        name = re.search(rb'filename="([^"]+)"', body).group(1).decode()
        Figma.got.append({"path": self.path, "type": self.headers["Content-Type"], "name": name,
                          "svg": b"image/svg+xml" in body and b"<svg" in body})
        if "fail" in self.path:
            self.send_response(410)
            self.end_headers()
            self.wfile.write(b"expired")
            return
        Figma.next_id[0] += 1
        answer = {"success": True, "imageHash": "x", "sizeBytes": len(body), "contentType": "image/svg+xml",
                  "placedOnNodeId": f"9:{Figma.next_id[0]}"}
        data = json.dumps(answer).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


@pytest.fixture
def figma():
    Figma.got = []
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Figma)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def fake_svg_run(site, out):
    """A run folder as prepare --svg leaves it, without a browser: two SVG files in prepare.json."""
    out.mkdir(parents=True)
    docs = []
    for page in ("home", "about"):
        svg, rep = S.svg_document(layout())
        (out / f"{page}@pc.svg").write_text(svg, encoding="utf-8")
        docs.append({"page": page, "width": "pc", "px": 1440, "file": f"{page}@pc.html",
                     "svg": {"file": f"{page}@pc.svg", "bytes": len(svg), **rep}})
    (out / "prepare.json").write_text(json.dumps({"version": 1, "docs": docs}), encoding="utf-8")


def test_upload_posts_each_svg_and_records_its_frame(site, tmp_path, figma):
    out = tmp_path / "run"
    fake_svg_run(site, out)
    urls = tmp_path / "urls.json"
    # the answer of upload_assets, saved as it came; one address only: one file stays
    urls.write_text(json.dumps({"uploads": [{"submitUrl": f"{figma}/mcp/upload/a1/submit?scaleMode=FILL&currentPageId=3%3A2"}]}))
    code, said = run("upload", "--map", site / "figma-map.json", "--out", out, "--urls", urls)
    assert code == 1 and "1 files are not uploaded" in said and "count 1" in said
    assert Figma.got[0]["name"] == "home@pc.svg" and Figma.got[0]["type"].startswith("multipart/form-data") and Figma.got[0]["svg"]
    up = json.loads((out / "uploads.json").read_text(encoding="utf-8"))
    assert up["frames"] == [{"page": "home", "width": "pc", "node": "9:101", "derived": None, "via": "svg"}]
    # the next answer: the file left goes, the one in stays
    urls.write_text(f"{figma}/mcp/upload/a2/submit\n{figma}/mcp/upload/a3/submit\n")
    code, said = run("upload", "--map", site / "figma-map.json", "--out", out, "--urls", urls)
    assert code == 0, said
    assert [g["name"] for g in Figma.got] == ["home@pc.svg", "about@pc.svg"] and "1 addresses were not needed" in said
    up = json.loads((out / "uploads.json").read_text(encoding="utf-8"))
    assert [(f["page"], f["node"]) for f in up["frames"]] == [("home", "9:101"), ("about", "9:102")]
    code, said = run("upload", "--map", site / "figma-map.json", "--out", out, "--urls", urls)
    assert code == 0 and "every SVG file of the run is uploaded" in said
    # text.js holds the frame ids only, so its size does not grow with the pages
    code, said = run("text-js", "--map", site / "figma-map.json", "--out", out)
    assert code == 0, said
    js = (out / "text.js").read_text(encoding="utf-8")
    assert js.startswith('const C={"part":1,"frames":["9:101","9:102"]};') and len(js) < 5000
    code, said = run("text-js", "--map", site / "figma-map.json", "--out", out, "--per-call", "1")
    assert sorted(p.name for p in out.glob("text*.js")) == ["text.1.js", "text.2.js"]


def test_upload_goes_only_to_figma_and_keeps_going_after_a_refusal(site, tmp_path, figma):
    out = tmp_path / "run"
    fake_svg_run(site, out)
    urls = tmp_path / "urls.txt"
    urls.write_text("https://elsewhere.example/upload/x/submit\n")
    code, said = run("upload", "--map", site / "figma-map.json", "--out", out, "--urls", urls)
    assert code == 1 and "not a Figma upload address" in said and not Figma.got
    urls.write_text(f"{figma}/mcp/upload/fail/submit\n{figma}/mcp/upload/b/submit\n")
    code, said = run("upload", "--map", site / "figma-map.json", "--out", out, "--urls", urls)
    assert code == 1 and "home@pc.svg: not uploaded: HTTP 410" in said and "1 files are not uploaded" in said
    assert [f["page"] for f in json.loads((out / "uploads.json").read_text(encoding="utf-8"))["frames"]] == ["about"]


def test_text_js_needs_frames_uploaded_as_svg(site, tmp_path):
    code, said = run("text-js", "--map", site / "figma-map.json", "--out", tmp_path / "run")
    assert code == 1 and "run `upload` first" in said


# --- in a browser -----------------------------------------------------------------------------------------------------
def browser_ready():
    try:
        import playwright.sync_api  # noqa: F401
    except ImportError:
        return False
    try:
        with H.pp.browser():
            return True
    except (Exception, SystemExit):
        return False


@pytest.mark.skipif(not browser_ready(), reason="Playwright or a browser is missing")
def test_prepare_svg_renders_the_example_site(site, tmp_path):
    out = tmp_path / "run"
    code, said = run("prepare", "--map", site / "figma-map.json", "--out", out, "--svg", "--widths", "phone,pc")
    assert code == 0, said
    m = H.load_map(site / "figma-map.json")
    for pg in m["pages"]:
        for w in ("phone", "pc"):
            root = ET.fromstring((out / f"{pg['name']}@{w}.svg").read_text(encoding="utf-8"))
            ids = {e.get("id") for e in root.iter() if e.get("id")}
            shown = [e for e in H.role_elements(pg) if e["box"][w] is not None]
            assert {f"{e['role']}:{e['name']}" for e in shown} <= ids, (pg["name"], w)
            assert root.get("width") == str(m["widths"][w])
            blocks = [json.loads(i[3:]) for i in ids if i.startswith("tb ")]
            assert blocks and all(b["text"].strip() and b["runs"] for b in blocks)
    home = [json.loads(i[3:]) for i in (e.get("id") for e in ET.fromstring(
        (out / "home@phone.svg").read_text(encoding="utf-8")).iter()) if i and i.startswith("tb ")]
    title = next(b for b in home if b["text"] == "A quiet room by the water")
    assert title["lines"] == 2   # wrapped on a phone: two lines in the SVG, one text layer after text.js
    docs = json.loads((out / "prepare.json").read_text(encoding="utf-8"))["docs"]
    assert all(d["svg"]["file"] == f"{d['page']}@{d['width']}.svg" for d in docs)
