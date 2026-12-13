"""Preflight: the Figma side checked against rules F1-F11 before anything is converted (rules.md sections 2, 3, 5).

It works on a saved read: `figma_js` writes the JS that reads one Figma page (run with use_figma, return saved as
JSON); `preflight` applies the rules to that file and writes the review page, with a cropped picture per finding when a
picture of the frame was saved too (`shot_js`, or a PNG exported by hand). Nothing here talks to Figma, so every rule
is testable on saved files.

`evaluate` is the one place the rules are applied; the converter calls it too and refuses a frame with an error.
"""
import base64
import collections
import io
import json
import math
import pathlib
import re
import sys

sys.dont_write_bytecode = True

import fth_common as C  # noqa: E402

COLLAPSE = 300        # a subtree over this many layers with no text in it is read as one layer (a drawing nobody named)
MAX_LAYERS = 6000     # layers read per frame; a frame over it is reported, not cut silently
READ_BUDGET = 56000   # bytes one part of the read returns: use_figma fails above about 64,000 (measured 2026-12-10)
OUTLINE_PATHS = 3     # F7: a single wide vector layer with this many paths or more looks like text turned into outlines
CLICKS = ("ON_CLICK", "ON_PRESS", "MOUSE_DOWN", "MOUSE_UP")
POINTER = CLICKS + ("ON_HOVER", "MOUSE_ENTER", "MOUSE_LEAVE")
CONTAINERS = ("FRAME", "COMPONENT", "INSTANCE")
VECTORS = ("VECTOR", "BOOLEAN_OPERATION", "LINE", "ELLIPSE", "POLYGON", "STAR")
TEXTY = re.compile(r"^(title|heading|headline|subtitle|h[1-6]|text|caption|label|body|copy)(-|$)")


def file_slug(s):
    return re.sub(r"[^0-9A-Za-z가-힣_-]+", "-", str(s)).strip("-") or "x"


# --- the scripts that run in Figma ----------------------------------------------------------------------------------
def render_js(name, values):
    """A script of js/ with the project's values in it, without its comment lines: the agent passes the text to
    use_figma as it is, so every line it need not carry is left out."""
    text = (C.JS / name).read_text(encoding="utf-8").replace("const C = __CFG__;", f"const C = {json.dumps(values, ensure_ascii=False)};")
    lines = [ln for ln in text.split("\n") if not ln.lstrip().startswith("//")]
    return f"// {name}, written by figma_to_html.py: run as it is with use_figma\n" + "\n".join(lines)


def figma_js(cfg, work, page=None, start=0, only=None, hashes=False, budget=READ_BUDGET):
    """work/read_<page>.js: the read of one Figma page. Returns (the JS file, where its return is to be saved).
    start: the layer a later part goes on from (what the part before named as `next`); its files are
    read_<page>.from<start>.js and .json, which `load_read` joins to the first part. only: frame names or node ids to
    read instead of the page's own pick (a `(derived)` copy too). hashes: a hash and a layer count per top-level
    layer of the page, which walks every layer."""
    page = page or cfg["figma"].get("page")
    if not page:
        sys.exit("name the Figma page (the config's figma.page, or --page)")
    values = {"page": page, "sep": cfg["separator"], "frames": [pg["frame"] for pg in cfg["pages"] if pg.get("frame")],
              "collapse": COLLAPSE, "heavy": int(cfg["heavy_vectors"]), "maxLayers": MAX_LAYERS,
              "from": int(start or 0), "budget": int(budget), "only": list(only or []), "hashes": bool(hashes)}
    work.mkdir(parents=True, exist_ok=True)
    f = work / (f"read_{file_slug(page)}" + (f".from{int(start)}" if start else "") + ".js")
    f.write_text(render_js("read_page.js", values), encoding="utf-8", newline="\n")
    return f, f.with_suffix(".json")


def shot_js(work, read, long_edge=1600):
    """work/shots/shot_<frame id>.js per frame of the read: the frame as a JPG no longer than `long_edge` px."""
    d = work / "shots"
    d.mkdir(parents=True, exist_ok=True)
    out = []
    for F in read["frames"]:
        scale = min(1.0, round(long_edge / max(F["w"], F["h"]), 3))
        f = d / f"shot_{F['id'].replace(':', '-').replace(';', '_')}.js"
        f.write_text(render_js("shot_frame.js", {"id": F["id"], "format": "JPG", "scale": scale}), encoding="utf-8", newline="\n")
        out.append((f, f.with_suffix(".json")))
    return out


def svg_js(work, node):
    d = work / "heavy"
    d.mkdir(parents=True, exist_ok=True)
    f = d / f"svg_{node.replace(':', '-').replace(';', '_')}.js"
    f.write_text(render_js("export_svg.js", {"id": node}), encoding="utf-8", newline="\n")
    return f, f.with_suffix(".json")


def unwrap(raw, test):
    """A saved tool answer -> the object it holds. The answer may be the object itself, `{"result": {...}}`, or the
    list of parts a tool result is saved as (`[{"type": "text", "text": "<json>"}]`)."""
    d = json.loads(raw) if isinstance(raw, str) else raw
    if isinstance(d, list):
        for part in d:
            try:
                inner = json.loads(part.get("text", "")) if isinstance(part, dict) else None
            except json.JSONDecodeError:
                continue
            if isinstance(inner, dict) and (test(inner) or test(inner.get("result") or {})):
                d = inner
                break
    if isinstance(d, dict) and not test(d) and isinstance(d.get("result"), dict):
        d = d["result"]
    return d if isinstance(d, dict) else {}


def _u16(text):
    """A string as JavaScript counts and reads it: UTF-16 units."""
    b = text.encode("utf-16-le", "surrogatepass")
    return [b[i] | b[i + 1] << 8 for i in range(0, len(b), 2)]


def canon(v):
    """One spelling of a value for the checksum, the same as `canon` in js/read_page.js: numbers as whole hundredths,
    keys sorted, a string with its length in UTF-16 units."""
    if v is None:
        return "n"
    if isinstance(v, bool):
        return "t" if v else "f"
    if isinstance(v, (int, float)):
        return "d" + str(math.floor(v * 100 + 0.5))
    if isinstance(v, str):
        return f"s{len(_u16(v))}:{v}"
    if isinstance(v, list):
        return "[" + ",".join(canon(x) for x in v) + "]"
    return "{" + ",".join(f"{k}={canon(v[k])}" for k in sorted(v)) + "}"


def checksum(part):
    """What read_page.js wrote as the part's `sum`: FNV-1a over the part's spelling, without `sum` itself."""
    x = 0x811C9DC5
    for c in _u16(canon({k: v for k, v in part.items() if k != "sum"})):
        x = ((x ^ c) * 0x01000193) & 0xFFFFFFFF
    digits, out = "0123456789abcdefghijklmnopqrstuvwxyz", ""
    while x:
        x, r = divmod(x, 36)
        out = digits[r] + out
    return out or "0"


def _load_part(path):
    d = unwrap(pathlib.Path(path).read_text(encoding="utf-8"), lambda x: "frames" in x or "error" in x)
    if d.get("error"):
        sys.exit(f"{path}: the read answered with an error: {d['error']}" + (f" (pages: {', '.join(d['pages'])})" if d.get("pages") else ""))
    if "frames" not in d:
        sys.exit(f"{path}: not a preflight read (no `frames`); save what read_<page>.js returned, as it is")
    if d.get("sum") and checksum(d) != d["sum"]:
        sys.exit(f"{path}: this is not what Figma returned (its checksum does not match): something was changed, cut "
                 "or left out while it was saved. Save the return of the read script again, as it is")
    return d


def load_read(path):
    """A saved read, whole: the named file is the first part, and the parts after it (read_<page>.from<N>.json beside
    it, as `figma-js --from N` names them) are joined to it. Stops when a part is missing or is of another read."""
    path = pathlib.Path(path)
    d = _load_part(path)
    part = d.get("part") or {}
    if part.get("from"):
        sys.exit(f"{path}: this is a later part of a read (from layer {part['from']}); name the first part")
    frames = {F["id"]: F for F in d["frames"]}
    while part.get("next") is not None:
        more_at = path.with_name(f"{path.stem}.from{part['next']}{path.suffix}")
        if not more_at.exists():
            sys.exit(f"{path}: the read stopped at layer {part['next']} of {part.get('total')}, because use_figma returns "
                     f"only so much at once. Run `figma-js --from {part['next']}`, run the script it writes with "
                     f"use_figma, and save its return as {more_at}")
        more = _load_part(more_at)
        mp = more.get("part") or {}
        if mp.get("from") != part["next"] or mp.get("total") != part.get("total"):
            sys.exit(f"{more_at}: not the next part of {path.name} (it starts at layer {mp.get('from')} of "
                     f"{mp.get('total')}; expected {part['next']} of {part.get('total')}). The Figma page changed "
                     "between the parts, or the file is of an older read: read every part again")
        for F in more["frames"]:
            if F["id"] not in frames:
                sys.exit(f"{more_at}: holds layers of a frame ({F['id']}) the first part does not have: read every part again")
            frames[F["id"]].setdefault("layers", []).extend(F.get("layers") or [])
        part = mp
    return d


def load_shots(folder, read):
    """{frame id: (picture, px per frame unit)} from a folder of saved shots: the JSON a shot_<id>.js returned, or a
    picture file named shot_<id>.png/.jpg or <frame name>.png (exported from Figma by hand)."""
    from PIL import Image
    out = {}
    if not folder:
        return out
    folder = pathlib.Path(folder)
    by_id = {F["id"]: F for F in read["frames"]}
    for f in sorted(folder.glob("*.json")):
        try:
            d = unwrap(f.read_text(encoding="utf-8"), lambda x: "b64" in x)
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue
        if d.get("b64") and d.get("shot") in by_id:
            im = Image.open(io.BytesIO(base64.b64decode(d["b64"])))
            im.load()
            out[d["shot"]] = (im, im.width / by_id[d["shot"]]["w"])
    for F in read["frames"]:
        if F["id"] in out:
            continue
        stems = (f"shot_{F['id'].replace(':', '-').replace(';', '_')}", file_slug(F["name"]), F["name"])
        for stem in stems:
            hit = next((folder / f"{stem}{ext}" for ext in (".png", ".jpg", ".jpeg", ".webp") if (folder / f"{stem}{ext}").exists()), None)
            if hit:
                im = Image.open(hit)
                im.load()
                out[F["id"]] = (im, im.width / F["w"])
                break
    return out


# --- reading a frame ------------------------------------------------------------------------------------------------
class Frame:
    """One top-level frame of the read, with its layers indexed."""

    def __init__(self, F, sep):
        self.F, self.sep = F, sep
        self.layers = F.get("layers") or []
        self.by = {lay["id"]: lay for lay in self.layers}
        self.kids = collections.defaultdict(list)
        for lay in self.layers:
            self.kids[lay.get("p")].append(lay)

    def role(self, lay):
        """(role, name, unknown prefix). An instance without a role of its own takes its main component's."""
        role, name, _, unknown = C.split_role(lay.get("name"), self.sep)
        if role is None and unknown is None and lay.get("main"):
            role, name, _, unknown = C.split_role(lay["main"], self.sep)
        return role, name, unknown

    def up(self, lay):
        p = self.by.get(lay.get("p"))
        while p:
            yield p
            p = self.by.get(p.get("p"))

    def down(self, lay):
        st = list(reversed(self.kids.get(lay["id"], [])))
        while st:
            x = st.pop()
            yield x
            st.extend(reversed(self.kids.get(x["id"], [])))

    def inside(self, lay, roles):
        return next((a for a in self.up(lay) if self.role(a)[0] in roles), None)

    def shown(self, lay):
        return lay.get("vis") is not False and not lay.get("hid")

    def own_paint(self, lay):
        for key in ("fills", "strokes"):
            p = lay.get(key)
            if p == "mixed" or (isinstance(p, list) and any(x.get("a", 1) > 0.01 for x in p)):
                if lay["type"] != "TEXT" or (lay.get("text") or {}).get("n"):
                    return True
        return bool(lay.get("sub") and lay["sub"].get("n", 0) > 1)

    def paints(self, lay):
        """Something of the layer shows: its own fill or stroke, or a shown layer inside it."""
        if not self.shown(lay) or lay.get("op", 1) <= 0.01:
            return False
        return self.own_paint(lay) or any(self.paints(k) for k in self.kids.get(lay["id"], []))

    def share(self, lay):
        """The part of the frame the layer's box covers, 0..1 (the box cut at the frame's edges)."""
        b = lay.get("box")
        if not b:
            return 0.0
        w = max(0.0, min(b[0] + b[2], self.F["w"]) - max(b[0], 0.0))
        h = max(0.0, min(b[1] + b[3], self.F["h"]) - max(b[1], 0.0))
        return w * h / max(1.0, self.F["w"] * self.F["h"])


def clicks(lay, kinds=CLICKS):
    return [r for r in lay.get("react") or [] if r.get("on") in kinds]


def link_target(lay, name, cfg):
    """Where a link goes, read and never guessed: ('url', address), ('node', Figma node id), or None.
    By default from the prototype (Navigate to, Open link); the config's `links.table` {name: address} fills what the
    prototype lacks, and is the only source with `links.source: table`."""
    table = (cfg["links"].get("table") or {})
    if cfg["links"].get("source") != "table":
        for r in clicks(lay):
            for a in r.get("do") or []:
                if a.get("type") == "URL" and a.get("url"):
                    return "url", a["url"]
                if a.get("type") == "NODE" and a.get("to") and a.get("nav") in (None, "NAVIGATE", "SCROLL_TO"):
                    return "node", a["to"]
    if name in table:
        return "url", str(table[name])
    return None


def find_node(read, node):
    """(top-level frame entry, layer or None) for a node id anywhere in the read; (None, None) when it is not there.
    A frame that was not read in full is found in `tops`."""
    for F in read["frames"]:
        if F["id"] == node:
            return F, None
        for lay in F.get("layers") or []:
            if lay["id"] == node:
                return F, lay
    top = next((t for t in read.get("tops") or [] if t["id"] == node), None)
    return top, None


def alt_table(cfg):
    """The config's `alt.table`: a mapping in the config, or a YAML, JSON or CSV file (name, description) beside it."""
    t = cfg["alt"].get("table")
    if not t:
        return {}
    if isinstance(t, dict):
        return {str(k): "" if v is None else str(v) for k, v in t.items()}
    p = (cfg["_base"] / str(t)).resolve()
    if not p.exists():
        sys.exit(f"alt.table: no file at {p}")
    if p.suffix.lower() == ".csv":
        import csv
        with p.open(encoding="utf-8-sig", newline="") as fh:
            return {row[0].strip(): row[1].strip() for row in csv.reader(fh) if len(row) >= 2 and row[0].strip() != "name"}
    import yaml
    return {str(k): "" if v is None else str(v) for k, v in (yaml.safe_load(p.read_text(encoding="utf-8")) or {}).items()}


def alt_text(lay, name, cfg, table):
    """A picture's description: a string, "" for a decorative picture, None when nothing was written (F6)."""
    def clean(t):
        t = re.sub(r"^\s*alt\s*[:=]\s*", "", str(t).strip(), flags=re.I)
        return "" if t.lower() == "decorative" else t
    notes = [n for n in lay.get("notes") or [] if str(n).strip()]
    first = ("table", "annotation") if cfg["alt"].get("source") == "table" else ("annotation", "table")
    for src in first:
        if src == "annotation" and notes:
            return clean(notes[0])
        if src == "table" and name in table:
            return clean(table[name])
    return None


def propose_kind(F):
    """rules 4: a paper or slide size without auto layout is a document; a 360-1920 px wide frame with auto layout at
    its top level is a screen; anything else is a question."""
    w, h = F["w"], F["h"]
    ratio = max(w, h) / max(1.0, min(w, h))
    auto = F.get("lm") not in (None, "NONE")
    if not auto and any(abs(ratio - r) / r < 0.012 for r in (2 ** 0.5, 16 / 9, 4 / 3)):
        return "document"
    if auto and 360 <= w <= 1920:
        return "screen"
    return None


def page_info(F, cfg):
    """What the frame is: {name, kind, width, listed, proposed}. The config's entry wins over the frame's own name."""
    role, name, width, _ = C.split_role(F["name"], cfg["separator"])
    pg = C.page_of(cfg, F["name"], F["id"])
    info = {"name": name if role == "page" else None, "kind": None, "width": width or "pc", "listed": bool(pg),
            "named": role == "page", "proposed": None}
    if not pg and role == "page":   # a frame drawn for one width takes the kind of its page (rules 6)
        of_page = next((p for p in cfg["pages"] or [] if p.get("name") == name), None)
        if of_page and (width or not of_page.get("frame")):
            info["kind"] = of_page["kind"]
            return info
    if pg:
        info["name"] = pg.get("name") or info["name"]
        info["kind"] = pg["kind"]
    else:
        info["proposed"] = propose_kind(F)
    return info


# --- the rules ------------------------------------------------------------------------------------------------------
def glyph_run(fr, lay):
    """F7: a group that is a row of small vector shapes of one height, the look of text turned into outlines."""
    kids = fr.kids.get(lay["id"], [])
    if lay["type"] not in ("GROUP", "FRAME", "BOOLEAN_OPERATION") or len(kids) < 4 or not lay.get("box"):
        return False
    if any(k["type"] not in VECTORS or not k.get("box") for k in kids):
        return False
    w, h = lay["box"][2], lay["box"][3]
    if h <= 0 or h > 160 or w / h < 2.5:
        return False
    return all(k["box"][3] <= h * 1.05 and k["box"][2] <= h * 1.6 for k in kids)


def check_frame(F, read, cfg, info, table=None):
    """The findings of one frame. `info` is page_info(F, cfg); the kind decides F8 and F9."""
    f = C.finding
    sep = cfg["separator"]
    fr = Frame(F, sep)
    table = alt_table(cfg) if table is None else table
    kind = info["kind"] or info["proposed"]
    out = []
    warn_a, err_a = float(cfg["click_cover"]["warn"]), float(cfg["click_cover"]["error"])

    # the frame itself
    role, pname, _, unknown = C.split_role(F["name"], sep)
    if not info["listed"] and role != "page":
        out.append(f("warn", "F1", f"프레임 이름이 page{sep}<이름> 꼴이 아니고 설정에도 없어서 변환하지 않습니다.", layer=F["name"],
                     do=f"프레임 이름을 page{sep}<영문 소문자 이름>으로 바꾸거나, 설정 파일의 pages에 이 프레임을 적어 주세요."))
    if role == "page" and not C.valid_name(pname):
        out.append(f("error", "F1", f"페이지 이름 “{pname}”에 쓸 수 없는 글자가 있습니다.", layer=F["name"],
                     do="영문 소문자, 숫자, 하이픈만 써 주세요."))
    if not info["name"]:
        out.append(f("error", "F1", "이 프레임의 페이지 이름을 알 수 없습니다.", layer=F["name"],
                     do=f"프레임 이름을 page{sep}<이름>으로 바꾸거나, 설정 파일의 pages에 name을 적어 주세요."))
    if F.get("truncated"):
        out.append(f("warn", "F1", f"레이어가 {MAX_LAYERS}개를 넘어 일부만 읽었습니다.", layer=F["name"],
                     do=f"선이 많은 도면 묶음에 drawing{sep}<이름>을 붙이면 하나로 읽습니다."))
    if clicks(F, POINTER):
        out.append(f("error", "F3", "프레임 전체에 프로토타입 연결이 걸려 있어, 어디를 눌러도 이동합니다.", [0, 0, F["w"], F["h"]],
                     layer=F["name"], node=F["id"], do="프레임의 연결을 지우고, 눌리는 레이어에만 연결해 주세요."))
    if any(isinstance(p, dict) and p.get("t") == "IMAGE" for p in (F.get("fills") or []) if isinstance(F.get("fills"), list)):
        out.append(f("error", "F5", "프레임 배경에 그림이 채워져 있어 파일 이름을 정할 수 없습니다.", [0, 0, F["w"], F["h"]], layer=F["name"],
                     node=F["id"], do=f"그림을 별도 레이어로 옮기고 img{sep}<파일 이름>으로 이름 붙여 주세요."))

    seen, h1s, levels, tops_seen = {}, [], [], collections.Counter()
    fonts = collections.Counter()
    loose = collections.defaultdict(list)       # F8 / F9: many layers, one finding each
    for lay in fr.layers:
        role, name, unknown = fr.role(lay)
        box, lname = lay.get("box"), lay.get("name")
        shown = fr.shown(lay)
        in_slot = fr.inside(lay, ("slot",))
        if in_slot:
            continue   # a slot is filled in code: what the designer put inside is a placeholder, not converted
        if lay["type"] == "TEXT":
            for fam in (lay.get("text") or {}).get("fonts") or []:
                fonts[fam] += 1

        # F1: the naming scheme
        if unknown:
            out.append(f("error", "F1", f"모르는 역할 앞말 “{unknown}{sep}”입니다.", box, layer=lname, node=lay["id"],
                         do="규칙에 있는 앞말(link, button, img, h1 …)로 바꾸거나, 역할이 없으면 쌍점 없는 이름으로 바꿔 주세요."))
        if role and not shown:
            out.append(f("warn", "F11", "역할이 있는 레이어가 숨겨져 있어 변환되지 않습니다.", box, layer=lname, node=lay["id"],
                         do="코드에 나와야 하면 보이게 하고, 아니면 지워 주세요."))
            continue
        if role and role != "page":
            if not C.valid_name(name):
                out.append(f("error", "F1", f"이름 “{name}”에 쓸 수 없는 글자가 있습니다.", box, layer=lname, node=lay["id"],
                             do="쌍점 뒤 이름은 영문 소문자, 숫자, 하이픈만 써 주세요."))
            elif name in seen and not (role == "img" and seen[name][0] == "img"):
                out.append(f("error", "F1", f"이름 “{name}”이 이 프레임에서 두 번 쓰였습니다.", box, layer=lname, node=lay["id"],
                             detail=f"먼저 쓰인 레이어: {seen[name][1]}", do="프레임 안에서 겹치지 않게 이름을 바꿔 주세요."))
            else:
                seen.setdefault(name, (role, lname))
        if role == "page":
            out.append(f("error", "F1", f"page{sep} 앞말은 맨 위 프레임에만 씁니다.", box, layer=lname, node=lay["id"],
                         do=f"안쪽 묶음이면 section{sep}<이름>을 써 주세요."))
        if role in ("header", "footer") and lay.get("p") == F["id"]:
            tops_seen[role] += 1
            if tops_seen[role] == 2:
                out.append(f("error", "F1", f"{role}{sep}가 한 페이지에 두 개 있습니다.", box, layer=lname, node=lay["id"],
                             do="하나만 남겨 주세요."))
        if role == "nav" and not any(fr.role(k)[0] == "link" for k in fr.down(lay)):
            out.append(f("warn", "F1", "메뉴(nav) 안에 link 레이어가 없습니다.", box, layer=lname, node=lay["id"],
                         do=f"메뉴 항목에 link{sep}<이름>을 붙여 주세요."))
        if role == "section" and not any(fr.role(k)[0] in C.HEADINGS for k in fr.down(lay)):
            out.append(f("error", "F1", "구역(section) 안에 제목(h1~h6)이 없습니다.", box, layer=lname, node=lay["id"],
                         do=f"구역의 제목 글자 레이어에 h2{sep}<이름>을 붙여 주세요. 제목이 없는 묶음이면 section 앞말을 지워 주세요."))
        if role in C.TEXT_ROLES:
            if lay["type"] != "TEXT":
                outlined = lay["type"] in VECTORS or glyph_run(fr, lay)
                out.append(f("error", "F1", f"{role}{sep}는 글자 레이어에만 붙입니다.", box, layer=lname, node=lay["id"],
                             detail=f"지금 종류: {lay['type']}" + (" · 글자를 윤곽선으로 바꾼 것으로 보임 (F7)" if outlined else ""),
                             do="글자를 윤곽선으로 바꾼 것이면 글자 레이어로 되돌려 주세요." if outlined
                             else "묶음이 아니라 글자 레이어 자체에 이름을 붙여 주세요."))
            if role in C.HEADINGS:
                lv = int(role[1])
                if lv == 1:
                    h1s.append(lay)
                if levels and lv > levels[-1] + 1:
                    out.append(f("warn", "F1", f"제목 단계가 h{levels[-1]} 다음에 h{lv}로 건너뜁니다.", box, layer=lname, node=lay["id"],
                                 do="단계를 하나씩 내려가게 바꿔 주세요."))
                levels.append(lv)
        if role in ("link", "button") and fr.inside(lay, ("link", "button")):
            out.append(f("error", "F1", "누르는 레이어 안에 또 누르는 레이어가 있습니다.", box, layer=lname, node=lay["id"],
                         detail=f"바깥 레이어: {fr.inside(lay, ('link', 'button'))['name']}", do="둘을 나란히 두거나 하나의 역할을 지워 주세요."))
        if role == "button":
            texted = lay["type"] == "TEXT" or any(k["type"] == "TEXT" and fr.shown(k) for k in fr.down(lay))
            if not texted and alt_text(lay, name, cfg, table) in (None, ""):
                # A picture merged into the button (F5 below) comes from a page sent by HTML to Figma: fixed there too.
                merged = any(isinstance(k.get("fills"), list) and any(p.get("t") == "IMAGE" for p in k["fills"])
                             and fr.role(k)[0] not in ("img", "video") for k in [lay] + list(fr.down(lay)))
                out.append(f("error", "F1", "그림만 있는 버튼인데 설명이 없습니다.", box, layer=lname, node=lay["id"],
                             do="Figma 레이어를 고치지 말고 원본 페이지(HTML)에서 버튼에 무엇을 하는 버튼인지 보이는 글자를 넣고 "
                                "HTML to Figma로 다시 보내 주세요. 원본 페이지 없이 Figma에서 직접 그린 화면이면 버튼의 주석(annotation)에 "
                                "써 주세요." if merged else "버튼의 주석(annotation)에 무엇을 하는 버튼인지 써 주세요."))
        if role in ("list", "list-ordered") and not any(fr.role(k)[0] == "item" for k in fr.down(lay)):
            out.append(f("error", "F1", "목록 안에 item 레이어가 없습니다.", box, layer=lname, node=lay["id"],
                         do=f"목록의 각 줄에 item{sep}<이름>을 붙여 주세요."))
        if role == "item" and not fr.inside(lay, ("list", "list-ordered")):
            out.append(f("error", "F1", "item이 목록(list) 밖에 있습니다.", box, layer=lname, node=lay["id"],
                         do=f"묶음에 list{sep}<이름>을 붙여 주세요."))
        if role == "table":
            rows = [k for k in fr.kids.get(lay["id"], []) if fr.shown(k)]
            if rows and all(k["type"] == "TEXT" for k in rows):     # a flat grid: rows are the text layers on one line
                by_y = collections.Counter(round(k["box"][1] / 4) for k in rows if k.get("box"))
                cells = sorted(by_y.values())
            else:
                cells = sorted(len([c for c in fr.kids.get(k["id"], []) if fr.shown(c)]) for k in rows)
            if not cells or cells[0] != cells[-1]:
                out.append(f("error", "F1", "표의 줄마다 칸 수가 다릅니다.", box, layer=lname, node=lay["id"],
                             detail=f"줄별 칸 수: {cells}", do="줄마다 칸 수를 같게 맞춰 주세요."))
        if role in ("field", "field-area") and not any(k["type"] == "TEXT" and fr.shown(k) for k in fr.down(lay)):
            out.append(f("error", "F1", "입력 칸에 보이는 이름표 글자가 없습니다.", box, layer=lname, node=lay["id"],
                         do="입력 칸 안이나 위에 이름표 글자를 넣어 주세요."))
        if role == "slot":
            out.append(f("info", "F1", f"{lname}: 코드에서 채우는 자리입니다."))

        # F2, F3: click areas
        active = role in C.INTERACTIVE or bool(clicks(lay, POINTER))
        if active:
            if not role or role not in C.INTERACTIVE:
                out.append(f("warn", "F1", "프로토타입 연결은 있는데 역할 이름이 없어 눌리지 않는 상자로 변환됩니다.", box, layer=lname, node=lay["id"],
                             do=f"눌려야 하면 link{sep}<이름>이나 button{sep}<이름>으로 이름 붙여 주세요."))
            if not fr.paints(lay):
                out.append(f("error", "F2", "보이지 않는 레이어가 누르는 범위로 쓰이고 있습니다.", box, layer=lname, node=lay["id"],
                             do="투명한 덮개를 지우고, 눈에 보이는 레이어 자체에 역할과 연결을 주세요."))
            share = fr.share(lay)
            if share > err_a:
                out.append(f("error", "F3", f"누르는 범위가 프레임의 {share:.0%}를 덮습니다.", box, layer=lname, node=lay["id"],
                             detail=f"한도 {err_a:.0%}", do="눌리는 범위를 보이는 버튼이나 글자 크기로 줄여 주세요."))
            elif share > warn_a:
                out.append(f("warn", "F3", f"누르는 범위가 프레임의 {share:.0%}를 덮습니다.", box, layer=lname, node=lay["id"],
                             detail=f"{warn_a:.0%}를 넘으면 확인, {err_a:.0%}를 넘으면 오류", do="의도한 크기인지 확인해 주세요."))
            if info["width"] == "phone" and box and min(box[2], box[3]) < cfg["touch_min"]:
                out.append(f("warn", "F3a", f"휴대폰용 프레임에서 누르는 대상이 {box[2]:g} × {box[3]:g}px입니다.", box, layer=lname, node=lay["id"],
                             do=f"가로세로 {cfg['touch_min']}px 이상으로 키워 주세요."))
        # F4: where a link goes
        if role == "link":
            t = link_target(lay, name, cfg)
            if not t:
                out.append(f("error", "F4", "링크가 어디로 가는지 정해져 있지 않습니다.", box, layer=lname, node=lay["id"],
                             do="프로토타입에서 이 레이어를 갈 프레임에 연결하거나(Navigate to), 주소 열기(Open link)를 넣어 주세요."))
            elif t[0] == "node" and find_node(read, t[1])[0] is None:
                out.append(f("error", "F4", "링크가 가리키는 프레임을 이 페이지에서 찾을 수 없습니다.", box, layer=lname, node=lay["id"],
                             detail=f"대상 {t[1]}", do="연결 대상을 다시 지정해 주세요."))

        # F5, F6: pictures
        has_img = isinstance(lay.get("fills"), list) and any(p.get("t") == "IMAGE" for p in lay["fills"])
        clickable = lay if role in ("button", "link") else fr.inside(lay, ("button", "link"))
        if has_img and role not in ("img", "video") and not fr.inside(lay, ("img", "video", "drawing")) and clickable:
            # A picture merged into a button or link: the usual way there is a page sent by HTML to Figma, where the
            # picture lost its own element. Renaming the Figma layer would be lost at the next upload; the page is fixed.
            out.append(f("error", "F5", "그림이 버튼이나 링크에 합쳐져 있어 그림 파일 이름을 정할 수 없습니다.", box, layer=lname,
                         node=lay["id"], detail=f"버튼이나 링크 레이어: {clickable['name']}",
                         do=f"Figma 레이어를 고치지 말고 원본 페이지(HTML)를 고쳐 주세요. 버튼 안의 그림을 따로 된 그림(<img>)으로 두고 "
                            f"설명(alt)을 붙인 다음, 연결 표(figma-map.json)에 img{sep}<파일 이름>으로 넣고 HTML to Figma로 다시 보내 주세요. "
                            f"원본 페이지 없이 Figma에서 직접 그린 화면이면, 그림을 버튼 안의 따로 된 레이어로 빼고 img{sep}<파일 이름>으로 이름 붙여 주세요."))
        elif has_img and role not in ("img", "video") and not fr.inside(lay, ("img", "video", "drawing")):
            out.append(f("error", "F5", "그림 레이어에 이름이 없어 파일 이름을 정할 수 없습니다.", box, layer=lname, node=lay["id"],
                         do=f"레이어 이름을 img{sep}<파일 이름>으로 바꿔 주세요. 예: img{sep}site-plan"))
        if role in ("img", "video"):
            pics = [lay] if has_img else [k for k in fr.down(lay) if isinstance(k.get("fills"), list)
                                         and any(p.get("t") == "IMAGE" for p in k["fills"])]
            if not pics:
                out.append(f("error", "F1", f"{role}{sep} 레이어에 그림이 채워져 있지 않습니다.", box, layer=lname, node=lay["id"],
                             do="그림을 채우거나 역할 이름을 지워 주세요."))
            if role == "img" and pics and box:
                p = next(p for p in pics[0]["fills"] if p.get("t") == "IMAGE")
                px = (read.get("sizes") or {}).get(p.get("hash"))
                need = cfg["img_scale"]
                if px and (px[0] < box[2] * need - 1 or px[1] < box[3] * need - 1):   # the fill covers the box: both sides count
                    out.append(f("warn", "F5", f"그림 원본이 {px[0]} × {px[1]}px로, 칸({box[2]:g} × {box[3]:g})의 {need}배보다 작습니다.",
                                 box, layer=lname, node=lay["id"], do="더 큰 원본으로 바꾸면 선명해집니다."))
        if role == "drawing":
            sub = lay.get("sub") or {}
            if sub.get("vec", 0) == 0 and sub.get("img", 0) > 0:
                out.append(f("error", "F1", "drawing 레이어가 벡터가 아니라 그림(비트맵)입니다.", box, layer=lname, node=lay["id"],
                             do=f"벡터 도면을 넣거나, 사진이면 img{sep}<이름>으로 바꿔 주세요."))
            if sub.get("over") or sub.get("vec", 0) > cfg["heavy_vectors"]:
                out.append(f("info", "F1", f"{lname}: 벡터가 {cfg['heavy_vectors']}개를 넘어 SVG 하나로 통째로 내보냅니다."))
        if role in ("img", "drawing") and alt_text(lay, name, cfg, table) is None:
            out.append(f("error", "F6", "그림 설명(alt)이 없습니다.", box, layer=lname, node=lay["id"],
                         do="레이어의 주석(annotation)에 그림 설명을 쓰거나, 꾸밈용이면 decorative라고 써 주세요."))
        # F7: text stays text
        if role == "img" and name and TEXTY.match(name):
            out.append(f("warn", "F7", "제목이나 글처럼 이름 붙은 그림입니다. 글자가 그림 안에 들어 있지 않은지 확인해 주세요.", box,
                         layer=lname, node=lay["id"], do="글자는 글자 레이어로 두어 주세요."))
        if not role and shown and glyph_run(fr, lay):
            out.append(f("warn", "F7", "윤곽선으로 바뀐 글자처럼 보이는 벡터 묶음입니다.", box, layer=lname, node=lay["id"],
                         do=f"글자면 글자 레이어로 되돌리고, 로고나 도면이면 drawing{sep}<이름>으로 이름 붙여 주세요."))
        if not role and shown and lay["type"] == "VECTOR" and lay.get("vp", 0) >= OUTLINE_PATHS \
                and not fr.inside(lay, ("drawing", "img", "button", "link")):
            out.append(f("warn", "F7", "윤곽선으로 바뀐 글자처럼 보이는 벡터입니다.", box, layer=lname, node=lay["id"],
                         detail=f"옆으로 긴 벡터 하나에 닫힌 모양 {lay['vp']}개 (글자를 합치면 이렇게 됩니다)",
                         do=f"글자면 글자 레이어로 되돌리고, 로고나 도면이면 drawing{sep}<이름>으로 이름 붙여 주세요."))
        if lay.get("pile") and not role and shown and not fr.inside(lay, ("drawing",)):
            out.append(f("warn", "F1", f"글자 없는 레이어 {COLLAPSE}개 이상의 묶음입니다. 도면이면 이름이 필요합니다.", box, layer=lname,
                         node=lay["id"], do=f"drawing{sep}<이름>으로 이름 붙이고 주석에 설명을 써 주세요."))

        # F8, F9: tokens and auto layout (screens only)
        if kind == "screen" and shown and not fr.inside(lay, ("drawing",)):
            for key, what in (("fills", "색"), ("strokes", "선 색")):
                p = lay.get(key)
                if isinstance(p, list) and any(x.get("t") == "SOLID" and x.get("a", 1) > 0.01 and not x.get("v") for x in p) \
                        and not lay.get("fs" if key == "fills" else "ss"):
                    loose[("F8", what)].append(lay)
            if lay["type"] == "TEXT":
                t = lay.get("text") or {}
                if not t.get("ts") and not t.get("mixed") and not ({"fontSize", "fontFamily"} & set(t.get("vars") or [])):
                    loose[("F8", "글자 스타일")].append(lay)
            if lay.get("lm") not in (None, "NONE"):
                bound = set(lay.get("lb") or [])
                pad = lay.get("pad") or [0, 0, 0, 0]
                keys = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]
                if (lay.get("gap") and "itemSpacing" not in bound) or any(v and k not in bound for v, k in zip(pad, keys)):
                    loose[("F8", "간격")].append(lay)
            kids = [k for k in fr.kids.get(lay["id"], []) if fr.shown(k)]
            if lay["type"] in CONTAINERS and lay.get("lm") == "NONE" and not role == "slot" and len(kids) >= 2:
                loose[("F9", "")].append(lay)
            # a group has no auto layout at all; one that only holds shapes is a drawing or an icon, not a container
            if lay["type"] == "GROUP" and len(kids) >= 2 and not glyph_run(fr, lay) \
                    and any(k["type"] == "TEXT" or k["type"] in CONTAINERS or fr.role(k)[0] for k in kids):
                loose[("F9", "")].append(lay)

    if kind == "screen" and F.get("lm") in (None, "NONE") and len(fr.kids.get(F["id"], [])) >= 2:
        loose[("F9", "")].insert(0, dict(F, box=[0, 0, F["w"], F["h"]]))
    for (rule, what), lays in loose.items():
        names = ", ".join(x["name"] for x in lays[:5]) + (" …" if len(lays) > 5 else "")
        if rule == "F8":
            out.append(f("warn", "F8", f"{what}이 변수나 스타일에 묶이지 않은 레이어 {len(lays)}개", lays[0].get("box"), layer=lays[0]["name"],
                         node=lays[0]["id"], detail=names, do="Figma 변수(토큰)나 스타일을 지정해 주세요. 이름은 코드의 토큰 이름과 같게 합니다."))
        else:
            out.append(f("warn", "F9", f"자동 레이아웃이 없는 묶음 {len(lays)}개", lays[0].get("box"), layer=lays[0]["name"],
                         node=lays[0]["id"], detail=names,
                         do="자식이 둘 이상인 프레임에는 자동 레이아웃을 켜 주세요. 그룹(Group)은 자동 레이아웃 프레임으로 바꿔 주세요."))

    # one h1 a page
    if len(h1s) > 1:
        for lay in h1s[1:]:
            out.append(f("error", "F1", "h1이 한 페이지에 두 개 이상 있습니다.", lay.get("box"), layer=lay["name"], node=lay["id"],
                         do="가장 큰 제목 하나만 h1로 두고 나머지는 h2로 바꿔 주세요."))
    elif not h1s and info["width"] == "pc":
        out.append(f("warn", "F1", "h1(페이지의 큰 제목)이 없습니다.", layer=F["name"], do=f"큰 제목 글자 레이어에 h1{sep}<이름>을 붙여 주세요."))
    # F10: fonts
    allowed = cfg["fonts"].get("families")
    if allowed is None:
        if fonts:
            out.append(f("info", "F10", "쓰인 글꼴: " + ", ".join(sorted(fonts)), detail="설정에 fonts.families가 없어 웹에서 쓸 수 있는지는 확인하지 않음"))
    else:
        ok = {str(a).lower() for a in allowed}
        for fam in sorted(fonts):
            if fam.lower() not in ok:
                lay = next(x for x in fr.layers if fam in ((x.get("text") or {}).get("fonts") or []))
                out.append(f("warn", "F10", f"글꼴 “{fam}”이 웹에서 쓸 수 있는 글꼴 목록에 없습니다.", lay.get("box"), layer=lay["name"], node=lay["id"],
                             detail=f"글자 레이어 {fonts[fam]}개", do="웹 글꼴로 바꾸거나, 프로젝트가 글꼴 파일을 넣고 설정의 fonts.families에 적어 주세요."))
    lost = collections.Counter()
    for lay in fr.layers:
        if lay["type"] == "TEXT" and (lay.get("text") or {}).get("missing") and fr.shown(lay):
            lost[", ".join((lay["text"].get("fonts") or ["?"]))] += 1
    for fam, n in sorted(lost.items()):
        lay = next(x for x in fr.layers if (x.get("text") or {}).get("missing") and ", ".join(x["text"].get("fonts") or ["?"]) == fam)
        out.append(f("warn", "F10", f"글꼴 “{fam}”이 이 Figma 계정에 없어 다른 글꼴로 그려지고 있습니다.", lay.get("box"), layer=lay["name"],
                     node=lay["id"], detail=f"글자 레이어 {n}개 · 글자 너비가 달라져 주변 자리도 달라짐",
                     do="Figma에 글꼴을 넣거나, Figma와 웹에 모두 있는 글꼴로 바꿔 주세요."))
    if F.get("hidden"):
        out.append(f("info", "F11", f"숨긴 레이어 {F['hidden']}개는 변환하지 않습니다."))
    return out


def evaluate(cfg, read):
    """Every frame of the read against the rules. Returns (rows, head): a row is {"frame", "info", "label", "items"},
    accepted exceptions already applied; head holds what concerns the whole read."""
    sep = cfg["separator"]
    if read.get("separator") and read["separator"] != sep:
        sys.exit(f"the read was made with separator {read['separator']!r}, the config says {sep!r}: read Figma again")
    table = alt_table(cfg)
    rows, head = [], []
    for F in read["frames"]:
        info = page_info(F, cfg)
        items = check_frame(F, read, cfg, info, table)
        if not info["kind"]:
            p = info["proposed"]
            head.append(C.finding("warn", "", f"프레임 “{F['name']}”이 문서인지 화면인지 설정에 없습니다."
                                  + (f" 크기와 자동 레이아웃으로 보면 {'문서(document)로' if p == 'document' else '화면(screen)으로'} 보입니다." if p else ""),
                                  do="설정 파일의 pages에 kind: document 또는 kind: screen을 적어 주세요."))
        rows.append({"frame": F, "info": info, "label": F["name"], "items": C.apply_exceptions(cfg, info["name"], items)})
    # one picture name, one picture (F5), across every frame of the read
    by_name = collections.defaultdict(set)
    where = {}
    for row in rows:
        fr = Frame(row["frame"], sep)
        for lay in fr.layers:
            role, name, _ = fr.role(lay)
            if role == "img" and isinstance(lay.get("fills"), list):
                for p in lay["fills"]:
                    if p.get("t") == "IMAGE" and p.get("hash"):
                        by_name[name].add(p["hash"])
                        where.setdefault((name, p["hash"]), (row, lay))
    for name, hashes in sorted(by_name.items()):
        if len(hashes) > 1:
            for h in sorted(hashes)[1:]:
                row, lay = where[(name, h)]
                row["items"] += C.apply_exceptions(cfg, row["info"]["name"], [C.finding(
                    "error", "F5", f"이름 “{name}”이 서로 다른 그림 두 개에 쓰였습니다.", lay.get("box"), layer=lay["name"], node=lay["id"],
                    do="같은 그림이면 같은 그림으로 맞추고, 다른 그림이면 이름을 다르게 지어 주세요.")])
    # frames drawn per width carry the same role names (rules 6)
    pages = collections.defaultdict(dict)
    for row in rows:
        if row["info"]["name"]:
            pages[row["info"]["name"]][row["info"]["width"]] = row
    for name, by_w in pages.items():
        if "pc" not in by_w or len(by_w) < 2:
            continue
        def names(row):
            fr = Frame(row["frame"], sep)
            return {(fr.role(x)[0], fr.role(x)[1]) for x in fr.layers if fr.role(x)[0] and fr.shown(x)}
        base = names(by_w["pc"])
        for w, row in by_w.items():
            diff = sorted(f"{r}{sep}{n}" for r, n in names(row) ^ base) if w != "pc" else []
            if diff:
                row["items"].append(C.finding("warn", "F1", f"{w}용 프레임의 역할 이름이 PC 프레임과 다릅니다.", layer=row["frame"]["name"],
                                              detail=", ".join(diff[:8]), do="같은 요소는 폭마다 같은 이름으로 맞춰 주세요."))
    return rows, head


def blocked(rows):
    """{frame id: its errors} for frames that must not be converted."""
    return {r["frame"]["id"]: [it for it in r["items"] if it["level"] == "error"] for r in rows
            if any(it["level"] == "error" for it in r["items"])}


def preflight(cfg, read_path, shots=None, report=None):
    """Apply the rules to a saved read and write the review page. Returns the counts, with `run` the run folder."""
    read = load_read(read_path)
    rows, head = evaluate(cfg, read)
    rd = C.run_dir(report, "preflight")
    pics = load_shots(shots, read) if shots else {}
    n = 0
    for row in rows:
        shot = pics.get(row["frame"]["id"])
        for it in row["items"]:
            if shot and it.get("box") and it["level"] != "info":
                n += 1
                it["crop"] = C.crop(shot[0], it["box"], rd / f"c{n:03d}.png", scale=shot[1])
    out_rows = [{"label": r["label"] + (f" ({r['info']['kind'] or '종류 미정'})"), "items": r["items"], "frame": r["frame"]["id"],
                 "page": r["info"]["name"], "kind": r["info"]["kind"]} for r in rows]
    note = "" if pics else " (프레임 그림이 없어 잘라낸 그림 없음)"
    counts = C.write_review(rd, f"변환 전 검사 · {read.get('page', '')}", out_rows, head, crops_note=note)
    counts["run"] = rd
    counts["blocked"] = sorted(r["label"] for r in rows if any(it["level"] == "error" for it in r["items"]))
    return counts
