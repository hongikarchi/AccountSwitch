"""Concept scenes from the team's own site photos, through Codex image generation (inside the subscription, no paid API). It sends
the photos out of this PC: it runs only on the user's word, and never for a confidential project.

    uv run --no-project --with pillow --with numpy --with pyyaml --with scipy python -X utf8 gen_photo_scenes.py <project> <jobs.yaml> [--only name,name] [--count 2] [--tag a] [--dry-run]

For a proposal picture of a place no one has modelled yet (SKILL.md, Steps). Such a picture is a concept image, never evidence
of building form. Inputs are the team's own site photos only.
<project> is the project's render folder (the one with render.yaml).
jobs.yaml: {look: <one line for every scene>, photos: <folder, from the jobs file>, jobs: [{name, photo, ratio, crop?, prompt}]};
`ratio` is W:H, `crop` an optional box [left, top, right, bottom] in shares of the photo, cut before the ratio.
Output: <work>/scenes/<name>/<name>-<tag><n>.png with a log beside each, one ledger row per image.
--dry-run sends nothing: it lays out each scene's folder (the cropped photo, the prompt) and prints, for every take, the
program, the folder, the picture with its size and hash, and the whole text; no ledger row."""
import argparse
import concurrent.futures
import hashlib
import pathlib

import yaml
from PIL import Image
import sys

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill's folder
from codex_image import generate
from r2r_project import check_outbound, codex_row, ledger_add, load_project, now, picture_to_send

FRAME = ("input.png is a photograph of the real place, taken by us on site. Turn it into an unretouched photograph of the scene described "
         "below, set in this place: keep its landform, its mountains and ridges, its forest and their colours, the season, the weather and the "
         "direction of the light. Nothing in the picture is text: no letters, signs, logos, labels or watermark, no grain. People are small, "
         "seen at a distance or from behind, faces never close and never in focus.")


def crop(img, ratio, box):
    """Crop to the fractional box first, then centre crop to ratio (W:H)."""
    w, h = img.size
    if box:
        img = img.crop((round(box[0] * w), round(box[1] * h), round(box[2] * w), round(box[3] * h)))
        w, h = img.size
    rw, rh = (float(v) for v in ratio.split(":"))
    want = rw / rh
    if w / h > want:
        nw = round(h * want)
        return img.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    nh = round(w / want)
    return img.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project", help="the project's render folder (with render.yaml)")
    ap.add_argument("jobs")
    ap.add_argument("--only", help="comma separated job names")
    ap.add_argument("--count", type=int, default=2)
    ap.add_argument("--tag", default="a")
    ap.add_argument("--at-once", type=int, default=3)
    ap.add_argument("--dry-run", action="store_true", help="send nothing: lay out the folders and print exactly what each take would send, and where")
    args = ap.parse_args()

    project = load_project(args.project)
    check_outbound(project, args.dry_run)
    codex = project.codex()
    spec_path = pathlib.Path(args.jobs).resolve()
    spec = yaml.safe_load(spec_path.read_text(encoding="utf-8"))
    photos = pathlib.Path(spec["photos"])
    photos = photos if photos.is_absolute() else spec_path.parent / photos
    look = " ".join(spec.get("look", "").split())
    only = set(args.only.split(",")) if args.only else None

    jobs = []
    for job in spec["jobs"]:
        if only and job["name"] not in only:
            continue
        folder = project.work / "scenes" / job["name"]
        folder.mkdir(parents=True, exist_ok=True)
        crop(Image.open(picture_to_send(project, photos / job["photo"])).convert("RGB"), job["ratio"], job.get("crop")).save(folder / "input.png")
        digest = hashlib.sha256((folder / "input.png").read_bytes()).hexdigest()[:16]
        prompt = " ".join(f"{FRAME} Scene: {' '.join(job['prompt'].split())} Look: {look}".split())
        (folder / "prompt.txt").write_text(prompt, encoding="utf-8")
        for n in range(1, args.count + 1):
            jobs.append((folder, prompt, f"{job['name']}-{args.tag}{n}", job, digest))

    def run(item):
        folder, prompt, name, job, digest = item
        started = now()
        result = generate(folder, prompt, name, f"landscape {job['ratio']}", codex=codex, dry_run=args.dry_run)
        return item, started, now(), result

    if args.dry_run:
        for item in jobs:
            run(item)
        print(f"DRY RUN: {len(jobs)} takes laid out, nothing sent, no ledger row. A real run writes one row a take to {project.ledger}", flush=True)
        return
    with concurrent.futures.ThreadPoolExecutor(args.at_once) as pool:
        for (folder, prompt, name, job, digest), started, finished, (_, code, size) in pool.map(run, jobs):
            print(name, "exit", code, "size", size, flush=True)
            ledger_add(project, codex_row(job["name"], name, f"{spec_path.name} + {job['photo']}", digest, started, finished, size, code))


if __name__ == "__main__":
    main()
