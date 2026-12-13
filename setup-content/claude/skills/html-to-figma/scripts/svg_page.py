"""The SVG route: one prepared document, rendered in a browser at its width, written as an SVG file that Figma's
upload_assets imports as an editable frame (references/figma-tools.md, "The SVG route", measured 2026-12-14).

Three parts:
- LAYOUT runs in the page and returns what it shows, in page px: boxes with their paint (backgrounds, borders,
  pictures, inline SVG) and text, cut into the lines the browser drew, each run with its style. A map element is a
  group carrying its role name; an element with opacity below 1 is a group carrying the opacity.
- svg_document() turns that layout into the SVG text. It is pure, so the tests run it on a saved layout.
- Each text block goes into a group named `tb {...}`, the JSON of block(): its text, runs, fonts and box. Figma's SVG
  import makes one text layer per line, rounds weights to the nearest style, drops letter spacing and draws a family
  it lacks in Inter without saying so (all measured); text.js (html_to_figma.py) reads those names after the upload,
  joins each block's lines into one text layer at the block's width, sets every run's font from the page's own list
  of families, and reports what Figma lacked. The script stays the same size however many frames there are.

What Figma's import keeps (measured): a <g id> becomes a group named by the id (a colon in it stays), a <text> a text
layer in its font, a <rect> a vector, an <image> a rectangle with an image fill, a nested <svg> a frame, opacity on a
group stays. A shape that paints nothing (fill none, or opacity 0) is dropped, so a group would shrink to what it
paints: each map element's group gets an almost clear rectangle at its box (`area-<n>`), which keeps the group's box
and its click area the element's.
"""
import html
import json
import re

GENERIC = {"serif": "Noto Serif", "sans-serif": "Inter", "system-ui": "Inter", "ui-sans-serif": "Inter",
           "-apple-system": "Inter", "blinkmacsystemfont": "Inter", "ui-serif": "Noto Serif",
           "monospace": "Roboto Mono", "ui-monospace": "Roboto Mono", "cursive": "Inter", "fantasy": "Inter",
           "ui-rounded": "Inter", "emoji": "Inter", "math": "Inter", "fangsong": "Inter"}
AREA_OPACITY = 0.001   # the least fill opacity measured to keep a rectangle through the import


# --- in the page ----------------------------------------------------------------------------------------------------
# arg: {roles: {element id: "<role>:<name>"}}. Returns {width, height, background, tree, styles, notes}.
# A tree node is one of:
#   {k:'g', id, opacity, box, area, kids}          a map element (id, box, area) or an element with opacity (opacity)
#   {k:'rect', box, fill, stroke, sw, r}           a background or a border, r the corner radius
#   {k:'image', box, href, fit, r}                 a picture or a background picture given as a data address
#   {k:'svg', box, markup}                         an inline <svg>, its colours resolved
#   {k:'text', block, box, align, lh, lines}       the text of one block under one group; lines: [{x, top, base,
#                                                  w, h, join, runs: [[text, style index]]}]; `join` is what stood
#                                                  between this line and the one before it in the page (' ', '' or '\n')
# styles: [{families, weight, italic, size, color, deco, ls, transform}]
LAYOUT = r"""(arg) => {
  const roles = arg.roles, notes = new Set(), styles = [], skey = new Map();
  const de = document.documentElement, body = document.body;
  const W = de.clientWidth, H = Math.max(de.scrollHeight, body ? body.scrollHeight : 0);
  const r1 = (v) => Math.round(v * 10) / 10;
  const sx = window.scrollX, sy = window.scrollY;
  const box = (r) => [r1(r.left + sx), r1(r.top + sy), r1(r.width), r1(r.height)];
  const rgba = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(parseFloat);
    const a = p.length > 3 ? p[3] : 1;
    return a > 0 ? [Math.round(p[0]), Math.round(p[1]), Math.round(p[2]), r1(a * 1000) / 1000] : null;
  };
  const px = (v, ref) => (/%$/.test(v) ? parseFloat(v) * ref / 100 : parseFloat(v) || 0);
  const families = (f) => f.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const style = (cs) => {
    const s = { families: families(cs.fontFamily), weight: parseInt(cs.fontWeight, 10) || 400,
      italic: cs.fontStyle !== 'normal', size: r1(parseFloat(cs.fontSize)), color: rgba(cs.color) || [0, 0, 0, 1],
      deco: /underline/.test(cs.textDecorationLine) ? 'underline' : /line-through/.test(cs.textDecorationLine) ? 'strike' : null,
      ls: cs.letterSpacing === 'normal' ? 0 : r1(parseFloat(cs.letterSpacing)), transform: cs.textTransform };
    const k = JSON.stringify(s);
    if (!skey.has(k)) { skey.set(k, styles.length); styles.push(s); }
    return skey.get(k);
  };
  const canvas = document.createElement('canvas').getContext('2d');
  const ascent = (cs) => {
    canvas.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const m = canvas.measureText('Hg');
    return m.fontBoundingBoxAscent || parseFloat(cs.fontSize) * 0.8;
  };
  const shown = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.left < W && r.bottom > 0;
  const BLOCK = /^(block|flex|grid|list-item|table|table-cell|table-caption|flow-root|inline-block|inline-flex|inline-grid)$/;
  const blockOf = (el) => { let b = el; while (b && b !== body && !BLOCK.test(getComputedStyle(b).display)) b = b.parentElement; return b || body; };
  let nblock = 0;
  const blockId = new Map();
  const transform = (t, how) => how === 'uppercase' ? t.toUpperCase() : how === 'lowercase' ? t.toLowerCase()
    : how === 'capitalize' ? t.replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase()) : t;

  // The lines a text node was drawn in: each character's box, a new line where the top moves down.
  const range = document.createRange();
  function lines(n, cs) {
    const pre = /^pre/.test(cs.whiteSpace) || cs.whiteSpace === 'break-spaces';
    const d = n.data, out = [];
    let cur = null, gap = '', lead = false;
    for (let i = 0; i < d.length; i++) {
      const c = d.charCodeAt(i), two = c >= 0xd800 && c < 0xdc00 && i + 1 < d.length;
      const ch = two ? d.slice(i, i + 2) : d[i];
      if (!pre && /\s/.test(ch)) { gap = ' '; if (!cur) lead = true; continue; }
      if (pre && ch === '\n') { gap = '\n'; continue; }
      range.setStart(n, i); range.setEnd(n, i + ch.length);
      if (two) i++;
      const rs = range.getClientRects();
      if (!rs.length) continue;
      const rc = rs[rs.length - 1];
      if (rc.width === 0 && rc.height === 0) continue;
      if (!cur || rc.top > cur.top + cur.h / 2 || gap === '\n') {
        cur = { x: rc.left, top: rc.top, right: rc.right, h: rc.height, t: '', join: out.length ? (pre && gap === '\n' ? '\n' : gap) : null };
        if (!out.length) cur.lead = lead;
        out.push(cur);
      } else if (gap) cur.t += gap;
      gap = '';
      cur.t += ch;
      cur.right = Math.max(cur.right, rc.right);
      cur.x = Math.min(cur.x, rc.left);
    }
    if (out.length) out[out.length - 1].trail = gap === ' ';
    return out;
  }

  function addText(n, el, list) {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return;
    const ls = lines(n, cs);
    if (!ls.length) return;
    const b = blockOf(el), st = style(cs), asc = ascent(cs);
    const lhv = cs.lineHeight === 'normal' ? null : r1(parseFloat(cs.lineHeight));
    if (!blockId.has(b)) blockId.set(b, ++nblock);
    let t = list.length && list[list.length - 1].k === 'text' && list[list.length - 1].block === blockId.get(b) ? list[list.length - 1] : null;
    if (!t) {
      const bcs = getComputedStyle(b), br = b.getBoundingClientRect();
      const l = br.left + px(bcs.paddingLeft, br.width) + px(bcs.borderLeftWidth, 0);
      const r = br.right - px(bcs.paddingRight, br.width) - px(bcs.borderRightWidth, 0);
      const al = bcs.textAlign;
      t = { k: 'text', block: blockId.get(b), box: [r1(l + sx), r1(br.top + sy), r1(Math.max(0, r - l)), r1(br.height)],
        align: /center/.test(al) ? 'CENTER' : /right|end/.test(al) ? 'RIGHT' : al === 'justify' ? 'JUSTIFIED' : 'LEFT',
        lh: lhv, lines: [] };
      list.push(t);
    }
    ls.forEach((L, i) => {
      const text = transform(L.t, cs.textTransform);
      const top = lhv ? L.top - (lhv - L.h) / 2 : L.top;
      let line = t.lines.find((x) => Math.abs(x.top - (top + sy)) < Math.max(2, L.h / 3));
      if (line) {
        const last = line.runs[line.runs.length - 1];
        const space = (L.lead || line.trail) && !/\s$/.test(last[0]) ? ' ' : '';
        line.runs.push([space + text, st]);
        line.w = r1(Math.max(line.x + line.w, L.right + sx) - line.x);
      } else {
        line = { x: r1(L.x + sx), top: r1(top + sy), base: r1(L.top + sy + asc), w: r1(L.right - L.x), h: r1(lhv || L.h),
          join: i === 0 ? (t.lines.length ? ' ' : null) : L.join, runs: [[text, st]] };
        t.lines.push(line);
      }
      line.trail = L.trail;
    });
  }

  function paint(el, cs, r, list) {
    const bg = rgba(cs.backgroundColor);
    const rad = Math.min(px(cs.borderTopLeftRadius, Math.min(r.width, r.height)), r.width / 2, r.height / 2);
    const sides = ['Top', 'Right', 'Bottom', 'Left'].map((s) => [parseFloat(cs['border' + s + 'Width']) || 0,
      cs['border' + s + 'Style'], rgba(cs['border' + s + 'Color'])]);
    const drawn = sides.filter((s) => s[0] > 0 && s[1] !== 'none' && s[1] !== 'hidden' && s[2]);
    const same = drawn.length === 4 && drawn.every((s) => s[0] === drawn[0][0] && String(s[2]) === String(drawn[0][2]));
    if (bg || same) {
      const node = { k: 'rect', box: box(r), fill: bg, r: r1(rad) };
      if (same) { node.stroke = drawn[0][2]; node.sw = drawn[0][0]; }
      list.push(node);
    }
    if (!same) {
      const b = box(r);
      sides.forEach((s, i) => {
        if (!(s[0] > 0 && s[1] !== 'none' && s[1] !== 'hidden' && s[2])) return;
        const w = s[0];
        const bx = i === 0 ? [b[0], b[1], b[2], w] : i === 1 ? [b[0] + b[2] - w, b[1], w, b[3]]
          : i === 2 ? [b[0], b[1] + b[3] - w, b[2], w] : [b[0], b[1], w, b[3]];
        list.push({ k: 'rect', box: bx.map(r1), fill: s[2], r: 0 });
      });
    }
    const bi = cs.backgroundImage;
    if (bi && bi !== 'none') {
      const m = /url\(["']?(data:[^"')]+)["']?\)/.exec(bi);
      if (m) list.push({ k: 'image', box: box(r), href: m[1], r: r1(rad),
        fit: cs.backgroundSize === 'contain' ? 'meet' : 'slice' });
      else notes.add(/gradient/.test(bi) ? 'a CSS gradient is not carried (its box keeps its background colour)'
        : 'a background picture that is not inlined is not carried');
    }
    if (cs.boxShadow && cs.boxShadow !== 'none') notes.add('shadows are not carried');
  }

  function walk(el, list) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    const op = parseFloat(cs.opacity);
    if (op === 0) return;
    const r = el.getBoundingClientRect();
    const role = el.id && roles[el.id];
    const tag = el.tagName.toLowerCase();
    // a picture carries its role name itself, not in a group: Figma takes no annotation (alt text) on a group
    const pic = role && (tag === 'img' || tag === 'svg') ? role : null;
    let into = list;
    if ((role && !pic) || op < 1) {
      const g = { k: 'g', id: pic ? null : role || null, opacity: op < 1 ? op : null, kids: [] };
      if (role && !pic) { g.box = shown(r) ? box(r) : null; }
      list.push(g);
      into = g.kids;
    }
    if (cs.visibility !== 'hidden' && shown(r)) {
      if (tag !== 'html' && tag !== 'body') paint(el, cs, r, into);
      if (tag === 'img') {
        const src = el.currentSrc || el.src;
        if (/^data:/.test(src)) {
          const fit = cs.objectFit;
          into.push({ k: 'image', id: pic, box: box(r), href: src, fit: fit === 'cover' ? 'slice' : fit === 'contain' || fit === 'scale-down' ? 'meet' : 'none',
            r: r1(Math.min(px(cs.borderTopLeftRadius, Math.min(r.width, r.height)), r.width / 2, r.height / 2)) });
        } else notes.add('a picture that is not inlined is not carried: ' + src.slice(0, 80));
        return;
      }
      if (tag === 'svg') {
        const c = el.cloneNode(true);
        const color = cs.color;
        c.querySelectorAll('*').forEach((x) => { for (const a of ['fill', 'stroke']) if ((x.getAttribute(a) || '').toLowerCase() === 'currentcolor') x.setAttribute(a, color); });
        for (const a of ['fill', 'stroke']) if ((c.getAttribute(a) || '').toLowerCase() === 'currentcolor') c.setAttribute(a, color);
        if (!c.getAttribute('fill') && cs.fill && cs.fill !== 'rgb(0, 0, 0)') c.setAttribute('fill', cs.fill);
        if (!c.getAttribute('viewBox')) c.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);
        into.push({ k: 'svg', id: pic, box: box(r), markup: c.outerHTML,
          r: r1(Math.min(px(cs.borderTopLeftRadius, Math.min(r.width, r.height)), r.width / 2, r.height / 2)) });
        return;
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        const v = tag === 'select' ? (el.selectedOptions[0] || {}).text : (el.type === 'password' ? '•'.repeat(el.value.length) : el.value);
        const text = v || el.placeholder || '';
        if (text && !/^(checkbox|radio|range|color|file|hidden)$/.test(el.type)) {
          const st = style(cs), asc = ascent(cs), fs = parseFloat(cs.fontSize);
          const x = r.left + px(cs.paddingLeft, r.width) + px(cs.borderLeftWidth, 0);
          const top = r.top + (r.height - fs * 1.2) / 2;
          into.push({ k: 'text', block: ++nblock, box: [r1(x + sx), r1(r.top + sy), r1(r.width), r1(r.height)], align: 'LEFT', lh: null,
            lines: [{ x: r1(x + sx), top: r1(top + sy), base: r1(top + sy + asc), w: r1(r.width), h: r1(fs * 1.2), join: null, runs: [[text, st]] }],
            placeholder: !v });
        }
        if (/^(checkbox|radio|range|color|file)$/.test(el.type)) notes.add(`an <input type=${el.type}> is drawn as its box only`);
        return;
      }
      for (const t of ['canvas', 'video', 'iframe', 'object', 'embed']) if (tag === t) { notes.add(`<${t}> content is not carried`); return; }
    }
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { if (n.data.trim() || /^pre/.test(cs.whiteSpace)) addText(n, el, into); }
      else if (n.nodeType === 1) walk(n, into);
    }
  }

  const tree = [];
  walk(de, tree);
  const bg = rgba(getComputedStyle(body || de).backgroundColor) || rgba(getComputedStyle(de).backgroundColor) || [255, 255, 255, 1];
  return { width: W, height: H, background: bg, tree, styles, notes: [...notes] };
}"""


def layout(b, path, px, roles, height=None):
    """The layout of one prepared document (a file) at `px` wide, rendered by the browser `b`; a fixed document (a
    deck page, a sheet) in a window of its own `height`."""
    import pathlib
    page = b.new_page(viewport={"width": px, "height": int(round(height)) if height else 900})
    try:
        page.goto(pathlib.Path(path).resolve().as_uri(), wait_until="networkidle")
        page.evaluate("document.fonts.ready.then(() => true)")
        lay = page.evaluate(LAYOUT, {"roles": roles})
        if height:
            lay["height"] = height
        return lay
    finally:
        page.close()


# --- the SVG --------------------------------------------------------------------------------------------------------
def _n(v):
    return f"{v:g}" if isinstance(v, (int, float)) else str(v)


def _color(c):
    """(fill, opacity) for an [r, g, b, a] colour."""
    return f"#{c[0]:02x}{c[1]:02x}{c[2]:02x}", (c[3] if len(c) > 3 and c[3] < 1 else None)


def _paint(attr, c):
    fill, op = _color(c)
    return f' {attr}="{fill}"' + (f' {attr}-opacity="{_n(op)}"' if op is not None else "")


def svg_markup(href):
    """The markup of an SVG given as a data address, without its XML header and its own place and size; None for any
    other picture."""
    import base64
    import urllib.parse
    m = re.match(r"data:image/svg\+xml(;[^,]*)?,(.*)$", href or "", re.S)
    if not m:
        return None
    data = m.group(2)
    try:
        text = base64.b64decode(data).decode("utf-8") if ";base64" in (m.group(1) or "") else urllib.parse.unquote(data)
    except ValueError:
        return None
    text = re.sub(r"<\?xml[^>]*\?>|<!DOCTYPE[^>]*>|<!--.*?-->", "", text, flags=re.S).strip()
    head = re.match(r"<svg\b[^>]*>", text)
    if not head:
        return None
    tag = head.group(0)
    if "viewBox" not in tag:
        w = re.search(r'\bwidth="([\d.]+)', tag)
        h = re.search(r'\bheight="([\d.]+)', tag)
        if w and h:
            tag = tag[:-1] + f' viewBox="0 0 {w.group(1)} {h.group(1)}">'
    tag = re.sub(r'\s(x|y|width|height|preserveAspectRatio)="[^"]*"', "", tag)
    return tag + text[head.end():]


def first_family(families):
    """The family written into the SVG: the page's first one, a generic name as the font Figma has for it."""
    for f in families or []:
        return GENERIC.get(f.lower(), f)
    return "Inter"


def svg_document(lay):
    """The SVG text of one layout, and a report: {groups, areas, texts, lines, images, families}."""
    rep = {"groups": 0, "areas": 0, "texts": 0, "lines": 0, "images": 0, "families": {}}
    styles = lay["styles"]
    count = {"area": 0, "tb": 0, "clip": 0}
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{_n(lay["width"])}" height="{_n(lay["height"])}" '
           f'viewBox="0 0 {_n(lay["width"])} {_n(lay["height"])}">']
    radii = {}   # a picture's corner radius by its role name: set by text.js, as a clip would hide the picture's layer

    fstyles = figma_styles(styles)

    def text(node, pad):
        rep["texts"] += 1
        tb = "tb " + json.dumps(block(node, fstyles), ensure_ascii=False, separators=(",", ":"))
        tb = html.escape(tb, quote=False).replace("'", "&#39;")   # in single quotes: the JSON's own quotes stay as they are
        rows = [f"{pad}<g id='{tb}'>"]
        for L in node["lines"]:
            rep["lines"] += 1
            st0 = styles[L["runs"][0][1]]
            fam = first_family(st0["families"])
            rep["families"][fam] = rep["families"].get(fam, 0) + 1
            x = L["x"]
            spans = []
            for t, si in L["runs"]:
                st = styles[si]
                a = [f'font-family="{html.escape(first_family(st["families"]))}"', f'font-size="{_n(st["size"])}"',
                     f'font-weight="{st["weight"]}"']
                if st["italic"]:
                    a.append('font-style="italic"')
                if st["deco"]:
                    a.append('text-decoration="' + ("underline" if st["deco"] == "underline" else "line-through") + '"')
                if st["ls"]:
                    a.append(f'letter-spacing="{_n(st["ls"])}"')
                spans.append(f'<tspan {" ".join(a)}{_paint("fill", st["color"])}>{html.escape(t, quote=False)}</tspan>')
            rows.append(f'{pad}  <text x="{_n(x)}" y="{_n(L["base"])}" xml:space="preserve">{"".join(spans)}</text>')
        rows.append(f"{pad}</g>")
        return rows

    def emit(nodes, pad):
        rows, texts = [], []
        for nd in nodes:
            k = nd["k"]
            if k == "text":
                texts += text(nd, pad)   # text above the boxes of its group, as CSS paints inline content last
            elif k == "rect":
                b = nd["box"]
                a = f'x="{_n(b[0])}" y="{_n(b[1])}" width="{_n(b[2])}" height="{_n(b[3])}"'
                if nd.get("r"):
                    a += f' rx="{_n(nd["r"])}"'
                if nd.get("stroke"):
                    sw = nd["sw"]   # SVG strokes on the line, CSS borders inside the box: draw it half a border in
                    a = (f'x="{_n(b[0] + sw / 2)}" y="{_n(b[1] + sw / 2)}" width="{_n(max(0, b[2] - sw))}" '
                         f'height="{_n(max(0, b[3] - sw))}"' + (f' rx="{_n(max(0, nd["r"] - sw / 2))}"' if nd.get("r") else ""))
                    a += (_paint("fill", nd["fill"]) if nd.get("fill") else ' fill="none"') + _paint("stroke", nd["stroke"]) + f' stroke-width="{_n(sw)}"'
                else:
                    a += _paint("fill", nd["fill"])
                rows.append(f"{pad}<rect {a}/>")
            elif k == "image":
                rep["images"] += 1
                b = nd["box"]
                fit = {"slice": "xMidYMid slice", "meet": "xMidYMid meet"}.get(nd.get("fit"), "none")
                ident = ""
                if nd.get("id"):
                    rep["groups"] += 1
                    ident = f' id="{html.escape(nd["id"])}"'
                    if nd.get("r"):
                        radii[nd["id"]] = nd["r"]
                inner = svg_markup(nd["href"])
                if inner is not None:
                    # Figma drops an <image> that holds an SVG (measured): the drawing goes in as a nested <svg>,
                    # which it imports as a frame of vector layers
                    m = re.sub(r"^<svg\b", f'<svg{ident} x="{_n(b[0])}" y="{_n(b[1])}" width="{_n(b[2])}" height="{_n(b[3])}" '
                               f'preserveAspectRatio="{fit}"', inner, count=1)
                    rows.append(pad + m)
                    continue
                extra = ident
                if nd.get("r") and not nd.get("id"):
                    count["clip"] += 1
                    extra = f' clip-path="url(#clip-{count["clip"]})"'
                    rows.append(f'{pad}<clipPath id="clip-{count["clip"]}"><rect x="{_n(b[0])}" y="{_n(b[1])}" width="{_n(b[2])}" '
                                f'height="{_n(b[3])}" rx="{_n(nd["r"])}"/></clipPath>')
                rows.append(f'{pad}<image x="{_n(b[0])}" y="{_n(b[1])}" width="{_n(b[2])}" height="{_n(b[3])}" '
                            f'preserveAspectRatio="{fit}" href="{html.escape(nd["href"])}"{extra}/>')
            elif k == "svg":
                b = nd["box"]
                ident = ""
                if nd.get("id"):
                    rep["groups"] += 1
                    ident = f' id="{html.escape(nd["id"])}"'
                    if nd.get("r"):
                        radii[nd["id"]] = nd["r"]
                m = re.sub(r"^<svg\b", f'<svg{ident} x="{_n(b[0])}" y="{_n(b[1])}" width="{_n(b[2])}" height="{_n(b[3])}"', nd["markup"], count=1)
                rows.append(pad + m)
            elif k == "g":
                attrs = ""
                if nd.get("id"):
                    rep["groups"] += 1
                    attrs += f' id="{html.escape(nd["id"])}"'
                if nd.get("opacity") is not None:
                    attrs += f' opacity="{_n(nd["opacity"])}"'
                inner = []
                if nd.get("id") and nd.get("box"):
                    count["area"] += 1
                    rep["areas"] += 1
                    b = nd["box"]
                    inner.append(f'{pad}  <rect id="area-{count["area"]}" x="{_n(b[0])}" y="{_n(b[1])}" width="{_n(b[2])}" '
                                 f'height="{_n(b[3])}" fill="#000000" fill-opacity="{AREA_OPACITY}"/>')
                inner += emit(nd["kids"], pad + "  ")
                if inner or nd.get("id"):
                    rows += [f"{pad}<g{attrs}>"] + inner + [f"{pad}</g>"]
        return rows + texts

    body = emit(lay["tree"], "")
    bg = "background" + (" " + json.dumps({"radii": radii}, ensure_ascii=False, separators=(",", ":")) if radii else "")
    out.append(f"<rect id='{html.escape(bg, quote=False)}' x=\"0\" y=\"0\" width=\"{_n(lay['width'])}\" "
               f"height=\"{_n(lay['height'])}\"" + _paint("fill", lay["background"]) + "/>")
    out += body
    out.append("</svg>")
    return "\n".join(out) + "\n", rep


def block(nd, fstyles):
    """What text.js needs of one text block, carried in its group's name (`tb {...}`; Figma keeps a group's id as
    its name, 1,568 characters of JSON measured whole): the first line's left and top, the block's box, alignment,
    line height, number of lines, its text (lines joined as the page had them), its runs [start, end, style] and
    those styles as Figma names them."""
    text, runs = "", []
    for i, L in enumerate(nd["lines"]):
        if i:
            j = L["join"] if L.get("join") is not None else " "
            text += j
            if runs:
                runs[-1][1] += len(j)   # what stood between two lines takes the style before it
        for t, si in L["runs"]:
            if runs and runs[-1][2] == si and runs[-1][1] == len(text):
                runs[-1][1] += len(t)
            else:
                runs.append([len(text), len(text) + len(t), si])
            text += t
    used = list(dict.fromkeys(r[2] for r in runs))
    first = nd["lines"][0]
    return {"x": first["x"], "top": first["top"], "box": nd["box"], "align": nd["align"], "lh": nd["lh"],
            "lines": len(nd["lines"]), "text": text, "runs": [[r[0], r[1], used.index(r[2])] for r in runs],
            "st": [fstyles[i] for i in used]}


WEIGHTS = {100: "Thin", 200: "Extra Light", 300: "Light", 400: "Regular", 500: "Medium", 600: "Semi Bold",
           700: "Bold", 800: "Extra Bold", 900: "Black"}


def weight_order(weight):
    """The weights to try for a CSS weight, nearest first, as a browser falls back when a family lacks it (CSS Fonts,
    font-weight matching): above 500 heavier first, under 400 lighter first, 400 to 500 up to 500 first. Figma's Noto
    Sans KR has no Semi Bold, and its JetBrains Mono neither (measured 2026-12-14): 600 is drawn Bold, as the browser
    draws it, not in the next family of the list, which may lack the page's script."""
    w = min(WEIGHTS, key=lambda x: abs(x - weight))
    up = [x for x in WEIGHTS if x > w]
    down = [x for x in sorted(WEIGHTS, reverse=True) if x < w]
    if w > 500:
        rest = up + down
    elif w < 400:
        rest = down + up
    else:
        rest = [x for x in up if x <= 500] + down + [x for x in up if x > 500]
    return [w] + rest


def style_names(weight, italic, tries=3):
    """Figma's names for a CSS weight and slant: the nearest weight and the next `tries - 1` a browser would fall back
    to, each in both spellings (Inter: `Semi Bold`; others `SemiBold`)."""
    names = []
    for w in weight_order(weight)[:tries]:
        base = WEIGHTS[w]
        both = [base, base.replace(" ", "")]
        if italic:
            both = ["Italic", "Regular Italic"] if base == "Regular" else [f"{n} Italic" for n in both]
        names += both
    return list(dict.fromkeys(names))


def figma_styles(styles):
    """The layout's run styles as text.js sets them: the page's families in order (a generic name as the font Figma
    has for it, Inter last), Figma's style names for the weight, size, colour, decoration and letter spacing."""
    out = []
    for s in styles:
        fams = list(dict.fromkeys([GENERIC.get(f.lower(), f) for f in s["families"]] + ["Inter"]))
        out.append({"families": fams, "styles": style_names(s["weight"], s["italic"]), "size": s["size"],
                    "color": s["color"], "deco": s["deco"], "ls": s["ls"]})
    return out
