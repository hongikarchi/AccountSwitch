"""Put an app's screens on the Figma canvas as they are drawn, without an AI reading or drawing any of them.

  freeze <list.json | folder> --out DIR [--state FILE] [--width 390] [--window 844] [--font FROM=TO] [--shots] [--workers 4]
      opens every screen in an installed Edge or Chrome and writes one laid-out document per area to DIR: the area's sections
      below each other, their screens in rows of ten, everything named, every line of text ending where the browser ends it.
      Then it compares each element's place with the app's and tells what differs, and which fonts did not load.
      Screens that Figma has already and that did not change are left out; what changed or was added in an area that is
      there goes into a document of its own ("바뀐 화면 12-31"), which lands beside the old ones and touches none of them.
      A font that Figma does not have gets the nearest one it has, and the lines that then leave their box are counted.
      `--font FROM=TO` chooses that font instead, and `--font X=X` says that this account has X. `--shots` keeps pictures too.
  capture DIR ID [--last arrived|lost]
      sends the documents through Figma's page capture, one after the other. ID is what the tool `generate_figma_design`
      gives for the Figma file; each answer brings the next one, so one is enough. A stopped run goes on where it was.
      `--last` says what became of an upload that got no answer, after asking the same tool with that upload's ID.

The list comes from the project: [{"name": "...", "url": "...", "section": "area/section", "width": 390}, ...]; `name` and
`url` are needed, and a `url` without a server is a file next to the list. A folder holds frozen pages instead:
`<area>/<section>/<name>.html`, as wide as `<meta name="viewport" content="width=1440">` says, else as `--width`.
`--state` is a browser state file (Playwright's storage_state: cookies and local storage) for pages behind a sign-in; it
is read, never copied. Run with `uv run --no-project --with playwright`.
"""
import argparse
import base64
import contextlib
import hashlib
import html
import json
import pathlib
import re
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

sys.dont_write_bytecode = True   # before the import below: no __pycache__ in the skill folder
import prepare_page as pp  # noqa: E402

HERE = pathlib.Path(__file__).parent
MOST_BYTES, MOST_LAYERS = 20_000_000, 14_000   # in one document: about a minute of Figma's work (50 MB is the most it takes)
LAYER_BYTES = 1_400   # what one layer adds to the upload, apart from pictures (900 to 1,500 were seen)
GAP, PER_ROW = 80, 10
CAPTURE = "https://mcp.figma.com/mcp"
FOLDER = "http://screens.localhost/"   # pages on the disk under an address, answered in the browser itself: no port is opened
FILE = re.compile(r"⟪([0-9a-f]{16}\.\w+)⟫")
LAYER = re.compile(r" data-box=|>(?=[^<]*[^<\s])")   # an element or a text
GOOGLE = ("https://fonts.googleapis.com/", "https://fonts.gstatic.com/")
# The families Figma gives every account, as its plugin API listed them on 2026-12-26; one that a person uploaded is not known here.
FIGMA = {re.sub(r"\s", "", n).lower(): n for n in (HERE / "figma-fonts.txt").read_text(encoding="utf-8").splitlines()}
# Fonts that Figma has and Google Fonts serves, so that their widths can be compared with the app's font.
NEAREST = {"mono": ["Roboto Mono", "JetBrains Mono", "Cousine"],
           "serif": ["Tinos", "Gelasio", "Source Serif 4"],
           "sans": ["Inter", "Roboto", "Arimo", "Open Sans", "Carlito"],
           "Korean serif": ["Noto Serif KR", "Gowun Batang"],
           "Korean sans": ["Noto Sans KR", "IBM Plex Sans KR", "Gothic A1"]}
FAMILIES = """() => {
  const out = {};
  for (const e of document.querySelectorAll('.screen *')) {
    if (!e.value && ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
    const list = getComputedStyle(e).fontFamily;
    out[list] ||= /[ㄱ-ㆎ가-힣]/.test(e.value || e.textContent);
  }
  return out;
}"""
SHEET = """(href) => new Promise((ok) => {
  const l = document.createElement('link');
  Object.assign(l, { rel: 'stylesheet', href, onload: () => ok(true), onerror: () => ok(false) });
  document.head.append(l);
})"""
# How much wider or narrower than the app's font each of these is, or null when it did not load.
WIDTHS = """async ([list, names]) => {
  const text = '다람쥐 헌 쳇바퀴에 타고파 0123456789 The quick brown fox jumps', pen = document.createElement('canvas').getContext('2d');
  const wide = async (f) => {
    const got = await Promise.all([400, 700].map((w) => document.fonts.load(`${w} 40px ${f}`, text).catch(() => [])));
    return [got.every((g) => g.length), ...[400, 700].map((w) => { pen.font = `${w} 40px ${f}`; return pen.measureText(text).width; })];
  };
  const [, a, b] = await wide(list);
  return Promise.all(names.map(async (n) => { const [there, x, y] = await wide(`"${n}"`); return there ? Math.abs(x / a - 1) + Math.abs(y / b - 1) : null; }));
}"""
# How high a line of each font is by itself, per pixel of size. Figma's import puts a text by it, not by the page's line.
LINE = """async (names) => Promise.all(names.map(async (n) => {
  await document.fonts.load(`100px "${n}"`, 'Ag').catch(() => []);
  const e = document.createElement('div');
  e.style.cssText = `all:initial;position:absolute;font:100px/normal "${n}",monospace`;
  e.textContent = 'Ag';
  document.body.append(e);
  const { width, height } = e.getBoundingClientRect();
  e.style.fontFamily = 'monospace';
  const there = e.getBoundingClientRect().width !== width;
  e.remove();
  return there ? height / 100 : null;
}))"""
# Figma has other files of these than Google Fonts does (read there on 2026-12-26, with some sixty others that agree).
LINE_THERE = {"Noto Sans KR": 1.2, "Noto Sans JP": 1.2, "NanumGothic": 1.0}
# The lines that go over the edge of their box when these fonts are drawn instead, per screen. A box as wide as its line grows
# with it, so the box around it counts. The line ends stay, as in Figma.
LEAVING = """async (to) => {
  const first = (e) => getComputedStyle(e).fontFamily.split(',')[0].replace(/["']/g, '').trim(), range = document.createRange(), out = [];
  const box = (n) => { range.selectNodeContents(n); return range.getBoundingClientRect(); };
  for (const screen of document.querySelectorAll('.screen')) {
    const lines = [], texts = document.createTreeWalker(screen, NodeFilter.SHOW_TEXT);
    for (let n; (n = texts.nextNode());) {
      const e = n.parentElement, r = n.data.trim() && !e.ownerSVGElement && box(n);
      if (!r || !r.width) continue;
      let block = e;
      while (getComputedStyle(block).display === 'inline') block = block.parentElement;
      let l = lines.at(-1);
      if (!l || l.block !== block || (r.top + r.bottom) / 2 > l.bottom) lines.push(l = { block, nodes: [], was: 0, left: r.left, right: r.right, bottom: r.bottom });
      l.nodes.push(n); l.was += r.width; l.left = Math.min(l.left, r.left); l.right = Math.max(l.right, r.right);
    }
    for (const l of lines) {
      let a = l.block;
      while (a !== screen && a.getBoundingClientRect().width - (l.right - l.left) < 1) a = a.parentElement;
      const b = a.getBoundingClientRect(), before = l.left - b.left, after = b.right - l.right, how = getComputedStyle(l.block).textAlign;
      l.free = /center/.test(how) ? 2 * Math.min(before, after) : /right|end/.test(how) ? before : after;
    }
    out.push([screen.id.slice(1), lines.filter((l) => l.free > -1)]);
  }
  for (const [e, name] of [...document.querySelectorAll('.screen *')].map((e) => [e, to[first(e)]])) if (name) e.style.fontFamily = `"${name}", "Noto Sans KR", sans-serif`;
  document.head.append(Object.assign(document.createElement('style'), { textContent: '.screen *{text-wrap-mode:nowrap!important}' }));
  document.body.getBoundingClientRect();
  await document.fonts.ready;
  return out.map(([id, lines]) => [id, lines.filter((l) => l.nodes.reduce((w, n) => w + box(n).width, -l.was) > l.free + 1).length]).filter((r) => r[1]);
}"""
QUIET = """() => new Promise((ok) => {
  let last = performance.now();
  const seen = new MutationObserver(() => { last = performance.now(); });
  seen.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const until = last + 5000;
  const look = () => performance.now() - last > 150 || performance.now() > until ? (seen.disconnect(), ok()) : setTimeout(look, 30);
  look();
})"""
SCROLL = """async () => {
  const step = innerHeight * 0.8;
  for (let y = step; y < document.documentElement.scrollHeight; y += step) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 40)); }
  scrollTo(0, 0);
  document.activeElement?.blur();
  for (const im of document.images) im.loading = 'eager';
  await Promise.all([...document.images].map((im) => im.decode().catch(() => {})));
  await document.fonts.ready;
  for (const a of document.getAnimations()) { try { a.finish(); } catch { a.pause(); a.currentTime = 0; } }
  const inner = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.clientWidth > innerWidth * 0.6 && e.clientHeight > innerHeight * 0.4);
  return Math.max(0, ...inner.map((e) => e.scrollHeight - e.clientHeight));
}"""


# Whether an eye sees no difference between two PNG pictures. A colour counts by as much as shows: a nearly clear pixel may have any.
ALIKE = """async (two) => {
  const [a, b] = await Promise.all(two.map(async (data) => {
    const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const pen = new OffscreenCanvas(im.width, im.height).getContext('2d', { willReadFrequently: true });
    pen.drawImage(im, 0, 0);
    return pen.getImageData(0, 0, im.width, im.height);
  }));
  const shown = (d, i) => (i % 4 === 3 ? d[i] : d[i] * d[i | 3] / 255);
  return a.width === b.width && a.height === b.height && a.data.every((_, i) => Math.abs(shown(a.data, i) - shown(b.data, i)) <= 2);
}"""


def read_list(where, width):
    """The rows of the list or folder, and the folder their files are in."""
    where = pathlib.Path(where).resolve()
    if where.is_dir():
        root = where
        pages = [p.relative_to(where) for p in where.rglob("*.html")]
        pages.sort(key=lambda p: [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", p.as_posix())])
        rows = [{"name": p.stem, "section": "/".join(p.parts[:-1]), "url": p.as_posix()} for p in pages]
    else:
        root, rows = where.parent, json.loads(where.read_text(encoding="utf-8"))
    for r in rows:
        r.setdefault("section", "")
        if "://" not in r["url"]:
            own = re.search(r"""<meta[^>]*viewport[^>]*width=(\d+)""", (root / r["url"]).read_text(encoding="utf-8", errors="replace")[:20_000])
            if own:
                r.setdefault("width", int(own[1]))
            r["url"] = FOLDER + urllib.parse.quote(r["url"])
        r.setdefault("width", width)
        r["id"] = hashlib.sha1(f'{r["section"]}/{r["name"]}'.encode()).hexdigest()[:8]
    if len({r["id"] for r in rows}) != len(rows):
        sys.exit("two screens have the same section and name")
    return rows, root


def on_disk(root, at):
    p = (root / urllib.parse.unquote(at[len(FOLDER):].split("?")[0].split("#")[0])).resolve()
    return p if p.is_relative_to(root) and p.is_file() else None


class Files:
    """The files the pages use and the pictures taken of them, each once, under a name made from what is in it."""

    def __init__(self, root):
        self.root, self.names, self.data = root, {}, {}

    def keep(self, data, kind):
        name = f'{hashlib.sha1(data).hexdigest()[:16]}.{kind.split("/")[-1].split("+")[0].split(";")[0]}'
        self.data[name] = (data, kind)
        return f"⟪{name}⟫"

    def get(self, ctx, at):
        if at.startswith("data:"):
            kind, _, data = at[5:].partition(";base64,")
            return self.keep(base64.b64decode(data), kind)
        if at not in self.names:
            if at.startswith(FOLDER):
                p = on_disk(self.root, at)
                data = p.read_bytes() if p else b""
            else:
                res = ctx.request.get(at)
                data = res.body() if res.ok else b""
            kind = pp.mime_of(at.split("?")[0].split("#")[0], data)
            # an unknown kind is most often the app's own page, sent for a picture that is not there
            self.names[at] = self.keep(data, kind) if data and kind != "application/octet-stream" else ""
        return self.names[at]


def new_tab(b, a):
    """One tab per worker, used for all its screens: a new one costs more time than the screen itself."""
    ctx = b.new_context(storage_state=a.state, reduced_motion="reduce", device_scale_factor=2, bypass_csp=True)
    ctx.set_default_timeout(90_000)

    def answer(route):
        p = on_disk(a.root, route.request.url)
        route.fulfill(path=p) if p else route.fulfill(status=404)
    ctx.route(FOLDER + "**", answer)

    def same_fonts(route):
        """Google answers one address in about twenty times with another cut of the font, a tenth of a pixel wider or narrower,
        and a screen that nobody touched would count as changed: the first answer is kept and always used."""
        p = a.sheets / f"{hashlib.sha1(route.request.url.encode()).hexdigest()[:16]}.css"
        if not p.exists():
            res = route.fetch()
            if not res.ok:
                return route.fulfill(response=res)
            with contextlib.suppress(FileExistsError), p.open("xb") as f:   # another tab may have been first
                f.write(res.body())
        route.fulfill(path=p, content_type="text/css; charset=utf-8", headers={"access-control-allow-origin": "*"})
    ctx.route(GOOGLE[0] + "**", same_fonts)
    page, waiting = ctx.new_page(), set()
    page.on("request", lambda r: waiting.add(r))
    page.on("requestfinished", lambda r: waiting.discard(r))
    page.on("requestfailed", lambda r: waiting.discard(r))
    return page, waiting


def as_signed_in(page, state):
    """What a screen left in the browser is taken back, so the next one starts as from the state file."""
    page.context.clear_cookies()
    page.context.add_cookies(state.get("cookies", []))
    page.evaluate("""(origins) => { try { localStorage.clear(); sessionStorage.clear();
      for (const o of origins) if (o.origin === location.origin) for (const e of o.localStorage) localStorage.setItem(e.name, e.value); } catch { /* a page without storage */ } }""",
                  state.get("origins", []))
    page.goto("about:blank")


def freeze_one(page, waiting, row, a, files, out):
    t = [time.perf_counter()]
    page.set_viewport_size({"width": row["width"], "height": a.window})
    waiting.clear()
    page.goto(row["url"], wait_until="load")
    until = time.perf_counter() + 10
    page.evaluate(QUIET)
    while waiting and time.perf_counter() < until:
        page.wait_for_timeout(50)
        page.evaluate(QUIET)
    more = page.evaluate(SCROLL)
    if more:   # a page that scrolls inside a box of its own: a window tall enough to show it whole
        page.set_viewport_size({"width": row["width"], "height": a.window + more})
        page.evaluate(SCROLL)
    t.append(time.perf_counter())
    got = page.evaluate((HERE / "freeze-page.js").read_text(encoding="utf-8"))
    t.append(time.perf_counter())
    shots = [picture(page, i, what) for i, what in enumerate(got["shots"])]
    if a.shots:
        page.screenshot(path=str(out / "shots" / f'{row["id"]}.png'), full_page=True, scale="css",
                        clip={"x": 0, "y": 0, "width": row["width"], "height": got["height"]})
    names = [files.get(page.context, u) for u in got["urls"]]
    lost = [u for u, d in zip(got["urls"], names) if not d]
    as_signed_in(page, a.saved)
    shots = [files.keep(first_taken(page, data, out / "_pictures", f'{row["id"]}-{i}'), "image/png") for i, data in enumerate(shots)]
    t.append(time.perf_counter())

    def fill(s):
        s = re.sub(r"⟪u:(\d+)⟫", lambda m: names[int(m[1])], s)
        return re.sub(r"⟪s:(\d+)⟫", lambda m: shots[int(m[1])], s)
    part = {**row, "html": fill(got["html"]), "styles": [fill(s) for s in got["styles"]], "faces": [fill(f) for f in got["faces"]],
            **{k: got[k] for k in ("fonts", "height", "paint")}, "notes": got["notes"] + [f"file not readable: {u}" for u in lost]}
    part["hash"] = hashlib.sha1(json.dumps([fill("\n".join(sorted(got["seen"]))), shots, *(part[k] for k in ("faces", "height", "width", "paint"))]).encode()).hexdigest()
    part["seconds"] = [round(b - a, 3) for a, b in zip(t, t[1:])]   # open and settle, freeze, pictures and files
    return part


def picture(page, i, what):
    """One element as a PNG, everything else hidden: what the import cannot draw. A canvas gave its own already."""
    if what.startswith("data:"):
        return base64.b64decode(what.partition(",")[2])
    clip = page.evaluate("""([i, what]) => {
      const find = (root) => root.querySelector(`[data-shot="${i}"]`) || [...root.querySelectorAll('*')].reduce((got, e) => got || (e.shadowRoot && find(e.shadowRoot)), null);
      const el = find(document), me = `[data-shot="${i}"]`, r = el.getBoundingClientRect();
      for (const root of new Set([document, el.getRootNode()])) {
        const st = document.createElement('style');
        st.className = 'shot-only';
        st.textContent = `html,body{background:none!important}*{visibility:hidden!important}${me}{visibility:visible!important}` + ({ element: `${me} *{visibility:visible!important}`, background: `${me}{border-radius:0!important;border-color:transparent!important;color:transparent!important}`,
          words: `${me}{background:none!important;border-color:transparent!important;box-shadow:none!important}`,
          sign: `${me}{background:none!important;border-color:transparent!important;box-shadow:none!important;color:transparent!important;-webkit-text-fill-color:transparent!important}` })[what];
        (root.head || root).append(st);
      }
      window.unhide = () => [document, el.getRootNode()].forEach((root) => root.querySelectorAll('.shot-only').forEach((e) => e.remove()));
      return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
    }""", [i, what])
    data = page.screenshot(clip=clip, full_page=True, omit_background=True)
    page.evaluate("unhide()")
    return data


def first_taken(page, data, kept, name):
    """The picture of this place as it was first taken, while no eye sees a difference. Chrome on a Mac draws its own controls a
    hair differently each time (some pixels by 1 of 255, 2026-12-26), and a screen that nobody touched would count as changed.
    One that does look different is kept beside the first, so that a change taken back is known again."""
    own = kept / f"{name}-{hashlib.sha1(data).hexdigest()[:16]}.png"
    if not own.exists():
        for was in map(pathlib.Path.read_bytes, sorted(kept.glob(f"{name}-*.png"))):
            if page.evaluate(ALIKE, [base64.b64encode(d).decode() for d in (was, data)]):
                return was
        own.write_bytes(data)
    return data


def pack(title, parts):
    """An area: its sections below each other, each with its screens in rows of ten in the list's order. Every style and font
    is there once. Names stand on the elements for the layers and above them to be read, as Figma shows no names inside a frame."""
    styles, faces, body, y, widest = {}, {}, [], GAP, 0

    def words(text, x, y, size):
        return f'<div style="position:absolute;left:{x}px;top:{y}px;font:700 {size}px/{size * 1.5:g}px Noto Sans KR,sans-serif;color:#333;white-space:nowrap">{html.escape(text)}</div>'
    for name in dict.fromkeys(p["section"] for p in parts):
        inside, top, wide = [words(name or title, GAP, GAP // 2, 48)], GAP * 2, 0
        own = [p for p in parts if p["section"] == name]
        for row in (own[i:i + PER_ROW] for i in range(0, len(own), PER_ROW)):
            x = GAP
            for p in row:
                for f in p["faces"]:
                    faces.setdefault(f)
                names = [styles.setdefault(s, f"c{len(styles)}") for s in p["styles"]]
                screen = re.sub(r"§(\d+)§", lambda m: names[int(m[1])], p["html"])
                inside.append(words(p["name"], x, top, 20) + f'<div class="screen" id="s{p["id"]}" aria-label="{html.escape(p["name"])}" style="position:absolute;left:{x}px;top:{top + 40}px;'
                              f'contain:layout;overflow:hidden;width:{p["width"]}px;height:{p["height"]}px;background:{p["paint"]}">{screen}</div>')
                x += p["width"] + GAP
            top, wide = top + 40 + max(p["height"] for p in row) + GAP, max(wide, x)
        body.append(f'<div aria-label="{html.escape(name or title)}" style="position:absolute;left:{GAP}px;top:{y}px;width:{wide}px;height:{top}px;background:#e6e6e6">{"".join(inside)}</div>')
        y, widest = y + top + GAP, max(widest, wide)
    css = "".join(f"@font-face{{{f}}}" for f in faces) + "body{margin:0}" + "".join(f".{c}{{{s}}}" for s, c in styles.items())
    return (f'<!doctype html><html><head><meta charset="utf-8"><title>{html.escape(title)}</title><style>{css}</style></head>'
            f'<body style="position:relative;width:{widest + GAP * 2}px;height:{y}px;background:#f5f5f5">{"".join(body)}</body></html>')


def areas(parts, sent, files):
    """What goes into one document each: an area (the first part of the section) that Figma does not have yet; what changed or
    was added in the others, together. Where a limit is reached the next document begins, and they are numbered (1/2)."""
    known, docs = {s["area"] for s in sent.values()}, {}
    for p in parts:
        p["area"] = p["section"].split("/")[0] or "화면"
        if sent.get(p["id"], {}).get("hash") == p["hash"]:
            continue
        mine = {n: len(files.data[n][0]) * 4 // 3 for n in FILE.findall(p["html"] + "".join(p["styles"]))}
        layers = len(LAYER.findall(p["html"]))
        size = layers * LAYER_BYTES
        some = docs.setdefault(f'바뀐 화면 {time.strftime("%m-%d")}' if p["area"] in known else p["area"], [])
        if not some or some[-1]["size"] + size + sum({**some[-1]["files"], **mine}.values()) > MOST_BYTES or some[-1]["layers"] + layers > MOST_LAYERS:
            some.append({"parts": [], "size": 0, "layers": 0, "files": {}})
        d = some[-1]
        d["parts"].append(p)
        d["size"], d["layers"], d["files"] = d["size"] + size, d["layers"] + layers, {**d["files"], **mine}
    return {t + (f" ({i}/{len(some)})" if len(some) > 1 else ""): d["parts"] for t, some in docs.items() for i, d in enumerate(some, 1)}


def moved(page):
    """How many elements of each screen in this document stand elsewhere than in the app, and by how much at most."""
    return page.evaluate("""async () => {
      await document.fonts.ready;
      return [...document.querySelectorAll('.screen')].map((s) => {
        const o = s.getBoundingClientRect();
        const off = [...s.querySelectorAll('[data-box]')].map((e) => {
          const b = e.getBoundingClientRect(), was = e.dataset.box.split(' ').map(Number);
          return Math.max(...[b.x - o.x, b.y - o.y, b.width, b.height].map((v, i) => Math.abs(v - was[i])));
        }).filter((d) => d > 2);   // `line-height: normal` written in pixels moves a line by up to 2
        return [s.id.slice(1), off.length, Math.round(Math.max(0, ...off))];
      }).filter((r) => r[1]);
    }""")


def first(families):
    return families.split(",")[0].strip(" \"'")


def in_figma(page, families, korean, fonts):
    """The font Figma is to use where the page asks for these: the app's own first one, when Figma has it, else the nearest."""
    name = first(families)
    own = FIGMA.get(re.sub(r"\s", "", name).lower())
    if name not in fonts and not own:
        ends = name + " " + families.split(",")[-1]
        kind = "mono" if re.search(r"mono|consol|courier|code", ends, re.I) else "serif" if re.search(r"(?<!sans-)(?<!sans )serif|batang|바탕|myeongjo|명조|georgia|times", ends, re.I) else "sans"
        some = NEAREST[f"Korean {kind}" if korean and kind != "mono" else kind]
        page.evaluate(SHEET, google(some))
        by = [(w, n) for w, n in zip(page.evaluate(WIDTHS, [families, some]), some) if w is not None]
        own = min(by)[1] if by else some[0]
    return fonts.setdefault(name, own)


def google(names):
    return f"{GOOGLE[0]}css2?" + "&".join(f"family={urllib.parse.quote_plus(n)}:wght@400;700" for n in sorted(set(names))) + "&display=block"


def load(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def store(path, what):
    path.write_text(json.dumps(what, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")


def cmd_freeze(a):
    out, began = pathlib.Path(a.out).resolve(), time.perf_counter()
    a.sheets = out / "_fonts"
    for d in ("_files", "shots", "_fonts", "_pictures"):
        (out / d).mkdir(parents=True, exist_ok=True)
    a.saved = load(pathlib.Path(a.state)) if a.state else {}
    settled(out)
    rows, a.root = read_list(a.screens, a.width)
    sent, files = load(out / "sent.json"), Files(a.root)

    def share(k):
        done, tab = [], None
        with pp.browser() as b:
            for i in range(k, len(rows), a.workers):
                try:
                    tab = tab or new_tab(b, a)
                    done.append(freeze_one(*tab, {**rows[i], "order": i}, a, files, out))
                except Exception as e:
                    print(f'  FAILED {rows[i]["name"]}: {str(e).splitlines()[0]}')
                    if tab:
                        tab[0].context.close()
                    tab = None
        return done
    with ThreadPoolExecutor(a.workers) as pool:
        parts = sorted((p for some in pool.map(share, range(min(a.workers, len(rows)))) for p in some), key=lambda p: p["order"])
    drawn = time.perf_counter()
    for f in out.glob("area-*.html"):
        f.unlink()
    plan, replaced = [], {}
    for i, (title, group) in enumerate(areas(parts, sent, files).items(), 1):
        f = out / f"area-{i:02}.html"
        text = pack(title, group)
        for name in set(FILE.findall(text)):
            (out / "_files" / name).write_bytes(files.data[name][0])
        f.write_text(FILE.sub(r"_files/\1", text), encoding="utf-8", newline="\n")
        plan.append({"file": f.name, "title": title, "screens": {p["id"]: {k: p[k] for k in ("hash", "name", "section", "area")} for p in group}})
    store(out / "plan.json", plan)
    known, off, leaving = load(out / "fonts.json"), {}, {}
    fonts, lines = {**known.get("names", {}), **dict(f.split("=", 1) for f in a.font)}, {**known.get("lines", {}), **LINE_THERE}
    if plan:
        with pp.browser() as b:
            page = served(b, out, GOOGLE)
            for d in plan:
                page.goto(FOLDER + d["file"], wait_until="load")
                off.update({i: (n, most) for i, n, most in moved(page)})
                every = {first(f): in_figma(page, f, korean, fonts) for f, korean in page.evaluate(FAMILIES).items()}
                to = {f: t for f, t in every.items() if f != t}
                if to:
                    page.evaluate(SHEET, google(to.values()))
                names = [t for t in set(every.values()) if t not in lines]
                lines.update(zip(names, page.evaluate(LINE, names)))
                if to:
                    leaving.update(dict(page.evaluate(LEAVING, to)))
                replaced.update(to)
        store(out / "fonts.json", {"names": fonts, "lines": lines})
        for p in parts:
            if p["id"] in off:
                p["notes"].append("{} elements stand elsewhere in the frozen copy, by up to {} px".format(*off[p["id"]]))
    for p in parts:
        print(f'  {p["name"]} {p["width"]}x{p["height"]} {" ".join(map(str, p["seconds"]))} s')

    def on(which):
        names = [p["name"] for p in parts if which(p)]
        return f"({len(names)} screens: {', '.join(names[:3])}{' ...' if len(names) > 3 else ''})"
    for note in dict.fromkeys(n for p in parts for n in p["notes"]):
        print(f"  NOTE {note} {on(lambda p: note in p['notes'])}")
    for font in dict.fromkeys(tuple(f) for p in parts for f in p["fonts"]):
        where = on(lambda p: list(font) in p["fonts"])
        print(f"  FONT {font[0]} is this computer's, not the app's: whoever has no such font sees another one {where}" if font[1] == "installed" else
              f"  FONT {font[0]} DID NOT LOAD, {font[1]} was drawn: widths and line ends are not the app's. Make it load and freeze again {where}")
    for f, t in replaced.items():
        print(f"  FONT {f} becomes {t} in Figma")
    if replaced:
        print(f"  {sum(leaving.values())} lines leave their box with Figma's fonts" + (" " + on(lambda p: p["id"] in leaving) if leaving else ""))
    now = {r["id"] for r in rows}
    for what, names in (("changed since the upload", [p["name"] for p in parts if p["id"] in sent and sent[p["id"]]["hash"] != p["hash"]]),
                        ("in Figma but no longer in the list", [s["name"] for i, s in sent.items() if i not in now])):
        if names:
            print(f"  {what}: {', '.join(names)}")
    print(f"{len(parts)} of {len(rows)} screens frozen in {drawn - began:.1f} s, packed and checked in {time.perf_counter() - drawn:.1f} s; "
          f"{sum(len(d['screens']) for d in plan)} to upload in {len(plan)} document(s)")


def served(b, root, may, script=""):
    """A tab in which the documents of this folder have an address of their own, with `script` at the end of their head.
    Nothing else can be asked for, but what begins as one of `may`."""
    page = b.new_context(viewport={"width": 400, "height": 400}, device_scale_factor=2).new_page()
    page.set_default_timeout(180_000)

    def answer(route):
        at = route.request.url
        p = on_disk(root, at) if at.startswith(FOLDER) else None
        if p and p.suffix == ".html":
            route.fulfill(body=p.read_text(encoding="utf-8").replace("</head>", script + "</head>", 1), content_type="text/html; charset=utf-8")
        elif p:
            route.fulfill(path=p)
        else:
            route.continue_() if at.startswith(may) else route.abort()
    page.route("**/*", answer)
    return page


def arrived(out, d):
    """What Figma has now, and that no snapshot of it was taken yet (figma_changes.py)."""
    store(out / "sent.json", {**load(out / "sent.json"), **d["screens"]})
    was = load(out / "figma-was.json")
    store(out / "figma-was.json", {**was, "waiting": [*was.get("waiting", []), {"title": d["title"], "keys": list(d["screens"]), "t": time.time()}]})


def settled(out, last=None):
    """Stops while it is open whether Figma has an upload that got no answer: sent again it would be there twice."""
    was = load(out / "open.json")
    if was and last not in ("arrived", "lost"):
        sys.exit(f'"{was["title"]}" was sent and got no answer, so it may be in Figma. Ask generate_figma_design with the captureId {was["id"]} '
                 "(this is not counted), then run: capture DIR NEW-ID --last arrived, or --last lost when it did not complete")
    if was and last == "arrived":
        arrived(out, was)
    (out / "open.json").unlink(missing_ok=True)


def renamed(body, fonts, lines):
    """The same upload with Figma's fonts named in it. Sizes, places and line ends stay as the app's own font made them: a text
    is moved up or down by as much as the import, which goes by the font's own line, would set it wrong."""
    def walk(o):
        if isinstance(o, list):
            return [walk(v) for v in o]
        if isinstance(o, dict):
            look = o.get("styles") or {}
            new = {k: walk(v) for k, v in o.items()}
            name = first(look.get("fontFamily", ""))
            own = lines.get(fonts.get(name, name))
            size, line = (float(look.get(k, d).removesuffix("px")) for k, d in (("fontSize", "16px"), ("lineHeight", "0px")))   # what is as in an empty page is left out
            for c in new.get("childNodes", []) if own and size and line else []:
                if c.get("rect") and (c.get("nodeType") == 3 or c.get("tag") == "BR"):
                    c["rect"]["y"] += (c["rect"]["height"] - line * (c.get("lineCount", 1) - 1) - own * size) / 2
            if name in fonts:
                new["styles"]["fontFamily"] = f'"{fonts[name]}"'
            return new
        if isinstance(o, str) and "font-family:" in o:   # in a vector picture
            return re.sub(r"font-family:\s*((?:&quot;|[^;}\"<])*)", lambda m: f"font-family:'{fonts[f]}'" if (f := first(m[1].replace("&quot;", '"'))) in fonts else m[0], o)
        return o
    outer = json.loads(body)
    inner = walk(json.loads(outer["payload"]))
    inner["fonts"] = {k: v for k, v in (inner.get("fonts") or {}).items() if k not in {f.lower() for f in fonts}}
    return json.dumps({**outer, "payload": json.dumps(inner, ensure_ascii=False)}, ensure_ascii=False)


def upload(page, d, capture, fonts, lines):
    """Opens one document with Figma's script in it and passes on what that sends. Figma's answer, or None when none came: the
    script gives up after a minute, while Figma goes on with a large document, so the wait is here."""
    got = []

    def submit(route):
        body = renamed(route.request.post_data, fonts, lines)
        for _ in range(5):
            try:
                res = route.fetch(post_data=body, timeout=600_000)
            except Exception:
                got.append(None)
                break
            try:
                answer = res.json()
            except ValueError:
                answer = {}
            if res.status == 429 and answer.get("retry_after_seconds"):
                time.sleep(answer["retry_after_seconds"])
                continue
            # a server that gave up in between says nothing about what the one behind it did
            got.append(None if res.status >= 500 else {**answer, "status": res.status})
            break
        else:
            got.append({"status": 429, "error": "still too many at once"})
        route.abort()
    page.unroute("**/mcp/capture/**")
    page.route("**/mcp/capture/**", submit)
    end = urllib.parse.quote(f"{CAPTURE}/capture/{capture}/submit?bindVariables=false", safe="")
    page.goto("about:blank")
    page.goto(f'{FOLDER}{d["file"]}#figmacapture={capture}&figmaendpoint={end}&figmadelay=300')
    until = time.perf_counter() + 180
    while not got and time.perf_counter() < until:
        page.wait_for_timeout(50)
    return got[0] if got else {"error": "Figma's script sent nothing"}


def cmd_capture(a):
    out, began, capture = pathlib.Path(a.out).resolve(), time.perf_counter(), a.id
    settled(out, a.last)
    sent, known, plan = load(out / "sent.json"), load(out / "fonts.json"), load(out / "plan.json")
    log = out / "changes.jsonl"
    picked = {r["at"]["key"] for r in map(json.loads, log.read_text(encoding="utf-8").splitlines()) if r.get("at") and r["html"] == "todo"} if log.exists() else set()
    if any(i in picked for d in plan for i in d["screens"]):
        sys.exit("changes made in Figma were picked for these screens and are not seen in the code yet: figma_changes.py check")
    if any(0 < sum(sent.get(i) == s for i, s in d["screens"].items()) < len(d["screens"]) for d in plan):
        sys.exit("some of these screens are in Figma already: run freeze again")
    fonts, lines = {f: t for f, t in known.get("names", {}).items() if f != t}, known.get("lines", {})
    todo = [d for d in plan if any(sent.get(i) != s for i, s in d["screens"].items())]
    done = 0
    with pp.browser() as b:
        page = served(b, out, CAPTURE, f'<script src="{CAPTURE}/html-to-design/capture.js" async></script>')
        for d in todo:
            t = time.perf_counter()
            store(out / "open.json", {"id": capture, **d})
            answer = upload(page, d, capture, fonts, lines)
            if answer is None:
                settled(out)
            (out / "open.json").unlink()
            if not answer.get("success"):
                # the answer also holds an address that opens the file to whoever has it: only the reason is shown
                print(f'  NOT SENT {d["title"]}: ' + " ".join(str(answer[k]) for k in ("status", "errorCode", "error", "message") if answer.get(k))[:300])
                break
            arrived(out, d)
            print(f'  {d["title"]}: {len(d["screens"])} screens, {time.perf_counter() - t:.1f} s, sent as {capture}')
            done, capture = done + 1, answer.get("nextCaptureId")
            if not capture:
                break
    print(f"{done} of {len(todo)} document(s) sent in {time.perf_counter() - began:.1f} s" + (f"; next capture ID: {capture}" if done and capture else ""))
    if load(out / "figma-was.json").get("waiting"):
        print("NEXT, before anyone edits there: the snapshot, with figma_changes.py read")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("freeze")
    p.add_argument("screens")
    p.add_argument("--out", required=True)
    p.add_argument("--state")
    p.add_argument("--width", type=int, default=390)
    p.add_argument("--window", type=int, default=844)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--font", action="append", default=[], metavar="FROM=TO")
    p.add_argument("--shots", action="store_true")
    p.set_defaults(run=cmd_freeze)
    p = sub.add_parser("capture")
    p.add_argument("out")
    p.add_argument("id")
    p.add_argument("--last", choices=["arrived", "lost"])
    p.set_defaults(run=cmd_capture)
    a = ap.parse_args()
    a.run(a)


if __name__ == "__main__":
    main()
