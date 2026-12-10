"""The made-up example project (../examples): a three-page deck and one screen, with saved files in the shape Figma's
tools answer with, so the whole chain runs with no Figma file: preflight -> take -> convert -> map -> tokens ->
measure -> check. A second, faulty project plants a page-wide link and a picture without a name, which the checks
must catch. A third project, live-screen, is a screen as it came out of Figma: the read in two parts, the two
variable answers (light and dark), the export, and the page built from them. Its faulty frame holds five planted
faults, which preflight must list and `map` must refuse.

The saved files of the first two projects were written by hand for this example; those of live-screen came out of
Figma's tools on 2026-12-10. The skill's bundle holds text only, so the example's pictures (PNG, WebP) and the
frames' pictures are drawn here when the example is copied out.
"""
import json
import pathlib
import shutil
import sys

sys.dont_write_bytecode = True

import fth_common as C  # noqa: E402
import fth_preflight as PF  # noqa: E402

EXAMPLES = C.SKILL / "examples"
DECK = ("cover", "plan", "contact")
LIVE = "live-screen"
LIVE_READ = "read_f2h-screen.json"
LIVE_PICTURE = "37d03da762faf4e8.png"     # the name Figma's export gave the screen's one picture


def _picture(path, size, a, b, shape):
    """A plain made-up picture: a two-colour gradient with one shape, the same bytes every time."""
    from PIL import Image, ImageDraw
    w, h = size
    grad = Image.linear_gradient("L").resize((w, h))
    im = Image.composite(Image.new("RGB", size, a), Image.new("RGB", size, b), grad)
    d = ImageDraw.Draw(im)
    if shape == "hill":
        d.polygon([(0, h), (0, h * 0.7), (w * 0.45, h * 0.45), (w, h * 0.75), (w, h)], fill=(70, 96, 84))
        d.rectangle([w * 0.38, h * 0.36, w * 0.62, h * 0.5], fill=(233, 196, 106))
    else:
        d.ellipse([w * 0.3, h * 0.3, w * 0.7, h * 0.7], fill=(233, 196, 106))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def pictures(dst):
    _picture(dst / "assets" / "hero.png", (1440, 1600), (214, 226, 233), (244, 241, 234), "hill")
    _picture(dst / "assets" / "mark.png", (400, 400), (31, 42, 46), (31, 42, 46), "dot")
    _picture(dst / "assets" / "home-hero.png", (2752, 960), (233, 196, 106), (214, 226, 233), "hill")
    _picture(dst / "faulty" / "assets" / "photo.png", (1280, 960), (214, 226, 233), (244, 241, 234), "hill")
    _picture(dst / LIVE / "assets" / LIVE_PICTURE, (1120, 800), (244, 190, 140), (96, 120, 160), "hill")


def shots(read_path, folder, scale=0.5):
    """A drawn picture of each frame of a saved read, from its layers' boxes and colours: it stands in for the frame's
    screenshot (shot_<frame>.js), so the review page can show where each finding is."""
    from PIL import Image, ImageDraw
    read = PF.load_read(read_path)
    folder.mkdir(parents=True, exist_ok=True)
    for F in read["frames"]:
        im = Image.new("RGB", (round(F["w"] * scale), round(F["h"] * scale)), "#ffffff")
        d = ImageDraw.Draw(im)
        for lay in [F] + F["layers"]:
            if not lay.get("box") or lay.get("vis") is False:
                continue
            x, y, w, h = (v * scale for v in lay["box"])
            fills = lay.get("fills") if isinstance(lay.get("fills"), list) else []
            solid = next((p for p in fills if p.get("t") == "SOLID" and p.get("a", 1) > 0), None)
            if lay["type"] == "TEXT":
                d.rectangle([x, y + h * 0.25, x + min(w, lay["text"]["n"] * lay["text"]["max"] * scale * 0.9), y + h * 0.75],
                            fill=solid["c"] if solid else "#888888")
            elif any(p.get("t") == "IMAGE" for p in fills):
                d.rectangle([x, y, x + w, y + h], fill="#c9d3d8", outline="#7b8a91")
                d.line([x, y, x + w, y + h], fill="#7b8a91")
                d.line([x + w, y, x, y + h], fill="#7b8a91")
            elif solid:
                d.rectangle([x, y, x + w, y + h], fill=solid["c"])
            elif lay.get("sub") or lay.get("strokes"):
                d.rectangle([x, y, x + w, y + h], outline="#1f2a2e")
        im.save(folder / f"shot_{F['id'].replace(':', '-')}.png")


def setup(dst):
    """Copy the example into `dst` and draw what a text-only bundle cannot carry."""
    dst = pathlib.Path(dst)
    shutil.copytree(EXAMPLES, dst, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"))
    pictures(dst)
    shots(dst / "read_pavilion.json", dst / "work" / "shots")
    shots(dst / "faulty" / "read_faulty.json", dst / "faulty" / "work" / "shots")
    # the screen page, as the agent would have built it on the screen path
    shutil.copytree(dst / "screen", dst / "site", dirs_exist_ok=True)
    (dst / "site" / "media").mkdir(parents=True, exist_ok=True)
    shutil.copy2(dst / "assets" / "home-hero.png", dst / "site" / "media" / "home-hero.png")
    # the live screen: the page as it was built, and the two web versions the media-to-web skill made of its picture
    from PIL import Image
    live = dst / LIVE
    shots(live / LIVE_READ, live / "work" / "shots")
    shutil.copytree(live / "screen", live / "site", dirs_exist_ok=True)
    (live / "site" / "media").mkdir(parents=True, exist_ok=True)
    im = Image.open(live / "assets" / LIVE_PICTURE)
    im.save(live / "site" / "media" / "hero-desk.full.webp")
    im.resize((480, 343)).save(live / "site" / "media" / "hero-desk.thumb.webp")
    return dst


def run(dst, offline=True, browser=True):
    """The chain on the example, and on the faulty project. Prints one line per step with what was expected.
    Returns 0 when every step did what the example is for."""
    import fth_convert as V
    import fth_tokens as T
    dst = pathlib.Path(dst)
    steps = []

    def step(name, ok, said):
        steps.append((name, ok, said))

    cfg = C.load_config(dst / "config.yaml")
    work, out = cfg["work"], cfg["out"]
    read = dst / "read_pavilion.json"
    n = PF.preflight(cfg, read, work / "shots", work / "reports")
    step("preflight (clean project)", n["error"] == 0, f"{n['error']} errors, {n['warn']} warnings")
    for page in DECK:
        V.take(cfg, work, page, dst / "export" / f"{page}.jsx", assets_dir=dst / "assets")
    r = V.convert(cfg, read, work, out)
    step("convert (three document pages)", r["built"] == list(DECK) and not r["refused"], f"built {r['built']}, refused {list(r['refused'])}")
    pages = V.screen_map(cfg, read, out)
    step("map (the screen page)", [p["name"] for p in pages] == ["home"], f"{sum(len(p['elements']) for p in pages)} elements")
    t = T.write(dst / "variables.json", out / "styles", cfg)
    step("tokens", t["count"] > 0 and not t["collisions"], f"{t['count']} tokens, {len(t['skipped'])} left for a person")
    if browser:
        import fth_check as K
        K.measure(cfg, out)
        home = next(p for p in C.read_map(out / "figma-map.json")["pages"] if p["name"] == "home")
        step("measure (boxes at three widths)", all(e["box"][w] for e in home["elements"] for w in C.WIDTHS), "every screen element has a box")
        n = K.check(cfg, out, work / "reports", offline=offline)
        step("check (clean project)", n["error"] == 0, f"{n['error']} errors, {n['warn']} warnings")

    bad = C.load_config(dst / "faulty" / "config.yaml")
    strict = C.load_config(dst / "faulty" / "config.yaml", exceptions=[])
    bread = dst / "faulty" / "read_faulty.json"
    n = PF.preflight(strict, bread, bad["work"] / "shots", bad["work"] / "reports")
    found = _rules(n["run"])
    step("preflight (planted faults)", {"F2", "F3", "F5"} <= found, f"caught {sorted(found)}")
    V.take(bad, bad["work"], "trap", dst / "faulty" / "export" / "trap.jsx", assets_dir=dst / "faulty" / "assets")
    r = V.convert(strict, bread, bad["work"], bad["out"])
    step("convert refuses the faulty page", "trap" in r["refused"], f"refused {list(r['refused'])}")
    r = V.convert(bad, bread, bad["work"], bad["out"])
    page = (bad["out"] / "index.html").read_text(encoding="utf-8") if r["built"] else ""
    step("convert with the faults accepted makes no invisible link", r["built"] == ["trap"] and "ghost" in page and 'href="https://example.com/ghost"' not in page,
         "link:ghost is a plain box")
    if browser:
        n = K.check(bad, bad["out"], bad["work"] / "reports", offline=offline)
        found = _rules(n["run"])
        step("check (planted faults)", {"P1", "P3", "P11"} <= found, f"caught {sorted(found)}")

    # the live screen: a read in two parts, a clean frame and its faulty copy
    lv = C.load_config(dst / LIVE / "config.yaml")
    lread = dst / LIVE / LIVE_READ
    n = PF.preflight(lv, lread, lv["work"] / "shots", lv["work"] / "reports")
    found = _items(n["run"])
    step("preflight (live screen, the clean frame)", not found.get("home"), f"{len(found.get('home', []))} findings")
    bad = set(found.get("home-faulty", []))
    step("preflight (live screen, five planted faults)",
         {("F1", "error"), ("F2", "error"), ("F5", "error"), ("F3", "warn"), ("F7", "warn"), ("F8", "warn"), ("F9", "warn")} <= bad,
         f"caught {sorted(r for r, _ in bad)}")
    V.take(lv, lv["work"], "home", dst / LIVE / "export" / "home.jsx", assets_dir=dst / LIVE / "assets")
    pages = V.screen_map(lv, lread, lv["out"], lv["work"])
    step("map (live screen) refuses the faulty frame", [p["name"] for p in pages] == ["home"] and "home-faulty" in pages.refused
         and [p["name"] for p in pages.pictures] == ["hero-desk"],
         f"{sum(len(p['elements']) for p in pages)} elements, refused {list(pages.refused)}")
    t = T.write(dst / LIVE / "variables.json", lv["out"] / "styles", lv, {"dark": dst / LIVE / "variables_dark.json"})
    left = T.scan([lv["out"] / "styles" / "site.css", lv["out"] / "index.html"], t["tokens"])
    step("tokens (live screen, light and dark)", t["count"] > 0 and t["modes"]["dark"]["count"] > 0 and not left,
         f"{t['count']} tokens, {t['modes']['dark']['count']} differ in dark, {len(left)} values hard-coded")
    if browser:
        K.measure(lv, lv["out"])
        n = K.check(lv, lv["out"], lv["work"] / "reports", offline=offline)
        step("check (live screen)", n["error"] == 0 and n["warn"] == 0, f"{n['error']} errors, {n['warn']} warnings")

    print("\n=== the example ===")
    for name, ok, said in steps:
        print(f"{'ok  ' if ok else 'FAIL'} {name}: {said}")
    return 0 if all(ok for _, ok, _ in steps) else 1


def _items(run_dir):
    """{page: [(rule, level)]} of a run's result.json."""
    d = json.loads((pathlib.Path(run_dir) / "result.json").read_text(encoding="utf-8"))
    return {r["page"]: [(it["rule"], it["level"]) for it in r["items"]] for r in d["rows"]}


def _rules(run_dir):
    """The rules with an error in a run's result.json."""
    d = json.loads((pathlib.Path(run_dir) / "result.json").read_text(encoding="utf-8"))
    return {it["rule"] for r in d["rows"] for it in r["items"] if it["level"] == "error"}
