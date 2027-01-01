# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.4", "numpy==1.26.4", "scipy==1.17.1", "pillow"]
# ///
"""Grow four ponderosa boughs in 3D and bake them with Cycles.

    uv run scripts/flagstaff/asset_bough.py

Every needle is geometry. An even, slightly top-weighted dome lights the
bough, so the bake carries self-occlusion and inter-needle bounce without a
fixed sun direction. The four tiles keep the layout, cutout bounds, mean
colour and coverage of the earlier atlas, which the forest shaders expect.
"""
import argparse
from math import cos, pi, sin
from pathlib import Path

import bpy
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / "build/flagstaff/assets"
OUT = ROOT / "public/flagstaff/forest/bough-atlas.webp"
SIZE = 1.4  # metres across one tile
N = 1024

# Cutout bounds shared with components/flagstaff/forest-model.ts.
BOUNDS = [(.09, .524, .997), (.13, .56, .94), (.08, .454, .88), (.11, .515, .91)]
# Linear mean colour and mean coverage of the atlas the shaders were tuned on.
MEAN = np.array([(.1115, .1437, .0401), (.1245, .1584, .0444), (.1159, .1464, .0418), (.1495, .1912, .0532)])
COVER = [.281, .217, .174, .166]
# limbs, shoots per cluster, needle length, bare fraction of the main stem
HABIT = [(11, 4, .13, .10), (9, 3, .13, .12), (7, 2, .125, .14), (7, 2, .12, .14)]


def unit(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def basis(d):
    a = unit(np.cross(d, [0, 0, 1] if abs(d[2]) < .9 else [1, 0, 0]))
    return a, np.cross(d, a)


class Bough:
    def __init__(self, tile, fullness):
        self.rng = np.random.default_rng(9100 + 77 * tile)
        self.look = np.random.default_rng(400 + tile)  # needles only, so the skeleton is fixed
        self.tile, self.fullness = tile, fullness
        self.verts, self.faces, self.cols = [], [], []
        self.count = 0
        self.grow()

    def add(self, v, f, c):
        self.verts.append(v)
        self.faces.append(f + self.count)
        self.cols.append(c)
        self.count += len(v)

    def tube(self, path, radius, colour):
        k, sides = len(path), 6
        ang = np.linspace(0, 2 * pi, sides, endpoint=False)
        v = []
        for i, p in enumerate(path):
            d = unit(path[min(i + 1, k - 1)] - path[max(i - 1, 0)])
            a, b = basis(d)
            v.append(p + radius[i] * (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b))
        v = np.concatenate(v)
        i, j = np.meshgrid(np.arange(k - 1), np.arange(sides), indexing="ij")
        q = (i * sides + j).ravel()
        r = (i * sides + (j + 1) % sides).ravel()
        f = np.concatenate([np.stack([q, r, q + sides], 1), np.stack([r, r + sides, q + sides], 1)])
        grain = self.look.uniform(.75, 1.25, (k, sides, 1)).reshape(-1, 1)
        self.add(v, f, np.asarray(colour) * grain)

    def shoot(self, start, heading, length, bend, lift=0., steps=10):
        """Walk a shoot whose heading turns by `bend` over its length."""
        path, p = [np.array(start, float)], np.array(start, float)
        phase = self.rng.uniform(0, 6)
        for i in range(steps):
            t = (i + .5) / steps
            h = heading + bend * t + .07 * sin(phase + 7 * t)
            d = unit(np.array([sin(h), cos(h), lift * (1 - 1.6 * t)]))
            p = p + d * length / steps
            path.append(p)
        return np.array(path)

    def needles(self, path, span, length, tone, dry=0.):
        rng = self.look
        span *= self.fullness
        length *= self.fullness ** .4
        seg = np.linalg.norm(np.diff(path, axis=0), axis=1)
        s = np.concatenate([[0], np.cumsum(seg)])
        total = s[-1]
        span = min(span, total)
        n = int(span * 1250)
        if n < 4:
            return
        u = rng.uniform(0, 1, n) ** .7
        at = total - span * (1 - u)
        pos = np.stack([np.interp(at, s, path[:, k]) for k in range(3)], 1)
        idx = np.clip(np.searchsorted(s, at) - 1, 0, len(seg) - 1)
        axis = unit(path[idx + 1] - path[idx])
        a = unit(np.cross(axis, [0, 0, 1]))
        b = np.cross(axis, a)
        phi = np.arange(n) * 2.39996 + rng.normal(0, .4, n)
        radial = np.cos(phi)[:, None] * a + np.sin(phi)[:, None] * b
        # Older needles stand out; young ones at the bud lean forward.
        spread = 1.3 - 1.05 * u ** 1.4 + rng.normal(0, .22, n)
        d0 = unit(np.cos(spread)[:, None] * axis + np.sin(spread)[:, None] * radial)
        d1 = unit(d0 + .3 * axis + rng.normal(0, .14, (n, 3)))
        ln = length * rng.uniform(.7, 1.2, n) * (1 - .35 * np.clip((u - .8) / .2, 0, 1))
        mid = pos + d0 * (ln * .5)[:, None]
        tip = mid + d1 * (ln * .5)[:, None]
        side = unit(np.cross(d0, rng.normal(size=(n, 3)))) * .0023
        v = np.stack([pos - side, pos + side, mid - side * .9, mid + side * .9, tip], 1).reshape(-1, 3)
        f = (np.array([[0, 1, 2], [1, 3, 2], [2, 3, 4]])[None] + 5 * np.arange(n)[:, None, None]).reshape(-1, 3)
        old, young = np.array([.07, .10, .028]), np.array([.15, .18, .045])
        c = (old + (young - old) * u[:, None]) * tone * rng.uniform(.8, 1.2, (n, 1))
        dead = rng.uniform(size=n) < dry * (1 - u) * 2
        c[dead] = np.array([.20, .11, .04]) * rng.uniform(.7, 1.2, (dead.sum(), 1))
        grad = np.array([.6, .6, 1., 1., 1.3])
        self.add(v, f, (c[:, None] * grad[None, :, None]).reshape(-1, 3))

    def wood(self, path, r0, r1):
        t = np.linspace(0, 1, len(path))
        self.tube(path, r0 + (r1 - r0) * t, (.06, .04, .028))

    def grow(self):
        rng = self.rng
        limbs, shoots, nl, bare = HABIT[self.tile]
        left, bud, right = BOUNDS[self.tile]
        L = SIZE * .86
        main = self.shoot([0, -SIZE / 2 - .01, 0], 0, L, 0, 0, 24)
        # Pin the main axis to the card's midrib, where side sprays attach.
        t = np.linspace(0, 1, len(main))
        main[:, 0] = (bud - .5) * SIZE * (main[:, 1] + SIZE / 2) / SIZE + .012 * np.sin(t * 9) * t
        self.wood(main, .0085, .0035)

        def tone(g=1.):
            g *= rng.uniform(.85, 1.15)
            return np.array([g * rng.uniform(.9, 1.12), g, g * rng.uniform(.85, 1.2)])

        def room(p, side):
            return ((right - .5) if side > 0 else (.5 - left)) * SIZE - side * p[0]

        def inside(p, margin):
            u, v = p[0] / SIZE + .5, p[1] / SIZE + .5
            c = .5 + (bud - .5) * v
            e = (c - left) if u < c else (right - c)
            q = abs(u - c) / e
            return min((1 - q) * e, v - .17 * q, 1 - .21 * q - v) > margin

        def grow_in(start, heading, length, bend, lift, steps):
            # Shorten any shoot whose tuft would be cut by the card edge.
            state = rng.bit_generator.state
            for _ in range(12):
                rng.bit_generator.state = state
                path = self.shoot(start, heading, length, bend, lift, steps)
                if inside(path[-1], nl * 1.0 / SIZE) or length < .06:
                    break
                length *= .9
            return path, length

        self.needles(main, .3, nl * 1.05, tone(1.15), .02)
        # Short shoots out of the card plane clothe the inner stem.
        for k in range(limbs // 2):
            turn = (1 if k % 2 else -1) * rng.uniform(.4, 1.0)
            twig, ln = grow_in(main[int(rng.uniform(8, 19))], turn, rng.uniform(.14, .24), -turn * .5, rng.uniform(-.8, .8), 5)
            self.wood(twig, .0036, .0024)
            self.needles(twig, ln, nl, tone(rng.uniform(.7, 1.05)), .05)
        for k in range(3):
            turn = (k - 1) * .7 + rng.uniform(-.2, .2)
            twig, ln = grow_in(main[19 + k % 2], turn, .17, -turn * .5, rng.uniform(-.6, .6), 5)
            self.wood(twig, .0036, .0024)
            self.needles(twig, ln, nl, tone(1.1))
        side = rng.choice([-1, 1])
        for i in range(limbs):
            f = bare + (.74 - bare) * (i + rng.uniform(0, 1)) / limbs
            if rng.uniform() < .85:
                side = -side
            p = main[int(f * 24)]
            reach = room(p, side) - nl
            env = np.interp(f, [0, .2, .4, .6, .8], [.85, 1, .95, .75, .5])
            head = side * (1.3 - .7 * f + rng.uniform(-.2, .2))
            bend = -side * rng.uniform(.3, .8)
            length = max(.15, reach * env * rng.uniform(.65, 1.15) / sin(abs(head) - .25))
            arm, length = grow_in(p, head, length, bend, rng.uniform(-.4, .4), 10)
            self.wood(arm, .005 * (.6 + length), .003)
            g = rng.uniform(.75, 1.3) * (.9 + .25 * f)
            dry = .2 if rng.uniform() < .12 else .02
            self.needles(arm, rng.uniform(.25, .4), nl, tone(g), dry)
            # Side shoots crowd toward the limb tip, forming one clump.
            for k in range(shoots + int(rng.integers(-1, 2))):
                at = rng.uniform(.25, .85)
                turn = rng.uniform(.45, 1.1) * (1 if k % 2 else -1)
                twig, ln = grow_in(arm[int(at * 10)], head + bend * at + turn, rng.uniform(.12, .26),
                                   -turn * .6, rng.uniform(-.7, .7), 5)
                self.wood(twig, .0036, .0024)
                self.needles(twig, ln, nl * rng.uniform(.85, 1.05), tone(g), dry)

    def coverage(self):
        """Cheap silhouette estimate used to fit fullness before rendering."""
        M = 1024
        v = np.concatenate(self.verts)[:, :2] / SIZE + .5
        v = np.stack([v[:, 0], 1 - v[:, 1]], 1) * M
        im = Image.new("1", (M, M))
        d = ImageDraw.Draw(im)
        for t in v[np.concatenate(self.faces)].reshape(-1, 6).tolist():
            d.polygon(t, fill=1)
        return (np.asarray(im, float) * envelope(self.tile)).mean()

    def mesh(self):
        v = np.concatenate(self.verts).astype("f4")
        f = np.concatenate(self.faces).astype("i4")
        c = np.concatenate(self.cols).astype("f4")
        me = bpy.data.meshes.new("bough")
        me.vertices.add(len(v))
        me.vertices.foreach_set("co", v.ravel())
        me.loops.add(f.size)
        me.loops.foreach_set("vertex_index", f.ravel())
        me.polygons.add(len(f))
        me.polygons.foreach_set("loop_start", np.arange(len(f), dtype="i4") * 3)
        me.update(calc_edges=True)
        attr = me.color_attributes.new("tint", "FLOAT_COLOR", "POINT")
        attr.data.foreach_set("color", np.hstack([c, np.ones((len(c), 1), "f4")]).ravel())
        return me


def material():
    m = bpy.data.materials.new("needle")
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    col = nt.nodes.new("ShaderNodeVertexColor")
    col.layer_name = "tint"
    dif = nt.nodes.new("ShaderNodeBsdfDiffuse")
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    mix.inputs[0].default_value = .3
    nt.links.new(col.outputs[0], dif.inputs[0])
    nt.links.new(col.outputs[0], tr.inputs[0])
    nt.links.new(dif.outputs[0], mix.inputs[1])
    nt.links.new(tr.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs[0])
    return m


def setup(samples):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        prefs.compute_device_type = "METAL"
        for d in prefs.get_devices_for_type("METAL"):
            d.use = d.type == "METAL"
        sc.cycles.device = "GPU"
    except TypeError:
        pass
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 4
    sc.cycles.diffuse_bounces = 3
    sc.render.film_transparent = True
    sc.render.resolution_x = sc.render.resolution_y = N
    sc.render.image_settings.file_format = "OPEN_EXR"
    sc.render.image_settings.color_mode = "RGBA"
    sc.render.image_settings.color_depth = "16"
    w = sc.world = bpy.data.worlds.new("dome")
    w.use_nodes = True
    nt = w.node_tree
    # Soft dome: brighter above the card and toward the bud.
    tc = nt.nodes.new("ShaderNodeTexCoord")
    dot = nt.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = (0, .6, .8)
    ramp = nt.nodes.new("ShaderNodeMapRange")
    ramp.inputs[1].default_value, ramp.inputs[2].default_value = -1, 1
    ramp.inputs[3].default_value, ramp.inputs[4].default_value = .25, 2.0
    nt.links.new(tc.outputs["Generated"], dot.inputs[0])
    nt.links.new(dot.outputs["Value"], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], nt.nodes["Background"].inputs[1])
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type, cam.data.ortho_scale = "ORTHO", SIZE
    cam.location = (0, 0, 5)
    sc.collection.objects.link(cam)
    sc.camera = cam
    return sc


def render(sc, bough, mat, path):
    ob = bpy.data.objects.new("bough", bough.mesh())
    ob.data.materials.append(mat)
    sc.collection.objects.link(ob)
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    me = ob.data
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    img = bpy.data.images.load(str(path))
    px = np.empty(N * N * 4, "f4")
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    return px.reshape(N, N, 4)[::-1].astype("f8")


def envelope(tile):
    """Soft mask inside the hexagonal card used by the forest model."""
    left, bud, right = BOUNDS[tile]
    v, u = 1 - (np.mgrid[0:N, 0:N] + .5) / N
    c = .5 + (bud - .5) * v
    edge = np.where(u < c, c - left, right - c)
    r = np.abs(u - c) / edge
    lo = .17 * r
    hi = 1 - .21 * r
    d = np.minimum.reduce([(1 - r) * edge, v - lo, hi - v])
    return np.clip((d - .008) / .03, 0, 1)


def finish(px, tile):
    a = px[..., 3]
    rgb = px[..., :3] / np.maximum(a, 1e-3)[..., None]
    mask = envelope(tile)
    # Keep the stem where it enters the card.
    v, u = 1 - (np.mgrid[0:N, 0:N] + .5) / N
    mask = np.maximum(mask, ((np.abs(u - .5) < .02) & (v < .2)).astype(float))
    a = np.clip(a * 1.15, 0, 1) * mask
    w = a[..., None]
    lum = rgb @ [.2126, .7152, .0722]
    # Fit contrast in log space, then restore the tuned mean colour.
    sel = a > .5
    med = np.median(lum[sel])
    gain = (np.maximum(lum, 1e-4) / med) ** (CONTRAST - 1)
    rgb = rgb * gain[..., None]
    rgb *= MEAN[tile] / ((rgb * w).sum((0, 1)) / w.sum())
    rgb = np.clip(rgb, 0, 1)
    # Bleed colour into empty texels so mips have no dark fringe.
    fill = np.zeros_like(rgb)
    for s in (64, 16, 4):
        den = ndimage.gaussian_filter(a, s)[..., None]
        num = np.stack([ndimage.gaussian_filter(rgb[..., k] * a, s) for k in range(3)], -1)
        est = num / np.maximum(den, 1e-6)
        if s == 64:
            est = np.where(den > 1e-3, est, MEAN[tile])
            fill = est
        else:
            fill = fill + (est - fill) * np.clip(den * 8, 0, 1)
    k = np.clip(w * 3, 0, 1)
    rgb = fill + (rgb - fill) * k
    return rgb, a


CONTRAST = 1.0
CAL = .88  # ratio of rendered to estimated coverage


def srgb(x):
    return np.where(x <= .0031308, 12.92 * x, 1.055 * x ** (1 / 2.4) - .055)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", type=int, default=128)
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--contrast", type=float, default=1.15)
    args = ap.parse_args()
    CONTRAST = args.contrast
    WORK.mkdir(parents=True, exist_ok=True)
    sc = setup(args.samples)
    mat = material()
    atlas = np.zeros((2 * N, 2 * N, 4))
    for tile in range(4):
        full = 1.
        for _ in range(4):
            est = Bough(tile, full).coverage() * CAL
            print(f"fit {tile} {full:.2f} {est:.3f}", flush=True)
            if abs(est / COVER[tile] - 1) < .03:
                break
            full = float(np.clip(full * (COVER[tile] / est) ** 1.6, .5, 2))
        px = render(sc, Bough(tile, full), mat, WORK / f"bough{tile}.exr")
        rgb, a = finish(px, tile)
        print(f"tile {tile} fullness {full:.2f} coverage {a.mean():.3f}", flush=True)
        x, y = (tile % 2) * N, (1 - tile // 2) * N
        atlas[y:y + N, x:x + N, :3] = srgb(rgb)
        atlas[y:y + N, x:x + N, 3] = a
    img = Image.fromarray((atlas * 255 + .5).astype("u1"), "RGBA")
    img.save(WORK / "bough-atlas.png")
    img.save(args.out, quality=88, alpha_quality=90, method=6)
