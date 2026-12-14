"""Generated stills (Codex image generation, inside the subscription, no paid API) from base renders made by render_views_3dm.py
(SKILL.md, step 5). It sends pictures out of this PC: it runs only on the user's word, and never for a confidential project.

    uv run --no-project --with pillow --with numpy --with pyyaml --with scipy python -X utf8 gen_views_codex.py <project> <renders folder> <id,id or all>
        [--tag a] [--count 2] [--width 1920] [--ratio 3:2] [--light plain|view|render] [--sheet <image> | --board <json>] [--site <photo>]
        [--reference <image>] [--relight <take>] [--season spring|summer|autumn|winter] [--check "<text>"] [--dry-run]

<project> is the project's render folder (the one with render.yaml).
First pass (form and materials): <renders folder>/<id>/<id>-<width>.png, with <id>-line.png, <id>-depth.png and <id>-mask.png when the
render made them (--passes all), and a material sample sheet (--sheet) or a look reference as the fifth picture. Codex takes five
pictures at most and drops the rest without a word, so a sixth stops the run. The prompt: how to use the brief (Codex shortens a
prompt it is not told to copy), the inputs, the shared keep rules _photo.md, the materials by mask colour, the view's own
prompts/<id>.md (the place), and the light: plain daylight under the render's sun (--light plain, the default with passes), the
view's own `LIGHT:` paragraph (--light view), or the render's own light and air when the view was rendered with a look (--light render).
Second pass (light only): --relight <take> changes the light and air of a finished take from a look reference (--reference, or a
first line `reference: <path in the project>` in the view's .md) and the view's LIGHT paragraph (else _light.md), nothing else.
With --season it also turns the plants and the ground to that season (_season_<name>.md: leaves, frost, snow, the mist of that time
of day), every plant in its place, so one first pass gives the four seasons; a reference is then optional.
Shared texts (_photo.md, _light.md, _season_<name>.md) are the project's own under prompts/, else this skill's templates/prompts/.
Out: <renders folder>/<id>/codex/<id>-<tag><n>.png (second pass: codex/relight/ or codex/season_<name>/), each with its log, prompt and
alignment check (align_check.py), and one row per picture in the project's ledger (route codex, 0 credits).
--dry-run sends nothing: it lays out the folder as a real run would (the pictures as they would be attached, the prompt) and
prints, for every take, the program, the folder, each picture with its size and hash, and the whole text; no ledger row."""
import argparse
import concurrent.futures
import hashlib
import json
import pathlib
import sys

from PIL import Image

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill's folder
from align_check import align
from codex_image import generate
from r2r_project import SKILL, check_outbound, codex_row, ledger_add, load_project, now, picture_to_send

MOST = 5  # pictures Codex's image tool takes
HOW = ("HOW TO USE THIS BRIEF (for you, not for the picture): call your image generation tool once, passing all {n} attached pictures in the "
       "order listed under INPUTS. In the prompt you write for the tool, copy the sections {keep} word for word, complete and unshortened, "
       "and add no mood words of your own.")
INPUT = {
    "input.png": "the base render: the camera, the framing and every form to keep",
    "line.png": "the model's edges from the same camera, black on white: every edge stays a crisp boundary at exactly that place; never draw the lines themselves",
    "depth.png": "the same camera, measured: red brighter = nearer to the camera, green brighter = higher ({lo} m dark to {hi} m bright); read from it what stands in front of what and what is higher",
    "mask.png": "the same camera: where each material goes, one flat colour a material (see MATERIALS); none of its colours may show in the picture",
    "sheet.png": "material samples, each in a frame of its mask colour: copy colour, texture and unit size from the sample of that colour, and nothing else from it",
    "site.png": "a photograph of the real place (see SITE)",
    "reference.png": "a look reference only (see REFERENCE)",
}
REFERENCE = ("REFERENCE: from reference.png take the time of day, the quality and colour of light, the sky, the atmosphere, the weather on the "
             "ground and the photographic finish. Take nothing else from it: none of its buildings, objects, people, plants or composition.")
SITE = ("SITE: site.png was photographed at the real place. Its forest, hills and ground are what surrounds the building: the same species and "
        "mix of trees, their real density and untidiness, the colours of that land, the way its ridges recede. Take nothing else from it: not "
        "its light, its season, its sky, its buildings, roads or composition.")
PLAIN = ("LIGHT: the light of the base render. The sun stays on the side it is on and every shadow falls where the render has it. Plain clear "
         "daylight, natural colour, a quiet sky.")
SEASON = ("SEASON: change ONLY the season and with it the light and the air of input.png. Plants and ground take the state of the season "
          "described below: the colour or absence of leaves, the height and colour of grasses and perennials, frost, snow, wet or dry ground. "
          "Every tree, shrub, grass clump, person and vehicle stays in its place and at its size; none is added or removed. Do not re-apply or "
          "restyle any building material, do not move anything. Same size, same frame, same camera; every edge of line.png stays where it is. "
          "The sun stays on the side it is on in input.png.")
AS_RENDERED = ("LIGHT: exactly the light and the air of the base render. The sun where it is and as low, every shadow where it falls and as dark, "
               "the mist lying where the render has it and as thick, the haze as deep, the bright and the dark parts of the picture where they "
               "are. Give them a real sky to match and real light on real surfaces; do not even the picture out and do not brighten the shade.")
RELIGHT = ("RELIGHT: change ONLY the light and the air of input.png: the time of day, the colour and quality of the light, the sky, haze or mist, "
           "the weather on the ground. Do not re-apply or restyle any material, do not redraw the planting, do not move, add or remove anything. "
           "Same size, same frame, same camera; every edge of line.png stays where it is. The sun stays on the side it is on in input.png, so "
           "shadows keep their direction; they may grow longer, softer or deeper.")


def one_line(text):
    return " ".join(text.split())


def stills(project, name):
    """A shared prompt part: the project's own, else this skill's template."""
    own = project.prompts / name
    return one_line((own if own.exists() else SKILL / "templates" / "prompts" / name).read_text(encoding="utf-8"))


def read_view(project, vid):
    """The view's text as (place, light or None, reference path or None)."""
    lines = (project.prompts / f"{vid}.md").read_text(encoding="utf-8").splitlines()
    reference = None
    if lines and lines[0].lower().startswith("reference:"):
        reference = project.path(lines.pop(0).split(":", 1)[1].strip())
    text = one_line(" ".join(lines))
    place, mark, light = text.partition("LIGHT:")
    return place.strip(), (light.strip() if mark else None), reference


def materials(project, legend):
    rows = "; ".join(f"{e['colour']} = {e['means']}" for e in legend)
    text = f"MATERIALS: materials come only from the colours of mask.png, never from the shape of an element. {rows}."
    notes = project.prompts / "_materials.md"
    if notes.exists():
        text += " " + one_line(notes.read_text(encoding="utf-8"))
    return text


def sample_sheet(project, board, legend, out):
    """Material samples for one view: for each mask colour in the view that the board has a material for, the material's picture
    in a frame of that colour, with the colour's name and the material's. Up to eight, the largest areas first."""
    from PIL import ImageDraw, ImageFont
    picks = []
    for entry in sorted(legend, key=lambda e: -e["share"]):
        hit = next((b for b in board if set(b["kinds"]) & set(entry.get("kinds", []))), None)
        if hit and pathlib.Path(hit["image"]).exists():
            picks.append((entry, hit))
    picks = picks[:8]
    if not picks:
        return None
    cell, frame, cols = 400, 22, 4
    rows = (len(picks) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * cell, rows * (cell + 44)), "white")
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("arial.ttf", 22)
    except OSError:
        font = ImageFont.load_default()
    for i, (entry, hit) in enumerate(picks):
        x, y = (i % cols) * cell, (i // cols) * (cell + 44)
        draw.rectangle((x + 4, y + 4, x + cell - 4, y + cell - 4), fill=tuple(entry["rgb"]))
        inner = cell - 8 - 2 * frame
        sample = Image.open(picture_to_send(project, hit["image"])).convert("RGB").resize((inner, inner), Image.LANCZOS)
        sheet.paste(sample, (x + 4 + frame, y + 4 + frame))
        draw.text((x + 8, y + cell + 6), f"{entry['colour']} = {hit['en']}"[:36], fill="black", font=font)
    sheet.save(out)
    return out


def brief(images, sections, info):
    """The whole prompt: how to use it, what each attached picture is, then the sections in order."""
    names = [name for name, _ in sections]
    inputs = "INPUTS: " + " ".join(f"{i + 1}) {image} = {INPUT[image].format(**info)}." for i, image in enumerate(images))
    return " ".join([HOW.format(n=len(images), keep=", ".join(["INPUTS"] + names)), inputs] + [text for _, text in sections])


def take_name(vid, tag, n):
    """<view>-<tag><n>: the tag keeps one round's takes apart from the next, n counts from 1."""
    return f"{vid}-{tag}{n}"


def ortho_guard(project, record_file):
    """Whether the base render carries the orthophoto, from the record the render wrote beside it. Stops when it does and
    render.yaml does not allow it, or when the project has an orthophoto and the render's record is missing. Returns the line to print."""
    record = json.loads(record_file.read_text(encoding="utf-8")) if record_file.exists() else None
    named = project.config.get("ortho") is not None
    if record is None:
        if named:
            sys.exit(f"{record_file.name} is missing, so whether the base render carries the orthophoto is unknown: render again "
                     "(render_rhino_views.py --final), then run this again")
        return "orthophoto not in input.png (the project names none)"
    if record.get("orthophoto"):
        if not project.ortho_to_generator():
            sys.exit(f"{record['picture']} carries the orthophoto and render.yaml does not let it go to the generator: render again with --final "
                     "(the picture sent is then rendered without it), or set ortho.to_generator: true if the picture's terms allow it")
        return "orthophoto IN input.png: it is sent (render.yaml ortho.to_generator: true)"
    return "orthophoto not in input.png: the terrain is the plain render" + (
        f"; the picture with it, {record['orthophoto_picture']}, stays on this PC" if record.get("orthophoto_picture") else "")


def walls_guard(project, record_file):
    """As ortho_guard, for the photographs on walls. It stops too when a render made with them is sent after `walls` was taken
    out of render.yaml: the record speaks, not the config."""
    record = json.loads(record_file.read_text(encoding="utf-8")) if record_file.exists() else None
    if record is None or "wall_pictures" not in record:
        if project.config.get("walls") is not None:
            sys.exit(f"{record_file.name} does not say whether the base render carries photographs of walls: render again "
                     "(render_rhino_views.py --final), then run this again")
        return "wall photographs not in input.png (the project names none)"
    if record["wall_pictures"]:
        if not project.walls_to_generator():
            sys.exit(f"{record['picture']} carries photographs of walls and render.yaml does not let them go to the generator: render again "
                     "with --final (the picture sent is then rendered without them), or set walls.to_generator: true when they may leave the office")
        return "wall photographs IN input.png: they are sent (render.yaml walls.to_generator: true)"
    return "wall photographs not in input.png" + (
        f"; the picture with them, {record['picture_with_all']}, stays on this PC" if record.get("picture_with_all") else "")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project", help="the project's render folder (with render.yaml)")
    ap.add_argument("renders")
    ap.add_argument("names")
    ap.add_argument("--tag", default="a")
    ap.add_argument("--count", type=int, default=2)
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--at-once", type=int, default=4)
    ap.add_argument("--ratio", default="16:9", help="W:H asked of Codex, the base render's ratio")
    ap.add_argument("--light", choices=["plain", "view", "render"],
                    help="first pass: plain daylight (default with passes), the view's LIGHT paragraph, or the render's own light and air")
    ap.add_argument("--sheet", help="first pass: a material sample sheet, the fifth picture")
    ap.add_argument("--board", help="first pass: the project's material board as JSON; a sample sheet is made a view from it, the fifth picture")
    ap.add_argument("--site", help="first pass: the team's own photograph of the place, for its real forest and land, the fifth picture")
    ap.add_argument("--reference", help="a look reference image for every view of this run")
    ap.add_argument("--relight", help="second pass: the take to relight, as <id>-<tag><n> or just <tag><n>")
    ap.add_argument("--season", choices=["spring", "summer", "autumn", "winter"], help="second pass: turn the take to this season")
    ap.add_argument("--check", help="a fault of the last take to put right, in plain words naming the place: it goes first in the brief")
    ap.add_argument("--dry-run", action="store_true", help="send nothing: lay out the folder and print exactly what each take would send, and where")
    args = ap.parse_args()
    project = load_project(args.project)
    check_outbound(project, args.dry_run)  # a confidential project sends nothing to a generator
    codex = project.codex()
    renders = pathlib.Path(args.renders)
    names = sorted(p.name for p in renders.iterdir() if (p / f"{p.name}-{args.width}.png").exists()) if args.names == "all" else args.names.split(",")
    jobs = []
    for vid in names:
        view = renders / vid
        source = view / f"{vid}-{args.width}.png"
        if not source.exists():
            sys.exit(f"{vid}: no base render {source}")
        if not (project.prompts / f"{vid}.md").exists():
            sys.exit(f"{vid}: no view text {project.prompts / (vid + '.md')}")
        if not args.relight:
            print(f"{vid}: " + ortho_guard(project, view / f"{vid}-{args.width}.json"), flush=True)
            print(f"{vid}: " + walls_guard(project, view / f"{vid}-{args.width}.json"), flush=True)
        place, light, reference = read_view(project, vid)
        reference = pathlib.Path(args.reference) if args.reference else reference
        if reference and not reference.exists():
            sys.exit(f"{vid}: no reference image {reference}")
        passes = {n: view / f"{vid}-{n}.png" for n in ("line", "depth", "mask")}
        full = all(p.exists() for p in passes.values())
        info = json.loads((view / f"{vid}-inputs.json").read_text(encoding="utf-8")) if full else {}
        ranges = {"lo": info.get("elevation_m", [0, 0])[0], "hi": info.get("elevation_m", [0, 0])[1]}
        if args.relight:
            take = args.relight if args.relight.startswith(vid) else f"{vid}-{args.relight}"
            source = view / "codex" / f"{take}.png"
            if not source.exists():
                sys.exit(f"{vid}: no take {source}")
            if not reference and not args.season:
                sys.exit(f"{vid}: a second pass needs a look reference (--reference, or `reference:` in the view's .md) or a --season")
            folder = view / "codex" / ("season_" + args.season if args.season else "relight")
            files = {"input.png": source}
            if full:
                files["line.png"] = passes["line"]
            if args.season:
                sections = [("SEASON", SEASON), ("LIGHT", "LIGHT: " + stills(project, f"_season_{args.season}.md"))]
                prompt_id = f"{vid}.md {args.season} of {take}"
            else:
                sections = [("RELIGHT", RELIGHT), ("LIGHT", "LIGHT: " + (light or stills(project, "_light.md")))]
                prompt_id = f"{vid}.md relight of {take}"
            if reference:
                files["reference.png"] = reference
                sections.append(("REFERENCE", REFERENCE))
                prompt_id += f" + {reference.name}"
        else:
            folder = view / "codex"
            files = {"input.png": source}
            sections = [("KEEP", "KEEP: " + stills(project, "_photo.md"))]
            if full:
                files.update({"line.png": passes["line"], "depth.png": passes["depth"], "mask.png": passes["mask"]})
                sections.append(("MATERIALS", materials(project, info["mask"])))
            sections.append(("PLACE", "PLACE: " + place))
            mode = args.light or ("plain" if full else "view")
            sections.append(("LIGHT", AS_RENDERED if mode == "render" else PLAIN if mode == "plain" or not light else "LIGHT: " + light))
            prompt_id = f"{vid}.md"
            if args.sheet:
                files["sheet.png"] = pathlib.Path(args.sheet)
            elif args.board and full:
                made = sample_sheet(project, json.loads(pathlib.Path(args.board).read_text(encoding="utf-8")), info["mask"], view / f"{vid}-sheet.png")
                if made:
                    files["sheet.png"] = made
            if args.site:
                files["site.png"] = pathlib.Path(args.site)
                sections.append(("SITE", SITE))
                prompt_id += f" + site {pathlib.Path(args.site).name}"
            if reference and mode == "view" and not args.sheet and not args.site:
                files["reference.png"] = reference   # one pass with a look: only where a fifth place is free
                sections.append(("REFERENCE", REFERENCE))
                prompt_id += f" + {reference.name}"
        if len(files) > MOST:
            sys.exit(f"{vid}: {len(files)} pictures, and Codex takes {MOST}: it would drop some without a word")
        folder.mkdir(parents=True, exist_ok=True)
        for name, path in files.items():
            im = Image.open(picture_to_send(project, path)).convert("RGB")
            if name in ("reference.png", "sheet.png", "site.png"):
                im.thumbnail((1600, 1600))
            im.save(folder / name)
        if args.check:   # a fault named by its place is put right in one more take, most of the time
            sections.insert(0, ("CHECK", "CHECK (this view, before anything else): " + one_line(args.check)))
        prompt = brief(list(files), sections, ranges)
        digest = hashlib.sha256(source.read_bytes()).hexdigest()[:16]
        for n in range(args.count):
            name = take_name(vid, args.tag, n + 1)
            (folder / f"{name}.prompt.txt").write_text(prompt, encoding="utf-8")
            jobs.append((folder, prompt, name, vid, digest, tuple(files), prompt_id))

    def run(job):
        folder, prompt, name, vid, digest, images, prompt_id = job
        started = now()
        result = generate(folder, prompt, name, f"landscape {args.ratio}", images, codex, args.dry_run)
        return job, started, now(), result

    if args.dry_run:
        for job in jobs:
            run(job)
        print(f"DRY RUN: {len(jobs)} takes laid out, nothing sent, no ledger row. A real run writes one row a take to {project.ledger}", flush=True)
        return
    with concurrent.futures.ThreadPoolExecutor(args.at_once) as pool:
        for (folder, prompt, name, vid, digest, images, prompt_id), started, finished, (_, code, size) in pool.map(run, jobs):
            note = ""
            if size and "line.png" in images:
                second = folder.name != "codex"   # a second pass is checked against the take it started from
                fit = align(folder / ("input.png" if second else "line.png"), folder / f"{name}.png", picture_before=second)
                (folder / f"{name}.align.json").write_text(json.dumps(fit), encoding="utf-8")
                note = "" if fit["pass"] else f"moved: scale {fit.get('scale')} dx {fit.get('dx')} dy {fit.get('dy')}"
                print(name, "align", fit, flush=True)
            print(name, "exit", code, "size", size, flush=True)
            ledger_add(project, codex_row(vid, name, prompt_id, digest, started, finished, size, code, note))


if __name__ == "__main__":
    main()
