"""What changed in a git repository, as one JSON, for a short note to people who do not read code.

Usage (run inside the repository, or pass --repo <path>):
  changes.py range <from> <to>   commits in <to> that <from> lacks, and the files changed between them
  changes.py since <ref>         the same from <ref> to HEAD
  changes.py last <n>            the last <n> commits on HEAD
  changes.py clip <file>         copy a UTF-8 text file to the clipboard (Windows; pbcopy on macOS)

The JSON holds: repo, from and to (full hashes), at (now), commits (hash, subject, body, date; merges left out,
oldest first), files (status, path, added, deleted; binary files show "-"), shortstat.
Read only: no pull request, no merge, no push, no change to the repository.
Run: uv run --no-project python -X utf8 "<skill dir>/scripts/changes.py" <command>
"""
import datetime
import json
import pathlib
import subprocess
import sys

EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"


def git(repo, *args, check=True):
    r = subprocess.run(["git", "-c", "core.quotepath=false", *args], cwd=repo, capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        sys.exit(f"git {' '.join(args)} failed:\n{r.stdout}{r.stderr}")
    return r.stdout.strip()


def resolve(repo, ref):
    return git(repo, "rev-parse", "--verify", f"{ref}^{{commit}}")


def commits(repo, base, head):
    rng = head if base == EMPTY_TREE else f"{base}..{head}"
    log = git(repo, "log", "--reverse", "--no-merges", "--date=iso-strict",
              "--format=%H%x1f%ad%x1f%s%x1f%b%x1e", rng)
    out = []
    for rec in filter(None, (x.strip() for x in log.split("\x1e"))):
        sha, date, subject, body = (rec.split("\x1f") + ["", "", ""])[:4]
        out.append({"hash": sha[:7], "date": date, "subject": subject, "body": body.strip()})
    return out


def files(repo, base, head):
    status = {}
    # --no-renames: a moved file shows as D (old path) and A (new path), which keeps paths whole
    for line in git(repo, "diff", "--name-status", "--no-renames", base, head).splitlines():
        code, path = line.split("\t", 1)
        status[path] = code
    out = []
    for line in git(repo, "diff", "--numstat", "--no-renames", base, head).splitlines():
        added, deleted, path = line.split("\t", 2)
        out.append({"status": status.get(path, "M")[:1], "path": path, "added": added, "deleted": deleted})
    return out


def report(repo, base_ref, head_ref):
    head = resolve(repo, head_ref)
    base = EMPTY_TREE if base_ref == EMPTY_TREE else resolve(repo, base_ref)
    print(json.dumps({
        "repo": pathlib.Path(repo).name,
        "from": base, "to": head,
        "at": datetime.datetime.now().isoformat(timespec="minutes"),
        "commits": commits(repo, base, head),
        "files": files(repo, base, head),
        "shortstat": git(repo, "diff", "--shortstat", base, head),
    }, ensure_ascii=False, indent=1))


def clip(path):
    p = pathlib.Path(path).resolve()
    if not p.is_file():
        sys.exit(f"no such file: {p}")
    if sys.platform == "win32":
        lit = str(p).replace("'", "''")
        ps = f"Set-Clipboard -Value (Get-Content -Raw -Encoding UTF8 -LiteralPath '{lit}')"
        subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)
    elif sys.platform == "darwin":
        subprocess.run(["pbcopy"], input=p.read_bytes(), check=True)
    else:
        sys.exit("clip works on Windows and macOS; on Linux use xclip or wl-copy")
    print(f"copied: {p}")


def main(argv):
    repo = "."
    if "--repo" in argv:
        i = argv.index("--repo")
        repo = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    if argv[:1] == ["clip"] and len(argv) == 2:
        return clip(argv[1])
    if not argv or argv[0] in ("-h", "--help"):
        sys.exit(__doc__)
    repo = git(repo, "rev-parse", "--show-toplevel")
    if argv[0] == "range" and len(argv) == 3:
        report(repo, argv[1], argv[2])
    elif argv[0] == "since" and len(argv) == 2:
        report(repo, argv[1], "HEAD")
    elif argv[0] == "last" and len(argv) == 2 and argv[1].isdigit():
        n = int(argv[1])
        r = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"HEAD~{n}"], cwd=repo,
                           capture_output=True, text=True)
        report(repo, r.stdout.strip() if r.returncode == 0 else EMPTY_TREE, "HEAD")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
