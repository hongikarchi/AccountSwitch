"""Figma to HTML, the post-build check: every page of a built site is opened in a real headless browser at the three
capture widths, checks P1 to P13 are applied (../references/rules.md, section 7) and a review page is written with a
cropped, red-boxed picture of each finding and the three widths side by side per page.

The site is the folder that holds `figma-map.json` and the HTML. It is served from a local server on 127.0.0.1, never
opened as file addresses. A navigation to another host is never sent to the network.

Run alone, for debugging (the skill's command line is figma_to_html.py):
  uv run --no-project --with pyyaml --with pillow --with jsonschema --with playwright python -X utf8 -B \
      "<skill dir>/scripts/fth_check.py" --config X.yaml [--site DIR] [--report DIR] [--pages a,b] [--offline]
      [--measure] [--browser chrome|msedge|chromium]

The browser is Chrome, then Edge, then Playwright's own Chromium, whichever starts first; `--browser` or the
environment variable FTH_BROWSER names one. Nothing is downloaded.
"""
import argparse
import contextlib
import functools
import html.parser
import http.server
import os
import pathlib
import re
import sys
import threading
import time
import urllib.parse

sys.dont_write_bytecode = True

import fth_common as C  # noqa: E402

PROBE = (C.JS / "measure-page.js").read_text(encoding="utf-8")

# How the check works, not what the rules allow: every threshold of a rule comes from the config.
SCALE = 1             # device pixels per CSS px of a capture, so a finding's box and its crop share one unit
LOAD_MS = 30000       # a page that has not loaded by then is reported, not waited for
QUIET_MS = 250        # no request in flight and none ended for this long: the first view is in
NAV_MS = 1500         # how long a pressed link may take to start going somewhere
GRACE_MS = 80         # how long a press on plain empty space is watched
GRID = (8, 6)         # columns and rows of the points sampled for empty space
EMPTY_CLICKS = 10
LINK_CLICKS = 80      # links pressed per page and width; a page with more says so
PER_RULE = 12         # findings of one rule listed per page and width; the rest become one line with a count
FILE_NAME = re.compile(r"[a-z0-9-]+(\.[a-z0-9]+)+")
STUB = "<!doctype html><meta charset=utf-8><title>stub</title><p>fth-check: a page on another host, not fetched</p>"
READY = "() => document.fonts.ready.then(() => true)"
RENDERED = "(id) => { const m = document.getElementById(id); return !!m && m.getClientRects().length > 0; }"
SCROLL = "(y) => window.scrollTo({ top: y, left: 0, behavior: 'instant' })"
INSTALL = "uv run --no-project --with playwright python -m playwright install chromium --only-shell"


# --- the local server -----------------------------------------------------------------------------------------------
class _Files(http.server.SimpleHTTPRequestHandler):
    # Windows reads content types from the registry, where .js is sometimes text/plain; a module script is then refused.
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript",
                      ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
                      ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".woff": "font/woff",
                      ".woff2": "font/woff2", ".wasm": "application/wasm"}

    def log_message(self, *args):
        pass


class _Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        pass   # a tab closed in the middle of a download; nothing to tell


@contextlib.contextmanager
def _serve(site):
    srv = _Server(("127.0.0.1", 0), functools.partial(_Files, directory=str(site)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{srv.server_address[1]}/"
    finally:
        srv.shutdown()
        srv.server_close()


# --- the browser ----------------------------------------------------------------------------------------------------
def launch(p, browser=None):
    """A headless browser from the sync_playwright object `p`: the one named (chrome | msedge | chromium, by `browser`
    or FTH_BROWSER), else the first of Chrome, Edge and Playwright's own Chromium that starts. Installed browsers come
    first so that nothing has to be downloaded."""
    want = (browser or os.environ.get("FTH_BROWSER") or "").strip().lower()
    if want and want not in ("chrome", "msedge", "chromium"):
        sys.exit(f"browser {want!r}: chrome, msedge or chromium")
    why = []
    for name in [want] if want else ["chrome", "msedge", "chromium"]:
        try:
            return p.chromium.launch(headless=True) if name == "chromium" else p.chromium.launch(channel=name, headless=True)
        except Exception as e:   # not installed, or it would not start
            why.append(f"{name}: {(str(e).strip().splitlines() or ['?'])[0][:160]}")
    sys.exit("no browser could be started (" + "; ".join(why) + ").\nInstall Chrome or Edge, or get Playwright's own "
             f"small Chromium with:\n  {INSTALL}")


@contextlib.contextmanager
def _browser(browser):
    """`browser` is a name for `launch`, or a browser that is already running (the caller keeps and closes it)."""
    if hasattr(browser, "new_context"):
        yield browser
        return
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        sys.exit("the check needs the playwright package: add `--with playwright` to the uv run line")
    with sync_playwright() as p:
        b = launch(p, browser)
        try:
            yield b
        finally:
            b.close()


def _quiet(page, st, cap_ms=8000):
    """Wait until no request is in flight and none has ended for QUIET_MS. Events arrive only while Playwright waits,
    so the wait itself is what lets the counters move."""
    end = time.monotonic() + cap_ms / 1000
    while time.monotonic() < end and (st["busy"] > 0 or time.monotonic() - st["last"] < QUIET_MS / 1000):
        page.wait_for_timeout(25)


def _ready(page, pg):
    """Fonts in, and in a deck the page's own <main> shown (its script answers the hash a moment after the load)."""
    with contextlib.suppress(Exception):
        page.evaluate(READY)
        if pg.get("anchor"):
            page.wait_for_function(RENDERED, arg=pg["anchor"], timeout=2000)


@contextlib.contextmanager
def _open(br, base, cfg, pg, width, offline=False):
    """A fresh tab at one width with the page loaded and quiet. Yields (page, st); `st` holds what the network did:
    `failed` when the page did not open, `home` (its address), `first` (the requests of the first view), and, while
    `armed`, `navs`: where the tab or a new one tried to go. An armed navigation is answered with 204 No Content, so
    the browser stays on the page: the address is learned without a reload and nothing leaves the PC."""
    address = base + urllib.parse.quote(pg["html"].replace("\\", "/")) + (f"#{pg['anchor']}" if pg.get("anchor") else "")
    st = {"armed": False, "navs": [], "popups": [], "busy": 0, "last": time.monotonic(), "done": [], "home": address}
    ctx = br.new_context(viewport={"width": int(width), "height": int(cfg["heights"][C.band(cfg, width)])},
                         device_scale_factor=SCALE)

    def route(r):
        try:
            req = r.request
            try:
                top = req.is_navigation_request() and req.frame.parent_frame is None
            except Exception:
                top = False
            if top and st["armed"]:
                st["navs"].append(req.url)
                r.fulfill(status=204, body="")
            elif req.url.startswith(base):
                r.continue_()
            elif top:
                r.fulfill(status=200, content_type="text/html", body=STUB)   # another host: never asked
            elif offline:
                r.abort()
            else:
                r.continue_()
        except Exception:
            pass   # the tab went away while the request was held

    def moved(req, ended):
        st["busy"] += -1 if ended else 1
        st["last"] = time.monotonic()
        if ended == "ok":
            st["done"].append(req)

    try:
        ctx.route("**/*", route)
        page = ctx.new_page()
        ctx.on("page", lambda p: st["popups"].append(p) if p is not page else None)
        page.on("request", lambda q: moved(q, None))
        page.on("requestfinished", lambda q: moved(q, "ok"))
        page.on("requestfailed", lambda q: moved(q, "failed"))
        try:
            resp = page.goto(address, wait_until="load", timeout=LOAD_MS)
            if resp is not None and resp.status >= 400:
                st["failed"] = f"HTTP {resp.status}: {pg['html']}"
        except Exception as e:
            st["failed"] = (str(e).strip().splitlines() or ["?"])[0][:200]
        if "failed" not in st:
            _ready(page, pg)
            _quiet(page, st)
            _ready(page, pg)
            st["home"] = page.url
        st["first"] = list(st["done"])
        yield page, st
    finally:
        with contextlib.suppress(Exception):
            ctx.close()


# --- P5: the weight of the first view --------------------------------------------------------------------------------
def _weight(requests):
    """Bytes of the response bodies as they came over the wire."""
    total = 0
    for q in requests:
        n = 0
        with contextlib.suppress(Exception):
            n = q.sizes()["responseBodySize"]
        if n <= 0:   # some responses carry no size (served by the browser itself): their own header is the next best
            with contextlib.suppress(Exception):
                n = int(q.response().header_value("content-length") or 0)
        total += max(n, 0)
    return total


def _weigh(cfg, requests, note):
    F = C.finding
    size, fv, out = _weight(requests), cfg["first_view_mb"], []
    mb = size / 1e6   # MB as browsers' own tools count it: a million bytes
    lv = "error" if mb > fv["error"] else "warn" if mb > fv["warn"] else None
    if lv:
        out.append(F(lv, "P5", f"처음 화면이 무겁습니다: {mb:.2f} MB", None,
                     f"요청 {len(requests)}건 · 기준: {fv['warn']:g} MB를 넘으면 확인, {fv['error']:g} MB를 넘으면 고칠 것",
                     do="그림과 영상을 media-to-web 스킬로 줄이고, 화면 아래쪽 그림은 보일 때 불러오게 하세요."))
    if note:
        out.append(F("info", "P5", f"처음 화면 무게 {mb:.2f} MB", detail=f"요청 {len(requests)}건, {size / 1000:,.0f} kB"))
    return out


# --- P2 in the source ------------------------------------------------------------------------------------------------
class _Nest(html.parser.HTMLParser):
    """Links written inside links, read from the HTML source: the browser closes the outer link when the inner one
    starts, so the page it builds never holds the nesting, and only the source can tell."""

    def __init__(self):
        super().__init__()
        self.open, self.page, self.svg, self.found = set(), None, 0, []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "main":
            self.page = a.get("data-page") or a.get("id")
        elif tag == "svg":
            self.svg += 1
        elif tag in ("a", "button") and not self.svg:   # inside <svg> the nesting stays in the page, and is found there
            if tag in self.open and (tag == "button" or a.get("href") is not None):
                self.found.append({"page": self.page, "tag": tag, "href": a.get("href"), "line": self.getpos()[0]})
            self.open.add(tag)

    def handle_endtag(self, tag):
        if tag == "svg":
            self.svg = max(0, self.svg - 1)
        elif tag == "main":
            self.page = None
        else:
            self.open.discard(tag)


def _nests(site, pg, cache):
    if pg["html"] not in cache:
        scan = _Nest()
        with contextlib.suppress(OSError):
            scan.feed((site / pg["html"]).read_text(encoding="utf-8", errors="replace"))
        cache[pg["html"]] = scan.found
    return cache[pg["html"]]


# --- findings that need no click (P1-P4, P6-P10, P12, P13) -----------------------------------------------------------
def _who(d):
    return f"<{d['tag']}> {d['layer']}"


def _args(cfg, pg, width, first):
    doc, band = pg["kind"] == "document", C.band(cfg, width)
    return {"mode": "probe",
            "page": {"name": pg["name"], "kind": pg["kind"], "anchor": pg.get("anchor"), "first": first,
                     "elements": [{"id": e["id"], "node": e.get("node"), "href": e.get("href"), "alt": e.get("alt"),
                                   "pc": (e.get("box") or {}).get("pc")} for e in pg["elements"]]},
            "cover": min(cfg["click_cover"]["warn"], cfg["click_cover"]["error"]),
            "touch": band in ("phone", "pad") and not doc, "text": band == "phone" and not doc,
            "touchMin": cfg["touch_min"], "textMin": cfg["body_text_min"],
            "place": doc and band == "pc", "tol": cfg["place_tolerance"]}


def _findings(cfg, pg, width, data, nests, first):
    F = C.finding
    out = []
    doc, band = pg["kind"] == "document", C.band(cfg, width)
    cc = cfg["click_cover"]
    for c in data["clicks"]:   # P1
        lv = "error" if c["share"] > cc["error"] else "warn" if c["share"] > cc["warn"] else None
        if lv:
            out.append(F(lv, "P1", f"누르는 곳 하나가 화면의 {c['share']:.0%}를 덮고 있습니다.", c["box"],
                         f"{_who(c)} · 기준: {cc['warn']:.0%}를 넘으면 확인, {cc['error']:.0%}를 넘으면 고칠 것"
                         + (" · 문서 쪽은 무대 크기에 견줌" if doc else ""), c["layer"],
                         do="링크나 버튼의 상자를 보이는 글자나 그림 크기에 맞게 줄이세요. 쪽 전체를 덮는 링크는 두지 않습니다."))
    for n in data["nested"]:   # P2
        out.append(F("error", "P2", "누르는 요소 안에 또 누르는 요소가 들어 있습니다.", n["box"],
                     f"{_who(n)} 이(가) {n['outer']} 안에 있음", n["layer"],
                     do="안쪽 요소를 바깥으로 꺼내, 링크와 버튼이 서로 안에 들어가지 않게 하세요."))
    for n in nests:
        if n["page"] not in ((pg["name"], pg.get("anchor")) + ((None,) if first else ())) and doc:
            continue
        box = next((ln["box"] for ln in data["links"] if n["href"] is not None and ln["raw"] == n["href"]), None)
        what = "링크 안에 링크가 적혀 있습니다." if n["tag"] == "a" else "버튼 안에 버튼이 적혀 있습니다."
        out.append(F("error", "P2", what, box, f"HTML {n['line']}번째 줄 · href {n['href']} · 브라우저는 이것을 둘로 쪼개 보여 줌",
                     n["href"], do="안쪽 것을 바깥으로 꺼내 따로 적으세요."))
    for p in data["pictures"]:   # P3
        if not p["file"]:
            out.append(F("error", "P3", "그림의 파일 이름을 알 수 없습니다.", p["box"], _who(p), p["layer"],
                         do="그림에 파일 이름을 주세요(한 파일로 만든 쪽은 data-file 속성에 적습니다)."))
        elif p["file"].startswith("unnamed-"):
            out.append(F("error", "P3", f"그림에 이름이 없습니다: {p['file']}", p["box"],
                         f"{_who(p)} · Figma 레이어에 이름이 없던 그림", p["layer"],
                         do="Figma에서 그림 레이어에 img 역할과 이름을 붙인 뒤 다시 만드세요."))
        elif not FILE_NAME.fullmatch(p["file"]):
            out.append(F("error", "P3", f"그림 파일 이름이 규칙에 맞지 않습니다: {p['file']}", p["box"], _who(p), p["layer"],
                         do="파일 이름은 영어 소문자, 숫자, 붙임표(-)로만 지으세요."))
        if not p["hasAlt"]:
            out.append(F("error", "P3", "그림에 설명이 없습니다.", p["box"], f"{_who(p)} · {p['file']} · alt 속성이 없음",
                         p["layer"], do="그림이 무엇을 보여 주는지 한 줄로 적으세요. 꾸미기만 하는 그림이면 꾸밈용으로 표시하세요."))
        elif not p["alt"].strip() and not p["decorative"]:
            out.append(F("error", "P3", "그림 설명이 비어 있는데 꾸밈용이라는 표시가 없습니다.", p["box"],
                         f"{_who(p)} · {p['file']} · alt가 빈 값", p["layer"],
                         do="설명을 적거나, 꾸미기만 하는 그림이면 Figma에서 decorative로 표시한 뒤 다시 만드세요."))
    for d in data["drawings"]:
        if not d["label"]:
            out.append(F("error", "P3", "도면이나 그림 묶음에 설명이 없습니다.", d["box"], f"{_who(d)} · role=img인데 aria-label이 없음",
                         d["layer"], do="무엇을 그린 것인지 한 줄로 적으세요."))
    for d in data["dups"]:   # P4
        out.append(F("error", "P4", f"같은 id가 {d['n']}번 쓰였습니다: {d['id']}", d["boxes"][0] if d["boxes"] else None,
                     "보이는 자리: " + (", ".join(str(b) for b in d["boxes"]) or "화면에 보이지 않는 요소"), d["id"],
                     do="id는 한 문서에서 한 번만 쓰이도록 한쪽 이름을 바꾸세요."))
    if data["sw"] > data["vw"] + 1:   # P6
        wide = data["wide"]
        out.append(F("error", "P6", f"화면이 옆으로 {data['sw'] - data['vw']:g}px 넘칩니다.",
                     wide[0]["box"] if wide else [data["vw"], 0, data["sw"] - data["vw"], data["vh"]],
                     "가장 멀리 나간 요소: " + (", ".join(f"{_who(w)} (오른쪽 끝 {w['right']:g}px)" for w in wide) or "찾지 못함"),
                     wide[0]["layer"] if wide else None,
                     do=f"{width}px 폭에서 옆으로 밀리지 않도록, 넘치는 요소의 너비를 화면 안으로 줄이세요."))
    how = {"x": "상자보다 글이 길어 옆이 잘림", "y": "상자보다 글이 길어 아래가 잘림", "ellipsis": "말줄임표로 줄여짐",
           "outer-x": "바깥 상자에 옆이 잘림", "outer-y": "바깥 상자에 위아래가 잘림"}
    for t in data["clipped"]:   # P7
        out.append(F("warn", "P7", f"글자가 잘렸습니다: “{t['text']}”", t["box"],
                     f"{_who(t)} · {how[t['how']]} · {t['by']:g}px" + (f" · 자르는 상자 {t['inside']}" if t["inside"] else ""),
                     t["layer"], do="글 상자를 키우거나 글을 줄이세요. 일부러 줄인 것이면 그대로 두어도 됩니다."))
    if band == "phone" and doc:   # P8, P9: a fixed document is shown whole on a phone and the person zooms (rules 6)
        out.append(F("info", "P8", "문서 길: 휴대폰에서는 화면을 확대해서 봅니다. 누르는 곳의 크기와 글자 크기는 재지 않았습니다."))
    tm = cfg["touch_min"]
    for t in data["small"]:
        out.append(F("error", "P8", f"손가락으로 누르기에 작습니다: {t['w']:g} × {t['h']:g}px", t["box"],
                     f"{_who(t)} · 기준 {tm:g} × {tm:g}px", t["layer"],
                     do=f"누르는 곳을 가로세로 {tm:g}px 이상으로 키우세요. 안쪽 여백을 늘리면 됩니다."))
    for o in data["overlaps"]:
        out.append(F("error", "P8", "누르는 곳 두 개가 겹칩니다.", o["box"],
                     f"{_who(o['a'])} 와 {_who(o['b'])} · 겹친 넓이 {o['w']:g} × {o['h']:g}px", o["a"]["layer"],
                     do="두 요소 사이를 띄워 서로 겹치지 않게 하세요."))
    for t in data["tiny"]:   # P9
        field = t["kind"] == "field"
        out.append(F("warn", "P9", f"{'입력 칸의 글자가' if field else '휴대폰에서 읽기에 글자가'} 작습니다: {t['px']:g}px, {t['n']}곳",
                     t["first"]["box"], f"처음 나온 곳 {_who(t['first'])} · 기준 {cfg['body_text_min']:g}px",
                     t["first"]["layer"], do=f"휴대폰 폭에서는 이 글자를 {cfg['body_text_min']:g}px 이상으로 키우세요."))
    for h in data["hover"]:   # P10
        out.append(F("warn", "P10", f"마우스를 올려야만 보이는 내용이 있는 것 같습니다: {h['selector']}", h["box"],
                     f"스타일 규칙만 보고 짐작한 것이라 틀릴 수 있음 · 바뀌는 속성: {', '.join(h['props'])} · :focus 짝 규칙이 없음",
                     h["layer"], do="손가락과 키보드로도 보이게 하세요. 같은 규칙을 :focus-within에도 적거나, 눌러서 여는 방식으로 바꿉니다."))
    if doc and not data["rootFound"]:   # P12
        out.append(F("error", "P12", f"이 쪽의 본문 요소를 찾지 못했습니다: {pg['name']}", None,
                     f'main.fth-page[data-page="{pg["name"]}"]', pg["name"], do="변환을 다시 해서 쪽을 만드세요."))
    for i in data["missing"]:
        out.append(F("error", "P12", f"Figma에서 역할을 준 요소가 쪽에 없습니다: {i}", None, "figma-map.json에는 있고 HTML에는 없음", i,
                     do="변환을 다시 하거나, 빠진 요소를 같은 id로 넣으세요."))
    for u in data.get("unmarked") or []:
        out.append(F("warn", "P12", f"요소에 적힌 Figma 레이어 번호가 연결 표와 다릅니다: {u['id']}", u["box"],
                     f"data-node-id: {u['got'] or '없음'} · figma-map.json: {u['want']}", u["id"],
                     do="이 요소의 data-node-id를 연결 표(map)가 알려 준 값으로 적으세요. 다른 스킬이 이 번호로 레이어를 찾습니다."))
    if doc and band == "pc" and data["rootFound"] and not data["stageFound"]:   # P13
        out.append(F("warn", "P13", "쪽의 무대(.fth-stage)를 찾지 못해 요소의 자리를 견주지 못했습니다.", layer=pg["name"],
                     do="변환을 다시 해서 쪽을 만드세요."))
    for p in data["placed"]:
        if p["got"] is None:
            out.append(F("warn", "P13", f"Figma에 자리가 있는 요소가 그려지지 않았습니다: {p['id']}", None, f"Figma {p['want']}", p["id"],
                         do="요소가 숨겨졌는지 확인하세요."))
        else:
            out.append(F("warn", "P13", f"요소가 Figma에서의 자리와 {p['off']:g}만큼 다릅니다: {p['id']}", p["box"],
                         f"Figma {p['want']} · 만든 쪽 {p['got']} · 허용 {cfg['place_tolerance']:g} (x, y, 너비, 높이; Figma 단위)",
                         p["id"], do="변환을 다시 하거나, 이 요소의 위치와 크기를 Figma 값으로 맞추세요."))
    return out


# --- P11: the click goes where it says --------------------------------------------------------------------------------
def _same(a, b):
    """Two addresses that are one place: a closing slash, an empty fragment and percent-encoding do not count."""
    def norm(u):
        s, plain = urllib.parse.urlsplit(u or ""), urllib.parse.unquote
        return (s.scheme, s.netloc.lower(), plain(s.path).rstrip("/"), s.query, plain(s.fragment))
    return norm(a) == norm(b)


def _arrived(went, want):
    """The click reached `want`. An address learned from a request carries no fragment (the browser keeps `#place`
    to itself), so such an address is compared without one."""
    return _same(went, want) or ("#" not in went and _same(went, urllib.parse.urldefrag(want)[0]))


def _short(url, base):
    return url[len(base):] or "./" if url.startswith(base) else url


def _exists(site, url):
    f = site / urllib.parse.unquote(urllib.parse.urlsplit(url).path).lstrip("/")
    return f.is_file() or (f.is_dir() and (f / "index.html").is_file())


def _press(page, st, points, wait_ms):
    """Real mouse clicks at viewport points; returns the address they led to (this tab or a new one), or None when
    nothing moved within `wait_ms`."""
    st["navs"].clear()
    st["popups"].clear()
    start, went = page.url, None
    st["armed"] = True
    try:
        for x, y in points:
            page.mouse.click(x, y)
        end = time.monotonic() + wait_ms / 1000
        while went is None:
            if st["navs"]:
                went = st["navs"][0]
            elif page.url != start:
                went = page.url
            elif time.monotonic() >= end:
                break
            else:
                page.wait_for_timeout(10)
        if went is None and st["popups"]:
            went = "about:blank"   # a new tab with no address is still a tab the click opened
    finally:
        st["armed"] = False
        for p in st["popups"]:
            with contextlib.suppress(Exception):
                p.close()
    return went


def _home(page, st, pg):
    """Back to the page's own address. A deck's hash link does not reload, so its <main> is waited for."""
    if page.url != st["home"]:
        with contextlib.suppress(Exception):
            page.goto(st["home"], wait_until="load", timeout=LOAD_MS)
        _ready(page, pg)


def _links(page, st, pg, data, site, base):
    F = C.finding
    out, other, away = [], 0, 0
    for ln in data["links"][:LINK_CLICKS]:
        if urllib.parse.urlsplit(ln["href"] or "").scheme not in ("http", "https") or ln["download"]:
            other += 1
            continue
        at = page.evaluate(PROBE, {"mode": "locate", "i": ln["i"]})
        if at.get("gone") or at.get("off"):
            away += 1
            continue
        if not at["ok"]:
            cover = at.get("cover")
            out.append(F("error", "P11", "링크 한가운데를 다른 요소가 가리고 있습니다.", ln["box"],
                         f"링크 {_who(ln)} · 가린 요소 {_who(cover) if cover else '알 수 없음'}", ln["layer"],
                         do="링크를 가린 요소를 치우거나 링크를 그 위로 올려, 보이는 곳을 누르면 링크가 눌리게 하세요."))
            continue
        here, want = page.url, ln["href"]
        went = _press(page, st, [(at["x"], at["y"])], 250 if _same(want, here) else NAV_MS)
        if went is None and _same(want, here):
            went = here   # a link to the page it is on has nowhere to go
        bad = None
        if went is None:
            bad = ("링크를 눌러도 아무 데도 가지 않습니다.", f"적힌 주소 {_short(want, base)}",
                   "링크가 눌리지 않게 막는 스크립트나 겹친 요소가 있는지 확인하세요.")
        elif not _arrived(went, want):
            bad = ("링크를 누르면 적힌 주소와 다른 곳으로 갑니다.", f"적힌 주소 {_short(want, base)} · 실제로 간 곳 {_short(went, base)}",
                   "링크를 가로채는 스크립트를 없애거나 주소를 맞추세요.")
        elif ln["map"] and not _arrived(went, ln["map"]):
            bad = ("링크가 가는 곳이 Figma에서 정한 곳과 다릅니다.",
                   f"Figma에서 정한 곳 {_short(ln['map'], base)} · 실제로 간 곳 {_short(went, base)}",
                   "링크의 주소를 Figma에서 정한 곳으로 고치거나, 변환을 다시 하세요.")
        elif went.startswith(base) and not _exists(site, went):
            bad = ("링크가 가리키는 파일이 만든 결과에 없습니다.", f"간 곳 {_short(went, base)}",
                   "주소의 철자를 확인하거나, 빠진 쪽을 만드세요.")
        if bad:
            out.append(F("error", "P11", bad[0], ln["box"], f"링크 {_who(ln)} · {bad[1]}", ln["layer"], do=bad[2]))
        _home(page, st, pg)
    if other:
        out.append(F("info", "P11", f"메일, 전화, 내려받기 링크 {other}개는 눌러 보지 않았습니다."))
    if away:
        out.append(F("info", "P11", f"화면 안으로 들어오지 않는 링크 {away}개는 눌러 보지 못했습니다."))
    if len(data["links"]) > LINK_CLICKS:
        out.append(F("info", "P11", f"링크 {len(data['links'])}개 가운데 앞의 {LINK_CLICKS}개만 눌러 보았습니다."))
    return out


def _spread(xs, n):
    if n <= 0 or len(xs) <= n:
        return xs if n > 0 else []
    return [xs[len(xs) // 2]] if n == 1 else [xs[round(i * (len(xs) - 1) / (n - 1))] for i in range(n)]


def _empty(page, st, pg, data, base):
    """Empty space must not navigate. A point is empty when it is clear of the box of every link and button a person
    can see (measure-page.js, grid); an invisible link over the page leaves every point empty and every click going
    somewhere."""
    F = C.finding
    vw, vh, sh = data["vw"], data["vh"], data["sh"]
    pts = []
    for top in [0] if sh <= vh * 1.5 else sorted({0, (sh - vh) // 2, sh - vh}):   # a long page: its top, middle and end
        g = page.evaluate(PROBE, {"mode": "grid", "y": top, "cols": GRID[0], "rows": GRID[1]})
        pts += [dict(p, top=g["y"]) for p in g["points"]]
    free = [p for p in pts if not p["ink"]]
    if not free:
        return [F("error", "P11", "빈 곳이 없습니다. 누르는 곳이 화면을 다 덮고 있습니다.", [0, 0, vw, vh],
                  f"화면 위에서 고른 점 {len(pts)}곳이 모두 링크나 버튼 위에 있음", pg["name"],
                  do="화면을 덮는 링크나 버튼을 없애고, 누르는 곳은 보이는 글자나 그림 크기로만 두세요.")]
    out, risky, seen = [], [], set()
    for p in free:   # one press per element is enough: the same element answers the same way everywhere
        if p["on"] and p["on"]["layer"] not in seen:
            seen.add(p["on"]["layer"])
            risky.append(p)
    risky = _spread(risky, EMPTY_CLICKS)
    plain = _spread([p for p in free if not p["on"]], EMPTY_CLICKS - len(risky))

    def bad(p, went):
        on = p["on"]
        out.append(F("error", "P11", "빈 곳을 눌렀는데 다른 곳으로 이동했습니다.",
                     (on and on["box"]) or [p["x"] - 12, p["y"] + p["top"] - 12, 24, 24],
                     f"눌린 요소 {_who(on) if on else '보이지 않음(쪽 전체에 걸린 동작)'} · 간 곳 {_short(went, base)} · "
                     f"누른 점 ({p['x']}, {p['y'] + p['top']:g})", on["layer"] if on else None,
                     do="보이지 않는 링크나 화면을 덮는 누르는 곳을 없애고, 누르는 곳은 보이는 글자나 그림 크기로만 두세요."))
        _home(page, st, pg)

    for p in risky:   # something interactive is under the point though nothing shows: watched for as long as a link
        page.evaluate(SCROLL, p["top"])
        went = _press(page, st, [(p["x"], p["y"])], NAV_MS if p["on"]["go"] else 2 * GRACE_MS)
        if went:
            bad(p, went)
    for top in sorted({p["top"] for p in plain}):
        band = [p for p in plain if p["top"] == top]
        page.evaluate(SCROLL, top)
        if _press(page, st, [(p["x"], p["y"]) for p in band], GRACE_MS):   # pressed in one go; something moved,
            _home(page, st, pg)                                             # so again one at a time to learn which
            for p in band:
                page.evaluate(SCROLL, top)
                went = _press(page, st, [(p["x"], p["y"])], 4 * GRACE_MS)
                if went:
                    bad(p, went)
    _home(page, st, pg)
    return out


# --- one page at one width -------------------------------------------------------------------------------------------
def _cap(items):
    """A rule that fires all over a page is listed PER_RULE times; the rest become one line with a count."""
    out, more = [], {}
    for it in sorted(items, key=lambda it: C.ORDER[it["level"]]):
        if it["level"] == "info" or sum(1 for o in out if o["rule"] == it["rule"] and o["level"] != "info") < PER_RULE:
            out.append(it)
        else:
            more.setdefault(it["rule"], []).append(it)
    for rule, rest in more.items():
        out.append(C.finding(rest[0]["level"], rule, f"같은 종류의 문제가 {len(rest)}건 더 있습니다.",
                             detail=", ".join(str(it["layer"]) for it in rest[:20] if it["layer"])))
    return out


def _page(br, base, cfg, site, pg, width, offline, shot, first, nests, note):
    """Every check of one page at one width; returns (findings, the capture's path or None)."""
    F = C.finding
    with _open(br, base, cfg, pg, width, offline) as (page, st):
        if "failed" in st:
            return [F("error", "", "쪽을 열 수 없습니다.", None, st["failed"], pg["name"],
                      do="figma-map.json에 적힌 html 경로에 파일이 있는지 확인하세요.")], None
        items = _weigh(cfg, st["first"], note)
        try:
            data = page.evaluate(PROBE, _args(cfg, pg, width, first))
        except Exception as e:   # one page that cannot be measured must not end the run for the others
            return items + [F("error", "", "쪽을 재지 못했습니다.", None, (str(e).strip().splitlines() or ["?"])[0][:200],
                              pg["name"], do="쪽이 열리자마자 다른 곳으로 넘어가는지 확인한 뒤 다시 검사하세요.")], None
        try:
            page.screenshot(path=str(shot), full_page=True, scale="css")
        except Exception:
            shot = None
        items += _findings(cfg, pg, width, data, nests, first)
        try:
            items += _links(page, st, pg, data, site, base)
            items += _empty(page, st, pg, data, base)
        except Exception as e:   # the page went away under the clicks; what was found so far still counts
            items.append(F("error", "P11", "누르기 검사를 끝내지 못했습니다.", None, (str(e).strip().splitlines() or ["?"])[0][:200],
                           pg["name"], do="쪽이 스스로 다른 곳으로 넘어가는지 확인한 뒤 다시 검사하세요."))
    return items, shot


def _map(site):
    fmap = C.read_map(site / "figma-map.json")
    if fmap is None:
        sys.exit(f"no figma-map.json in {site}: build the site first")
    return fmap


def _pick(fmap, pages):
    names = [p["name"] for p in fmap["pages"]]
    unknown = [n for n in pages or [] if n not in names]
    if unknown:
        sys.exit(f"no page {', '.join(unknown)} in figma-map.json (it has: {', '.join(names)})")
    return [p for p in fmap["pages"] if not pages or p["name"] in pages]


def check(cfg, site, report, pages=None, widths=None, offline=False, browser=None):
    """The post-build check. site: the folder with figma-map.json and the HTML; report: the folder the run folder is
    made in; pages: names to check (default: every page of the map); widths: px (default: the capture widths);
    offline: no request leaves the PC; browser: a name for `launch`, or a browser that is already running.
    Returns {"error": n, "warn": n, "info": n, "run": the run folder}."""
    from PIL import Image
    site = pathlib.Path(site).resolve()
    fmap = _map(site)
    todo = _pick(fmap, pages)
    widths = sorted(int(w) for w in (widths or cfg["widths"].values()))
    note_at = next((w for w in widths if C.band(cfg, w) == "pc"), widths[-1])
    firsts = {}
    for p in fmap["pages"]:
        firsts.setdefault(p["html"], p["name"])
    rd = C.run_dir(pathlib.Path(report).resolve(), "check")
    rows, shots, cache, n = [], {}, {}, 0
    with _serve(site) as base, _browser(browser) as br:
        head = [C.finding("info", "", f"검사한 브라우저: {br.browser_type.name} {br.version}")]
        for pg in todo:
            first = firsts[pg["html"]] == pg["name"]
            for w in widths:
                items, shot = _page(br, base, cfg, site, pg, w, offline, rd / f"shot_{pg['name']}_{w}.png", first,
                                    _nests(site, pg, cache), w == note_at)
                items = C.apply_exceptions(cfg, pg["name"], _cap(items))
                if shot:
                    shots.setdefault(pg["name"], []).append((w, shot.name))
                    with Image.open(shot) as im:
                        for it in items:
                            if it["box"] and it["level"] != "info":
                                n += 1
                                it["crop"] = C.crop(im, it["box"], rd / f"c{n:03d}.png", scale=SCALE)
                rows.append({"label": f"{pg['name']} · {w}px", "items": items})
    extra = "<h2>세 폭으로 본 화면</h2>" + "".join(
        f"<h3>{name}</h3><div class=shots>" + "".join(
            f"<figure><img src='{f}' alt='{name} {w}px'><figcaption>{w}px</figcaption></figure>" for w, f in got) + "</div>"
        for name, got in shots.items())
    counts = C.write_review(rd, f"만든 뒤 검사 · {site.name}", rows, head, extra)
    return dict(counts, run=rd)


def measure(cfg, site, pages=None, browser=None):
    """Each element's box on the `kind: screen` pages at the three capture widths, written into figma-map.json:
    [x, y, w, h] in CSS px from the page's top left, null where the element is missing or not rendered, and the
    page's `units` set to px. Document pages keep their stage boxes. Returns the map's path."""
    site = pathlib.Path(site).resolve()
    path = site / "figma-map.json"
    todo = [pg for pg in _pick(_map(site), pages) if pg["kind"] == "screen"]
    with _serve(site) as base, _browser(browser) as br:
        for pg in todo:
            ids = [e["id"] for e in pg["elements"]]
            for w in C.WIDTHS:
                with _open(br, base, cfg, pg, cfg["widths"][w]) as (page, st):
                    if "failed" in st:   # nulls would wipe the boxes of a page that merely did not open
                        sys.exit(f"{pg['name']}: could not open {pg['html']} ({st['failed']})")
                    boxes = page.evaluate(PROBE, {"mode": "boxes", "ids": ids})
                for e, box in zip(pg["elements"], boxes):
                    e["box"][w] = box
            pg["units"] = "px"
    C.write_map(path, cfg, todo)
    return path


# --- command line ---------------------------------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(prog="fth_check.py", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", required=True, help="the project's YAML")
    ap.add_argument("--site", help="the built site (default: the config's `out`)")
    ap.add_argument("--report", help="folder the run folder is made in (default: the config's `work`)")
    ap.add_argument("--pages", help="page names, comma separated (default: every page of the map)")
    ap.add_argument("--offline", action="store_true", help="let no request leave this PC")
    ap.add_argument("--measure", action="store_true", help="write the screens' px boxes into figma-map.json instead")
    ap.add_argument("--browser", help="chrome | msedge | chromium (default: the first that starts)")
    a = ap.parse_args(argv)
    cfg = C.load_config(a.config)
    site = C.folder(cfg, "out", a.site)
    pages = [s.strip() for s in a.pages.split(",") if s.strip()] if a.pages else None
    if a.measure:
        print(measure(cfg, site, pages, a.browser))
        return 0
    got = check(cfg, site, C.folder(cfg, "work", a.report), pages, None, a.offline, a.browser)
    return 1 if got["error"] else 0


if __name__ == "__main__":
    sys.exit(main())
