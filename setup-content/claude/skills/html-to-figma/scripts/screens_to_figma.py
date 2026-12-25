"""Put an app's screens on the Figma canvas as they are drawn, without an AI reading or drawing any of them.

  freeze <list.json | folder> --out DIR [--state FILE] [--width 390] [--window 844] [--font FROM=TO] [--shots] [--workers 4]
      opens every screen in an installed Edge or Chrome and writes one laid-out document per area to DIR: the area's sections
      below each other, their screens in rows of ten, everything named, every line of text ending where the browser ends it.
      Then it compares each element's place with the app's and tells what differs, and which fonts did not load.
      Screens that Figma has already and that did not change are left out; what changed or was added in an area that is
      there goes into a document of its own ("바뀐 화면 12-31"), which lands beside the old ones and touches none of them.
      `--font` gives a font another name in Figma, for one that the account does not have. `--shots` keeps pictures too.
  capture DIR ID
      sends the documents through Figma's page capture, one after the other. ID is what the tool `generate_figma_design`
      gives for the Figma file; each answer brings the next one, so one is enough. A stopped run goes on where it was.
  send DIR ADDRESS...
      the second way: posts one document to each address that the tool `html_to_figma` gave (called without a selector).

The list comes from the project: [{"name": "...", "url": "...", "section": "area/section", "width": 390}, ...]; `name` and
`url` are needed, and a `url` without a server is a file next to the list. A folder holds frozen pages instead:
`<area>/<section>/<name>.html`, as wide as `<meta name="viewport" content="width=1440">` says, else as `--width`.
`--state` is a browser state file (Playwright's storage_state: cookies and local storage) for pages behind a sign-in; it
is read, never copied. Run with `uv run --no-project --with playwright`.
"""
import argparse
import base64
import hashlib
import html
import json
import pathlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import prepare_page as pp

HERE = pathlib.Path(__file__).parent
MOST_BYTES = 45_000_000    # Figma takes 50 MB
GAP, PER_ROW = 80, 10
CAPTURE = "https://mcp.figma.com/mcp"
FOLDER = "http://screens.localhost/"   # pages on the disk under an address, answered in the browser itself: no port is opened
FILE = re.compile(r"⟪([0-9a-f]{16}\.\w+)⟫")
BOX = re.compile(r' data-box="[^"]*"')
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


def data_uri(p):
    data = p.read_bytes()
    return f"data:{pp.mime_of(p.name, data)};base64,{base64.b64encode(data).decode()}"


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
    got = page.evaluate((HERE / "freeze_page.js").read_text(encoding="utf-8"))
    t.append(time.perf_counter())
    shots = [files.keep(picture(page, i, what), "image/png") for i, what in enumerate(got["shots"])]
    if a.shots:
        page.screenshot(path=str(out / "shots" / f'{row["id"]}.png'), full_page=True, scale="css",
                        clip={"x": 0, "y": 0, "width": row["width"], "height": got["height"]})
    names = [files.get(page.context, u) for u in got["urls"]]
    lost = [u for u, d in zip(got["urls"], names) if not d]
    as_signed_in(page, a.saved)
    t.append(time.perf_counter())

    def fill(s):
        s = re.sub(r"⟪u:(\d+)⟫", lambda m: names[int(m[1])], s)
        s = re.sub(r"⟪s:(\d+)⟫", lambda m: shots[int(m[1])], s)
        for old, new in a.font:
            s = re.sub(r"font-family:(?:&quot;|[^;}])*", lambda m: re.sub(rf"(?<![\w-] )(?<![\w-]){re.escape(old)}(?=\s*(?:[\"',;]|&quot;|$))", new, m[0]), s)
        return s
    part = {**row, "html": fill(got["html"]), "styles": [fill(s) for s in got["styles"]], "faces": [fill(f) for f in got["faces"]],
            **{k: got[k] for k in ("fonts", "height", "paint")}, "notes": got["notes"] + [f"file not readable: {u}" for u in lost]}
    part["hash"] = hashlib.sha1(json.dumps([BOX.sub("", part["html"])] + [part[k] for k in ("styles", "faces", "height", "width", "paint")]).encode()).hexdigest()
    part["seconds"] = [round(b - a, 3) for a, b in zip(t, t[1:])]   # open and settle, freeze, pictures and files
    return part


def picture(page, i, what):
    """One element as a PNG, everything else hidden: what the import cannot draw."""
    clip = page.evaluate("""([i, what]) => {
      const find = (root) => root.querySelector(`[data-shot="${i}"]`) || [...root.querySelectorAll('*')].reduce((got, e) => got || (e.shadowRoot && find(e.shadowRoot)), null);
      const el = find(document), me = `[data-shot="${i}"]`, r = el.getBoundingClientRect();
      for (const root of new Set([document, el.getRootNode()])) {
        const st = document.createElement('style');
        st.className = 'shot-only';
        st.textContent = `html,body{background:none!important}*{visibility:hidden!important}${me}{visibility:visible!important}` + (what === 'element' ? `${me} *{visibility:visible!important}` : `${me}{border-radius:0!important;border-color:transparent!important;color:transparent!important}`);
        (root.head || root).append(st);
      }
      window.unhide = () => [document, el.getRootNode()].forEach((root) => root.querySelectorAll('.shot-only').forEach((e) => e.remove()));
      return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
    }""", [i, what])
    data = page.screenshot(clip=clip, full_page=True, omit_background=True)
    page.evaluate("unhide()")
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
    was added in the others, together; and a next one where the limit of bytes is reached."""
    known, out, size, held = {s["area"] for s in sent.values()}, {}, {}, {}
    for p in parts:
        p["area"] = p["section"].split("/")[0] or "화면"
        if sent.get(p["id"], {}).get("hash") == p["hash"]:
            continue
        title = n = f'바뀐 화면 {time.strftime("%m-%d")}' if p["area"] in known else p["area"]
        text = p["html"] + "".join(p["styles"] + p["faces"])
        names, more = set(FILE.findall(text)), 2
        while True:
            new = names - held.setdefault(n, set())
            bytes_ = len(text.encode()) + sum(len(files.data[f][0]) * 4 // 3 for f in new)
            if n not in out or size[n] + bytes_ <= MOST_BYTES:
                break
            n, more = f"{title} ({more})", more + 1
        out.setdefault(n, []).append(p)
        size[n] = size.get(n, 0) + bytes_
        held[n] |= new
    return out


def moved(page, at):
    """How many elements of each screen in this document stand elsewhere than in the app, and by how much at most."""
    page.goto(at, wait_until="load")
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


def load(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def store(path, what):
    path.write_text(json.dumps(what, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")


def cmd_freeze(a):
    out, began = pathlib.Path(a.out).resolve(), time.perf_counter()
    for d in ("_files", "shots"):
        (out / d).mkdir(parents=True, exist_ok=True)
    a.saved = load(pathlib.Path(a.state)) if a.state else {}
    a.font = [f.split("=", 1) for f in a.font]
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
    plan = []
    for i, (title, group) in enumerate(areas(parts, sent, files).items(), 1):
        f = out / f"area-{i:02}.html"
        text = pack(title, group)
        for name in set(FILE.findall(text)):
            (out / "_files" / name).write_bytes(files.data[name][0])
        f.write_text(FILE.sub(r"_files/\1", text), encoding="utf-8", newline="\n")
        plan.append({"file": f.name, "title": title, "screens": {p["id"]: {k: p[k] for k in ("hash", "name", "section", "area")} for p in group}})
    store(out / "plan.json", plan)
    if plan:
        with pp.browser() as b:
            page = served(b, out)
            off = {i: (n, most) for d in plan for i, n, most in moved(page, FOLDER + d["file"])}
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
    now = {r["id"] for r in rows}
    for what, names in (("changed since the upload", [p["name"] for p in parts if p["id"] in sent and sent[p["id"]]["hash"] != p["hash"]]),
                        ("in Figma but no longer in the list", [s["name"] for i, s in sent.items() if i not in now])):
        if names:
            print(f"  {what}: {', '.join(names)}")
    print(f"{len(parts)} of {len(rows)} screens frozen in {drawn - began:.1f} s, packed and checked in {time.perf_counter() - drawn:.1f} s; "
          f"{sum(len(d['screens']) for d in plan)} to upload in {len(plan)} document(s)")


def served(b, root, script=""):
    """A tab in which the documents of this folder have an address of their own, with `script` at the end of their head."""
    page = b.new_context(viewport={"width": 400, "height": 400}, device_scale_factor=2).new_page()
    page.set_default_timeout(180_000)

    def answer(route):
        p = on_disk(root, route.request.url)
        if p and p.suffix == ".html":
            route.fulfill(body=p.read_text(encoding="utf-8").replace("</head>", script + "</head>", 1), content_type="text/html; charset=utf-8")
        else:
            route.fulfill(path=p) if p else route.fulfill(status=404)
    page.route(FOLDER + "**", answer)
    return page


def waiting_for(out):
    """The documents not uploaded yet, and a function that notes one as uploaded."""
    sent = load(out / "sent.json")

    def arrived(d):
        sent.update(d["screens"])
        store(out / "sent.json", sent)
    return [d for d in load(out / "plan.json") if any(sent.get(i) != s for i, s in d["screens"].items())], arrived


def cmd_capture(a):
    out, began = pathlib.Path(a.out).resolve(), time.perf_counter()
    todo, arrived = waiting_for(out)
    left = list(todo)
    with pp.browser() as b:
        page, capture = served(b, out, f'<script src="{CAPTURE}/html-to-design/capture.js" async></script>'), a.id
        while left:
            d, t = left[0], time.perf_counter()
            end = urllib.parse.quote(f"{CAPTURE}/capture/{capture}/submit?bindVariables=true", safe="")
            with page.expect_response(lambda r: "/mcp/capture/" in r.url and r.request.method == "POST") as got:
                page.goto("about:blank")
                page.goto(f'{FOLDER}{d["file"]}#figmacapture={capture}&figmaendpoint={end}&figmadelay=300')
            answer = got.value.json() if got.value.ok else {"error": f"{got.value.status} {got.value.text()[:300]}"}
            print(f'  {d["title"]}: {len(d["screens"])} screens, {time.perf_counter() - t:.1f} s' + ("" if answer.get("success") else f" | {json.dumps(answer)[:300]}"))
            if not answer.get("success"):
                break
            arrived(left.pop(0))
            capture = answer.get("nextCaptureId")
            if not capture:
                break
    print(f"{len(todo) - len(left)} of {len(todo)} document(s) sent in {time.perf_counter() - began:.1f} s" + (f"; next capture ID: {capture}" if capture else ""))


def cmd_send(a):
    out, began = pathlib.Path(a.out).resolve(), time.perf_counter()
    todo, arrived = waiting_for(out)

    def post(job):
        d, address = job
        t = time.perf_counter()
        page = re.sub(r"_files/([0-9a-f]{16}\.\w+)", lambda m: data_uri(out / "_files" / m[1]), (out / d["file"]).read_text(encoding="utf-8"))
        req = urllib.request.Request(address, data=page.encode(), headers={"Content-Type": "text/html"})
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                answer = json.loads(r.read())
        except urllib.error.HTTPError as e:
            answer = {"error": f"{e.code} {e.read()[:300]!r}"}
        return d, answer, time.perf_counter() - t
    with ThreadPoolExecutor(8) as pool:
        for d, answer, s in pool.map(post, zip(todo, a.address)):
            print(f'  {d["title"]}: {len(d["screens"])} screens, {s:.1f} s' + ("" if answer.get("nodeIds") else f" | {json.dumps(answer)[:300]}"))
            if answer.get("nodeIds"):
                arrived(d)
    print(f"sent in {time.perf_counter() - began:.1f} s; {max(0, len(todo) - len(a.address))} document(s) still need an address")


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
    p.set_defaults(run=cmd_capture)
    p = sub.add_parser("send")
    p.add_argument("out")
    p.add_argument("address", nargs="+")
    p.set_defaults(run=cmd_send)
    a = ap.parse_args()
    a.run(a)


if __name__ == "__main__":
    main()
