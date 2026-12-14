"""Named views of a person's Rhino model to base renders, and optionally Codex takes, in one command (SKILL.md, steps 2 and 5).

    uv run --no-project --with pillow --with numpy --with pyyaml --with scipy python -X utf8 render_rhino_views.py <project> [--model <file.3dm or folder>]
        [--views <name>,<name>] [--final] [--gen <n>] [--aspect 3:2] [--light plain|view|render] [--sheet <image>] [--site <photo>]
        [--reference <image>] [--relight <take>] [--season <name>] [--check "<text>"] [--tag a] [--samples <n>] [--blend] [--dry-run]

<project> is the project's render folder (the one with render.yaml; form: config.example/).
The model: --model, else RENDER_MODEL in the .env beside render.yaml (or in the environment), else `model` in render.yaml: a
file, or a folder whose newest .3dm is taken (the folder people upload to). It is copied to <work>/<file stem>/model.3dm and
read only there; a copy with the same size and saved time is reused, and so are its meshes. <work> is `work` beside
render.yaml unless render.yaml names another.
Review renders by default (960 px, 16 samples); --final renders 1920 px at 64 samples, the size Codex takes, with the line,
depth and mask pictures. --gen n asks Codex for n takes a view from the final renders (one ledger row each), so it needs
--final; that step sends pictures out of this PC and runs only on the user's word.
Materials: render_materials.yaml beside render.yaml when it exists (lines `- [<text in the layer path>, <kind>]`).
Views: the model's named views, and the cameras in render_cameras.yaml (`<name>: {eye, target, lens}` in the Rhino file's
millimetres; an entry named as a named view adds to it). `time: "MM-DD HH:MM"` puts the sun where it stands over the site
then, `sun: [elevation, azimuth]` sets it by hand, and `look: <name>` gives the view one of the looks of render.yaml: its sun
lamp, sky, exposure, contrast, fog and haze, rendered as real air.
`ortho` in render.yaml (form: config.example/render.yaml) lays the orthophoto of a site-to-rhino sidecar on its layer's
terrain. Review renders show it; a final render keeps it out of <view>-<width>.png, the picture a generator step sends, and
puts it in <view>-<width>-ortho.png, unless `ortho.to_generator: true`. Each run prints which.
`walls` does the same with the photographs a photo-to-rhino sidecar lays on walls; their picture is <view>-<width>-photos.png.
--relight <take> is the second pass: the light of a look reference on a finished take, nothing rendered again.
Out: <work>/<stem>/review or final, <view>/<view>-<width>.png, and <view>/codex/ for takes. Then pick a take and enlarge it
with upscale_still.py.
--dry-run starts no Rhino, no Blender and no generator: it prints the model it would take and the commands it would run, and
writes nothing itself. With --gen and final renders already there, it runs gen_views_codex.py --dry-run, which lays out each
take's folder and shows what would be sent."""
import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time

import yaml

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill's folder
from ortho_sidecar import on_layer
from r2r_project import SCRIPTS, env_value, load_project, site_sun
from render_rules import mesh_stamp, read_rules

CLEAN = {k: v for k, v in os.environ.items() if k not in ("VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH", "UV_PROJECT_ENVIRONMENT")}  # a child uv picks its own Python
MESH = ["uv", "run", "--no-project", "--python", "3.12", "--with", "rhinoinside", "--with", "numpy", "python", "-X", "utf8"]
REVIEW, FINAL = (960, 16), (1920, 64)   # width in pixels, samples
CAMERA_KEYS = ("lens", "aspect", "sun", "exposure", "sky", "dusk", "ground_eye", "lamps")


def pick_model(project, arg):
    """The model file: --model, RENDER_MODEL, then `model` of render.yaml. A folder gives its newest .3dm."""
    named = arg or env_value(project, "RENDER_MODEL") or project.config.get("model")
    if not named:
        sys.exit("No model: give --model, or set RENDER_MODEL in the .env beside render.yaml, or `model` in render.yaml (a file, or the upload folder)")
    src = project.path(named)
    if src.is_dir():
        files = [p for p in src.glob("*.3dm") if not p.name.startswith("~")]
        if not files:
            sys.exit(f"No .3dm in the model folder yet ({len(list(src.iterdir()))} other files)")
        src = max(files, key=lambda p: p.stat().st_mtime)
    if not src.exists():
        sys.exit(f"No model file: {src.name}")
    return src


def copy_model(src, work):
    """A local copy, reused while the source keeps its size and saved time."""
    stamp = {"name": src.name, "size": src.stat().st_size, "saved": src.stat().st_mtime}
    record = work / "source.json"
    local = work / "model.3dm"
    if local.exists() and record.exists() and json.loads(record.read_text(encoding="utf-8")) == stamp:
        print("model copy is current:", src.name, flush=True)
        return False
    work.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    shutil.copy2(src, local)
    record.write_text(json.dumps(stamp, ensure_ascii=False), encoding="utf-8")
    print(f"copied {src.name} ({stamp['size'] / 1e6:.0f} MB) in {time.time() - t0:.0f} s", flush=True)
    return True


def mesh_command(project, work):
    """Windowless Rhino on the local copy. Layers the project names as terrain are meshed coarsely (render.yaml, terrain)."""
    cmd = MESH + [str(SCRIPTS / "mesh_3dm_layers.py"), str(work / "model.3dm"), str(work / "mesh")]
    for flag, key in (("--terrain", "layers"), ("--far", "far")):
        if project.terrain.get(key):
            cmd += [flag, ",".join(str(t) for t in project.terrain[key])]
    if project.materials.exists():   # a rule may take its colour from the object: the meshing step joins such a layer per colour
        cmd += ["--materials", str(project.materials)]
    return cmd


def mesh(project, work, fresh):
    out = work / "mesh"
    stamp = mesh_stamp(read_rules(project.materials)) if project.materials.exists() else []
    made = json.loads((out / "colour_rules.json").read_text(encoding="utf-8")) if (out / "colour_rules.json").exists() else []
    if not fresh and (out / "layers.json").exists() and (out / "views.json").exists() and made == stamp:
        return out
    if out.exists():
        shutil.rmtree(out)
    log = work / "mesh.log"
    env = dict(CLEAN)
    if project.config.get("rhino_system"):
        env["RHINO_SYSTEM_DIR"] = str(project.config["rhino_system"])
    with log.open("w", encoding="utf-8", errors="replace") as f:
        subprocess.run(mesh_command(project, work), stdout=f, stderr=subprocess.STDOUT, cwd=project.base, env=env)
    # exit 127 can follow a good run (a Rhino plug-in at shutdown); success is the done line and layers.json
    lines = [ln for ln in log.read_text(encoding="utf-8", errors="replace").splitlines() if ln.startswith(("done", "views"))]
    if not (out / "layers.json").exists() or not any(ln.startswith("done") for ln in lines):
        sys.exit(f"meshing failed, see {log}")
    print("\n".join(lines), flush=True)
    return out


def all_views(project, model_views):
    """The model's named views and the project's own cameras, with each view's sun, as the render reads them."""
    views = {name: dict(view) for name, view in model_views.items()}
    file = project.cameras
    for name, cam in ((yaml.safe_load(file.read_text(encoding="utf-8")) or {}) if file.exists() else {}).items():
        cam = cam or {}
        view = views.setdefault(name, {"title": name})
        for key in ("eye", "target"):
            if key in cam:
                view[key] = [v / 1000 for v in cam[key]]   # the file's millimetres to metres
        view.update({k: cam[k] for k in CAMERA_KEYS if k in cam})
        when = cam.get("time")
        if "look" in cam:   # one of the project's looks: its sky, sun lamp, exposure, fog and haze, and its hour unless the view names one
            if cam["look"] not in project.looks:
                sys.exit(f"{file.name}: {name} asks for look {cam['look']}; render.yaml has {', '.join(project.looks) or 'no looks'}")
            view["look"] = dict(project.looks[cam["look"]], z0=float(project.site.get("ground_z_m") or 0.0))
            if not when:
                hour = (view["look"].get("sun") or {}).get("time")
                if not hour or not project.site.get("day"):
                    sys.exit(f"{file.name}: {name} has a look and no time: give the view `time`, or the look `sun: {{time: \"HH:MM\"}}` and render.yaml `site.day`")
                when = f"{project.site['day']} {hour}"
        if when:   # the model's frame has north up
            view["sun"] = site_sun(project, when)
        if not {"eye", "target", "lens"} <= set(view):
            sys.exit(f"{file.name}: {name} is not a named view of the model and lacks eye, target or lens")
    return views


def material_board(project, work):
    """The project's agreed material board as JSON for the render and the generator: each material's kinds, real size, English
    name and the picked picture (material_board.yaml, pictures in <work>/materials). None when there is none."""
    if not project.board.exists():
        return None
    folder = project.work / "materials"
    items = []
    for m in yaml.safe_load(project.board.read_text(encoding="utf-8"))["materials"]:
        image = folder / f"{m['id']}-{m.get('pick', 'a')}.png"
        if m.get("kinds") and image.exists():
            items.append({"id": m["id"], "kinds": m["kinds"], "size_m": m["size_m"], "en": m.get("en", m["id"]), "image": str(image),
                          "relief": m.get("relief", 0.35)})
    return items or None


def check_ortho(ortho, meshes):
    """Stop when the sidecar's layer has no mesh: the picture would land nowhere."""
    index = json.loads((meshes / "layers.json").read_text(encoding="utf-8"))
    if not any(on_layer(entry["layer"], ortho["layer"]) for entry in index.values()):
        sys.exit(f"render.yaml ortho: the picture belongs on the layer {ortho['layer']}, and the model has no visible object there. "
                 "Bake the terrain in Rhino (site-to-rhino, 4_terrain with bake on) and save the model, or remove `ortho` from render.yaml")


def check_walls(walls, meshes):
    """Stop when a wall's layer has no mesh: the model is another one, or older than its sidecar."""
    index = json.loads((meshes / "layers.json").read_text(encoding="utf-8"))
    empty = [w["layer"] for w in walls["walls"] if not any(on_layer(entry["layer"], w["layer"]) for entry in index.values())]
    if empty:
        sys.exit(f"render.yaml walls: the model has no visible object on {', '.join(empty)}. Take the model and the walls.json of the same "
                 "photo-to-rhino run")


def walls_note(walls, final, width):
    """One line on where the photographs on walls go."""
    if not walls:
        return "walls    none (render.yaml names no photographs on walls)"
    head = f"walls    {len(walls['walls'])} photograph(s)"
    if not final:
        return f"{head}: in the review renders (<view>-{width}.png), which no generator step opens"
    if walls["to_generator"]:
        return f"{head}: IN <view>-{width}.png, the picture the generator steps send (render.yaml walls.to_generator: true)"
    return f"{head}: only in <view>-{width}-photos.png, kept on this PC; <view>-{width}.png, the picture the generator steps send, is rendered without"


def keep_out_of_git(folder):
    """Renders that show photographs stay out of git: a folder git would take in gets a .gitignore of its own."""
    folder.mkdir(parents=True, exist_ok=True)
    own = folder / ".gitignore"
    if not own.exists():
        own.write_text("*\n", encoding="utf-8")


def ortho_note(ortho, final, width):
    """One line on where the orthophoto goes, for a real run and a dry run alike."""
    if not ortho:
        return "ortho    none (render.yaml names no orthophoto)"
    head = f"ortho    {pathlib.Path(ortho['image']).name} on layer {ortho['layer']}"
    if not final:
        return f"{head}: in the review renders (<view>-{width}.png), which no generator step sends"
    if ortho["to_generator"]:
        return f"{head}: IN <view>-{width}.png, the picture the generator steps send (render.yaml ortho.to_generator: true)"
    return (f"{head}: only in <view>-{width}-ortho.png, kept on this PC; <view>-{width}.png, the picture the generator steps send, "
            "is rendered without it (render.yaml ortho.to_generator is off)")


def render_command(project, meshes, views_file, out, names, width, samples, aspect, final, board, blend, ortho=None, walls=None):
    """Blender without a window, with its factory settings, so a person's own start-up file and add-ons play no part."""
    cmd = [project.blender, "-b", "--factory-startup", "--python-exit-code", "1", "--python", str(SCRIPTS / "render_views_3dm.py"), "--",
           str(meshes), str(views_file), str(out), "--only", ",".join(names), "--width", str(width), "--samples", str(samples)]
    if aspect != "view":
        cmd += ["--aspect", aspect]
    if final:
        cmd += ["--passes", "all"]
    if board:
        cmd += ["--board", str(board)]
    if blend:
        cmd += ["--blend", str(blend)]
    if ortho:
        cmd += ["--ortho", ortho["sidecar"]] + (["--ortho-send", "yes"] if ortho["to_generator"] else [])
    if walls:
        cmd += ["--walls", walls["sidecar"]] + (["--walls-send", "yes"] if walls["to_generator"] else [])
    if project.materials.exists():
        cmd += ["--materials", str(project.materials)]
    if project.terrain.get("layers"):
        cmd += ["--terrain", ",".join(str(t) for t in project.terrain["layers"])]
    return cmd


def publish(blend, folder):
    """The scene file beside the model people uploaded. Nothing is overwritten: one already there moves to the sibling _OLD
    folder under its saved time, as the upload folder keeps its other files."""
    target = folder / blend.name
    if target.exists():
        old = folder.parent / "_OLD"
        old.mkdir(exist_ok=True)
        stamp = time.strftime("%y%m%d_%H%M", time.localtime(target.stat().st_mtime))
        kept = old / f"{stamp}_{target.name}"
        if kept.exists():
            sys.exit(f"{kept.name} is already in _OLD: not overwriting it")
        shutil.move(str(target), str(kept))
        print("kept the last one as _OLD/" + kept.name, flush=True)
    shutil.copy2(blend, target)
    print(f"published {target.name} ({target.stat().st_size / 1e6:.0f} MB) beside the model", flush=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project", help="the project's render folder (with render.yaml)")
    ap.add_argument("--model", help="a .3dm, or a folder whose newest .3dm is taken; default RENDER_MODEL in .env, then `model` in render.yaml")
    ap.add_argument("--views", help="views to render, comma separated; default all")
    ap.add_argument("--final", action="store_true", help="1920 px, 64 samples and the line, depth and mask pictures, for Codex")
    ap.add_argument("--gen", type=int, default=0, help="Codex takes a view (needs --final); sends pictures out of this PC")
    ap.add_argument("--light", choices=["plain", "view", "render"], help="first pass light: plain daylight, the view's LIGHT paragraph, or the render's own light and air")
    ap.add_argument("--sheet", help="a material sample sheet for the first pass")
    ap.add_argument("--site", help="the team's own photograph of the place for the first pass: its real forest and land")
    ap.add_argument("--reference", help="a look reference image")
    ap.add_argument("--relight", help="second pass: relight this take (<tag><n>) of the views named, from the look reference")
    ap.add_argument("--season", choices=["spring", "summer", "autumn", "winter"], help="with --relight: turn the take to this season")
    ap.add_argument("--samples", type=int, help="render samples; default 16 for a review, 64 for a final")
    ap.add_argument("--width", type=int, help="render width in pixels; default 960 for a review, 1920 for a final")
    ap.add_argument("--blend", action="store_true",
                    help="save the scene as <work>/<model name>/<model name>.blend: all views as cameras, textures packed")
    ap.add_argument("--publish-blend", action="store_true",
                    help="with --blend: copy the file beside the model it was made from (the upload folder); one already there moves to ../_OLD with its time. Only on the user's word")
    ap.add_argument("--check", help="a fault of the last take to put right, naming the place; it goes first in the brief")
    ap.add_argument("--tag", default="a", help="letter in the takes' names, so a new round keeps the last one")
    ap.add_argument("--aspect", default="3:2", help="W:H for every view and asked of Codex (3:2: one size crops to every proposal box at 300 dpi); 'view' keeps each view's own ratio")
    ap.add_argument("--dry-run", action="store_true", help="start no Rhino, Blender or generator: print the model and the commands a real run would use")
    args = ap.parse_args()
    if args.gen and not args.final and not args.relight:
        sys.exit("--gen takes the final renders: add --final")
    project = load_project(args.project)
    ortho = project.ortho()   # checked before anything starts: a missing sidecar or picture stops here
    walls = project.walls()
    if walls and args.publish_blend:
        sys.exit("--publish-blend packs the photographs of walls into a file that others open: take `walls` out of render.yaml for that run")
    src = pick_model(project, args.model)
    work = project.work / src.stem
    final = args.final or bool(args.relight)
    width, samples = FINAL if final else REVIEW
    width, samples = args.width or width, args.samples or samples
    out = work / ("final" if final else "review")
    blend = work / f"{src.stem}.blend"
    if args.dry_run:
        print(f"DRY RUN: no Rhino, no Blender and no generator is started.\nmodel    {src}\ncopy to  {work / 'model.3dm'}", flush=True)
        if not (work / "mesh" / "views.json").exists():
            print("mesh     " + subprocess.list2cmdline(mesh_command(project, work)), flush=True)
            print(ortho_note(ortho, args.final, width), flush=True)
            print(walls_note(walls, args.final, width), flush=True)
            print("The views are known after meshing; the render and generator commands follow from them.", flush=True)
            return
        meshes = work / "mesh"
    else:
        if walls:
            keep_out_of_git(project.work)
        meshes = mesh(project, work, copy_model(src, work))
    if ortho and (meshes / "layers.json").exists():
        check_ortho(ortho, meshes)
    if walls and (meshes / "layers.json").exists():
        check_walls(walls, meshes)
    views =all_views(project, json.loads((meshes / "views.json").read_text(encoding="utf-8"))["views"])
    names = args.views.split(",") if args.views else list(views)
    missing = [n for n in names if n not in views]
    if missing:
        sys.exit(f"no such view: {', '.join(missing)}; there are {', '.join(views) or 'none'}")
    no_prompt = [n for n in names if not (project.prompts / f"{n}.md").exists()]
    if (args.gen or args.relight) and no_prompt:
        sys.exit(f"no view text for {', '.join(no_prompt)}: write {project.prompts}/<view>.md first")
    board = material_board(project, work)
    views_file, board_file = work / "views_all.json", work / "material_board.json"
    if not args.dry_run:
        views_file.write_text(json.dumps({"views": views}, ensure_ascii=False, indent=1), encoding="utf-8")
        if board:
            board_file.write_text(json.dumps(board, ensure_ascii=False, indent=1), encoding="utf-8")
    if not args.relight:
        cmd = render_command(project, meshes, views_file, out, names, width, samples, args.aspect, args.final, board_file if board else None,
                             blend if args.blend else None, ortho, walls)
        print(ortho_note(ortho, args.final, width), flush=True)
        print(walls_note(walls, args.final, width), flush=True)
        if args.dry_run:
            print("render   " + subprocess.list2cmdline(cmd), flush=True)
        else:
            t0 = time.time()
            with (work / "render.log").open("w", encoding="utf-8", errors="replace") as f:
                code = subprocess.run(cmd, stdout=f, stderr=subprocess.STDOUT, cwd=project.base).returncode
            log = (work / "render.log").read_text(encoding="utf-8", errors="replace")
            for line in log.splitlines():
                if line.startswith(("rendered", "no word", "passes", "board", "saved")):
                    print(line, flush=True)
            unmade = [n for n in names if not (out / n / f"{n}-{width}.png").exists()]   # judge by the pictures, not only by the exit code
            if code != 0 or unmade:
                sys.exit(f"render failed (exit {code}{', no picture for ' + ', '.join(unmade) if unmade else ''}), see {work / 'render.log'}")
            print(f"{len(names)} views in {time.time() - t0:.0f} s: {out}", flush=True)
            if args.blend and args.publish_blend:
                publish(blend, src.parent)
    if args.gen or args.relight:
        cmd = [sys.executable, "-X", "utf8", str(SCRIPTS / "gen_views_codex.py"), str(project.file), str(out), ",".join(names),
               "--count", str(args.gen or 1), "--width", str(width), "--tag", args.tag]
        if args.aspect != "view":
            cmd += ["--ratio", args.aspect]
        for flag, value in (("--light", args.light), ("--relight", args.relight), ("--season", args.season), ("--check", args.check)):
            if value:
                cmd += [flag, value]
        if board and not args.sheet and not args.site:
            cmd += ["--board", str(board_file)]
        for flag, value in (("--sheet", args.sheet), ("--site", args.site), ("--reference", args.reference)):
            if value:
                cmd += [flag, str(pathlib.Path(value).resolve())]
        if args.dry_run:
            print("generate " + subprocess.list2cmdline(cmd + ["--dry-run"]), flush=True)
            if not all((out / n / f"{n}-{width}.png").exists() for n in names) or (board and not board_file.exists()):
                print("The final renders are not there yet, so what would be sent cannot be shown: render first, then run this again.", flush=True)
                return
            cmd.append("--dry-run")
        subprocess.run(cmd, cwd=project.base, check=True)


if __name__ == "__main__":
    main()
