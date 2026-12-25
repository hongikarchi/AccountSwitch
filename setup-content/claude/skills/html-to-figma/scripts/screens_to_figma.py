"""Put an app's screens on the Figma canvas as they are drawn, without an AI reading or drawing any of them.

  freeze <list.json | folder> --out DIR [--state FILE] [--width 390] [--window 844] [--workers 4] [--shots] [--finish]
      opens every screen in an installed Edge or Chrome and writes it to DIR/screens (below), then packs the screens that
      changed since their last upload into documents for `html_to_figma`: one Figma frame per section with its screens in
      rows of ten, or with `--finish` one frame per screen and what finish_screens.js needs.
      `--shots` also keeps a picture of each screen in DIR/shots.
  send DIR ADDRESS...
      posts one packed document to each address `html_to_figma` gave, several at once, and notes what arrived.
  finish-js --page ID [--font "Noto Sans KR"]
      prints the script for `use_figma` that names, places and checks what arrived on that page (after `--finish`).

The list comes from the project: [{"name": "...", "url": "...", "section": "...", "width": 390}, ...]; `name` and `url`
are needed, and a `url` without a server is a file next to the list. A folder holds frozen pages instead:
`<section>/<name>.html`, as wide as `<meta name="viewport" content="width=1440">` says, else as `--width`.
DIR/screens is such a folder again, for whatever takes the screens further: `<section>/<name>.html` with every element's
place, size and lines of text on it (measure_page.js), fonts and pictures once in `_files`, and `index.json`, a list as
above with each screen's height, hash, place on the canvas, fonts and notes.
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
FRAMES = 20                # html_to_figma makes at most this many frames of one document
MOST_BYTES = 45_000_000    # its limit is 50 MB
GAP, PER_ROW = 80, 10      # on the canvas, as in finish_screens.js
FOLDER = "http://screens.localhost/"   # pages on the disk under an address, answered in the browser itself: no port is opened
FILE = re.compile(r"⟪([0-9a-f]{16}\.\w+)⟫")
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


def safe(name):
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name).strip(". ")[:80] or "_"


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
        r["file"] = "/".join([safe(r["section"])] * bool(r["section"]) + [safe(r["name"]) + ".html"])
    if len({r["id"] for r in rows}) != len(rows):
        sys.exit("two screens have the same section and name")
    taken = [r["file"].lower() for r in rows]
    for r in rows:
        if taken.count(r["file"].lower()) > 1:
            r["file"] = r["file"][:-5] + f' {r["id"]}.html'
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

    def uri(self, name):
        data, kind = self.data[name]
        return f"data:{kind};base64,{base64.b64encode(data).decode()}"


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
        return re.sub(r"⟪s:(\d+)⟫", lambda m: shots[int(m[1])], s)
    part = {**row, "html": fill(got["html"]), "styles": [fill(s) for s in got["styles"]], "faces": [fill(f) for f in got["faces"]],
            **{k: got[k] for k in ("rows", "texts", "fonts", "height", "paint")}, "notes": got["notes"] + [f"file not readable: {u}" for u in lost]}
    part["hash"] = hashlib.sha1(json.dumps([part[k] for k in ("html", "styles", "faces", "height", "width", "paint", "name", "section")]).encode()).hexdigest()
    path = a.screens_dir / row["file"]
    if a.was.get(row["id"]) != part["hash"] or not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(screen_page(part), encoding="utf-8", newline="\n")
        for name in FILE.findall(part["html"] + "".join(part["styles"] + part["faces"])):
            if not (a.screens_dir / "_files" / name).exists():
                (a.screens_dir / "_files" / name).write_bytes(files.data[name][0])
        page.goto(path.as_uri())
        found = page.evaluate((HERE / "measure_page.js").read_text(encoding="utf-8"))
        path.write_text(screen_page(part, found), encoding="utf-8", newline="\n")
        off = [max(abs(x - y) for x, y in zip(app, copy[0])) for app, copy in zip(got["boxes"], found) if app and copy]
        off = [d for d in off if d > 1]
        if off:
            part["notes"].append(f"{len(off)} elements stand elsewhere in the frozen copy, by up to {max(off):.0f} px")
    t.append(time.perf_counter())
    part["seconds"] = [round(b - a, 3) for a, b in zip(t, t[1:])]   # open and settle, freeze, pictures and files, own work and measuring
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


def sections_of(parts, placed=False):
    """The style sheet of these screens, every style and font once, and one element per screen."""
    styles, faces, out = {}, {}, []
    for p in parts:
        for f in p["faces"]:
            faces.setdefault(f, None)
        names = [styles.setdefault(s, f"c{len(styles)}") for s in p["styles"]]
        body = re.sub(r"§(\d+)§", lambda m: names[int(m[1])], p["html"])
        at = f'absolute;left:{p["place"][0]}px;top:{p["place"][1]}px' if placed else "relative"
        out.append(f'<section class="screen" aria-label="{html.escape(p["name"])}⟦@{p["id"]}⟧" style="position:{at};contain:layout;overflow:hidden;'
                   f'width:{p["width"]}px;height:{p["height"]}px;background:{p["paint"]}">{body}</section>')
    return "".join(f"@font-face{{{f}}}" for f in faces) + "body{margin:0}" + "".join(f".{c}{{{s}}}" for s, c in styles.items()), out


def document(css, body, head=""):
    return f'<!doctype html><html><head><meta charset="utf-8">{head}<style>{css}</style></head><body>{body}</body></html>'


def screen_page(p, found=None):
    """One frozen screen as a page of its own, `found` (measure_page.js) on its elements."""
    def box(m):
        if not found:
            return f' data-box="{m[1]}"'
        at, lines = found[int(m[1])]
        flat = ";".join(" ".join(f"{v:g}" for v in line) for line in lines)
        return f' data-box="{" ".join(f"{v:g}" for v in at)}"' + (f' data-lines="{flat}"' if flat else "")
    css, (body,) = sections_of([p])
    data = json.dumps({k: p[k] for k in ("id", "name", "section", "hash", "width", "height", "rows", "texts")}, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    page = document(css, f'{body}<script type="application/json" id="screen">{data}</script>',
                    f'<meta name="viewport" content="width={p["width"]}"><title>{html.escape(p["name"])}</title>')
    return FILE.sub(lambda m: "../" * p["file"].count("/") + "_files/" + m[1], re.sub(r' data-box="⟪b:(\d+)⟫"', box, page))


def lay_out(parts):
    """Where each screen stands in its section: rows of ten, in the list's order. Returns the sections' sizes."""
    size = {}
    for name in dict.fromkeys(p["section"] for p in parts):
        y, most = GAP, 0
        own = [p for p in parts if p["section"] == name]
        for row in (own[i:i + PER_ROW] for i in range(0, len(own), PER_ROW)):
            x = GAP
            for p in row:
                p["place"] = [x, y]
                x += p["width"] + GAP
            y, most = y + max(p["height"] for p in row) + GAP, max(most, x)
        size[name] = (most, y)
    return size


def pack(parts, files, finish):
    """One document for html_to_figma. For finishing, a frame per screen and a last one with the data; else a frame per
    section, with nothing in the names but the names."""
    if finish:
        css, screens = sections_of(parts)
        data = json.dumps({p["id"]: {k: p[k] for k in ("order", "name", "section", "hash", "rows", "texts")} for p in parts}, ensure_ascii=False, separators=(",", ":"))
        screens.append('<section class="screen" aria-label="⟦data⟧" style="width:400px;height:100px;overflow:hidden;background:#fff"><pre style="margin:0;'
                       f'width:400px;font:8px/10px Inter;white-space:pre-wrap;overflow-wrap:anywhere">{html.escape(data)}</pre></section>')
        page = document(css, "".join(screens))
    else:
        size = lay_out(parts)
        css, screens = sections_of(parts, placed=True)
        page = re.sub(r"⟦@?\w*⟧", "", document(css, "".join(
            f'<div class="screen" aria-label="{html.escape(name or "화면")}" style="position:relative;width:{w}px;height:{h}px;background:#e6e6e6">'
            + "".join(s for s, p in zip(screens, parts) if p["section"] == name) + "</div>" for name, (w, h) in size.items())).replace('<section class="screen"', "<section"))
    return FILE.sub(lambda m: files.uri(m[1]), re.sub(r' data-box="⟪b:\d+⟫"', "", page))


def batches(parts, files, finish):
    """As many screens to a document as its limits of frames and bytes allow, in the list's order."""
    out, size, held = [[]], 0, set()
    for p in parts:
        text = p["html"] + "".join(p["styles"] + p["faces"])
        new = {n: len(files.data[n][0]) * 4 // 3 for n in set(FILE.findall(text)) - held}
        frames = len(out[-1]) + 2 if finish else len({q["section"] for q in out[-1]} | {p["section"]})
        if out[-1] and (frames > FRAMES or size + len(text) + sum(new.values()) > MOST_BYTES):
            out.append([])
            size, held = 0, set()
            new = {n: len(files.data[n][0]) * 4 // 3 for n in set(FILE.findall(text))}
        out[-1].append(p)
        size += len(text.encode()) + sum(new.values())
        held |= set(new)
    return [b for b in out if b]


def load(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def cmd_freeze(a):
    out, began = pathlib.Path(a.out).resolve(), time.perf_counter()
    a.screens_dir = out / "screens"
    for d in (out / "shots", a.screens_dir / "_files"):
        d.mkdir(parents=True, exist_ok=True)
    a.saved = load(pathlib.Path(a.state)) if a.state else {}
    rows, a.root = read_list(a.screens, a.width)
    a.was = {r["id"]: r["hash"] for r in load(a.screens_dir / "index.json") or []}
    sent, files = load(out / "uploaded.json"), Files(a.root)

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
    lay_out(parts)
    (a.screens_dir / "index.json").write_text("[\n" + ",\n".join(json.dumps({"name": p["name"], "section": p["section"], "url": p["file"], **{k: p[k] for k in (
        "width", "height", "id", "hash", "place", "fonts", "notes")}}, ensure_ascii=False) for p in parts) + "\n]\n", encoding="utf-8", newline="\n")
    new = [p for p in parts if sent.get(p["id"]) != p["hash"]]
    for f in out.glob("batch-*.html"):
        f.unlink()
    plan = []
    for i, group in enumerate(batches(new, files, a.finish), 1):
        f = out / f"batch-{i:02}.html"
        f.write_text(pack(group, files, a.finish), encoding="utf-8", newline="\n")
        plan.append({"file": f.name, "bytes": f.stat().st_size, "frames": len(group) + 1 if a.finish else len({p["section"] for p in group}),
                     "screens": [[p["id"], p["hash"]] for p in group]})
    (out / "plan.json").write_text(json.dumps(plan, indent=1), encoding="utf-8")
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
    print(f"{len(parts)} of {len(rows)} screens frozen in {drawn - began:.1f} s, packed in {time.perf_counter() - drawn:.2f} s; "
          f"{len(parts) - len(new)} unchanged since the last upload")
    if plan:
        print(f"ask html_to_figma for {len(plan)} address(es) with cssSelector .screen; bytes: {[b['bytes'] for b in plan]}")


def cmd_send(a):
    out = pathlib.Path(a.out)
    plan, sent = json.loads((out / "plan.json").read_text(encoding="utf-8")), load(out / "uploaded.json")
    todo = [b for b in plan if any(sent.get(i) != h for i, h in b["screens"])]

    def post(job):
        b, address = job
        t = time.perf_counter()
        req = urllib.request.Request(address, data=(out / b["file"]).read_bytes(), headers={"Content-Type": "text/html"})
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                answer = json.loads(r.read())
        except urllib.error.HTTPError as e:
            answer = {"error": f"{e.code} {e.read()[:300]!r}"}
        return b, answer, time.perf_counter() - t
    began = time.perf_counter()
    with ThreadPoolExecutor(8) as pool:
        for b, answer, s in pool.map(post, zip(todo, a.address)):
            ids = answer.get("nodeIds") or []
            print(f'  {b["file"]}: {len(b["screens"])} screens, {len(ids)} frames, {s:.1f} s' + ("" if ids else f" | {json.dumps(answer)[:300]}"))
            if len(ids) == b["frames"]:
                sent.update(b["screens"])
                (out / "uploaded.json").write_text(json.dumps(sent, indent=1), encoding="utf-8")
    print(f"sent in {time.perf_counter() - began:.1f} s; {max(0, len(todo) - len(a.address))} document(s) still need an address")


def cmd_finish_js(a):
    code = "".join((HERE / f).read_text(encoding="utf-8") for f in ("screen_layers.js", "finish_screens.js"))
    code = re.sub(r"^ *//.*\n|   // .*$", "", code, flags=re.M)
    print(f"const PAGE = {json.dumps(a.page)}, FONT = {json.dumps(a.font, ensure_ascii=False)};\n" + re.sub(r"\n\s*", "\n", code).strip())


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
    p.add_argument("--shots", action="store_true")
    p.add_argument("--finish", action="store_true")
    p.set_defaults(run=cmd_freeze)
    p = sub.add_parser("send")
    p.add_argument("out")
    p.add_argument("address", nargs="+")
    p.set_defaults(run=cmd_send)
    p = sub.add_parser("finish-js")
    p.add_argument("--page", required=True)
    p.add_argument("--font", default="")
    p.set_defaults(run=cmd_finish_js)
    a = ap.parse_args()
    a.run(a)


if __name__ == "__main__":
    main()
