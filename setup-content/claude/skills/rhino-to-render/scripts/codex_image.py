"""The one call to the image generator that every generator script of this skill uses: the Codex CLI's image generation, which
runs inside the subscription of the account signed in to the CLI (no key, no paid API). A module, not a command.

`call` starts `codex exec` in a folder with a one-line request and the pictures to attach; the CLI saves the picture into that
folder. With dry_run nothing is started: the request is printed and saved as <name>.dry-run.json, so a person can read
exactly what would leave this PC and where it would go.
Codex gives 1672 x 941 for 16:9 and 1536 x 1024 for 3:2, whatever size is asked for (references/trials.md, Measured numbers)."""
import hashlib
import json
import pathlib
import subprocess
import time

from PIL import Image

TRIES, WAIT_S = 4, 20
WHERE = ("the Codex CLI on this PC, which sends the text and the attached pictures to its image generation service under the "
         "account signed in to it")


def command(codex, folder, ask, attach):
    """The process to start. The request stays on one line and comes before the pictures: the Windows launcher stops reading
    an argument at its first line break and still exits 0."""
    return list(codex) + ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "workspace-write", "-C", str(folder), ask] + [a for image in attach for a in ("-i", image)]


def describe(folder, cmd, ask, attach, name):
    """What a real call would send, as data: the program, the folder, each picture with its size and hash, and the text."""
    pictures = []
    for image in attach:
        path = pathlib.Path(folder) / image
        entry = {"file": image, "exists": path.exists()}
        if path.exists():
            with Image.open(path) as im:
                entry.update({"pixels": list(im.size), "bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
        pictures.append(entry)
    return {"dry_run": True, "sent": False, "to": WHERE, "program": cmd[0], "arguments": cmd[1:], "folder": str(folder), "pictures": pictures,
            "text": ask, "result_file": str(pathlib.Path(folder) / f"{name}.png"), "log_file": str(pathlib.Path(folder) / f"{name}.log")}


def call(folder, ask, name, attach=(), codex=("codex",), dry_run=False):
    """One request for one picture, saved by the CLI as <folder>/<name>.png. Returns (exit code, picture size or None).
    Judge by the size: a run can exit 0 without a picture."""
    folder = pathlib.Path(folder)
    cmd = command(codex, folder, ask, attach)
    if dry_run:
        plan = describe(folder, cmd, ask, attach, name)
        (folder / f"{name}.dry-run.json").write_text(json.dumps(plan, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"DRY RUN {name}: nothing is sent.", flush=True)
        print(f"  to       {WHERE}", flush=True)
        print(f"  program  {cmd[0]}", flush=True)
        print(f"  folder   {folder}", flush=True)
        for p in plan["pictures"]:
            print("  picture  " + (f"{p['file']} {p['pixels'][0]}x{p['pixels'][1]} {p['bytes'] / 1e6:.2f} MB sha256 {p['sha256'][:16]}" if p["exists"] else f"{p['file']} MISSING"), flush=True)
        print(f"  result   {plan['result_file']}", flush=True)
        print(f"  text     ({len(ask)} characters) {ask}", flush=True)
        return None, None
    code = None
    with open(folder / f"{name}.log", "w", encoding="utf-8", errors="replace") as log:
        for _ in range(TRIES):
            try:
                code = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL).returncode
                break
            except OSError as error:  # Windows can refuse a launch for a moment, and one refusal should not lose the other pictures
                print(name, "launch refused, trying again:", error, flush=True)
                time.sleep(WAIT_S)
    target = folder / f"{name}.png"
    if not target.exists():
        return code, None
    with Image.open(target) as im:
        return code, im.size


def generate(folder, prompt, name, size="landscape 16:9", images=("input.png",), codex=("codex",), dry_run=False):
    """One image from pictures in the folder, the base picture first. Returns (name, exit code, size or None)."""
    ask = (f"Use your image generation tool. Attached is input.png. Instruction for the image: {prompt} Size: {size}. "
           f"Generate exactly one image and do not write any code. Afterwards copy the generated file into the current folder as {name}.png and report its pixel size.")
    code, got = call(folder, ask, name, images, codex, dry_run)
    return name, code, got
