"""Tests for fth_check.py: a clean screen and a clean deck must pass at the three widths, every planted fault must be
caught by the rule that names it, an accepted exception must stop blocking, and `measure` must fill a screen's boxes.

Runs as a plain script or under pytest:
  uv run --no-project --with pyyaml --with pillow --with jsonschema --with playwright --with pytest python -X utf8 -B \
      -m pytest -p no:cacheprovider "<skill dir>/scripts/tests/test_check.py" -q
Each test builds a tiny site (HTML, pictures and a figma-map.json) in a temporary folder and reads the run's
result.json; nothing is written into the skill folder and no request leaves the PC (`offline=True`).
The tests need a browser Playwright can start (Chrome, Edge or its own Chromium); without one they are skipped.
"""
import atexit
import json
import pathlib
import re
import sys
import tempfile

sys.dont_write_bytecode = True
TESTS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent))
import fth_common as C  # noqa: E402
import fth_check as K  # noqa: E402

_B = {}


def _skip(why):
    try:
        import pytest
    except ImportError:
        raise SystemExit(f"skip: {why}")
    pytest.skip(why)


def _close():
    for key, end in (("b", "close"), ("p", "stop")):
        try:
            getattr(_B[key], end)()
        except Exception:
            pass


def _browser():
    """One browser for the whole file: starting one per test would take longer than the tests themselves."""
    if "b" not in _B:
        _B["b"] = None
        try:
            from playwright.sync_api import sync_playwright
            _B["p"] = sync_playwright().start()
            _B["b"] = K.launch(_B["p"])
            atexit.register(_close)
        except (Exception, SystemExit) as e:
            _B["why"] = (str(e).splitlines() or ["?"])[0]
    if _B["b"] is None:
        _skip(f"no browser to run the check in: {_B.get('why')}")
    return _B["b"]


# --- a tiny site -----------------------------------------------------------------------------------------------------
PAGE = ('<!doctype html><html lang="ko"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1"><title>acme</title>'
        '<style>body{margin:0;font:16px/1.6 sans-serif;color:#111;background:#fff}main{padding:16px}'
        '.go{display:inline-block;min-width:44px;min-height:44px;line-height:44px;padding:0 12px;margin:0 12px 12px 0;'
        'background:#eee;color:#111;border:0;font:inherit;text-decoration:none}@css</style></head><body>@body</body></html>')
SVG = ('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">'
       '<rect width="320" height="200" fill="#9ab"/></svg>')
ABOUT = '<main id="about"><h1>소개</h1><p>소개하는 쪽입니다.</p></main>'
HOME = ('<main id="home"><h1 id="title">Acme</h1><p id="lead">본문 글자입니다.</p>'
        '<p><a id="to-about" class="go" href="about.html">소개</a>'
        '<a id="to-ext" class="go" href="https://acme.example/contact">문의</a>'
        '<a id="to-mail" class="go" href="mailto:hello.acme.example">메일</a></p>'
        '<img id="plan" src="media/site-plan.svg" alt="배치도" width="320" height="200">'
        '<p><button id="more" class="go" type="button">더 보기</button></p></main>')
DECK = ('<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>acme deck</title><style>'
        'html,body{margin:0;height:100%;overflow:hidden;background:#222}main.fth-page{position:fixed;inset:0}'
        '.fth-stage{position:absolute;left:0;top:0;width:1600px;height:900px;transform-origin:0 0;background:#fff;'
        'overflow:hidden}.fth-stage>*{position:absolute;margin:0}'
        '.t{left:100px;top:100px;width:800px;height:80px;font:64px/80px sans-serif}'
        '.n{left:1300px;top:780px;width:200px;height:60px;font:24px/60px sans-serif;background:#111;color:#fff;'
        'text-align:center;text-decoration:none}</style></head><body>'
        '<main class="fth-page" id="cover" data-page="cover"><div class="fth-stage">'
        '<h1 class="t" id="cover--title" data-name="title" data-node-id="1:2">Acme</h1>'
        '<a class="n" id="cover--next" data-name="next" data-node-id="1:2" href="#plan">다음</a></div></main>'
        '<main class="fth-page" id="plan" data-page="plan" hidden><div class="fth-stage">'
        '<h1 class="t" id="plan--title" data-name="title" data-node-id="1:2">배치도</h1>'
        '<a class="n" id="plan--back" data-name="back" data-node-id="1:2" href="#cover">처음</a></div></main>'
        '<script>function fit(){for(const s of document.querySelectorAll(".fth-stage")){'
        'const k=Math.min(innerWidth/1600,innerHeight/900);s.style.transform="translate("+(innerWidth-1600*k)/2+"px,"'
        '+(innerHeight-900*k)/2+"px) scale("+k+")";}}'
        'function route(){const id=location.hash.slice(1)||"cover";'
        'for(const m of document.querySelectorAll("main.fth-page"))m.hidden=m.id!==id;}'
        'addEventListener("resize",fit);addEventListener("hashchange",route);fit();route();</script></body></html>')


def screen(body, css=""):
    """A screen page; every element with an id carries the node id the tests' map entries name (`el`)."""
    body = re.sub(r' id="', ' data-node-id="1:2" id="', body)
    return PAGE.replace("@css", css).replace("@body", body)


def el(id, role, href=None, alt=None, pc=None, node="1:2"):
    return {"id": id, "role": role, "name": id.split("--")[-1], "node": node, "href": href, "alt": alt,
            "box": {"pc": pc, "pad": None, "phone": None}}


def entry(name, kind, html, elements=(), anchor=None):
    pg = {"name": name, "kind": kind, "html": html, "frames": {"pc": "1:1", "pad": None, "phone": None},
          "elements": list(elements)}
    if anchor:
        pg["anchor"], pg["size"] = anchor, [1600, 900]
    return pg


def home_entry(*more):
    return entry("home", "screen", "index.html", more)


def deck_entries(next_href="#plan", title_x=100, more=(), next_box=(1300, 780, 200, 60)):
    cover = [el("cover--title", "h1", pc=[title_x, 100, 800, 80]),
             el("cover--next", "link", href=next_href, pc=list(next_box))] + list(more)
    plan = [el("plan--title", "h1", pc=[100, 100, 800, 80]),
            el("plan--back", "link", href="#cover", pc=[1300, 780, 200, 60])]
    return [entry("cover", "document", "index.html", cover, "cover"), entry("plan", "document", "index.html", plan, "plan")]


def build(t, files, entries, **over):
    """Write the site into t/site with its map; returns (the config, the site folder)."""
    from PIL import Image
    site = t / "site"
    files = dict({"about.html": screen(ABOUT), "media/site-plan.svg": SVG}, **files)
    for name, text in files.items():
        f = site / name
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text, encoding="utf-8")
    Image.new("RGB", (40, 40), (120, 140, 160)).save(site / "media" / "unnamed-12-3.png")
    cfg = C.load_config(None, **over)
    C.write_map(site / "figma-map.json", cfg, entries)
    return cfg, site


def run(t, files, entries, widths=None, pages=None, **over):
    """Build the site, check it, and return (the check's answer, result.json's findings by row label)."""
    cfg, site = build(t, files, entries, **over)
    got = K.check(cfg, site, t / "report", pages=pages, widths=widths, offline=True, browser=_browser())
    rows = json.loads((got["run"] / "result.json").read_text(encoding="utf-8"))["rows"]
    return got, {r["label"]: r["items"] for r in rows}


def hits(rows, label, rule, level=None):
    return [it for it in rows[label] if it["rule"] == rule and (level is None or it["level"] == level)]


def loud(rows, label):
    return [(it["rule"], it["level"], it["what"], it["detail"]) for it in rows[label] if it["level"] != "info"]


# --- clean pages pass -------------------------------------------------------------------------------------------------
def test_clean_screen_passes_at_three_widths():
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        entries = [home_entry(el("title", "h1"), el("to-about", "link", href="about.html"),
                              el("to-ext", "link", href="https://acme.example/contact"),
                              el("plan", "img", alt="배치도"), el("more", "button"))]
        got, rows = run(t, {"index.html": screen(HOME)}, entries)
        assert list(rows) == ["home · 390px", "home · 820px", "home · 1440px"], list(rows)
        for label in rows:
            assert not loud(rows, label), (label, loud(rows, label))
        assert got["error"] == 0 and got["warn"] == 0, got
        assert len(hits(rows, "home · 1440px", "P5", "info")) == 1 and not hits(rows, "home · 390px", "P5")
        assert any("메일" in it["what"] for it in hits(rows, "home · 390px", "P11", "info"))   # not pressed, and said so
        rd = got["run"]
        assert (rd / "summary.md").exists() and all((rd / f"shot_home_{w}.png").exists() for w in (390, 820, 1440))
        review = (rd / "review.html").read_text(encoding="utf-8")
        assert "세 폭으로 본 화면" in review and "shot_home_820.png" in review and "만든 뒤 검사 · site" in review


def test_clean_deck_passes_and_its_links_arrive():
    with tempfile.TemporaryDirectory() as t:
        got, rows = run(pathlib.Path(t), {"index.html": DECK}, deck_entries())
        assert len(rows) == 6 and list(rows)[:2] == ["cover · 390px", "cover · 820px"], list(rows)
        for label in rows:
            assert not loud(rows, label), (label, loud(rows, label))
        for name in ("cover", "plan"):   # 48 x 14 px links and 6 px text on a phone: the document path only says so
            assert len(hits(rows, f"{name} · 390px", "P8", "info")) == 1
            assert not hits(rows, f"{name} · 820px", "P8") and not hits(rows, f"{name} · 390px", "P9")


def test_p11_a_point_at_a_link_s_edge_is_not_empty_space():
    """A stage scaled to the window puts boxes on fractions of a px. At 820 px this link's box starts at x 51.25 and
    the grid samples x 51: the point is outside the box by a quarter px, yet a real click there presses the link."""
    with tempfile.TemporaryDirectory() as t:
        deck = DECK.replace("left:1300px;top:780px;width:200px", "left:100px;top:600px;width:260px")
        assert deck != DECK
        got, rows = run(pathlib.Path(t), {"index.html": deck}, deck_entries(next_box=(100, 600, 260, 60)), widths=[820])
        for label in rows:
            assert not loud(rows, label), (label, loud(rows, label))


def test_p11_a_padded_link_is_one_click_area_and_a_fragment_is_kept():
    """The phone layout grows a link by padding with no fill of its own: the padding is the link's box, not empty
    space. And a link to a place inside another file arrives although the request carries no fragment."""
    with tempfile.TemporaryDirectory() as t:
        body = HOME + ('<p><a id="pad" href="about.html#about" style="display:inline-block;padding:60px 100px;'
                       'color:#111">소개의 첫머리</a></p>')
        got, rows = run(pathlib.Path(t), {"index.html": screen(body)},
                        [home_entry(el("pad", "link", href="about.html#about"))], widths=[390, 1440])
        for label in rows:
            assert not loud(rows, label), (label, loud(rows, label))


def test_p11_map_href_differs_from_where_the_click_lands():
    with tempfile.TemporaryDirectory() as t:   # the same deck; only the map says the link goes elsewhere
        got, rows = run(pathlib.Path(t), {"index.html": DECK}, deck_entries(next_href="#cover"), widths=[1440],
                        pages=["cover"])
        found = hits(rows, "cover · 1440px", "P11", "error")
        assert len(found) == 1 and found[0]["layer"] == "cover--next", loud(rows, "cover · 1440px")
        assert "index.html#plan" in found[0]["detail"] and "index.html#cover" in found[0]["detail"], found[0]["detail"]
        assert found[0]["crop"] and (got["run"] / found[0]["crop"]).exists()
        assert list(rows) == ["cover · 1440px"] and got["error"] == 1


# --- planted faults ---------------------------------------------------------------------------------------------------
def test_p1_and_p11_visible_link_over_the_whole_page():
    with tempfile.TemporaryDirectory() as t:
        body = HOME + '<a id="all" href="about.html" style="position:fixed;inset:0;background:#fe8">전체 링크</a>'
        got, rows = run(pathlib.Path(t), {"index.html": screen(body)}, [home_entry()], widths=[1440])
        label = "home · 1440px"
        assert [it["layer"] for it in hits(rows, label, "P1", "error")] == ["all"], loud(rows, label)
        assert any("빈 곳이 없습니다" in it["what"] for it in hits(rows, label, "P11", "error")), loud(rows, label)


def test_p1_and_p11_invisible_link_over_the_whole_page():
    with tempfile.TemporaryDirectory() as t:
        body = ABOUT + '<a id="ghost" href="about.html" style="position:absolute;inset:0"></a>'
        got, rows = run(pathlib.Path(t), {"index.html": screen(body)}, [home_entry()], widths=[390, 1440])
        for label in rows:
            assert [it["layer"] for it in hits(rows, label, "P1", "error")] == ["ghost"], loud(rows, label)
            empty = [it for it in hits(rows, label, "P11", "error") if "빈 곳을 눌렀는데" in it["what"]]
            assert len(empty) == 1 and empty[0]["layer"] == "ghost" and "about.html" in empty[0]["detail"], loud(rows, label)


def test_p1_exception_becomes_info():
    with tempfile.TemporaryDirectory() as t:
        body = HOME + '<a id="all" href="about.html" style="position:fixed;inset:0;background:#fe8">전체 링크</a>'
        got, rows = run(pathlib.Path(t), {"index.html": screen(body)}, [home_entry()], widths=[1440],
                        exceptions=[{"rule": "P1", "page": "home", "reason": "acme asked for one big link"}])
        p1 = hits(rows, "home · 1440px", "P1")
        assert [it["level"] for it in p1] == ["info"] and p1[0]["what"].startswith("예외로 둠"), p1
        assert "acme asked" in p1[0]["detail"] and hits(rows, "home · 1440px", "P11", "error")   # P11 was not excepted


def test_static_faults_p2_p3_p4_p7_p10_p12():
    with tempfile.TemporaryDirectory() as t:
        body = ('<main id="home">'
                '<p><a id="outer" class="go" href="about.html">바깥 링크 <button id="inner" type="button">안쪽</button></a></p>'
                '<p><a href="about.html">먼저 적은 링크 <a href="about.html?b">그 안에 적은 링크</a></a></p>'
                '<img id="pic-a" src="media/unnamed-12-3.png" width="40" height="40">'
                '<img id="pic-b" src="media/site-plan.svg" alt="" width="40" height="40">'
                '<img id="pic-c" src="media/site-plan.svg" alt="" role="presentation" width="40" height="40">'
                '<img id="pic-d" src="media/site-plan.svg" alt="" width="40" height="40">'
                '<svg id="draw" role="img" width="40" height="40"><rect width="40" height="40"/></svg>'
                '<div id="twice">하나</div><div id="twice">둘</div>'
                '<p id="cut" style="width:120px;white-space:nowrap;overflow:hidden">끝까지 보이지 않는 아주 긴 글자입니다</p>'
                '<div class="menu">메뉴<div class="sub">올려야 보이는 내용</div></div>'
                '<div class="tip">도움말<div class="more">누구나 볼 수 있는 내용</div></div></main>')
        css = (".sub,.more{display:none}.menu:hover .sub{display:block}"
               ".tip:hover .more,.tip:focus-within .more{display:block}.go:hover{opacity:.8}")
        entries = [home_entry(el("pic-d", "img", alt=""), el("gone", "text"))]
        got, rows = run(pathlib.Path(t), {"index.html": screen(body, css)}, entries, widths=[1440])
        label = "home · 1440px"
        p2 = hits(rows, label, "P2", "error")
        assert any(it["layer"] == "inner" for it in p2), loud(rows, label)                  # a button inside a link
        assert any(it["layer"] == "about.html?b" for it in p2), loud(rows, label)           # a link inside a link
        p3 = [(it["layer"], it["what"]) for it in hits(rows, label, "P3", "error")]
        assert ("pic-a", "그림에 이름이 없습니다: unnamed-12-3.png") in p3 and ("pic-a", "그림에 설명이 없습니다.") in p3, p3
        assert [w for layer, w in p3 if layer == "pic-b"] == ["그림 설명이 비어 있는데 꾸밈용이라는 표시가 없습니다."], p3
        assert not [x for x in p3 if x[0] in ("pic-c", "pic-d")], p3     # marked in the page, and recorded in the map
        assert [layer for layer, w in p3 if "도면" in w] == ["draw"], p3
        assert [it["layer"] for it in hits(rows, label, "P4", "error")] == ["twice"], loud(rows, label)
        assert [it["layer"] for it in hits(rows, label, "P7", "warn")] == ["cut"], loud(rows, label)
        p10 = hits(rows, label, "P10", "warn")
        assert len(p10) == 1 and ".menu:hover .sub" in p10[0]["what"], loud(rows, label)
        assert [it["layer"] for it in hits(rows, label, "P12", "error")] == ["gone"], loud(rows, label)


def test_p5_first_view_over_a_tiny_budget():
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        body = HOME + "<p>" + "무게를 늘리는 글자입니다. " * 400 + "</p>"
        got, rows = run(t, {"index.html": screen(body)}, [home_entry()], widths=[1440],
                        first_view_mb={"warn": 0.001, "error": 0.002})
        assert len(hits(rows, "home · 1440px", "P5", "error")) == 1, loud(rows, "home · 1440px")
        got, rows = run(t / "b", {"index.html": screen(body)}, [home_entry()], widths=[1440],
                        first_view_mb={"warn": 0.001, "error": 4})
        assert len(hits(rows, "home · 1440px", "P5", "warn")) == 1 and got["error"] == 0, loud(rows, "home · 1440px")


def test_p6_sideways_overflow_at_390_only():
    with tempfile.TemporaryDirectory() as t:
        body = HOME + '<div id="wide" style="width:600px;height:40px;background:#ccd">넓은 상자</div>'
        got, rows = run(pathlib.Path(t), {"index.html": screen(body)}, [home_entry()], widths=[390, 1440])
        p6 = hits(rows, "home · 390px", "P6", "error")
        assert len(p6) == 1 and p6[0]["layer"] == "wide" and "210px" in p6[0]["what"], loud(rows, "home · 390px")
        assert not hits(rows, "home · 1440px", "P6")


def test_p8_on_phone_and_pad_p9_on_a_phone_only():
    with tempfile.TemporaryDirectory() as t:
        body = ('<main id="home"><p><a id="dot" href="about.html" style="display:inline-block;width:20px;height:20px;'
                'background:#333"></a></p><div style="position:relative;height:60px">'
                '<button id="one" class="go" style="position:absolute;left:0;top:0;width:70px">하나</button>'
                '<button id="two" class="go" style="position:absolute;left:50px;top:0;width:70px">둘</button></div>'
                '<p id="fine" style="font-size:12px">작은 본문 글자입니다.</p>'
                '<p><input id="field" aria-label="이름" style="font-size:13px;height:44px;width:200px"></p></main>')
        got, rows = run(pathlib.Path(t), {"index.html": screen(body)}, [home_entry()], widths=[390, 820, 1440])
        pad = hits(rows, "home · 820px", "P8", "error")   # a pad is touched too (rules 6); its text size is not judged
        assert [it["layer"] for it in pad if "작습니다" in it["what"]] == ["dot"] and not hits(rows, "home · 820px", "P9")
        p8 = hits(rows, "home · 390px", "P8", "error")
        assert [it["layer"] for it in p8 if "작습니다" in it["what"]] == ["dot"], loud(rows, "home · 390px")
        assert [it["layer"] for it in p8 if "겹칩니다" in it["what"]] == ["one"], loud(rows, "home · 390px")
        p9 = sorted(it["what"] for it in hits(rows, "home · 390px", "P9", "warn"))
        assert len(p9) == 2 and "12px, 1곳" in p9[1] and "입력 칸" in p9[0] and "13px" in p9[0], p9
        assert not hits(rows, "home · 1440px", "P8") and not hits(rows, "home · 1440px", "P9")


def test_p12_p13_document_roles_and_places():
    with tempfile.TemporaryDirectory() as t:   # the map says the title starts 10 units further right than it is drawn
        entries = deck_entries(title_x=110, more=[el("cover--gone", "text", pc=[0, 0, 10, 10])])
        got, rows = run(pathlib.Path(t), {"index.html": DECK}, entries, pages=["cover"])
        for label in rows:
            assert [it["layer"] for it in hits(rows, label, "P12", "error")] == ["cover--gone"], loud(rows, label)
        p13 = hits(rows, "cover · 1440px", "P13", "warn")
        assert [it["layer"] for it in p13] == ["cover--title"] and "[110, 100, 800, 80]" in p13[0]["detail"], p13
        assert not hits(rows, "cover · 390px", "P13") and not hits(rows, "cover · 820px", "P13")   # the PC width only


def test_a_page_whose_file_is_missing_is_an_error_not_a_crash():
    with tempfile.TemporaryDirectory() as t:
        entries = [home_entry(), entry("lost", "screen", "lost.html")]
        got, rows = run(pathlib.Path(t), {"index.html": screen(HOME)}, entries, widths=[1440])
        assert [(it["level"], it["what"]) for it in rows["lost · 1440px"]] == [("error", "쪽을 열 수 없습니다.")]
        assert not loud(rows, "home · 1440px") and got["error"] == 1


def test_p12_an_element_that_does_not_carry_its_layer_s_node_id():
    with tempfile.TemporaryDirectory() as t:
        entries = [home_entry(el("title", "h1"), el("plan", "img", alt="배치도", node="I9:1;2:3"), el("more", "button", node="7:7"))]
        html = screen(HOME).replace('<button data-node-id="1:2" id="more"', '<button id="more"')
        got, rows = run(pathlib.Path(t), {"index.html": html}, entries, widths=[1440])
        said = {it["layer"]: it["detail"] for it in hits(rows, "home · 1440px", "P12", "warn")}
        assert set(said) == {"plan", "more"} and "I9:1;2:3" in said["plan"] and "없음" in said["more"], said
        assert got["error"] == 0


# --- measure ----------------------------------------------------------------------------------------------------------
def test_measure_fills_screens_and_leaves_documents():
    with tempfile.TemporaryDirectory() as t:
        entries = [home_entry(el("title", "h1"), el("plan", "img", alt="배치도"), el("gone", "text"))] + deck_entries()
        cfg, site = build(pathlib.Path(t), {"index.html": screen(HOME), "deck.html": DECK}, entries)
        for pg in entries[1:]:
            pg["html"] = "deck.html"
        C.write_map(site / "figma-map.json", cfg, entries)
        path = K.measure(cfg, site, browser=_browser())
        pages = {p["name"]: p for p in C.read_map(path)["pages"]}
        home = {e["id"]: e["box"] for e in pages["home"]["elements"]}
        assert pages["home"]["units"] == "px"
        assert home["title"]["pc"][:3] == [16, home["title"]["pc"][1], 1408] and home["title"]["phone"][2] == 358, home["title"]
        assert home["plan"]["phone"][2:] == [320, 200] and home["plan"]["pc"][0] == 16, home["plan"]
        assert home["gone"] == {"pc": None, "pad": None, "phone": None}
        assert "units" not in pages["cover"]
        assert pages["cover"]["elements"][0]["box"] == {"pc": [100, 100, 800, 80], "pad": None, "phone": None}


# --- pieces that need no browser --------------------------------------------------------------------------------------
def test_addresses_and_source_nesting():
    assert K._same("http://127.0.0.1:1/a/", "http://127.0.0.1:1/a#")
    assert not K._same("http://x.example/a", "http://x.example/b")
    scan = K._Nest()
    scan.feed('<main data-page="p1"><a href="a.html">a <a href="b.html">b</a></a><a href="c.html">c</a>'
              '<svg><a href="d"><a href="e">e</a></a></svg></main>')
    assert [(n["page"], n["href"]) for n in scan.found] == [("p1", "b.html")], scan.found


def test_launch_refuses_an_unknown_name():
    try:
        K.launch(None, "netscape")
    except SystemExit as e:
        assert "chrome, msedge or chromium" in str(e)
        return
    raise AssertionError("an unknown browser name was accepted")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
