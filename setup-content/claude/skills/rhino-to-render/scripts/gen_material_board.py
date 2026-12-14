"""A material board for the render: one tileable texture a material from Codex image generation (inside the subscription), and a page
that shows them for a person to agree before any is laid on the model (SKILL.md, step 3). It sends each material's text and its
reference pictures out of this PC: it runs only on the user's word, and never for a confidential project.

    uv run --no-project --with pillow --with numpy --with pyyaml --with scipy python -X utf8 gen_material_board.py <project> [--only <id>,<id>] [--tag a] [--page-only] [--dry-run]

<project> is the project's render folder (the one with render.yaml). Reads material_board.yaml beside it. Writes
<work>/materials/<id>-<tag>.png (square, as returned), <id>-<tag>_tiled.jpg (2 x 2, to see the seam and the repeat), board.html,
and one ledger row a picture. A texture is a picture of a surface only: straight on, evenly lit, nothing else in it. A material's
`refs` (pictures a person gave, paths in the project) are attached to its request, for the kind of material and its build, not
for light or view.
--page-only writes the page again from the pictures already there and calls nothing.
--dry-run sends nothing: it prints, for every material, the program, the folder, each reference picture with its size and
hash, and the whole text; no ledger row."""
import argparse
import concurrent.futures
import html

import yaml
from PIL import Image
import sys

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill's folder
from codex_image import call
from r2r_project import check_outbound, codex_row, ledger_add, load_project, now, picture_to_send

ASK = ("Use your image generation tool. Make one square image: a material texture for 3D rendering. It is a photograph of a surface taken "
       "exactly straight on, with no perspective, lit evenly by soft overcast daylight: no cast shadows, no highlights, no vignette, no "
       "darker corners. The surface fills the whole frame edge to edge, at one scale throughout, and its pattern continues across all four "
       "edges so the image can be repeated side by side without a visible seam. Nothing else is in the picture: no objects, no plants, no "
       "ground or sky beyond the surface, no text. The surface: {prompt}. The image covers {size:g} m by {size:g} m of the real surface, so "
       "its parts are drawn at that size. Generate exactly one image and do not write any code. Afterwards copy the generated file into the "
       "current folder as {name}.png and report its pixel size.")
WITH_REFS = ("The attached picture(s) show the material wanted. Take from them the kind of stone or material, its colour, the size and "
             "shape of its pieces and the way it is built; do not take their lighting, perspective, shadows or anything around the "
             "material. ")


def texture_name(item, tag):
    """<id>-<tag>: the take of a material; material_board.yaml picks one with `pick`."""
    return f"{item['id']}-{tag}"


def request(item, tag, refs):
    """The one-line text for a material, and its take's name."""
    name = texture_name(item, tag)
    ask = ASK.format(prompt=" ".join(item["prompt"].split()), size=item["size_m"], name=name)
    return name, (WITH_REFS + ask if refs else ask)


def square_and_tiled(out, folder, name):
    """The returned picture cropped square, and a 2 x 2 tiling of it to judge the seam and the repeat."""
    im = Image.open(out).convert("RGB")
    size = im.size
    side = min(im.size)
    im = im.crop(((im.width - side) // 2, (im.height - side) // 2, (im.width - side) // 2 + side, (im.height - side) // 2 + side))
    im.save(out)
    small = im.resize((512, 512), Image.LANCZOS)
    tiled = Image.new("RGB", (1024, 1024))
    for x in (0, 512):
        for y in (0, 512):
            tiled.paste(small, (x, y))
    tiled.save(folder / f"{name}_tiled.jpg", quality=88)
    return size


def make(project, folder, item, tag, codex, dry_run=False):
    started = now()
    attach = []
    for n, ref in enumerate(item.get("refs") or []):   # reference pictures a person gave for this material, paths in the project
        copy = f"{item['id']}_ref{n + 1}.png"
        im = Image.open(picture_to_send(project, project.path(ref))).convert("RGB")
        im.thumbnail((1400, 1400))
        im.save(folder / copy)
        attach.append(copy)
    name, ask = request(item, tag, attach)
    code, _ = call(folder, ask, name, attach, codex, dry_run)
    out = folder / f"{name}.png"
    size = square_and_tiled(out, folder, name) if out.exists() and not dry_run else None
    return item, name, code, size, started, now()


def page(folder, items, tag):
    rows = []
    for m in items:
        name = f"{m['id']}-{m.get('pick', tag)}"
        if not (folder / f"{name}.png").exists():
            continue
        rows.append(f'''<tr><td class="n"><b>{html.escape(str(m["name"]))}</b><br><span>{html.escape(str(m["id"]))}</span></td><td>{html.escape(str(m["use"]))}<br><span class="on">{"모델에 적용 중" if m.get("kinds") else "후보 (적용 안 함)"}</span></td><td>{m["size_m"]:g} m</td>
<td><a href="{name}.png"><img src="{name}.png"></a></td><td><a href="{name}_tiled.jpg"><img src="{name}_tiled.jpg"></a></td></tr>''')
    text = '''<!doctype html><meta charset="utf-8"><title>재질 보드</title>
<style>body{font-family:sans-serif;margin:20px;background:#f4f3f0;color:#222}h1{font-size:20px;margin:0 0 4px}p{font-size:14px;margin:4px 0 14px}
table{border-collapse:collapse;width:100%}th,td{border-top:1px solid #cfccc5;padding:10px 12px;vertical-align:top;font-size:14px;text-align:left}
th{font-size:13px}td.n span,span.on{color:#777;font-size:12px}img{width:260px;height:260px;object-fit:cover;display:block}</style>
<h1>렌더 재질 보드</h1><p>재질마다 텍스처 한 장입니다. 왼쪽 그림은 한 장, 오른쪽은 가로세로 두 번씩 이어 붙인 모습입니다. 그림을 누르면 크게 열립니다.</p>
<table><tr><th>재질</th><th>쓰는 곳</th><th>그림 한 장의 실제 폭</th><th>텍스처</th><th>이어 붙임 (2 × 2)</th></tr>''' + "\n".join(rows) + "</table>"
    (folder / "board.html").write_text(text, encoding="utf-8", newline="\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project", help="the project's render folder (with render.yaml)")
    ap.add_argument("--only", help="material ids, comma separated")
    ap.add_argument("--tag", default="a", help="letter of this round's takes, so a new round keeps the last one")
    ap.add_argument("--page-only", action="store_true", help="write board.html again and call nothing")
    ap.add_argument("--dry-run", action="store_true", help="send nothing: print exactly what each material's request would send, and where")
    args = ap.parse_args()
    project = load_project(args.project)
    if not project.board.exists():
        raise SystemExit(f"No {project.board}: write it first (form: config.example/material_board.yaml)")
    items = yaml.safe_load(project.board.read_text(encoding="utf-8"))["materials"]
    folder = project.work / "materials"
    folder.mkdir(parents=True, exist_ok=True)
    todo = [] if args.page_only else [m for m in items if not args.only or m["id"] in args.only.split(",")]
    if todo:
        check_outbound(project, args.dry_run)
        for ref in [r for m in todo for r in m.get("refs") or []]:   # all of them before the first request goes out
            picture_to_send(project, project.path(ref))
    codex = project.codex()
    if args.dry_run:
        for m in todo:
            make(project, folder, m, args.tag, codex, True)
        print(f"DRY RUN: {len(todo)} materials, nothing sent, no ledger row. A real run writes one row a picture to {project.ledger}", flush=True)
        return
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for item, name, code, size, started, finished in pool.map(lambda m: make(project, folder, m, args.tag, codex), todo):
            print(name, "exit", code, "size", size, flush=True)
            ledger_add(project, codex_row("material/" + item["id"], name, project.board.name, "", started, finished, size, code))
    page(folder, items, args.tag)
    print("board:", folder / "board.html", flush=True)


if __name__ == "__main__":
    main()
