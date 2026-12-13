"""Make the pictures and videos of a web page light: each in a small version for where it is shown small and a large
one for where it is opened.

    uv run --no-project --with pillow --with imageio-ffmpeg --with pyyaml python -X utf8 media_to_web.py <files or folders ...> --out <dir> [--config media.yaml]

For every picture (jpg, png, tif, bmp, webp, gif's first frame):
  <name>.thumb.webp   long edge 480 px, for grids, lists and cards
  <name>.full.webp    long edge 2400 px, for the opened view
For every video (mp4, mov, m4v, webm, avi, mkv):
  <name>.poster.webp  one still, shown before anything plays
  <name>.preview.mp4  a short, small, silent clip for a thumbnail that moves (6 s, 480 px high)
  <name>.full.mp4     1080 px high at most, H.264 with the index at the front so it starts while loading
Nothing is ever enlarged. Transparency is kept. A drawing or diagram with few colours is stored lossless, so its lines
stay clean. A source that did not change since the last run is skipped (manifest.json in --out holds each source's
hash, and the width, height and bytes of what was made). SVG and PDF are not touched: copy them as they are.

--config: a YAML file that changes the numbers, all optional:
  image: {thumb: 480, full: 2400, thumb_quality: 72, full_quality: 82, lossless_colours: 512}
  video: {poster_at: 0.1, preview_seconds: 6, preview_height: 480, preview_crf: 30, full_height: 1080, full_crf: 23, audio_kbps: 128}
  budget_kb: {thumb: 80, full: 700, poster: 150, preview: 900, video_kbps: 6000, total: <none>}
Files over their budget are listed at the end (a full video by its bit rate), and so is the sum of every file made for
the sources given when it is over `total` (set it for a deck sent as one file); the run does not fail on them.
"""
import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import sys

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
PICS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp", ".gif"}
VIDS = {".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"}
DEFAULT = {"image": {"thumb": 480, "full": 2400, "thumb_quality": 72, "full_quality": 82, "lossless_colours": 512},
           "video": {"poster_at": 0.1, "preview_seconds": 6, "preview_height": 480, "preview_crf": 30,
                     "full_height": 1080, "full_crf": 23, "audio_kbps": 128},
           "budget_kb": {"thumb": 80, "full": 700, "poster": 150, "preview": 900, "video_kbps": 6000}}


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()[:16]


def few_colours(im, limit):
    s = im.convert("RGB")
    s.thumbnail((400, 400))
    return s.getcolors(limit) is not None            # None when there are more than `limit` colours


def picture(src, out, c):
    im = Image.open(src)
    try:
        im.seek(0)
    except EOFError:
        pass
    alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
    im = im.convert("RGBA" if alpha else "RGB")
    flat = few_colours(im, c["lossless_colours"])
    made = {}
    for kind in ("thumb", "full"):
        v = im.copy()
        v.thumbnail((c[kind], c[kind]), Image.LANCZOS)   # never enlarges
        dst = out / f"{src.stem}.{kind}.webp"
        if flat:
            v.save(dst, "WEBP", lossless=True, method=6)
        else:
            v.save(dst, "WEBP", quality=c[f"{kind}_quality"], method=6)
        made[kind] = {"file": dst.name, "w": v.width, "h": v.height, "bytes": dst.stat().st_size}
    return made, f"{im.width}x{im.height}" + (", lossless" if flat else "")


def probe(ff, src):
    """Width, height, seconds and whether there is sound, read from what ffmpeg prints about the file."""
    t = subprocess.run([ff, "-hide_banner", "-i", str(src)], capture_output=True, text=True, encoding="utf-8", errors="replace").stderr
    m = re.search(r"Video:.*?(\d{2,5})x(\d{2,5})", t)
    d = re.search(r"Duration: (\d+):(\d+):([\d.]+)", t)
    if not m or not d:
        raise RuntimeError(f"not read as a video: {src.name}")
    secs = int(d.group(1)) * 3600 + int(d.group(2)) * 60 + float(d.group(3))
    w, h = int(m.group(1)), int(m.group(2))
    if re.search(r"rotate\s*:\s*(90|270)|displaymatrix: rotation of -?(90|270)", t):
        w, h = h, w
    return w, h, secs, "Audio:" in t


def run(ff, args):
    r = subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-y", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise RuntimeError(r.stderr.strip()[-400:])


def video(ff, src, out, c):
    w, h, secs, sound = probe(ff, src)
    made = {}
    even = lambda hh: f"scale=-2:{min(hh, h) // 2 * 2}"      # never enlarges; even sizes for H.264
    poster = out / f"{src.stem}.poster.webp"
    tmp = out / f"{src.stem}.poster.tmp.png"
    run(ff, ["-ss", f"{secs * c['poster_at']:.2f}", "-i", str(src), "-frames:v", "1", "-vf", even(c["full_height"]), str(tmp)])
    im = Image.open(tmp).convert("RGB")
    im.save(poster, "WEBP", quality=80, method=6)
    tmp.unlink()
    made["poster"] = {"file": poster.name, "w": im.width, "h": im.height, "bytes": poster.stat().st_size}
    prev = out / f"{src.stem}.preview.mp4"
    start = max(0.0, min(secs * c["poster_at"], secs - c["preview_seconds"]))
    run(ff, ["-ss", f"{start:.2f}", "-i", str(src), "-t", str(c["preview_seconds"]), "-an", "-vf", even(c["preview_height"]) + ",fps=24",
             "-c:v", "libx264", "-preset", "slow", "-crf", str(c["preview_crf"]), "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(prev)])
    made["preview"] = {"file": prev.name, "bytes": prev.stat().st_size, "seconds": min(secs, c["preview_seconds"])}
    full = out / f"{src.stem}.full.mp4"
    audio = ["-c:a", "aac", "-b:a", f"{c['audio_kbps']}k"] if sound else ["-an"]
    run(ff, ["-i", str(src), "-vf", even(c["full_height"]), "-c:v", "libx264", "-preset", "slow", "-crf", str(c["full_crf"]),
             "-pix_fmt", "yuv420p", *audio, "-movflags", "+faststart", str(full)])
    fw, fh, _, _ = probe(ff, full)
    made["full"] = {"file": full.name, "w": fw, "h": fh, "bytes": full.stat().st_size, "seconds": round(secs, 1)}
    return made, f"{w}x{h}, {secs:.0f} s" + ("" if sound else ", silent")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("sources", nargs="+")
    ap.add_argument("--out", required=True)
    ap.add_argument("--config")
    ap.add_argument("--force", action="store_true", help="make everything again, also what did not change")
    a = ap.parse_args()
    cfg = json.loads(json.dumps(DEFAULT))
    if a.config:
        import yaml
        for k, v in (yaml.safe_load(pathlib.Path(a.config).read_text(encoding="utf-8")) or {}).items():
            cfg.setdefault(k, {}).update(v or {})
    out = pathlib.Path(a.out)
    if pathlib.Path(__file__).resolve().parent.parent in out.resolve().parents:
        sys.exit("--out must not be inside the skill folder")
    out.mkdir(parents=True, exist_ok=True)
    files = []
    for s in a.sources:
        p = pathlib.Path(s)
        files += sorted(q for q in p.rglob("*") if q.is_file()) if p.is_dir() else [p]
    files = [f for f in files if f.suffix.lower() in PICS | VIDS and out.resolve() not in f.resolve().parents]
    stems = {}
    for f in files:
        if f.stem in stems:
            sys.exit(f"two sources with the same name would write the same files: {stems[f.stem]} and {f}")
        stems[f.stem] = f
    mf = out / "manifest.json"
    man = json.loads(mf.read_text(encoding="utf-8")) if mf.exists() else {}
    ff = None
    rows, over, failed = [], [], []
    for f in files:
        h = sha(f) + "|" + hashlib.sha256(json.dumps([cfg["image"], cfg["video"]], sort_keys=True).encode()).hexdigest()[:8]
        key = f.name
        old = man.get(key)
        if old and old.get("hash") == h and not a.force and all((out / v["file"]).exists() for v in old["made"].values()):
            rows.append((f.name, f.stat().st_size, old["made"], "unchanged"))
            continue
        try:
            if f.suffix.lower() in PICS:
                made, note = picture(f, out, cfg["image"])
            else:
                if ff is None:
                    import imageio_ffmpeg
                    ff = imageio_ffmpeg.get_ffmpeg_exe()
                made, note = video(ff, f, out, cfg["video"])
        except Exception as e:                           # one bad file does not stop the rest
            failed.append((f.name, str(e)[:200]))
            continue
        man[key] = {"hash": h, "source_bytes": f.stat().st_size, "made": made}
        rows.append((f.name, f.stat().st_size, made, note))
    mf.write_text(json.dumps(man, ensure_ascii=False, indent=1), encoding="utf-8")
    tot_in = tot_out = 0
    for name, size, made, note in rows:
        tot_in += size
        tot_out += sum(v["bytes"] for v in made.values())
        parts = ", ".join(f"{k} {v['bytes'] / 1024:.0f} KB" for k, v in made.items())
        print(f"{name} ({size / 1e6:.1f} MB, {note}) -> {parts}")
        for k, v in made.items():
            if k == "full" and v["file"].endswith(".mp4"):       # a video is judged by its bit rate, not its size
                rate = v["bytes"] * 8 / 1000 / max(v.get("seconds") or 1, 1)
                if rate > cfg["budget_kb"]["video_kbps"]:
                    over.append(f"{v['file']}: {rate:.0f} kbit/s, budget {cfg['budget_kb']['video_kbps']} kbit/s")
                continue
            lim = cfg["budget_kb"].get(k)
            if lim and v["bytes"] / 1024 > lim:
                over.append(f"{v['file']}: {v['bytes'] / 1024:.0f} KB, budget {lim} KB")
    print(f"{len(rows)} sources, {tot_in / 1e6:.1f} MB -> {tot_out / 1e6:.1f} MB in {out}")
    total = cfg["budget_kb"].get("total")
    if total and tot_out / 1024 > total:
        over.append(f"all files made: {tot_out / 1024:.0f} KB, budget {total} KB")
    for o in over:
        print("over budget:", o)
    for n, e in failed:
        print("FAILED:", n, e)
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
