"""Tests for screens_to_figma.py: what a screen is frozen to, what goes into which document, and the upload, against a
stand-in for Figma's capture on this PC. Nothing here calls Figma. Run as test_html_to_figma.py says, with
`--with playwright`; what needs a browser is skipped where there is none.

What Figma makes of the frozen parts was looked at in Figma on 2026-12-26 (references/figma-tools.md, "What the import
draws differently"); here only what is sent is checked.
"""
import argparse
import base64
import contextlib
import http.server
import io
import itertools
import json
import pathlib
import re
import shutil
import sys
import threading

import pytest

TESTS = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))

import screens_to_figma as S  # noqa: E402

CASES = TESTS.parents[1] / "examples" / "cases"


def run(*args):
    """(what was printed, what it stopped with)"""
    was, sys.argv, out, why = sys.argv, ["screens_to_figma.py", *map(str, args)], io.StringIO(), None
    try:
        with contextlib.redirect_stdout(out):
            S.main()
    except SystemExit as e:
        why = str(e.code)
    finally:
        sys.argv = was
    return out.getvalue(), why


def browser_ready():
    try:
        with S.pp.browser():
            return True
    except (Exception, SystemExit):
        return False


needs_browser = pytest.mark.skipif(not browser_ready(), reason="Playwright or a browser is missing")


# --- the start of a browser -------------------------------------------------------------------------------------------
# What Playwright 1.66 says; its log names a start only when there was something to start.
MISSING = "BrowserType.launch: Chromium distribution 'x' is not found at /x\nRun \"playwright install x\""
NO_OWN = "BrowserType.launch: Executable doesn't exist at /x\n║     playwright install     ║"
STOOD = "BrowserType.launch: Timeout 20000ms exceeded.\nCall log:\n  - <launching> /x --headless\n  - <launched> pid=7\n"
CRASHED = ("BrowserType.launch: Target page, context or browser has been closed\nBrowser logs:\n\n<launching> /x --headless\n"
           "<launched> pid=7\n[pid=7][err] dyld[7]: Library not loaded: /x.dylib\n")


class Chromium:
    """Stands in for Playwright's: per channel what each start brings, a browser or what it fails with."""
    def __init__(self, edge, chrome, own):
        self.brings, self.asked = {"msedge": edge, "chrome": chrome, None: own}, []

    def launch(self, channel, timeout):
        self.asked.append(channel)
        assert timeout == 20_000
        got = self.brings[channel].pop(0)
        if got != "a browser":
            raise RuntimeError(got)
        return got


@pytest.mark.parametrize("trouble", [STOOD, CRASHED])
def test_a_browser_that_did_not_start_gets_one_more_try(trouble):
    c = Chromium([MISSING], [trouble, "a browser"], [])
    assert S.pp.start(c) == "a browser" and c.asked == ["msedge", "chrome", "chrome"]


def test_an_installed_browser_that_never_starts_is_named_with_its_reason():
    c = Chromium([STOOD, STOOD], [STOOD, CRASHED], [NO_OWN])
    with pytest.raises(SystemExit) as e:
        S.pp.start(c)
    assert c.asked == ["msedge", "msedge", "chrome", "chrome", None]
    said = str(e.value)
    assert "msedge: BrowserType.launch: Timeout 20000ms exceeded." in said and "(dyld[7]: Library not loaded: /x.dylib)" in said
    assert "playwright install" not in said


def test_without_any_browser_playwright_says_how_to_get_one():
    c = Chromium([MISSING], [MISSING], [NO_OWN])
    with pytest.raises(RuntimeError, match="playwright install"):
        S.pp.start(c)
    assert c.asked == ["msedge", "chrome", None]


# --- the list, and what goes into which document ------------------------------------------------------------------------
def test_a_folder_and_a_list_say_the_same(tmp_path):
    rows, root = S.read_list(CASES, 390)
    assert [(r["name"], r["section"], r["width"]) for r in rows] == [("fields", "parts", 390), ("layers", "parts", 390)]
    (tmp_path / "wide.html").write_text('<meta name="viewport" content="width=1440">', encoding="utf-8")
    (tmp_path / "list.json").write_text(json.dumps([{"name": "a", "url": "wide.html"}, {"name": "b", "url": "http://127.0.0.1/x"}]), encoding="utf-8")
    rows, root = S.read_list(tmp_path / "list.json", 390)
    assert [r["width"] for r in rows] == [1440, 390]
    assert S.on_disk(root, rows[0]["url"]) == tmp_path / "wide.html" and S.on_disk(root, S.FOLDER + "../x") is None
    (tmp_path / "list.json").write_text(json.dumps([{"name": "a", "url": "wide.html"}] * 2), encoding="utf-8")
    with pytest.raises(SystemExit):
        S.read_list(tmp_path / "list.json", 390)


def part(i, section, layers=1, hash="new"):
    return {"id": str(i), "section": section, "hash": hash, "html": "<i data-box=''></i>" * layers, "styles": [], "faces": []}


def test_a_document_per_area_and_one_for_what_changed():
    sent = {"1": {"area": "old", "hash": "same"}, "2": {"area": "old", "hash": "before"}}
    docs = S.areas([part(1, "old/a", hash="same"), part(2, "old/a"), part(3, "new/b"), part(4, "old/c")], sent, S.Files(CASES))
    changed = next(t for t in docs if t.startswith("바뀐 화면"))
    assert {t: [p["id"] for p in some] for t, some in docs.items()} == {changed: ["2", "4"], "new": ["3"]}


def test_an_area_that_is_too_large_is_cut_and_its_parts_are_numbered():
    docs = S.areas([part(i, "shop/a", 6_000) for i in range(3)], {}, S.Files(CASES))
    assert {t: len(some) for t, some in docs.items()} == {"shop (1/2)": 2, "shop (2/2)": 1}
    files = S.Files(CASES)
    big = [{**part(i, "shop/a"), "html": files.keep(bytes([i]) * 9_000_000, "image/png")} for i in range(2)]
    assert list(S.areas(big, {}, files)) == ["shop (1/2)", "shop (2/2)"]


# --- what is put right in the upload --------------------------------------------------------------------------------------
def test_the_upload_names_figmas_fonts_and_moves_the_texts_to_where_the_browser_has_them():
    line = {"nodeType": 3, "text": "글", "rect": {"x": 0, "y": 100, "width": 20, "height": 18}, "lineCount": 1}
    root = {"nodeType": 1, "tag": "P", "styles": {"fontFamily": '"App Font", sans-serif', "fontSize": "15px", "lineHeight": "22px"},
            "childNodes": [line, {"nodeType": 1, "tag": "BR", "styles": {}, "rect": {"x": 20, "y": 100, "width": 0, "height": 18}},
                           {"nodeType": 1, "tag": "svg", "content": '<svg><text style="font-family:&quot;App Font&quot;, serif;fill:red">a</text><path style="font-family:Other" d="M0 0"/></svg>'}]}
    body = json.dumps({"captureId": "x", "payload": json.dumps({"root": root, "fonts": {"app font": 1, "other": 2}})})
    got = json.loads(json.loads(S.renamed(body, {"App Font": "Noto Sans KR"}, {"Noto Sans KR": 1.2}))["payload"])
    p = got["root"]
    assert p["styles"]["fontFamily"] == '"Noto Sans KR"' and got["fonts"] == {"other": 2}
    # the page drew a line 18 px high of letters where Figma's font takes 1.2 x 15 = 18: nothing to move
    assert [c["rect"]["y"] for c in p["childNodes"][:2]] == [100, 100]
    assert p["childNodes"][2]["content"] == '<svg><text style="font-family:\'Noto Sans KR\', serif;fill:red">a</text><path style="font-family:Other" d="M0 0"/></svg>'.replace(", serif", "")
    got = json.loads(json.loads(S.renamed(body, {"App Font": "Taller"}, {"Taller": 1.6}))["payload"])
    assert [c["rect"]["y"] for c in got["root"]["childNodes"][:2]] == [97, 97]   # 24 px: 3 more above and below


# --- the upload, against a stand-in ---------------------------------------------------------------------------------------
SCRIPT = """const at = new URLSearchParams(location.hash.slice(1));
fetch('https://elsewhere.example/').catch(() => {});
addEventListener('load', () => fetch(at.get('figmaendpoint'), { method: 'POST', body: JSON.stringify({ captureId: at.get('figmacapture'),
  payload: JSON.stringify({ root: { nodeType: 1, tag: 'BODY', styles: {}, text: document.title }, fonts: {} }) }) }).catch(() => {}));"""


@pytest.fixture
def figma(monkeypatch):
    """Answers as Figma's capture does; `answers` holds what comes before a success, as (status, body)."""
    class Stand(http.server.BaseHTTPRequestHandler):
        def reply(self, status, body):
            self.send_response(status)
            self.end_headers()
            self.wfile.write(body.encode())

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if here.answers:
                return self.reply(*here.answers.pop(0))
            here.got.append((body["captureId"], json.loads(body["payload"])["root"]["text"], self.path))
            self.reply(200, json.dumps({"success": True, "claimUrl": "https://secret.example/claim", "nextCaptureId": f"id{len(here.got) + 1}"}))

        def log_message(self, *a):
            pass
    here = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Stand)
    here.failed, here.got, here.answers = {}, [], []
    threading.Thread(target=here.serve_forever, daemon=True).start()
    served = S.served

    def with_script(*args):
        page = served(*args)   # the script itself is handed over in the browser, which lets no page load one from this PC
        page.route("**/capture.js", lambda route: route.fulfill(body=SCRIPT, content_type="text/javascript"))
        page.on("requestfailed", lambda r: here.failed.update({r.url: r.failure}))
        return page
    monkeypatch.setattr(S, "served", with_script)
    monkeypatch.setattr(S, "CAPTURE", f"http://127.0.0.1:{here.server_port}/mcp")
    yield here
    here.shutdown()


@pytest.fixture
def two(tmp_path):
    """A folder as `freeze` leaves it, with two documents."""
    plan = [{"file": f"area-0{i}.html", "title": t, "screens": {str(i): {"hash": "h", "name": t, "section": t, "area": t}}} for i, t in ((1, "하나"), (2, "둘"))]
    for d in plan:
        (tmp_path / d["file"]).write_text(f"<!doctype html><html><head><title>{d['title']}</title></head><body></body></html>", encoding="utf-8")
    S.store(tmp_path / "plan.json", plan)
    return tmp_path


@needs_browser
def test_one_id_is_enough_and_nothing_is_sent_twice(figma, two):
    figma.answers = [(429, '{"retry_after_seconds": 0.1}')]
    said, why = run("capture", two, "id1")
    assert why is None and "2 of 2 document(s) sent" in said and "next capture ID: id3" in said
    assert [g[:2] for g in figma.got] == [("id1", "하나"), ("id2", "둘")]
    assert all("bindVariables=false" in g[2] for g in figma.got)
    assert "secret.example" not in said
    assert figma.failed["https://elsewhere.example/"] == "net::ERR_FAILED", "stopped here, not by a missing network"
    said, why = run("capture", two, "id3")
    assert "0 of 0 document(s) sent" in said and len(figma.got) == 2


@needs_browser
def test_an_upload_without_an_answer_is_not_sent_again_unasked(figma, two):
    figma.answers = [(504, "")]
    said, why = run("capture", two, "id1")
    assert "하나" in why and "id1" in why and not figma.got
    for again in (("capture", two, "id2"), ("freeze", CASES, "--out", two)):
        assert "may be in Figma" in run(*again)[1]
    assert not figma.got
    said, why = run("capture", two, "id2", "--last", "arrived")   # only the second is left
    assert why is None and [g[:2] for g in figma.got] == [("id2", "둘")]


@needs_browser
def test_a_refused_upload_says_why_and_is_sent_again(figma, two):
    figma.answers = [(410, '{"errorCode": "CAPTURE_EXPIRED", "claimUrl": "https://secret.example/claim"}')]
    said, why = run("capture", two, "id1")
    assert why is None and "CAPTURE_EXPIRED" in said and "secret.example" not in said and "0 of 2" in said
    said, why = run("capture", two, "id2")
    assert "2 of 2" in said


# --- freezing, in a browser -----------------------------------------------------------------------------------------------
def freeze(where, out, *more):
    out.mkdir(exist_ok=True)
    if not (out / "fonts.json").exists():
        S.store(out / "fonts.json", {"names": {"sans-serif": "Inter", "Arial": "Inter"}, "lines": {"Inter": 1.21}})
    said, why = run("freeze", where, "--out", out, *more)
    assert why is None, why
    return said


@pytest.fixture(scope="module")
def frozen(tmp_path_factory):
    """(what was printed, the document of the two example screens, its style texts by class, the folder)"""
    was, S.GOOGLE = S.GOOGLE, ("http://127.0.0.1:9/",)   # no font is asked for from here
    out = tmp_path_factory.mktemp("cases")
    try:
        said = freeze(CASES, out)
        yield said, (out / "area-01.html").read_text(encoding="utf-8"), out
    finally:
        S.GOOGLE = was


def around(text, name, tag="div"):
    """The element of this name, up to where its tag is closed first."""
    at = re.search(f'<{tag} [^>]*aria-label="{name}"', text).start()
    return text[at:text.index(f"</{tag}>", at)]


def style(text, piece):
    return re.search(r"\." + re.search(r'class="(c\d+)"', piece)[1] + r"\{(.*?)\}", text, re.S)[1]


@needs_browser
def test_every_part_stands_where_the_app_has_it(frozen):
    said, text, _ = frozen
    assert "elsewhere" not in said and "NOTE" not in said, said
    assert "2 of 2 screens frozen" in said and "§" not in text and "⟪" not in text


@needs_browser
def test_fields_come_as_boxes_with_their_words_once(frozen):
    text = frozen[1]
    assert not re.search(r"<textarea|<input(?![^>]*type=\"checkbox\")", text)
    for words in ("적은 글", "한 줄 칸에 다 들어가지 않는 아주 긴 값은 잘려 보인다", "이름을 적으세요", "••••••", "12월 27일", "첫 줄\n둘째 줄\n셋째 줄", "꾸미지 않은 칸"):
        assert text.count(words) == 1, words
    assert "2026-12-27" not in text, "the words of a field that shows others over it"
    assert around(text, "date").count("<img") == around(text, "no-date").count("<img") == 1
    assert "<br>" in around(text, "lines")
    assert text.count('aria-label="::after"') == 1, "the knob of a switch is a part of its own"
    assert "<progress" not in text and 'aria-label="range"' in text
    assert "calc(" not in style(text, around(text, "select", "select")), "a place counted from the right"


@needs_browser
def test_texts_keep_the_browsers_lines(frozen):
    text = frozen[1]
    plain, marked, clamped = (around(text, i, "p") for i in ("plain", "marked", "clamped"))
    for piece in (plain, clamped):
        assert piece.count("<br>") + 1 == round(float(re.search(r'data-box="\S+ \S+ \S+ ([\d.]+)"', piece)[1]) / 22) and "display: block" not in piece
    assert clamped.count("<br>") == 1 and clamped.endswith("…") and "보이지 않는다" not in clamped
    # a text with boxes in it: a block for each line, and a box that goes on is cut where the line ends
    assert "<br>" not in marked and marked.count("display: block") >= 3
    pieces = re.findall(r"<mark[^>]*>[^<]*</mark>", marked)
    assert len(pieces) == 3 and "padding-right: 0px" in pieces[1] and "padding-left: 0px" in pieces[2]


@needs_browser
def test_what_the_import_drops_is_drawn_another_way(frozen):
    text = frozen[1]
    assert "min-width:1px" in style(text, around(text, "empty", "i"))
    edged = style(text, around(text, "테두리 단추", "button"))
    assert "border-top-width:2px" in edged and "inset" not in edged
    assert text.count('aria-label="outline"') == 1 and "outline-width:2px" not in text.split("aria-label=\"outline\"")[1]
    assert "ellipsis" not in style(text, around(text, "fits", "span"))
    assert "보이지 않는 글" not in text and "없는 글" not in text
    assert text.index('aria-label="menu"') > text.index("짧은 줄 셋"), "what lies over a later part comes last"
    assert re.search(r"(?<!line-)height:[\d.]+px", style(text, around(text, "list", "ul"))), "a height that is no whole number is written"


@needs_browser
def test_only_what_changed_goes_again_and_a_newer_skill_changes_nothing(frozen, tmp_path, monkeypatch):
    out = tmp_path / "out"
    shutil.copytree(frozen[2], out)
    S.store(out / "sent.json", S.load(out / "plan.json")[0]["screens"])
    app = shutil.copytree(CASES, tmp_path / "app")
    here = tmp_path / "skill"
    here.mkdir()
    for name in ("figma-fonts.txt", "freeze-page.js"):
        shutil.copy(S.HERE / name, here)
    js = (here / "freeze-page.js").read_text(encoding="utf-8")
    (here / "freeze-page.js").write_text(js.replace('aria-label="outline"', 'aria-label="ring"').replace("text-wrap-mode:nowrap", "white-space:nowrap"), encoding="utf-8")
    monkeypatch.setattr(S, "HERE", here)
    assert "0 to upload" in freeze(app, out, "--font", "sans-serif=Roboto")
    f = app / "parts" / "layers.html"
    f.write_text(f.read_text(encoding="utf-8").replace("첫 카드", "새 카드"), encoding="utf-8")
    (app / "parts" / "fields.html").unlink()
    said = freeze(app, out)
    plan = S.load(out / "plan.json")
    assert "changed since the upload: layers" in said and "in Figma but no longer in the list: fields" in said
    assert len(plan) == 1 and plan[0]["title"].startswith("바뀐 화면") and [s["name"] for s in plan[0]["screens"].values()] == ["layers"]


# --- a screen that nobody touched stays the same ----------------------------------------------------------------------------
DRAWN = """<meta charset="utf-8"><style>.round { width: 80px; height: 80px; border-radius: 50%; background: conic-gradient(teal 40%, silver 0) }</style>
<progress value="0.6"></progress><div class="round"></div><canvas id="chart" width="600" height="200"></canvas>
<script>const pen = document.getElementById('chart').getContext('2d'); pen.lineWidth = 2; pen.moveTo(0, 150);
[90, 120, 60, 80].forEach((y, i) => pen.lineTo(150 * i + 150, y)); pen.stroke();</script>"""
# As Chrome on a Mac draws from one time to the next: some pixels lighter or darker by 1 of 255.
A_HAIR = """async ([data, turn]) => {
  const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
  const c = Object.assign(document.createElement('canvas'), { width: im.width, height: im.height }), pen = c.getContext('2d');
  pen.drawImage(im, 0, 0);
  const all = pen.getImageData(0, 0, c.width, c.height);
  for (let i = turn * 4; i < all.data.length; i += 4 * 37) if (all.data[i + 3] === 255) all.data[i + turn % 3] += all.data[i + turn % 3] > 127 ? -1 : 1;
  pen.putImageData(all, 0, 0);
  return c.toDataURL().split(',')[1];
}"""


@needs_browser
def test_a_picture_counts_as_changed_only_when_an_eye_sees_it(tmp_path, monkeypatch):
    took, taken, turns = S.picture, set(), itertools.count()   # the workers take pictures at the same time

    def picture(page, *which):
        got = base64.b64decode(page.evaluate(A_HAIR, [base64.b64encode(took(page, *which)).decode(), next(turns)]))
        taken.add(got)
        return got
    monkeypatch.setattr(S, "picture", picture)
    monkeypatch.setattr(S, "GOOGLE", ("http://127.0.0.1:9/",))   # no font is asked for from here
    seen = {"value": ('value="0.6"', 'value="0.62"'), "colour": ("<progress", '<progress style="accent-color: #c33"'),
            "ground": ("teal 40%", "teal 41%"), "chart": ("120, 60", "120, 61")}
    app, out = tmp_path / "app", tmp_path / "out"
    (app / "plants").mkdir(parents=True)

    def freeze_all(changed):
        for name, (was, now) in seen.items():
            (app / "plants" / f"{name}.html").write_text(DRAWN.replace(was, now) if changed else DRAWN, encoding="utf-8")
        return freeze(app, out)
    assert "4 to upload" in freeze_all(False)
    S.store(out / "sent.json", S.load(out / "plan.json")[0]["screens"])
    assert "0 to upload" in freeze_all(False) and len(taken) == 2 * 4 * 3
    assert "4 to upload" in freeze_all(True)
    assert "0 to upload" in freeze_all(False), "the changes taken back"


def test_a_web_font_without_an_ending_is_known_by_its_first_bytes():
    assert [S.pp.mime_of("https://fonts.example/l/font?kit=x", head + b"\0" * 20) for head in (b"wOF2", b"wOFF")] == ["font/woff2", "font/woff"]


@needs_browser
def test_the_font_services_first_answer_is_kept(tmp_path, monkeypatch):
    asked = []

    class Fonts(http.server.BaseHTTPRequestHandler):   # another cut of the same font each time
        def do_GET(self):
            asked.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(f"body {{ width: {len(asked)}00px }}".encode())

        def log_message(self, *a):
            pass
    here = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fonts)
    threading.Thread(target=here.serve_forever, daemon=True).start()
    monkeypatch.setattr(S, "GOOGLE", (f"http://127.0.0.1:{here.server_port}/",))
    a = argparse.Namespace(state=None, root=tmp_path, sheets=tmp_path)
    with S.pp.browser() as b:
        for _ in range(2):   # as two runs of `freeze` on the same folder
            page, _w = S.new_tab(b, a)
            page.set_content(f'<link rel="stylesheet" href="{S.GOOGLE[0]}css2?family=A"><body></body>', wait_until="load")
            assert page.evaluate("getComputedStyle(document.body).width") == "100px"
    here.shutdown()
    assert len(asked) == 1
