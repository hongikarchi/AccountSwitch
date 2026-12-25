"""What a person changed in Figma on the screens that screens_to_figma.py put there, as a list to choose from, and into the
code. It compares Figma with Figma: a snapshot right after the upload with what is there now. It only reads in Figma.

  read DIR [--page 0:1] [--next N]
      writes DIR/read.js, the script for one call of Figma's tool `use_figma`: after an upload for the snapshot of what was
      just put there, else for what differs from the snapshots.
  answer DIR [FILE]
      takes the answer to that call, from FILE or else from this session's record on this PC. After an upload it is kept as
      the snapshot (figma-was.json); else the changes are listed, numbered, in Korean for the user (changes.md) and with all
      an AI needs to find the place in the code (changes.json).
  take DIR NUMBERS [--everywhere NUMBERS] [--drop NUMBERS]
      writes the changes the user picked into the change log of the skill link-figma-and-html (changes.jsonl), as work for
      the code: only where they were made, or everywhere the old value stands. What is dropped is not listed again.
  check DIR [--seen LINES]
      after the code was changed and `freeze` was run again: looks in the frozen screens whether each picked change is there
      and marks it done. A screen with all of them there counts as known to Figma, so it does not go up again beside the one
      that was edited. `--seen` marks what was compared by eye, by its line in the log.

DIR is the run folder of the upload. Run as `uv run --no-project --with playwright --with pyyaml python -X utf8 figma_changes.py`.
"""
import argparse
import base64
import collections
import colorsys
import hashlib
import json
import os
import pathlib
import re
import sys
import time
import zlib

HERE = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path[:0] = [str(HERE), str(HERE.parents[1] / "link-figma-and-html" / "scripts")]

import figma_link as fl  # noqa: E402
import screens_to_figma as sf  # noqa: E402

ANSWER = r"FIGMA:%s:(\d+):([0-9a-f]+):([A-Za-z0-9+/=]*):END"
# What a layer can differ in, as the user reads it.
SAYS = {"text": "글", "color": "글자 색", "font": "글꼴", "weight": "글자 굵기", "size": "글자 크기", "line": "줄 높이", "spacing": "글자 간격",
        "decoration": "밑줄", "case": "대소문자", "align": "글 맞춤", "runs": "글 일부의 모양", "fill": "바탕색", "picture": "사진", "radius": "모서리 둥글기",
        "border": "테두리 색", "borderWidth": "테두리 두께", "shadow": "그림자", "opacity": "투명도(%)", "hidden": "숨김", "rotation": "회전", "flow": "놓는 방향",
        "gap": "사이 간격", "padding": "안쪽 여백", "place": "안에서의 맞춤", "width": "너비", "height": "높이", "extent": "크기", "position": "자리", "order": "순서",
        "moved": "들어 있는 곳", "added": "추가", "removed": "지움"}
COLOURS = ("color", "fill", "border")
SIDES = {"padding": ("위", "오른쪽", "아래", "왼쪽"), "borderWidth": ("위", "오른쪽", "아래", "왼쪽"), "radius": ("왼쪽 위", "오른쪽 위", "오른쪽 아래", "왼쪽 아래")}
HUES = ((15, "빨강"), (45, "주황"), (70, "노랑"), (165, "초록"), (200, "청록"), (255, "파랑"), (290, "보라"), (335, "분홍"), (361, "빨강"))
KINDS = {"text": "text", "picture": "picture"}   # in the change log; everything else is `layout`
THERE_BEFORE = "the layer that was there"
# What Figma's import calls parts that have no name in the code, and what the user calls the others.
PLAIN = re.compile(r"(Container|Text|Paragraph|Bold Text|Highlighted Text|Label|Frame|Group|Section|Main Content|List|Rectangle|div|span)( \d+)?$")
CALLED = {"Button": "단추", "Link": "링크", "Icon": "아이콘", "Vector": "아이콘", "Image": "그림", "Dialog": "창", "List Item": "목록 항목", "Heading": "제목"}


class Layer:
    """One layer of a snapshot. `inside` are its layers, `text` its words when it is a text."""

    def __init__(self, row, parent=None):
        self.id, name, self.look, self.x, self.y, self.width, self.height, *rest = row
        what = rest[0] if rest else []
        self.parent, self.text = parent, what if isinstance(what, str) else None
        self.name = re.sub(r"(:margin)+$", "", name) if name else ""
        self.inside = [Layer(r, self) for r in what] if self.text is None else []

    def all(self):
        yield self
        for c in self.inside:
            yield from c.all()

    @property
    def words(self):
        return " ".join(" ".join(t.text for t in self.all() if t.text and not t.look.get("hidden")).split())

    @property
    def label(self):
        kind, _, name = self.name.partition(" - ")
        words = self.words if self.words.startswith(name) else ": ".join(filter(None, [name, self.words]))   # a component's name does not say which one
        words = f" ‘{words if len(words) <= 32 else words[:31] + '…'}’" if words else ""
        if self.text is not None:
            return "글" + words
        kind = re.sub(r" \d+$", "", kind)
        if self.parent is None:
            return f"화면 ‘{self.name}’"
        return ("상자" if PLAIN.match(kind) or kind.startswith("::") else CALLED.get(kind, kind)) + (words or f" ({self.width:g}×{self.height:g})")

    @property
    def place(self):
        """Where it stands in its parent; None when the parent's flow puts it there."""
        return None if self.parent.look.get("flow") and not self.look.get("free") else f"{self.x:g}, {self.y:g}"

    @property
    def path(self):
        up, names = self.parent, [self.label]
        while up:
            if not PLAIN.match(up.name):
                names.insert(0, up.name)
            up = up.parent
        return " > ".join(names)

    def value(self, what):
        return f"{self.width:g}×{self.height:g}" if what == "extent" else getattr(self, what) if what in ("width", "height", "text") else self.look.get(what)


# --- the call, its answer and the snapshots ----------------------------------------------------------------------------
def cmd_read(a):
    out = pathlib.Path(a.out).resolve()
    was = sf.load(out / "figma-was.json")
    if a.page or "page" not in was:
        was["page"] = a.page or "0:1"
        sf.store(out / "figma-was.json", was)
    new, screens = was.get("waiting", []), was.get("screens", {})
    if not new and not screens:
        sys.exit("no upload from this folder can be read back: none was made, or it was made before this skill took snapshots. Such screens have to go up again, on a new page with a run folder of its own")
    titles = [w["title"] for w in new]
    ask = {"page": was["page"], "from": a.next, "mark": hashlib.sha1(str(time.time_ns()).encode()).hexdigest()[:8],
           "areas": [[t, None, titles[i + 1:].count(t)] for i, t in enumerate(titles)] or [[t, i, 0] for i, t in {s["area"]: s["title"] for s in screens.values()}.items()],
           "known": [] if new else [[i, s["hash"]] for i, s in screens.items()]}
    sf.store(out / "ask.json", ask)
    text = f"const ASK = {json.dumps(ask, ensure_ascii=False, separators=(',', ':'))};\n" + (HERE / "read-layers.js").read_text(encoding="utf-8")
    (out / "read.js").write_text(text, encoding="utf-8", newline="\n")
    print(f"{out / 'read.js'}: {len(text)} characters for one call of use_figma, which counts. It takes "
          + (f"the snapshot of {', '.join(titles)}" if new else f"what differs from the snapshots of {len(screens)} screens") + ". Then run: answer")


def records():
    """What the assistants write down of their sessions on this PC, the newest first: a tool's answer is in it word for word."""
    home = pathlib.Path.home()
    places = [pathlib.Path(os.environ.get("CLAUDE_CONFIG_DIR", home / ".claude")) / "projects", pathlib.Path(os.environ.get("CODEX_HOME", home / ".codex")) / "sessions"]
    files = [(f.stat().st_mtime, f) for p in places if p.is_dir() for f in p.rglob("*") if f.suffix in (".jsonl", ".json", ".txt") and f.is_file()]
    return [f for t, f in sorted(files, key=lambda r: -r[0]) if t > time.time() - 7200]


def unpack(out, file):
    ask = sf.load(out / "ask.json")
    if not ask:
        sys.exit("run `read` first, then the script it writes")
    found = None
    for f in [pathlib.Path(file)] if file else records():
        found = re.search(ANSWER % ask["mark"], f.read_text(encoding="utf-8", errors="replace"))
        if found:
            break
    if not found:
        sys.exit(f"no answer to this read.js {'in ' + file if file else 'in the record of this session: save what use_figma returned in a file, as it is, and name the file'}")
    try:
        data = zlib.decompress(base64.b64decode(found[3]), -15) if len(found[3]) == int(found[1]) else b""
    except (ValueError, zlib.error):
        data = b""
    if f"{zlib.adler32(data):x}" != found[2]:
        sys.exit("the answer is damaged: copy it again, all of it")
    got = json.loads(data)

    def full(rows, own):
        last = 0

        def one(r):
            nonlocal last
            step, name, look, x, y, w, h, *rest = r
            if isinstance(step, int):
                last += step
                step = f"{own}:{last}"
            elif step.startswith(own + ":"):
                last = int(step.split(":")[1])
            inner = [got["texts"][rest[0]] if isinstance(rest[0], int) else [one(c) for c in rest[0]]] if rest else []
            return [step, got["names"][name] if name >= 0 else 0, got["looks"][look], x, y, w, h, *inner]
        return one(rows)
    got["screens"] = [{"title": t, "area": area, "section": section, "id": i, "hash": h, "layers": full(rows, i.split(":")[0])} for t, area, section, i, h, rows in got["screens"]]
    return ask, got


def packed(rows):
    return base64.b64encode(zlib.compress(json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode(), 9)).decode()


def opened(s):
    return Layer(json.loads(zlib.decompress(base64.b64decode(s["layers"]))))


def cmd_answer(a):
    out = pathlib.Path(a.out).resolve()
    ask, got = unpack(out, a.file)
    parts = out / "answers.json"   # an answer that did not hold everything waits here for the rest
    before = sf.load(parts) if ask["from"] else {"screens": [], "missing": []}
    got["screens"], got["missing"] = before["screens"] + got["screens"], got["missing"]
    if got["next"]:
        sf.store(parts, got)
        sys.exit(f"{len(got['screens'])} screens so far, the answer had no room for more: run `read --next {got['next']}`, its script, and `answer` again")
    parts.unlink(missing_ok=True)
    (keep if ask["areas"] and ask["areas"][0][1] is None else listing)(out, got)


def keep(out, got):
    """The snapshot of what was just uploaded: the screens of each document came in the order they were sent."""
    was, sent = sf.load(out / "figma-was.json"), sf.load(out / "sent.json")
    plain = lambda s: "".join(str(s).split())
    left = list(got["screens"])
    for w in was["waiting"]:
        mine = [s for s in left if s["title"] == w["title"]][:len(w["keys"])]
        if [plain(s["layers"][1]) for s in mine] != [plain(sent[k]["name"]) for k in w["keys"]]:
            sys.exit(f"{w['title']} is not as it was sent ({len(mine)} of {len(w['keys'])} screens found): Figma may still be at work, so run read.js again in a minute. "
                     "On another page of the file: `read --page ID`")
        for k, s in zip(w["keys"], mine):
            left.remove(s)
            was.setdefault("screens", {})[s.pop("id")] = {"key": k, **s, "layers": packed(s["layers"])}
    new = was.pop("waiting")
    sf.store(out / "figma-was.json", was)
    print(f"snapshot of {sum(len(w['keys']) for w in new)} screens kept: from now on what a person changes there can be read back")
    late = (time.time() - min(w["t"] for w in new)) / 3600
    if late > 1:
        print(f"NOTE the upload was {late:.0f} hours ago: what was changed there since then is in the snapshot and cannot be told")


# --- what differs ------------------------------------------------------------------------------------------------------
def said(what, value, other=None):
    """A value for the list; of four sides only those that differ from the `other` value."""
    if what in SIDES and " " in f"{value}{other}":
        four = [str(v or 0).split() * (1 if " " in str(v) else 4) for v in (value, other)]
        return ", ".join(f"{side} {a}" for side, a, b in zip(SIDES[what], *four) if a != b) + " px"
    if value is None:
        return "차례대로 놓임" if what == "position" else "없음"
    if what == "shadow" and other is None:
        return "있음"
    if what in COLOURS + ("shadow",):
        return re.sub("#[0-9a-f]{6}", lambda c: f"{hue(c[0])} {c[0]}", value).replace("drop shadow ", "").replace("inner shadow", "안쪽").replace("layer blur", "흐림").replace("background blur", "뒤 흐림")
    if what in ("position", "width", "height", "extent", "gap", "size", "radius", "borderWidth", "padding"):
        return f"{value} px"
    return {True: "숨김", "horizontal": "가로", "vertical": "세로", "underline": "있음"}.get(value, str(value))


def hue(colour):
    h, light, s = colorsys.rgb_to_hls(*(int(colour[i:i + 2], 16) / 255 for i in (1, 3, 5)))
    if light > 0.93 or light < 0.12 or s < 0.12:
        return "흰색" if light > 0.93 else "검정" if light < 0.2 else "회색"
    return next(name for top, name in HUES if h * 360 < top)


def fresh(layer, old):
    """What the added layer is, for the list and for whoever draws it in the code."""
    return {k: v for k, v in {"name": layer.name, "text": layer.text, "width": layer.width, "height": layer.height, "look": layer.look,
                              "inside": [fresh(c, old) if c.id not in old else {THERE_BEFORE: c.path} for c in layer.inside]}.items() if v not in (None, "", [])}


def compare(was, now):
    """[(layer as it was, what, old, new)] between two snapshots of one screen. What only follows from another change is left out: the size
    of a layer that is as large as its content or fills its parent, the place of what a flow puts there, all that is in an
    added or removed one."""
    old, new, rows = {x.id: x for x in was.all()}, {x.id: x for x in now.all()}, []
    left = lambda x: [c for c in x.all() if c.id in new and c.parent.id not in new]   # of a box that was taken away around them
    for i, x in old.items():
        if i not in new and (x.parent is None or x.parent.id in new or left(x.parent)):
            rows.append((x, "removed", x.label, f"지움 (안에 있던 것 {len(left(x))}개는 남음)" if left(x) else None))
    for i, x in new.items():
        o = old.get(i)
        if o is None:
            if x.parent.id in old:
                before = x.parent.inside[:x.parent.inside.index(x)]
                rows.append((x, "added", None, json.dumps({**({"after": before[-1].label} if before else {}), **fresh(x, old)}, ensure_ascii=False)))
            continue
        if x.text != o.text:
            rows.append((o, "text", o.text, x.text))
        for what in dict.fromkeys([*o.look, *x.look]):
            a, b = o.look.get(what), x.look.get(what)
            if a != b and what not in ("type", "fit", "free"):
                rows.append((o, "picture" if what == "fill" and "picture" in f"{a}{b}" else what, a, b))
        if x.parent is None:
            continue   # where the screen stands on the canvas says nothing about the app
        drawn = x.look["type"] not in ("frame", "text") and (x.parent.width, x.parent.height) != (old[x.parent.id].width, old[x.parent.id].height) if x.parent.id in old else False
        sized = [w for w, fit in zip(("width", "height"), x.look["fit"]) if abs(getattr(o, w) - getattr(x, w)) >= 1 and fit == "F" and not drawn]   # the lines of an icon grow with it
        if sized:
            what = "extent" if len(sized) == 2 else sized[0]
            rows.append((o, what, o.value(what), x.value(what)))
        if x.parent.id != o.parent.id:
            if x.parent.id in old and o.parent.id in new:   # else it is said with the box that was added or removed around it
                rows.append((o, "moved", o.parent.label, x.parent.label))
        elif not drawn and (max(abs(x.x - o.x), abs(x.y - o.y)) >= 1 if x.place and o.place else x.place != o.place and x.parent.look.get("flow") == o.parent.look.get("flow")):
            rows.append((o, "position", o.place, x.place))
        if x.look.get("flow"):
            a, b = [c.id for c in o.inside if c.id in new and new[c.id].parent is x], [c.id for c in x.inside if c.id in old and old[c.id].parent is o]
            if a != b:
                one = next((c for c in a if [i for i in a if i != c] == [i for i in b if i != c]), None)   # one that was put elsewhere
                rows.append((old[one], "order", f"{a.index(one) + 1}번째", f"{b.index(one) + 1}번째") if one else
                            (o, "order", ", ".join(old[c].label for c in a), ", ".join(old[c].label for c in b)))
    return rows


def shared(screens):
    """For a value: on which screens and how often it stands. A colour counts wherever it is, another value only on parts of the
    same name, words in every text that says the same."""
    at = collections.defaultdict(list)
    for i, root in screens.items():
        for x in root.all():
            for what in [*x.look, "text", "width", "height", "extent"]:
                k = value_of(x, what, x.value(what))
                if k:
                    at[k].append(i)
    return at


def value_of(x, what, v):
    if v is None:
        return None
    if what in COLOURS:
        return "colour", v
    if what == "text":
        return "text", v
    return (what, x.name, str(v)) if x.name and not PLAIN.match(x.name) else None


def picked(out):
    return [r for _, r in fl.load_rows(config(out))]


def config(out):
    """The run folder as a project of link-figma-and-html, whose change log, `catchup` and `done` are used as they are."""
    f = out / "figma-link.yaml"
    if not f.exists():
        f.write_text("# Made by html-to-figma's figma_changes.py: its change log (changes.jsonl) is read with link-figma-and-html's figma_link.py.\n"
                     "state_dir: .\nout_dir: .\n", encoding="utf-8", newline="\n")
    return fl.Config(f)


def newest(was):
    """A screen that changed in the code went up again beside the old one: the last copy of each."""
    return set({s["key"]: i for i, s in was["screens"].items()}.values())


def listing(out, got):
    was, sent = sf.load(out / "figma-was.json"), sf.load(out / "sent.json")
    ahead = {i for d in sf.load(out / "plan.json") or [] for i, s in d["screens"].items() if i in sent and sent[i]["hash"] != s["hash"]}
    olds = {i: opened(s) for i, s in was["screens"].items()}
    log = [r for r in picked(out) if r.get("at")]
    counts, settled = shared({i: olds[i] for i in newest(was)}), {(r["at"]["id"], r["at"]["what"]): r["new"] for r in log}
    rows, order, differs = {}, {i: n for n, i in enumerate(was["screens"])}, set()

    def add(i, x, what, old, new):
        differs.add((x.id, what))
        if settled.get((x.id, what), "") == new:
            return
        old = settled.get((x.id, what), old)   # changed once more: the code has what was picked the last time
        k = (what, old, new, "" if what in COLOURS + ("font",) else x.label)
        r = rows.setdefault(k, {"what": what, "old": old, "new": new, "label": x.label, "places": []})
        at = counts.get(value_of(x, what, old), [])
        r["same"] = [len(set(at)), len(at)]
        r["places"].append({"screen": i, "key": was["screens"].get(i, {}).get("key"), "id": x.id, "label": x.label, "path": x.path})
    seen = {s["id"]: Layer(s["layers"]) for s in got["screens"]}
    for i in sorted((i for i in seen if i in olds), key=order.get):
        for x, what, old, new in compare(olds[i], seen[i]):
            add(i, x, what, old, new)
    known = set(olds)
    for i, x in seen.items():
        if i not in olds and not any(c.id in known for c in x.all()):   # not a box put around one of the screens
            add(i, x, "added", None, json.dumps(fresh(x, {}), ensure_ascii=False))
    for _, i in got["missing"]:
        if i in olds:
            add(i, olds[i], "removed", olds[i].name, None)
    for r in log[::-1]:   # taken into the code, and set back in Figma since
        k, first = (r["at"]["id"], r["at"]["what"]), next(f["old"] for f in log if (f["at"]["id"], f["at"]["what"]) == (r["at"]["id"], r["at"]["what"]))
        x = r["html"] != "no" and k not in differs and next((l for l in olds[r["at"]["screen"]].all() if l.id == k[0]), None) if r["at"]["screen"] in olds else None
        if x and settled[k] != first:
            add(r["at"]["screen"], x, k[1], settled[k], first)
    rows = list(rows.values())
    for r in rows:
        r["screens"] = list(dict.fromkeys(screen_name(was, sent, p["screen"], seen) for p in r["places"]))
        r["code_changed_too"] = sorted({p["key"] for p in r["places"]} & ahead)
    sf.store(out / "changes.json", rows)
    (out / "now.json").write_text(json.dumps({i: packed(s["layers"]) for i, s in ((s["id"], s) for s in got["screens"])}), encoding="utf-8")
    text = table(rows)
    (out / "changes.md").write_text(text + "\n", encoding="utf-8", newline="\n")
    print(text)


def screen_name(was, sent, i, seen):
    s = was["screens"].get(i)
    if not s:
        return f"새 화면 ‘{seen[i].name}’"
    return sent.get(s["key"], {}).get("name", "?") + ("" if i in newest(was) else " (예전에 올린 것)")


def table(rows):
    if not rows:
        return "Figma에서 사람이 고친 것이 없습니다."
    cell = lambda v: str(v).replace("|", "\\|").replace("\n", " ")
    lines = ["| 번호 | 화면 | 무엇 | 전 | 후 | 같은 값이 있는 곳 |", "|---|---|---|---|---|---|"]
    for n, r in enumerate(rows, 1):
        labels = list(dict.fromkeys(p["label"] for p in r["places"]))
        where = ", ".join(r["screens"][:3]) + (f" 외 {len(r['screens']) - 3}개" if len(r["screens"]) > 3 else "")
        what = ", ".join(labels[:2]) + (f" 외 {len(labels) - 2}개" if len(labels) > 2 else "")
        old, new = said(r["what"], r["old"], r["new"]), said(r["what"], r["new"], r["old"])
        if r["what"] == "added":
            new = brief(json.loads(r["new"]))
        elif r["what"] == "removed":
            old, new = "있음", r["new"] or "지움"
        screens, places = r["same"]
        more = f"화면 {screens}개, {places}곳" if places > len(r["places"]) else ""
        lines.append(f"| {n} | {cell(where)}{' (코드도 그사이 바뀜)' if r['code_changed_too'] else ''} | {cell(what)}: {SAYS[r['what']]} | {cell(old)} | {cell(new)} | {more} |")
    return "\n".join(lines)


def brief(new):
    words, held = [], []

    def walk(n):
        words.append(n.get("text", ""))
        held.extend(n.keys() & {THERE_BEFORE})
        for c in n.get("inside", []):
            walk(c)
    walk(new)
    if held and not any(words):
        return f"있던 것 {len(held)}개를 한 상자로 묶음"
    return " ".join(filter(None, [" ".join(" ".join(words).split())[:40], f"({new['width']:g}×{new['height']:g})"]))


# --- into the code -----------------------------------------------------------------------------------------------------
def numbers(text, most):
    out = []
    for part in filter(None, (text or "").replace(" ", "").split(",")):
        a, _, b = part.partition("-")
        out += range(int(a), int(b or a) + 1)
    if any(not 1 <= n <= most for n in out):
        sys.exit(f"the list has the numbers 1 to {most}")
    return out


def cmd_take(a):
    out = pathlib.Path(a.out).resolve()
    cfg, rows, sent, was = config(out), sf.load(out / "changes.json") or [], sf.load(out / "sent.json"), sf.load(out / "figma-was.json")
    every, drop = numbers(a.everywhere, len(rows)), numbers(a.drop, len(rows))
    here = [n for n in numbers(a.numbers, len(rows)) if n not in every]
    if set(drop) & {*here, *every}:
        sys.exit("a number is both picked and dropped")
    done = {(r["at"]["id"], r["at"]["what"], r["new"]) for r in picked(out) if r.get("at")}
    for n in sorted({*here, *every, *drop}):
        r = rows[n - 1]
        for p in r["places"]:
            if (p["id"], r["what"], r["new"]) in done:
                continue
            s = was["screens"].get(p["screen"], {})
            note = "; ".join(filter(None, ["" if r["what"] == "text" else f'{SAYS[r["what"]]}: {fl.short(r["old"])} -> {fl.short(r["new"])}', "everywhere it stands" if n in every else ""]))
            fl.add_row(cfg, s.get("title") or "새 화면", sent.get(p["key"], {}).get("name") or p["label"], p["path"], KINDS.get(r["what"], "layout" if p["key"] else "frame"),
                       r["old"], r["new"], html="no" if n in drop else "todo", note=note,
                       at={**{k: p[k] for k in ("screen", "key", "id")}, "what": r["what"], "everywhere": n in every, "alone": p["key"] not in r["code_changed_too"]})
    fl.cmd_catchup(cfg, argparse.Namespace(doc=None))


# In a document of `freeze`: how often each change is there, on elements that say the same words (in any order, for one that
# was put elsewhere) and bear the same name; null when there is no such element or nothing to measure.
THERE = """(asks) => {
  const plain = (s) => (s || '').replace(/\\s+/g, '').toLowerCase(), px = (v) => Math.round(parseFloat(v) * 10) / 10;
  const hex = (c) => { const [r, g, b, a = 1] = (c.match(/[\\d.]+/g) || []).map(Number); return a ? '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('') + (a < 1 ? ` ${Math.round(a * 100)}%` : '') : ''; };
  const four = (cs, names) => { const v = names.map((n) => px(cs[n])); return v.every((x) => x === v[0]) ? v[0] : v.join(' '); };
  const sides = (a, b) => ['Top', 'Right', 'Bottom', 'Left'].map((s) => a + s + b);
  const WEIGHTS = { thin: 100, extralight: 200, light: 300, regular: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 };
  const is = {
    color: (cs, e, v) => hex(cs.color) === v, fill: (cs, e, v) => hex(cs.backgroundColor) === (v || ''), border: (cs, e, v) => (parseFloat(cs.borderTopWidth) ? hex(cs.borderTopColor) : '') === (v || ''),
    weight: (cs, e, v) => +cs.fontWeight === WEIGHTS[v.replace(/italic| /gi, '').toLowerCase() || 'regular'], size: (cs, e, v) => px(cs.fontSize) === v,
    line: (cs, e, v) => px(cs.lineHeight) === (`${v}`.endsWith('%') ? px(parseFloat(v) * parseFloat(cs.fontSize) / 100) : v), spacing: (cs, e, v) => Math.abs((px(cs.letterSpacing) || 0) - (`${v}`.endsWith('%') ? parseFloat(v) * parseFloat(cs.fontSize) / 100 : v || 0)) < 0.11,
    decoration: (cs, e, v) => cs.textDecorationLine.includes(v || 'none'), opacity: (cs, e, v) => px(cs.opacity * 100) === (v ?? 100), gap: (cs, e, v) => four(cs, ['rowGap', 'columnGap']) === (v || 0) || px(cs.columnGap) === v || px(cs.rowGap) === v,
    padding: (cs, e, v) => four(cs, sides('padding', '')) === (v || 0), borderWidth: (cs, e, v) => four(cs, sides('border', 'Width')) === (v || 0),
    radius: (cs, e, v) => four(cs, ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius']) === (v || 0),
    extent: (cs, e, v) => { const [w, h] = v.split('×').map(Number); return is.width(cs, e, w) && is.height(cs, e, h); },
    width: (cs, e, v) => Math.abs(e.getBoundingClientRect().width - v) < 1.5, height: (cs, e, v) => Math.abs(e.getBoundingClientRect().height - v) < 1.5,
  };
  return asks.map(({ key, what, value, words, name, text }) => {
    const screen = document.getElementById('s' + key), all = [...screen.querySelectorAll('*')];
    if (what === 'words') return plain(screen.innerText).split(plain(words)).length - 1;
    if (what === 'follow') { let at = 0; return words.every((w) => (at = plain(screen.innerText).indexOf(plain(w), at) + 1)) ? 1 : 0; }
    if (!is[what]) return null;
    const mine = all.filter((e) => words.includes([...plain(e.innerText)].sort().join('')) && (text ? [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) : !name || (e.getAttribute('aria-label') || '') === name));
    return mine.length ? mine.filter((e) => is[what](getComputedStyle(e), e, value)).length : null;
  });
}"""


def plain(words):
    return "".join((words or "").split()).lower()


def asks_for(r, now, was, mine):
    """What to look for in the frozen screen, how often it has to be there, and whether more of it is too much; None for an eye.
    `mine` are the changes picked for this screen: what was not picked is in Figma and not in the code."""
    at, what = r["at"], r["at"]["what"]
    x, o = (next((l for l in root.all() if l.id == at["id"]), None) for root in (now, was))
    count = lambda root, words: plain(root.words).count(plain(words))
    alike = sum((m["at"]["what"], m["old"], m["new"]) == (what, r["old"], r["new"]) for m in mine)
    if what == "text":
        return {"what": "words", "words": r["new"]}, min(count(now, r["new"]), count(was, r["new"]) + alike), False
    if what == "removed" and r["new"]:
        return None
    if what in ("removed", "hidden"):
        return ({"what": "words", "words": o.words}, max(count(now, o.words), count(was, o.words) - alike), True) if o and o.words else None
    if x is None:
        return None
    if what == "added":
        return ({"what": "words", "words": x.words}, min(count(now, x.words), count(was, x.words) + 1), False) if x.words else None
    if what == "order":
        words = [w for w in (c.words for c in (x.parent if "번째" in r["new"] else x).inside) if w]
        return ({"what": "follow", "words": words}, 1, False) if len(words) > 1 else None
    said = {m["at"]["id"]: m["new"] for m in mine if m["at"]["what"] == "text"}
    then = "".join(said.get(t.id, t.text) for t in o.all() if t.text and not t.look.get("hidden")) if o else ""
    value = x.value(what)
    return ({"what": what, "value": value, "words": sorted({"".join(sorted(plain(w))) for w in (x.words, o.words if o else "", then)}), "text": x.text is not None,
             "name": x.name.partition(" - ")[2] or ("" if PLAIN.match(x.name) else x.name)},
            sum((l.words, l.name, l.value(what)) == (x.words, x.name, value) for l in now.all()), False)


def still(was, sent, now, keys, every):
    """Where a value that the code changed everywhere stands as before in the screens that do not go up again."""
    left = collections.defaultdict(set)
    for r in {(r["at"]["what"], str(r["old"])): r for r in every}.values():
        x = next(l for l in opened(was["screens"][r["at"]["screen"]]).all() if l.id == r["at"]["id"])
        looked = value_of(x, r["at"]["what"], r["old"])
        for i, s in ((i, was["screens"][i]) for i in newest(was)):
            if s["key"] in keys and looked and any(value_of(l, w, l.value(w)) == looked for l in opened({"layers": now[i]} if i in now else s).all() for w in ([*l.look, "text", "width", "height", "extent"])):
                left[f'{SAYS[r["at"]["what"]]} {fl.short(r["old"])} -> {fl.short(r["new"])}'].add(sent[s["key"]]["name"])
    for change, names in left.items():
        print(f"  Figma still has the old value in {', '.join(sorted(names))}: {change}. Only the user changes it there")


def cmd_check(a):
    out = pathlib.Path(a.out).resolve()
    cfg, was, sent, now = config(out), sf.load(out / "figma-was.json"), sf.load(out / "sent.json"), sf.load(out / "now.json")
    plan = {i: (d["file"], s) for d in sf.load(out / "plan.json") or [] for i, s in d["screens"].items()}
    todo = [(n, r) for n, r in fl.load_rows(cfg) if r.get("html") == "todo" and r.get("at")]
    seen, asks, result = {int(n) for n in filter(None, (a.seen or "").split(","))}, collections.defaultdict(list), {}
    for n, r in todo:
        at = r["at"]
        if n in seen:
            result[n] = "there"
        elif at["what"] == "removed" and at["id"] == at["screen"]:
            result[n] = "by eye: is it out of the list?"
        elif at["key"] not in plan or plan[at["key"]][1]["hash"] == sent.get(at["key"], {}).get("hash"):
            result[n] = "by eye: a screen of its own" if not at["key"] else "NOT THERE: this screen is as before"
        else:
            root = opened(was["screens"][at["screen"]])
            ask = asks_for(r, opened({"layers": now[at["screen"]]}) if at["screen"] in now else root, root,
                           [m for m in picked(out) if m.get("at") and m["html"] != "no" and m["at"]["screen"] == at["screen"]])
            if ask:
                asks[plan[at["key"]][0]].append((n, {**ask[0], "key": at["key"]}, ask[1], ask[2]))
            result[n] = "by eye: compare the pictures"
    if asks:
        with sf.pp.browser() as b:
            page = sf.served(b, out, sf.GOOGLE)
            for file, some in asks.items():
                page.goto(sf.FOLDER + file, wait_until="load")
                for (n, _, need, most), got in zip(some, page.evaluate(THERE, [s[1] for s in some])):
                    if got is not None:
                        result[n] = "there" if (got <= need if most else got >= max(need, 1)) else "NOT THERE"
    for n, r in todo:
        print(f"  #{n:<4} {result[n]:28} {r['frame']} | {r['layer']} | {r['note']}"[:220])
    there = [n for n, _ in todo if result[n] == "there"]
    if there:
        fl.cmd_done(cfg, argparse.Namespace(lines=",".join(map(str, there)), frame=None, doc=None))
    rows = [r["at"] for r in picked(out) if r.get("at") and r["html"] != "no"]
    open_ = {r["at"]["key"] for r in picked(out) if r.get("at") and r["html"] == "todo"}
    known = [k for k in dict.fromkeys(r["key"] for r in rows) if k in plan and k not in open_ and sent.get(k, {}).get("hash") != plan[k][1]["hash"]]
    alone = [k for k in known if all(r["alone"] for r in rows if r["key"] == k)]
    for k in alone:
        sent[k] = plan[k][1]
    if alone:
        sf.store(out / "sent.json", sent)
        print(f"{len(alone)} screens are in the code as they are in Figma, so they do not go up again. Run freeze again before the next capture")
        still(was, sent, now, alone, [r for r in picked(out) if r.get("at") and r["at"]["everywhere"] and r["html"] != "no"])
    if len(known) > len(alone):
        print(f"{len(known) - len(alone)} screens had other changes in the code as well: they go up again beside the edited ones, with both in them")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, run in (("read", cmd_read), ("answer", cmd_answer), ("take", cmd_take), ("check", cmd_check)):
        p = sub.add_parser(name)
        p.add_argument("out")
        p.set_defaults(run=run)
        if name == "read":
            p.add_argument("--page")
            p.add_argument("--next", type=int, default=0)
        elif name == "answer":
            p.add_argument("file", nargs="?")
        elif name == "take":
            p.add_argument("numbers", nargs="?")
            p.add_argument("--everywhere")
            p.add_argument("--drop")
        else:
            p.add_argument("--seen")
    a = ap.parse_args()
    a.run(a)


if __name__ == "__main__":
    main()
