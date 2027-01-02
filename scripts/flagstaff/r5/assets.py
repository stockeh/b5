# /// script
# dependencies = ["pillow", "numpy", "scipy"]
# ///
"""Prepare CC0 PBR sets for round 5 from Poly Haven and ambientCG.

  uv run scripts/flagstaff/r5/assets.py [name ...] [--out DIR] [--check]

Each set is three square WebPs (opaque and tileable, except cutout atlases) in the layout read by
components/flagstaff/r5/optimize-textures.ts:
  <id>-color.webp   sRGB albedo
  <id>-normal.webp  linear OpenGL tangent-space normal
  <id>-arm.webp     linear R occlusion, G roughness, B height centred at 0.5
The catalog lives in assets-catalog.json and the builder writes index.json.
"""
from argparse import ArgumentParser
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from io import BytesIO
import json
from pathlib import Path
import time
from urllib import request
from zipfile import ZipFile

import numpy as np
from PIL import Image
from scipy import ndimage

Image.MAX_IMAGE_PIXELS = None
HERE = Path(__file__).resolve().parent
CACHE = Path("build/flagstaff/r5-assets")
OUT = "build/flagstaff/r5-assets/out"
LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)
LICENSES = {"polyhaven": "https://polyhaven.com/license", "ambientcg": "https://docs.ambientcg.com/license/"}


def fetch(url, path):
    path = Path(path)
    if path.exists():
        return path.read_bytes()
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(4):
        try:
            req = request.Request(url, headers={"User-Agent": "FlagstaffRoadAssetBuilder/1.0"})
            with request.urlopen(req, timeout=180) as res:
                data = res.read()
            tmp = path.with_suffix(path.suffix + f".{time.time_ns()}.part")
            tmp.write_bytes(data)
            tmp.replace(path)
            return data
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def fetch_json(url, name):
    return json.loads(fetch(url, CACHE / "meta" / f"{name}.json"))


# ---------------------------------------------------------------- sources

def load_polyhaven(spec, res):
    sid, prefix = spec["id"], spec.get("prefix", "")
    files = fetch_json(f"https://api.polyhaven.com/files/{sid}", f"ph-{sid}-files")
    info = fetch_json(f"https://api.polyhaven.com/info/{sid}", f"ph-{sid}-info")
    lower = {k.lower(): k for k in files}

    def pick(*names):
        for n in names:
            k = lower.get((prefix + n).lower())
            if k:
                return files[k]
        return None

    wanted = {
        "color": pick(spec.get("colorMap", "diff"), "diffuse", "col_01", "col_1", "col"),
        "normal": pick("nor_gl"),
        "rough": pick("rough", "roughness"),
        "ao": pick("ao"),
        "height": pick("disp", "displacement"),
        "metal": pick("metal", "metallic"),
        "arm": pick("arm"),
        "alpha": pick("alpha") if spec.get("alpha") else None,
    }
    if wanted["color"] is None:
        raise KeyError(f"{sid}: no colour in {list(files)}")
    if wanted["rough"] is not None and wanted["ao"] is not None:
        wanted["arm"] = None
    jobs = {}
    for key, entry in wanted.items():
        if entry is None:
            continue
        level = entry.get(res) or entry[max((r for r in entry if r.endswith("k")), key=lambda r: int(r[:-1]))]
        fmt = "png" if key == "height" and "png" in level else ("jpg" if "jpg" in level else "png")
        jobs[key] = level[fmt]["url"]
    with ThreadPoolExecutor(6) as ex:
        blobs = dict(zip(jobs, ex.map(lambda u: fetch(u, CACHE / sid / u.rsplit("/", 1)[1]), jobs.values())))
    dims = info.get("dimensions") or [0, 0]
    meta = {
        "source": "polyhaven", "sourceId": sid + (f"/{prefix.rstrip('_')}" if prefix else ""),
        "title": info["name"], "url": f"https://polyhaven.com/a/{sid}",
        "authors": list(info.get("authors", {})), "method": "photogrammetry",
        "measured": [round(dims[0] / 1000, 2), round(dims[1] / 1000, 2)] if dims[0] and not prefix and info.get("type") == 1 else None,
    }
    return blobs, meta


def load_ambientcg(spec, res):
    sid = spec["id"]
    info = fetch_json(f"https://ambientcg.com/api/v2/full_json?id={sid}&include=downloadData,dimensionsData,displayData,tagData,technicalData",
                      f"acg-{sid}")["foundAssets"][0]
    downloads = {d["attribute"]: d["fullDownloadPath"] for d in info["downloadFolders"]["default"]["downloadFiletypeCategories"]["zip"]["downloads"]}
    order = [f"{res.upper()}-JPG", "2K-JPG", "1K-JPG", "4K-JPG"]
    attr = next(a for a in order if a in downloads)
    archive = ZipFile(BytesIO(fetch(downloads[attr], CACHE / sid / f"{sid}_{attr}.zip")))
    names = {"Color": "color", "NormalGL": "normal", "Roughness": "rough", "AmbientOcclusion": "ao",
             "Displacement": "height", "Metalness": "metal"}
    blobs = {}
    for n in archive.namelist():
        stem = n.rsplit(".", 1)[0].rsplit("_", 1)[-1]
        if stem in names:
            blobs[names[stem]] = archive.read(n)
    method = {"PBRPhotogrammetry": "photogrammetry", "PBRMultiAngle": "photogrammetry",
              "PBRApproximated": "photo-approximated", "PBRProcedural": "procedural"}.get(info["creationMethod"], "unknown")
    dims = [info.get("dimensionX", 0) / 100, info.get("dimensionY", 0) / 100]
    meta = {"source": "ambientcg", "sourceId": sid, "title": info["displayName"], "url": f"https://ambientcg.com/a/{sid}",
            "authors": ["ambientCG (Lennart Demes)"], "method": method, "measured": dims if dims[0] else None}
    return blobs, meta


def decode(blob, rgb=False):
    im = Image.open(BytesIO(blob))
    if rgb:
        return np.asarray(im.convert("RGB"), np.float32) / 255
    if im.mode in ("I;16", "I;16B", "I"):
        return np.asarray(im, np.float32) / 65535
    if im.mode == "F":
        return np.asarray(im, np.float32)
    return np.asarray(im.convert("L"), np.float32) / 255


# ---------------------------------------------------------------- helpers

def to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055).astype(np.float32)


def resize(a, size):
    w, h = size
    if a.shape[1] == w and a.shape[0] == h:
        return a
    if a.ndim == 3:
        return np.stack([resize(a[..., i], size) for i in range(a.shape[2])], -1)
    return np.array(Image.fromarray(a.astype(np.float32), "F").resize((w, h), Image.LANCZOS), np.float32)


def blur(a, sigma, wrap=True):
    """Gaussian blur; large radii run on a reduced copy."""
    if a.ndim == 3:
        return np.stack([blur(a[..., i], sigma, wrap) for i in range(a.shape[2])], -1)
    mode = "wrap" if wrap else "nearest"
    f = int(sigma // 6)
    if f >= 2:
        small = resize(a, (max(8, a.shape[1] // f), max(8, a.shape[0] // f)))
        small = ndimage.gaussian_filter(small, sigma / f, mode=mode)
        if wrap:
            pad = np.pad(small, 4, mode="wrap")
            big = resize(pad, (pad.shape[1] * f, pad.shape[0] * f))
            big = big[4 * f:-4 * f, 4 * f:-4 * f]
            return resize(np.ascontiguousarray(big), (a.shape[1], a.shape[0]))
        return resize(small, (a.shape[1], a.shape[0]))
    return ndimage.gaussian_filter(a, sigma, mode=mode)


def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def normalize(n):
    n = n.copy()
    n[..., 2] = np.maximum(n[..., 2], 0.05)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def grad(h):
    """d/du (right) and d/dv (up, OpenGL) per texel."""
    return (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5, (np.roll(h, 1, 0) - np.roll(h, -1, 0)) * 0.5


def fit_depth(h, n):
    """Full-range depth in UV units that best explains the scanned normals."""
    s = (256, 256)
    hs, ns = resize(h, s), resize(n, s)
    du, dv = grad(hs)
    g = np.concatenate([du.ravel(), dv.ravel()]) * 256
    z = np.maximum(ns[..., 2], 0.2)
    m = np.concatenate([(-ns[..., 0] / z).ravel(), (-ns[..., 1] / z).ravel()])
    m = m - m.mean()
    gg = float(g @ g) + 1e-9
    mm = float(m @ m) + 1e-9
    corr = float(g @ m) / np.sqrt(gg * mm)
    # Least squares underestimates when the maps disagree; match slope energy.
    return float(np.sqrt(mm / gg)), corr


def height_from_normal(n):
    """Frankot-Chellappa integration on a periodic domain."""
    z = np.maximum(n[..., 2], 0.2)
    p, q = -n[..., 0] / z, n[..., 1] / z  # image rows run down
    H, W = p.shape
    wy, wx = np.meshgrid(np.fft.fftfreq(H) * 2 * np.pi, np.fft.fftfreq(W) * 2 * np.pi, indexing="ij")
    d = wx ** 2 + wy ** 2
    d[0, 0] = 1
    f = (-1j * wx * np.fft.fft2(p) - 1j * wy * np.fft.fft2(q)) / d
    f[0, 0] = 0
    return np.real(np.fft.ifft2(f)).astype(np.float32)


def normal_from_height(h, depth):
    du, dv = grad(h)
    return normalize(np.stack([-du * h.shape[1] * depth, -dv * h.shape[0] * depth, np.ones_like(h)], -1))


def derive_ao(h, depth, wrap=True):
    """Multi-scale cavity occlusion from the height field."""
    w = h.shape[1]
    occ = np.zeros_like(h)
    for r, wt in ((w / 256, 0.3), (w / 96, 0.35), (w / 32, 0.35)):
        slope = (blur(h, r, wrap) - h) * depth * w / r
        occ += wt * np.clip(slope, 0, 2)
    return np.clip(1 - 0.9 * occ, 0.25, 1).astype(np.float32)


# ---------------------------------------------------------------- grading

def grade(lin, h, spec, wrap=True):
    w = lin.shape[1]
    sel = lambda a: a.reshape(-1, 3)

    flat = spec.get("flatten", 0.5)
    if flat:
        low = blur(lin, w / 7, wrap)
        mean = lin.mean((0, 1))
        lin = lin * (mean / np.maximum(low, 1e-4)) ** flat

    if spec.get("degreen"):
        # Turn residual green growth into dormant straw.
        s = to_srgb(lin)
        # Olive and yellow-green growth counts too: green close to red and well above blue.
        e = spec.get("degreenEdge", -0.09)
        g = smooth(e, e + 0.07, s[..., 1] - s[..., 0]) * smooth(0.0, 0.06, s[..., 1] - s[..., 2])
        g = g * spec["degreen"]
        y = lin @ LUMA
        straw = np.array([1.35, 0.95, 0.55], np.float32)
        straw /= straw @ LUMA
        lin = lin * (1 - g[..., None]) + (y[..., None] * straw) * g[..., None]

    if "sat" in spec:
        y = (lin @ LUMA)[..., None]
        lin = np.maximum(y + (lin - y) * spec["sat"], 0)

    if "contrast" in spec:
        m = sel(lin).mean(0)
        lin = m * (np.maximum(lin, 1e-5) / m) ** spec["contrast"]

    if "plates" in spec:
        # Recolour by relief: dark furrows, warm raised plates.
        p = spec["plates"]
        hh = resize(h, (lin.shape[1], lin.shape[0]))
        lo, hi = np.percentile(hh, [p.get("lo", 25), p.get("hi", 70)])
        t = smooth(lo, hi, hh)[..., None]
        a, b = to_lin(np.array(p["low"], np.float32) / 255), to_lin(np.array(p["high"], np.float32) / 255)
        y = lin @ LUMA
        detail = (y / y.mean())[..., None] ** p.get("detail", 0.8)
        tint = (a * (1 - t) + b * t) * detail
        lin = lin * (1 - p.get("mix", 0.7)) + tint * p.get("mix", 0.7)

    if "mean" in spec:
        target = to_lin(np.array(spec["mean"], np.float32) / 255)
        mix = spec.get("mix", 1.0)
        for _ in range(3):
            cur = sel(lin).mean(0)
            if _ == 0:
                goal = cur * (target / cur) ** mix
            lin = np.minimum(lin * (goal / cur), 1.0)
    return np.clip(lin, 0.004, 0.95).astype(np.float32)


def aspen(lin, h, n, rough, ao):
    """Pale aspen bark from a smooth scanned bark: lenticels and eye scars."""
    rng = np.random.default_rng(11)
    S = lin.shape[0]
    y = lin @ LUMA
    detail = (y / y.mean()) ** 0.55
    broad = blur(rng.standard_normal((S, S)).astype(np.float32), S / 10)
    broad /= broad.std()
    base = to_lin(np.array([180, 178, 164], np.float32) / 255)
    col = base * detail[..., None] * (1 + 0.07 * broad[..., None])
    col *= 1 + np.array([-0.02, 0.01, -0.03], np.float32) * broad[..., None]

    wob = blur(rng.standard_normal((S, S)).astype(np.float32), S / 160)
    wob /= wob.std()
    fine = blur(rng.standard_normal((S, S)).astype(np.float32), S / 500)
    fine /= fine.std()
    scar = np.zeros((S, S), np.float32)
    rim = np.zeros((S, S), np.float32)
    relief = np.zeros((S, S), np.float32)

    def stamp(cx, cy, rx, ry, fn):
        R = int(max(rx, ry) * 2.2 * S) + 2
        ox, oy = int(cx * S), int(cy * S)
        ix, iy = (np.arange(ox - R, ox + R) % S), (np.arange(oy - R, oy + R) % S)
        d = np.arange(-R, R, dtype=np.float32) / S
        dx, dy = np.meshgrid(d / rx, d / ry)
        fn(np.ix_(iy, ix), dx, dy)

    def lenticel(ix, dx, dy, k):
        r = np.sqrt(dx ** 2 + (dy + 0.25 * wob[ix]) ** 2) + 0.2 * fine[ix]
        m = (1 - smooth(0.5, 1.0, r)) * k
        scar[ix] = np.maximum(scar[ix], m)
        relief[ix] += 0.25 * m

    for _ in range(420):
        rx = rng.uniform(0.004, 0.022)
        k = rng.uniform(0.25, 0.8)
        stamp(rng.random(), rng.random(), rx, rng.uniform(0.0012, 0.003), lambda ix, dx, dy: lenticel(ix, dx, dy, k))

    def eye(ix, dx, dy, k):
        # Dark chevron over a round branch scar.
        arch = dy - 0.8 * np.abs(dx) ** 1.3 + 0.3
        thick = 0.55 * np.clip(1 - np.abs(dx), 0, 1) ** 0.8 + 0.02
        r = np.abs(arch) / thick + 0.35 * wob[ix] + 0.2 * fine[ix]
        chev = (1 - smooth(0.6, 1.1, r)) * (np.abs(dx) < 1)
        core = np.sqrt((dx / 0.32) ** 2 + ((dy - 0.45) / 0.5) ** 2) + 0.15 * wob[ix]
        m = np.maximum(chev, 1 - smooth(0.7, 1.0, core)) * k
        scar[ix] = np.maximum(scar[ix], m)
        rim[ix] = np.maximum(rim[ix], np.exp(-((core - 1.2) / 0.5) ** 2))
        relief[ix] += 1.2 * np.exp(-(core / 1.1) ** 2) - 0.8 * np.exp(-(core / 0.45) ** 2) + 0.5 * chev * fine[ix]

    for i in range(5):
        rx = rng.uniform(0.04, 0.09)
        stamp((i * 0.618 + rng.uniform(0, 0.1)) % 1, (i + rng.uniform(0.1, 0.9)) / 5, rx, rx * rng.uniform(0.6, 0.9),
              lambda ix, dx, dy: eye(ix, dx, dy, rng.uniform(0.8, 1.0)))

    dark = to_lin(np.array([52, 48, 43], np.float32) / 255) * (detail[..., None] ** 1.5) * (1 + 0.25 * fine[..., None]).clip(0.4, 1.8)
    halo = blur(scar, S / 200)
    col = col * (1 - 0.35 * np.clip(halo * 1.5, 0, 1)[..., None]) * (1 - 0.12 * rim[..., None])
    col = col * (1 - scar[..., None]) + dark * scar[..., None]

    D = (h.shape[1], h.shape[0])
    relief_d, scar_d = resize(blur(relief, S / 700), D), resize(scar, D)
    hn = (h - h.mean()) / (h.std() + 1e-6)
    extra = relief_d * 0.004
    ne = normal_from_height(extra, 1.0)
    n2 = normalize(np.stack([n[..., 0] * 0.6 + ne[..., 0], n[..., 1] * 0.6 + ne[..., 1], n[..., 2]], -1))
    rough = np.clip(0.62 + (rough - rough.mean()) * 0.8 + 0.25 * scar_d, 0.4, 0.95)
    ao = np.clip(ao * (1 - 0.3 * scar_d), 0, 1)
    return np.clip(col, 0.005, 0.9).astype(np.float32), hn * 0.0008 + extra, n2, rough, ao


def straw(color, h, n, rough, ao, cfg):
    """Lay scanned dry blades from grass_medium_01 over a scanned soil base."""
    blobs, _ = load_polyhaven({"id": "grass_medium_01", "colorMap": "dry_diff", "alpha": True}, "2k")
    bc, ba = to_lin(decode(blobs["color"], True)), decode(blobs["alpha"])
    br = decode(blobs["rough"])
    # Individual blades and seed heads in the 2K atlas (x0, y0, x1, y1 at 1K).
    boxes = [(735, 215, 760, 605), (765, 225, 790, 590), (795, 168, 818, 620), (818, 178, 842, 605),
             (842, 210, 866, 600), (862, 225, 885, 640), (695, 295, 722, 575), (860, 20, 910, 172),
             (935, 30, 985, 265), (955, 230, 1010, 570), (495, 315, 600, 615)]
    sprites = []
    for x0, y0, x1, y1 in boxes:
        sl = np.s_[y0 * 2:y1 * 2, x0 * 2:x1 * 2]
        a = ba[sl]
        lab, cnt = ndimage.label(a > 0.3)
        if cnt:
            big = np.argmax(ndimage.sum(a > 0.3, lab, range(1, cnt + 1))) + 1
            keep = ndimage.binary_dilation(lab == big, iterations=6)
            a = a * keep
        sprites.append(np.dstack([bc[sl], a, br[sl]]))
    rng = np.random.default_rng(cfg.get("seed", 5))
    S = h.shape[0]
    color, rough, ao, n = color * 0.6, rough.copy(), ao.copy(), n.copy()
    lo, hi = np.percentile(h, [1, 99])
    h = np.clip((h - lo) / (hi - lo), 0, 1) * 0.35
    flow = blur(rng.standard_normal((S, S)).astype(np.float32), S / 8)
    flow /= flow.std()
    dens = blur(rng.standard_normal((S, S)).astype(np.float32), S / 10)
    dens /= dens.std()
    count = cfg.get("count", 900)
    placed = 0
    while placed < count:
        cx, cy = rng.integers(0, S, 2)
        if rng.random() > np.clip(0.65 + 0.35 * dens[cy, cx], 0.1, 1):
            continue
        placed += 1
        i = rng.integers(0, 7) if rng.random() < 0.88 else rng.integers(7, len(sprites))
        sp = sprites[i]
        if i < 7:  # broken lengths
            L = int(len(sp) * rng.uniform(0.25, 0.7))
            o = rng.integers(0, len(sp) - L)
            sp = sp[o:o + L]
        scale = cfg.get("scale", 0.26) * rng.uniform(0.6, 1.3)
        ang = cfg.get("angle", 30) + 35 * flow[cy, cx] + rng.normal(0, cfg.get("spread", 28)) + 180 * (rng.random() < 0.5)
        w, hh = max(2, int(sp.shape[1] * scale * 1.1)), max(4, int(sp.shape[0] * scale))
        pm = sp.copy()
        pm[..., :3] *= pm[..., 3:4]
        pm[..., 4] *= pm[..., 3]
        chans = [np.asarray(Image.fromarray(pm[..., c]).resize((w, hh), Image.BOX).rotate(ang, Image.BILINEAR, expand=True))
                 for c in range(5)]
        t = np.stack(chans, -1)
        a = np.clip(t[..., 3] * 1.3, 0, 1)
        inv = 1 / np.maximum(t[..., 3], 1e-3)
        layer = placed / count
        tint = np.array([1.0, rng.uniform(0.97, 1.04), rng.uniform(0.95, 1.15)], np.float32) * rng.uniform(0.7, 1.15)
        c = t[..., :3] * inv[..., None] * tint * (0.75 + 0.3 * layer)
        ys = (np.arange(t.shape[0]) + cy) % S
        xs = (np.arange(t.shape[1]) + cx) % S
        ix = np.ix_(ys, xs)
        sh = ndimage.gaussian_filter(a, 1.5)
        color[ix] = color[ix] * (1 - 0.35 * sh[..., None]) * (1 - a[..., None]) + c * a[..., None]
        ao[ix] = ao[ix] * (1 - 0.3 * sh) * (1 - a) + (0.6 + 0.4 * layer) * a
        rough[ix] = rough[ix] * (1 - a) + np.clip(t[..., 4] * inv, 0.5, 1) * a
        h[ix] = np.maximum(h[ix], h[ix] * (1 - a) + (0.3 + 0.7 * layer) * a)
        gy, gx = np.gradient(ndimage.gaussian_filter(a, 0.8))
        bn = np.stack([-gx * 2.0, gy * 2.0, np.ones_like(a)], -1)
        n[ix] = n[ix] * (1 - a[..., None]) + bn * a[..., None]
    return color, h.astype(np.float32), normalize(n), rough, ao


# ---------------------------------------------------------------- build

def save(a, path, q):
    b = np.clip(np.round(a * 255), 0, 255).astype(np.uint8)
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(b).save(path, "WEBP", quality=q, method=5)
    return path.stat().st_size


# ---------------------------------------------------------------- cutout atlases

def sprites_from(spec, boxes):
    """Cut upright sprites (base at the bottom) out of a foliage atlas. Boxes are in 1K pixels."""
    blobs, meta = load_polyhaven({**spec, "alpha": True}, "2k")
    c = to_lin(decode(blobs["color"], True))
    a = decode(blobs["alpha"])
    n = decode(blobs["normal"], True) * 2 - 1
    r = decode(blobs["rough"]) if "rough" in blobs else np.full(a.shape, 0.7, np.float32)
    o = decode(blobs["ao"]) if "ao" in blobs else np.ones(a.shape, np.float32)
    out = []
    for box in boxes:
        x0, y0, x1, y1 = (v * 2 for v in box[:4])
        turn = box[4] if len(box) > 4 else 0
        sl = np.s_[y0:y1, x0:x1]
        al = a[sl]
        lab, cnt = ndimage.label(ndimage.binary_dilation(al > 0.1, iterations=6))
        if cnt > 1:
            al = al * (lab == np.argmax(ndimage.sum(al, lab, range(1, cnt + 1))) + 1)
        nn = n[sl].copy()
        t = np.dstack([c[sl] * al[..., None], nn[..., :2] * al[..., None], r[sl] * al, o[sl] * al, al]).astype(np.float32)
        if turn:
            t = np.rot90(t, turn).copy()
            for _ in range(turn % 4):
                t[..., 3], t[..., 4] = -t[..., 4].copy(), t[..., 3].copy()
        ys, xs = np.nonzero(t[..., 7] > 0.2)
        out.append(t[ys.min():ys.max() + 1, xs.min():xs.max() + 1])
    return out, meta


def stamp_card(cell, sp, base, length, angle, tint=1.0, shade=1.0, width=1.0, flip=False):
    """Composite a sprite with its base at `base`, leaning `angle` degrees to the left."""
    k = length / sp.shape[0]
    w, h = max(2, int(sp.shape[1] * k * width)), max(4, int(length))
    src = sp[:, ::-1] if flip else sp
    chans = []
    for i in range(8):
        ch = src[..., i] * (-1 if flip and i == 3 else 1)
        im = Image.fromarray(np.ascontiguousarray(ch)).resize((w, h), Image.LANCZOS)
        chans.append(np.asarray(im.rotate(angle, Image.BILINEAR, expand=True)))
    t = np.stack(chans, -1)
    al = np.clip(t[..., 7], 0, 1)
    inv = 1 / np.maximum(t[..., 7], 1e-3)
    th = np.radians(angle)
    cs, sn = np.cos(th), np.sin(th)
    cx, cy = base[0] - sn * h / 2, base[1] - cs * h / 2
    x0, y0 = int(round(cx - t.shape[1] / 2)), int(round(cy - t.shape[0] / 2))
    H, W = cell.shape[:2]
    ax, ay, bx, by = max(x0, 0), max(y0, 0), min(x0 + t.shape[1], W), min(y0 + t.shape[0], H)
    if ax >= bx or ay >= by:
        return
    sl = np.s_[ay - y0:by - y0, ax - x0:bx - x0]
    t, al, inv = t[sl], al[sl][..., None], inv[sl][..., None]
    v = t[..., :7] * inv
    v[..., :3] *= np.asarray(tint, np.float32) * shade
    nx, ny = v[..., 3].copy(), v[..., 4].copy()
    v[..., 3], v[..., 4] = nx * cs - ny * sn, nx * sn + ny * cs
    v[..., 6] *= shade
    d = cell[ay:by, ax:bx]
    d[..., :7] = d[..., :7] * (1 - al) + v * al
    d[..., 7:] = d[..., 7:] * (1 - al) + al


def grass_cards():
    src = {"id": "grass_medium_01", "colorMap": "dry_diff"}
    blades, meta = sprites_from(src, [(735, 215, 760, 605), (795, 168, 818, 620), (818, 178, 842, 605),
                                      (842, 210, 866, 600), (695, 295, 722, 575)])
    for t in blades:  # taper the cut tips
        ramp = np.linspace(0, 1, t.shape[0], dtype=np.float32)[:, None]
        xs = np.arange(t.shape[1], dtype=np.float32)[None]
        mid = (t[..., 7] * xs).sum(1, keepdims=True) / np.maximum(t[..., 7].sum(1, keepdims=True), 1e-3)
        half = np.maximum(t[..., 7].sum(1, keepdims=True) / 2, 1) * np.clip(ramp / 0.35, 0.05, 1.2)
        t *= np.clip(half - np.abs(xs - mid) + 0.5, 0, 1)[..., None]
    heads, _ = sprites_from(src, [(955, 230, 1010, 570), (495, 315, 600, 615)])
    clumps, _ = sprites_from(src, [(200, 770, 510, 920), (610, 780, 840, 880), (240, 910, 520, 1024), (585, 890, 800, 1024)])
    rng = np.random.default_rng(7)
    C = 512
    # (count, height, spread, base width, seed-head share, tint)
    kinds = [(220, 0.92, 14, 0.10, 0.12, (1.0, 1.0, 1.0)), (260, 0.62, 30, 0.16, 0.03, (1.0, 0.98, 0.95)),
             (160, 0.85, 22, 0.12, 0.3, (0.96, 0.97, 1.02)), (240, 0.5, 45, 0.22, 0.05, (0.92, 0.92, 0.92))]
    cells = []
    for ci, (count, hgt, spread, bw, seed, tint) in enumerate(kinds):
        cell = np.zeros((C, C, 8), np.float32)
        for i in range(count):
            f = i / count
            off = float(np.clip(rng.normal(0, bw), -0.25, 0.25)) * C * 0.6
            base = (C / 2 + off, C - 6)
            ang = -off / C * 180 + rng.normal(0, spread * 0.6) + (14 if ci == 3 else 0)
            ang = float(np.clip(ang, -70, 70))
            L = C * hgt * rng.uniform(0.4, 1.0) * (1 - 0.35 * abs(ang) / 70)
            L = min(L, (C / 2 - 30 - abs(off)) / max(abs(np.sin(np.radians(ang))), 0.2))
            pool = heads if rng.random() < seed else blades
            sp = pool[rng.integers(len(pool))]
            t = np.array(tint) * np.array([1, rng.uniform(0.97, 1.03), rng.uniform(0.95, 1.1)]) * rng.uniform(0.8, 1.15)
            stamp_card(cell, sp, base, L, ang, t, 0.65 + 0.4 * f, 1.6 if pool is blades else 1.1, rng.random() < 0.5)
            if i == count // 2:
                stamp_card(cell, clumps[ci], (C / 2, C - 4), C * 0.2, 0, tint, 0.85)
        cells.append(cell)
    return cells, meta, "four dry clumps composed from grass_medium_01 blades and seed heads"


def bough_cards(kind):
    if kind == "pine":
        sp, meta = sprites_from({"id": "pine_tree_01", "prefix": "twig_"}, [(20, 40, 230, 440), (680, 350, 965, 535, 1)])
    else:
        sp, meta = sprites_from({"id": "fir_tree_01", "prefix": "twig_"},
                                [(190, 40, 430, 320), (660, 30, 970, 380), (310, 400, 660, 800), (640, 460, 990, 850)])
    rng = np.random.default_rng(3 if kind == "pine" else 4)
    C = 512
    cells = []
    shapes = [(4, 55, 0.5), (3, 62, 0.45), (5, 45, 0.55), (3, 50, 0.4)] if kind == "pine" else \
        [(6, 55, 0.5), (5, 65, 0.45), (7, 45, 0.55), (4, 60, 0.4)]
    for pairs, fan, reach in shapes:
        cell = np.zeros((C, C, 8), np.float32)
        items = [((C / 2, C - 12), C * 0.62, 0, 0.65)]
        for j in range(pairs):
            f = j / max(pairs - 1, 1)
            y = C - 50 - f * C * reach
            for side in (-1, 1):
                ang = side * (fan - 25 * f) + rng.normal(0, 8)
                L = C * (0.46 + 0.06 * np.sin(f * 3)) * rng.uniform(0.85, 1.1)
                L = min(L, (C / 2 - 40) / abs(np.sin(np.radians(ang))), (y - 20) / np.cos(np.radians(ang)))
                items.append(((C / 2 + rng.normal(0, 6), y + rng.normal(0, 10)), L, ang, 0.72 + 0.28 * f))
        y = C - 50 - C * reach
        items.append(((C / 2, y + 60), y + 40, rng.normal(0, 6), 1.0))
        for base, L, ang, sh in items:
            s = sp[rng.integers(len(sp))]
            t = np.array([rng.uniform(0.95, 1.08), 1, rng.uniform(0.92, 1.05)]) * rng.uniform(0.85, 1.15)
            stamp_card(cell, s, base, L, ang, t, sh, 1.0, rng.random() < 0.5)
        cells.append(cell)
    return cells, meta, f"four boughs composed from {meta['sourceId']} sprites"


def build_atlas(spec, out):
    name, size = spec["name"], 1024
    kind = spec["atlas"]
    cells, meta, note = grass_cards() if kind == "grass" else bough_cards(kind)
    atlas = np.zeros((size, size, 8), np.float32)
    rects = []
    for i, cell in enumerate(cells):
        cell[:4] = cell[-2:] = 0
        cell[:, :4] = cell[:, -4:] = 0
        x, y = (i % 2) * 512, (i // 2) * 512
        atlas[y:y + 512, x:x + 512] = cell
        rects.append([x / size, 1 - (y + 512) / size, (x + 512) / size, 1 - y / size])
    a = np.clip(atlas[..., 7] * spec.get("coverage", 1.5), 0, 1)
    v = atlas[..., :7] / np.maximum(atlas[..., 7:], 1e-3)
    solid = atlas[..., 7] > 0.25
    # Bleed colour outward so mips and filtering keep clean edges.
    idx = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    v = v[idx[0], idx[1]]
    color = v[..., :3]
    if "mean" in spec:
        target = to_lin(np.array(spec["mean"], np.float32) / 255)
        cur = color[solid].mean(0)
        color = np.clip(color * (target / cur) ** spec.get("mix", 0.8), 0.004, 0.95)
    if "sat" in spec:
        y = (color @ LUMA)[..., None]
        color = np.maximum(y + (color - y) * spec["sat"], 0)
    # Dome each card so clumps take light with volume.
    dome = ndimage.gaussian_filter(a, 28)
    du, dv = grad(dome)
    v[..., 3:5] -= v[..., 3:5][solid].mean(0)
    nx = v[..., 3] * 0.6 - du * 60
    ny = v[..., 4] * 0.6 - dv * 60
    n = normalize(np.stack([nx, ny, np.ones_like(a)], -1))
    n[~ndimage.binary_dilation(solid, iterations=12)] = (0, 0, 1)
    rough = np.clip(spec.get("rough", 0.75) + (v[..., 5] - v[..., 5][solid].mean()) * 0.6, 0.3, 1)
    ao = np.clip(v[..., 6], 0.3, 1)
    ao = np.clip(ao * (0.85 / ao[solid].mean()), 0.3, 1)
    h = ndimage.gaussian_filter(a, 3)
    h = np.where(solid, 0.5 + 0.45 * (h - h[solid].mean()) / (np.abs(h - h[solid].mean())[solid].max() + 1e-6), 0.5)
    rgba = np.clip(np.round(np.dstack([to_srgb(color), a]) * 255), 0, 255).astype(np.uint8)
    out.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgba, "RGBA").save(out / f"{name}-color.webp", "WEBP", quality=88, method=5, exact=True)
    files = {f"{name}-color.webp": (out / f"{name}-color.webp").stat().st_size,
             f"{name}-normal.webp": save(n * 0.5 + 0.5, out / f"{name}-normal.webp", 88),
             f"{name}-arm.webp": save(np.stack([ao, rough, h], -1), out / f"{name}-arm.webp", 88)}
    mean = color[solid].mean(0)
    entry = {
        "id": name, "source": meta["url"], "license": "CC0-1.0",
        "tileMetres": spec["tile"], "size": size,
        "meanColor": [round(float(x), 4) for x in mean],
        "meanRoughness": round(float(rough[solid].mean()), 3),
        "tags": spec.get("tags", []),
        "area": spec["area"], "proposals": spec.get("for", []), "use": spec["use"],
        "primary": spec.get("primary", False),
        "alpha": True, "cells": rects,
        "depthMetres": 0.0, "depthUv": 0.0,
        "preset": "foliage", "rotation": 0,
        "meanAo": round(float(ao[solid].mean()), 3), "metalness": 0.0,
        "meanSrgb": [int(round(x * 255)) for x in to_srgb(mean)],
        "tileSource": "estimated",
        "provider": meta["source"], "sourceId": meta["sourceId"], "title": meta["title"],
        "authors": meta["authors"], "method": "cutout atlas", "licenseUrl": LICENSES[meta["source"]],
        "files": files, "bytes": sum(files.values()),
        "vramMiB": 16.0, "heightNormalCorr": 0.0,
        "processing": [note, "tileMetres is the width of one card; bases sit at the bottom of each cell"],
    }
    print(f"{name:20s} {entry['bytes']/1e6:5.2f}MB cover={float((a > 0.5).mean()):.2f} {entry['meanSrgb']}", flush=True)
    (CACHE / "entries").mkdir(parents=True, exist_ok=True)
    (CACHE / "entries" / f"{name}.json").write_text(json.dumps(entry))
    return entry


def build(args):
    spec, out = args
    out = Path(out)
    if "atlas" in spec:
        return build_atlas(spec, out)
    name = spec["name"]
    size = spec.get("size", 1024)
    S = (size, size)
    res = spec.get("res", "2k" if size > 1024 or spec.get("crop") else "1k")
    loader = load_ambientcg if spec["id"][0].isupper() else load_polyhaven
    blobs, meta = loader(spec, res)
    notes = []

    maps = {k: decode(v, k in ("color", "normal", "arm")) for k, v in blobs.items()}
    if "arm" in maps:
        arm = maps.pop("arm")
        maps.setdefault("ao", arm[..., 0])
        maps.setdefault("rough", arm[..., 1])
        if arm[..., 2].max() > 0.05:
            maps.setdefault("metal", arm[..., 2])
    if "crop" in spec:
        x0, y0, x1, y1 = spec["crop"]
        for k, v in maps.items():
            H, W = v.shape[:2]
            maps[k] = v[int(y0 * H):int(y1 * H), int(x0 * W):int(x1 * W)]
    if spec.get("rotate"):
        for k, v in maps.items():
            v = np.rot90(v).copy()
            if k == "normal":  # 90 degrees counter-clockwise: (x, y) -> (-y, x)
                v = np.stack([1 - v[..., 1], v[..., 0], v[..., 2]], -1)
            maps[k] = v

    tile = spec.get("tile") or (meta["measured"][0] if meta["measured"] else 2.0)
    tile_src = "measured" if meta["measured"] and "tile" not in spec else "estimated"

    color = np.clip(resize(to_lin(maps["color"]), S), 0, 1)
    n = None
    if "normal" in maps:
        raw = maps["normal"]
        if raw[..., 0].mean() > 0.68 and raw[..., 1].mean() > 0.68:
            raw = to_lin(raw)
            notes.append("sRGB-encoded source normal decoded")
        n = resize(raw * 2 - 1, S)
    h = resize(maps["height"], S) if "height" in maps else None
    if h is None:
        h = height_from_normal(normalize(n))
        notes.append("height derived from normals")
    if n is None:
        n = normal_from_height(h, 0.01)
        notes.append("normal derived from height")

    n = n.copy()
    n[..., :2] -= n[..., :2].mean((0, 1))
    n = normalize(n)
    hf = spec.get("hflat", 0.6)
    if hf:
        h = h - hf * (blur(h, size / 6) - h.mean())

    rough = np.clip(resize(maps["rough"], S), 0, 1) if "rough" in maps else np.full(h.shape, 0.8, np.float32)
    ao = np.clip(resize(maps["ao"], S), 0, 1) if "ao" in maps else None

    if spec.get("synth") == "aspen":
        color, h, n, rough, ao = aspen(color, h, n, rough, np.ones_like(h) if ao is None else ao)
        notes.append("aspen colour, lenticels and scars synthesized over scanned micro detail")
        meta["method"] = "synthesized over scan"

    if "straw" in spec:
        color, h, n, rough, ao = straw(color, h, n, rough, np.ones_like(h) if ao is None else ao, spec["straw"])
        notes.append("dry blades from https://polyhaven.com/a/grass_medium_01 (CC0) composited over the base scan")
        meta["method"] = "composite of scans"

    # Centre height on 0.5 and fill the 8-bit range with a soft shoulder.
    h = h - h.mean()
    span = max(np.percentile(np.abs(h), 99.5), 1e-6)
    h = (0.5 + 0.49 * np.tanh(h / span * 1.2) / np.tanh(1.2)).clip(0, 1).astype(np.float32)
    h = (h - h.mean() + 0.5).clip(0, 1)
    k, corr = fit_depth(h, n)
    lo_d, hi_d = spec.get("depthRange", [0.002, 0.2])
    depth = spec["depth"] / tile if "depth" in spec else float(np.clip(k * tile, lo_d, hi_d)) / tile

    if "bump" in spec:
        n = normalize(np.concatenate([n[..., :2] * spec["bump"], n[..., 2:]], -1))

    # Keep occlusion in a consistent band so micro-shadowing behaves alike.
    if ao is None or ao.std() < 0.015:
        derived = derive_ao(h, max(depth, 0.015))
        ao = derived if ao is None else np.minimum(ao, derived)
        notes.append("occlusion derived from height")
    target_ao = spec.get("aoMean", float(np.clip(ao.mean(), 0.72, 0.92)))
    occ = 1 - ao
    ao = np.clip(1 - occ * (1 - target_ao) / max(occ.mean(), 1e-4), 0.1, 1)

    band = {"soil": (0.78, 0.95), "gravel": (0.75, 0.95), "rock": (0.7, 0.95), "bark": (0.75, 0.95)}.get(spec.get("preset", "soil"))
    if band and "rough" not in spec:
        rough = np.clip(rough - rough.mean() + np.clip(rough.mean(), *band), 0.05, 1)
    if "rough" in spec:
        # Move the mean into a plausible range, keeping scanned variation.
        r = spec["rough"] if isinstance(spec["rough"], list) else [spec["rough"]]
        target, gain = (r + [1.0])[:2]
        rough = np.clip(target + (rough - rough.mean()) * gain, 0.05, 1)
    if "wet" in spec:
        rough = np.clip(rough - spec["wet"] * (1 - smooth(0.3, 0.55, h)), 0.08, 1)

    color = grade(color, h, spec)
    metal = spec.get("metal", float(maps["metal"].mean()) if "metal" in maps else 0.0)

    files = {
        f"{name}-color.webp": save(to_srgb(color), out / f"{name}-color.webp", spec.get("q", 84)),
        f"{name}-normal.webp": save(n * 0.5 + 0.5, out / f"{name}-normal.webp", 88),
        f"{name}-arm.webp": save(np.stack([ao, rough, h], -1), out / f"{name}-arm.webp", 88),
    }
    mean = color.reshape(-1, 3).mean(0)
    entry = {
        "id": name, "source": meta["url"], "license": "CC0-1.0",
        "tileMetres": round(tile, 3), "size": size,
        "meanColor": [round(float(v), 4) for v in mean],
        "meanRoughness": round(float(rough.mean()), 3),
        "tags": spec.get("tags", []),
        "area": spec["area"], "proposals": spec.get("for", []), "use": spec["use"],
        "primary": spec.get("primary", False),
        "depthMetres": round(depth * tile, 4), "depthUv": round(depth, 5),
        "preset": spec.get("preset", "soil"), "rotation": spec.get("rot", 1),
        "meanAo": round(float(ao.mean()), 3), "metalness": round(metal, 2),
        "meanSrgb": [int(round(v * 255)) for v in to_srgb(mean)],
        "tileSource": tile_src,
        "provider": meta["source"], "sourceId": meta["sourceId"], "title": meta["title"],
        "authors": meta["authors"], "method": meta["method"], "licenseUrl": LICENSES[meta["source"]],
        "files": files, "bytes": sum(files.values()),
        "vramMiB": round(3 * size * size * 4 * 4 / 3 / 2 ** 20, 1),
        "heightNormalCorr": round(corr, 2),
        "processing": notes + ([spec["note"]] if spec.get("note") else []),
    }
    print(f"{name:20s} {spec['id']:22s} {entry['bytes']/1e6:5.2f}MB t={tile} d={entry['depthMetres']} k={k*tile:.3f} "
          f"c={corr:.2f} ao={entry['meanAo']} r={entry['meanRoughness']} m={entry['metalness']} {entry['meanSrgb']} {notes}", flush=True)
    (CACHE / "entries").mkdir(parents=True, exist_ok=True)
    (CACHE / "entries" / f"{name}.json").write_text(json.dumps(entry))
    return entry


def check(out):
    index = json.loads((Path(out) / "index.json").read_text())
    for e in index["sets"]:
        for f, size in e["files"].items():
            p = Path(out) / f
            assert p.stat().st_size == size, f
            im = Image.open(p)
            assert im.size == (e["size"], e["size"]) and im.mode == ("RGBA" if e.get("alpha") and "-color" in f else "RGB"), f
            a = np.asarray(im.convert("RGB").resize((128, 128)), np.float32).mean((0, 1))
            if "-normal" in f:
                assert abs(a[0] - 128) < 6 and abs(a[1] - 128) < 6 and a[2] > 180, (f, a)
            elif "-arm" in f:
                assert abs(a[2] - 128) < 5 and a[1] > 20, (f, a)
            else:
                assert a.sum() > 30, f
        assert e["license"] == "CC0-1.0"
    print(f"checked {len(index['sets'])} sets")


def main():
    ap = ArgumentParser()
    ap.add_argument("names", nargs="*")
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--jobs", type=int, default=4)
    a = ap.parse_args()
    if a.check:
        return check(a.out)
    catalog = json.loads((HERE / "assets-catalog.json").read_text())
    todo = [s for s in catalog if not a.names or s["name"] in a.names]
    with ProcessPoolExecutor(a.jobs) as ex:
        list(ex.map(build, [(s, a.out) for s in todo]))
    sets = []
    for s in catalog:
        p = CACHE / "entries" / f"{s['name']}.json"
        if p.exists():
            e = json.loads(p.read_text())
            e.update(area=s["area"], proposals=s.get("for", []), use=s["use"],
                     primary=s.get("primary", False), tags=s.get("tags", []))
            sets.append(e)
    index = {
        "channels": {"color": "sRGB albedo", "normal": "linear OpenGL tangent normal (+Y up)",
                     "arm": "linear R=occlusion G=roughness B=height (0.5 = surface)"},
        "sets": sets,
    }
    (Path(a.out) / "index.json").write_text(json.dumps(index, indent=1) + "\n")
    check(a.out)


if __name__ == "__main__":
    main()
