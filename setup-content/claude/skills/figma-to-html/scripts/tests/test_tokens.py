"""Tests for fth_tokens.py: the answer of get_variable_defs is read in each saved form, names and units follow the
rules, what is not understood is listed and never guessed, the same answer gives the same bytes, and the scan tells
a hard-coded value that has a token from one that has none.

Runs as a plain script or under pytest (-B and -p no:cacheprovider: nothing is left in the skill folder):
  uv run --no-project --with pyyaml --with pytest python -X utf8 -B -m pytest -p no:cacheprovider \
      "<skill dir>/scripts/tests/test_tokens.py" -q
Every input is built here or in a temporary folder; nothing is written into the skill folder.
"""
import json
import pathlib
import random
import sys
import tempfile

sys.dont_write_bytecode = True
TESTS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent))
import fth_common  # noqa: E402
import fth_tokens as ft  # noqa: E402

DEFS = {
    "color/text/primary": "#1A1A1A",
    "color/bg/page": "#ffffff",
    "spacing/4": "16",
    "spacing/10": "40",
    "radius/md": "8",
    "opacity/muted": "0.6",
    "font/weight/bold": "700",
    "heading/h1": 'Font(family: "Inter", style: Bold, size: 48, weight: 700, lineHeight: 56, letterSpacing: -1)',
    "shadow/card": "Effect(type: DROP_SHADOW, color: #00000040, offset: (0, 4), radius: 12, spread: 0)",
}
BANDS = {"phone_max": 599, "pad_max": 1023}


def _save(folder, data, name="defs.json"):
    f = pathlib.Path(folder) / name
    f.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return f


def _exits(fn, *args):
    try:
        fn(*args)
    except SystemExit as e:
        return str(e)
    raise AssertionError(f"{fn.__name__} accepted {args}")


def _by_css(toks):
    return {t["css"]: t for t in toks}


def test_three_input_wrappers():
    with tempfile.TemporaryDirectory() as t:
        plain = ft.load_defs(_save(t, DEFS, "a.json"))
        assert plain == DEFS and list(plain) == list(DEFS)            # the file's order
        assert ft.load_defs(_save(t, {"result": DEFS}, "b.json")) == DEFS
        parts = [{"type": "text", "text": json.dumps(DEFS)}]
        assert ft.load_defs(_save(t, parts, "c.json")) == DEFS
        assert ft.load_defs(_save(t, {"content": parts, "isError": False}, "d.json")) == DEFS
        assert ft.load_defs(_save(t, {"result": "#fff"}, "e.json")) == {"result": "#fff"}   # a variable, not a wrapper
        assert ft.load_defs(_save(t, {"spacing/4": 16}, "f.json")) == {"spacing/4": "16"}


def test_other_input_is_an_error():
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        assert "get_variable_defs" in _exits(ft.load_defs, _save(t, [1, 2, 3], "a.json"))
        assert "get_variable_defs" in _exits(ft.load_defs, _save(t, [{"type": "text", "text": "No variables"}], "b.json"))
        assert "color/x" in _exits(ft.load_defs, _save(t, {"color/x": {"r": 1}}, "c.json"))
        assert "holds no variable" in _exits(ft.load_defs, _save(t, {}, "d.json"))
        (t / "e.json").write_text("not json", encoding="utf-8")
        assert "not JSON" in _exits(ft.load_defs, t / "e.json")
        assert "no file" in _exits(ft.load_defs, t / "missing.json")


def test_names_without_and_with_prefix():
    toks = ft.tokens(DEFS)
    one = _by_css(toks)["--color-text-primary"]
    assert one == {"figma": "color/text/primary", "css": "--color-text-primary", "path": ["color", "text", "primary"],
                   "value": "#1a1a1a", "kind": "color", "ts": "#1a1a1a"}, one
    assert [t["figma"] for t in toks] == sorted((t["figma"] for t in toks), key=ft._natural)
    ts = ft.render_ts(toks)
    assert "export const tokens = {" in ts and ts.rstrip().endswith("as const;")
    assert "    text: {\n      primary: '#1a1a1a',\n    }," in ts, ts

    acme = ft.tokens(DEFS, "acme")
    assert "--acme-color-text-primary" in _by_css(acme)
    assert _by_css(acme)["--acme-color-text-primary"]["path"] == ["color", "text", "primary"]
    assert all(t["css"].startswith("--acme-") for t in acme)
    assert "  --acme-color-text-primary: #1a1a1a;\n" in ft.render_css(acme)
    assert "export const acme = {\n" in ft.render_ts(acme, "acme")
    assert "export const myBrand = {" in ft.render_ts(ft.tokens(DEFS, "My Brand"), "My Brand")
    assert "TypeScript export" in _exits(ft.render_ts, [], "class")


def test_segments_that_are_not_plain():
    toks = ft.tokens({"Color/Text Primary": "#111", "spacing/2.5": "10", "색/기본": "#222222"})
    css = _by_css(toks)
    assert set(css) == {"--color-text-primary", "--spacing-2-5", "--색-기본"}, set(css)
    ts = ft.render_ts(toks)
    assert "'text-primary': '#111'," in ts and "'2-5': 10," in ts and "'색': {" in ts, ts


def test_a_name_that_already_is_a_css_property_is_kept():
    # A variable whose code syntax is set comes as `var(--x)`; a design system's own name may be `--x`. Either is the
    # property the code already uses: taken as it is, no prefix, never `--var-x` (issue #158, item 6).
    defs = {"var(--color-accent)": "#E9C46A", "--space-4": "16", "--opacity-muted": "0.6", "var(--colorBrand)": "#000",
            "color/text/primary": "#111111"}
    css = _by_css(ft.tokens(defs, "ex"))
    assert set(css) == {"--color-accent", "--space-4", "--opacity-muted", "--colorBrand", "--ex-color-text-primary"}, set(css)
    assert css["--color-accent"]["path"] == ["color-accent"] and css["--color-accent"]["value"] == "#e9c46a"
    assert css["--space-4"]["value"] == "16px" and css["--opacity-muted"]["value"] == "0.6"   # its words decide the unit
    ts = ft.render_ts(ft.tokens(defs, "ex"), "ex")
    assert "  'color-accent': '#e9c46a',\n" in ts and "  colorBrand: '#000',\n" in ts, ts
    # The same name twice, once as a CSS name and once as a Figma name: a collision, the first kept.
    both = ft.tokens({"var(--color-accent)": "#e9c46a", "color/accent": "#000000"})
    assert [t["css"] for t in both] == ["--color-accent"] and both.collisions[0]["dropped"] == "color/accent"
    # The shared function, as the document converter calls it with the names Figma's export writes.
    assert ft.css_name("--color/bg/accent", "ex") == ("--ex-color-bg-accent", ["color", "bg", "accent"])
    assert ft.css_name("var(--color-accent, #e9c46a)", "ex") == ("--color-accent", ["color-accent"])
    assert ft.css_name("--", "ex") == (None, []) and ft.css_name("var(--)") == (None, [])


def test_px_and_unitless():
    css = _by_css(ft.tokens(DEFS))
    assert (css["--spacing-4"]["value"], css["--spacing-4"]["kind"], css["--spacing-4"]["ts"]) == ("16px", "length", 16)
    assert css["--radius-md"]["value"] == "8px"
    assert (css["--opacity-muted"]["value"], css["--opacity-muted"]["kind"]) == ("0.6", "number")
    assert (css["--font-weight-bold"]["value"], css["--font-weight-bold"]["ts"]) == ("700", 700)
    ts = ft.render_ts(ft.tokens(DEFS))
    assert "'4': 16," in ts and "muted: 0.6," in ts and "bold: 700," in ts and "px" not in ts.split("heading")[0], ts
    assert ts.index("'4': 16") < ts.index("'10': 40")                # numbers in a name sort by size

    more = _by_css(ft.tokens({"size/lg": "1.5rem", "width/half": "50%", "opacity/x": "0.6000000238", "gap/s": "4.0"}))
    assert [more[k]["value"] for k in ("--size-lg", "--width-half", "--opacity-x", "--gap-s")] == \
        ["1.5rem", "50%", "0.6", "4px"], more
    assert more["--size-lg"]["ts"] == "1.5rem"

    own = _by_css(ft.tokens(DEFS, unitless=["spacing"]))             # the project's list replaces the default
    assert own["--spacing-4"]["value"] == "16" and own["--opacity-muted"]["value"] == "0.6px"


def test_font_composite():
    toks = ft.tokens(DEFS)
    css = ft.render_css(toks)
    for line in ('--heading-h1: 700 48px/56px "Inter";', '--heading-h1-font-family: "Inter";',
                 "--heading-h1-font-size: 48px;", "--heading-h1-font-weight: 700;", "--heading-h1-line-height: 56px;",
                 "--heading-h1-letter-spacing: -1px;"):
        assert f"  {line}\n" in css, line
    kinds = [(t["css"], t["kind"]) for t in toks if t["figma"] == "heading/h1"]
    assert kinds[0] == ("--heading-h1", "font") and all(k == "composite-part" for _, k in kinds[1:]), kinds
    assert [c for c, _ in kinds[1:]] == ["--heading-h1-font-family", "--heading-h1-font-size",
                                         "--heading-h1-font-weight", "--heading-h1-line-height",
                                         "--heading-h1-letter-spacing"]
    ts = ft.render_ts(toks)
    assert ("    h1: {\n      fontFamily: 'Inter',\n      fontSize: 48,\n      fontWeight: 700,\n      lineHeight: 56,\n"
            "      letterSpacing: -1,\n    },") in ts, ts


def test_font_parts_missing_or_with_units():
    toks = ft.tokens({"body/md": "Font(family: Noto Sans KR, size: 16, lineHeight: 150%, letterSpacing: -1%)",
                      "label/sm": "Font(size: 12, weight: 500)"})
    css = _by_css(toks)
    assert css["--body-md"]["value"] == '16px/150% "Noto Sans KR"'
    assert css["--body-md-line-height"]["value"] == "150%"
    assert css["--body-md-letter-spacing"]["value"] == "-0.01em"      # Figma's percent of the font size
    assert "--body-md-font-weight" not in css                         # a part that is not there is left out
    assert "--label-sm" not in css and css["--label-sm-font-size"]["value"] == "12px"   # no family: no shorthand
    assert "fontFamily" not in ft.render_ts(toks).split("label")[1]

    odd = ft.tokens({"title/x": "Font(family: \"Inter\", size: big)"})
    assert not odd and odd.skipped[0]["figma"] == "title/x", odd.skipped   # a part that cannot be read: not guessed


def test_effect_is_skipped_and_listed():
    toks = ft.tokens(DEFS)
    assert toks.skipped == [{"figma": "shadow/card", "value": DEFS["shadow/card"],
                             "why": "Effect(...) is not converted"}], toks.skipped
    assert not [t for t in toks if "shadow" in t["css"]]
    css = ft.render_css(toks)
    assert f"  /* not converted, add by hand: shadow/card = {DEFS['shadow/card']} */\n" in css, css
    assert "--shadow" not in css and "shadow" not in ft.render_ts(toks)
    other = ft.tokens({"flag/on": "true", "note/x": "a */ b", "grid/main": "Grid(columns: 12)"})
    assert [s["figma"] for s in other.skipped] == ["flag/on", "grid/main"] and len(other) == 1
    assert "*/ b" not in ft.render_css([], skipped=[{"figma": "x", "value": "a */ b"}]).split(":root")[1][:-6]


def test_collision_keeps_the_first():
    toks = ft.tokens({"color/text-primary": "#111111", "color/text/primary": "#222222", "Color/Text Primary": "#333333"})
    assert [(t["figma"], t["value"]) for t in toks] == [("color/text-primary", "#111111")]
    assert [(c["css"], c["kept"], c["dropped"]) for c in toks.collisions] == [      # listed by name, like the tokens
        ("--color-text-primary", "color/text-primary", "Color/Text Primary"),
        ("--color-text-primary", "color/text-primary", "color/text/primary")], toks.collisions
    css = ft.render_css(toks)
    assert css.count("--color-text-primary:") == 1 and "#222222" not in css
    assert "collision, left out: color/text/primary would also be --color-text-primary; kept color/text-primary" in css

    group = ft.tokens({"color/text": "#111111", "color/text/primary": "#222222"})   # a value and a group in TypeScript
    assert [t["css"] for t in group] == ["--color-text"] and group.collisions[0]["dropped"] == "color/text/primary"
    part = ft.tokens({"heading/h1/font-size": "40", "heading/h1": DEFS["heading/h1"]})
    assert [t["figma"] for t in part] == ["heading/h1/font-size"] and part.collisions[0]["dropped"] == "heading/h1"


def test_breakpoints():
    toks = ft.tokens(DEFS)
    assert "export const breakpoints = { pad: 600, pc: 1024 } as const;\n" in ft.render_ts(toks, bands=BANDS)
    head = ft.render_css(toks, BANDS).split(":root")[0]
    assert "pad from 600px, pc from 1024px" in head and "Generated" in head
    own = {"phone_max": 479, "pad_max": 899}
    assert "{ pad: 480, pc: 900 }" in ft.render_ts(toks, bands=own)
    assert "pad from 480px, pc from 900px" in ft.render_css(toks, own)
    assert ft.render_ts(toks) == ft.render_ts(toks, bands=BANDS)      # without bands: the defaults of fth_common


def test_write_and_same_bytes():
    plain = {k: v for k, v in DEFS.items()}
    keys = list(plain)
    random.Random(7).shuffle(keys)
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        cfg = fth_common.load_config(token_prefix="acme")
        a = ft.write(_save(t, plain, "a.json"), t / "one", cfg)
        b = ft.write(_save(t, plain, "a.json"), t / "two", cfg)
        c = ft.write(_save(t, {k: plain[k] for k in keys}, "c.json"), t / "three", cfg)   # another order in the file
        assert a["css"] == t / "one" / "tokens.css" and a["ts"] == t / "one" / "tokens.ts"
        for key in ("css", "ts"):
            data = a[key].read_bytes()
            assert data == b[key].read_bytes() == c[key].read_bytes(), key
            assert b"\r" not in data and data.endswith(b"\n") and data.decode("utf-8")
        assert a["count"] == len(a["tokens"]) == a["css"].read_text(encoding="utf-8").count("\n  --acme-") == 13
        assert [s["figma"] for s in a["skipped"]] == ["shadow/card"] and a["collisions"] == []
        assert "export const acme = {" in a["ts"].read_text(encoding="utf-8")

        cfg = fth_common.load_config(tokens={"unitless": ["radius"]}, bands={"phone_max": 479, "pad_max": 899})
        d = ft.write(_save(t, plain, "a.json"), t / "four", cfg)
        css = d["css"].read_text(encoding="utf-8")
        assert "--radius-md: 8;" in css and "--opacity-muted: 0.6px;" in css and "pad from 480px" in css


DARK = dict(DEFS, **{"color/text/primary": "#F5F5F5", "color/bg/page": "#101010", "opacity/muted": "0.8",
                     "heading/h1": 'Font(family: "Inter", style: Bold, size: 48, weight: 600, lineHeight: 56, letterSpacing: -1)',
                     "color/only-in-dark": "#ff0000"})


def test_another_mode_is_the_values_that_differ():
    toks = ft.tokens(DEFS, "acme")
    rows, extra = ft.mode_rows(toks, ft.tokens(DARK, "acme"))
    assert {t["css"]: t["value"] for t in rows} == {
        "--acme-color-text-primary": "#f5f5f5", "--acme-color-bg-page": "#101010", "--acme-opacity-muted": "0.8",
        "--acme-heading-h1": '600 48px/56px "Inter"', "--acme-heading-h1-font-weight": "600"}
    assert extra == ["color/only-in-dark"]                 # a mode changes values, never the set of names
    assert ft.mode_rows(toks, ft.tokens(DEFS, "acme")) == ([], [])
    css = ft.render_css(toks, BANDS, modes={"Dark": rows})
    head, _, block = css.partition(':root[data-mode="dark"] {')
    assert head.count("--acme-") == len(toks) and "data-mode" not in ft.render_css(toks, BANDS)
    assert [ln.strip() for ln in block.strip().splitlines()] == [
        "--acme-color-bg-page: #101010;", "--acme-color-text-primary: #f5f5f5;", '--acme-heading-h1: 600 48px/56px "Inter";',
        "--acme-heading-h1-font-weight: 600;", "--acme-opacity-muted: 0.8;", "}"]
    assert "--acme-spacing-4" not in block and "only-in-dark" not in css
    ts = ft.render_ts(toks, "acme", BANDS, {"Dark": rows})
    assert "export const modes" not in ft.render_ts(toks, "acme", BANDS) and "export const modes" not in ft.render_ts(toks, "acme", BANDS, {})
    body = ts.split("export const modes = {")[1].split("} as const;")[0]
    assert "dark: {" in body and "primary: '#f5f5f5'," in body and "page: '#101010'," in body and "muted: 0.8," in body
    assert "fontWeight: 600," in body and "fontSize" not in body and "spacing" not in body      # only what differs
    assert ts.index("export const acme") < ts.index("export const modes") < ts.index("export const breakpoints")


def test_write_with_modes_and_names_that_cannot_be_used():
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        cfg = fth_common.load_config(token_prefix="acme")
        light, dark = _save(t, DEFS, "light.json"), _save(t, {"result": DARK}, "dark.json")
        r = ft.write(light, t / "one", cfg, {"dark": dark})
        assert r["modes"] == {"dark": {"count": 5, "extra": ["color/only-in-dark"]}} and r["count"] == 13
        css, ts = r["css"].read_text(encoding="utf-8"), r["ts"].read_text(encoding="utf-8")
        assert ':root[data-mode="dark"] {' in css and "export const modes = {" in ts
        again = ft.write(light, t / "two", cfg, {"dark": dark})
        assert r["css"].read_bytes() == again["css"].read_bytes() and r["ts"].read_bytes() == again["ts"].read_bytes()
        plain = ft.write(light, t / "three", cfg)
        assert plain["modes"] == {} and "data-mode" not in plain["css"].read_text(encoding="utf-8")
        same = ft.write(light, t / "four", cfg, {"dark": light})                # a mode that changes nothing
        assert same["modes"] == {"dark": {"count": 0, "extra": []}}
        two = ft.write(light, t / "five", cfg, {"Dark": dark, "High Contrast": dark})
        assert ':root[data-mode="high-contrast"] {' in two["css"].read_text(encoding="utf-8")
        assert "'high-contrast': {" in two["ts"].read_text(encoding="utf-8")   # a key that is not a plain name is quoted
        # the scan knows the tokens file with its mode block and does not list its own values
        assert not [row for row in ft.scan([t / "one"], r["tokens"])]
        # names the file cannot take
        assert "letter or a digit" in _exits(ft.write, light, t / "x", cfg, {"--": dark})
        assert "no file" in _exits(ft.write, light, t / "x", cfg, {"dark": t / "missing.json"})
        for prefix in ("modes", "breakpoints"):                                 # the other exports of tokens.ts
            assert "prefix" in _exits(ft.write, light, t / "x", fth_common.load_config(token_prefix=prefix), {"dark": dark})
        assert "prefix" in _exits(ft.write, light, t / "x", fth_common.load_config(token_prefix="breakpoints"))
        ok = ft.write(light, t / "six", fth_common.load_config(token_prefix="modes"))   # without --mode there is no such export
        assert "export const modes = {" in ok["ts"].read_text(encoding="utf-8") and "--modes-spacing-4: 16px;" in ok["css"].read_text(encoding="utf-8")


def test_the_command_takes_modes():
    import figma_to_html as CLI
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        (t / "p.yaml").write_text("pages: []\nout: site\nwork: work\ntoken_prefix: acme\n", encoding="utf-8")
        light, dark = _save(t, DEFS, "light.json"), _save(t, DARK, "dark.json")
        assert CLI.main(["tokens", "--config", str(t / "p.yaml"), str(light), "--mode", f"dark={dark}"]) == 0
        assert ':root[data-mode="dark"] {' in (t / "site" / "styles" / "tokens.css").read_text(encoding="utf-8")
        assert "export const modes = {" in (t / "site" / "styles" / "tokens.ts").read_text(encoding="utf-8")
        assert "<name>=<file>" in _exits(CLI.main, ["tokens", "--config", str(t / "p.yaml"), str(light), "--mode", "dark"])


def test_scan():
    toks = ft.tokens(DEFS)
    with tempfile.TemporaryDirectory() as t:
        src = pathlib.Path(t) / "src"
        (src / "node_modules" / "lib").mkdir(parents=True)
        (src / "node_modules" / "lib" / "x.css").write_text("a { color: #1a1a1a }\n", encoding="utf-8")
        (src / "tokens.css").write_text(ft.render_css(toks), encoding="utf-8")
        (src / "notes.txt").write_text("color: #1a1a1a\n", encoding="utf-8")
        (src / "site.css").write_text("\n".join([
            ".a { color: #1A1A1A; }",                                  # 1: has a token
            ".b { color: #c0ffee; }",                                  # 2: has none
            ".c { color: var(--color-text-primary); }",                # 3: uses the token
            ".d { color: var(--color-text-primary, #1a1a1a); }",       # 4: the literal is only the fallback
            ".e { background: #FFF; font-size: 48px; }",               # 5: short hex, and a size with a token
            ".f { font-size: 13px; border-color: rgb(255, 255, 255); }",   # 6: no size token; rgb equals #ffffff
            "#ace { margin: 0 }",                                      # 7: an id selector, not a colour
            ".g { font-size: 1.5rem; padding: 16px; }",                # 8: not px; padding is not looked at
        ]) + "\n", encoding="utf-8")
        (src / "App.tsx").write_text("\n".join([
            "const s = { color: '#ffffff', fontSize: 48 };",
            "<a href=\"#abc\" style={{ fontSize: '13px' }}>&#8212;</a>",
        ]) + "\n", encoding="utf-8")
        rows = ft.scan([src], toks)
        got = [(pathlib.Path(r["file"]).name, r["line"], r["value"], r["token"]) for r in rows]
        assert got == [
            ("App.tsx", 1, "#ffffff", "--color-bg-page"),
            ("App.tsx", 1, "48px", "--heading-h1-font-size"),
            ("App.tsx", 2, "13px", None),
            ("site.css", 1, "#1A1A1A", "--color-text-primary"),
            ("site.css", 2, "#c0ffee", None),
            ("site.css", 5, "#FFF", "--color-bg-page"),
            ("site.css", 5, "48px", "--heading-h1-font-size"),
            ("site.css", 6, "13px", None),
            ("site.css", 6, "rgb(255, 255, 255)", "--color-bg-page"),
        ], got
        assert ft.scan([src / "site.css"], toks) == [r for r in rows if r["file"].endswith("site.css")]   # one file
        assert "nothing at" in _exits(ft.scan, [src / "gone"], toks)

    alpha = ft.tokens({"color/shade": "#00000040", "color/a": "#ffffff", "color/b": "#FFF", "spacing/4": "16"})
    with tempfile.TemporaryDirectory() as t:
        f = pathlib.Path(t) / "a.scss"
        f.write_text(".x { color: rgba(0, 0, 0, 0.25); background: #fff; font-size: 16px }\n", encoding="utf-8")
        rows = ft.scan([f], alpha)
        assert [(r["value"], r["token"]) for r in rows] == [("rgba(0, 0, 0, 0.25)", "--color-shade"),
                                                            ("#fff", "--color-a"), ("16px", None)], rows
        assert rows[1]["tokens"] == ["--color-a", "--color-b"]         # every token with that value is named


def test_main_alone():
    with tempfile.TemporaryDirectory() as t:
        t = pathlib.Path(t)
        (t / "page.html").write_text("<p style=\"color:#1a1a1a\">x</p>\n", encoding="utf-8")
        res = ft.main([str(_save(t, DEFS)), "--out", str(t / "out"), "--prefix", "acme", "--scan", str(t / "page.html")])
        assert res["css"].exists() and res["ts"].exists() and res["count"] == 13     # 7 plain values and a text style's 6
        assert "inside the skill folder" in _exits(ft.main, [str(t / "defs.json"), "--out", str(TESTS)])


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
