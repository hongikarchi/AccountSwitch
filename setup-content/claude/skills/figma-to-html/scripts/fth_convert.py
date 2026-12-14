"""The document path: Figma's code export turned into plain HTML on a fixed stage (rules.md section 4).

The source is Figma's own code export (`get_design_context`: React + Tailwind at absolute positions), saved to a file.
`take` stores it and fetches its pictures; `convert` translates it, element by element, into plain HTML with inline
CSS, without deriving any layout of its own: every element keeps its Figma position on a stage the size of the frame,
and the page's script scales the stage as a whole. What an element is comes from the preflight read, by node id: a
role layer becomes the element of the naming scheme (rules 2), a link's address is its prototype connection, a
picture's file is named by its layer and its description is the layer's annotation. Nothing is guessed, and no click
area is ever added apart from a layer: an invisible layer never becomes a link.

The same export and read give the same HTML byte for byte.
"""
import base64
import copy
import hashlib
import html
import io
import json
import pathlib
import re
import shutil
import sys
import urllib.request

sys.dont_write_bytecode = True

import fth_common as C  # noqa: E402
import fth_preflight as PF  # noqa: E402
import fth_tokens as T  # noqa: E402

WEIGHTS = {"thin": 100, "hairline": 100, "extralight": 200, "ultralight": 200, "light": 300, "demilight": 350,
           "regular": 400, "normal": 400, "book": 400, "medium": 500, "semibold": 600, "demibold": 600, "bold": 700,
           "extrabold": 800, "ultrabold": 800, "black": 900, "heavy": 900}
COPY_MARK = "__fth_read_copy__"
HEAVY_MARK = "__heavy__"
ORIG = re.compile(r"\s+#(I?[\d:;]+)$")      # a layer of the temporary copy carries its original id in its name
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"


# --- Tailwind: the subset Figma's code export writes ----------------------------------------------------------------
def devar(v, prefix=None):
    """`var(--name, fallback)` -> the fallback: a length or a font keeps Figma's own value on the document path.
    With `prefix` (a colour, F8) the variable stays, renamed to the custom property `tokens` writes for it
    (fth_tokens.css_name) and with Figma's value as its fallback: `var(--ex-color-accent, #e9c46a)`. The page looks
    the same without a tokens file, and follows the token where the project loads one."""
    out, i = "", 0
    while True:
        j = v.find("var(", i)
        if j < 0:
            return out + v[i:]
        depth, k = 0, j + 3
        while k < len(v):
            if v[k] == "(":
                depth += 1
            elif v[k] == ")":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        name, comma, fallback = v[j + 4:k].partition(",")
        if not comma:
            return out + v[i:]
        fallback = devar(fallback.strip(), prefix)
        token = T.css_name(name, prefix)[0] if prefix is not None else None
        out += v[i:j] + (f"var({token}, {fallback})" if token else fallback)
        i = k + 1


def arb(v, prefix=None):
    """An arbitrary value: underscores are spaces (except inside url() and when escaped), variables give their
    fallback (with `prefix`, a colour's variable stays: devar), and calc() gets the spaces CSS needs around + and -."""
    if v.startswith("url("):
        return v
    v = re.sub(r"(?<!\\)_", " ", v).replace("\\_", "_").replace("\\/", "/")
    v = devar(v, prefix)
    if "calc(" in v:
        v = re.sub(r"(?<=[\d%a-z)])\s*([+-])\s*(?=[\d(.])", r" \1 ", v)
    return v


COLOR = re.compile(r"^(#|rgb|rgba|hsl|hsla|white$|black$|transparent$|currentcolor$|inherit$)", re.I)
NAMED = {"white": "#fff", "black": "#000", "transparent": "transparent"}
FRAC = {"1/2": "50%", "1/3": "33.333333%", "2/3": "66.666667%", "1/4": "25%", "3/4": "75%", "full": "100%",
        "0": "0px", "px": "1px", "auto": "auto"}
SIMPLE = {
    "absolute": {"position": "absolute"}, "relative": {"position": "relative"}, "fixed": {"position": "fixed"},
    "static": {"position": "static"}, "sticky": {"position": "sticky"},
    "block": {"display": "block"}, "flex": {"display": "flex"}, "inline-flex": {"display": "inline-flex"},
    "contents": {"display": "contents"}, "inline": {"display": "inline"}, "inline-block": {"display": "inline-block"},
    "grid": {"display": "grid"}, "inline-grid": {"display": "inline-grid"}, "hidden": {"display": "none"},
    "flex-col": {"flex-direction": "column"}, "flex-row": {"flex-direction": "row"},
    "flex-wrap": {"flex-wrap": "wrap"}, "flex-nowrap": {"flex-wrap": "nowrap"}, "flex-none": {"flex": "none"},
    "shrink-0": {"flex-shrink": "0"}, "shrink": {"flex-shrink": "1"}, "grow": {"flex-grow": "1"}, "grow-0": {"flex-grow": "0"},
    "basis-0": {"flex-basis": "0"}, "min-w-px": {"min-width": "1px"}, "min-h-px": {"min-height": "1px"},
    "size-full": {"width": "100%", "height": "100%"}, "max-w-none": {"max-width": "none"},
    "content-stretch": {"align-content": "stretch"}, "self-stretch": {"align-self": "stretch"},
    "box-border": {"box-sizing": "border-box"}, "box-content": {"box-sizing": "content-box"},
    "italic": {"font-style": "italic"}, "not-italic": {"font-style": "normal"},
    "underline": {"text-decoration-line": "underline"}, "line-through": {"text-decoration-line": "line-through"},
    "no-underline": {"text-decoration-line": "none"},
    "uppercase": {"text-transform": "uppercase"}, "lowercase": {"text-transform": "lowercase"},
    "capitalize": {"text-transform": "capitalize"}, "normal-case": {"text-transform": "none"},
    "text-nowrap": {"white-space": "nowrap"}, "text-ellipsis": {"text-overflow": "ellipsis"},
    "overflow-ellipsis": {"text-overflow": "ellipsis"},
    "truncate": {"overflow": "hidden", "text-overflow": "ellipsis", "white-space": "nowrap"},
    "pointer-events-none": {"pointer-events": "none"}, "pointer-events-auto": {"pointer-events": "auto"},
    "bg-cover": {"background-size": "cover"}, "bg-contain": {"background-size": "contain"},
    "bg-center": {"background-position": "center"}, "bg-no-repeat": {"background-repeat": "no-repeat"},
    "bg-repeat": {"background-repeat": "repeat"},
    "mask-alpha": {"mask-mode": "alpha"}, "mask-luminance": {"mask-mode": "luminance"},
    "mask-intersect": {"mask-composite": "intersect"}, "mask-add": {"mask-composite": "add"},
    "mask-no-clip": {"mask-clip": "no-clip"}, "mask-no-repeat": {"mask-repeat": "no-repeat"},
    "list-disc": {"list-style-type": "disc"}, "list-decimal": {"list-style-type": "decimal"},
    "list-none": {"list-style-type": "none"}, "isolate": {"isolation": "isolate"},
    "border-solid": {"border-style": "solid"}, "border-dashed": {"border-style": "dashed"},
    "border-dotted": {"border-style": "dotted"}, "border-none": {"border-style": "none"},
    "decoration-solid": {"text-decoration-style": "solid"}, "decoration-dotted": {"text-decoration-style": "dotted"},
    "antialiased": {}, "subpixel-antialiased": {},
}
ALIGN = {"center": "center", "start": "flex-start", "end": "flex-end", "between": "space-between",
         "around": "space-around", "evenly": "space-evenly", "stretch": "stretch", "baseline": "baseline"}


def side(v):
    """A length of the spacing scale or an arbitrary one; None when it is neither."""
    if v in FRAC:
        return FRAC[v]
    if v.startswith("[") and v.endswith("]"):
        return arb(v[1:-1])
    if re.fullmatch(r"[\d.]+", v):
        return f"{float(v) * 4:g}px"   # Tailwind's spacing scale: 1 = 0.25rem = 4px
    if re.fullmatch(r"\d+/\d+", v):
        a, b = v.split("/")
        return f"{int(a) / int(b) * 100:.6g}%"
    return None


def font_class(b, css):
    """font-['Family:Style',fallback] (Figma's font name), font-[family-name:...], font-[600]."""
    m = re.fullmatch(r"font-\[(.+)\]", b)
    v = arb(m.group(1))
    v = re.sub(r"^(family-name|font-family|weight|number):", "", v)
    if re.fullmatch(r"[\d.]+", v):
        css["font-weight"] = v
        return
    first, _, rest = v.partition(",")
    first = first.strip().strip("'\"")
    fam, _, style = first.partition(":")
    families = [f"'{fam}'"] + [x.strip() for x in rest.split(",") if x.strip()]
    css["font-family"] = ",".join(families)
    st = style.lower().replace(" ", "")
    if st:
        if "italic" in st:
            css["font-style"] = "italic"
        w = WEIGHTS.get(st.replace("italic", "") or "regular")
        if w:
            css["font-weight"] = str(w)


def tw(classes, warn, prefix=""):
    """Tailwind classes -> CSS declarations (a dict, in order). A class this does not know goes into `warn`; it is
    reported, never dropped silently. A colour bound to a Figma variable is written `var(--<token>, <value>)`, the
    token named as `tokens` names it with the project's `prefix` (F8); every other variable gives its value."""
    css, tr, rot, sc, grad = {}, [None, None], None, [None, None], {}

    def col(raw):     # a colour value: its variable kept as the token
        return arb(raw, prefix or "")

    for c in classes.split():
        neg = c.startswith("-") and not c.startswith("-[")
        b = c[1:] if neg else c
        m = re.fullmatch(r"\[([a-z-]+):(.+)\]", c)
        if m:
            css[m.group(1)] = col(m.group(2)) if m.group(1).endswith("color") else arb(m.group(2))
        elif b in SIMPLE:
            css.update(SIMPLE[b])
        elif b.startswith("items-") and b[6:] in ALIGN:
            css["align-items"] = ALIGN[b[6:]]
        elif b.startswith("justify-") and b[8:] in ALIGN:
            css["justify-content"] = ALIGN[b[8:]]
        elif b.startswith("self-") and b[5:] in ALIGN:
            css["align-self"] = ALIGN[b[5:]]
        elif b.startswith("flex-["):
            css["flex"] = arb(b[6:-1])
        elif b.startswith("size-") and side(b[5:]):
            css["width"] = css["height"] = side(b[5:])
        elif re.match(r"^(w|h|min-w|min-h|max-w|max-h)-", b):
            key = b.split("-[")[0] if "-[" in b else b.rsplit("-", 1)[0]
            val = b[len(key) + 1:]
            prop = {"w": "width", "h": "height", "min-w": "min-width", "min-h": "min-height", "max-w": "max-width",
                    "max-h": "max-height"}.get(key)
            v = side(val) or {"fit": "fit-content", "min": "min-content", "max": "max-content", "screen": "100%"}.get(val)
            if not prop or v is None:
                warn.add(c)
                continue
            css[prop] = v
        elif re.match(r"^(top|left|right|bottom|inset|inset-x|inset-y)-", b):
            key = b.split("-[")[0] if "-[" in b else b.rsplit("-", 1)[0]
            v = side(b[len(key) + 1:])
            if v is None:
                warn.add(c)
                continue
            if neg:
                v = f"calc(-1 * {v})"
            if key == "inset-x":
                css["left"] = css["right"] = v
            elif key == "inset-y":
                css["top"] = css["bottom"] = v
            else:
                css[key] = v
        elif b.startswith("text-["):
            v = arb(b[6:-1])
            if v.startswith("color:"):
                css["color"] = col(b[6:-1])[6:]
            elif v.startswith("length:"):
                css["font-size"] = v[7:]
            elif COLOR.match(v):
                css["color"] = col(b[6:-1])
            else:
                css["font-size"] = v
        elif b in ("text-white", "text-black", "text-transparent"):
            css["color"] = NAMED[b[5:]]
        elif b in ("text-center", "text-left", "text-right", "text-justify", "text-start", "text-end"):
            css["text-align"] = b[5:]
        elif b.startswith("font-["):
            font_class(b, css)
        elif b.startswith("font-") and (b[5:] in WEIGHTS):
            css["font-weight"] = str(WEIGHTS[b[5:]])
        elif b.startswith("leading-"):
            v = b[8:]
            css["line-height"] = arb(v[1:-1]) if v.startswith("[") else {"none": "1", "normal": "normal", "tight": "1.25",
                                                                           "snug": "1.375", "relaxed": "1.625", "loose": "2"}.get(v, v)
        elif b.startswith("tracking-["):
            css["letter-spacing"] = arb(b[10:-1])
        elif b.startswith("whitespace-"):
            css["white-space"] = b[11:]
        elif b.startswith("decoration-["):
            v = arb(b[12:-1])
            if COLOR.match(v):
                css["text-decoration-color"] = col(b[12:-1])
            else:
                css["text-decoration-thickness"] = v
        elif re.match(r"^border(-[trblxy])?(-\[.+\]|-\d+)?$", b):
            sidek = re.match(r"^border-([trblxy])(-|$)", b)
            sds = {"t": ["top"], "r": ["right"], "b": ["bottom"], "l": ["left"], "x": ["left", "right"],
                   "y": ["top", "bottom"]}.get(sidek.group(1)) if sidek else [None]
            last = b.rsplit("-", 1)[1] if "-" in b else ""
            v = arb(b.split("[", 1)[1][:-1]) if "[" in b else (f"{last}px" if last.isdigit() else "1px")
            is_color = v.startswith("color:") or (COLOR.match(v) and not re.match(r"^-?[\d.]", v))
            for sd in sds:
                pre = f"border-{sd}" if sd else "border"
                if is_color:
                    css[f"{pre}-color"] = col(b.split("[", 1)[1][:-1]).replace("color:", "")
                else:
                    css[f"{pre}-width"] = v.replace("length:", "")
        elif b in ("border-white", "border-black", "border-transparent"):
            css["border-color"] = NAMED[b[7:]]
        elif b.startswith("rounded"):
            m2 = re.fullmatch(r"rounded(?:-(tl|tr|br|bl|t|b|l|r))?(?:-\[(.+)\]|-(full|none))?", b)
            if not m2:
                warn.add(c)
                continue
            v = arb(m2.group(2)) if m2.group(2) else {"full": "9999px", "none": "0"}.get(m2.group(3), "4px")
            corner = {"tl": ["top-left"], "tr": ["top-right"], "br": ["bottom-right"], "bl": ["bottom-left"],
                      "t": ["top-left", "top-right"], "b": ["bottom-left", "bottom-right"],
                      "l": ["top-left", "bottom-left"], "r": ["top-right", "bottom-right"]}.get(m2.group(1))
            for cc in corner or []:
                css[f"border-{cc}-radius"] = v
            if not corner:
                css["border-radius"] = v
        elif b.startswith("bg-["):
            v = arb(b[4:-1])
            if v.startswith("url(") or "gradient(" in v:
                css["background-image"] = v
            elif v.startswith("position:"):
                css["background-position"] = v[9:]
            elif v.startswith(("size:", "length:")):
                css["background-size"] = v.split(":", 1)[1]
            else:
                css["background-color"] = col(b[4:-1]).replace("color:", "")
        elif b in ("bg-white", "bg-black", "bg-transparent"):
            css["background-color"] = NAMED[b[3:]]
        elif b.startswith("bg-size-["):
            css["background-size"] = arb(b[9:-1])
        elif b.startswith("bg-position-["):
            css["background-position"] = arb(b[13:-1])
        elif b.startswith(("bg-gradient-to-", "bg-linear-to-")):
            d = {"t": "to top", "b": "to bottom", "l": "to left", "r": "to right", "tr": "to top right",
                 "tl": "to top left", "br": "to bottom right", "bl": "to bottom left"}.get(b.rsplit("-", 1)[1])
            if not d:
                warn.add(c)
                continue
            grad["dir"] = d
        elif re.match(r"^(from|via|to)-\[", b):
            k2, raw = b.split("-[", 1)
            v = arb(raw[:-1])
            if re.fullmatch(r"[\d.]+%", v):
                grad[k2 + "_pos"] = v
            else:
                grad[k2] = col(raw[:-1])
        elif re.fullmatch(r"overflow(-[xy])?-(clip|hidden|visible|auto|scroll)", b):
            prop, _, val = b.rpartition("-")
            css[prop] = val
        elif b.startswith("object-"):
            v = b[7:]
            if v in ("cover", "contain", "fill", "none", "scale-down"):
                css["object-fit"] = v
            else:
                css["object-position"] = arb(v.strip("[]")).replace("-", " ") if not v.startswith("[") else arb(v[1:-1])
        elif b.startswith(("translate-x-", "translate-y-")):
            v = side(b[12:])
            if v is None:
                warn.add(c)
                continue
            if neg:
                v = f"calc(-1 * {v})" if not v.endswith("%") else "-" + v
            tr[0 if b[10] == "x" else 1] = v
        elif b.startswith("rotate-"):
            v = b[7:]
            v = arb(v[1:-1]) if v.startswith("[") else v + "deg"
            rot = ("-" + v) if neg else v
        elif b.startswith("scale-"):
            mm = re.fullmatch(r"scale-(?:(x|y)-)?(?:(\d+)|\[(-?[\d.]+)\])", b)
            if not mm:
                warn.add(c)
                continue
            fac = (int(mm.group(2)) / 100 if mm.group(2) else float(mm.group(3))) * (-1 if neg else 1)
            if mm.group(1) in (None, "x"):
                sc[0] = fac
            if mm.group(1) in (None, "y"):
                sc[1] = fac
        elif b.startswith("opacity-"):
            v = b[8:]
            if not (v.startswith("[") or v.isdigit()):
                warn.add(c)
                continue
            css["opacity"] = arb(v[1:-1]) if v.startswith("[") else f"{int(v) / 100:g}"
        elif b.startswith("cursor-"):
            css["cursor"] = b[7:]
        elif b.startswith("mix-blend-"):
            css["mix-blend-mode"] = b[10:]
        elif b.startswith("z-"):
            v = b[2:]
            css["z-index"] = arb(v[1:-1]) if v.startswith("[") else ("-" + v if neg else v)
        elif b.startswith("aspect-["):
            css["aspect-ratio"] = arb(b[8:-1])
        elif b.startswith("shadow-["):
            css["box-shadow"] = arb(b[8:-1])
        elif b.startswith("blur-["):
            css["filter"] = f"blur({arb(b[6:-1])})"
        elif b.startswith("backdrop-blur-["):
            css["backdrop-filter"] = f"blur({arb(b[15:-1])})"
        elif b.startswith("mask-position-["):
            css["mask-position"] = arb(b[15:-1])
        elif b.startswith("mask-size-["):
            css["mask-size"] = arb(b[11:-1])
        elif re.match(r"^m[xytrblse]?-", b):
            k2, v = b.split("-", 1)
            v = side(v)
            sds = {"m": ["top", "right", "bottom", "left"], "mx": ["left", "right"], "my": ["top", "bottom"], "mt": ["top"],
                   "mr": ["right"], "mb": ["bottom"], "ml": ["left"], "ms": ["inline-start"], "me": ["inline-end"]}.get(k2)
            if v is None or not sds:
                warn.add(c)
                continue
            for sd in sds:
                css[f"margin-{sd}"] = f"calc(-1 * {v})" if neg else v
        elif re.match(r"^gap(-[xy])?-", b):
            k2, v = b.rsplit("-", 1) if "[" not in b else b.split("-[", 1)
            v = side("[" + v if "[" in b else v)
            if v is None:
                warn.add(c)
                continue
            css[{"gap": "gap", "gap-x": "column-gap", "gap-y": "row-gap"}[k2]] = v
        elif re.match(r"^p[xytrbl]?-", b):
            k2, v = b.split("-", 1)
            v = side(v)
            sds = {"p": ["top", "right", "bottom", "left"], "px": ["left", "right"], "py": ["top", "bottom"],
                   "pt": ["top"], "pr": ["right"], "pb": ["bottom"], "pl": ["left"]}.get(k2)
            if v is None or not sds:
                warn.add(c)
                continue
            for sd in sds:
                css[f"padding-{sd}"] = v
        else:
            warn.add(c)
    if tr != [None, None]:
        css["translate"] = f"{tr[0] or '0'} {tr[1] or '0'}"
    if rot:
        css["rotate"] = rot
    if sc != [None, None]:
        css["scale"] = f"{sc[0] if sc[0] is not None else 1:g} {sc[1] if sc[1] is not None else 1:g}"
    if grad:
        stops = [grad.get("from", "transparent") + (" " + grad["from_pos"] if "from_pos" in grad else "")]
        if "via" in grad:
            stops.append(grad["via"] + (" " + grad["via_pos"] if "via_pos" in grad else ""))
        stops.append(grad.get("to", "transparent") + (" " + grad["to_pos"] if "to_pos" in grad else ""))
        css["background-image"] = f"linear-gradient({grad.get('dir', 'to bottom')}, {', '.join(stops)})"
    return css


def react_style(src, urls, warn):
    """`style={{ maskImage: `url('${img}')`, width: "50%" }}` -> CSS. `urls` gives the address of each asset name."""
    out = {}
    for key, q, body in re.findall(r"""(\w+)\s*:\s*(["'`])((?:\\.|(?!\2).)*)\2""", src, flags=re.S):
        def asset(m):
            if m.group(1) not in urls:
                warn.add(f"asset {m.group(1)} missing")
                return ""
            return urls[m.group(1)]
        val = re.sub(r"\$\{(\w+)\}", asset, body) if q == "`" else body
        out[re.sub(r"[A-Z]", lambda m: "-" + m.group(0).lower(), key)] = val
    for key, num in re.findall(r"(\w+)\s*:\s*(-?[\d.]+)\s*(?:,|$)", src):
        out.setdefault(re.sub(r"[A-Z]", lambda m: "-" + m.group(0).lower(), key), num)
    return out


# --- JSX: a small parser for what the export writes -----------------------------------------------------------------
class El:
    __slots__ = ("tag", "attrs", "kids", "css", "lay", "role", "name", "node")

    def __init__(self, tag, attrs=None, kids=None):
        self.tag, self.attrs, self.kids = tag, attrs or {}, kids or []
        self.css, self.lay, self.role, self.name, self.node = {}, None, None, None, None

    def walk(self):
        yield self
        for k in self.kids:
            if isinstance(k, El):
                yield from k.walk()

    def elements(self):
        return [k for k in self.kids if isinstance(k, El)]


VOID = ("img", "br", "hr", "input", "source", "meta", "link")


def _skip_string(s, i):
    q, j = s[i], i + 1
    while j < len(s):
        if s[j] == "\\":
            j += 2
            continue
        if s[j] == q:
            return j + 1
        j += 1
    return j


def _close_brace(s, i):
    """The index just after the brace that closes the one at s[i]."""
    depth, j = 0, i
    while j < len(s):
        ch = s[j]
        if s.startswith("/*", j):
            j = s.find("*/", j) + 2
            continue
        if ch in "\"'`":
            j = _skip_string(s, j)
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    raise SystemExit("the export's code has an unclosed { ... }")


def jsx_text(raw):
    """Text between tags, as JSX reads it: a run of white space holding a line break is dropped at the ends of a line,
    and lines are joined by one space. HTML would keep that white space and move the next word."""
    if "\n" not in raw:
        return raw
    lines, out = raw.split("\n"), []
    for k, ln in enumerate(lines):
        ln = ln.replace("\t", " ")
        if k:
            ln = ln.lstrip(" ")
        if k < len(lines) - 1:
            ln = ln.rstrip(" ")
        if ln:
            out.append(ln)
    return " ".join(out)


def expr_text(expr, warn):
    """A JSX expression child as HTML text: {`...`}, {"..."}; a comment gives None."""
    e = expr.strip()
    if not e or e.startswith("/*"):
        return None
    if e[0] == "`" and e[-1] == "`":
        return html.escape(e[1:-1].replace("\\`", "`").replace("\\$", "$").replace("\\\\", "\\"), quote=False)
    if e[0] == '"' and e[-1] == '"':
        try:
            return html.escape(json.loads(e), quote=False)
        except json.JSONDecodeError:
            return html.escape(e[1:-1], quote=False)
    if e[0] == "'" and e[-1] == "'":
        return html.escape(e[1:-1].replace("\\'", "'"), quote=False)
    warn.add("JSX expression left out: " + e[:60])
    return None


TAG = re.compile(r"<([A-Za-z][\w.]*)")
ATTR = re.compile(r"([\w:-]+)")


def parse_element(s, i, warn):
    m = TAG.match(s, i)
    if not m:
        raise SystemExit(f"the export's code is not JSX at: {s[i:i + 60]!r}")
    el, i = El(m.group(1)), m.end()
    while True:
        while s[i].isspace():
            i += 1
        if s.startswith("/>", i):
            return el, i + 2
        if s[i] == ">":
            i += 1
            break
        m = ATTR.match(s, i)
        if not m:
            raise SystemExit(f"the export's code is not JSX at: {s[i:i + 60]!r}")
        key, i = m.group(1), m.end()
        if s[i] == "=":
            i += 1
            if s[i] in "\"'":
                j = s.index(s[i], i + 1)
                el.attrs[key] = html.unescape(s[i + 1:j])
                i = j + 1
            else:
                j = _close_brace(s, i)
                el.attrs[key] = ("expr", s[i + 1:j - 1].strip())
                i = j
        else:
            el.attrs[key] = True
    while True:
        if s.startswith("</", i):
            return el, s.index(">", i) + 1
        if s[i] == "<":
            kid, i = parse_element(s, i, warn)
            el.kids.append(kid)
        elif s[i] == "{":
            j = _close_brace(s, i)
            t = expr_text(s[i + 1:j - 1], warn)
            if t:
                el.kids.append(t)
            i = j
        else:
            ends = [x for x in (s.find("<", i), s.find("{", i)) if x >= 0]
            j = min(ends) if ends else len(s)
            t = jsx_text(s[i:j])
            if t:
                el.kids.append(t)
            i = j
            if i >= len(s):
                raise SystemExit(f"the export's code ends inside <{el.tag}>")


def parse_export(code, warn):
    """Figma's React code for one frame -> the tree of its root element. A component Figma writes as a helper
    function (`function Mark({ className }) {...}`) goes in at each use, with the class the use gives."""
    m = re.search(r"export default function \w+\([^)]*\)\s*\{", code)
    if not m:
        raise SystemExit("no `export default function ...` in the export: save get_design_context's answer as it is")
    r = re.compile(r"return\s*\(\s*(?=<)")
    start = r.search(code, m.end())
    if not start:
        raise SystemExit("no `return (` with JSX in the export's default function")
    root, _ = parse_element(code, start.end(), warn)
    helpers = {}
    for hm in re.finditer(r"^function (\w+)\(\{[^)]*\}[^)]*\)\s*\{", code[:m.start()], re.M):
        st = r.search(code, hm.end())
        if st and st.start() < m.start():
            helpers[hm.group(1)] = parse_element(code, st.end(), warn)[0]

    def inline(el):
        for i, k in enumerate(el.kids):
            if not isinstance(k, El):
                continue
            if k.tag in helpers:
                new = copy.deepcopy(helpers[k.tag])
                cls = new.attrs.get("className")
                if isinstance(cls, tuple):   # className={className || "default"}
                    d = re.search(r'\|\|\s*"([^"]*)"', cls[1])
                    given = k.attrs.get("className")
                    new.attrs["className"] = given if isinstance(given, str) else (d.group(1) if d else "")
                el.kids[i] = k = new
            inline(k)
    inline(root)
    left = sorted({e.tag for e in root.walk() if e.tag[:1].isupper()})
    if left:
        warn.add("component tags left in the code: " + ", ".join(left))
    return root


# --- take: store the export, fetch its pictures ---------------------------------------------------------------------
def code_of(path):
    """The export's code from a saved file: the text itself, or the list of parts a tool result is saved as."""
    raw = pathlib.Path(path).read_text(encoding="utf-8")
    try:
        d = json.loads(raw)
    except json.JSONDecodeError:
        return raw
    parts = d if isinstance(d, list) else (d.get("content") if isinstance(d, dict) else None) or []
    for x in parts:
        if isinstance(x, dict) and "export default function" in str(x.get("text", "")):
            return x["text"]
    return raw


def asset_consts(code):
    """{name: address} of the pictures the export refers to."""
    out = {}
    pre = re.search(r'const assetPathPrefix = "([^"]+)"', code)
    if pre:
        for v, f in re.findall(r"const (\w+) = `\$\{assetPathPrefix\}/([^`]+)`;", code):
            out[v] = pre.group(1).rstrip("/") + "/" + f
    for v, u in re.findall(r"""const (\w+) = ["']((?:https?:)?//[^"']+|[^"'\s]+\.(?:png|jpe?g|gif|webp|svg))["'];""", code):
        if v != "assetPathPrefix":
            out.setdefault(v, u)
    return out


def sniff(data):
    """The file type by its first bytes: an asset's address often carries no extension."""
    head = data[:256].lstrip()
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return ".gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if head.startswith(b"<svg") or head.startswith(b"<?xml") or b"<svg" in data[:1024]:
        return ".svg"
    return None


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def take(cfg, work, page, export_file, assets_dir=None, copy_file=None):
    """Store get_design_context's answer for one page (work/export/<page>.jsx) and fetch the pictures it names into
    work/assets/<page>/. `assets_dir`: take the pictures from a folder by file name instead (offline, saved fixtures).
    `copy_file`: what heavy-copy.js returned, when the answer was read from a temporary copy."""
    code = code_of(export_file)
    if "export default function" not in code:
        sys.exit(f"{export_file}: no code in it. A frame too heavy for get_design_context answers with metadata only: "
                 "read it from a temporary copy (figma-js --heavy-copy), rules section 4.")
    (work / "export").mkdir(parents=True, exist_ok=True)
    (work / "export" / f"{page}.jsx").write_text(code, encoding="utf-8", newline="\n")
    cj = work / "export" / f"{page}.copy.json"
    if copy_file:
        d = PF.unwrap(pathlib.Path(copy_file).read_text(encoding="utf-8"), lambda x: "copy" in x and "map" in x)
        if "map" not in d:
            sys.exit(f"{copy_file}: not what heavy-copy.js returned (no `map`)")
        cj.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
    elif cj.exists():
        cj.unlink()
    adir = work / "assets" / page
    keep = {f.name: f.read_bytes() for f in adir.glob("heavy-*")} if adir.exists() else {}
    if adir.exists():
        shutil.rmtree(adir)
    adir.mkdir(parents=True)
    for name, data in keep.items():
        (adir / name).write_bytes(data)
    consts = asset_consts(code)

    def one(item):
        var, url = item
        if assets_dir:
            src = pathlib.Path(assets_dir) / url.split("?")[0].rstrip("/").rsplit("/", 1)[-1]
            if not src.exists():
                return var, None, f"{src.name} not in {assets_dir}"
            data = src.read_bytes()
        else:
            try:
                data = fetch(url if not url.startswith("//") else "https:" + url)
            except OSError as err:
                return var, None, f"{url}: {err}"
        ext = sniff(data) or pathlib.PurePosixPath(url.split("?")[0]).suffix or ".bin"
        (adir / f"{var}{ext}").write_bytes(data)
        return var, f"assets/{page}/{var}{ext}", len(data)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(8) as ex:
        done = list(ex.map(one, sorted(consts.items())))
    man = {v: rel for v, rel, _ in done if rel}
    old = work / "assets" / f"{page}.json"
    prev = json.loads(old.read_text(encoding="utf-8")) if old.exists() else {}
    man.update({k: v for k, v in prev.items() if k.startswith(HEAVY_MARK) and (work / v).exists()})
    old.write_text(json.dumps(man, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    failed = [(v, why) for v, rel, why in done if not rel]
    print(f"{page}: code {len(code):,} chars, {len(man)} pictures, {sum(n for _, rel, n in done if rel) / 1e6:.2f} MB")
    for v, why in failed:
        print(f"  NOT FETCHED {v}: {why}")
    if failed:
        print("  Figma's picture addresses expire: ask get_design_context again and run take again.")
    return {"page": page, "assets": man, "failed": failed}


def heavy(cfg, work, page, node, source):
    """Store the whole export of a heavy layer (rules 4): an SVG or PNG file, what export-svg.js returned, or an
    address. The converter puts it in the layer's box."""
    adir = work / "assets" / page
    adir.mkdir(parents=True, exist_ok=True)
    if re.match(r"https?://", str(source)):
        data = fetch(source)
    else:
        data = pathlib.Path(source).read_bytes()
        try:
            d = PF.unwrap(data.decode("utf-8"), lambda x: "svg" in x)
            if d.get("svg"):
                data = d["svg"].encode("utf-8")
        except (UnicodeDecodeError, json.JSONDecodeError):
            pass
    ext = sniff(data)
    if ext not in (".svg", ".png", ".jpg", ".webp"):
        sys.exit(f"{source}: not an SVG or a picture")
    dest = adir / f"heavy-{re.sub(r'[^0-9]+', '-', node).strip('-')}{ext}"
    dest.write_bytes(data)
    mf = work / "assets" / f"{page}.json"
    man = json.loads(mf.read_text(encoding="utf-8")) if mf.exists() else {}
    man[HEAVY_MARK + node] = f"assets/{page}/{dest.name}"
    mf.write_text(json.dumps(man, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    print(f"{page}: heavy layer {node} -> {dest.name} ({len(data) / 1e6:.2f} MB)")
    return dest


# --- pictures -------------------------------------------------------------------------------------------------------
def picture_size(path):
    """(width, height) in px of a picture file; an SVG's from its width/height or viewBox. None when unknown."""
    p = pathlib.Path(path)
    if p.suffix.lower() == ".svg":
        head = p.read_text(encoding="utf-8", errors="replace")[:2000]
        m = re.search(r"<svg\b[^>]*>", head)
        if not m:
            return None
        w, h = re.search(r'\swidth="([\d.]+)(?:px)?"', m.group(0)), re.search(r'\sheight="([\d.]+)(?:px)?"', m.group(0))
        if w and h:
            return round(float(w.group(1))), round(float(h.group(1)))
        vb = re.search(r'viewBox="[\d.-]+[ ,]+[\d.-]+[ ,]+([\d.]+)[ ,]+([\d.]+)"', m.group(0))
        return (round(float(vb.group(1))), round(float(vb.group(2)))) if vb else None
    try:
        from PIL import Image
        with Image.open(p) as im:
            return im.size
    except Exception:   # a file Pillow cannot read still goes into the page; it only loses width and height
        return None


def inline_svg(svg, prefix):
    """An SVG file as an element of the page: no XML header, its own width, height and style dropped (the element's
    CSS sizes it), layer-name ids dropped and the ids it refers to (clip paths, gradients, masks) made unique."""
    svg = re.sub(r"<\?xml[^>]*>\s*", "", svg).strip()
    svg = re.sub(r"<!DOCTYPE[^>]*>\s*", "", svg)
    refs = set(re.findall(r"url\(#([^)]+)\)", svg)) | set(re.findall(r'href="#([^"]+)"', svg))
    svg = re.sub(r'\sid="([^"]*)"', lambda m: f' id="{prefix}-{m.group(1)}"' if m.group(1) in refs else "", svg)
    for ref in sorted(refs, key=len, reverse=True):
        svg = svg.replace(f"url(#{ref})", f"url(#{prefix}-{ref})").replace(f'href="#{ref}"', f'href="#{prefix}-{ref}"')
    head = re.match(r"<svg\b[^>]*>", svg)
    if not head:
        return None
    return re.sub(r'\s(width|height|style)="[^"]*"', "", head.group(0)), svg[head.end():]


def write_if_changed(dst, data):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not dst.exists() or dst.read_bytes() != data:
        dst.write_bytes(data)


# --- one page -------------------------------------------------------------------------------------------------------
class Build:
    """What one run shares between its pages: where things go, and what was written."""

    def __init__(self, cfg, work, out, read, names):
        self.cfg, self.work, self.out, self.read = cfg, work, out, read
        self.doc = cfg["document"]
        self.deck = self.doc["output"] == "deck"
        self.single = bool(self.doc["single_file"])
        self.names = names                 # {frame id: page name} of every page the project names
        self.notes = {}                    # page -> [what a person should know]
        mf = out / "media" / "manifest.json"
        self.web = json.loads(mf.read_text(encoding="utf-8")) if mf.exists() else {}
        self.originals = False

    def note(self, page, text):
        self.notes.setdefault(page, [])
        if text not in self.notes[page]:
            self.notes[page].append(text)

    def page_file(self, page):
        return self.doc["file"] if self.deck else f"{page}.html"

    def address(self, here, page, element=None):
        """How a link written on page `here` names page `page` (and one of its elements)."""
        if self.deck:
            return "#" + (f"{page}--{element}" if element else page)
        return f"{page}.html" + (f"#{element}" if element else "")

    def data_url(self, path, edge):
        """A picture inside the single file: an SVG as it is, anything else as WebP no longer than `edge`."""
        p = pathlib.Path(path)
        if p.suffix.lower() == ".svg":
            return "data:image/svg+xml;base64," + base64.b64encode(p.read_bytes()).decode("ascii"), p.name
        from PIL import Image
        im = Image.open(p)
        im = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
        if max(im.size) > edge:
            im.thumbnail((edge, edge), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "WEBP", quality=82, method=6)
        return "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode("ascii"), p.stem + ".webp"


def node_slug(node):
    return re.sub(r"[^0-9]+", "-", node or "").strip("-") or "x"


def convert_page(b, F, info, code, assets, idmap=None):
    """One frame's export -> (the <main> element's HTML, the page's map entry)."""
    cfg, page, sep = b.cfg, info["name"], b.cfg["separator"]
    fr = PF.Frame(F, sep)
    table = PF.alt_table(cfg)
    warn = set()
    root = parse_export(code, warn)
    idmap = dict(idmap or {})
    first_page = not b.notes.get("__started__")
    b.notes["__started__"] = [page]

    # 1. every element: its CSS, its Figma layer
    urls = {v: rel for v, rel in assets.items()}
    for el in root.walk():
        cls = el.attrs.pop("className", None)
        if isinstance(cls, str):
            el.css.update(tw(cls, warn, cfg.get("token_prefix") or ""))
        st = el.attrs.pop("style", None)
        if isinstance(st, tuple):
            el.css.update(react_style(st[1], {v: f"url-of:{v}" for v in urls}, warn))
        nid, nm = el.attrs.get("data-node-id"), el.attrs.pop("data-name", None)
        if isinstance(nm, str):
            om = ORIG.search(nm)
            if nm.startswith(COPY_MARK):
                nid = F["id"]
            elif om:
                nid = om.group(1)
            if nm.startswith(HEAVY_MARK) and om:
                el.attrs["data-heavy"] = om.group(1)
        if isinstance(nid, str):
            nid = idmap.get(nid, nid) if not (isinstance(nm, str) and ORIG.search(nm)) else nid
            el.node = nid
            el.attrs["data-node-id"] = nid
            el.lay = fr.by.get(nid)
        if el.attrs.get("aria-hidden") is True:
            el.attrs["aria-hidden"] = "true"
        el.attrs.pop("alt", None)   # a description is the layer's annotation, never the export's guess
        el.attrs.pop("data-annotations", None)   # the export repeats the annotation; the read is where it is taken from
        el.css.pop("cursor", None)
        if el.tag in ("a", "button"):
            # the export writes <a> for any layer with a prototype connection; what an element is comes from the
            # layer's role alone (rules 2), so it starts as a plain box and step 3 makes links of link layers
            el.tag = "div"
            for k in ("href", "target", "rel", "type"):
                el.attrs.pop(k, None)
        for k in [k for k, v in el.attrs.items() if isinstance(v, tuple) and k != "src"]:
            warn.add(f"attribute {k}={{...}} left out")
            del el.attrs[k]
    root.node = F["id"]
    root.attrs.pop("data-node-id", None)   # the frame's id is on the page's <main>

    # 2. roles, in the layers' own order: ids first, so one element can name another
    used, elements, parents = {}, [], {}
    for el in root.walk():
        for k in el.elements():
            parents[k] = el
    seen_nodes = set()
    for el in root.walk():
        lay = el.lay
        if el is root or not lay or el.node in seen_nodes or not fr.shown(lay):
            continue
        role, name, unknown = fr.role(lay)
        if not role or role == "page" or not C.valid_name(name):
            continue
        if any(parents.get(a) is not None and a.role == "slot" for a in _ancestors(el, parents)):
            continue
        seen_nodes.add(el.node)
        n = used.get(name, 0) + 1
        used[name] = n
        el.role, el.name = role, name
        eid = name if n == 1 else f"{name}-{n}"
        el.attrs = {"id": f"{page}--{eid}" if b.deck else eid, "data-name": name, **el.attrs}

    # 3. each role as its element
    for el in list(root.walk()):
        if el.role:
            entry = _apply_role(b, fr, el, page, table, parents)
            elements.append(entry)
        elif el.lay and PF.clicks(el.lay, PF.POINTER):
            b.note(page, f"layer “{el.lay['name']}” has a prototype connection but no role: converted as a plain box")

    # 4. pictures: every <img>, and every address inside a style
    _place_pictures(b, root, fr, page, assets, parents, first_page, warn)

    for w in sorted(warn):
        b.note(page, f"not converted: {w}")
    body = render(root)
    hidden = " hidden" if (b.deck and not first_page) else ""
    pid = f' id="{page}"' if b.deck else ""
    main = (f'<main class="fth-page"{pid} data-page="{page}" data-node-id="{F["id"]}"{hidden}>'
            f'<div class="fth-stage" style="width:{F["w"]:g}px;height:{F["h"]:g}px">{body}</div></main>')
    entry = {"name": page, "kind": "document", "html": b.page_file(page),
             "frames": {"pc": F["id"], "pad": None, "phone": None}, "elements": elements,
             "size": [F["w"], F["h"]], "units": "stage"}
    if b.deck:
        entry["anchor"] = page
    return main, entry


def _ancestors(el, parents):
    p = parents.get(el)
    while p is not None:
        yield p
        p = parents.get(p)


def _blocks_to_spans(el):
    """Inside a heading, a paragraph or a button only phrasing content is allowed: the export's inner <p> and <div>
    become <span> shown as blocks, which draws the same."""
    for k in el.walk():
        if k is not el and k.tag in ("p", "div"):
            k.tag = "span"
            k.css = {"display": "block", **k.css}


def _apply_role(b, fr, el, page, table, parents):
    """Turn the element of a role layer into the element the naming scheme says (rules 2). Returns its map entry."""
    cfg, lay, role, name = b.cfg, el.lay, el.role, el.name
    entry = {"id": el.attrs["id"], "role": role, "name": name, "node": el.node, "href": None, "alt": None,
             "box": {"pc": lay.get("box"), "pad": None, "phone": None}}
    label = f"{role}{cfg['separator']}{name}"
    if role in ("header", "footer", "section", "nav"):
        el.tag = role
        if role == "nav":
            el.attrs["aria-label"] = name
        if role == "section":
            head = next((k for k in el.walk() if k.role in C.HEADINGS), None)
            if head:
                el.attrs["aria-labelledby"] = head.attrs["id"]
    elif role in C.HEADINGS:
        el.tag = role
        _blocks_to_spans(el)
    elif role == "text":
        if not any(k.tag == "p" for k in el.walk() if k is not el):
            el.tag = "p"     # a text layer of several paragraphs keeps its wrapper: a <p> cannot hold <p>
    elif role == "link":
        t = PF.link_target(lay, name, cfg)
        if not fr.paints(lay):
            b.note(page, f"{label}: not made a link, the layer is invisible (F2); a click area is never added apart from what shows")
            el.css["pointer-events"] = "none"   # and what does not show takes no click from what lies under it
        elif not t:
            b.note(page, f"{label}: not made a link, it has no target (F4)")
        else:
            href = t[1]
            if t[0] == "node":
                top, target = PF.find_node(b.read, t[1])
                tpage = b.names.get(top["id"]) if top else None
                if not tpage:
                    b.note(page, f"{label}: its target frame is not a page of this project (F4); not made a link")
                    href = None
                else:
                    tname = None
                    if target is not None:
                        trole, tn, _ = PF.Frame(top, cfg["separator"]).role(target)
                        tname = tn if trole and C.valid_name(tn) else None
                    href = b.address(page, tpage, tname)
            if href:
                el.tag = "a"
                el.attrs["href"] = href
                if re.match(r"https?://", href):
                    el.attrs["rel"] = "noopener"
                el.css["pointer-events"] = "auto"
                entry["href"] = href
    elif role == "button":
        el.tag = "button"
        el.attrs["type"] = "button"
        el.attrs["data-action"] = name
        _blocks_to_spans(el)
        el.css["pointer-events"] = "auto"
        if not fr.paints(lay):
            el.tag = "div"
            for k in ("type", "data-action"):
                el.attrs.pop(k)
            el.css["pointer-events"] = "none"
            b.note(page, f"{label}: not made a button, the layer is invisible (F2)")
        else:
            alt = PF.alt_text(lay, name, cfg, table)
            texted = lay["type"] == "TEXT" or any(k["type"] == "TEXT" and fr.shown(k) for k in fr.down(lay))
            if alt and not texted:
                el.attrs["aria-label"] = alt
            t = PF.link_target(lay, name, cfg)
            if t:
                top, target = PF.find_node(b.read, t[1]) if t[0] == "node" else (None, None)
                href = t[1] if t[0] == "url" else (b.address(page, b.names[top["id"]]) if top and top["id"] in b.names else None)
                if href:
                    el.attrs["data-target"] = href
                    entry["target"] = href
    elif role in ("img", "drawing"):
        alt = PF.alt_text(lay, name, cfg, table)
        entry["alt"] = alt
        if role == "drawing":
            if alt:
                el.attrs["role"] = "img"
                el.attrs["aria-label"] = alt
            elif alt == "":
                el.attrs["aria-hidden"] = "true"
            else:
                el.attrs["role"] = "img"   # no description was written (F6): the post-build check lists it
    elif role == "video":
        entry["alt"] = None
    elif role in ("list", "list-ordered", "item"):
        parent = parents.get(el)
        if role == "item":
            if parent is not None and parent.tag in ("ul", "ol"):
                el.tag = "li"
            else:
                el.attrs["role"] = "listitem"
        elif all(k.role == "item" for k in el.elements()) and el.elements():
            el.tag = "ol" if role == "list-ordered" else "ul"
            el.attrs["role"] = "list"   # a list drawn without bullets keeps being read as a list
        else:
            el.attrs["role"] = "list"
    elif role == "table":
        rows = el.elements()
        if rows and all(r.elements() for r in rows):
            el.attrs["role"] = "table"
            for i, r in enumerate(rows):
                r.attrs["role"] = "row"
                for cell in r.elements():
                    cell.attrs["role"] = "columnheader" if i == 0 else "cell"
        else:
            b.note(page, f"{label}: its rows are not grouped, so it is placed as plain text; group each row in Figma")
    elif role in ("field", "field-area"):
        el.attrs["data-field"] = "textarea" if role == "field-area" else "input"
        b.note(page, f"{label}: the input itself is added in code; the layer is placed as its labelled place")
    elif role == "slot":
        el.kids = []
        el.attrs["data-slot"] = name
        b.note(page, f"{label}: a place filled in code")
    return entry


def _place_pictures(b, root, fr, page, assets, parents, first_page, warn):
    cfg, doc = b.cfg, b.doc
    sep = cfg["separator"]

    def owner(el):
        for a in [el, *_ancestors(el, parents)]:
            if a.role in ("img", "video", "drawing"):
                return a
        return None

    def near_node(el):
        for a in [el, *_ancestors(el, parents)]:
            if a.node:
                return a.node
        return None

    def out_file(rel_src, name, sub=""):
        """Copy a picture into <out>/media under `name`; returns the address the page uses."""
        src = b.work / rel_src
        rel = f"media/{sub}{name}"
        if not b.single:
            write_if_changed(b.out / rel, src.read_bytes())
        return rel, src

    def named(src_rel, name):
        """A named picture: media-to-web's version when it was made, else the original (reported)."""
        src = b.work / src_rel
        ext = src.suffix.lower()
        write_if_changed(b.work / "originals" / f"{name}{ext}", src.read_bytes())
        made = ((b.web.get(f"{name}{ext}") or {}).get("made") or {}).get("full") if ext != ".svg" else None
        if made and (b.out / "media" / made["file"]).exists() and not b.single:
            stale = b.out / "media" / f"{name}{ext}"
            if stale.exists() and stale.read_bytes() == src.read_bytes():
                stale.unlink()   # the original this converter put there before the web version existed
            return (f"media/{made['file']}", b.out / "media" / made["file"],
                    (made.get("w") or made.get("width"), made.get("h") or made.get("height")))   # media-to-web writes w, h
        if ext != ".svg":
            b.originals = True
        rel, _ = out_file(src_rel, f"{name}{ext}")
        return rel, src, picture_size(src)

    # the heavy layers first: a whole export takes the place of the layer's pieces
    for el in list(root.walk()):
        hid = el.attrs.pop("data-heavy", None) or (el.node if el.role == "drawing" else None)
        rel = assets.get(HEAVY_MARK + hid) if hid else None
        if el.attrs.get("data-heavy") is None and not rel and hid and el.role != "drawing":
            warn.add(f"heavy layer {hid} has no export (run `heavy`)")
        if not rel:
            continue
        img = El("img", {"src": ("file", rel)})
        img.css = {"position": "absolute", "inset": "0", "width": "100%", "height": "100%", "display": "block"}
        el.kids = [img]
        parents[img] = el

    for el in list(root.walk()):
        own = owner(el)
        # a video: the layer's picture is its poster
        if el.role == "video":
            pic = next((k for k in el.walk() if k.tag == "img" and isinstance(k.attrs.get("src"), tuple)), None)
            poster = None
            if pic and pic.attrs["src"][1] in assets:
                src_rel = assets[pic.attrs["src"][1]]
                web_poster = b.out / "media" / f"{el.name}.poster.webp"
                if web_poster.exists() and not b.single:
                    poster = f"media/{web_poster.name}"
                else:
                    poster, _ = out_file(src_rel, f"{el.name}-poster{pathlib.PurePosixPath(src_rel).suffix}")
                    if b.single:
                        poster = b.data_url(b.work / src_rel, doc["single_edge"])[0]
            film = next((f"media/{n}" for n in (f"{el.name}.full.mp4", f"{el.name}.mp4") if (b.out / "media" / n).exists()), None)
            if not film:
                b.note(page, f"video{sep}{el.name}: no film file media/{el.name}.full.mp4 in the output (make it with media-to-web)")
            el.tag = "video"
            el.kids = [El("source", {"src": film, "type": "video/mp4"})] if film else []
            el.attrs.update({"controls": True, "playsinline": True, "preload": "none"})
            if poster:
                el.attrs["poster"] = poster
            el.css.setdefault("object-fit", "cover")
            continue
        if el.tag != "img":
            continue
        src = el.attrs.get("src")
        if not isinstance(src, tuple):
            continue
        rel = src[1] if src[0] == "file" else assets.get(src[1])
        if not rel or not (b.work / rel).exists():
            warn.add(f"picture {src[1]} missing (run `take` again)")
            del el.attrs["src"]
            continue
        path = b.work / rel
        ext = path.suffix.lower()
        size = None
        if own is not None and own.role == "img":
            alt = PF.alt_text(own.lay, own.name, cfg, PF.alt_table(cfg))
            address, path, size = named(rel, own.name)
            if alt is not None:
                el.attrs["alt"] = alt
                if alt == "":
                    el.attrs["role"] = "presentation"
        elif own is not None and own.role == "drawing":
            address, _ = out_file(rel, f"{own.name}-{node_slug(near_node(el))}{ext}" if near_node(el) != own.node else f"{own.name}{ext}")
            if len([k for k in own.walk() if k.tag == "img"]) == 1 and own.attrs.get("aria-label"):
                el.attrs["alt"] = own.attrs.pop("aria-label")   # one picture is the whole drawing: it carries the words
                own.attrs.pop("role", None)
            else:
                el.attrs["alt"] = ""
                el.attrs["role"] = "presentation"
            size = picture_size(path)
        elif ext == ".svg":
            # a vector layer without a role is visual only (rules 2): a small one goes in as <svg>, drawn sharp at any zoom
            data = path.read_bytes()
            parts = inline_svg(data.decode("utf-8", errors="replace"), f"s{node_slug(near_node(el))}") if len(data) <= doc["inline_svg_bytes"] else None
            if parts:
                el.tag = "svg"
                del el.attrs["src"]
                el.attrs["aria-hidden"] = "true"
                el.attrs["data-svg"] = parts
                el.css.setdefault("display", "block")
                el.css.pop("object-fit", None)
                continue
            address, _ = out_file(rel, f"v-{node_slug(near_node(el))}.svg", f"{page}/")
            el.attrs["alt"] = ""
            el.attrs["role"] = "presentation"
            size = picture_size(path)
        else:
            # a picture whose layer has no name (F5): placed, but under a name the post-build check refuses (P3)
            address, _ = out_file(rel, f"unnamed-{node_slug(near_node(el))}{ext}")
            b.note(page, f"a picture layer without an img{sep}<name> ({near_node(el)}): written as {address.rsplit('/', 1)[-1]}, with no description")
            size = picture_size(path)
        if b.single:
            data, fname = b.data_url(path, doc["single_edge"])
            el.attrs["data-file"] = address.rsplit("/", 1)[-1] if ext == ".svg" else pathlib.PurePosixPath(address).stem.split(".")[0] + ".webp"
            address = data
        el.attrs["src"] = address
        if size and size[0] and size[1]:
            el.attrs["width"], el.attrs["height"] = str(size[0]), str(size[1])
        if ext != ".svg":
            el.css.setdefault("object-fit", "cover")   # a picture wider or taller than its layer is cropped, never stretched
        el.attrs["loading"] = "eager" if first_page else "lazy"
        el.attrs["decoding"] = "async"

    # addresses inside styles (a mask's picture)
    for el in root.walk():
        for k, v in list(el.css.items()):
            if "url-of:" not in v:
                continue
            def sub(m):
                rel = assets.get(m.group(1))
                if not rel or not (b.work / rel).exists():
                    warn.add(f"picture {m.group(1)} missing")
                    return ""
                if b.single:
                    return b.data_url(b.work / rel, doc["single_edge"])[0]
                return out_file(rel, f"m-{m.group(1).lower()}{pathlib.PurePosixPath(rel).suffix}", f"{page}/")[0]
            el.css[k] = re.sub(r"url-of:(\w+)", sub, v)


def render(el):
    """The tree as HTML text. Attributes keep their order; the style comes last."""
    if isinstance(el, str):
        return el
    svg = el.attrs.pop("data-svg", None)
    parts = [el.tag]
    for k, v in el.attrs.items():
        if v is True:
            parts.append(k)
        elif isinstance(v, str):
            parts.append(f'{k}="{html.escape(v, quote=True)}"')
    if el.css:
        parts.append('style="' + html.escape(";".join(f"{k}:{v}" for k, v in el.css.items()), quote=True) + '"')
    if svg:   # an inlined SVG: its own opening tag's attributes after ours
        head, rest = svg
        return "<" + " ".join(parts) + head[4:] + rest
    open_tag = "<" + " ".join(parts) + ">"
    if el.tag in VOID:
        return open_tag
    return open_tag + "".join(render(k) for k in el.kids) + f"</{el.tag}>"


# --- the document ---------------------------------------------------------------------------------------------------
def font_faces(cfg, work, text):
    """The single file's fonts: each stylesheet of `fonts.css` fetched once into work/fonts, and of its @font-face
    rules only the slices (unicode-range) the page uses, their files as data addresses. Offline with nothing fetched
    yet, the links stay."""
    import bisect
    out, links = [], []
    cache = work / "fonts"
    used = sorted({ord(ch) for ch in text})

    def get(u):
        return urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": UA}), timeout=60).read()

    def hit(a, z):
        i = bisect.bisect_left(used, a)
        return i < len(used) and used[i] <= z
    for url in cfg["fonts"].get("css") or []:
        css_f = cache / (hashlib.sha1(url.encode()).hexdigest()[:10] + ".css")
        if not css_f.exists():
            try:
                css = get(url).decode("utf-8")
                cache.mkdir(parents=True, exist_ok=True)
                for u in sorted(set(re.findall(r"url\((https://[^)]+)\)", css))):
                    name = hashlib.sha1(u.encode()).hexdigest()[:16] + ".woff2"
                    if not (cache / name).exists():
                        (cache / name).write_bytes(get(u))
                    css = css.replace(u, name)
                css_f.write_text(css, encoding="utf-8")
            except OSError as err:
                print(f"fonts not fetched ({err}); the page links them")
                links.append(url)
                continue
        for rule in re.findall(r"@font-face\s*\{[^}]*\}", css_f.read_text(encoding="utf-8")):
            rng = re.search(r"unicode-range:\s*([^;}]+)", rule)
            if rng:
                spans = []
                for r in rng.group(1).split(","):
                    a, _, z = r.strip()[2:].partition("-")
                    spans.append((int(a.replace("?", "0"), 16), int((z or a).replace("?", "F"), 16)))
                if not any(hit(a, z) for a, z in spans):
                    continue
            name = re.search(r"url\(([^)]+)\)", rule)
            if not name or not (cache / name.group(1)).exists():
                continue
            data = base64.b64encode((cache / name.group(1)).read_bytes()).decode("ascii")
            out.append(rule.replace(f"url({name.group(1)})", f"url(data:font/woff2;base64,{data})"))
    return ("<style>" + "\n".join(out) + "</style>" if out else "") + "".join(f'<link rel="stylesheet" href="{html.escape(u)}">' for u in links)


def shell(b, mains, title, size, prev=None, nxt=None):
    """The whole HTML file around its pages."""
    cfg, doc = b.cfg, b.doc
    opts = {"keys": bool(doc["keys"]), "zoom": bool(doc["zoom"])}
    if doc.get("track"):
        opts["track"] = doc["track"]
    if prev:
        opts["prev"] = prev
    if nxt:
        opts["next"] = nxt
    css = (C.JS / "stage.css").read_text(encoding="utf-8")
    js = (C.JS / "stage.js").read_text(encoding="utf-8")
    page_rule = f"<style>@page{{size:{size[0]:g}px {size[1]:g}px;margin:0}}</style>"
    body = "".join(mains)
    if b.single:
        fonts = font_faces(cfg, b.work, re.sub(r"<[^>]+>", "", body))
        head = f"{fonts}<style>{css}</style>{page_rule}"
        tail = f"<script>{js}</script>"
    else:
        write_if_changed(b.out / "styles" / "stage.css", css.encode("utf-8"))
        write_if_changed(b.out / "scripts" / "stage.js", js.encode("utf-8"))
        fonts = "".join(f'<link rel="stylesheet" href="{html.escape(u)}">' for u in cfg["fonts"].get("css") or [])
        head = f'{fonts}<link rel="stylesheet" href="styles/stage.css">{page_rule}'
        tail = '<script src="scripts/stage.js"></script>'
    return (f'<!doctype html>\n<html lang="{html.escape(doc["lang"])}"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width, initial-scale=1"><title>{html.escape(title)}</title>{head}</head>\n'
            f'<body class="fth-doc" data-fth="{html.escape(json.dumps(opts, ensure_ascii=False, sort_keys=True), quote=True)}">'
            f"{body}{tail}</body></html>\n")


def page_names(cfg, read):
    """{frame id: page name} for every frame of the read that is a page of the project (PC frames only)."""
    out = {}
    for F in read["frames"]:
        info = PF.page_info(F, cfg)
        if info["name"] and info["width"] == "pc":
            out[F["id"]] = info["name"]
    for t in read.get("tops") or []:
        if t["id"] not in out:
            pg = C.page_of(cfg, t["name"], t["id"])
            role, name, width, _ = C.split_role(t["name"], cfg["separator"])
            if pg and pg.get("name"):
                out[t["id"]] = pg["name"]
            elif role == "page" and width in (None, "pc") and C.valid_name(name):
                out[t["id"]] = name
    return out


def width_frames(cfg, read, page):
    """{pad: frame, phone: frame} drawn for a page at other widths (rules 6)."""
    out = {}
    for F in read["frames"]:
        info = PF.page_info(F, cfg)
        if info["name"] == page and info["width"] in ("pad", "phone"):
            out[info["width"]] = F
    return out


def add_width_boxes(cfg, entry, by_width):
    """The boxes of the same-named layers in the frames drawn for pad and phone."""
    sep = cfg["separator"]
    for w, F in by_width.items():
        entry["frames"][w] = F["id"]
        fr = PF.Frame(F, sep)
        boxes = {}
        for lay in fr.layers:
            role, name, _ = fr.role(lay)
            if role and fr.shown(lay):
                boxes.setdefault((role, name), lay.get("box"))
        for e in entry["elements"]:
            e["box"][w] = boxes.get((e["role"], e["name"]))


def convert(cfg, read_path, work, out, only=None):
    """Convert every `kind: document` page of the config that was taken. Returns what was built, what was refused
    and the notes; writes the HTML, the stage's CSS and script, the pictures and figma-map.json."""
    read = PF.load_read(read_path)
    rows, _ = PF.evaluate(cfg, read)
    blocked = PF.blocked(rows)
    names = page_names(cfg, read)
    b = Build(cfg, work, out, read, names)
    built, refused, mains, sizes = [], {}, [], []
    for row in rows:
        F, info = row["frame"], row["info"]
        page = info["name"]
        if info["kind"] != "document" or info["width"] != "pc" or (only and page not in only):
            continue
        if F["id"] in blocked:
            refused[page] = [f"{it['rule']} {it['layer'] or ''}: {it['what']}" for it in blocked[F["id"]]]
            continue
        code_f = work / "export" / f"{page}.jsx"
        if not code_f.exists():
            refused[page] = [f"no export taken: run `take {page} <saved get_design_context answer>`"]
            continue
        man_f = work / "assets" / f"{page}.json"
        assets = json.loads(man_f.read_text(encoding="utf-8")) if man_f.exists() else {}
        cj = work / "export" / f"{page}.copy.json"
        idmap = json.loads(cj.read_text(encoding="utf-8")).get("map") if cj.exists() else None
        main, entry = convert_page(b, F, info, code_f.read_text(encoding="utf-8"), assets, idmap)
        add_width_boxes(cfg, entry, width_frames(cfg, read, page))
        mains.append(main)
        sizes.append((F["w"], F["h"]))
        built.append(entry)
    b.notes.pop("__started__", None)
    if b.originals:
        b.notes.setdefault("(pictures)", []).append(
            f"pictures are the originals: run the media-to-web skill on {work / 'originals'} with --out {out / 'media'}, then convert again")
    title = b.doc.get("title") or read.get("page") or (built[0]["name"] if built else "")
    files = []
    if built:
        out.mkdir(parents=True, exist_ok=True)
        if b.deck:
            f = out / b.doc["file"]
            write_if_changed(f, shell(b, mains, title, sizes[0]).encode("utf-8"))
            files.append(f)
        else:
            for i, (entry, main) in enumerate(zip(built, mains)):
                f = out / entry["html"]
                prev = built[i - 1]["html"] if i else None
                nxt = built[i + 1]["html"] if i + 1 < len(built) else None
                write_if_changed(f, shell(b, [main], f"{title} · {entry['name']}", sizes[i], prev, nxt).encode("utf-8"))
                files.append(f)
        C.write_map(out / "figma-map.json", cfg, built)
    return {"built": [e["name"] for e in built], "refused": refused, "notes": b.notes, "files": files,
            "map": out / "figma-map.json" if built else None}


class ScreenPages(list):
    """The screen pages' map entries, and beside them what a person must know: `refused` ({page: reasons}: frames with
    a preflight error), `notes` ({page: [text]}), `pictures` ([{page, name, file, size}]: the originals, named by
    their layers) and `unknown` (frames of the read whose kind the config does not say)."""

    def __init__(self, *args):
        super().__init__(*args)
        self.refused, self.notes, self.pictures, self.unknown = {}, {}, [], []


def screen_pictures(work, page, elements, code, assets):
    """The pictures of one screen page, fetched by `take`, copied to work/originals/<name>.<ext>: the name is the
    `img:` layer's, never the export's own (rules F5). Which picture belongs to which layer is read from the export:
    the first `src={...}` inside the element that carries the layer's node id. Returns (pictures, notes)."""
    found, notes = [], []
    for e in elements:
        if e["role"] != "img" or e["id"] != e["name"]:    # a picture standing twice is one file
            continue
        at = code.find(f'data-node-id="{e["node"]}"')
        nxt = code.find("data-node-id=", at + 1) if at >= 0 else -1
        m = re.search(r"src=\{(\w+)\}", code[at:nxt if nxt > 0 else len(code)]) if at >= 0 else None
        rel = assets.get(m.group(1)) if m else None
        if not rel or not (work / rel).exists():
            notes.append(f"img:{e['name']}: its picture is not in what was taken (ask get_design_context again, then `take`)")
            continue
        src = work / rel
        dst = work / "originals" / f"{e['name']}{src.suffix.lower()}"
        write_if_changed(dst, src.read_bytes())
        found.append({"page": page, "name": e["name"], "file": dst, "size": picture_size(dst)})
    return found, notes


def screen_map(cfg, read_path, out, work=None):
    """The map entries of the `kind: screen` pages, from the read: which layer is which element id, where links and
    buttons go, what pictures say. The agent builds the screens by hand (rules 4, screen path) and gives each role
    layer's element the id written here; `measure` then fills the boxes.

    A frame with a preflight error gets no entry: it is not converted (rules 5). A link, button or field whose layer
    does not show is left out even when that finding was accepted: no click area is made for it (F2). With `work`,
    the pictures of a page whose export was taken are copied to work/originals under their layers' names. An element
    that was measured before keeps its boxes (same id, same layer), so mapping again does not undo `measure`.
    Returns a ScreenPages."""
    read = PF.load_read(read_path)
    rows, _ = PF.evaluate(cfg, read)
    blocked = PF.blocked(rows)
    names = page_names(cfg, read)
    sep, table = cfg["separator"], PF.alt_table(cfg)
    pages = ScreenPages()
    known = {p["name"]: p for p in (C.read_map(out / "figma-map.json") or {"pages": []})["pages"]}

    def address(here, page, element=None):
        """How a link written on page `here` names page `page`, and one of its elements (F4): from the map when the
        page is built, else from the config."""
        kp = known.get(page) or {}
        tp = next((p for p in cfg["pages"] if p.get("name") == page), {})
        file = kp.get("html") or tp.get("html") or f"{page}.html"
        if kp.get("anchor"):    # a page of a deck: its elements carry the page's name
            return f"{file}#{kp['anchor']}--{element}" if element else f"{file}#{kp['anchor']}"
        if element:
            return f"#{element}" if page == here else f"{file}#{element}"
        return file

    def goes_to(lay, name, here):
        """Where a link, or a button with a prototype connection, goes, as the HTML writes it; None when nowhere."""
        t = PF.link_target(lay, name, cfg)
        if not t:
            return None
        if t[0] == "url":
            return t[1]
        top, target = PF.find_node(read, t[1])
        if not top or top["id"] not in names:
            return None
        tname = None
        if target is not None:
            trole, tn, _ = PF.Frame(top, sep).role(target)
            tname = tn if trole and C.valid_name(tn) else None
        return address(here, names[top["id"]], tname)
    for row in rows:
        F, info = row["frame"], row["info"]
        if not info["kind"]:
            pages.unknown.append(F["name"])
        if info["kind"] != "screen" or info["width"] != "pc" or not info["name"]:
            continue
        page = info["name"]
        was = known.get(page) or {}
        measured = {x["id"]: x for x in was.get("elements") or []} if was.get("units") == "px" else {}
        if F["id"] in blocked:
            pages.refused[page] = [f"{it['rule']} {it['layer'] or ''}: {it['what']}" for it in blocked[F["id"]]]
            continue
        notes = pages.notes.setdefault(page, [])
        pg = C.page_of(cfg, F["name"], F["id"]) or {}
        fr, used, elements = PF.Frame(F, sep), {}, []
        for lay in fr.layers:
            role, name, _ = fr.role(lay)
            if not role or role == "page" or not C.valid_name(name) or not fr.shown(lay) or fr.inside(lay, ("slot",)):
                continue
            if role in C.INTERACTIVE and not fr.paints(lay):
                notes.append(f"{role}{sep}{name}: left out, the layer is invisible (F2); a click area is never added "
                             "apart from what shows")
                continue
            n = used.get(name, 0) + 1
            used[name] = n
            e = {"id": name if n == 1 else f"{name}-{n}", "role": role, "name": name, "node": lay["id"], "href": None,
                 "alt": None, "box": {"pc": None, "pad": None, "phone": None}}
            if role == "link":
                e["href"] = goes_to(lay, name, page)
                if not e["href"]:
                    notes.append(f"link{sep}{name}: no target that is a page of this project (F4); not a link until it has one")
            if role == "button":
                target = goes_to(lay, name, page)
                if target:
                    e["target"] = target
            if role in ("img", "drawing"):
                e["alt"] = PF.alt_text(lay, name, cfg, table)
            if measured.get(e["id"], {}).get("node") == e["node"]:
                e["box"] = measured[e["id"]]["box"]
            elements.append(e)
        entry = {"name": page, "kind": "screen", "html": pg.get("html") or f"{page}.html",
                 "frames": {"pc": F["id"], "pad": None, "phone": None}, "elements": elements, "units": "px"}
        for w, WF in width_frames(cfg, read, page).items():
            entry["frames"][w] = WF["id"]
        pages.append(entry)
        if work is not None and any(e["role"] == "img" for e in elements):
            code_f, man_f = work / "export" / f"{page}.jsx", work / "assets" / f"{page}.json"
            if code_f.exists() and man_f.exists():
                found, more = screen_pictures(work, page, elements, code_f.read_text(encoding="utf-8"),
                                              json.loads(man_f.read_text(encoding="utf-8")))
                pages.pictures += found
                notes += more
            else:
                notes.append(f"its pictures were not taken: save get_design_context's answer and run `take {page} <file>`")
    stale = [n for n in pages.refused if n in known]    # an entry written before the frame was refused
    if pages or stale:
        C.write_map(out / "figma-map.json", cfg, list(pages), drop=stale)
    return pages
