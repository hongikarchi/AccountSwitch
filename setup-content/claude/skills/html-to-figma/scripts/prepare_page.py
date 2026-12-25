"""Freeze one built page at one width into a self-contained HTML document for Figma's capture (generate_figma_design):
every stylesheet inside the document, every picture and font as a data URI, no scripts of the page, the layout of that
width fixed (media queries resolved for the width, viewport-width units turned into px, the root element pinned to the
width: the captured frame takes the root element's width, whatever the browser window's). Every element of the map gets
its role name as `aria-label` (a picture also as `alt`), because that is what the capture writes into the layer's name;
`id` and `data-name` do not reach Figma (references/figma-tools.md).

Used by html_to_figma.py `prepare`. Two ways to get the page:
- as written (a plain HTML+CSS page): the file, or the address on a local server, is read and its files are inlined;
- as shown (`--browser`, needed for a page that scripts build, such as the output of a TypeScript app): an installed
  Edge or Chrome renders the page at the width, the built DOM and the style sheets in force are taken from it, and the
  box of every element of the map is measured.
"""
import base64
import contextlib
import pathlib
import re
import sys
import threading
import urllib.parse
import urllib.request

MIME = {".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
        ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp",
        ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf"}
GENERIC_FONTS = {"serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif",
                 "ui-monospace", "ui-rounded", "emoji", "math", "fangsong", "inherit", "initial", "unset", "revert"}


class Missing(Exception):
    pass


class External(Exception):
    pass


def is_url(s):
    return s.startswith("http://") or s.startswith("https://")


class Source:
    """Where a page's files come from: a folder (`root`), or a server (`base_url`). A file on another host is read only
    with `fetch_external`; without it the reference is left as written and listed, because Figma loads no outside link."""

    def __init__(self, root, base_url=None, fetch_external=False):
        self.root = pathlib.Path(root).resolve()
        self.base_url = base_url.rstrip("/") + "/" if base_url else None
        self.fetch_external = fetch_external
        self.cache = {}

    def page(self, html):
        """The location of a page named in the map (a path relative to the map)."""
        if self.base_url:
            return urllib.parse.urljoin(self.base_url, html.replace("\\", "/"))
        return (self.root / html).resolve().as_posix()

    def join(self, base, ref):
        """The location `ref` points at when written in the file at `base`; None for what is not a file to inline."""
        ref = (ref or "").strip()
        if not ref or ref.startswith("#") or ref.startswith("data:"):
            return None
        if ref.startswith("file:"):
            return pathlib.Path(urllib.request.url2pathname(urllib.parse.urlparse(ref).path)).as_posix()
        if ref.startswith("//"):
            return "https:" + ref
        if is_url(ref):
            return ref
        if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", ref):
            return None   # mailto:, tel:, blob:, javascript:
        if is_url(base):
            return urllib.parse.urljoin(base, ref)
        path = urllib.parse.unquote(re.split(r"[?#]", ref, maxsplit=1)[0])
        if not path:
            return None
        if path.startswith("/"):
            return (self.root / path.lstrip("/")).resolve().as_posix()
        return (pathlib.Path(base).parent / path).resolve().as_posix()

    def read(self, loc):
        if loc in self.cache:
            return self.cache[loc]
        if is_url(loc):
            same = self.base_url and urllib.parse.urlparse(loc)[:2] == urllib.parse.urlparse(self.base_url)[:2]
            if not same and not self.fetch_external:
                raise External(loc)
            try:
                req = urllib.request.Request(loc, headers={"User-Agent": "html-to-figma-prepare"})
                with urllib.request.urlopen(req, timeout=20) as r:
                    data = r.read()
            except Exception as e:
                raise Missing(f"{loc}: {e}")
        else:
            p = pathlib.Path(loc)
            if not p.is_file():
                raise Missing(loc)
            data = p.read_bytes()
        self.cache[loc] = data
        return data


def new_report():
    return {"pictures": [], "fonts_inlined": [], "fonts": [], "external": [], "missing_files": [], "missing": [],
            "duplicate": [], "notes": []}


def note(rep, text):
    if text not in rep["notes"]:
        rep["notes"].append(text)


def mime_of(loc, data):
    ext = pathlib.PurePosixPath(urllib.parse.urlparse(loc).path if is_url(loc) else loc).suffix.lower()
    if ext in MIME:
        return MIME[ext]
    head = data[:256].lstrip()
    if head.startswith(b"\x89PNG"):
        return "image/png"
    if head.startswith(b"\xff\xd8"):
        return "image/jpeg"
    if head.startswith(b"GIF8"):
        return "image/gif"
    if head.startswith(b"RIFF") and b"WEBP" in head[:16]:
        return "image/webp"
    if head[:4] in (b"wOF2", b"wOFF"):   # Google Fonts gives files whose address has no ending
        return "font/woff2" if head[:4] == b"wOF2" else "font/woff"
    if head.startswith(b"<svg") or (head.startswith(b"<?xml") and b"<svg" in data[:2048]):
        return "image/svg+xml"
    return "application/octet-stream"


def data_uri(ref, loc, src, rep):
    """The data URI for a referenced file, or None when it stays as written (and is listed in the report)."""
    try:
        data = src.read(loc)
    except External:
        if ref not in rep["external"]:
            rep["external"].append(ref)
        return None
    except Missing:
        if ref not in rep["missing_files"]:
            rep["missing_files"].append(ref)
        return None
    mime = mime_of(loc, data)
    entry = {"src": pathlib.PurePosixPath(loc).name if ref.startswith("file:") else ref, "bytes": len(data), "mime": mime}
    bucket = rep["fonts_inlined"] if mime.startswith("font/") else rep["pictures"]
    if entry not in bucket:
        bucket.append(entry)
    return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"


# --- CSS ------------------------------------------------------------------------------------------------------------
def _skip(css, i):
    """If a comment, a string or a url(...) starts at i, the index just past it; else i."""
    if css.startswith("/*", i):
        j = css.find("*/", i + 2)
        return len(css) if j < 0 else j + 2
    c = css[i]
    if c in "\"'":
        j = i + 1
        while j < len(css) and css[j] != c:
            j += 2 if css[j] == "\\" else 1
        return min(j + 1, len(css))
    if css[i:i + 4].lower() == "url(":
        j = i + 4
        while j < len(css) and css[j] in " \t\r\n":
            j += 1
        if j < len(css) and css[j] in "\"'":
            j = _skip(css, j)
        k = css.find(")", j)
        return len(css) if k < 0 else k + 1
    return i


def _block_end(css, i):
    """css[i] is '{': the index of the '}' that closes it."""
    depth, j = 0, i
    while j < len(css):
        k = _skip(css, j)
        if k != j:
            j = k
            continue
        if css[j] == "{":
            depth += 1
        elif css[j] == "}":
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return len(css) - 1


def _prelude_end(css, i):
    """From an at-rule's '@': the index of its '{' or ';' (whichever comes first)."""
    j = i
    while j < len(css):
        k = _skip(css, j)
        if k != j:
            j = k
            continue
        if css[j] in "{;":
            return j
        j += 1
    return len(css)


def _length_px(v):
    m = re.fullmatch(r"\s*(-?\d*\.?\d+)\s*(px|em|rem)?\s*", v)
    if not m:
        return None
    n = float(m.group(1))
    if m.group(2) in ("em", "rem"):
        return n * 16
    return n if m.group(2) or n == 0 else None


def _media_term(t, px):
    """One term of a media query at a page `px` wide: True, False, or None when it does not depend on the width alone."""
    t = t.strip()
    if t in ("screen", "all", ""):
        return True
    if t in ("print", "speech", "tty", "tv", "projection", "handheld", "braille", "embossed", "aural"):
        return False
    m = re.fullmatch(r"\(\s*(min-width|max-width|width)\s*:\s*([^)]+)\)", t)
    if m:
        v = _length_px(m.group(2))
        if v is None:
            return None
        return px >= v if m.group(1) == "min-width" else px <= v if m.group(1) == "max-width" else px == v
    ops = {"<": lambda a, b: a < b, "<=": lambda a, b: a <= b, ">": lambda a, b: a > b, ">=": lambda a, b: a >= b,
           "=": lambda a, b: a == b}
    m = re.fullmatch(r"\(\s*([^<>=()]+?)\s*(<=|>=|<|>|=)\s*([^<>=()]+?)\s*(?:(<=|>=|<|>)\s*([^<>=()]+?)\s*)?\)", t)
    if m:
        parts = [m.group(1), m.group(3)] + ([m.group(5)] if m.group(4) else [])
        vals = [px if p.strip() == "width" else _length_px(p) for p in parts]
        if "width" not in [p.strip() for p in parts] or any(v is None for v in vals):
            return None
        ok = ops[m.group(2)](vals[0], vals[1])
        if m.group(4):
            ok = ok and ops[m.group(4)](vals[1], vals[2])
        return ok
    return None


def media_matches(query, px):
    """Whether a media query list holds at a page `px` wide. None: it depends on something else (hover, colour scheme,
    height, orientation), so the rule is kept as written."""
    results = []
    for q in query.lower().split(","):
        q = q.strip()
        neg = q.startswith("not ")
        q = re.sub(r"^(not|only)\s+", "", q)
        if re.search(r"\sor\s", q):
            results.append(None)
            continue
        terms = [_media_term(t, px) for t in re.split(r"\s+and\s+", q)]
        r = False if False in terms else None if None in terms else True
        results.append(r if r is None or not neg else not r)
    return True if True in results else None if None in results else False


def resolve_media(css, px, rep):
    """The style sheet as it applies at a page `px` wide: a matching @media block is replaced by its content, one that
    does not match is dropped, one that depends on something else stays. Rules nested in other blocks are followed."""
    out, i, n = [], 0, len(css)
    while i < n:
        k = _skip(css, i)
        if k != i:
            out.append(css[i:k])
            i = k
            continue
        c = css[i]
        if c == "@":
            name = re.match(r"@([a-zA-Z-]*)", css[i:]).group(1).lower()
            j = _prelude_end(css, i)
            if j >= n or css[j] == ";":
                out.append(css[i:j + 1])
                i = j + 1
                continue
            end = _block_end(css, j)
            prelude, inner = css[i + 1 + len(name):j].strip(), css[j + 1:end]
            if name == "media":
                hit = media_matches(prelude, px)
                if hit is True:
                    out.append(resolve_media(inner, px, rep))
                elif hit is None:
                    note(rep, f"@media {prelude}: does not depend on the width alone, kept as written")
                    out.append(f"@media {prelude}{{{resolve_media(inner, px, rep)}}}")
            elif name in ("supports", "layer", "container", "scope"):
                out.append(css[i:j + 1] + resolve_media(inner, px, rep) + "}")
            else:
                out.append(css[i:end + 1])   # @font-face, @keyframes, @page: no width inside
            i = end + 1
            continue
        if c == "{":
            end = _block_end(css, i)
            out.append("{" + resolve_media(css[i + 1:end], px, rep) + "}")
            i = end + 1
            continue
        out.append(c)
        i += 1
    return "".join(out)


VW = re.compile(r"(?<![\w.#-])(-?\d*\.?\d+)(vw|dvw|svw|lvw|vi)\b")
VH = re.compile(r"(?<![\w.#-])-?\d*\.?\d+(vh|dvh|svh|lvh|vb|vmin|vmax)\b")


def _outside(css, fn):
    """Apply fn to the parts of css that are not comments, strings or url(...)."""
    out, i, start = [], 0, 0
    while i < len(css):
        k = _skip(css, i)
        if k != i:
            out.append(fn(css[start:i]))
            out.append(css[i:k])
            i = start = k
        else:
            i += 1
    out.append(fn(css[start:]))
    return "".join(out)


def fix_viewport_units(css, px, rep):
    """Viewport-width lengths become px for this width, so the layout no longer depends on the window Figma draws in."""
    def one(part):
        if VH.search(part):
            note(rep, "viewport-height units (vh, vmin, vmax) are kept: the page has no fixed height")
        return VW.sub(lambda m: f"{float(m.group(1)) * px / 100:g}px", part)
    return _outside(css, one)


URL = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.S)
IMPORT = re.compile(r"@import\s+(?:url\(\s*)?['\"]?([^'\")\s;]+)['\"]?\s*\)?\s*([^;]*);")


def inline_urls(css, base, src, rep):
    def one(m):
        loc = src.join(base, m.group(2))
        uri = data_uri(m.group(2), loc, src, rep) if loc else None
        return f'url("{uri}")' if uri else m.group(0)
    return URL.sub(one, css)


def collect_fonts(css, rep):
    """The first family of every font list the sheet sets, through `font-family` or the `font` shorthand (whose
    families follow the size)."""
    stacks = [m.group(1) for m in re.finditer(r"font-family\s*:\s*([^;}]+)", css)]
    for m in re.finditer(r"(?<![-\w])font\s*:\s*([^;}]+)", css):
        tail = re.search(r"(?:^|\s)[\d.]+(?:px|em|rem|%|pt|ex|ch|vw|vh)(?:\s*/\s*\S+)?\s+(\S.*)$", m.group(1).strip())
        if tail:
            stacks.append(tail.group(1))
    for stack in stacks:
        first = stack.split(",")[0].strip().strip("\"'")
        if first and first.lower() not in GENERIC_FONTS and not first.startswith("var(") and first not in rep["fonts"]:
            rep["fonts"].append(first)


def process_css(css, base, px, src, rep, depth=0):
    """One style sheet made self-contained for one width. `base` is where the sheet lives (for its relative urls)."""
    def imported(m):
        loc = src.join(base, m.group(1))
        cond = m.group(2).strip()
        if not loc or depth > 8:
            return m.group(0)
        try:
            text = src.read(loc).decode("utf-8", "replace")
        except External:
            rep["external"].append(m.group(1))
            return m.group(0)
        except Missing:
            rep["missing_files"].append(m.group(1))
            return ""
        text = process_css(text, loc, px, src, rep, depth + 1)
        return f"@media {cond}{{{text}}}" if cond and not re.match(r"(layer|supports)\b", cond) else text
    css = IMPORT.sub(imported, css)
    css = resolve_media(css, px, rep)
    css = fix_viewport_units(css, px, rep)
    collect_fonts(css, rep)
    return inline_urls(css, base, src, rep)


# --- HTML -----------------------------------------------------------------------------------------------------------
def squash(text):
    return re.sub(r"\s+", " ", text or "").strip()


NOT_SHOWN = {"script", "style", "template", "noscript", "link", "meta", "base", "title", "head"}


def shown_children(t):
    """The element children of `t` that are drawn, in order: what the capture makes a layer of each. A child the
    browser marked as not drawn (`data-h2f-none`), one with `hidden`, and one with an inline `display: none` count
    out."""
    from bs4 import Tag
    return [c for c in t.children if isinstance(c, Tag) and c.name not in NOT_SHOWN and not c.has_attr("hidden")
            and not c.has_attr("data-h2f-none") and not re.search(r"display\s*:\s*none", c.get("style") or "")]


def order_of(t, ids):
    """[parent id, index, count] when `t`'s parent is an element of the map and holds no words of its own: the place
    `name-js --by-order` can find `t`'s layer at when the capture lost its name (references/role-layers.md, Rules). None otherwise."""
    from bs4 import Comment, NavigableString
    par = t.parent
    if par is None or par.get("id") not in ids:
        return None
    if any(isinstance(c, NavigableString) and not isinstance(c, Comment) and c.strip() for c in par.children):
        return None
    kids = shown_children(par)
    return [par["id"], kids.index(t), len(kids)] if t in kids else None


def show_only(soup, anchor, rep):
    """A deck keeps several pages in one file (rules section 4): the page whose element is `anchor` is shown, and the
    elements of the same tag beside it (the other pages) are hidden. The anchor and what holds it lose `hidden`."""
    t = soup.find(id=anchor)
    if t is None:
        rep["missing"].append(anchor)
        return
    n = t
    while n is not None and getattr(n, "name", None) not in (None, "[document]"):
        if n.has_attr("hidden"):
            del n["hidden"]
        n = n.parent
    for s in t.find_previous_siblings(t.name) + t.find_next_siblings(t.name):
        s["hidden"] = ""
        s["style"] = ((s.get("style") or "").rstrip("; ") + ";display:none!important").lstrip(";")


def build_document(html, loc, px, elements, src, sheets=None, capture_script=None, anchor=None, height=None):
    """(the self-contained document for one width, its report, a hint per element found: tag, text, picture file,
    place among its parent's children). `sheets` is given when a browser took the page: the style sheets in force,
    [{href, css}], in order. `capture_script` is the address of Figma's capture script, added as the document's only
    script. `anchor` shows one page of a deck; `height` pins a fixed document (a deck page, a sheet) to its height."""
    from bs4 import BeautifulSoup
    rep = new_report()
    soup = BeautifulSoup(html, "html.parser")
    if anchor:
        show_only(soup, anchor, rep)
    ids = {el["id"] for el in elements}
    hints, seen = {}, {}
    for t in soup.find_all(id=True):
        seen[t["id"]] = seen.get(t["id"], 0) + 1
    for el in elements:
        t = soup.find(id=el["id"])
        if t is None:
            rep["missing"].append(el["id"])
            continue
        if seen.get(el["id"], 0) > 1:
            rep["duplicate"].append(el["id"])
        t["data-name"] = el["name"]
        # the capture names a layer by its aria-label (a picture by its alt); the real alt text is in the map
        t["aria-label"] = f"{el['role']}:{el['name']}"
        if t.name == "img":
            t["alt"] = t["aria-label"]
        written = t.get("data-written-src") or t.get("src") or ""
        hints[el["id"]] = {"tag": t.name, "text": squash(t.get_text(" "))[:200] or None,
                           "src": written if t.name == "img" and written and not written.startswith("data:") else None}
        order = order_of(t, ids)
        if order:
            hints[el["id"]]["order"] = order
    for t in soup.find_all(attrs={"data-h2f-none": True}):
        del t["data-h2f-none"]

    scripts = soup.find_all("script")
    if scripts:
        note(rep, f"{len(scripts)} script tags removed: a frozen page runs no scripts"
                  + ("" if sheets is not None else " (if scripts build the page, prepare it with --browser)"))
    for t in scripts + soup.find_all("base"):
        t.decompose()

    for t in soup.find_all("link"):
        rel = t.get("rel") or []
        rel = " ".join(rel if isinstance(rel, list) else [rel]).lower()
        href = src.join(loc, t.get("href")) if "stylesheet" in rel and sheets is None else None
        if href:
            try:
                css = process_css(src.read(href).decode("utf-8", "replace"), href, px, src, rep)
            except External:
                rep["external"].append(t.get("href"))
                css = None
            except Missing:
                rep["missing_files"].append(t.get("href"))
                css = None
            media = (t.get("media") or "").strip()
            if css is not None and media and media.lower() not in ("all", "screen"):
                css = resolve_media(f"@media {media}{{{css}}}", px, rep)
            if css is not None:
                st = soup.new_tag("style")
                st["data-from"] = t.get("href")
                st.string = css
                t.replace_with(st)
                continue
        t.decompose()
    for t in soup.find_all("style"):
        if sheets is not None:
            t.decompose()
        elif not t.has_attr("data-from"):
            t.string = process_css(t.string or t.get_text(), loc, px, src, rep)

    head = soup.head
    if head is None:
        head = soup.new_tag("head")
        (soup.html or soup).insert(0, head)
    for sh in sheets or []:
        base = src.join(loc, sh.get("href")) if sh.get("href") else loc
        css = sh.get("css")
        if css is None:   # the browser may not read a sheet from another origin (a file beside a file): read it here
            try:
                css = src.read(base).decode("utf-8", "replace")
            except External:
                rep["external"].append(sh.get("href"))
                continue
            except Missing:
                rep["missing_files"].append(sh.get("href"))
                continue
        st = soup.new_tag("style")
        st.string = process_css(css, base, px, src, rep)
        head.append(st)

    for t in soup.find_all(style=True):
        t["style"] = inline_urls(fix_viewport_units(t["style"], px, rep), loc, src, rep)

    def inline_attr(t, attr):
        target = src.join(loc, t.get(attr))
        uri = data_uri(t.get("data-written-src") or t.get(attr), target, src, rep) if target else None
        if uri:
            t[attr] = uri
        if t.has_attr("data-written-src"):
            del t["data-written-src"]

    for t in soup.find_all("source"):
        note(rep, "<source> candidates removed: the picture's own src is the one inlined")
        t.decompose()
    for t in soup.find_all(["img", "input"]):
        if t.name == "input" and (t.get("type") or "").lower() != "image":
            continue
        if not t.get("src") and t.get("srcset"):
            t["src"] = t["srcset"].split(",")[0].split()[0]
        for a in ("srcset", "sizes", "loading", "decoding"):
            if t.has_attr(a):
                del t[a]
        if t.get("src"):
            inline_attr(t, "src")
    for t in soup.find_all("video"):
        note(rep, "<video> is not carried into Figma; its poster picture is")
        if t.get("poster"):
            inline_attr(t, "poster")
    for t in soup.find_all("image"):
        for a in ("href", "xlink:href"):
            if t.get(a):
                inline_attr(t, a)
    for name in ("iframe", "canvas", "object", "embed"):
        if soup.find(name):
            note(rep, f"<{name}> content is not carried into the document")

    for t in soup.find_all("meta", attrs={"name": "viewport"}):
        t.decompose()
    meta = soup.new_tag("meta")
    meta["name"], meta["content"] = "viewport", f"width={px}"
    head.insert(0, meta)
    pin = soup.new_tag("style")
    pin["data-html-to-figma"] = "width"
    pin.string = f"html{{width:{px}px;min-width:{px}px;max-width:{px}px}}"
    if height:
        # a fixed document is one sheet: the root takes its height, and the body holds what the page fixes to the
        # window (a deck's page is position: fixed), so the sheet does not follow the size of the capturing window
        h = f"{height:g}px"
        pin.string += (f"html{{height:{h};min-height:{h};max-height:{h};overflow:hidden}}"
                       f"body{{position:relative;width:{px}px;height:{h};overflow:hidden;contain:layout}}")
        if anchor:
            pin.string += (f"#{anchor}{{position:absolute!important;inset:auto!important;left:0!important;top:0!important;"
                           f"width:{px}px!important;height:{h}!important}}")
    head.append(pin)
    if capture_script:
        tag = soup.new_tag("script")
        tag["src"], tag["async"] = capture_script, ""
        head.append(tag)
    return str(soup).replace("\r\n", "\n"), rep, hints


# --- the browser ----------------------------------------------------------------------------------------------------
# Runs in the page: pictures take the source the browser chose, the style sheets in force are read as text (a sheet the
# page may not read comes back with css null and is read from its file), and each map element's box is measured.
SNAPSHOT = r"""(ids) => {
  for (const el of document.body ? document.body.querySelectorAll('*') : [])
    if (!el.getClientRects().length && getComputedStyle(el).display !== 'contents') el.setAttribute('data-h2f-none', '');
  for (const im of document.images) if (im.currentSrc) {
    im.setAttribute('data-written-src', im.getAttribute('src') || '');
    im.setAttribute('src', im.currentSrc);
  }
  const sheets = [];
  for (const s of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) {
    if (s.disabled || (s.media && s.media.mediaText && !matchMedia(s.media.mediaText).matches)) continue;
    try { sheets.push({ href: s.href || null, css: [...s.cssRules].map((r) => r.cssText).join('\n') }); }
    catch (e) { sheets.push({ href: s.href || null, css: null }); }
  }
  const boxes = {};
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    boxes[id] = el.getClientRects().length && r.width > 0 && r.height > 0
      ? [r.x + scrollX, r.y + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10) : null;
  }
  const root = document.documentElement;
  return { html: '<!doctype html>' + root.outerHTML, sheets, boxes, height: Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0) };
}"""


STARTING = threading.Lock()


def start(chromium):
    """An installed Edge or Chrome, else Playwright's own Chromium. Chrome on a Mac now and then stands still or crashes
    while it starts when others start beside it (about 1 start in 40 to 100, 2026-12-26), and Playwright waits 3 minutes
    by itself: so one start at a time in this process, with a limit, and one more try."""
    failed = []
    for ch in ("msedge", "chrome", None):
        for last in (False, True):
            try:
                with STARTING:
                    return chromium.launch(channel=ch, timeout=20_000)
            except Exception as e:
                why = str(e)
                if "<launching>" not in why:   # Playwright's log has no start: it is not installed
                    if ch is None and not failed:
                        raise
                    break
                if last:
                    said = re.search(r"\[err\] (.+)", why)
                    failed.append(f"{ch or 'Chromium'}: {why.splitlines()[0]}" + (f" ({said[1][:200]})" if said else ""))
    sys.exit("a browser is installed but failed to start twice. Run the command again.\n  " + "\n  ".join(failed))


@contextlib.contextmanager
def browser():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b = start(pw.chromium)
        try:
            yield b
        finally:
            b.close()


# Runs in the page after the snapshot: up to three elements with words of their own per font list in use, marked so
# that the browser can say which font it really drew them in.
FONT_SAMPLES = r"""() => {
  const seen = new Map();
  for (const el of document.body ? document.body.querySelectorAll('*') : []) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const ff = getComputedStyle(el).fontFamily, k = seen.get(ff) || [];
    if (k.length >= 3 || !el.getClientRects().length) continue;
    k.push(el); seen.set(ff, k); el.setAttribute('data-h2f-font', ff);
  }
  return seen.size;
}"""


def first_family(stack):
    """The first family of a CSS font list, or None when it is a generic name."""
    first = (stack or "").split(",")[0].strip().strip("\"'")
    return None if not first or first.lower() in GENERIC_FONTS else first


def fonts_drawn(page):
    """[{family, drawn}] for each first family of a font list in use that the browser did not draw: the font is not
    on this PC (and not a web font of the page), so it drew the next one of the list (references/figma-tools.md,
    Fonts). Asked of the browser itself (DevTools' CSS.getPlatformFontsForNode); document.fonts.check() cannot tell,
    as it says yes for a family it does not have."""
    if not page.evaluate(FONT_SAMPLES):
        return []
    cdp = page.context.new_cdp_session(page)
    try:
        cdp.send("DOM.enable")
        cdp.send("CSS.enable")
        root = cdp.send("DOM.getDocument", {"depth": 0})["root"]["nodeId"]
        nodes = cdp.send("DOM.querySelectorAll", {"nodeId": root, "selector": "[data-h2f-font]"})["nodeIds"]
        drawn = {}
        for n in nodes:
            attrs = cdp.send("DOM.getAttributes", {"nodeId": n})["attributes"]
            stack = attrs[attrs.index("data-h2f-font") + 1]
            for f in cdp.send("CSS.getPlatformFontsForNode", {"nodeId": n})["fonts"]:
                drawn.setdefault(stack, {})[f["familyName"]] = f.get("isCustomFont", False)
    finally:
        cdp.detach()
    def same(a, b):
        a, b = re.sub(r"[\s_-]", "", a).lower(), re.sub(r"[\s_-]", "", b).lower()
        return a.startswith(b) or b.startswith(a)
    out = []
    for stack, got in drawn.items():
        want = first_family(stack)
        if not want or any(same(want, f) or custom for f, custom in got.items()):
            continue
        row = {"family": want, "drawn": sorted(got)}
        if row not in out:
            out.append(row)
    return out


def capture(b, loc, px, ids, height=None, anchor=None):
    """The page as the browser shows it at `px` wide (and `height` high for a fixed document; else 900):
    {html, sheets, boxes, height, fonts_here}. `anchor` is the address's #fragment: the page of a deck to show."""
    page = b.new_page(viewport={"width": px, "height": int(round(height)) if height else 900})
    try:
        url = loc if is_url(loc) else pathlib.Path(loc).as_uri()
        page.goto(url + (f"#{anchor}" if anchor else ""), wait_until="networkidle")
        page.evaluate("document.fonts.ready.then(() => true)")
        shot = page.evaluate(SNAPSHOT, ids)
        try:
            shot["fonts_here"] = fonts_drawn(page)
        except Exception as e:   # a browser without DevTools' CSS domain: say so, do not stop
            shot["fonts_here"] = None
            shot["fonts_error"] = str(e)
        return shot
    finally:
        page.close()
