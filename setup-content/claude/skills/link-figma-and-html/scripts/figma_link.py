"""One document kept in two media, Figma frames (print) and an HTML page (screen): the switch, the change log, and the
Figma scripts that change and read frames. It knows nothing about how a project builds its HTML.

Run:
  uv run --no-project --with pyyaml python -X utf8 "<skill dir>/scripts/figma_link.py" <cmd> --config <file> [options]

Commands:
  lead       print the switch (which side leads now) and the open rows; --set figma|html --reason "..." changes it
  log        add one row to the change log: --doc --frame --layer --kind text|layout|picture|frame --old --new --note
  catchup    list the rows the HTML still has to follow (html: todo), grouped by document and frame, with line numbers
  done       mark rows applied: done 3,5,9 (line numbers from catchup) or --doc D --frame F (all open rows of a frame)
  edit       write edit.js for use_figma: helpers, an EDIT HERE place, and a compact read of the frames (--doc, --frames)
  record     after edit.js (its return saved as read.json): text changes into the log, the snapshot updated;
             --layout "what moved" names a layout change; --baseline takes what Figma holds now and logs nothing
  read       write read.js for use_figma: the same compact read, without an edit (--doc, --frames)
  pull       compare read.json with the last record and list what differs; writes nothing

The config (--config, or figma-link.yaml in the working folder) names the Figma file and pages, the documents and
the state folder. State and outputs live next to the config, never in the skill folder. See references/formats.md.
"""
import argparse
import datetime
import json
import os
import pathlib
import sys

sys.dont_write_bytecode = True

import yaml

SKILL = pathlib.Path(__file__).resolve().parent.parent
KINDS = ("text", "layout", "picture", "frame")
SIDES = ("figma", "html")


# --- config --------------------------------------------------------------------------------------------------------
class Config:
    def __init__(self, path):
        self.path = pathlib.Path(path).resolve()
        if not self.path.exists():
            sys.exit(f"no config at {self.path}")
        self.data = yaml.safe_load(self.path.read_text(encoding="utf-8")) or {}
        base = self.path.parent
        self.state = (base / self.data.get("state_dir", "figma")).resolve()
        self.out = (base / self.data.get("out_dir", "out/figma-link")).resolve()
        for d in (self.state, self.out):
            if SKILL == d or SKILL in d.parents:
                sys.exit(f"{d} is inside the skill folder; state and outputs belong to the project")
        self.figma = self.data.get("figma") or {}
        self.docs = self.data.get("documents") or {}
        self.frame_key = self.data.get("frame_key", "first-word")
        self.split = self.data.get("text_style_split") or None

    @property
    def lead_file(self):
        return self.state / "lead.yaml"

    @property
    def changes_file(self):
        return self.state / "changes.jsonl"

    @property
    def native_file(self):
        return self.state / "native.yaml"

    def snapshot_file(self, doc):
        return self.state / f"{doc}.snapshot.json"

    def doc(self, name):
        if not name:
            if len(self.docs) == 1:
                return next(iter(self.docs))
            sys.exit(f"name the document with --doc ({', '.join(self.docs) or 'none in the config'})")
        if name not in self.docs:
            sys.exit(f"no document {name!r} in {self.path.name} ({', '.join(self.docs)})")
        return name

    def page(self, doc):
        d = self.docs.get(doc) or {}
        p = d.get("page") or self.figma.get("page")
        if not p:
            sys.exit(f"no Figma page for {doc!r}: set documents.{doc}.page or figma.page in {self.path.name}")
        return p


def find_config(arg):
    if arg:
        return Config(arg)
    here = pathlib.Path.cwd() / "figma-link.yaml"
    if here.exists():
        return Config(here)
    sys.exit("no config: pass --config <file> or run from a folder with figma-link.yaml (examples/config.yaml)")


# --- the switch ----------------------------------------------------------------------------------------------------
def read_lead(cfg):
    if not cfg.lead_file.exists():
        return {"lead": "html", "since": None, "reason": "no lead.yaml yet: HTML leads by default"}
    d = yaml.safe_load(cfg.lead_file.read_text(encoding="utf-8")) or {}
    if d.get("lead") == "web":   # older files call the HTML side 'web'
        d["lead"] = "html"
    return d


def cmd_lead(cfg, a):
    if a.set:
        if a.set not in SIDES:
            sys.exit(f"--set takes {' or '.join(SIDES)}")
        cfg.state.mkdir(parents=True, exist_ok=True)
        text = ("# Which side leads now. figma: edit in Figma, the HTML follows at the catch-up.\n"
                "# html: edit the source, build the page, export the frames.\n"
                f"lead: {a.set}\nsince: {datetime.date.today().isoformat()}\n"
                f"reason: {json.dumps(a.reason or '', ensure_ascii=False)}\n")
        cfg.lead_file.write_text(text, encoding="utf-8", newline="\n")
        print(f"switch set: {a.set} -> {cfg.lead_file}")
    d = read_lead(cfg)
    rows = load_rows(cfg)
    open_rows = [r for _, r in rows if r.get("html") == "todo"]
    print(f"lead: {d.get('lead')}  since: {d.get('since') or '-'}  reason: {d.get('reason') or d.get('issue') or '-'}")
    print(f"open rows for the HTML: {len(open_rows)}")
    print(f"Figma file: {cfg.figma.get('file_key') or '(not set)'}; documents: "
          + ", ".join(f"{d} (page {(v or {}).get('page') or cfg.figma.get('page')})" for d, v in cfg.docs.items()))


# --- the change log ------------------------------------------------------------------------------------------------
def load_rows(cfg):
    """[(line number, row)]; a row written as 'web' (the older name) is read as 'html'."""
    f = cfg.changes_file
    if not f.exists():
        return []
    out = []
    for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        r = json.loads(line)
        if "html" not in r and "web" in r:
            r["html"] = r.pop("web")
        out.append((i, r))
    return out


def now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def add_row(cfg, doc, frame, layer, kind, old, new, key=None, html="todo", note="", at=None):
    if kind not in KINDS:
        sys.exit(f"--kind takes {', '.join(KINDS)}")
    cfg.state.mkdir(parents=True, exist_ok=True)
    rec = {"t": now(), "doc": doc, "frame": frame, "layer": layer, "kind": kind, "old": old, "new": new, "key": key,
           "html": html, "note": note, **({"at": at} if at else {})}
    with cfg.changes_file.open("a", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(rec, ensure_ascii=False) + "\n")


def cmd_log(cfg, a):
    doc = cfg.doc(a.doc)
    if not a.frame:
        sys.exit("log needs --frame")
    add_row(cfg, doc, a.frame, a.layer, a.kind or "text", a.old, a.new, a.key, a.html or "todo", a.note or "")
    print(f"logged -> {cfg.changes_file}")


def cmd_catchup(cfg, a):
    rows = [(i, r) for i, r in load_rows(cfg) if r.get("html") == "todo" and (not a.doc or r.get("doc") == a.doc)]
    groups = {}
    for i, r in rows:
        groups.setdefault((r.get("doc"), r.get("frame")), []).append((i, r))
    for (doc, frame), items in groups.items():
        print(f"{doc} | {frame}  ({len(items)})")
        for i, r in items:
            what = r.get("note") or ""
            if r.get("kind") == "text":
                what = f"{short(r.get('old'))} -> {short(r.get('new'))}" + (f"  ({what})" if what else "")
            print(f"  #{i:<5} {r['t']}  {r.get('kind', ''):7} {r.get('layer') or '-'}  {what}"[:200])
    native = {}
    if cfg.native_file.exists():
        native = yaml.safe_load(cfg.native_file.read_text(encoding="utf-8")) or {}
    nat = [(d, p) for d, pages in native.items() if not a.doc or d == a.doc for p in (pages or [])]
    print(f"{len(rows)} rows for the HTML to follow in {len(groups)} frames"
          + (f"; frames made in Figma with no HTML page: {sum(len(p.get('frames') or []) for _, p in nat)}" if nat else ""))
    print("mark applied rows with: done <line numbers>, or done --doc D --frame F")


def short(v, n=50):
    if v is None:
        return "(none)"
    v = str(v).replace(" ", " ").replace("\n", " ")
    return repr(v if len(v) <= n else v[:n] + "...")


def cmd_done(cfg, a):
    f = cfg.changes_file
    if not f.exists():
        sys.exit(f"no {f}")
    want = {int(x) for x in a.lines.split(",") if x.strip()} if a.lines else set()
    if not want and not a.frame:
        sys.exit("done needs line numbers (from catchup) or --frame (with --doc)")
    lines = f.read_text(encoding="utf-8").splitlines()
    n = 0
    for i, line in enumerate(lines, 1):
        if not line.strip():
            continue
        r = json.loads(line)
        side = "html" if "html" in r else ("web" if "web" in r else "html")
        hit = i in want or (a.frame and r.get("frame") == a.frame and (not a.doc or r.get("doc") == a.doc))
        if hit and r.get(side) == "todo":
            r[side] = "done"
            lines[i - 1] = json.dumps(r, ensure_ascii=False)
            n += 1
    tmp = f.with_suffix(".jsonl.tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, f)
    print(f"{n} rows marked done in {f.name}")


# --- Figma scripts -------------------------------------------------------------------------------------------------
def fnv(s):
    """FNV-1a over UTF-16 code units, base 36: the same number as h() in the Figma scripts."""
    h = 0x811C9DC5
    b = s.encode("utf-16-le")
    for i in range(0, len(b), 2):
        h ^= b[i] | (b[i + 1] << 8)
        h = (h * 0x01000193) & 0xFFFFFFFF
    out, digits = "", "0123456789abcdefghijklmnopqrstuvwxyz"
    while True:
        h, r = divmod(h, 36)
        out = digits[r] + out
        if not h:
            return out


# Frames by key: the first word of the name ('04', '12-1') or the whole name (frame_key: name). One place can hold two
# frames when people work in the file: the visible one is used, the others are listed in `dups`.
FRAMES = r"""const pg=figma.root.children.find(p=>p.name===PAGE);if(!pg)return {error:'no page '+PAGE};await figma.setCurrentPageAsync(pg);
const keyOf=n=>KEY==='name'?n:n.split(' ')[0];const ALL={},dups={};
for(const c of pg.children)if(c.type==='FRAME'){const k=keyOf(c.name);(ALL[k]=ALL[k]||[]).push(c);}
const F={};for(const k in ALL){const v=ALL[k].filter(c=>c.visible);F[k]=(v[0]||ALL[k][0]);if(ALL[k].length>1)dups[k]=ALL[k].map(c=>c.id+(c.visible?'':' hidden'));}
const L=(k,name)=>F[k]&&F[k].findOne(x=>x.name===name);"""

# setText keeps the first run's text style and fills. With text_style_split in the config, runs matching PATTERN take
# the base style and the others take the base style + SUFFIX (one style for a script, one for Latin and figures).
SETTEXT = r"""const TSN={};for(const s of await figma.getLocalTextStylesAsync())TSN[s.name]=s;
async function setText(nd,t){
  for(const x of nd.getStyledTextSegments(['fontName']))await figma.loadFontAsync(x.fontName);
  const st=nd.getStyledTextSegments(['textStyleId','fills'])[0];
  const s0=st&&st.textStyleId?await figma.getStyleByIdAsync(st.textStyleId):null;
  nd.characters=t.split(String.fromCharCode(10)).join(String.fromCharCode(8232));
  if(s0&&SPLIT){const base=s0.name.endsWith(SPLIT.suffix)?s0.name.slice(0,-SPLIT.suffix.length):s0.name;const K=new RegExp(SPLIT.pattern);
    for(const n of [base,base+SPLIT.suffix])if(TSN[n])await figma.loadFontAsync(TSN[n].fontName);
    const s=nd.characters;let i=0,kr=null;
    for(let j=0;j<=s.length;j++){const c=s[j];const k=c===undefined?null:((c===' '||c.charCodeAt(0)===10||c.charCodeAt(0)===8232)&&j>0?kr:K.test(c));
      if(j===s.length||(kr!==null&&k!==kr)){const sty=TSN[kr?base:base+SPLIT.suffix]||TSN[base];if(sty&&j>i)await nd.setRangeTextStyleIdAsync(i,j,sty.id);i=j;}kr=k;}}
  else if(s0)await nd.setRangeTextStyleIdAsync(0,nd.characters.length,s0.id);
  if(st)nd.setRangeFills(0,nd.characters.length,st.fills);}"""

# edit.js only: every text of the named frames before the edit, so the read can return what this call changed
# (`edited`, old and new) even on a frame with no record yet.
BEFORE = r"""const BEFORE={};for(const [k] of M)if(F[k])for(const t of F[k].findAllWithCriteria({types:['TEXT']}))BEFORE[t.id]=[k,t.name,t.characters];"""

# The compact read: per frame the text layers that differ from the last record (by hash), layers new since then, layers
# gone, and a layout hash of the frame's direct children (kind, place, size, pictures; text by place only).
READ = r"""const h=s=>{let x=0x811c9dc5;for(let i=0;i<s.length;i++){x^=s.charCodeAt(i);x=Math.imul(x,0x01000193)>>>0;}return x.toString(36);};
const out={page:PAGE,frames:{},changed:[],added:[],removed:[],layout:{},missingFrames:[],dups};
if(typeof BEFORE!=='undefined'){out.edited=[];const now={};
  for(const k of Object.keys(F))if(!M||M.some(m=>m[0]===k))for(const t of F[k].findAllWithCriteria({types:['TEXT']}))now[t.id]=[k,t.name,t.characters];
  for(const id in BEFORE){const b=BEFORE[id],n=now[id];if(!n)out.edited.push([b[0],id,b[1],b[2],null]);else if(n[2]!==b[2])out.edited.push([n[0],id,n[1],b[2],n[2]]);}
  for(const id in now)if(!(id in BEFORE))out.edited.push([now[id][0],id,now[id][1],null,now[id][2]]);}
const keys=M?M.map(m=>m[0]):Object.keys(F);const known={};if(M)for(const [k,T] of M)known[k]=T;
for(const k of keys){const fr=F[k];if(!fr){out.missingFrames.push(k);continue;}out.frames[k]={name:fr.name,id:fr.id};
  const T=known[k]||{},seen=new Set();
  for(const t of fr.findAllWithCriteria({types:['TEXT']})){seen.add(t.id);
    if(!(t.id in T))out.added.push([k,t.id,t.name,t.characters]);else if(h(t.characters)!==T[t.id])out.changed.push([k,t.id,t.name,t.characters]);}
  for(const id in T)if(!seen.has(id))out.removed.push([k,id]);
  const geo=[];for(const c of fr.children){const pic=('fills' in c&&Array.isArray(c.fills))?c.fills.filter(f=>f.type==='IMAGE').map(f=>f.imageHash).join('+'):'';
    geo.push([c.name,c.type,Math.round(c.x),Math.round(c.y),c.type==='TEXT'?'':Math.round(c.width),c.type==='TEXT'?'':Math.round(c.height),pic,c.visible?'':'h'].join(':'));}
  geo.sort();out.layout[k]=h(geo.join('|'));}
return out;"""


def load_snapshot(cfg, doc):
    f = cfg.snapshot_file(doc)
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    return {"doc": doc, "frames": {}}


def save_snapshot(cfg, doc, snap):
    cfg.state.mkdir(parents=True, exist_ok=True)
    f = cfg.snapshot_file(doc)
    tmp = f.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(snap, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, f)


def frames_arg(v):
    """'4,5,12-1' -> ['04', '05', '12-1']: a bare number gets two digits, as frames are usually numbered."""
    if not v:
        return None
    return [x.strip().zfill(2) if x.strip().isdigit() else x.strip() for x in v.split(",") if x.strip()]


def figma_script(cfg, doc, frames, edit):
    snap = load_snapshot(cfg, doc)
    keys = frames or list(snap["frames"])
    M = [[k, {i: fnv(t["text"]) for i, t in snap["frames"].get(k, {}).get("texts", {}).items()}] for k in keys] if keys else None
    split = {"suffix": cfg.split["suffix"], "pattern": cfg.split["pattern"]} if cfg.split else None
    head = (f"const PAGE={json.dumps(cfg.page(doc), ensure_ascii=False)},KEY={json.dumps(cfg.frame_key)},"
            f"SPLIT={json.dumps(split, ensure_ascii=False)},"
            f"M={json.dumps(M, ensure_ascii=False, separators=(',', ':'))};\n")
    body = FRAMES + "\n"
    if edit:
        body += SETTEXT + "\n" + BEFORE + "\n\n// EDIT HERE: change layers of F['NN'] (L('NN', 'layer name') finds one by name;\n" \
                          "// setText(node, 'text') keeps its style). Read a node again right before changing it.\n\n\n"
    js = head + body + READ
    cfg.out.mkdir(parents=True, exist_ok=True)
    name = "edit.js" if edit else "read.js"
    f = cfg.out / doc / name
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(js, encoding="utf-8", newline="\n")
    print(f"{f} ({len(js)} chars, frames: {', '.join(keys) if keys else 'all on the page'})")
    print(("write the change at EDIT HERE, run it " if edit else "run it ")
          + f"with use_figma on the file, save what it returns as {cfg.out / doc / 'read.json'}, then "
          + (f"`record --doc {doc}`" if edit else f"`pull --doc {doc}`"))


def cmd_edit(cfg, a):
    doc = cfg.doc(a.doc)
    fr = frames_arg(a.frames)
    if not fr:
        sys.exit("edit needs --frames (the frames the edit touches)")
    figma_script(cfg, doc, fr, True)


def cmd_read(cfg, a):
    doc = cfg.doc(a.doc)
    figma_script(cfg, doc, frames_arg(a.frames), False)


def load_read(cfg, doc, path=None):
    f = pathlib.Path(path) if path else cfg.out / doc / "read.json"
    if not f.exists():
        sys.exit(f"no {f}: run the script with use_figma and save what it returns there")
    r = json.loads(f.read_text(encoding="utf-8"))
    if isinstance(r, dict) and "result" in r and isinstance(r["result"], dict):   # a saved tool envelope
        r = r["result"]
    if r.get("error"):
        sys.exit(f"the Figma read failed: {r['error']}")
    return r


def cmd_pull(cfg, a):
    doc = cfg.doc(a.doc)
    r = load_read(cfg, doc, a.read)
    snap = load_snapshot(cfg, doc)
    n = 0
    for k, i, name, chars in r["changed"]:
        old = snap["frames"].get(k, {}).get("texts", {}).get(i, {}).get("text")
        print(f"changed  {k} {name} ({i}): {short(old)} -> {short(chars)}")
        n += 1
    for k, i, name, chars in r["added"]:
        if k in snap["frames"]:
            print(f"new      {k} {name} ({i}): {short(chars)}")
            n += 1
    for k, i in r["removed"]:
        old = snap["frames"].get(k, {}).get("texts", {}).get(i, {})
        print(f"removed  {k} {old.get('name')} ({i}): {short(old.get('text'))}")
        n += 1
    for k, hsh in r["layout"].items():
        old = snap["frames"].get(k, {}).get("layout")
        if old and old != hsh:
            print(f"layout   {k}: places, sizes or pictures changed")
            n += 1
    fresh = [k for k in r["frames"] if k not in snap["frames"]]
    if fresh:
        print(f"no record yet for frames {', '.join(fresh)}: `record --baseline` takes them as they are")
    for k in r.get("missingFrames", []):
        print(f"frame not on the page: {k}")
    for k, v in (r.get("dups") or {}).items():
        print(f"two or more frames share {k}: {', '.join(v)} (the visible one was read)")
    print(f"{n} differences from the last record")


def cmd_record(cfg, a):
    """After edit.js or read.js: text changes become rows (html: todo), a layout change becomes a row, and the snapshot
    takes the frames read. Frames with no record yet are taken as they are, with no rows."""
    import hashlib
    doc = cfg.doc(a.doc)
    r = load_read(cfg, doc, a.read)
    snap = load_snapshot(cfg, doc)
    digest = hashlib.sha1(json.dumps(r, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    if snap.get("last_read") == digest and not a.baseline:
        sys.exit("this read was recorded already; run the script in Figma again for a new read")
    rows = 0
    base = set(r["frames"]) if a.baseline else {k for k in r["frames"] if k not in snap["frames"]}
    for k, info in r["frames"].items():
        fr = snap["frames"].setdefault(k, {"name": info["name"], "id": info["id"], "layout": None, "texts": {}})
        fr["name"], fr["id"] = info["name"], info["id"]

    def row(k, layer, old, new, note=""):
        nonlocal rows
        if old == new:
            return
        add_row(cfg, doc, snap["frames"][k]["name"], layer, "text", old, new, note=note or a.note or "")
        rows += 1

    # What this edit.js call changed: logged even on a frame taken as it is. A layer that also differs from the last
    # record before the call was changed in Figma before it: that change gets its own row.
    edited = {i: (k, name, old, new) for k, i, name, old, new in r.get("edited", [])}
    for i, (k, name, old, new) in edited.items():
        rec = snap["frames"][k]["texts"].get(i)
        if k not in base and rec is not None and rec["text"] != old:
            row(k, name, rec["text"], old, "changed in Figma before this edit")
        row(k, name, old, new, "" if new is not None else "layer removed")
    for k, i, name, chars in r["changed"] + r["added"]:
        fr = snap["frames"][k]
        if k not in base and i not in edited:
            row(k, name, fr["texts"].get(i, {}).get("text"), chars)
        fr["texts"][i] = {"name": name, "text": chars}
    for k, i in r["removed"]:
        fr = snap["frames"][k]
        if i not in fr["texts"]:
            continue
        old = fr["texts"].pop(i)
        if k not in base and i not in edited:
            row(k, old.get("name"), old.get("text"), None, "layer removed")
    moved = []
    for k, hsh in r["layout"].items():
        fr = snap["frames"][k]
        if k not in base and fr.get("layout") and fr["layout"] != hsh:
            if a.layout:
                add_row(cfg, doc, fr["name"], None, "layout", None, None, note=a.layout)
                rows += 1
            else:
                moved.append(k)
        fr["layout"] = hsh
    snap["recorded"] = now()
    snap["last_read"] = digest
    save_snapshot(cfg, doc, snap)
    if moved:
        print(f"places, sizes or pictures moved in {', '.join(moved)} (text edits inside groups can do this too); "
              f"if layout changed, log it: log --doc {doc} --frame ... --kind layout --note \"what moved\"")
    if base:
        print(f"taken as they are (no rows): {', '.join(sorted(base))}")
    print(f"recorded: {rows} rows -> {cfg.changes_file}; snapshot -> {cfg.snapshot_file(doc)}")
    for k in r.get("missingFrames", []):
        print(f"frame not on the page: {k}")
    for k, v in (r.get("dups") or {}).items():
        print(f"two or more frames share {k}: {', '.join(v)} (the visible one was read)")


# --- main ----------------------------------------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], epilog=__doc__.split("\n\n", 1)[1],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", nargs="?", choices=["lead", "log", "catchup", "done", "edit", "record", "read", "pull"])
    ap.add_argument("lines", nargs="?", help="done: line numbers from catchup, e.g. 3,5,9")
    ap.add_argument("--config", help="the project's config file (default: figma-link.yaml in the working folder)")
    ap.add_argument("--doc", help="the document, as named in the config")
    ap.add_argument("--frames", help="edit, read: frame keys, e.g. 4,5,12-1")
    ap.add_argument("--read", help="record, pull: the saved return (default: <out_dir>/<doc>/read.json)")
    ap.add_argument("--set", help="lead: figma or html")
    ap.add_argument("--reason", help="lead: why the switch changed")
    ap.add_argument("--layout", help="record: what the edit moved (layout or pictures)")
    ap.add_argument("--baseline", action="store_true", help="record: take the frames as they are, log nothing")
    for k in ("frame", "layer", "kind", "old", "new", "note", "key", "html"):
        ap.add_argument(f"--{k}")
    a = ap.parse_args()
    if not a.cmd:
        ap.print_help()
        return
    cfg = find_config(a.config)
    {"lead": cmd_lead, "log": cmd_log, "catchup": cmd_catchup, "done": cmd_done, "edit": cmd_edit,
     "record": cmd_record, "read": cmd_read, "pull": cmd_pull}[a.cmd](cfg, a)


if __name__ == "__main__":
    main()
