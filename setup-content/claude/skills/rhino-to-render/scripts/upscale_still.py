"""A picked still enlarged for print: optional centre crop, Real-ESRGAN x4plus by tiles, Lanczos to the long side, sRGB JPEG under a size (or PNG when the out name ends in .png)
(SKILL.md, step 7). The picture never leaves this PC.

    uv run --no-project --python 3.12 --index https://download.pytorch.org/whl/cu128 --with "torch==2.8.0+cu128" --with spandrel --with pillow --with numpy python -X utf8 upscale_still.py <in.png> <out.jpg> [--long 6000] [--aspect 3:2] [--max-mb 10] [--tile 512]

The model runs on this machine (GPU when torch sees one, else CPU). Its weights are RealESRGAN_x4plus.pth in
%LOCALAPPDATA%/rhino-to-render/models (or the folder named by R2R_MODELS), fetched once from the Real-ESRGAN project's release
page (BSD 3-Clause; not part of this skill), checked by SHA-256 and read as tensors only. Nothing is written into the skill's folder."""
import argparse
import hashlib
import io
import os
import pathlib
import sys
import time
import urllib.request

import numpy as np
from PIL import Image, ImageCms

sys.dont_write_bytecode = True   # before the local import below: no __pycache__ in the skill's folder
from wall_sidecar import pass_on  # noqa: E402

WEIGHTS = "RealESRGAN_x4plus.pth"
URL = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth"
SHA256 = "4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1"


def weights_path():
    folder = pathlib.Path(os.environ.get("R2R_MODELS") or pathlib.Path(os.environ.get("LOCALAPPDATA", pathlib.Path.home())) / "rhino-to-render" / "models")
    path = folder / WEIGHTS
    if not path.exists():
        folder.mkdir(parents=True, exist_ok=True)
        print("fetching", URL, flush=True)
        urllib.request.urlretrieve(URL, path)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != SHA256:
        sys.exit(f"{path}: SHA-256 {digest} is not the release's {SHA256}; delete it and run again")
    return path


def load_model(device):
    import torch
    from spandrel import ModelLoader
    state = torch.load(weights_path(), map_location="cpu", weights_only=True)  # tensors only: no code runs from the file
    model = ModelLoader().load_from_state_dict(state)
    if model.scale != 4:
        sys.exit(f"expected a 4x model, got {model.scale}x")
    return model.to(device).eval()


def upscale(model, img, device, tile, pad=32):
    """4x by overlapping tiles, so memory stays bounded on any picture size."""
    import torch
    a = torch.from_numpy(np.asarray(img, np.float32) / 255.0).permute(2, 0, 1)[None]
    _, _, h, w = a.shape
    out = torch.zeros((1, 3, h * 4, w * 4))
    with torch.inference_mode():
        for y in range(0, h, tile):
            for x in range(0, w, tile):
                y0, x0 = max(y - pad, 0), max(x - pad, 0)
                y1, x1 = min(y + tile + pad, h), min(x + tile + pad, w)
                piece = model(a[:, :, y0:y1, x0:x1].to(device)).float().cpu()
                ty, tx = (y - y0) * 4, (x - x0) * 4
                th, tw = (min(y + tile, h) - y) * 4, (min(x + tile, w) - x) * 4
                out[:, :, y * 4:y * 4 + th, x * 4:x * 4 + tw] = piece[:, :, ty:ty + th, tx:tx + tw]
    arr = (out[0].clamp(0, 1).permute(1, 2, 0).numpy() * 255.0 + 0.5).astype(np.uint8)
    return Image.fromarray(arr)


def crop_to(img, aspect):
    """Centre crop to width / height = aspect."""
    w, h = img.size
    if w / h > aspect:
        nw = round(h * aspect)
        return img.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    nh = round(w / aspect)
    return img.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))


def save_jpeg(img, path, max_mb, keep=None):
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    for q in (92, 90, 88, 85, 82, 80):
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=q, subsampling=0 if q >= 90 else 2, icc_profile=icc, dpi=(300, 300), **(keep or {}))
        if buf.tell() <= max_mb * 1024 * 1024 or q == 80:
            path.write_bytes(buf.getvalue())
            return q, buf.tell()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--long", type=int, default=6000, help="long side in pixels: 6000 at 3:2 crops to every proposal box at 300 dpi")
    ap.add_argument("--aspect", help="W:H centre crop before enlarging, the slot's ratio")
    ap.add_argument("--max-mb", type=float, default=10)
    ap.add_argument("--tile", type=int, default=512)
    args = ap.parse_args()
    import torch   # here, so --help and the crop and save functions need no torch
    t0 = time.time()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    img = Image.open(args.src).convert("RGB")
    if args.aspect:
        w, h = (float(v) for v in args.aspect.split(":"))
        img = crop_to(img, w / h)
    model = load_model(device)
    big = upscale(model, img, device, args.tile)
    scale = args.long / max(big.size)
    if abs(scale - 1) > 1e-3:
        big = big.resize((round(big.width * scale), round(big.height * scale)), Image.LANCZOS)
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    keep = pass_on(args.src, "PNG" if out.suffix.lower() == ".png" else "JPEG")   # the mark of a wall photograph, if it has one
    if out.suffix.lower() == ".png":  # a slot that asks for PNG: lossless, sRGB tagged, no size limit
        icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        big.save(out, "PNG", icc_profile=icc, dpi=(300, 300), **keep)
        kind, size = "PNG", out.stat().st_size
    else:
        q, size = save_jpeg(big, out, args.max_mb, keep)
        kind = f"JPEG q{q}"
    print(f"{out.name}: {img.size[0]}x{img.size[1]} -> {big.size[0]}x{big.size[1]}, {kind} {size / 1e6:.1f} MB, {device}, {time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    main()
