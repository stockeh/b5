# /// script
# dependencies = ["pillow", "requests", "numpy"]
# ///
"""Bake a shared pine bough albedo/coverage map for Blender and WebGL.

The twig UV island belongs to Rico Cilliers & Rob Tuytel's CC0 Pine Tree 01
(https://polyhaven.com/a/pine_tree_01). A 4K source texture supplies individual
needle fans. Licensed local Quixel scans can add longer outer needles to the
game atlas. The hierarchy of shoots is built at a scale of 1.6 metres across.
"""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
import json
from math import sin, cos, pi
from pathlib import Path
from random import Random
from zipfile import ZipFile

import numpy as np
import requests
from PIL import Image, ImageChops, ImageDraw

OUT = Path(__file__).resolve().parents[2] / "public/flagstaff/forest"
OUT.mkdir(parents=True, exist_ok=True)
SOURCE = "https://dl.polyhaven.org/file/ph-assets/Models"
N = 2048


def twig_uv(channel, ext, inputs):
    if inputs:
        return Image.open(inputs / f"{channel}.{ext}").crop((120, 132, 926, 1810))
    url = f"{SOURCE}/{ext}/4k/pine_tree_01/pine_tree_01_twig_{channel}_4k.{ext}"
    data = requests.get(url, timeout=45)
    data.raise_for_status()
    return Image.open(BytesIO(data.content)).crop((120, 132, 926, 1810))


def needle_tips(directory):
    """Read only the two local 4K archives, leaving the scan maps in memory."""
    hashes = json.loads(Path(__file__).with_name("materials.sha256.json").read_text())
    tips = []
    # Base of the cut stem, shoot length and contour in quarter-resolution
    # scan coordinates. Mask off neighbouring shoots and wrap each stem in a
    # symmetric frame so its rotation pivot stays on the parent twig.
    for asset, x, y, height, outline in [
        ("rfeiT2", 867, 820, 276, [(792,646),(843,664),(813,612),(850,616),
                                 (862,602),(873,606),(901,544),(1011,544),(1011,820),(792,820)]),
        ("rfeiZ2", 896, 355, 334, [(658,21),(1010,21),(1010,355),(658,355)]),
    ]:
        path = directory / f"pine_branches_{asset.lower()}_4k.zip"
        data = path.read_bytes()
        if sha256(data).hexdigest() != hashes[path.name]:
            raise ValueError(f"Unexpected SHA-256 for {path}")
        box = ((x-height)*4, (y-height)*4, (x+height)*4, y*4)
        with ZipFile(BytesIO(data)) as archive:
            def channel(name):
                raw = archive.read(f"Pine_Branches_{asset}_4K_{name}.jpg")
                return Image.open(BytesIO(raw)).crop(box)

            shoot = channel("BaseColor").convert("RGBA")
            mask = Image.new("L", shoot.size)
            ImageDraw.Draw(mask).polygon([(4*u-box[0],4*v-box[1]) for u,v in outline], 255)
            # Reject ringing in the compressed coverage map before filtering.
            alpha = channel("Opacity").convert("L").point(lambda a: (a-12)*255/231)
            shoot.putalpha(ImageChops.multiply(alpha, mask))
            # Retain more than the maximum root-to-tip length of a fan at
            # supersampled resolution. Each orientation is reused hundreds of times.
            shoot = shoot.resize((1024,512), Image.Resampling.LANCZOS)
            tips.append((shoot, shoot.transpose(Image.Transpose.FLIP_LEFT_RIGHT)))
    return tips


def spray(twig, variant, tips):
    rng = Random(45791 + variant*3989)
    detail = Random(9341 + variant)
    growth = Random(10281 + variant)
    result = Image.new("RGBA", (N, N))
    lines = ImageDraw.Draw(result)

    def step(point, angle, length):
        return point[0] + sin(angle)*length, point[1] - cos(angle)*length

    def attach(source, p, angle, length, light, gain, width):
        unit = round(length * N)
        thumb = source.resize((round(unit*width), unit), Image.Resampling.LANCZOS)
        leaf = np.array(thumb)
        leaf[:, :, :3] = np.minimum(255, leaf[:, :, :3] * light * gain)
        thumb = Image.fromarray(leaf).rotate(-angle*180/pi, Image.Resampling.BICUBIC, expand=True)
        u, v = step(p, angle, length*.47)
        result.alpha_composite(thumb, (round(N*u-thumb.width/2), round(N*v-thumb.height/2)))

    def fan(p, angle, length, light):
        # Keep a separate seed for new growth so all original shoot axes
        # and the attachment points at the base survive the mixed bake.
        light *= rng.uniform(.86, 1.09)
        graft = bool(tips) and detail.random() < .76
        attach(twig, p, angle, length*(.88 if graft else 1), light, [1.28,1.5,1.14], .48)
        if graft:
            tip = detail.choice(tips)[int(detail.random() < .5)]
            attach(tip, step(p, angle, length*.31), angle+detail.uniform(-.18,.18),
                   length*detail.uniform(.72,.90), light, [1.33,1.42,1.42], 1.75)

    def stem(a, b, width):
        coords = [tuple(round(k * N) for k in v) for v in (a, b)]
        lines.line(coords, (62, 47, 35, 255), round(N * width))
        lines.line(coords, (92, 73, 49, 255), round(N * width * .45))

    def branchlet(origin, heading, length, light):
        # Vary the exposure of whole shoots, which remain legible after
        # several mip levels have averaged out the individual needles.
        if tips:
            light *= growth.uniform(.74, 1.32)
        p = origin
        for i in range(7):
            angle = heading * (1 - i/20) + rng.uniform(-.15,.15)
            q = step(p, angle, length/8)
            stem(p, q, .006 - .0006*i)
            if variant and i >= (2 if variant == 1 else 3):
                # A tuft of current growth at each exposed twig tip. Leave
                # air around the older, shaded lengths of the branch.
                for side in [-1, 1]:
                    spread = rng.uniform(.29, .95)
                    reach = length*rng.uniform(.18,.46)
                    fan(q, angle+side*spread, reach, light*(.69+.061*i))
                if i > 4:
                    fan(q, angle + rng.uniform(-.3,.3), length*.31, light)
            elif not variant and i >= 1:
                for side in [-1, 1]:
                    spread = rng.uniform(.4, 1.04)
                    fan(q, angle + side*spread, length*rng.uniform(.20,.49), light * (.67 + .053*i))
                fan(q, angle + rng.uniform(-.3,.3), length*.33, light)
            p = q
        fan(p, heading*.75, length*.32, light*1.14)

    p = (.5, 1)
    for i in range(15):
        q = step(p, .09*cos(i*.7) + [0,.058,-.082,.02][variant], .05)
        stem(p, q, .016 - .00085*i)
        for side in [-1, 1]:
            length = (.297 + .084*sin(i*.33) - .004*i) * rng.uniform(.69,1.15)
            angle = (1.22 - .042*i)*side + rng.uniform(-.18,.23)
            if i >= 2 and rng.random() > [.15,.24,.35,.40][variant]:
                light = [.90,.95,.81,1.01][variant] + .012*i
                extent = min(length, .336) if variant else length
                branchlet(q, angle+[0,.16,-.08,-.21][variant]*side, extent, light)
        if i in (5, 9, 11):
            branchlet(q, rng.uniform(-.45,.45), .23, 1.04)
        p = q
    branchlet(p, 0, .18, 1.02)
    return result.resize((1024,1024), Image.Resampling.LANCZOS)


def bake(inputs, megascans):
    tips = needle_tips(megascans) if megascans else []
    twig = twig_uv("diff", "jpg", inputs).convert("RGBA")
    twig.putalpha(twig_uv("alpha", "png", inputs).convert("L"))
    if tips:
        # The bottom corners of the Poly Haven crop belong to nearby UV islands.
        mask = ImageDraw.Draw(twig)
        mask.polygon([(0,1270),(86,1560),(250,1678),(0,1678)], (0,0,0,0))
        mask.polygon([(806,1270),(590,1678),(806,1678)], (0,0,0,0))
    atlas = Image.new("RGBA", (2048,2048))
    for i in range(4):
        fan = spray(twig, i, tips)
        if not i and not tips:
            fan.save(OUT / "bough.webp", quality=93)
        # Three flips the bitmap on upload. The bottom row starts at V=0.
        atlas.paste(fan, ((i%2)*1024, (1-i//2)*1024))
    if tips:
        # Quantise coverage to within a single step of the original 8-bit
        # value to contain the transfer cost of hundreds of fine new edges.
        atlas.putalpha(atlas.getchannel("A").point(lambda a: round(a*127/255)*255/127))
    # asset_bough.py writes the shipped atlas. Keep this one for `?assets=0`.
    legacy = OUT.parent / "legacy"
    legacy.mkdir(exist_ok=True)
    atlas.save(legacy / "bough-atlas.webp", quality=88)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--inputs", type=Path, help="Directory containing the original 4K diff.jpg and alpha.png maps")
    parser.add_argument("--megascans", type=Path, help="Directory containing both licensed 4K Pine Branches archives")
    args = parser.parse_args()
    bake(args.inputs, args.megascans)
