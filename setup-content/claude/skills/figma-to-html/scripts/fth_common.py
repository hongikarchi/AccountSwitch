"""Shared by the Figma to HTML commands: the project config with its defaults, the role scheme, one finding, accepted
exceptions, the review page with cropped pictures, and the `figma-map.json` file.

The rules these implement are in ../references/rules.md; a section number in a comment points there.
"""
import copy
import datetime
import html
import json
import pathlib
import re
import sys

sys.dont_write_bytecode = True

SKILL = pathlib.Path(__file__).resolve().parent.parent
JS = pathlib.Path(__file__).resolve().parent / "js"
SCHEMA = SKILL / "references" / "figma-map.schema.json"

# --- defaults -------------------------------------------------------------------------------------------------------
# Every value a project may change lives here and nowhere else; a project's YAML overrides it key by key.
DEFAULTS = {
    "figma": {"file_key": None, "page": None},
    "pages": [],            # [{name, frame, kind: document | screen}]; frame is the frame's name or node id in Figma
    "out": None,            # the built site, relative to the config
    "work": None,           # reads, exports, originals and reports, relative to the config; keep it out of git
    "shape": "html",        # html | typescript (rules 8)
    "token_prefix": "",     # `acme` gives --acme-color-text-primary and acme.color.text.primary
    # The seven choices issue #72 left open. The recommended value is the default; a project changes it in its config.
    "separator": ":",                                     # 1  <role><separator><name> in layer names
    "links": {"source": "prototype", "table": {}},        # 2  prototype | table; the table also fills what Figma lacks
    "alt": {"source": "annotation", "table": None},       # 3  annotation | table; the table file is the fallback
    "bands": {"phone_max": 599, "pad_max": 1023},         # 4  phone <= 599, pad 600-1023, pc >= 1024
    "click_cover": {"warn": 0.25, "error": 0.50},         # 5  share of the page one click area may cover
    "first_view_mb": {"warn": 2.0, "error": 4.0},         # 6  weight of the first view
    "framework": "react",                                 # 7  what `shape: typescript` assumes
    # Other thresholds of the rules.
    "widths": {"phone": 390, "pad": 820, "pc": 1440},     # capture widths (rules 6)
    "heights": {"phone": 844, "pad": 1180, "pc": 900},    # the viewport's height at each capture width
    "touch_min": 44,                                      # px, F3a and P8
    "body_text_min": 16,                                  # px, P9
    "img_scale": 2,                                       # a picture's real pixels >= its box x this (rules 2)
    "heavy_vectors": 2000,                                # a drawing over this many vector layers is exported whole
    "place_tolerance": 2,                                 # stage units an element may sit off its Figma box (rules 4)
    "fonts": {"families": None, "css": []},               # families the web can load (F10) and their stylesheet links
    "exceptions": [],                                     # [{rule, page, layer, reason}]: accepted findings
    "document": {
        "output": "deck",         # deck: every document page in one file | pages: one file per page
        "file": "index.html",     # the deck's file name
        "title": None,
        "lang": "ko",
        "keys": True,             # arrow keys, Page Up/Down, Home/End and a swipe step through the pages
        "zoom": True,             # wheel, Ctrl + wheel and pinch zoom into the stage; double click or Escape resets
        "single_file": False,     # pictures, fonts, CSS and script inside the one HTML file
        "single_edge": 1600,      # px: the long edge of a picture inside the single file
        "inline_svg_bytes": 40000,   # an SVG piece up to this size goes into the page as <svg>
        "track": {},              # {font family: em}: letter spacing added per family, where the browser sets it wider
    },
}

WIDTHS = ("phone", "pad", "pc")

# --- the role scheme (rules 2) --------------------------------------------------------------------------------------
ROLES = {
    "page": "main", "header": "header", "nav": "nav", "footer": "footer", "section": "section",
    "h1": "h1", "h2": "h2", "h3": "h3", "h4": "h4", "h5": "h5", "h6": "h6", "text": "p",
    "link": "a", "button": "button", "img": "img", "drawing": "svg", "video": "video",
    "list": "ul", "list-ordered": "ol", "item": "li", "table": "table",
    "field": "label", "field-area": "label", "slot": "div",
}
HEADINGS = ("h1", "h2", "h3", "h4", "h5", "h6")
INTERACTIVE = ("link", "button", "field", "field-area")
PICTURES = ("img", "drawing", "video")
TEXT_ROLES = HEADINGS + ("text",)
NAME = re.compile(r"[a-z0-9-]+")
NODE_ID = re.compile(r"I?\d+:\d+(;\d+:\d+)*")


def split_role(name, sep=":"):
    """A layer name -> (role, name, width, unknown prefix). `role` is None for a layer without a role; `width` is
    phone, pad or pc for a frame drawn for one width (`page:plan@phone`); an unknown prefix is returned as the fourth
    value with role None."""
    m = re.fullmatch(rf"([a-z][a-z0-9-]*){re.escape(sep)}(\S.*|)", name or "")
    if not m:
        return None, None, None, None
    role, rest = m.group(1), m.group(2).strip()
    if role not in ROLES:
        return None, rest, None, role
    width = None
    if role == "page":
        rest = re.sub(r"\s*\(derived\)$", "", rest)
        w = re.fullmatch(r"(.*)@(phone|pad|pc)", rest)
        if w:
            rest, width = w.group(1), w.group(2)
    return role, rest, width, None


def valid_name(name):
    return bool(name) and NAME.fullmatch(name) is not None


# --- config ---------------------------------------------------------------------------------------------------------
def _merge(base, over):
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _merge(base[k], v)
        else:
            base[k] = v
    return base


def load_config(path=None, **over):
    """The defaults, then the project's YAML, then keyword overrides. `out` and `work` become absolute paths
    (relative ones are read from the config's folder); `_base` is that folder."""
    cfg = copy.deepcopy(DEFAULTS)
    base = pathlib.Path.cwd()
    if path:
        import yaml
        p = pathlib.Path(path).resolve()
        if not p.exists():
            sys.exit(f"no config at {p}")
        _merge(cfg, yaml.safe_load(p.read_text(encoding="utf-8")) or {})
        base = p.parent
    _merge(cfg, over)
    cfg["_base"] = base
    for key in ("out", "work"):
        if cfg.get(key):
            cfg[key] = (base / str(cfg[key])).resolve()
    sep = cfg["separator"]
    if not isinstance(sep, str) or not sep or re.search(r"[a-z0-9\s@-]", sep):
        sys.exit(f"separator {sep!r}: one or more characters that are not a lowercase letter, digit, hyphen, @ or space")
    for i, pg in enumerate(cfg["pages"] or []):
        if pg.get("kind") not in ("document", "screen"):
            sys.exit(f"pages[{i}] ({pg.get('name') or pg.get('frame')}): kind must be document or screen (rules 4)")
    for e in cfg["exceptions"] or []:
        if not (e.get("rule") and e.get("reason")):
            sys.exit(f"exceptions: each entry needs `rule` and `reason` ({e})")
    return cfg


def folder(cfg, key, given=None):
    """The output (`out`) or working (`work`) folder: the command line's value, else the config's. Never inside the
    skill folder."""
    d = given or cfg.get(key)
    if not d:
        sys.exit(f"give --{key} <folder> (or `{key}:` in the config); nothing is written into the skill folder")
    d = pathlib.Path(d).resolve()
    if d == SKILL or SKILL in d.parents:
        sys.exit(f"{d} is inside the skill folder; name a folder in the project instead")
    return d


def page_of(cfg, frame_name, frame_id=None):
    """The config's page entry for a top-level frame, by the frame's name or node id."""
    for pg in cfg["pages"] or []:
        if pg.get("frame") in (frame_name, frame_id) and pg.get("frame"):
            return pg
    return None


def band(cfg, width):
    """phone, pad or pc for a viewport width in px (rules 6)."""
    b = cfg["bands"]
    return "phone" if width <= b["phone_max"] else "pad" if width <= b["pad_max"] else "pc"


# --- one finding ----------------------------------------------------------------------------------------------------
LV = {"error": "고칠 것", "warn": "확인", "info": "참고"}
ORDER = {"error": 0, "warn": 1, "info": 2}


def finding(level, rule, what, box=None, detail="", layer=None, node=None, do=""):
    """level: error (blocks), warn (listed) or info. box: [x, y, w, h] in the units of the picture's own frame or page.
    `do` says what the person changes; `what` and `do` are shown to people, so they are in plain Korean."""
    return {"level": level, "rule": rule, "what": what, "box": box, "detail": detail, "layer": layer, "node": node, "do": do}


def apply_exceptions(cfg, page, items):
    """A finding the project accepted (config `exceptions`: rule, optional page and layer, reason) stops blocking: it
    is listed as info with the reason. An exception without a layer covers the rule on the whole page."""
    out = []
    for it in items:
        hit = None
        for e in cfg["exceptions"] or []:
            if str(e["rule"]).upper() != str(it["rule"]).upper():
                continue
            if e.get("page") not in (None, "*", page):
                continue
            if e.get("layer") not in (None, "*", it.get("layer"), it.get("node")):
                continue
            hit = e
            break
        if hit and it["level"] in ("error", "warn"):
            it = dict(it, level="info", what=f"예외로 둠: {it['what']}", detail=f"이유: {hit['reason']}")
        out.append(it)
    return out


def counts(rows, head=()):
    every = [it for r in rows for it in r["items"]] + list(head)
    return {lv: sum(1 for it in every if it["level"] == lv) for lv in LV}


# --- the review page ------------------------------------------------------------------------------------------------
def run_dir(out, label):
    rd = out / f"{datetime.datetime.now():%y%m%d_%H%M}_{re.sub(r'[^0-9A-Za-z가-힣_-]+', '-', label).strip('-') or 'run'}"
    rd.mkdir(parents=True, exist_ok=True)
    return rd


def crop(image, box, dst, scale=1.0, margin=16):
    """The finding's place cut out of a picture (a frame screenshot, a page capture) with a red box around it.
    `box` is in the picture's own units divided by `scale` (frame units for a frame drawn at another size)."""
    from PIL import ImageDraw
    x, y, w, h = (v * scale for v in box)
    m = margin * max(scale, 1.0)
    left, top = max(0, int(x - m)), max(0, int(y - m))
    right, bottom = min(image.width, int(x + w + m) + 1), min(image.height, int(y + h + m) + 1)
    if right - left < 2 or bottom - top < 2:
        return None
    cut = image.crop((left, top, right, bottom)).convert("RGB")
    if cut.width > 1200 or cut.height > 1200:    # a finding the size of the page: a small picture is enough
        k = 1200 / max(cut.width, cut.height)
        cut = cut.resize((max(1, round(cut.width * k)), max(1, round(cut.height * k))))
    else:
        k = 1.0
    d = ImageDraw.Draw(cut)
    d.rectangle([(x - left) * k, (y - top) * k, (x + w - left) * k - 1, (y + h - top) * k - 1], outline=(220, 0, 0),
                width=max(2, round(3 * k)))
    cut.save(dst)
    return dst.name


CSS = ("body{font:15px/1.55 'Noto Sans KR','Malgun Gothic',sans-serif;max-width:1300px;margin:28px auto;padding:0 16px;"
       "color:#222}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px 10px;"
       "text-align:left;vertical-align:top}th{background:#f4f3ef}.ok{color:#0a6b2d}.error{color:#b00}.warn{color:#a35c00}"
       ".info{color:#555}.card{display:inline-block;width:390px;vertical-align:top;margin:8px;padding:8px;"
       "border:1px solid #ddd}.card img{max-width:100%;margin-top:6px;border:1px solid #eee}small{color:#555}"
       ".shots{display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap;margin:8px 0 24px}"
       ".shots figure{margin:0}.shots img{border:1px solid #ccc;max-height:520px}code{background:#f4f3ef;padding:0 3px}")


def write_review(rd, title, rows, head=(), extra_html="", crops_note=""):
    """review.html, summary.md and result.json in the run folder `rd`.
    rows: [{"label": str, "items": [finding, ...]}], one per frame, or per page and width; head: findings about the
    whole run. Errors come first in every list."""
    head = sorted(head, key=lambda it: ORDER[it["level"]])
    for r in rows:
        r["items"] = sorted(r["items"], key=lambda it: ORDER[it["level"]])

    def line(it):
        rule = f"{it['rule']} · " if it.get("rule") else ""
        return f"<div class={it['level']}>{LV[it['level']]} · {rule}{html.escape(it['what'])}</div>"

    def cell(items):
        shown = [it for it in items if it["level"] != "info"]
        return "<td>" + "".join(line(it) for it in shown) + "</td>" if shown else "<td class=ok>통과</td>"

    trs = "".join(f"<tr><td>{html.escape(r['label'])}</td>{cell(r['items'])}</tr>" for r in rows)
    cards = ""
    for r in rows:
        for it in r["items"]:
            if it["level"] == "info":
                continue
            img = f"<img src='{html.escape(it['crop'])}' alt=''>" if it.get("crop") else ""
            layer = f" · 레이어 <code>{html.escape(it['layer'])}</code>" if it.get("layer") else ""
            do = f"<br>{html.escape(it['do'])}" if it.get("do") else ""
            det = f"<br><small>{html.escape(it['detail'])}</small>" if it.get("detail") else ""
            cards += (f"<div class=card><b>{html.escape(r['label'])}</b>{layer}<br><span class={it['level']}>"
                      f"{LV[it['level']]} · {html.escape(it.get('rule') or '')}</span> {html.escape(it['what'])}{do}{det}{img}</div>")
    infos = [(r["label"], it) for r in rows for it in r["items"] if it["level"] == "info"]
    heads = "".join(f"<li class={it['level']}>{LV[it['level']]} · {html.escape(it['what'])}"
                    f"{(': ' + html.escape(it['detail'])) if it.get('detail') else ''}</li>" for it in head)
    heads += "".join(f"<li class=info>{LV['info']} · {html.escape(label)}: {html.escape(it['what'])}"
                     f"{(' (' + html.escape(it['detail']) + ')') if it.get('detail') else ''}</li>" for label, it in infos)
    n = counts(rows, head)
    ok = sum(1 for r in rows if not any(it["level"] in ("error", "warn") for it in r["items"]))
    (rd / "review.html").write_text(
        f"<!doctype html><html lang=ko><meta charset=utf-8><title>{html.escape(title)}</title><style>{CSS}</style>"
        f"<h1>{html.escape(title)}</h1><p>{len(rows)}곳 중 통과 {ok} · 고칠 것 {n['error']}건 · 확인 {n['warn']}건</p>"
        f"<ul>{heads}</ul><table><tr><th>어디</th><th>결과</th></tr>{trs}</table>{extra_html}"
        f"<h2>문제 위치{crops_note}</h2>{cards or '<p class=ok>없음</p>'}</html>", encoding="utf-8")
    (rd / "result.json").write_text(json.dumps({"title": title, "counts": n, "head": list(head), "rows": rows},
                                               ensure_ascii=False, indent=1), encoding="utf-8")
    summary = [f"# {title}", "", f"- {len(rows)}곳 중 통과 {ok}, 고칠 것 {n['error']}건, 확인 {n['warn']}건"]
    summary += [f"- {LV[it['level']]}: {it['what']}" for it in head]
    for r in rows:
        for it in r["items"]:
            if it["level"] != "info":
                summary.append(f"- {r['label']} · {LV[it['level']]} · {it.get('rule') or ''} {it['what']}")
    (rd / "summary.md").write_text("\n".join(summary) + "\n", encoding="utf-8")
    print("\n".join(summary))
    print(f"review: {rd / 'review.html'}")
    return n


# --- figma-map.json (rules 8; the format is ../references/figma-map.schema.json) -------------------------------------
def validate_map(data):
    """Raises ValueError with the first places that break the schema."""
    import jsonschema
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    errs = sorted(jsonschema.Draft202012Validator(schema).iter_errors(data), key=lambda e: list(e.absolute_path))
    if errs:
        raise ValueError("figma-map.json does not follow the schema: " + "; ".join(
            f"{'/'.join(str(p) for p in e.absolute_path) or '(top)'}: {e.message}" for e in errs[:5]))
    return data


def read_map(path):
    p = pathlib.Path(path)
    return validate_map(json.loads(p.read_text(encoding="utf-8"))) if p.exists() else None


def write_map(path, cfg, pages, drop=()):
    """Write `figma-map.json`, keeping the entries of pages this run did not build. `pages` are whole page entries;
    the file lists pages in the config's order, others after them by name. `drop` names pages whose old entry must
    go (a frame that is refused now)."""
    path = pathlib.Path(path)
    old = read_map(path) or {"pages": []}
    by_name = {p["name"]: p for p in old["pages"] if p["name"] not in drop}
    by_name.update({p["name"]: p for p in pages})
    order = [pg.get("name") for pg in cfg["pages"] or []]
    names = [n for n in order if n in by_name] + sorted(n for n in by_name if n not in order)
    # the file and the page come from the config; the map's other figma keys (frameName, and HTML to Figma's flows
    # and layout: its references/formats.md, "The prototype") are the project's own and stay
    kept = {k: v for k, v in (old.get("figma") or {}).items() if k not in ("fileKey", "page")}
    data = {"version": 1,
            "figma": {"fileKey": str(cfg["figma"].get("file_key") or ""), "page": str(cfg["figma"].get("page") or ""), **kept},
            "widths": {w: int(cfg["widths"][w]) for w in WIDTHS},
            "pages": [by_name[n] for n in names]}
    validate_map(data)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    return data
