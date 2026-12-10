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
    for m in re.finditer(r"font-family\s*:\s*([^;}]+)", css):
        first = m.group(1).split(",")[0].strip().strip("\"'")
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


def build_document(html, loc, px, elements, src, sheets=None, capture_script=None):
    """(the self-contained document for one width, its report, a hint per element found: tag, text, picture file).
    `sheets` is given when a browser took the page: the style sheets in force, [{href, css}], in order.
    `capture_script` is the address of Figma's capture script, added as the document's only script."""
    from bs4 import BeautifulSoup
    rep = new_report()
    soup = BeautifulSoup(html, "html.parser")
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


@contextlib.contextmanager
def browser():
    """An installed Edge or Chrome, else Playwright's own Chromium."""
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b = None
        for ch in ("msedge", "chrome"):
            try:
                b = pw.chromium.launch(channel=ch)
                break
            except Exception:
                pass
        if b is None:
            b = pw.chromium.launch()
        try:
            yield b
        finally:
            b.close()


def capture(b, loc, px, ids):
    """The page as the browser shows it at `px` wide: {html, sheets, boxes, height}."""
    page = b.new_page(viewport={"width": px, "height": 900})
    try:
        page.goto(loc if is_url(loc) else pathlib.Path(loc).as_uri(), wait_until="networkidle")
        page.evaluate("document.fonts.ready.then(() => true)")
        return page.evaluate(SNAPSHOT, ids)
    finally:
        page.close()
