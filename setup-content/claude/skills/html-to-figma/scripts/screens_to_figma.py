"""Put an app's screens on the Figma canvas as they are drawn, without an AI reading or drawing any of them.

  freeze <list.json | folder> --out DIR [--state FILE] [--width 390] [--window 844] [--workers 4] [--shots]
      opens every screen in an installed Edge or Chrome, freezes it (freeze_page.js) and packs up to 19 screens into one
      document. Screens unchanged since their last upload are left out. `--shots` also keeps a picture of each in DIR/shots.
  send DIR ADDRESS...
      posts one packed document to each address `html_to_figma` gave, several at once, and notes the frames made.
  finish-js --page ID [--font "Noto Sans KR"]
      prints the script for `use_figma` that names, places and checks what arrived on that page (finish_screens.js).

The list comes from the project: [{"name": "...", "url": "...", "section": "...", "width": 390}, ...]; `name` and `url`
are needed. A folder holds frozen pages instead: `<section>/<name>.html`. `--state` is a browser state file (Playwright's
storage_state: cookies and local storage) for pages behind a sign-in; it is read, never copied.
Run with `uv run --no-project --with playwright`.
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
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import prepare_page as pp

HERE = pathlib.Path(__file__).parent
PER_DOCUMENT = 19          # html_to_figma makes at most 20 frames of one document; the last one carries the data
MOST_BYTES = 45_000_000    # its limit is 50 MB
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
    where = pathlib.Path(where)
    if where.is_dir():
        rows = [{"name": p.stem, "url": p.resolve().as_uri(), "section": "/".join(p.relative_to(where).parts[:-1])}
                for p in sorted(where.rglob("*.html"))]
    else:
        rows = json.loads(where.read_text(encoding="utf-8"))
    for r in rows:
        r.setdefault("section", "")
        r.setdefault("width", width)
        r["id"] = hashlib.sha1(f'{r["section"]}/{r["name"]}'.encode()).hexdigest()[:8]
    if len({r["id"] for r in rows}) != len(rows):
        sys.exit("two screens have the same section and name")
    return rows


class Files:
    """The files the pages use, each read once, as data URIs."""

    def __init__(self):
        self.got = {}

    def uri(self, ctx, at):
        if at.startswith("data:"):
            return at
        if at not in self.got:
            if at.startswith("file:"):
                data = pathlib.Path(urllib.request.url2pathname(at[7:].split("?")[0].split("#")[0])).read_bytes()
            else:
                res = ctx.request.get(at)
                data = res.body() if res.ok else b""
            kind = pp.mime_of(at.split("?")[0].split("#")[0], data)
            # an unknown kind is most often the app's own page, sent for a picture that is not there
            self.got[at] = f"data:{kind};base64,{base64.b64encode(data).decode()}" if data and kind != "application/octet-stream" else ""
        return self.got[at]


def new_tab(b, a):
    """One tab per worker, used for all its screens: a new one costs more time than the screen itself."""
    ctx = b.new_context(storage_state=a.state, reduced_motion="reduce", device_scale_factor=2, bypass_csp=True)
    ctx.set_default_timeout(90_000)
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
    shots = [picture(page, i, what) for i, what in enumerate(got["shots"])]
    if a.shots:
        page.screenshot(path=str(out / "shots" / f'{row["id"]}.png'), full_page=True, scale="css",
                        clip={"x": 0, "y": 0, "width": row["width"], "height": got["height"]})
    uris = [files.uri(page.context, u) for u in got["urls"]]
    lost = [u for u, d in zip(got["urls"], uris) if not d]
    as_signed_in(page, a.saved)
    t.append(time.perf_counter())

    def fill(s):
        s = re.sub(r"⟪u:(\d+)⟫", lambda m: uris[int(m[1])], s)
        return re.sub(r"⟪s:(\d+)⟫", lambda m: shots[int(m[1])], s)
    part = {**row, "html": fill(got["html"]), "styles": [fill(s) for s in got["styles"]], "faces": [fill(f) for f in got["faces"]],
            "rows": got["rows"], "texts": got["texts"], "height": got["height"], "paint": got["paint"],
            "notes": got["notes"] + [f"file not readable: {u}" for u in lost]}
    part["hash"] = hashlib.sha1(json.dumps([part[k] for k in ("html", "styles", "faces", "height", "width", "paint", "name", "section")]).encode()).hexdigest()
    t.append(time.perf_counter())
    part["seconds"] = [round(b - a, 3) for a, b in zip(t, t[1:])]   # open and settle, freeze, pictures and files, own work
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
    return "data:image/png;base64," + base64.b64encode(data).decode()


def pack(parts):
    """One document: every style and font once, a section per screen, and a last section with the data for finishing."""
    styles, faces, sections = {}, {}, []
    for p in parts:
        for f in p["faces"]:
            faces.setdefault(f, None)
        names = [styles.setdefault(s, f"c{len(styles)}") for s in p["styles"]]
        body = re.sub(r"§(\d+)§", lambda m: names[int(m[1])], p["html"])
        sections.append(f'<section class="screen" aria-label="{html.escape(p["name"])}⟦@{p["id"]}⟧" style="position:relative;contain:layout;overflow:hidden;'
                        f'width:{p["width"]}px;height:{p["height"]}px;background:{p["paint"]}">{body}</section>')
    data = json.dumps({p["id"]: {k: p[k] for k in ("order", "name", "section", "hash", "rows", "texts")} for p in parts},
                      ensure_ascii=False, separators=(",", ":"))
    css = "".join(f"@font-face{{{f}}}" for f in faces) + "body{margin:0}" + "".join(f".{c}{{{s}}}" for s, c in styles.items())
    sections.append('<section class="screen" aria-label="⟦data⟧" style="width:400px;height:100px;overflow:hidden;background:#fff"><pre style="margin:0;'
                    f'width:400px;font:8px/10px Inter;white-space:pre-wrap;overflow-wrap:anywhere">{html.escape(data)}</pre></section>')
    return f'<!doctype html><html><head><meta charset="utf-8"><style>{css}</style></head><body>{"".join(sections)}</body></html>'


def batches(parts):
    """At most 19 screens and 45 MB each, in the list's order."""
    out, size = [[]], 0
    for p in parts:
        n = len(p["html"]) + sum(map(len, p["styles"]))
        if out[-1] and (len(out[-1]) == PER_DOCUMENT or size + n > MOST_BYTES):
            out.append([])
            size = 0
        out[-1].append(p)
        size += n
    return [b for b in out if b]


def load(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def cmd_freeze(a):
    out = pathlib.Path(a.out)
    (out / "shots").mkdir(parents=True, exist_ok=True)
    a.saved = load(pathlib.Path(a.state)) if a.state else {}
    rows, sent, files, began = read_list(a.screens, a.width), load(out / "uploaded.json"), Files(), time.perf_counter()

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
    new = [p for p in parts if sent.get(p["id"], {}).get("hash") != p["hash"]]
    for f in out.glob("batch-*.html"):
        f.unlink()
    plan = []
    for i, group in enumerate(batches(new), 1):
        f = out / f"batch-{i:02}.html"
        f.write_text(pack(group), encoding="utf-8", newline="\n")
        plan.append({"file": f.name, "bytes": f.stat().st_size, "screens": [[p["id"], p["hash"]] for p in group]})
    (out / "plan.json").write_text(json.dumps(plan, indent=1), encoding="utf-8")
    for p in parts:
        print(f'  {p["name"]} {p["width"]}x{p["height"]} {" ".join(map(str, p["seconds"]))} s')
    for note in dict.fromkeys(n for p in parts for n in p["notes"]):
        on = [p["name"] for p in parts if note in p["notes"]]
        print(f"  NOTE {note} ({len(on)} screens: {', '.join(on[:3])}{' ...' if len(on) > 3 else ''})")
    print(f"{len(parts)} of {len(rows)} screens frozen in {drawn - began:.1f} s, packed in {time.perf_counter() - drawn:.2f} s; "
          f"{len(parts) - len(new)} unchanged since the last upload")
    print(f"ask html_to_figma for {len(plan)} address(es) with cssSelector .screen; bytes: {[b['bytes'] for b in plan]}")


def cmd_send(a):
    out = pathlib.Path(a.out)
    plan, sent = json.loads((out / "plan.json").read_text(encoding="utf-8")), load(out / "uploaded.json")
    todo = [b for b in plan if any(sent.get(i, {}).get("hash") != h for i, h in b["screens"])]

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
            if len(ids) == len(b["screens"]) + 1:
                for (i, h), node in zip(b["screens"], ids):
                    sent[i] = {"hash": h, "node": node}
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
