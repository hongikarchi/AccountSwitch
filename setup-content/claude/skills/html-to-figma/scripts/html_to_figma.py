"""HTML to Figma: put built screens on the Figma canvas at phone, pad and PC widths, with layers named by the role
scheme of ../figma-to-html/references/rules.md (sections 2, 3 and 6), from the build's figma-map.json.

Run:
  uv run --no-project --with beautifulsoup4 python -X utf8 "<skill dir>/scripts/html_to_figma.py" <cmd> --map <figma-map.json> --out <folder>
  (prepare --browser also needs --with playwright and an installed Edge or Chrome)

Commands, in the order of a run:
  prepare    write one self-contained HTML document per page and width (<out>/<page>@<width>.html) and prepare.json:
             sizes against Figma's limits, fonts, pictures, map elements whose id is not in the page. Each map element
             carries its role name as aria-label, which Figma's capture writes into the layer's name.
             --page NAME (repeat), --widths phone,pad,pc (default: the widths with no frame in the map),
             --base-url URL (the page is served locally), --browser (render it: needed when scripts build the page;
             also measures each element's box), --fill-boxes (write measured boxes into the map's empty box places),
             --fetch-external (also inline files from other hosts), --capture-script [URL] (add Figma's capture
             script to each document, so a plain local server can serve it to generate_figma_design),
             --svg (the SVG route: also render each document and write <out>/<page>@<width>.svg; needs the browser,
             as --browser does). A page of kind `document` with a `size` is one fixed sheet at that size (pc only);
             with an `anchor` (a deck: several pages in one file) only that page of the file is shown
  fonts-js   after prepare: write <out>/fonts.js for use_figma, which says which font families of the prepared
             documents Figma lacks (prepare --browser itself says which the PC lacks)
  capture-url --url <address>: the capture address generate_figma_design names, with variable binding turned off
             (bindVariables=false); open this one instead
  uploaded   record the frame Figma made from one document: --page NAME --width pc --node 12:34 [--derived yes|no]
  upload     the SVG route: --urls <file holding upload_assets' answer>: post each SVG file of the run not yet
             uploaded to one of its addresses and record the frame Figma made from it (uploads.json)
  text-js    the SVG route, after upload: write <out>/text.js for use_figma, which joins the lines of each text block
             into one text layer and sets each run's font, size, colour and spacing as the page had them (the SVG
             carries them in its `tb {...}` group names). --per-call N frames per script (default 20)
  read-js    write <out>/read.js for use_figma: every layer of this run's frames (uploads.json), and of the page's other
             top-level layers only their id, name, kind and box (what layout and verify need), without going inside.
             --hashes also hashes the whole inside of every top-level layer, as every read did before 2026-12-14
             (slow on a page of many frames). --from N continues a read that stopped at the size limit (its return says `next`)
  name-js    --read <saved return> [more parts]: find each map element's layer, then write <out>/name.js for use_figma
             (frames named page:<page>@<width> and placed beside what is there, or in rows by the map's
             figma.layout; role layers renamed, alt text as annotation, prototype links from href or a button's
             target; the flows' starts of figma.flows; names the capture left that would read as roles made plain)
             and plan.json. A long plan comes as name.1.js, name.2.js ... under --script-chars (default 40000;
             use_figma takes 50,000), each safe to run again.
             --pick PAGE/WIDTH/ELEMENT=NODE settles a layer by hand; --by-order finds a layer that lost its name
             by its place among its parent's children, when the counts agree
  verify     --before <read> --after <read taken after name.js>: every element has its layer, name, box, alt text and
             link; the flows' starts and the layout's places; the page's other top-level layers are where they were,
             named as they were (inside them too, when both reads were made with --hashes), and a person's flows
             kept. Writes <out>/verify/review.html and result.json
  record     after a passing verify: write the new frame ids and layer ids into the map's empty places
             (--replace also overwrites ids already there)

The map is read as fixed by the build (version 1); keys this tool does not know are kept. Outputs go to --out, in the
project, never into the skill folder. Nothing here calls Figma: the agent runs the Figma tools between the commands
(references/role-layers.md says which). The final check of a page put on the canvas is Figma to HTML's preflight (rules section 5).
"""
import argparse
import html
import json
import os
import pathlib
import posixpath
import re
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import prepare_page as pp  # noqa: E402
import svg_page as sp  # noqa: E402

SKILL = pathlib.Path(__file__).resolve().parent.parent
WIDTHS = ("phone", "pad", "pc")
DEFAULT_PX = {"phone": 390, "pad": 820, "pc": 1440}
TEXT_ROLES = {"h1", "h2", "h3", "h4", "h5", "h6", "text"}
PICTURE_ROLES = {"img", "drawing", "video"}
ROLES = TEXT_ROLES | PICTURE_ROLES | {"page", "header", "nav", "footer", "section", "link", "button", "list",
                                      "list-ordered", "item", "table", "field", "field-area", "slot"}
NAME = re.compile(r"^[a-z0-9-]+$")
FRAME_NAME = "page:{page}@{width}"     # rules section 2; a map's figma.frameName or a page's frameNames overrule it
FRAME_FIELDS = {"page", "width", "px"}
UPLOAD_HOSTS = re.compile(r"^https://([a-z0-9-]+\.)*figma\.com/|^http://127\.0\.0\.1(:\d+)?/")
ROLE_LIKE = re.compile(r"^[a-z][a-z0-9-]*:(\S|$)")   # what rules section 2 reads as `<role>:<name>` in a layer name
# Figma's limits (references/figma-tools.md says which were measured and which are only stated by Figma).
HTML_MAX_BYTES = 50 * 1024 * 1024      # generate_figma_design: one capture, pictures included (stated, not reached)
ASSET_MAX_BYTES = 10 * 1024 * 1024     # upload_assets: one file (stated, not reached)
RETURN_MAX_BYTES = 64000               # use_figma: one return (measured: over it the call fails and commits nothing)
READ_BUDGET = 56000
CODE_MAX_CHARS = 50000                 # use_figma: characters of code (its own description; not reached)
SCRIPT_CHARS = 40000                   # name scripts are split to stay under it (name-js --script-chars)
# The capture script generate_figma_design asks a local page to load (read from the tool's answer on 2026-12-10).
CAPTURE_SCRIPT = "https://mcp.figma.com/mcp/html-to-design/capture.js"


# --- files ----------------------------------------------------------------------------------------------------------
def dump(data):
    """JSON with two-space indents; a short array or object, and one that holds no object (a box, a layer of a read),
    stays on one line."""
    def plain(v):
        return not isinstance(v, (dict, list)) or (isinstance(v, list) and all(plain(x) for x in v))

    def one(v, ind):
        flat = json.dumps(v, ensure_ascii=False, separators=(", ", ": "))
        leaf = isinstance(v, dict) and all(plain(x) for x in v.values()) and len(flat) <= 400
        if not isinstance(v, (dict, list)) or not v or len(flat) + ind <= 100 or leaf:
            if isinstance(v, dict) and v:
                return "{ " + flat[1:-1] + " }"
            return flat
        pad = " " * (ind + 2)
        if isinstance(v, dict):
            rows = [f"{pad}{json.dumps(k, ensure_ascii=False)}: {one(x, ind + 2)}" for k, x in v.items()]
            return "{\n" + ",\n".join(rows) + "\n" + " " * ind + "}"
        return "[\n" + ",\n".join(pad + one(x, ind + 2) for x in v) + "\n" + " " * ind + "]"
    return one(data, 0) + "\n"


def write(path, text):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def read_json(path, what):
    p = pathlib.Path(path)
    if not p.is_file():
        sys.exit(f"no {what} at {p}")
    return json.loads(p.read_text(encoding="utf-8"))


def out_dir(a):
    if not a.out:
        sys.exit("give --out <folder>, a folder in the project")
    d = pathlib.Path(a.out).resolve()
    if d == SKILL or SKILL in d.parents:
        sys.exit(f"--out {d} is inside the skill folder; name a folder in the project instead")
    return d


def load_map(path):
    """The build's figma-map.json, checked for what this tool reads. Unknown keys are left alone."""
    if not path:
        sys.exit("give --map <figma-map.json>")
    m = read_json(path, "map")
    if m.get("version") != 1:
        sys.exit(f"{path}: version {m.get('version')!r}; this tool reads version 1")
    if not isinstance((m.get("figma") or {}).get("page"), str) or not m["figma"]["page"]:
        sys.exit(f"{path}: figma.page (the Figma page the frames go on) is missing")
    def three(d, default=None):
        """The dict with a place for each width, its own key order kept."""
        d = d if isinstance(d, dict) else {}
        for w in WIDTHS:
            d.setdefault(w, default[w] if default else None)
        return d
    m["widths"] = three(m.get("widths"), DEFAULT_PX)   # a width set to null is one the project does not use
    bad, names = [], set()
    for w, v in m["widths"].items():
        if v is not None and (not isinstance(v, int) or v < 1):
            bad.append(f"widths.{w}: {v!r} is not a width in px (null: the project does not use this width)")
    templates = [("figma.frameName", m["figma"].get("frameName"))]
    for pg in m.get("pages") or []:
        for w, t in (pg.get("frameNames") or {}).items():
            if w not in WIDTHS:
                bad.append(f"page {pg.get('name')}: frameNames.{w}: a width is phone, pad or pc")
            templates.append((f"page {pg.get('name')}: frameNames.{w}", t))
    for where, t in templates:
        if t is None:
            continue
        fields = set(re.findall(r"\{([^{}]*)\}", t)) if isinstance(t, str) else None
        if not t or not isinstance(t, str) or fields - FRAME_FIELDS:
            bad.append(f"{where}: {t!r} must be text whose {{...}} fields are {', '.join(sorted(FRAME_FIELDS))}")
    for pg in m.get("pages") or []:
        n = pg.get("name") or ""
        if not NAME.match(n) or n in names:
            bad.append(f"page name {n!r}: lowercase letters, digits and hyphens, once")
        names.add(n)
        if not pg.get("html"):
            bad.append(f"page {n}: no html path")
        pg["frames"] = three(pg.get("frames"))
        seen = set()
        for el in pg.get("elements") or []:
            if el.get("role") not in ROLES:
                bad.append(f"page {n}, element {el.get('id')!r}: role {el.get('role')!r} is not a role of rules section 2")
            if not NAME.match(el.get("name") or "") or el.get("name") in seen:
                bad.append(f"page {n}, element {el.get('id')!r}: name {el.get('name')!r} must be lowercase letters, "
                           "digits and hyphens, once per page")
            seen.add(el.get("name"))
            el["box"] = three(el.get("box"))
            for k in ("node", "href", "alt"):
                el.setdefault(k, None)
    if not m.get("pages"):
        bad.append("no pages")
    bad += prototype_faults(m, names)
    if bad:
        sys.exit(f"{path} cannot be used:\n  " + "\n  ".join(bad))
    return m


def prototype_faults(m, names):
    """What is wrong with the map's prototype keys (references/formats.md, "The prototype"): `figma.flows`, a list of
    {name, page, width?}, and `figma.layout`, {rows?, perRow?, gap?}. Both are optional."""
    bad, fig = [], m["figma"]
    flows = fig.get("flows")
    if flows is not None:
        if not isinstance(flows, list):
            bad.append("figma.flows: a list of {name, page, width}")
            flows = []
        for i, f in enumerate(flows):
            if not isinstance(f, dict) or not isinstance(f.get("name"), str) or not f["name"].strip():
                bad.append(f"figma.flows[{i}]: needs a name, the flow's name in Figma's prototype")
                continue
            fields = set(re.findall(r"\{([^{}]*)\}", f["name"]))
            if fields - FRAME_FIELDS:
                bad.append(f"figma.flows[{i}]: name {f['name']!r}: its {{...}} fields are {', '.join(sorted(FRAME_FIELDS))}")
            if f.get("page") not in names:
                bad.append(f"figma.flows[{i}]: page {f.get('page')!r} is not a page of the map")
            if f.get("width") is not None and f["width"] not in WIDTHS:
                bad.append(f"figma.flows[{i}]: width {f['width']!r} is phone, pad or pc (or left out: the page's widest frame)")
    lay = fig.get("layout")
    if lay is not None:
        if not isinstance(lay, dict):
            return bad + ["figma.layout: an object {rows, perRow, gap}"]
        rows = lay.get("rows", [])
        if not isinstance(rows, list) or not all(isinstance(r, list) for r in rows):
            bad.append("figma.layout.rows: a list of rows, each a list of page names in reading order")
            rows = []
        listed = [p for r in rows for p in r]
        for p in listed:
            if p not in names:
                bad.append(f"figma.layout.rows: {p!r} is not a page of the map")
        if len(set(listed)) != len(listed):
            bad.append("figma.layout.rows: a page stands in one place only")
        for k in ("perRow", "gap"):
            v = lay.get(k)
            if v is not None and (not isinstance(v, int) or isinstance(v, bool) or v < (1 if k == "perRow" else 0)):
                bad.append(f"figma.layout.{k}: {v!r} is not a whole number" + (" of 1 or more" if k == "perRow" else " of px"))
    return bad


def page_of(m, name):
    for pg in m["pages"]:
        if pg["name"] == name:
            return pg
    sys.exit(f"no page {name!r} in the map ({', '.join(p['name'] for p in m['pages'])})")


def node_id(v):
    v = (v or "").strip().replace("-", ":")
    if not re.fullmatch(r"I?\d+:\d+(;\d+:\d+)*", v):
        sys.exit(f"{v!r} is not a Figma node id (like 12:34)")
    return v


def load_uploads(out):
    f = out / "uploads.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.is_file() else {"version": 1, "frames": []}


def is_derived(pg, width, entry):
    """A derived frame shows a layout nobody drew: the page has a frame in Figma, but none at this width (rules 6)."""
    if entry.get("derived") is not None:
        return bool(entry["derived"])
    return pg["frames"][width] is None and any(pg["frames"][w] for w in WIDTHS)


def frame_name(pg, width, derived, m=None):
    """The top frame's name. By default it carries the page's role (rules section 2): page:<name>@<width>, a review
    copy with ` (derived)`. A project that names its frames otherwise (its DESIGN.md, an existing file) gives the map
    `figma.frameName`, a template with {page}, {width} and {px}, or a page's `frameNames` {width: name}; Figma to
    HTML then finds those frames by its config's page list (rules section 2), which `name-js` prints."""
    t = (pg.get("frameNames") or {}).get(width) or ((m or {}).get("figma") or {}).get("frameName") or FRAME_NAME
    px = page_px(m, pg, width)
    return t.replace("{page}", pg["name"]).replace("{width}", width).replace("{px}", str(px)) + (" (derived)" if derived else "")


def sheet(pg):
    """[width, height] of a fixed document (a deck page, a sheet: rules section 4): the page's `size`, or None."""
    size = pg.get("size")
    return size if pg.get("kind") == "document" and isinstance(size, list) and len(size) == 2 else None


def page_px(m, pg, width):
    """The px a page is laid out at: a fixed document's own width, else the map's width."""
    return int(round(sheet(pg)[0])) if sheet(pg) else ((m or {}).get("widths") or DEFAULT_PX).get(width)


def own_names(m):
    """Whether the map names its frames otherwise than page:<page>@<width>."""
    return bool(m["figma"].get("frameName")) or any(pg.get("frameNames") for pg in m["pages"])


def role_elements(pg):
    """The elements that get a layer of their own. The page is the map's entry and its frame carries `page:`, so an
    element with the role `page` (an older map) names no layer inside the frame."""
    return [el for el in pg["elements"] if el["role"] != "page"]


def load_read(paths):
    """One read of Figma from the saved returns of read.js (several when it stopped at the size limit)."""
    merged = None
    for p in paths:
        r = read_json(p, "Figma read")
        if isinstance(r, dict) and "result" in r and "layers" not in r:   # a saved tool envelope
            r = r["result"]
        if isinstance(r, str):
            r = json.loads(r)
        if r.get("error"):
            sys.exit(f"the Figma read failed: {r['error']}" + (f" (pages: {', '.join(r['pages'])})" if r.get("pages") else ""))
        if merged is None:
            merged = r
        else:
            merged["layers"] += r["layers"]
            merged["tops"] = merged.get("tops") or r.get("tops")
            merged["next"] = r.get("next")
    if merged is None:
        sys.exit("name the saved return of read.js")
    if merged.get("next") is not None:
        sys.exit(f"the read stopped at layer {merged['next']} of {merged.get('total')}: run `read-js --from {merged['next']}`, "
                 "run that read.js too, and pass every saved part")
    if merged.get("tops") is None:
        sys.exit("the first part of the read (the one made without --from) is missing")
    return merged


# --- prepare --------------------------------------------------------------------------------------------------------
def cmd_prepare(a):
    m = load_map(a.map)
    out = out_dir(a)
    mapdir = pathlib.Path(a.map).resolve().parent
    src = pp.Source(mapdir, a.base_url, a.fetch_external)
    pages = [page_of(m, n) for n in a.page] if a.page else m["pages"]
    docs, bad, filled, told = [], 0, 0, set()
    ctx = pp.browser() if a.browser or a.svg else None
    b = ctx.__enter__() if ctx else None
    try:
        for pg in pages:
            fixed = sheet(pg)
            widths = [w.strip() for w in a.widths.split(",")] if a.widths else \
                [w for w in WIDTHS if pg["frames"][w] is None and (m["widths"][w] is not None or (fixed and w == "pc"))]
            for w in widths:
                if w not in WIDTHS:
                    sys.exit(f"--widths takes {', '.join(WIDTHS)}")
                if m["widths"][w] is None and not fixed:
                    sys.exit(f"--widths names {w}, which the map's widths leave out (null)")
            if fixed:
                # a fixed document is one stage at every width (rules section 6): one document, at its own size
                if [w for w in widths if w != "pc"]:
                    print(f"{pg['name']}: a fixed document ({fixed[0]:g} x {fixed[1]:g}) has one layout; only pc is made")
                widths = [w for w in widths if w == "pc"]
            if not widths:
                print(f"{pg['name']}: every width has a frame in the map; name --widths to put a new build beside them")
            loc = src.page(pg["html"])
            anchor = pg.get("anchor")
            for w in WIDTHS:
                if w not in widths:
                    continue
                px = page_px(m, pg, w)
                height = fixed[1] if fixed else None
                shot = None
                if b:
                    shot = pp.capture(b, loc, px, [el["id"] for el in role_elements(pg)], height, anchor)
                    text = shot["html"]
                else:
                    try:
                        text = src.read(loc).decode("utf-8", "replace")
                    except pp.Missing:
                        sys.exit(f"page {pg['name']}: nothing at {loc}")
                doc, rep, hints = pp.build_document(text, loc, px, role_elements(pg), src, shot["sheets"] if shot else None,
                                                    a.capture_script, anchor, height)
                rep["fonts_here"] = shot.get("fonts_here") if shot else None
                for el in role_elements(pg):
                    if shot and el["id"] in shot["boxes"] and el["id"] in hints:
                        hints[el["id"]]["box"] = shot["boxes"][el["id"]]
                        if a.fill_boxes and el["box"][w] is None and shot["boxes"][el["id"]] is not None:
                            el["box"][w] = shot["boxes"][el["id"]]
                            filled += 1
                name = f"{pg['name']}@{w}.html"
                write(out / name, doc)
                size = len(doc.encode("utf-8"))
                if size > HTML_MAX_BYTES:
                    rep["notes"].append(f"the document is {size / 1e6:.1f} MB: over the 50 MB one capture takes")
                for p in rep["pictures"]:
                    if p["bytes"] > ASSET_MAX_BYTES:
                        rep["notes"].append(f"{p['src']} is {p['bytes'] / 1e6:.1f} MB: over the 10 MB upload_assets takes")
                errors = len(rep["missing"]) + len(rep["duplicate"]) + len(rep["missing_files"]) + (size > HTML_MAX_BYTES)
                bad += errors
                entry = {"page": pg["name"], "width": w, "px": px, "file": name, "bytes": size,
                         "height": height or (shot["height"] if shot else None), "browser": bool(shot), **rep, "elements": hints}
                if anchor:
                    entry["anchor"] = anchor
                print(f"{name}: {size / 1024:.0f} KB, {len(rep['pictures'])} pictures inlined, fonts: {', '.join(rep['fonts']) or '-'}"
                      + (f", one page of the file (#{anchor})" if anchor else "") + (f", a fixed sheet {px} x {height:g}" if height else ""))
                for f in rep["fonts_here"] or []:
                    if f["family"] in told:
                        continue
                    told.add(f["family"])
                    print(f"  font not on this PC: {f['family']}, drawn in {', '.join(f['drawn'])}: the capture takes that font; "
                          "install it here (or make it a web font of the page) before the upload")
                if shot and shot.get("fonts_error"):
                    print(f"  note: the browser could not say which fonts it drew ({shot['fonts_error'][:120]})")
                if a.svg:
                    entry["svg"] = write_svg(b, out, pg, w, px, height)
                    bad += entry["svg"]["bytes"] > ASSET_MAX_BYTES
                docs.append(entry)
                for label, key in (("no element with this id in the page", "missing"), ("id used twice in the page", "duplicate"),
                                   ("file not found", "missing_files"), ("on another host, not inlined (Figma loads no outside link)", "external")):
                    if rep[key]:
                        print(f"  {label}: {', '.join(rep[key])}")
                for n in rep["notes"]:
                    print(f"  note: {n}")
    finally:
        if ctx:
            ctx.__exit__(None, None, None)
    write(out / "prepare.json", dump({"version": 1, "map": pathlib.Path(a.map).resolve().name, "docs": docs}))
    if filled:
        write(a.map, dump(m))
        print(f"{filled} measured boxes written into the empty box places of {a.map}")
    print(f"{len(docs)} documents -> {out}; next: put each on the canvas (references/role-layers.md, step 2), then `uploaded` per frame"
          if not a.svg else f"{len(docs)} SVG files -> {out}; next: upload_assets, then `upload --urls` (references/role-layers.md, step 2)")
    if not a.capture_script and not a.svg:
        print("  the documents carry no capture script: generate_figma_design needs it in a page served locally "
              "(prepare --capture-script, or a server that adds it)")
    if not b:
        print("  fonts were not checked against this PC: only the browser (--browser) can say which font it draws")
    if any(d["fonts"] for d in docs):
        print("  before the upload: `fonts-js` writes a script that says which of these fonts Figma lacks")
    if bad:
        sys.exit(f"{bad} problems above must be fixed in the page or the map before the upload")


def write_svg(b, out, pg, w, px, height=None):
    """The SVG route for one prepared document: render it, write <page>@<width>.svg, and say what."""
    roles = {el["id"]: f"{el['role']}:{el['name']}" for el in role_elements(pg)}
    lay = sp.layout(b, out / f"{pg['name']}@{w}.html", px, roles, height)
    svg, rep = sp.svg_document(lay)
    name = f"{pg['name']}@{w}.svg"
    write(out / name, svg)
    size = len(svg.encode("utf-8"))
    print(f"  {name}: {size / 1024:.0f} KB, {lay['width']} x {lay['height']}, {rep['groups']} role groups, "
          f"{rep['texts']} text blocks in {rep['lines']} lines, fonts: {', '.join(sorted(rep['families'])) or '-'}")
    if size > ASSET_MAX_BYTES:
        print(f"  {name} is {size / 1e6:.1f} MB: over the 10 MB upload_assets takes; make its pictures smaller")
    for n in lay["notes"]:
        print(f"  note: {n}")
    return {"file": name, "bytes": size, "width": lay["width"], "height": lay["height"], **rep, "notes": lay["notes"]}


# --- upload (the SVG route) -----------------------------------------------------------------------------------------
def multipart(field, filename, ctype, data):
    """(body, content type) of a multipart/form-data request with one file."""
    import uuid
    b = uuid.uuid4().hex
    safe = filename.replace('"', "").replace("\r", "").replace("\n", "")
    head = (f'--{b}\r\nContent-Disposition: form-data; name="{field}"; filename="{safe}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n").encode("utf-8")
    return head + data + f"\r\n--{b}--\r\n".encode("utf-8"), f"multipart/form-data; boundary={b}"


def post_svg(url, path, filename):
    """Post one SVG file to an upload address of upload_assets; Figma's answer (measured: success, placedOnNodeId)."""
    import urllib.error
    import urllib.request
    body, ctype = multipart("file", filename, "image/svg+xml", pathlib.Path(path).read_bytes())
    req = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": ctype})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return {"success": False, "error": f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:300]}"}
    except (urllib.error.URLError, TimeoutError, ValueError) as e:
        return {"success": False, "error": str(e)}


def cmd_upload(a):
    m = load_map(a.map)
    out = out_dir(a)
    prep = read_json(out / "prepare.json", "prepare.json (run prepare --svg first)")
    files = [d for d in prep["docs"] if d.get("svg")]
    if not files:
        sys.exit("no SVG file in this run: run `prepare --svg` first")
    if not a.urls:
        sys.exit("upload needs --urls <file>: save upload_assets' answer (count = the files left) as a file and name it")
    text = pathlib.Path(a.urls).read_text(encoding="utf-8")
    urls = list(dict.fromkeys(re.findall(r'https?://[^\s"\'<>\\]+', text)))
    urls = [u for u in urls if "/upload/" in u]
    if not urls:
        sys.exit(f"no upload address in {a.urls}: it should hold the answer of upload_assets")
    wrong = [u for u in urls if not UPLOAD_HOSTS.match(u)]
    if wrong:
        sys.exit(f"not a Figma upload address: {wrong[0][:80]}; files go only to addresses upload_assets gave")
    up = load_uploads(out)
    done = {(f["page"], f["width"]) for f in up["frames"]}
    todo = [d for d in files if (d["page"], d["width"]) not in done or a.again]
    if not todo:
        print(f"every SVG file of the run is uploaded ({len(files)}); next: text-js")
        return
    failed = 0
    for d, url in zip(todo, urls):
        pg = page_of(m, d["page"])
        r = post_svg(url, out / d["svg"]["file"], d["svg"]["file"])
        node = r.get("placedOnNodeId") if r.get("success") else None
        if not node:
            failed += 1
            print(f"{d['svg']['file']}: not uploaded: {r.get('error') or r}")
            continue
        entry = {"page": pg["name"], "width": d["width"], "node": node_id(node), "derived": None, "via": "svg"}
        up["frames"] = [f for f in up["frames"] if (f["page"], f["width"]) != (pg["name"], d["width"])] + [entry]
        write(out / "uploads.json", dump(up))   # after each file, so a stop keeps what is in
        print(f"{d['svg']['file']} -> frame {entry['node']} ({frame_name(pg, d['width'], is_derived(pg, d['width'], entry), m)})")
    left = len(todo) - min(len(todo), len(urls)) + failed
    if len(urls) > len(todo):
        print(f"{len(urls) - len(todo)} addresses were not needed (each expires unused after 10 minutes)")
    if left:
        sys.exit(f"{left} files are not uploaded: call upload_assets with count {min(left, 60)} and run upload again "
                 "(an address is used once and expires after 10 minutes)")
    print(f"{len(todo)} frames uploaded; next: `text-js`, run text.js with use_figma, then read-js (references/role-layers.md, step 3)")


# --- text.js (the SVG route) ----------------------------------------------------------------------------------------
# Figma's SVG import makes one text layer per line, rounds a weight to a style it picks, drops letter spacing and
# draws a family it lacks in Inter without saying so (measured, references/figma-tools.md). Each text block of the SVG
# is a group named `tb {...}` (svg_page.block()). Per block: the first line's layer gets the block's whole text, each
# run's font (the first family of the page's list that Figma has), size, colour, decoration and spacing, the line
# height and alignment; a block of more than one line wraps at its width. The other lines' layers go, the layer leaves
# its group, and the almost clear areas and the background get plain names. The background's name may carry the
# corner radius of pictures (`background {"radii": {role name: px}}`), set here on the picture's own layer. Only the frames named in C.frames are
# touched; the script holds nothing but their ids, so it stays small however many frames there are.
TEXTJS = r"""const C=__CFG__;
const res={part:C.part,frames:[],blocks:0,joined:0,fonts:{},missing:{},errors:[]};
const fonts=new Map(),loaded=new Set();
async function want(s){const k=JSON.stringify([s.families,s.styles]);if(fonts.has(k))return fonts.get(k);let got=null;
  for(const family of s.families){for(const style of s.styles){try{await figma.loadFontAsync({family,style});got={family,style};break;}catch(e){}}if(got)break;}
  const w=s.families[0]+' '+s.styles[0];
  if(!got)res.missing[w]=(res.missing[w]||0)+1;
  else if(got.family!==s.families[0]||got.style!==s.styles[0])res.fonts[w]=got.family+' '+got.style;
  fonts.set(k,got);return got;}
async function have(n){for(const seg of n.getStyledTextSegments(['fontName'])){const k=JSON.stringify(seg.fontName);if(!loaded.has(k)){await figma.loadFontAsync(seg.fontName);loaded.add(k);}}}
for(const id of C.frames){const f=await figma.getNodeByIdAsync(id);
  if(!f){res.errors.push([id,'frame not found']);continue;}
  const o=f.absoluteBoundingBox,done={id:f.id,blocks:0,joined:0,left:0};
  for(const n of f.findAll(n=>/^area-\d+$/.test(n.name)))n.name='Area';
  for(const n of f.children)if(n.name==='background'||n.name.startsWith('background {')){let X={};try{X=JSON.parse(n.name.slice(11)||'{}');}catch(e){}
    for(const [nm,r] of Object.entries(X.radii||{}))for(const p of f.findAll(x=>x.name===nm))if('cornerRadius' in p){p.cornerRadius=r;if('clipsContent' in p)p.clipsContent=true;}
    n.name='Background';}
  for(const g of f.findAll(n=>n.type==='GROUP'&&n.name.startsWith('tb {'))){
    let B;try{B=JSON.parse(g.name.slice(3));}catch(e){res.errors.push([f.id,g.id,'its name is not a text block']);done.left++;continue;}
    const texts=g.findAll(n=>n.type==='TEXT').sort((a,b)=>a.absoluteBoundingBox.y-b.absoluteBoundingBox.y||a.absoluteBoundingBox.x-b.absoluteBoundingBox.x);
    if(!texts.length){res.errors.push([f.id,g.id,'no text layer in it']);done.left++;continue;}
    const t=texts[0];
    try{
      await have(t);
      const b0=t.absoluteBoundingBox,cx=b0.x+b0.width/2,rx=b0.x+b0.width;
      if(t.characters!==B.text)t.characters=B.text;
      for(const r of B.runs){const s=B.st[r[2]],fn=await want(s);if(r[1]<=r[0])continue;
        if(fn)t.setRangeFontName(r[0],r[1],fn);
        t.setRangeFontSize(r[0],r[1],s.size);
        t.setRangeFills(r[0],r[1],[{type:'SOLID',color:{r:s.color[0]/255,g:s.color[1]/255,b:s.color[2]/255},opacity:s.color[3]}]);
        t.setRangeTextDecoration(r[0],r[1],s.deco==='underline'?'UNDERLINE':s.deco==='strike'?'STRIKETHROUGH':'NONE');
        t.setRangeLetterSpacing(r[0],r[1],{unit:'PIXELS',value:s.ls});}
      if(B.lh)t.setRangeLineHeight(0,t.characters.length,{unit:'PIXELS',value:B.lh});
      t.textAlignHorizontal=B.align;
      const p=g.parent;p.insertChild(p.children.indexOf(g),t);
      for(const x of texts.slice(1))x.remove();
      if(!g.removed&&g.children.length===0)g.remove();
      let ax;
      if(B.lines>1&&B.box[2]>0){t.textAutoResize='HEIGHT';t.resize(B.box[2],t.height);ax=o.x+B.box[0];done.joined++;res.joined++;}
      else{t.textAutoResize='WIDTH_AND_HEIGHT';const w=t.width;ax=B.align==='CENTER'?cx-w/2:B.align==='RIGHT'?rx-w:o.x+B.x;}
      const nb=t.absoluteBoundingBox;t.x+=ax-nb.x;t.y+=(o.y+B.top)-nb.y;
      t.name=B.text.slice(0,100);if('autoRename' in t)t.autoRename=true;
      done.blocks++;res.blocks++;
    }catch(e){res.errors.push([f.id,g.id,String(e.message||e).slice(0,160)]);done.left++;}}
  res.frames.push(done);}
if(res.errors.length>40)res.errors=res.errors.slice(0,40).concat([['…',res.errors.length-40+' more']]);
return res;"""


def cmd_text_js(a):
    load_map(a.map)
    out = out_dir(a)
    up = load_uploads(out)
    svg = [f["node"] for f in up["frames"] if f.get("via") == "svg"]
    if not svg:
        sys.exit("no frame uploaded as SVG in this run: run `upload` first (text-js is for the SVG route only)")
    n = max(1, a.per_call)
    parts = [svg[i:i + n] for i in range(0, len(svg), n)]
    for old in out.glob("text*.js"):
        old.unlink()
    names = []
    for i, ids in enumerate(parts):
        f = out / ("text.js" if len(parts) == 1 else f"text.{i + 1}.js")
        write(f, TEXTJS.replace("__CFG__", json.dumps({"part": i + 1, "frames": ids}, separators=(",", ":"))))
        names.append(f.name)
    print(f"{len(svg)} frames -> {', '.join(names)}")
    print("run each with use_figma on the Figma file and read its return: `fonts` names each font the page asked for "
          "that Figma lacks and the one used instead, `missing` a font for which no family of the page's list was "
          "there, `errors` what was left. Then read-js and the steps after it (references/role-layers.md, step 3)")


# --- uploaded -------------------------------------------------------------------------------------------------------
# --- the capture's address ------------------------------------------------------------------------------------------
def capture_url(url):
    """The address generate_figma_design gives, with variable binding turned off. The capture binds a colour, a size or
    a weight to any local variable of the file whose value is the same (`bindVariables`, on by default), also to
    collections that have nothing to do with the page (measured by the design-system trial, 2026-12-11); a capture
    for this skill is plain layers, so it is always off. The switch is a query field of the `figmaendpoint` address
    inside the #fragment; a `bindVariables` field of the fragment itself is set as well."""
    import urllib.parse as up
    base, sep, frag = url.strip().partition("#")
    if not sep or "figmacapture=" not in frag or "figmaendpoint=" not in frag:
        sys.exit("not a capture address: it has no #figmacapture=...&figmaendpoint=... (take it from generate_figma_design's answer)")
    parts = []
    for seg in frag.split("&"):
        k, eq, v = seg.partition("=")
        if k == "figmaendpoint":
            end = up.urlsplit(up.unquote(v))
            q = [(x, y) for x, y in up.parse_qsl(end.query, keep_blank_values=True) if x != "bindVariables"] + [("bindVariables", "false")]
            v = up.quote(up.urlunsplit(end._replace(query=up.urlencode(q))), safe="")
        elif k == "bindVariables":
            v = "false"
        parts.append(k + eq + v)
    return base + "#" + "&".join(parts)


def cmd_capture_url(a):
    if not a.url:
        sys.exit("give --url <the address generate_figma_design's answer names>")
    print(capture_url(a.url))


# --- fonts Figma lacks ----------------------------------------------------------------------------------------------
FONTSJS = r"""const C=__CFG__;
const have=new Map();for(const f of await figma.listAvailableFontsAsync()){const k=f.fontName.family.toLowerCase();if(!have.has(k))have.set(k,[]);have.get(k).push(f.fontName.style);}
const out={have:{},missing:[]};
for(const fam of C.families){const s=have.get(fam.toLowerCase());if(s)out.have[fam]=s.length;else out.missing.push(fam);}
return out;"""


def cmd_fonts_js(a):
    out = out_dir(a)
    f = out / "prepare.json"
    if not f.is_file():
        sys.exit(f"no {f}: run `prepare` first")
    fams = []
    for d in json.loads(f.read_text(encoding="utf-8"))["docs"]:
        for fam in d.get("fonts", []) + sorted((d.get("svg") or {}).get("families") or []):
            if fam not in fams and fam.lower() not in pp.GENERIC_FONTS:
                fams.append(fam)
    if not fams:
        sys.exit("the prepared documents name no font of their own: nothing to check")
    write(out / "fonts.js", FONTSJS.replace("__CFG__", json.dumps({"families": fams}, ensure_ascii=False)))
    print(f"{out / 'fonts.js'}: run with use_figma; its return lists in `missing` each family of the page Figma lacks "
          f"({', '.join(fams)}). Figma draws such text in another font (the capture keeps the name and marks the layer; "
          "the SVG route uses the next family of the page's list): say these to the user before the upload")


def cmd_uploaded(a):
    m = load_map(a.map)
    out = out_dir(a)
    if not a.page or a.width not in WIDTHS or not a.node:
        sys.exit("uploaded needs --page NAME --width phone|pad|pc --node <frame id>")
    pg = page_of(m, a.page[0])
    up = load_uploads(out)
    entry = {"page": pg["name"], "width": a.width, "node": node_id(a.node),
             "derived": None if a.derived is None else a.derived == "yes"}
    up["frames"] = [f for f in up["frames"] if (f["page"], f["width"]) != (pg["name"], a.width)] + [entry]
    write(out / "uploads.json", dump(up))
    print(f"{frame_name(pg, a.width, is_derived(pg, a.width, entry), m)} <- {entry['node']} ({len(up['frames'])} frames recorded)")


# --- the Figma read -------------------------------------------------------------------------------------------------
# One read, used before and after naming. It goes inside only the frames of this run (C.frames), so it takes as long
# as the run's frames, however many frames the page holds (issue #197). `tops`: every top-level layer of the page, its
# id, name, kind and box, read without going inside (the layout's places, verify's check that nothing a person made
# moved, went or was renamed). With C.hashes each also gets a hash over its whole subtree (ids, names, kinds, boxes,
# text, pictures, links, annotations), so a change inside anything a person made shows; that walks the whole page.
# `flows` (when the page has any): the prototype's starting points, [frame id, name].
# `layers`: every layer of the uploaded frames, with the fields rules section 5 names that this tool compares; boxes are
# relative to the frame. The return stops at BUDGET bytes and says where to go on (`next`).
READ = r"""const C=__CFG__;
const pg=figma.root.children.find(p=>p.name===C.page);
if(!pg)return {error:'no page named '+C.page,pages:figma.root.children.map(p=>p.name)};
await pg.loadAsync();
const h=s=>{let x=0x811c9dc5;for(let i=0;i<s.length;i++){x^=s.charCodeAt(i);x=Math.imul(x,0x01000193)>>>0;}return x.toString(36);};
const r1=v=>Math.round(v*10)/10;
const u8=s=>{let b=0;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);b+=c<128?1:c<2048?2:3;}return b;};
const imgs=n=>('fills' in n&&Array.isArray(n.fills))?n.fills.filter(f=>f.type==='IMAGE'&&f.visible!==false).map(f=>f.imageHash):[];
const acts=n=>{const o=[];if('reactions' in n)for(const r of n.reactions||[])for(const a of (r.actions||(r.action?[r.action]:[])))
  if(a)o.push([r.trigger?r.trigger.type:null,a.type,a.type==='URL'?a.url:(a.destinationId||null),a.navigation||null]);return o;};
const notes=n=>('annotations' in n)?(n.annotations||[]).map(a=>a.label||a.labelMarkdown||''):[];
const origin=n=>n.absoluteBoundingBox||{x:n.x,y:n.y};
const rel=(n,o)=>{const b=n.absoluteBoundingBox;return b?[r1(b.x-o.x),r1(b.y-o.y),r1(b.width),r1(b.height)]:null;};
const sig=(n,o)=>[n.id,n.name,n.type,rel(n,o),n.visible===false?'h':'',n.type==='TEXT'?h(n.characters):'',imgs(n).join('+'),JSON.stringify(acts(n)),notes(n).join('|')].join('~');
const flat=n=>[r1(n.x),r1(n.y),r1(n.width),r1(n.height)];
const out={page:C.page,pageId:pg.id,from:C.from,tops:null,frames:[],layers:[],missing:[],total:0,next:null};
if(C.from===0){out.tops=[];for(const t of pg.children){const e={id:t.id,name:t.name,type:t.type,box:flat(t)};
  if(C.hashes){const o=origin(t);let c=0,s=h(sig(t,o));
    if('findAll' in t)for(const n of t.findAll(()=>true)){c++;s=h(s+sig(n,o));}
    e.count=c;e.hash=s;}
  out.tops.push(e);}
  const fl=pg.flowStartingPoints||[];if(fl.length)out.flows=fl.map(p=>[p.nodeId,p.name]);}
const all=[];
for(const id of C.frames){const f=await figma.getNodeByIdAsync(id);
  if(!f||f.type==='PAGE'||f.type==='DOCUMENT'){out.missing.push(id);continue;}
  let p=f.parent;while(p&&p.type!=='PAGE')p=p.parent;
  if(p&&p.id!==pg.id)await p.loadAsync();
  const o=origin(f),kids='findAll' in f?f.findAll(()=>true):[];
  out.frames.push({id:f.id,name:f.name,type:f.type,page:p?p.name:null,top:!!(f.parent&&f.parent.type==='PAGE'),box:flat(f),count:kids.length});
  for(const n of kids)all.push([f.id,n,o]);}
out.total=all.length;
let bytes=u8(JSON.stringify(out));
for(let i=C.from;i<all.length;i++){const fid=all[i][0],n=all[i][1],o=all[i][2];
  const L={frame:fid,id:n.id,parent:n.parent.id,name:n.name,type:n.type,box:rel(n,o)};
  if(n.visible===false)L.visible=false;
  if('opacity' in n&&n.opacity<.999)L.opacity=+n.opacity.toFixed(2);
  if(n.type==='TEXT'){L.text=n.characters.slice(0,200);
    if(n.hasMissingFont){const fn=n.fontName;L.missing=(fn&&fn.family)||(n.characters.length?n.getRangeFontName(0,1).family:'?');}}
  const im=imgs(n);if(im.length)L.images=im;
  const a=acts(n);if(a.length)L.reactions=a;
  const an=notes(n);if(an.length)L.annotations=an;
  if('layoutMode' in n&&n.layoutMode&&n.layoutMode!=='NONE')L.layout=n.layoutMode;
  const s=u8(JSON.stringify(L))+1;
  if(bytes+s>C.budget&&out.layers.length){out.next=i;break;}
  bytes+=s;out.layers.push(L);}
return out;"""


def read_js(m, uploads, start=0, budget=READ_BUDGET, hashes=False):
    cfg = {"page": m["figma"]["page"], "frames": [f["node"] for f in uploads["frames"]], "from": start, "budget": budget,
           "hashes": hashes}
    return READ.replace("__CFG__", json.dumps(cfg, ensure_ascii=False))


def cmd_read_js(a):
    m = load_map(a.map)
    out = out_dir(a)
    up = load_uploads(out)
    if not up["frames"]:
        sys.exit(f"no frame recorded in {out / 'uploads.json'}: run `uploaded` for each frame Figma made")
    f = out / ("read.js" if not a.start else f"read.from{a.start}.js")
    write(f, read_js(m, up, a.start, a.budget, a.hashes))
    print(f"{f}: run with use_figma on the Figma file, save its return as it is (for example {out / 'before.json'}; "
          f"after name.js, {out / 'after.json'}). A return with `next` set stopped at the size limit: "
          "run `read-js --from <next>` and save that part too")


# --- the plan: which layer is which element -------------------------------------------------------------------------
def close(a, b, tol):
    return all(abs(x - y) <= tol for x, y in zip(a, b))


def inside(a, b, tol):
    return a[0] >= b[0] - tol and a[1] >= b[1] - tol and a[0] + a[2] <= b[0] + b[2] + tol and a[1] + a[3] <= b[1] + b[3] + tol


def nospace(s):
    return re.sub(r"\s+", "", s or "")[:150]


def carries(name, target):
    """Whether a layer's name carries an element's role name, as Figma's capture writes the aria-label and alt that
    `prepare` sets (measured, references/figma-tools.md): the label alone (a div), `<Kind> - <label>` (a tag with a
    kind of its own: `Link - link:nav-home`), `Image (<alt>)` (a picture). A wrapper `<name>:margin` does not."""
    return name == target or name.endswith(" - " + target) or name.endswith(f" ({target})")


def strip_marker(name, target):
    """A layer's name without the role name it carried: `Heading 1 - h1:title` -> `Heading 1`."""
    for tail in (" - " + target, f" ({target})", target):
        if name.endswith(tail):
            return name[:-len(tail)].strip()
    return name


def match_layer(el, box, hint, layers, tol):
    """The layer of one map element among a frame's layers: (layer, how) or (None, why, candidates). The order is what
    the layer's name says, then for text its words, then its box. More than one answer is never settled by a guess."""
    target = f"{el['role']}:{el['name']}"
    vis = [L for L in layers if L.get("visible", True) is not False]
    # A name counts when it carries the role name or is #id. The bare id counts only where the box agrees, because
    # the capture names an unlabelled layer by its kind, and a kind can be another element's id (`main`).
    named = [L for L in vis if carries(L["name"], target) or L["name"] == "#" + el["id"]
             or (box and L["name"] == el["id"] and L.get("box")
                 and (close(L["box"], box, tol) or (L["type"] == "TEXT" and inside(L["box"], box, tol))))]
    if el["role"] in TEXT_ROLES and len(named) > 1 and sum(L["type"] == "TEXT" for L in named) == 1:
        named = [L for L in named if L["type"] == "TEXT"]   # a second run: the text layer already has the name
    if len(named) == 1 and el["role"] in TEXT_ROLES and named[0]["type"] != "TEXT":
        # the capture puts an element's words in a text layer inside the layer that got its name; a text role is a
        # text layer (rules section 2), so the name goes to the text layer when there is exactly one
        parent = {L["id"]: L["parent"] for L in layers}

        def under(L, top):
            p = parent.get(L["id"])
            while p is not None:
                if p == top:
                    return True
                p = parent.get(p)
            return False
        texts = [L for L in vis if L["type"] == "TEXT" and under(L, named[0]["id"])]
        if len(texts) == 1:
            return texts[0], "name (the text layer inside)"
        if not texts:
            return None, "the layer that carries its name holds no text layer", named
        return None, f"{len(texts)} text layers lie in the layer that carries its name", texts
    if len(named) == 1:
        return named[0], "name"
    if len(named) > 1:
        return None, f"{len(named)} layers carry its name", named
    if el["role"] in TEXT_ROLES:
        texts = [L for L in vis if L["type"] == "TEXT" and L.get("box")]
        want = nospace((hint or {}).get("text"))
        if want:
            same = [L for L in texts if nospace(L.get("text")) == want]
            if len(same) > 1 and box:
                same = [L for L in same if inside(L["box"], box, tol)] or same
            if len(same) == 1:
                return same[0], "text"
            if len(same) > 1:
                return None, f"{len(same)} text layers hold its words", same
        if box:
            near = [L for L in texts if close(L["box"], box, tol)]
            if len(near) == 1:
                return near[0], "box"
            within = [L for L in texts if inside(L["box"], box, tol)]
            if len(within) == 1:
                return within[0], "the one text layer in its box"
            if len(within) > 1:
                return None, f"{len(within)} text layers lie in its box", within
        return None, "no text layer found for it", []
    if not box:
        return None, "no box known at this width and no layer carries its id", []
    near = [L for L in vis if L.get("box") and close(L["box"], box, tol)]
    if el["role"] in PICTURE_ROLES:
        pics = [L for L in near if L.get("images")]
        if len(pics) == 1:
            return pics[0], "box, picture"
    if not near:
        return None, "no layer at its box", []
    if len(near) == 1:
        return near[0], "box"
    parent = {L["id"]: L["parent"] for L in layers}

    def depth(L):
        d, p = 0, parent.get(L["id"])
        while p in parent:
            d, p = d + 1, parent[p]
        return d

    def above(a, b):
        p = parent.get(b["id"])
        while p is not None:
            if p == a["id"]:
                return True
            p = parent.get(p)
        return False
    chain = sorted(near, key=depth)
    if all(above(chain[i], chain[i + 1]) for i in range(len(chain) - 1)):
        return chain[0], f"box (the outermost of {len(chain)} layers with one box)"
    return None, f"{len(near)} layers share its box", near


def page_forms(pg):
    """The ways a link can name a page: its file, the file without .html, its folder when the file is index.html."""
    p = posixpath.normpath(pg["html"].replace("\\", "/"))
    forms = {p, re.sub(r"\.html?$", "", p)}
    if posixpath.basename(p) in ("index.html", "index.htm"):
        forms.add(posixpath.dirname(p))
    return forms


def page_frame(m, other, width, new_frames):
    """The frame a link to page `other` goes to from a frame at `width`: that width's frame, else the widest one."""
    return (new_frames.get((other["name"], width)) or other["frames"][width]
            or next((other["frames"][w] for w in ("pc", "pad", "phone") if other["frames"][w]), None)
            or next((new_frames[(other["name"], w)] for w in ("pc", "pad", "phone") if (other["name"], w) in new_frames), None))


def link_page(m, pg, href):
    """The map page an address names, and the part of its #fragment that has no place in a prototype link: (page,
    rest) or (None, None). A page is named by its file (`about.html`, `about`, a folder for index.html), and more
    closely by its query when its `html` has one (a state of an app: `app.html?dialog=open`) and by its `anchor`
    (a page of a deck: `deck.html#p2`, and `#p2` from a page of the same file; Figma to HTML writes a button's
    `target` so, `#<anchor>--<element>` for an element of it). The closest match wins."""
    path, _, frag = href.partition("#")
    path, _, query = path.partition("?")
    here = pg["html"].replace("\\", "/").split("?")[0]
    if path:
        base = posixpath.dirname(here)
        t = posixpath.normpath(path.lstrip("/") if path.startswith("/") else posixpath.join(base, path)).strip("/")
        t = "" if t == "." else t
    elif frag:
        t = posixpath.normpath(here)   # `#x` stays in the file: a page of it only through its anchor
    else:
        return None, None
    best, score = None, 0
    for other in m["pages"]:
        own, _, own_q = other["html"].replace("\\", "/").partition("?")
        if t not in page_forms({"html": own}):
            continue
        anchor = other.get("anchor")
        if own_q and own_q != query or not path and not anchor:
            continue   # another state; or `#x` alone, a place in the page it is on
        if anchor and frag != anchor and not frag.startswith(anchor + "--"):
            if frag:
                continue   # another page of the deck
            s = 0.5        # the file alone: its first page
        else:
            s = 1 + (2 if own_q else 0) + (2 if anchor else 0)
        if s > score:
            best, score = other, s
    if not best:
        return None, None
    rest = "" if best.get("anchor") and frag == best["anchor"] else frag
    return best, rest


def resolve_link(m, pg, width, href, new_frames):
    """An href (or a button's `target`) as a Figma prototype action (rules F4): ({'frame': id, 'page': name} |
    {'url': href} | None, note). A link to the page it is on opens its address: Figma refuses a navigation to the
    frame the layer is in, and it takes any address for "open link", relative ones and #anchors too (both measured,
    references/figma-tools.md)."""
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", href) or href.startswith("//"):
        return {"url": href}, None
    other, rest = link_page(m, pg, href)
    if other is None:
        return {"url": href}, None
    if other is pg:
        return {"url": href}, "a link to its own page: Figma navigates only to another frame, so it opens the address"
    fid = page_frame(m, other, width, new_frames)
    if not fid:
        return None, f"its target page {other['name']} has no frame in Figma yet"
    return {"frame": fid, "page": other["name"]}, (f"#{rest} has no place in a prototype link" if rest else None)


def by_order(found, layers):
    """Elements the capture left without a layer, found by their place (`--by-order`). The capture makes one layer of
    a wrapper and its only child and keeps one of the two names (measured), so a wrapper can lose its name. When the
    element's parent is an element of the map whose layer was found, holds no words of its own, and has as many
    layers as the page has children there (a `:margin` wrapper of the capture stands for the layer inside it), the
    layer at the element's place is its layer, provided every sibling found otherwise sits at its own place and the
    layer is nobody else's. Anything else stays not found. Returns {element id: (layer, how)}."""
    kids, parent = {}, {}
    for L in layers:
        kids.setdefault(L["parent"], []).append(L)
        parent[L["id"]] = L["parent"]

    def unwrap(L):
        inner = kids.get(L["id"]) or []
        return inner[0] if L["name"].endswith(":margin") and len(inner) == 1 else L

    def at_or_under(L, top):
        i = L["id"]
        while i is not None:
            if i == top["id"]:
                return True
            i = parent.get(i)
        return False
    res = {el["id"]: r for el, _, _, r in found}
    order = {el["id"]: (hint or {}).get("order") for el, _, hint, _ in found}
    taken = {r[0]["id"] for r in res.values() if r[0]}
    got = {}
    for el, _, hint, r in found:
        o = order[el["id"]]
        if r[0] or not o or el["id"] in got:
            continue
        par = res.get(o[0])
        if not par or not par[0] or par[0]["type"] == "TEXT":
            continue
        row = [unwrap(L) for L in kids.get(par[0]["id"], [])]
        if len(row) != o[2]:
            continue
        sibs = [(i, res[i][0]) for i, oo in order.items() if oo and oo[0] == o[0] and i != el["id"] and res.get(i) and res[i][0]]
        if any(not at_or_under(L, row[oo_i]) for i, L in sibs for oo_i in [order[i][1]]):
            continue
        cand = row[o[1]]
        if cand["id"] in taken:
            continue
        taken.add(cand["id"])
        got[el["id"]] = (cand, f"order (child {o[1] + 1} of {o[2]} of {o[0]})")
    return got


def make_plan(m, uploads, read, prep, tol, picks=None, by_place=False, gap=200):
    """What name.js will do: the frames (name, the frame to stand beside, the place of the map's layout) and one job
    per element whose layer was found, and the flows' starts. `by_place`: also find a layer the capture left without
    its name by its place (by_order). `gap`: px between frames of the layout, unless the map's layout says."""
    picks = picks or {}
    hints = {(d["page"], d["width"]): d.get("elements") or {} for d in (prep or {}).get("docs", [])}
    read_frames = {f["id"]: f for f in read["frames"]}
    new_frames = {(f["page"], f["width"]): f["node"] for f in uploads["frames"]}
    ours = set(new_frames.values())
    plan = {"version": 1, "page": m["figma"]["page"], "tolerance": tol, "frames": [], "jobs": [], "tidy": [], "unmatched": [],
            "notes": []}
    order = {w: i for i, w in enumerate(("pc", "pad", "phone"))}
    for up in sorted(uploads["frames"], key=lambda f: ([p["name"] for p in m["pages"]].index(f["page"]), order[f["width"]])):
        pg, w = page_of(m, up["page"]), up["width"]
        derived = is_derived(pg, w, up)
        ref = next((pg["frames"][x] for x in ("pc", "pad", "phone") if pg["frames"][x] and pg["frames"][x] not in ours), None)
        fr = {"id": up["node"], "page": pg["name"], "width": w, "px": page_px(m, pg, w), "name": frame_name(pg, w, derived, m),
              "derived": derived, "ref": ref}
        plan["frames"].append(fr)
        if up["node"] not in read_frames:
            plan["notes"].append(f"{fr['name']}: frame {up['node']} is not in the Figma read; nothing in it is named")
            continue
        layers = [L for L in read["layers"] if L["frame"] == up["node"]]
        by_id = {L["id"]: L for L in layers}
        found = []
        # rules section 8: at a width where an element of the page has a box, an element without one is not shown
        # there; a width where none has a box was not measured (a fixed document carries PC boxes only)
        measured = any(e["box"][w] for e in role_elements(pg))
        for el in role_elements(pg):
            hint = hints.get((pg["name"], w), {}).get(el["id"])
            box = el["box"][w] or (hint or {}).get("box")
            if box is None and (measured or (hint is not None and "box" in hint)):
                continue   # not shown at this width
            key = f"{pg['name']}/{w}/{el['id']}"
            if key in picks:
                res = (by_id[picks[key]], "picked by hand") if picks[key] in by_id else (None, f"picked layer {picks[key]} is not in the frame", [])
            else:
                res = match_layer(el, box, hint, layers, tol)
            found.append((el, box, hint, res))
        claimed = {}
        for el, box, hint, res in found:
            if res[0]:
                claimed.setdefault(res[0]["id"], []).append((el["id"], res[1].startswith("name")))
        settled = []
        for el, box, hint, res in found:
            claim = claimed[res[0]["id"]] if res[0] else []
            if len(claim) > 1:
                # the capture makes one layer of a wrapper and its only child when their boxes are the same, and the
                # layer keeps one of the two names (measured): that element has the layer, the other has none
                owner = [i for i, by_name in claim if by_name]
                if len(owner) != 1:
                    res = (None, f"one layer answers for {len(claim)} elements ({', '.join(i for i, _ in claim)})", [res[0]])
                elif owner[0] != el["id"]:
                    res = (None, f"the layer at its box carries the name of {owner[0]}: the capture made one layer of both", [res[0]])
            settled.append((el, box, hint, res))
        placed = by_order(settled, layers)
        for el, box, hint, res in settled:
            name = f"{el['role']}:{el['name']}"
            if el["id"] in placed:
                if by_place:
                    res = placed[el["id"]]
                else:
                    L = placed[el["id"]][0]
                    res = (None, f"{res[1]}; by its place it is layer {L['id']} ({L['name']}): name-js --by-order names it so", res[2])
            if not res[0]:
                plan["unmatched"].append({"page": pg["name"], "width": w, "frame": up["node"], "element": el["id"], "name": name,
                                          "expect": box, "why": res[1],
                                          "candidates": [[c["id"], c["name"], c.get("box")] for c in res[2][:6]]})
                continue
            link, link_note = (None, None)
            goes = el["href"] if el["href"] is not None else el.get("target")   # a button's target: rules F4
            if goes is not None:
                link, link_note = resolve_link(m, pg, w, goes, new_frames)
            alt = None if el["alt"] is None else (el["alt"].strip() or "decorative")
            job = {"frame": up["node"], "page": pg["name"], "width": w, "element": el["id"], "id": res[0]["id"],
                   "was": res[0]["name"], "name": name, "how": res[1], "expect": box, "alt": alt, "href": el["href"],
                   "link": link}
            if el["href"] is None and el.get("target") is not None:
                job["target"] = el["target"]
            if link_note:
                job["link_note"] = link_note
            if el["role"] in PICTURE_ROLES and (hint or {}).get("src"):
                stem = posixpath.basename(re.split(r"[?#]", hint["src"])[0]).split(".")[0]
                if stem != el["name"]:
                    job["file_note"] = f"the picture's file is {stem}, the layer is named {el['name']} (rules F5: one name)"
            plan["jobs"].append(job)
        mine = [j for j in plan["jobs"] if j["frame"] == up["node"]]
        plan["tidy"] += tidy_jobs(up["node"], layers, [j["name"] for j in mine], {j["id"] for j in mine})
    if m["figma"].get("layout") is not None:
        plan["layout"] = lay_out(m, plan["frames"], read, gap)
    if m["figma"].get("flows"):
        plan["flows"] = plan_flows(m, new_frames, plan["notes"])
    return plan


def lay_out(m, frames, read, gap):
    """Where each uploaded frame goes when the map has `figma.layout` (references/formats.md, "The prototype"): the
    pages in rows in reading order (`rows` first, then the other pages in the map's order, `perRow` to a row, 4 by
    default), a page's frames side by side (pc, pad, phone), `gap` px between frames and rows (else name-js --gap).
    The rows start to the right of everything on the page that is not an uploaded frame, at its top, so nothing a
    person made is moved or covered, and every part of name.js and every run sets the same places. Sizes are the
    read's. Sets each frame's `at` [x, y]; returns what was used."""
    lay = m["figma"]["layout"]
    gap = lay.get("gap", gap)
    per = lay.get("perRow") or 4
    sizes = {f["id"]: f["box"] for f in read["frames"]}
    ours = {f["id"] for f in frames}
    others = [t["box"] for t in read["tops"] if t["id"] not in ours]
    x0 = max(b[0] + b[2] for b in others) + gap if others else 0
    y0 = min(b[1] for b in others) if others else 0
    by_page = {}
    for f in frames:
        if f["id"] in sizes:
            by_page.setdefault(f["page"], []).append(f)
    rows = [[p for p in r if p in by_page] for r in lay.get("rows") or []]
    listed = {p for r in rows for p in r}
    rest = [pg["name"] for pg in m["pages"] if pg["name"] in by_page and pg["name"] not in listed]
    rows += [rest[i:i + per] for i in range(0, len(rest), per)]
    y = y0
    for r in rows:
        x, high = x0, 0
        for p in r:
            for f in by_page[p]:
                f["at"] = [x, y]
                x += sizes[f["id"]][2] + gap
                high = max(high, sizes[f["id"]][3])
        if r:
            y += high + gap
    return {"origin": [x0, y0], "gap": gap, "rows": [r for r in rows if r]}


def plan_flows(m, new_frames, notes):
    """The prototype's starting points of `figma.flows`: per entry its name (with {page}, {width}, {px} filled) and
    the frame of its page at its width, else the page's widest frame. name.js sets them on the page beside the flows
    already there, replacing only one of the same name or on the same frame."""
    out = []
    for f in m["figma"]["flows"]:
        pg = page_of(m, f["page"])
        widths = [f["width"]] if f.get("width") else ["pc", "pad", "phone"]
        hit = next(((w, new_frames.get((pg["name"], w)) or pg["frames"][w]) for w in widths
                    if new_frames.get((pg["name"], w)) or pg["frames"][w]), None)
        if not hit:
            notes.append(f"flow {f['name']}: page {pg['name']} has no frame" + (f" at {f['width']}" if f.get("width") else "")
                         + " in Figma yet, so the flow has no start")
            continue
        w, fid = hit
        name = f["name"].replace("{page}", pg["name"]).replace("{width}", w).replace("{px}", str(page_px(m, pg, w)))
        out.append({"name": name, "frame": fid, "page": pg["name"], "width": w})
    return out


def tidy_jobs(frame, layers, targets, taken):
    """Names the capture left in a frame that would read as roles and are none (rules section 2: a role is read from
    the prefix before the colon): the layer that carried a text element's role name, whose text layer inside got the
    name, and the wrappers the capture names `<name>:margin`. They become plain names (`Heading 1`, `List margin`).
    A text layer is named by its words, and words like `https://example.org` read as a prefix nobody knows, which
    Figma to HTML's preflight refuses: such a name gets a space after its colon."""
    out = []
    for L in layers:
        if L["id"] in taken:
            continue
        name = L["name"]
        margin = name.endswith(":margin")
        base = name[:-len(":margin")] if margin else name
        target = next((t for t in targets if carries(base, t)), None)
        if target:
            base = strip_marker(base, target) or ("Text" if target.split(":")[0] in TEXT_ROLES else "Container")
        new, why = base + (" margin" if margin else ""), "a margin wrapper of the capture" if margin else f"carried the name of {target}"
        if new == name and L["type"] == "TEXT" and ROLE_LIKE.match(name) and (L.get("text") or "").startswith(name[:40]):
            new, why = name.replace(":", ": ", 1), "its words read as a role prefix"
        if new != name:
            out.append({"frame": frame, "id": L["id"], "was": name, "name": new, "why": why})
    return out


# name.js: frames first (moved onto the page if Figma put them elsewhere, placed at the map layout's place or beside the
# reference frame or to the right of everything, never over anything; whatever is not one of the frames this part
# places is only read; `near` are the frames placed by another part that this part's jobs lie in), then the jobs. A job is
# skipped when its layer is gone, lies outside its frame, or was renamed since the read. An annotation or a prototype
# link that is already on a layer and differs is kept and reported. Last, the names the capture left that would read
# as roles (plan `tidy`) are made plain, each only while the layer still has the name that was read.
NAMEJS = r"""const C=__CFG__;
const pg=figma.root.children.find(p=>p.name===C.page);
if(!pg)return {error:'no page named '+C.page,pages:figma.root.children.map(p=>p.name)};
await pg.loadAsync();
const res={page:C.page,part:C.part,frames:[],named:[],kept:[],annotated:[],linked:[],tidied:[],skipped:[],errors:[]};
const box=n=>({x:n.x,y:n.y,w:n.width,h:n.height});
const hit=(a,b,g)=>a.x<b.x+b.w+g&&b.x<a.x+a.w+g&&a.y<b.y+b.h+g&&b.y<a.y+a.h+g;
const ours=new Set(C.frames.map(f=>f.id)),G=C.gap;
const obst=pg.children.filter(n=>!ours.has(n.id)).map(box);
const F={},last={};
for(const f of C.frames){const n=await figma.getNodeByIdAsync(f.id);
  if(!n){res.errors.push([f.id,f.name,'frame not found']);continue;}
  if(!n.parent||n.parent.type!=='PAGE'){res.errors.push([f.id,f.name,'not a top-level frame: inside '+(n.parent?n.parent.name:'nothing')]);continue;}
  const from=n.parent.name,was=n.name;let moved=false;
  if(n.parent.id!==pg.id){pg.appendChild(n);moved=true;}
  const b=box(n);
  if(f.at){if(n.x!==f.at[0]||n.y!==f.at[1]){n.x=f.at[0];n.y=f.at[1];moved=true;}}
  else if(moved||n.name!==f.name||obst.some(o=>hit(b,o,0))){
    const ref=f.ref?await figma.getNodeByIdAsync(f.ref):null,prev=last[f.page];let x,y;
    if(prev){x=prev.x+prev.w+G;y=prev.y;}
    else if(ref&&ref.parent&&ref.parent.id===pg.id){x=ref.x+ref.width+G;y=ref.y;}
    else if(obst.length){x=Math.max.apply(null,obst.map(o=>o.x+o.w))+G;y=Math.min.apply(null,obst.map(o=>o.y));}
    else{x=0;y=0;}
    for(let i=0;i<10000;i++){const o=obst.find(o=>hit({x:x,y:y,w:b.w,h:b.h},o,G));if(!o)break;x=o.x+o.w+G;}
    if(n.x!==x||n.y!==y){n.x=x;n.y=y;moved=true;}}
  if(n.name!==f.name)n.name=f.name;
  const nb=box(n);obst.push(nb);last[f.page]=nb;F[f.id]=n;
  res.frames.push({id:n.id,name:n.name,was:was,from:from,moved:moved,box:[nb.x,nb.y,nb.w,nb.h]});}
for(const id of C.near||[]){const n=await figma.getNodeByIdAsync(id);if(n&&n.parent&&n.parent.id===pg.id)F[id]=n;}
const within=(n,f)=>{for(let p=n.parent;p;p=p.parent)if(p.id===f.id)return true;return false;};
for(const j of C.jobs){const f=F[j.frame];
  if(!f){res.skipped.push([j.id,j.name,'its frame was not placed']);continue;}
  const n=await figma.getNodeByIdAsync(j.id);
  if(!n){res.skipped.push([j.id,j.name,'layer gone']);continue;}
  if(!within(n,f)){res.skipped.push([j.id,j.name,'layer is outside its frame']);continue;}
  if(n.name!==j.was&&n.name!==j.name){res.skipped.push([j.id,j.name,'renamed since the read: '+n.name]);continue;}
  if(n.name!==j.name){n.name=j.name;res.named.push(n.id);}else res.kept.push(n.id);
  if(j.alt!==null){
    if(!('annotations' in n))res.errors.push([n.id,j.name,'this kind of layer ('+n.type+') takes no annotation']);
    else{const cur=(n.annotations||[]).map(a=>a.label||a.labelMarkdown||'');
      if(cur.includes(j.alt)){}
      else if(cur.length)res.skipped.push([n.id,j.name,'another annotation is on it, kept: '+cur[0].slice(0,60)]);
      else try{n.annotations=[{label:j.alt}];res.annotated.push(n.id);}catch(e){res.errors.push([n.id,j.name,'annotation: '+e.message]);}}}
  if(j.link){
    const want=j.link.url!==undefined?{type:'URL',url:j.link.url}:{type:'NODE',destinationId:j.link.frame,navigation:'NAVIGATE',transition:null};
    if(!('reactions' in n))res.errors.push([n.id,j.name,'this kind of layer ('+n.type+') takes no prototype link']);
    else{const cur=[];for(const r of n.reactions||[])for(const a of (r.actions||(r.action?[r.action]:[])))if(a)cur.push(a);
      if(cur.some(a=>a.type===want.type&&(a.type==='URL'?a.url===want.url:a.destinationId===want.destinationId))){}
      else if(cur.length)res.skipped.push([n.id,j.name,'another prototype link is on it, kept']);
      else try{await n.setReactionsAsync([{trigger:{type:'ON_CLICK'},actions:[want]}]);res.linked.push(n.id);}catch(e){res.errors.push([n.id,j.name,'link: '+e.message]);}}}}
for(const t of C.tidy){const f=F[t.frame];if(!f)continue;
  const n=await figma.getNodeByIdAsync(t.id);
  if(!n||!within(n,f))continue;
  if(n.name===t.was){n.name=t.name;res.tidied.push(n.id);}
  else if(n.name!==t.name)res.skipped.push([t.id,t.name,'renamed since the read: '+n.name]);}
if(C.flows){const ids=new Set(C.flows.map(f=>f.frame)),nm=new Set(C.flows.map(f=>f.name));
  const cur=(pg.flowStartingPoints||[]).map(p=>({nodeId:p.nodeId,name:p.name}));
  const keep=cur.filter(p=>!ids.has(p.nodeId)&&!nm.has(p.name)),want=[];
  for(const f of C.flows){const n=await figma.getNodeByIdAsync(f.frame);
    if(!n||!n.parent||n.parent.id!==pg.id){res.errors.push([f.frame,f.name,'flow start: not a top-level frame of '+C.page]);continue;}
    want.push({nodeId:n.id,name:f.name});}
  const next=keep.concat(want),changed=JSON.stringify(next)!==JSON.stringify(cur);
  if(changed)try{pg.flowStartingPoints=next;}catch(e){res.errors.push(['',C.page,'flows: '+e.message]);}
  res.flows={set:want.map(p=>p.name),kept:keep.length,changed:changed};}
return res;"""


def name_scripts(plan, gap, max_chars=SCRIPT_CHARS):
    """The text of name.js, split when it would pass `max_chars`: the frames first, then the jobs, then the names to
    tidy, and the flows' starts in the last part. A part carries only the frames it places, and the ids of the
    frames its jobs lie in (`near`), so a long list of links costs no frame list per part. Run the parts in order;
    every part is safe to run again (a layer already named, annotated or linked as planned is kept)."""
    frames = [{k: f[k] for k in ("id", "name", "page", "ref", "at") if k in f} for f in plan["frames"]]
    items = [("frames", f) for f in frames]
    items += [("jobs", {"frame": j["frame"], "id": j["id"], "was": j["was"], "name": j["name"], "alt": j["alt"], "link": j["link"]})
              for j in plan["jobs"]]
    items += [("tidy", {"frame": t["frame"], "id": t["id"], "was": t["was"], "name": t["name"]}) for t in plan.get("tidy") or []]
    flows = [{"name": f["name"], "frame": f["frame"]} for f in plan.get("flows") or []]

    def text(part, share, last=False):
        placed = [x for k, x in share if k == "frames"]
        mine = {x["id"] for x in placed}
        near = list(dict.fromkeys(x["frame"] for k, x in share if k != "frames" and x["frame"] not in mine))
        cfg = {"page": plan["page"], "gap": gap, "part": part, "frames": placed,
               "jobs": [x for k, x in share if k == "jobs"], "tidy": [x for k, x in share if k == "tidy"]}
        if near:
            cfg["near"] = near
        if last and flows:
            cfg["flows"] = flows
        return NAMEJS.replace("__CFG__", json.dumps(cfg, ensure_ascii=False, separators=(",", ":")))
    parts, share = [], []
    for it in items:
        if share and len(text(0, share + [it])) > max_chars:
            parts.append(share)
            share = []
        share.append(it)
    if share and flows and len(text(0, share, True)) > max_chars:
        parts.append(share)
        share = []
    parts.append(share)
    return [text(i + 1, s, i == len(parts) - 1) for i, s in enumerate(parts)]


def cmd_name_js(a):
    m = load_map(a.map)
    out = out_dir(a)
    up = load_uploads(out)
    if not up["frames"]:
        sys.exit("no frame recorded: run `uploaded` first")
    if not a.read:
        sys.exit("name-js needs --read <the saved return of read.js>")
    read = load_read(a.read)
    prep = json.loads((out / "prepare.json").read_text(encoding="utf-8")) if (out / "prepare.json").is_file() else None
    picks = {}
    for p in a.pick or []:
        k, _, v = p.partition("=")
        picks[k.strip()] = node_id(v)
    plan = make_plan(m, up, read, prep, a.match_tolerance, picks, a.by_order, a.gap)
    write(out / "plan.json", dump(plan))
    scripts = name_scripts(plan, a.gap, a.script_chars)
    big = [i + 1 for i, x in enumerate(scripts) if len(x) > CODE_MAX_CHARS]
    if big:
        sys.exit(f"part {', '.join(map(str, big))} of name.js would pass the {CODE_MAX_CHARS:,} characters use_figma "
                 f"takes: give --script-chars under {CODE_MAX_CHARS} (a part over it holds one frame or link that long)")
    for old in out.glob("name*.js"):
        old.unlink()
    files = []
    for i, s in enumerate(scripts):
        f = out / ("name.js" if len(scripts) == 1 else f"name.{i + 1}.js")
        write(f, s)
        files.append(f.name)
    for f in plan["frames"]:
        n = sum(1 for j in plan["jobs"] if j["frame"] == f["id"])
        t = sum(1 for x in plan["tidy"] if x["frame"] == f["id"])
        print(f"{f['name']} <- {f['id']}: {n} layers to name" + (f", {t} names of the capture made plain" if t else "")
              + (f", beside {f['ref']}" if f["ref"] else ""))
    if plan.get("layout"):
        L = plan["layout"]
        print(f"layout: {len(L['rows'])} rows from x {L['origin'][0]:g}, y {L['origin'][1]:g}, {L['gap']} px apart: "
              + " | ".join(", ".join(r) for r in L["rows"]))
    names = {f["id"]: f["name"] for f in plan["frames"]}
    for f in plan.get("flows") or []:
        print(f"flow {f['name']} starts on {names.get(f['frame'], f['frame'])}")
    linked = [j for j in plan["jobs"] if j["link"]]
    if linked:
        print(f"{len(linked)} prototype links, {sum(1 for j in linked if j.get('target') is not None)} of them from a target "
              "(no href)")
    for u in plan["unmatched"]:
        print(f"  not found: {u['page']}@{u['width']} {u['name']}: {u['why']}"
              + (f" (candidates: {', '.join(c[0] + ' ' + c[1] for c in u['candidates'])})" if u["candidates"] else ""))
    for n in plan["notes"]:
        print(f"  note: {n}")
    if own_names(m):
        print("these frames have the project's own names, not page:<page>@<width>: Figma to HTML finds them through "
              "its config's `pages` (rules section 2). Lines for it (the widest frame of each page):")
        for pg in m["pages"]:
            fr = [f for f in plan["frames"] if f["page"] == pg["name"] and not f["derived"]]
            if fr:
                print(f"  - {{ name: {pg['name']}, frame: '{fr[0]['name']}', kind: {pg.get('kind') or 'screen'} }}")
    print(f"{len(plan['jobs'])} layers found, {len(plan['unmatched'])} not found -> {out / 'plan.json'}")
    print(f"run {', '.join(files)} with use_figma on the Figma file (in order), save each return, read the page again "
          f"(read.js -> after.json), then `verify --before ... --after ...`"
          + ("; settle a layer by hand with --pick PAGE/WIDTH/ELEMENT=NODE and run name-js again" if plan["unmatched"] else ""))


# --- verify ---------------------------------------------------------------------------------------------------------
def finding(level, frame, what, detail="", box=None, got=None):
    """level: 'fix' (고칠 것), 'check' (확인) or 'info' (참고); frame: the frame's name or '' for the page."""
    return {"level": level, "frame": frame, "what": what, "detail": detail, "box": box, "got": got}


def fmt_box(b):
    return "(없음)" if not b else "[" + ", ".join(f"{v:g}" for v in b) + "]"


def overlap(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


def check(m, plan, before, after, tol):
    """Every finding of one run, and what `record` may write into the map."""
    out, matched = [], []
    page = m["figma"]["page"]
    ours = {f["id"] for f in plan["frames"]}
    a_frames = {f["id"]: f for f in after["frames"]}
    a_layers = {L["id"]: L for L in after["layers"]}
    b_layers = {L["id"]: L for L in before["layers"]}
    jobs = {j["id"]: j for j in plan["jobs"]}
    tidy = {t["id"]: t for t in plan.get("tidy") or []}

    # 1. what people made: the page's other top-level layers are the same before and after. Inside them only when
    # both reads hashed it (read-js --hashes): a scoped read has no hash, and a hashed read beside a scoped one would make
    # every frame look changed.
    hashed = all("hash" in t for t in before["tops"] + after["tops"] if t["id"] not in ours)
    b_tops = {t["id"]: t for t in before["tops"] if t["id"] not in ours}
    a_tops = {t["id"]: t for t in after["tops"] if t["id"] not in ours}
    for i, t in b_tops.items():
        n = a_tops.get(i)
        if n is None:
            out.append(finding("fix", "", f"원래 있던 층이 없어졌습니다: {t['name']}", f"id {i}"))
        elif n["box"] != t["box"]:
            out.append(finding("fix", "", f"원래 있던 층의 위치나 크기가 바뀌었습니다: {t['name']}", f"{fmt_box(t['box'])} → {fmt_box(n['box'])}"))
        elif n["name"] != t["name"]:
            out.append(finding("fix", "", f"원래 있던 층의 이름이 바뀌었습니다: {t['name']}", f"id {i}: {t['name']} → {n['name']}"))
        elif hashed and (n["hash"], n["count"]) != (t["hash"], t["count"]):
            out.append(finding("fix", "", f"원래 있던 층의 안쪽이 바뀌었습니다: {t['name']}",
                               f"id {i}" + (f", 층 {t['count']}개 → {n['count']}개" if n["count"] != t["count"] else ", 이름·자리·글자·그림·링크·주석 중 하나")))
    for i, t in a_tops.items():
        if i not in b_tops:
            out.append(finding("check", "", f"확인하는 사이 새 층이 생겼습니다: {t['name']}", f"id {i} (이 도구가 만든 것이 아닙니다)"))

    # 2. the frames: on the page, named, the right width, over nothing
    for f in plan["frames"]:
        n = a_frames.get(f["id"])
        if n is None:
            out.append(finding("fix", f["name"], "화면을 Figma에서 찾지 못했습니다", f"id {f['id']}"))
            continue
        if not n["top"] or n["page"] != page:
            out.append(finding("fix", f["name"], f"화면이 '{page}' 쪽의 맨 위 층이 아닙니다", f"지금 있는 곳: {n['page']}"))
        if n["name"] != f["name"]:
            out.append(finding("fix", f["name"], "화면 이름이 다릅니다", f"기대 {f['name']}, 실제 {n['name']}"))
        if abs(n["box"][2] - f["px"]) > tol:
            out.append(finding("fix", f["name"], "화면 폭이 다릅니다", f"기대 {f['px']}px, 실제 {n['box'][2]:g}px"))
        if f.get("at") and not close(n["box"][:2], f["at"], tol):
            out.append(finding("check", f["name"], "화면이 줄 배치(layout)의 자리에 있지 않습니다",
                               f"기대 x {f['at'][0]:g}, y {f['at'][1]:g}, 실제 x {n['box'][0]:g}, y {n['box'][1]:g}"))
        for t in after["tops"]:
            if t["id"] != f["id"] and overlap(n["box"], t["box"]):
                out.append(finding("fix", f["name"], f"다른 층과 겹쳐 있습니다: {t['name']}", f"{fmt_box(n['box'])} / {fmt_box(t['box'])}"))
            if t["id"] != f["id"] and t["name"] == f["name"]:
                out.append(finding("check", f["name"], "같은 이름의 화면이 하나 더 있습니다", f"id {t['id']}: 어느 쪽을 남길지 정해 주세요"))

    # the prototype's flows: ours start where the plan says, and the flows a person set are as they were
    want = {(f["frame"], f["name"]) for f in plan.get("flows") or []}
    a_flows = {tuple(x) for x in after.get("flows") or []}
    for fid, name in sorted(want - a_flows):
        out.append(finding("fix", "", f"흐름 시작점이 없습니다: {name}", f"시작 화면 id {fid}"))
    mine = {fid for fid, _ in want} | {name for _, name in want}
    b_other = {tuple(x) for x in before.get("flows") or [] if x[0] not in mine and x[1] not in mine}
    a_other = {tuple(x) for x in after.get("flows") or [] if x[0] not in mine and x[1] not in mine}
    for fid, name in sorted(b_other - a_other):
        out.append(finding("fix", "", f"원래 있던 흐름 시작점이 없어졌습니다: {name}", f"시작 화면 id {fid}"))
    for fid, name in sorted(a_other - b_other):
        out.append(finding("check", "", f"확인하는 사이 새 흐름 시작점이 생겼습니다: {name}", f"시작 화면 id {fid}"))

    # 3. the elements: found, named, in place, with alt text and link
    for u in plan["unmatched"]:
        fname = next(f["name"] for f in plan["frames"] if f["id"] == u["frame"])
        why = u["why"]
        if "one layer of both" in why:
            # the capture merged a wrapper with its only child: the fix is in the page, not in Figma (issue item 8)
            why += (" — Figma가 감싸개와 그 안의 하나뿐인 요소를 한 층으로 합쳤습니다. Figma가 아니라 원본 페이지나 연결 표에서 고치세요: "
                    "둘 중 하나만 연결 표에 두거나, SVG 길(2b)로 올리면 둘 다 층으로 남습니다")
        out.append(finding("fix", fname, f"{u['name']}: 층을 찾지 못했습니다", why, box=u["expect"]))
    for n in plan["notes"]:
        out.append(finding("fix", "", n))
    for j in plan["jobs"]:
        fname = next(f["name"] for f in plan["frames"] if f["id"] == j["frame"])
        L = a_layers.get(j["id"])
        if L is None:
            out.append(finding("fix", fname, f"{j['name']}: 층이 없어졌습니다", f"id {j['id']}", box=j["expect"]))
            continue
        ok = True
        if L["name"] != j["name"]:
            ok = False
            out.append(finding("fix", fname, f"{j['name']}: 이름이 붙지 않았습니다", f"실제 이름 {L['name']}", box=j["expect"], got=L.get("box")))
        # a text layer may be narrower than its element (it hugs its words): inside the element's box is in place
        in_place = close(L["box"], j["expect"], tol) or (j["name"].split(":")[0] in TEXT_ROLES and inside(L["box"], j["expect"], tol)) \
            if j["expect"] and L.get("box") else True
        if not in_place:
            out.append(finding("check", fname, f"{j['name']}: 위치나 크기가 다릅니다",
                               f"기대 {fmt_box(j['expect'])}, 실제 {fmt_box(L['box'])}, 허용 {tol:g}px", box=j["expect"], got=L["box"]))
        if j["alt"] is not None and j["alt"] not in (L.get("annotations") or []):
            ok = False
            out.append(finding("fix", fname, f"{j['name']}: 그림 설명이 주석에 없습니다",
                               f"기대 '{j['alt']}', 실제 {L.get('annotations') or '없음'}", box=j["expect"], got=L.get("box")))
        if j["name"].split(":")[0] in ("img", "drawing") and j["alt"] is None:
            out.append(finding("fix", fname, f"{j['name']}: 연결 표에 그림 설명(alt)이 없습니다", "꾸밈용이면 빈 글자로 적어 주세요", box=j["expect"]))
        if j["link"]:
            want = ["ON_CLICK", "URL", j["link"]["url"], None] if "url" in j["link"] else ["ON_CLICK", "NODE", j["link"]["frame"], "NAVIGATE"]
            if want not in (L.get("reactions") or []):
                ok = False
                out.append(finding("fix", fname, f"{j['name']}: 링크가 걸리지 않았습니다",
                                   f"기대 {want[2]}, 실제 {L.get('reactions') or '없음'}", box=j["expect"], got=L.get("box")))
        elif j["href"] is not None or j.get("target") is not None:
            out.append(finding("fix", fname, f"{j['name']}: 링크를 걸 수 없었습니다", j.get("link_note", ""), box=j["expect"]))
        if j.get("link_note") and j["link"]:
            out.append(finding("info", fname, f"{j['name']}: {j['link_note']}"))
        if j.get("file_note"):
            out.append(finding("check", fname, f"{j['name']}: 그림 파일 이름과 층 이름이 다릅니다", j["file_note"]))
        if j["how"].startswith("order"):
            out.append(finding("check", fname, f"{j['name']}: 이름을 잃은 층을 순서로 찾았습니다. 맞는지 보세요", j["how"],
                               box=j["expect"], got=L.get("box")))
        if "outermost" in j["how"]:
            out.append(finding("info", fname, f"{j['name']}: 같은 상자의 층이 여럿이라 가장 바깥 층에 이름을 붙였습니다", j["how"]))
        if ok:
            matched.append({"page": j["page"], "width": j["width"], "element": j["element"], "node": j["id"]})

    # 4. inside our frames: no layer added or removed, and only the planned names changed
    for f in plan["frames"]:
        b_ids = {i for i, L in b_layers.items() if L["frame"] == f["id"]}
        a_ids = {i for i, L in a_layers.items() if L["frame"] == f["id"]}
        if f["id"] not in a_frames or not b_ids:
            continue
        if a_ids != b_ids:
            out.append(finding("check", f["name"], "화면 안의 층 수가 달라졌습니다", f"없어진 층 {len(b_ids - a_ids)}개, 새 층 {len(a_ids - b_ids)}개"))
        for i in sorted(a_ids & b_ids):
            B, A = b_layers[i], a_layers[i]
            if A["name"] != B["name"] and i not in jobs and not (i in tidy and A["name"] == tidy[i]["name"]):
                out.append(finding("fix", f["name"], f"연결 표에 없는 층의 이름이 바뀌었습니다: {B['name']} → {A['name']}", f"id {i}"))
            if i in tidy and A["name"] == tidy[i]["was"]:
                out.append(finding("check", f["name"], f"가져오기가 붙인 이름이 그대로 남아 있습니다: {A['name']}",
                                   f"id {i}: 역할 이름처럼 읽힐 수 있어 {tidy[i]['name']}(으)로 바꾸려던 층입니다"))
            if A.get("box") != B.get("box") or A.get("text") != B.get("text"):
                out.append(finding("fix", f["name"], f"층의 위치·크기나 글자가 바뀌었습니다: {A['name']}", f"id {i}, {fmt_box(B.get('box'))} → {fmt_box(A.get('box'))}"))
        # 5. fonts Figma does not have: the layer keeps the font's name and is drawn in another font, so its box differs
        gone = {}
        for i in a_ids:
            if a_layers[i].get("missing"):
                gone[a_layers[i]["missing"]] = gone.get(a_layers[i]["missing"], 0) + 1
        if gone:
            out.append(finding("check", f["name"], "Figma에 없는 글꼴이 있습니다: " + ", ".join(f"{k} (글자 층 {v}개)" for k, v in sorted(gone.items())),
                               "다른 글꼴로 그려져 글자 폭이 달라지고 옆 층이 밀릴 수 있습니다. Figma에 있는 글꼴을 쓰거나 Figma에 글꼴을 올려 주세요"))
    return out, matched


def schematic(frame, box, items):
    """A small drawing of one frame: each finding's expected box as an outline, what was found filled."""
    w, h = box[2] or 1, box[3] or 1
    k = 320 / w
    rects = [f'<rect x="0" y="0" width="{w * k:.1f}" height="{h * k:.1f}" class="fr"/>']
    for it in items:
        if it["got"]:
            g = it["got"]
            rects.append(f'<rect x="{g[0] * k:.1f}" y="{g[1] * k:.1f}" width="{g[2] * k:.1f}" height="{g[3] * k:.1f}" class="got"/>')
        if it["box"]:
            e = it["box"]
            rects.append(f'<rect x="{e[0] * k:.1f}" y="{e[1] * k:.1f}" width="{e[2] * k:.1f}" height="{e[3] * k:.1f}" class="exp"/>')
    return f'<svg viewBox="-2 -2 {w * k + 4:.1f} {h * k + 4:.1f}" width="{w * k + 4:.0f}" role="img" aria-label="{html.escape(frame)}">{"".join(rects)}</svg>'


LEVELS = (("fix", "고칠 것"), ("check", "확인"), ("info", "참고"))


def review_html(plan, after, findings, counts):
    boxes = {f["id"]: f["box"] for f in after["frames"]}
    parts = []
    groups = [("", "쪽 전체")] + [(f["name"], f["name"]) for f in plan["frames"]]
    for key, title in groups:
        items = [x for x in findings if x["frame"] == key]
        fid = next((f["id"] for f in plan["frames"] if f["name"] == key), None)
        n_jobs = sum(1 for j in plan["jobs"] if j["frame"] == fid)
        head = f"<h2>{html.escape(title)}" + (f" <small>이름 붙인 층 {n_jobs}개</small>" if fid else "") + "</h2>"
        if not items:
            parts.append(head + "<p class=ok>통과</p>")
            continue
        rows = "".join(
            f"<tr class={x['level']}><td>{dict(LEVELS)[x['level']]}</td><td>{html.escape(x['what'])}</td><td>{html.escape(x['detail'])}</td></tr>"
            for lv, _ in LEVELS for x in items if x["level"] == lv)
        pic = schematic(key, boxes[fid], [x for x in items if x["box"] or x["got"]]) if fid in boxes else ""
        parts.append(f"{head}<div class=row><table>{rows}</table>{pic}</div>")
    verdict = "통과: 모든 요소가 제 층을 찾았고, 다른 것은 바뀌지 않았습니다." if not counts["fix"] else f"고칠 것 {counts['fix']}건이 있습니다."
    return ("<!doctype html><html lang=ko><meta charset=utf-8><title>HTML to Figma 확인</title><style>"
            "body{font:15px/1.6 system-ui,sans-serif;margin:32px;color:#111}h1{font-size:22px}h2{font-size:17px;margin-top:32px}"
            "small{font-weight:400;color:#666}table{border-collapse:collapse}td{border-top:1px solid #ddd;padding:6px 12px 6px 0;vertical-align:top}"
            "td:first-child{white-space:nowrap}.fix td:first-child{font-weight:700}.info{color:#666}.ok{color:#666}.row{display:flex;gap:32px;align-items:flex-start;flex-wrap:wrap}"
            "svg .fr{fill:#fafafa;stroke:#bbb}svg .exp{fill:none;stroke:#111;stroke-dasharray:4 3}svg .got{fill:#d33;fill-opacity:.25;stroke:#d33}"
            "</style>"
            f"<h1>HTML to Figma 확인 · {html.escape(plan['page'])}</h1><p><b>{verdict}</b> 확인 {counts['check']}건, 참고 {counts['info']}건. "
            f"화면 {len(plan['frames'])}개, 이름 붙인 층 {len(plan['jobs'])}개.</p>"
            "<p>그림에서 점선은 연결 표가 말하는 자리, 붉은 상자는 Figma에서 실제로 읽은 자리입니다. "
            "이 확인은 이름·자리·그림 설명·링크만 봅니다. 규칙 전체는 Figma to HTML의 변환 전 검사가 봅니다.</p>"
            + "".join(parts) + "</html>\n")


def cmd_verify(a):
    m = load_map(a.map)
    out = out_dir(a)
    plan = read_json(out / "plan.json", "plan (run name-js first)")
    if not a.before or not a.after:
        sys.exit("verify needs --before <read saved before name.js> and --after <read saved after it>")
    before, after = load_read(a.before), load_read(a.after)
    findings, matched = check(m, plan, before, after, a.tolerance)
    counts = {lv: sum(1 for x in findings if x["level"] == lv) for lv, _ in LEVELS}
    result = {"version": 1, "ok": counts["fix"] == 0, "counts": counts, "tolerance": a.tolerance,
              "frames": [{k: f[k] for k in ("id", "page", "width", "name", "derived")} for f in plan["frames"]],
              "matched": matched, "findings": findings}
    write(out / "verify" / "result.json", dump(result))
    write(out / "verify" / "review.html", review_html(plan, after, findings, counts))
    for lv, label in LEVELS:
        for x in findings:
            if x["level"] == lv:
                print(f"{label}  {x['frame'] or '쪽 전체'}: {x['what']}" + (f" ({x['detail']})" if x["detail"] else ""))
    print(f"{len(matched)} of {len(plan['jobs']) + len(plan['unmatched'])} elements verified; "
          f"fix {counts['fix']}, check {counts['check']}, info {counts['info']} -> {out / 'verify' / 'review.html'}")
    print("the full check of the new frames is Figma to HTML's preflight (rules section 5); run it on them next")
    if counts["fix"]:
        sys.exit(1)


# --- record ---------------------------------------------------------------------------------------------------------
def cmd_record(a):
    m = load_map(a.map)
    out = out_dir(a)
    res = read_json(out / "verify" / "result.json", "verify result (run verify first)")
    if not res["ok"] and not a.force:
        sys.exit("the last verify has things to fix; fix them and verify again (or --force to record what did match)")
    wrote, kept = [], []
    for f in res["frames"]:
        pg = page_of(m, f["page"])
        if f["derived"]:
            kept.append(f"{f['name']}: a derived frame is a review copy, not written to the map")
            continue
        cur = pg["frames"][f["width"]]
        if cur is None or (a.replace and cur != f["id"]):
            pg["frames"][f["width"]] = f["id"]
            wrote.append(f"{f['name']}: frame {f['id']}")
        elif cur != f["id"]:
            kept.append(f"{f['name']}: the map already names frame {cur}; --replace points it at {f['id']}")
    ours = {(f["page"], f["width"]): f["id"] for f in res["frames"] if not f["derived"]}
    n = 0
    for pg in m["pages"]:
        main = next((w for w in ("pc", "pad", "phone") if pg["frames"][w]), None)   # `node` is the layer in the widest frame
        if main is None or ours.get((pg["name"], main)) != pg["frames"][main]:
            continue
        nodes = {x["element"]: x["node"] for x in res["matched"] if (x["page"], x["width"]) == (pg["name"], main)}
        for el in pg["elements"]:
            if el["id"] in nodes and (el["node"] is None or a.replace):
                n += el["node"] != nodes[el["id"]]
                el["node"] = nodes[el["id"]]
    if wrote or n:
        write(a.map, dump(m))
    for line in wrote + kept:
        print(line)
    print(f"{len(wrote)} frames and {n} layer ids written to {a.map}" if wrote or n else "nothing to write: the map already holds these ids")


# --- main -----------------------------------------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], epilog=__doc__.split("\n\n", 1)[1],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", nargs="?", choices=["prepare", "fonts-js", "capture-url", "uploaded", "upload", "text-js", "read-js",
                                               "name-js", "verify", "record"])
    ap.add_argument("--map", help="the build's figma-map.json")
    ap.add_argument("--out", help="the run's folder, in the project")
    ap.add_argument("--page", action="append", help="prepare, uploaded: a page of the map")
    ap.add_argument("--widths", help="prepare: phone,pad,pc")
    ap.add_argument("--base-url", help="prepare: the address a local server serves the pages at")
    ap.add_argument("--browser", action="store_true", help="prepare: render the page in Edge or Chrome and measure")
    ap.add_argument("--fill-boxes", action="store_true", help="prepare --browser: write measured boxes into the map")
    ap.add_argument("--fetch-external", action="store_true", help="prepare: also inline files from other hosts")
    ap.add_argument("--capture-script", nargs="?", const=CAPTURE_SCRIPT, metavar="URL",
                    help="prepare: add Figma's capture script to each document (default address: the one "
                         "generate_figma_design names; give another if its answer names another)")
    ap.add_argument("--svg", action="store_true", help="prepare: also write each document as an SVG file (the SVG route)")
    ap.add_argument("--urls", help="upload: a file holding upload_assets' answer (its upload addresses)")
    ap.add_argument("--again", action="store_true", help="upload: upload files that were uploaded before as well")
    ap.add_argument("--per-call", type=int, default=20, help="text-js: frames per script (default 20)")
    ap.add_argument("--url", help="capture-url: the address generate_figma_design's answer names")
    ap.add_argument("--width", help="uploaded: phone, pad or pc")
    ap.add_argument("--node", help="uploaded: the id of the frame Figma made")
    ap.add_argument("--derived", choices=["yes", "no"], help="uploaded: overrule whether the frame is a derived layout")
    ap.add_argument("--from", dest="start", type=int, default=0, help="read-js: continue from this layer")
    ap.add_argument("--hashes", action="store_true", help="read-js: also hash the whole inside of every top-level layer, so "
                    "verify sees a change inside a frame a person made (walks the whole page: slow on a page of many frames)")
    ap.add_argument("--budget", type=int, default=READ_BUDGET, help=f"read-js: bytes per return (use_figma returns up to {RETURN_MAX_BYTES})")
    ap.add_argument("--read", nargs="+", help="name-js: the saved return(s) of read.js")
    ap.add_argument("--pick", action="append", help="name-js: PAGE/WIDTH/ELEMENT=NODE")
    ap.add_argument("--by-order", action="store_true",
                    help="name-js: find a layer the capture left without its name by its place among its parent's "
                         "children, when the counts agree (prepare.json says each element's place)")
    ap.add_argument("--match-tolerance", type=float, default=4.0, help="name-js: px a layer's box may differ to be found (default 4)")
    ap.add_argument("--gap", type=int, default=200, help="name-js: px between frames on the canvas (default 200; "
                                                         "the map's figma.layout.gap wins)")
    ap.add_argument("--script-chars", type=int, default=SCRIPT_CHARS,
                    help=f"name-js: characters per part of name.js (default {SCRIPT_CHARS}; use_figma takes {CODE_MAX_CHARS})")
    ap.add_argument("--before", nargs="+", help="verify: the read saved before name.js")
    ap.add_argument("--after", nargs="+", help="verify: the read saved after name.js")
    ap.add_argument("--tolerance", type=float, default=2.0, help="verify: px a box may differ (default 2, rules section 4)")
    ap.add_argument("--replace", action="store_true", help="record: overwrite ids already in the map")
    ap.add_argument("--force", action="store_true", help="record: write what matched although verify has things to fix")
    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_help()
        return
    {"prepare": cmd_prepare, "fonts-js": cmd_fonts_js, "capture-url": cmd_capture_url, "uploaded": cmd_uploaded, "upload": cmd_upload, "text-js": cmd_text_js, "read-js": cmd_read_js, "name-js": cmd_name_js,
     "verify": cmd_verify, "record": cmd_record}[a.cmd](a)


if __name__ == "__main__":
    main()
