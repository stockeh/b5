# /// script
# dependencies = ["pillow", "numpy"]
# ///
"""Contact sheet of prepared sets, lit by a low sun with height self-shadowing.

  uv run scripts/flagstaff/r5/assets-sheet.py <dir> <out.jpg> [id ...]
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont


def font(size, bold=False):
    for f in (f"/usr/share/fonts/truetype/dejavu/DejaVuSans{'-Bold' if bold else ''}.ttf",
              "/System/Library/Fonts/Helvetica.ttc"):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default()


def load(d, i, m, s):
    return np.asarray(Image.open(Path(d) / f"{i}-{m}.webp").convert("RGB").resize((s, s), Image.LANCZOS), np.float32) / 255


def lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lit(d, e, s=512):
    c, n, a = load(d, e["id"], "color", s), load(d, e["id"], "normal", s) * 2 - 1, load(d, e["id"], "arm", s)
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-4)
    L = np.array([-0.62, 0.55, 0.56], np.float32)
    L /= np.linalg.norm(L)
    h = a[..., 2] * e["depthUv"] * s  # texels
    step = np.array([L[0], -L[1]]) / np.hypot(L[0], L[1])
    rise = L[2] / np.hypot(L[0], L[1])
    occ = np.zeros_like(h)
    for t in range(1, 24, 1):
        o = np.round(step * t * 1.5).astype(int)
        occ = np.maximum(occ, (np.roll(h, (-o[1], -o[0]), (0, 1)) - h - t * 1.5 * rise) / 2)
    vis = 1 - 0.85 * np.clip(occ, 0, 1)
    ndl = np.clip(n @ L, 0, 1) * vis
    V = np.array([0, 0, 1], np.float32)
    H = (L + V) / np.linalg.norm(L + V)
    r = np.clip(a[..., 1], 0.15, 1)
    al = r * r
    nh = np.clip(n @ H, 0, 1)
    D = al ** 2 / (np.pi * (nh ** 2 * (al ** 2 - 1) + 1) ** 2)
    base = lin(c)
    m = e.get("metalness", 0)
    f0 = 0.04 * (1 - m) + base * m
    sun = np.array([1.0, 0.93, 0.84]) * 2.1
    sky = np.array([0.42, 0.48, 0.58]) * 0.8
    amb = a[..., :1] * sky * (0.75 + 0.25 * n[..., 2:])
    out = base * (1 - m) * (amb + sun * ndl[..., None]) + f0 * (D[..., None] * 0.8 * ndl[..., None] * sun + amb * m * 1.6)
    out = out * (2.51 * out + 0.03) / (out * (2.43 * out + 0.59) + 0.14)
    out = np.clip(out, 0, 1) ** (1 / 2.2)
    if e.get("alpha"):
        al = np.asarray(Image.open(Path(d) / f"{e['id']}-color.webp").getchannel("A").resize((s, s), Image.LANCZOS), np.float32)[..., None] / 255
        out = out * al + np.array([0.16, 0.18, 0.21]) * (1 - al)
    return Image.fromarray((out * 255).astype(np.uint8))


def sheet(d, path, ids=(), cols=8, s=320):
    sets = json.loads((Path(d) / "index.json").read_text())["sets"]
    if ids:
        sets = [e for e in sets if e["id"] in ids]
    sets.sort(key=lambda e: e["area"])
    pad, cap, top = 10, 46, 64
    strip = s // 4
    cw, ch = s + pad, s + strip + cap + pad
    rows = (len(sets) + cols - 1) // cols
    im = Image.new("RGB", (cols * cw + pad, rows * ch + top + pad), (24, 24, 26))
    dr = ImageDraw.Draw(im)
    dr.text((pad + 4, 16), f"Flagstaff Road, round 5: {len(sets)} CC0 PBR sets", font=font(28, True), fill=(240, 240, 240))
    dr.text((im.width - 760, 26), "Lit with low sun and self-shadowing. Strip: albedo, normal, occlusion, roughness.",
            font=font(17), fill=(170, 170, 170))
    for k, e in enumerate(sets):
        x, y = pad + k % cols * cw, top + k // cols * ch
        im.paste(lit(d, e).resize((s, s), Image.LANCZOS), (x, y))
        arm = Image.open(Path(d) / f"{e['id']}-arm.webp").convert("RGB").resize((strip, strip), Image.LANCZOS)
        tiles = [Image.open(Path(d) / f"{e['id']}-{m}.webp").convert("RGB").resize((strip, strip), Image.LANCZOS)
                 for m in ("color", "normal")] + [ch_.convert("RGB") for ch_ in arm.split()[:2]]
        for j, t in enumerate(tiles):
            im.paste(t, (x + j * strip, y + s))
        tag = " ".join([p for p in e["proposals"] if p[0] in "GS"][:3])
        dr.text((x + 2, y + s + strip + 5), e["id"], font=font(17, True), fill=(240, 240, 240))
        dr.text((x + s - 2, y + s + strip + 6), tag, font=font(15, True), fill=(230, 180, 110), anchor="ra")
        src = ("PH " if e["provider"] == "polyhaven" else "ACG ") + e["sourceId"]
        dr.text((x + 2, y + s + strip + 26), f"{src}  ·  {e['tileMetres']:g} m", font=font(14), fill=(160, 160, 165))
    im.save(path, quality=88)


if __name__ == "__main__":
    sheet(sys.argv[1], sys.argv[2], sys.argv[3:])
