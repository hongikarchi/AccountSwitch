"""Figma to HTML: check the Figma side, convert fixed documents, and check what was built. The rules are in
../references/rules.md; ../SKILL.md says when to run what.

Run:
  uv run --no-project --with pyyaml --with pillow --with jsonschema python -X utf8 "<skill dir>/scripts/figma_to_html.py" <cmd> --config <project yaml>
  (`measure` and `check` open a browser: add `--with playwright`)

Commands:
  figma-js   write the scripts that run in Figma through use_figma, into the working folder:
               (no option)            read_<page>.js, the preflight read of the config's Figma page (--page for another)
               --from N               read_<page>.from<N>.js: the next part of a read that stopped at layer N
               --frames A,B           read only these frames (names or node ids), a `(derived)` copy too
               --hashes               add a hash and a layer count per top-level layer of the page (walks every layer)
               --budget BYTES         how much one part returns (use_figma fails above about 64,000 bytes)
               --shots READ.json      shots/shot_<frame>.js per frame of a saved read: the frame as a picture
               --svg NODE             heavy/svg_<node>.js: one layer exported whole as SVG
               --heavy-copy FRAME     heavy/copy_<frame>.js: a temporary copy of a frame too heavy to export
               --heavy-drop           heavy/drop.js: delete those temporary copies
  preflight  --read READ.json [--shots DIR]: rules F1-F11 on a saved read; writes the review page (exit 1 on errors).
             READ.json is the first part; the parts after it are found beside it by name
  take       PAGE EXPORT [--assets DIR] [--copy COPY.json]: store get_design_context's saved answer for a page and
             fetch its pictures (--assets: from a folder, for saved files)
  heavy      PAGE NODE FILE_OR_URL: store the whole export of a heavy layer
  convert    --read READ.json [PAGE ...]: the document pages as HTML on a fixed stage, their pictures, figma-map.json
  map        --read READ.json: the screen pages' entries of figma-map.json (ids, links, button targets, descriptions),
             and their taken pictures as originals named by layer (exit 1 when a frame is refused)
  tokens     DEFS.json [--out DIR] [--mode NAME=DEFS.json ...] [--scan PATH ...]: get_variable_defs' saved answer as
             tokens.css and tokens.ts; --mode adds another variable mode (dark=...) as the values that differ;
             --scan lists hard-coded colours and font sizes in source files
  measure    [PAGE ...]: fill each screen element's box at the three widths into figma-map.json
  check      [PAGE ...] [--offline]: post-build checks P1-P13 at the three widths; review page (exit 1 on errors)
  example    --out DIR [--run]: copy the made-up example project into DIR; --run takes it through the whole chain

Every command takes --config (the project's YAML; examples/config.yaml lists the keys), and --work / --out to name the
working and output folders when the config does not. Nothing is ever written into the skill folder.
"""
import argparse
import pathlib
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import fth_common as C  # noqa: E402
import fth_preflight as PF  # noqa: E402


def cmd_figma_js(a, cfg):
    work = C.folder(cfg, "work", a.work)
    hint = "run it with use_figma on the project's Figma file (load figma:figma-use first) and save its return as"
    if a.shots:
        for js, save in PF.shot_js(work, PF.load_read(a.shots)):
            print(f"{js}: {hint} {save}")
    elif a.svg:
        js, save = PF.svg_js(work, a.svg)
        print(f"{js}: {hint} {save}; then `heavy <page> {a.svg} {save}`")
    elif a.heavy_copy or a.heavy_drop:
        page = a.page or cfg["figma"].get("page")
        if not page:
            sys.exit("name the Figma page (the config's figma.page, or --page)")
        d = work / "heavy"
        d.mkdir(parents=True, exist_ok=True)
        if a.heavy_drop:
            js = d / "drop.js"
            js.write_text(PF.render_js("heavy_drop.js", {"page": page}), encoding="utf-8", newline="\n")
            print(f"{js}: run it with use_figma; it deletes the temporary copies and says how many are left (0)")
        else:
            js = d / f"copy_{a.heavy_copy.replace(':', '-')}.js"
            js.write_text(PF.render_js("heavy_copy.js", {"page": page, "frame": a.heavy_copy, "heavy": PF.COLLAPSE}),
                          encoding="utf-8", newline="\n")
            print(f"{js}: {hint} {js.with_suffix('.json')}. It ADDS a temporary copy of the frame to the Figma page: "
                  "read the copy with get_design_context, then run --heavy-drop in the same task.")
    else:
        only = [x.strip() for x in (a.frames or "").split(",") if x.strip()]
        js, save = PF.figma_js(cfg, work, a.page, a.start, only, a.hashes, a.budget or PF.READ_BUDGET)
        print(f"{js}: {hint} {save}")
        print("  a return too long for the conversation is saved by the tool as a file: use that file as it is. "
              "A return you save by hand is checked against its own checksum when it is loaded.")
        print("  when the read stops at the size limit, `preflight` names the next command (figma-js --from N)")


def cmd_preflight(a, cfg):
    work = C.folder(cfg, "work", a.work)
    n = PF.preflight(cfg, a.read, a.shots, C.folder(cfg, "report", a.report or work / "reports"))
    if n["blocked"]:
        print("not converted until fixed or accepted as an exception: " + ", ".join(n["blocked"]))
    return 1 if n["error"] else 0


def cmd_take(a, cfg):
    import fth_convert as V
    r = V.take(cfg, C.folder(cfg, "work", a.work), a.page, a.export, a.assets, a.copy)
    return 1 if r["failed"] else 0


def cmd_heavy(a, cfg):
    import fth_convert as V
    V.heavy(cfg, C.folder(cfg, "work", a.work), a.page, a.node, a.source)


def cmd_convert(a, cfg):
    import fth_convert as V
    r = V.convert(cfg, a.read, C.folder(cfg, "work", a.work), C.folder(cfg, "out", a.out), a.pages or None)
    for f in r["files"]:
        print(f"written: {f}")
    if r["map"]:
        print(f"map: {r['map']}")
    for page, notes in r["notes"].items():
        for t in notes:
            print(f"  {page}: {t}")
    for page, why in r["refused"].items():
        print(f"NOT CONVERTED {page}:")
        for t in why:
            print(f"  {t}")
    if not r["built"] and not r["refused"]:
        print("nothing to convert: the config names no `kind: document` page found in the read")
    return 1 if r["refused"] else 0


def cmd_map(a, cfg):
    import fth_convert as V
    out = C.folder(cfg, "out", a.out)
    work = C.folder(cfg, "work", a.work) if (a.work or cfg.get("work")) else None
    pages = V.screen_map(cfg, a.read, out, work)
    for p in pages:
        print(f"{p['name']}: {len(p['elements'])} elements -> {p['html']}")
        for e in p["elements"]:
            print(f"  #{e['id']:<24} {e['role']:<8} {e['node']}" + (f"  href={e['href']}" if e["href"] else "")
                  + (f"  data-target={e['target']}" if e.get("target") else "")
                  + (f"  alt={e['alt']!r}" if e["alt"] is not None else ""))
    for page, notes in pages.notes.items():
        for t in notes:
            print(f"  {page}: {t}")
    for pic in pages.pictures:
        size = f" ({pic['size'][0]} x {pic['size'][1]} px)" if pic["size"] else ""
        print(f"  picture of {pic['page']}: {pic['file']}{size}")
    if pages.pictures:
        print(f"  these are originals: run the media-to-web skill on {work / 'originals'} with --out {out / 'media'}")
    for page, why in pages.refused.items():
        print(f"NOT MAPPED {page}:")
        for t in why:
            print(f"  {t}")
    for name in pages.unknown:
        print(f"not mapped, the config does not say its kind: {name}")
    if not pages and not pages.refused:
        print("no `kind: screen` page of the config found in the read")
    elif pages:
        print(f"map: {out / 'figma-map.json'}")
    return 1 if pages.refused else 0


def cmd_tokens(a, cfg):
    import fth_tokens as T
    out = C.folder(cfg, "out", a.out) / "styles" if not a.out else C.folder(cfg, "out", a.out)
    modes = {}
    for m in a.mode:
        name, sep, path = m.partition("=")
        if not sep or not name.strip() or not path.strip():
            sys.exit(f"--mode {m}: write it as <name>=<file>, for example dark=variables_dark.json")
        modes[name.strip()] = path.strip()
    r = T.write(a.defs, out, cfg, modes)
    print(f"{r['count']} tokens -> {r['css']}, {r['ts']}")
    for name, m in r["modes"].items():
        print(f"  mode {name}: {m['count']} values differ" + (f"; not in the first answer, left out: {', '.join(m['extra'])}" if m["extra"] else ""))
    for s in r["skipped"]:
        print(f"  not converted, add by hand: {s['figma']} = {s['value']} ({s['why']})")
    for c in r["collisions"]:
        print(f"  name collision on {c['css']}: kept {c['kept']}, left out {c['dropped']}")
    rows = T.scan(a.scan, r["tokens"]) if a.scan else []
    for row in rows:
        print(f"  {row['file']}:{row['line']} {row['value']} -> {row['token'] or 'no token: propose one or use the nearest'}")
    if a.scan:
        print(f"scan: {len(rows)} hard-coded colours or font sizes (other lengths, such as widths and gaps, are not looked at)")
    return 1 if r["collisions"] else 0


def cmd_measure(a, cfg):
    import fth_check as K
    print(f"map: {K.measure(cfg, C.folder(cfg, 'out', a.out), a.pages or None)}")


def cmd_check(a, cfg):
    import fth_check as K
    site = C.folder(cfg, "out", a.out)
    report = C.folder(cfg, "report", a.report or (C.folder(cfg, "work", a.work) / "reports"))
    n = K.check(cfg, site, report, a.pages or None, offline=a.offline)
    return 1 if n["error"] else 0


def cmd_example(a, cfg):
    import fth_example as X
    dst = C.folder({}, "out", a.out)
    X.setup(dst)
    print(f"example project: {dst} (config: {dst / 'config.yaml'})")
    if a.run:
        return X.run(dst, offline=True)
    print("take it through the chain with: example --out <the same folder> --run")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="figma_to_html.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")

    def add(name, **kw):
        p = sub.add_parser(name, **kw)
        p.add_argument("--config", help="the project's YAML (examples/config.yaml lists the keys)")
        p.add_argument("--work", help="the working folder (default: the config's `work`)")
        p.add_argument("--out", help="the output folder (default: the config's `out`)")
        return p
    p = add("figma-js", help="write the scripts that run in Figma")
    p.add_argument("--page", help="the Figma page's name (default: the config's figma.page)")
    p.add_argument("--from", dest="start", type=int, default=0, metavar="N", help="the next part of a read that stopped at layer N")
    p.add_argument("--frames", metavar="A,B", help="read only these frames (names or node ids), comma separated")
    p.add_argument("--hashes", action="store_true", help="a hash and a layer count per top-level layer of the page")
    p.add_argument("--budget", type=int, metavar="BYTES", help=f"bytes one part of the read returns (default {PF.READ_BUDGET})")
    p.add_argument("--shots", metavar="READ", help="a saved read: write one picture script per frame")
    p.add_argument("--svg", metavar="NODE", help="a layer's node id: write the script that exports it whole as SVG")
    p.add_argument("--heavy-copy", metavar="FRAME", help="a frame's node id: write the temporary-copy script")
    p.add_argument("--heavy-drop", action="store_true", help="write the script that deletes the temporary copies")
    p = add("preflight", help="apply rules F1-F11 to a saved read")
    p.add_argument("--read", required=True, help="the saved return of read_<page>.js")
    p.add_argument("--shots", help="a folder of saved frame pictures, for the cropped pictures")
    p.add_argument("--report", help="the folder the run folder is made in (default: <work>/reports)")
    p = add("take", help="store a page's saved get_design_context answer and fetch its pictures")
    p.add_argument("page")
    p.add_argument("export", help="the saved answer (the code as text, or the saved tool result)")
    p.add_argument("--assets", help="take the pictures from this folder by file name, instead of fetching them")
    p.add_argument("--copy", help="what heavy_copy.js returned, when the answer was read from a temporary copy")
    p = add("heavy", help="store the whole export of a heavy layer")
    p.add_argument("page")
    p.add_argument("node")
    p.add_argument("source", help="an SVG or PNG file, what svg_<node>.js returned, or an address")
    p = add("convert", help="document pages as HTML on a fixed stage")
    p.add_argument("--read", required=True)
    p.add_argument("pages", nargs="*")
    p = add("map", help="the screen pages' entries of figma-map.json")
    p.add_argument("--read", required=True)
    p = add("tokens", help="get_variable_defs' saved answer as tokens.css and tokens.ts")
    p.add_argument("defs")
    p.add_argument("--mode", action="append", default=[], metavar="NAME=DEFS", help="another variable mode: its name and the saved answer read with that mode set")
    p.add_argument("--scan", nargs="+", metavar="PATH", help="source files or folders to scan for hard-coded values")
    p = add("measure", help="fill the screen elements' boxes into figma-map.json")
    p.add_argument("pages", nargs="*")
    p = add("check", help="post-build checks at the three widths")
    p.add_argument("pages", nargs="*")
    p.add_argument("--report", help="the folder the run folder is made in (default: <work>/reports)")
    p.add_argument("--offline", action="store_true", help="load nothing from other hosts")
    p = add("example", help="copy the made-up example project")
    p.add_argument("--run", action="store_true", help="take the example through the whole chain")
    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_help()
        return 0
    if a.cmd == "example":
        return cmd_example(a, None) or 0
    cfg = C.load_config(a.config)
    return {"figma-js": cmd_figma_js, "preflight": cmd_preflight, "take": cmd_take, "heavy": cmd_heavy,
            "convert": cmd_convert, "map": cmd_map, "tokens": cmd_tokens, "measure": cmd_measure,
            "check": cmd_check}[a.cmd](a, cfg) or 0


if __name__ == "__main__":
    sys.exit(main())
