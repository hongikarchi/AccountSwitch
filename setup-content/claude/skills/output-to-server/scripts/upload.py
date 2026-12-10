"""Upload changed result files to a file server (a shared folder), as a table says.

Usage:
  upload.py --config <server.yaml>                   list what would go up; copies nothing
  upload.py --config <server.yaml> go                copy that list (after the user approved it)
  upload.py --config <server.yaml> go <name> ...     copy only items whose id is <name> or whose source path contains it
  upload.py --config <server.yaml> --root <folder>   use <folder> as the server root for this run

The server root is taken from, in order: --root, the environment variable named by the table's `root_env`,
`root` in server.local.yaml beside the table (keep that file out of git), `root` in the table. The root must exist;
it is never created.

Rules kept on every run:
- A file goes up only when its content changed since its last upload (sha256, kept in the table's `state` file).
- Names on the server are YYMMDD_<name><ext>: the upload day, or the file's own day with `date: file`.
  A name already taken (in the folder or its old/) gets _b, _c, ...: nothing is ever overwritten.
- Each copy is written as <name>.partial, checked by size and sha256, then renamed to its name.
- `old: true`: after the new file is up and checked, earlier dated files of the same item move into old/ beside it.
  Person copies, files matching `keep`, and files open in a program (a lock file beside them) never move.
- A source file open in a program is skipped. `once` items go up only if no file of that name is there yet.
- Every upload and move is recorded in the state file and in a CSV log beside it.
- Folder READMEs named by the table are not edited here: the run prints which ones to update.
Run: uv run --no-project --with pyyaml python -X utf8 "<skill dir>/scripts/upload.py" --config <server.yaml>
"""
import argparse
import csv
import datetime
import fnmatch
import glob
import hashlib
import json
import os
import pathlib
import re
import shutil
import sys

import yaml

HERE = pathlib.Path(__file__).resolve().parent
DEFAULT_LOCKS = ["{name}.rhl", "{stem}.rhl", "~${name}", ".~lock.{name}#", "~$*{stem}*"]


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 22), b""):
            h.update(b)
    return h.hexdigest()


class Table:
    def __init__(self, path, root_arg):
        self.path = pathlib.Path(path).resolve()
        self.dir = self.path.parent
        self.cfg = yaml.safe_load(self.path.read_text(encoding="utf-8")) or {}
        self.base = (self.dir / self.cfg.get("base", ".")).resolve()
        if "state" not in self.cfg:
            sys.exit("the table needs `state:` (where the upload record is kept, outside the skill folder)")
        self.state_path = (self.dir / self.cfg["state"]).resolve()
        self.log_path = self.state_path.with_suffix(".csv")
        self.locks = self.cfg.get("locks", DEFAULT_LOCKS)
        self.keep = self.cfg.get("keep", [])
        self.root = self.find_root(root_arg)

    def find_root(self, root_arg):
        local = self.dir / "server.local.yaml"
        env = self.cfg.get("root_env")
        for value in (root_arg,
                      os.environ.get(env) if env else None,
                      (yaml.safe_load(local.read_text(encoding="utf-8")) or {}).get("root") if local.exists() else None,
                      self.cfg.get("root")):
            if value:
                root = pathlib.Path(value)
                if not root.is_dir():
                    sys.exit(f"server root not reachable: {root}")
                return root
        sys.exit("no server root: give --root, set root_env, or write root in server.local.yaml or the table")

    def state(self):
        return json.loads(self.state_path.read_text(encoding="utf-8")) if self.state_path.exists() else {}

    def locked(self, p):
        for pat in self.locks:
            q = pat.format(name=p.name, stem=p.stem)
            if any(ch in q for ch in "*?["):
                if any(fnmatch.fnmatch(x.name, q) for x in p.parent.iterdir() if x != p):
                    return True
            elif (p.parent / q).exists():
                return True
        return False


def free_name(folder, stem, ext, taken):
    for tail in [""] + [f"_{c}" for c in "bcdefghijklmnopqrstuvwxyz"]:
        name = f"{stem}{tail}{ext}"
        if name not in taken and not (folder / name).exists() and not (folder / "old" / name).exists():
            return name
    sys.exit(f"no free name for {stem}{ext} in {folder}")


def earlier(t, folder, names, ext, never):
    """Dated files of these names (YYMMDD_<name>, maybe _b ...) in folder: they move to old/ after an upload."""
    if not folder.is_dir():
        return []
    pat = re.compile(r"\d{6}_(?:%s)(?:_[b-z])?" % "|".join(re.escape(n) for n in names))
    out = []
    for p in sorted(folder.iterdir()):
        if not p.is_file() or p.suffix.lower() != ext.lower() or not pat.fullmatch(p.stem):
            continue
        if p.name in never or any(fnmatch.fnmatch(p.name, k) for k in t.keep):
            continue
        out.append(p.name)
    return out


def plan(t):
    state = t.state()
    today = datetime.date.today().strftime("%y%m%d")
    todo, skipped, taken = [], [], set()
    for it in t.cfg.get("items", []):
        found = sorted(glob.glob(str(t.base / it["src"]), recursive=True))
        if not found:
            skipped.append((it["src"], "no such source file"))
        for s in found:
            src = pathlib.Path(s)
            if not src.is_file():
                continue
            rel = src.relative_to(t.base).as_posix()
            if t.locked(src):
                skipped.append((rel, "open in a program (lock file beside it)"))
                continue
            h = sha(src)
            prev = state.get(rel)
            if prev and prev.get("sha256") == h:
                continue
            folder = t.root / it["dest"]
            stem = it.get("name") or src.stem
            full = f"{stem}{it.get('suffix', '')}"
            if it.get("once") and folder.is_dir() and any(re.fullmatch(r"(\d{6}_)?%s(_[b-z])?" % re.escape(full), p.stem)
                                                          for p in folder.iterdir() if p.suffix == src.suffix):
                skipped.append((rel, "once: already on the server"))
                continue
            day = (datetime.date.fromtimestamp(src.stat().st_mtime).strftime("%y%m%d")
                   if it.get("date") == "file" else today)
            name = free_name(folder, f"{day}_{full}", src.suffix, taken)
            taken.add(name)
            row = {"id": it.get("id", ""), "src": rel, "sha256": h, "bytes": src.stat().st_size,
                   "dest": it["dest"], "name": name, "why": "changed" if prev else "new",
                   "new_folder": not folder.is_dir(), "readme": it.get("readme")}
            person = it.get("person") or (f"{stem}{it['person_suffix']}" if it.get("person_suffix") else None)
            if person:
                row["person"] = free_name(folder, f"{day}_{person}", src.suffix, taken)
                taken.add(row["person"])
            if it.get("old"):
                old = earlier(t, folder, [full] + list(it.get("old_names", [])), src.suffix, taken)
                if old:
                    row["old"] = old
            todo.append(row)
    return todo, skipped


def show(t, todo, skipped):
    print(f"server root: {t.root}")
    if not todo:
        print("nothing to upload (no result changed since its last upload)")
    for r in todo:
        extra = f"  + person copy {r['person']}" if r.get("person") else ""
        folder = "  (new folder)" if r["new_folder"] else ""
        print(f"[{r['why']}] {r['src']}  ->  {r['dest']}/{r['name']}  ({r['bytes'] / 1e6:.1f} MB){extra}{folder}")
        for name in r.get("old", []):
            if t.locked(t.root / r["dest"] / name):
                print(f"    earlier {name}  stays (open in a program)")
            else:
                print(f"    earlier {name}  ->  {r['dest']}/old/")
    for rel, why in skipped:
        print(f"skipped: {rel} ({why})")


def log(t, row):
    new = not t.log_path.exists()
    t.log_path.parent.mkdir(parents=True, exist_ok=True)
    with open(t.log_path, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["at", "src", "dest", "name", "bytes", "sha256"])
        w.writerow(row)


def copy_one(src, dst, size, digest):
    if dst.exists():
        sys.exit(f"stop: {dst} exists (never overwrite)")
    part = dst.with_name(dst.name + ".partial")
    if part.exists():
        sys.exit(f"stop: {part} is left from an earlier run; check it and remove it by hand")
    shutil.copy2(src, part)
    if part.stat().st_size != size or sha(part) != digest:
        part.unlink()
        sys.exit(f"stop: the copy of {src} differs from its source; nothing kept")
    if dst.exists():
        part.unlink()
        sys.exit(f"stop: {dst} appeared during the copy (never overwrite)")
    os.rename(part, dst)


def go(t, todo, only):
    if only:
        todo = [r for r in todo if any(o == r["id"] or o in r["src"] for o in only)]
    state = t.state()
    readmes = set()
    for r in todo:
        src, folder = t.base / r["src"], t.root / r["dest"]
        folder.mkdir(parents=True, exist_ok=True)
        now = datetime.datetime.now().isoformat(timespec="seconds")
        for name in [r["name"]] + ([r["person"]] if r.get("person") else []):
            copy_one(src, folder / name, r["bytes"], r["sha256"])
            print(f"uploaded: {r['dest']}/{name}")
            log(t, [now, r["src"], r["dest"], name, r["bytes"], r["sha256"]])
        state[r["src"]] = {"sha256": r["sha256"], "uploaded_as": f"{r['dest']}/{r['name']}", "at": now}
        t.state_path.parent.mkdir(parents=True, exist_ok=True)
        t.state_path.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
        for name in r.get("old", []):  # the new file is up and checked: earlier versions move to old/
            prev, dst = folder / name, folder / "old" / name
            if not prev.exists():
                continue
            if t.locked(prev):
                print(f"left in place: {r['dest']}/{name} (open in a program)")
                continue
            if dst.exists():
                print(f"left in place: {r['dest']}/{name} (old/ has a file of that name)")
                continue
            dst.parent.mkdir(exist_ok=True)
            try:
                os.rename(prev, dst)
            except OSError as e:
                print(f"left in place: {r['dest']}/{name} ({e})")
                continue
            print(f"moved: {r['dest']}/{name}  ->  old/")
            log(t, [datetime.datetime.now().isoformat(timespec="seconds"), r["src"], f"{r['dest']}/old", name, "", "moved"])
        if r.get("readme"):
            readmes.add(r["readme"])
    if not todo:
        print("nothing uploaded")
    for rd in sorted(readmes):
        print(f"update the README: {rd} (what each new file is, one line per kind)")


def main(argv):
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--config")
    ap.add_argument("--root")
    ap.add_argument("-h", "--help", action="store_true")
    ap.add_argument("cmd", nargs="*")
    a = ap.parse_args(argv)
    if a.help or not a.config:
        sys.exit(__doc__)
    t = Table(a.config, a.root)
    todo, skipped = plan(t)
    if not a.cmd:
        show(t, todo, skipped)
    elif a.cmd[0] == "go":
        go(t, todo, a.cmd[1:])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
