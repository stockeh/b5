# /// script
# dependencies = ["numpy", "pillow", "scipy", "opencv-python-headless"]
# ///
"""Bake the round 5 ground textures.

uv run scripts/flagstaff/r5/ground-bake.py [cache dir] [baker ...]
Sources are CC0 from Poly Haven and ambientCG, directly or through the
sets scripts/flagstaff/r5/assets.py prepares (R5_ASSETS overrides the path). Opaque 1024 px layers go
into the terrain scan array; the sward atlas feeds ground-sward.ts.
"""
import io, os, sys, zipfile, urllib.request, math
import cv2
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

N = 1024
CACHE = Path(sys.argv[1] if len(sys.argv) > 1 else "build/flagstaff/r5-ground")
OUT = Path("public/flagstaff/r5")
CACHE.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)


def fetch(url, name):
    path = CACHE / name
    if not path.exists():
        req = urllib.request.Request(url, headers={"User-Agent": "b5-ground-bake"})
        path.write_bytes(urllib.request.urlopen(req).read())
    return path


def load(src, mode="RGB", n=N):
    im = Image.open(src).convert(mode)
    if n and im.size != (n, n):
        im = im.resize((n, n), Image.LANCZOS)
    return np.asarray(im, np.float32) / 255


def acg_maps(asset, n=N):
    z = zipfile.ZipFile(fetch(f"https://ambientcg.com/get?file={asset}_2K-JPG.zip", f"{asset}.zip"))
    def get(m, mode="L"):
        names = [x for x in z.namelist() if x.endswith(f"_{m}.jpg")]
        return load(io.BytesIO(z.read(names[0])), mode, n) if names else None
    return get


def lum(c): return c @ np.array([.2126, .7152, .0722], np.float32)
def blur(a, s): return ndimage.gaussian_filter(a, s, mode="wrap")
def z(a): return (a - a.mean()) / (a.std() + 1e-6)
def flat(a, s=160): return a - blur(a, s)
def rank(a):
    o = np.argsort(a, axis=None, kind="stable")
    r = np.empty(a.size, np.float32); r[o] = np.linspace(0, 1, a.size, dtype=np.float32)
    return r.reshape(a.shape)
def gauss(a, sd=.17):  # equalized to a normal-ish distribution, sd .16 around .5
    from scipy.special import ndtri
    return np.clip(.5 + sd * ndtri(np.clip(rank(a), 1e-3, 1 - 1e-3)), 0, 1)
def slopes(n, sd):
    xy = n[..., :2] - n[..., :2].mean((0, 1))
    return np.clip(.5 + .5 * xy * (sd / (xy.std() + 1e-6)), 0, 1)
def noise(s, seed):
    return z(blur(np.random.default_rng(seed).standard_normal((N, N)).astype(np.float32), s))
def save(name, *ch, q=90):
    a = np.dstack(ch) if len(ch) > 1 else ch[0]
    Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)).save(OUT / f"ground-{name}.webp", quality=q, method=6)


def to_lin(c): return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)
def to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= .0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - .055)
def u8(a): return (np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)


def sprites(color, alpha, dil=5, least=2500, boxes=None):
    """Cut separate plants out of a scanned atlas, bottom row at the root."""
    L = lum(color)
    out = []
    if boxes is None:
        lab, _ = ndimage.label(ndimage.binary_dilation(alpha > .4, iterations=dil))
        parts = [(s, lab[s] == i + 1) for i, s in enumerate(ndimage.find_objects(lab))]
    else:
        parts = [((slice(y0, y1), slice(x0, x1)), None) for x0, y0, x1, y1 in boxes]
    for s, m in parts:
        a = alpha[s].copy()
        if m is not None: a *= m
        if (a > .4).sum() < least: continue
        l = L[s]
        mean = (l * a).sum() / a.sum()
        c = color[s]
        warm = (c[..., 0] - c[..., 2]) / (l + .05)
        wm = (warm * a).sum() / a.sum()
        out.append(np.dstack([l / mean, warm - wm, a]).astype(np.float32))
    return out


def straighten(sp, w=24, h=256):
    """Unwrap a scanned blade into a straight strip: profile along and across."""
    a = sp[..., 2]
    rows = np.where(a.max(1) > .4)[0]
    sp = sp[rows[0]:rows[-1]]
    idx = np.linspace(0, len(sp) - 1, h).astype(int)
    strip = np.ones((h, w), np.float32); width = np.zeros(h, np.float32)
    for i, r in enumerate(idx):
        cols = np.where(sp[r, :, 2] > .5)[0]
        if len(cols) < 2: continue
        width[i] = len(cols)
        strip[i] = np.interp(np.linspace(cols[0] + .5, cols[-1] - .5, w), np.arange(sp.shape[1]), sp[r, :, 0])
    strip = strip[::-1]  # root first
    return strip, width[::-1]


# ---------------------------------------------------------------- sward atlas
TW, TH, COLS, ROWS, SS = 512, 384, 4, 4, 2


class Card:
    """Supersampled canvas. Channels: value, hue, exposure, coverage."""
    def __init__(self, w=TW, h=TH, wrap=False):
        self.w, self.h, self.wrap = w * SS, h * SS, wrap
        self.img = np.zeros((self.h, self.w, 4), np.uint8)

    def P(self, x, y):  # metres-like units: x in [-.5,.5]*aspect, y up from 0, in tile heights
        return (self.w / 2 + x * self.h, self.h - 6 * SS - y * self.h)

    def stroke(self, pts, widths, vals, hue, expo):
        q = np.array([self.P(x, y) for x, y in pts])
        for i in range(len(q) - 1):
            t = max(1, int(round(widths[i] * self.h)))
            col = (int(np.clip(vals[i], 0, 1) * 255), int(np.clip(hue, 0, 1) * 255), int(np.clip(expo[i], 0, 1) * 255), 255)
            a = (int(q[i, 0]), int(q[i, 1])); b = (int(q[i + 1, 0]), int(q[i + 1, 1]))
            cv2.line(self.img, a, b, col, t, cv2.LINE_8)

    def sprite(self, sp, x, y, height, angle, val, hue, expo, flip=False, squash=1.):
        """Place a sprite with its root at (x, y), leaning by angle (rad, + right)."""
        hpx = max(8, int(height * self.h)); wpx = max(4, int(sp.shape[1] * hpx / sp.shape[0] * squash))
        s = cv2.resize(sp, (wpx, hpx), interpolation=cv2.INTER_AREA)
        if flip: s = s[:, ::-1]
        a = s[..., 2]
        base = a[-max(2, hpx // 8):].sum(0)
        rx = (base * np.arange(wpx)).sum() / max(base.sum(), 1e-3) if base.sum() > 0 else wpx / 2
        px, py = self.P(x, y)
        M = cv2.getRotationMatrix2D((float(rx), float(hpx)), -math.degrees(angle), 1.)
        M[0, 2] += px - rx; M[1, 2] += py - hpx
        corners = np.array([[0, 0, 1], [wpx, 0, 1], [0, hpx, 1], [wpx, hpx, 1]]) @ M.T
        x0, y0 = np.maximum(np.floor(corners.min(0)).astype(int), 0)
        x1, y1 = np.minimum(np.ceil(corners.max(0)).astype(int), [self.w, self.h])
        if x1 <= x0 or y1 <= y0: return
        M[0, 2] -= x0; M[1, 2] -= y0
        ramp = np.linspace(1, 0, hpx, dtype=np.float32)[:, None].repeat(wpx, 1)
        src = np.dstack([s, ramp]).astype(np.float32)
        o = cv2.warpAffine(src, M, (x1 - x0, y1 - y0), flags=cv2.INTER_LINEAR)
        al = np.clip((o[..., 2] - .25) * 2.2, 0, 1)[..., None]
        t = o[..., 3]
        e = expo * (.2 + .8 * np.sqrt(t))
        c = np.dstack([val * o[..., 0] * (.8 + .3 * t), hue + o[..., 1] * .5, e, np.ones_like(t)])
        c = np.clip(c, 0, 1) * 255
        reg = self.img[y0:y1, x0:x1].astype(np.float32)
        self.img[y0:y1, x0:x1] = (reg * (1 - al) + c * al).astype(np.uint8)

    def done(self):
        f = self.img.astype(np.float32) / 255
        a = f[..., 3:]
        f[..., :3] *= a
        f = cv2.resize(f, (self.w // SS, self.h // SS), interpolation=cv2.INTER_AREA)
        return f


def curve(r, x, y, L, lean, bend, n=10, kink=0.):
    t = np.linspace(0, 1, n + 1)
    ang = lean + bend * t ** 1.6
    if kink:
        k = r.uniform(.4, .75)
        ang = ang + kink * np.clip((t - k) * 8, 0, 1)
    d = L / n
    xs = x + np.concatenate([[0], np.cumsum(np.sin(ang[:-1]) * d)])
    ys = y + np.concatenate([[0], np.cumsum(np.cos(ang[:-1]) * d)])
    return np.stack([xs, ys], 1), t, ang


class Grower:
    def __init__(self):
        g = lambda a: (lambda m: sprites(m("Color", "RGB"), m("Opacity")))(acg_maps(a, 0))
        strips = [straighten(s) for s in g("Foliage001") + g("Foliage006") if s.shape[1] < 200]
        self.strips = [s[0] for s in strips]
        self.heads = g("Foliage002")
        self.brome = [s[:int(len(s) * .85)] for s in g("Foliage003")]
        self.stems = [s for s in g("Foliage006") if s.shape[1] > 400]
        url = "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/grass_medium_01/grass_medium_01_{}_2k.jpg"
        c = load(fetch(url.format("dry_diff"), "grass_medium_01_dry_diff.jpg"), "RGB", 0)
        a = load(fetch(url.format("alpha"), "grass_medium_01_alpha.jpg"), "L", 0)
        self.clumps = sprites(c, a, boxes=[(400, 1540, 1060, 1800), (1200, 1550, 1660, 1745), (1180, 1770, 1620, 2040),
                                           (60, 1790, 410, 2000), (490, 1825, 1025, 2010)])

    def blade(self, cv, r, x, y, L, lean, bend, w, val, hue, expo, kink=0., floor=.15):
        pts, t, _ = curve(r, x, y, L, lean, bend, 12, kink)
        st = self.strips[r.integers(len(self.strips))]
        prof = st[np.minimum((t * 255).astype(int), 255), r.integers(4, 20)]
        widths = w * (1 - .75 * t ** 2.2)
        vals = val * np.clip(prof, .6, 1.5) * (.85 + .3 * t)
        e = expo * (floor + (1 - floor) * np.clip(pts[:, 1] / max(L * .9, .12), 0, 1) ** .7)
        cv.stroke(pts, widths, vals, hue, e)
        return pts

    def culm(self, cv, r, x, y, L, lean, bend, val, hue, expo, kind="spike", kink=0.):
        pts, t, ang = curve(r, x, y, L, lean, bend, 12, kink)
        e = expo * (.2 + .8 * t ** .7)
        cv.stroke(pts, .0055 * (1 - .5 * t), val * (.9 + .2 * t), hue, e)
        if kind == "spike":
            sp = self.heads[r.integers(len(self.heads))]
            sp = sp[:int(len(sp) * .62)]
            i = 6
            d = pts[-1] - pts[i]
            cv.sprite(sp, *pts[i], np.linalg.norm(d) * 1.05, math.atan2(d[0], d[1]), val * 1.05, hue, expo, r.random() < .5, 1.3)
        elif kind == "comb":  # blue grama flag
            side = 1 if lean >= 0 else -1
            for j in range(r.integers(1, 3)):
                p2, t2, a2 = curve(r, *pts[11 - 2 * j], L * .11, ang[11] + side * .7, side * 1.6, 10)
                cv.stroke(p2, .007 * np.sin(np.pi * (.15 + .8 * t2)) + .002, val * (1 + .2 * np.sin(t2 * 30)), hue, [expo] * 11)
        elif kind == "open":
            for j in range(9):
                i = 7 + j % 5
                s = (1 if j % 2 else -1)
                p2, t2, _ = curve(r, *pts[i], L * r.uniform(.08, .2) * (1.3 - (i - 7) * .15), ang[i] + s * r.uniform(.3, .9), s * .6, 4)
                cv.stroke(p2, [.003] * 5, [val] * 5, hue, [expo] * 5)
                cv.stroke([p2[2], p2[3], p2[4]], [.006, .008, .004], [val * 1.1] * 3, hue, [expo] * 3)
        elif kind == "umbel":
            top = pts[-1]
            for j in range(9):
                a = ang[-1] + r.uniform(-1.2, 1.2)
                p2, _, _ = curve(r, *top, L * .13, a, -a * .6, 4)
                cv.stroke(p2, [.004] * 5, [val] * 5, hue, [expo] * 5)
                for k in range(7):
                    o = p2[-1] + r.normal(0, .012, 2)
                    cv.stroke([o, o + r.normal(0, .006, 2)], [.007] * 2, [val * r.uniform(.7, 1.4)] * 2, hue, [expo] * 2)
        return pts


def sward():
    G = Grower()
    A = TW / TH / 2 - .04

    def look(r, hue=.5, spread=.18):
        return r.uniform(.22, .78), np.clip(hue + r.normal(0, spread), .05, .95)

    def clump(cv, r, x, n, L, spread, fan, droop, w, depth, hue=.5, lean=0., kinks=.1, y=0.):
        # Finer, more numerous blades than the nominal count.
        for _ in range(int(n * 1.25)):
            o = r.normal(0, spread)
            side = np.clip(o / (spread * 2 + 1e-6), -1, 1)
            ln = lean + side * fan + r.normal(0, .18)
            l = L * r.uniform(.55, 1.15) * (1 - .25 * abs(side))
            b = (np.sign(ln) or 1) * droop * r.uniform(.3, 1.4) * (.5 + abs(side))
            k = (np.sign(ln) or 1) * r.uniform(.8, 2.) if r.random() < kinks else 0
            v, h = look(r, hue)
            G.blade(cv, r, x + o, y + r.uniform(-.01, .02), l, ln, b, min(w, .011) * .8 * r.uniform(.7, 1.3), v, h, depth * r.uniform(.75, 1.1), k)

    def thatch(cv, r, n, half, depth, L=.16, dirn=0):
        for _ in range(n):
            s = dirn or (1 if r.random() < .5 else -1)
            v, h = look(r, .55)
            G.blade(cv, r, r.uniform(-half, half), r.uniform(0, .03), L * r.uniform(.6, 1.4), s * r.uniform(.9, 1.4), s * r.uniform(.3, 1.1),
                    .007, v * .9, h, depth, floor=.35)

    def scan(cv, r, x, hgt, depth, hue=.5, val=.5):
        sp = G.clumps[r.integers(1, len(G.clumps))]
        cv.sprite(sp, x, -.005, hgt, r.normal(0, .05), val, hue, depth, r.random() < .5)

    def layers(fn, k=3):
        for i in range(k): fn(.5 + .5 * i / max(k - 1, 1), i)

    def culms(cv, r, x, n, L, spread, depth, kind, hue=.5, lean=0., kinks=.15, val=.55):
        for _ in range(n):
            ln = lean + r.normal(0, .2)
            k = (np.sign(ln) or 1) * r.uniform(.5, 1.4) if r.random() < kinks else 0
            G.culm(cv, r, x + r.normal(0, spread), 0, L * r.uniform(.7, 1.05), ln, ln * .8 + r.normal(0, .2),
                   val * r.uniform(.85, 1.1), np.clip(hue + r.normal(0, .12), 0, 1), depth, kind, k)

    def bunch(cv, r, kind="comb", hue=.6):
        xs = [r.uniform(-.3, -.15), r.uniform(.12, .3)] if r.random() < .7 else [r.uniform(-.1, .1)]
        def lay(d, i):
            thatch(cv, r, 14, .4, d)
            for x in xs:
                clump(cv, r, x, 45, .5, .06, .7, .9, .008, d, hue, kinks=.15)
                if i == 1: culms(cv, r, x, 9, .82, .05, d, kind, hue)
        layers(lay)

    def brome(cv, r):
        def lay(d, i):
            thatch(cv, r, 12, .45, d)
            for x in (-.26, 0, .26): clump(cv, r, x + r.normal(0, .05), 18, .55 * (1 - abs(x)), .08, .4, .8, .011, d, .45, lean=.1)
            if i < 2:
                for _ in range(4):
                    sp = G.brome[r.integers(len(G.brome))]
                    cv.sprite(sp, r.uniform(-.35, .35), 0, r.uniform(.65, .92), r.normal(.08, .15), .52, .45, d + .1, r.random() < .5)
                culms(cv, r, 0, 4, .9, .25, d, "open", .5, lean=.1)
        layers(lay)

    def spikes(cv, r):
        def lay(d, i):
            thatch(cv, r, 12, .4, d)
            clump(cv, r, 0, 50, .45, .14, .5, .8, .009, d, .4)
            if i < 2: culms(cv, r, 0, 8, .92, .14, d, "spike", .4, kinks=.25)
        layers(lay)

    def dome(x, half=.5): return max(.15, 1 - (x / (half + .08)) ** 2)

    def hay(cv, r, s=1):
        xs = r.uniform(-.36, .36, 5); hs = r.uniform(.6, 1.1, 5)
        def lay(d, i):
            thatch(cv, r, 18, .42, d, .25, s)
            for x, h in zip(xs, hs):
                if i == 0: scan(cv, r, x, .3 * h * dome(x), d, .4, .45)
                clump(cv, r, x, 15, .55 * h * dome(x), .06, .5, 1.3, .009, d, .4, lean=s * .4, kinks=.2)
            if i == 1: culms(cv, r, -s * .1, 5, .85, .2, d, "spike" if s > 0 else "comb", .45, lean=s * .3, kinks=.4)
        layers(lay)

    def mat(cv, r, s=1):
        xs = r.uniform(-.36, .36, 5); hs = r.uniform(.6, 1.1, 5)
        def lay(d, i):
            thatch(cv, r, 28, .4, d, .35, s)
            for x, h in zip(xs, hs):
                if i == 0: scan(cv, r, x, .5 * h * dome(x), d, .5, .45)
                clump(cv, r, x - s * .05, 18, .7 * h * dome(x), .07, .6, 1.6, .012, d, .5, lean=s * .55, kinks=.2)
        layers(lay)

    def sparse(cv, r):
        def lay(d, i):
            thatch(cv, r, 8, .4, d)
            for x in (-.3, .05, .32): clump(cv, r, x + r.normal(0, .05), 12, r.uniform(.3, .55), .03, .6, .8, .009, d, .5, kinks=.2)
            if i == 1: culms(cv, r, 0, 5, .85, .25, d, "comb" if r.random() < .5 else "spike", .5, kinks=.3)
        layers(lay, 2)

    def forb(cv, r):
        def lay(d, i):
            thatch(cv, r, 12, .35, d)
            clump(cv, r, 0, 25, .35, .15, .6, 1., .01, d, .6)
            if i < 2:
                culms(cv, r, 0, 3, .8, .1, d, "umbel", .85, val=.4, kinks=.1)
                for _ in range(3):
                    sp = G.stems[r.integers(len(G.stems))]
                    cv.sprite(sp, r.normal(0, .15), 0, r.uniform(.4, .7), r.normal(0, .25), .4, .8, d, r.random() < .5)
        layers(lay)

    def tussock(cv, r):
        def lay(d, i):
            clump(cv, r, 0, 90, .62, .07, .95, 1.5, .009, d, .7, kinks=.08)
            if i == 1: culms(cv, r, 0, 12, .9, .06, d, "spike", .75)
        layers(lay)

    def stubble(cv, r):
        xs = r.uniform(-.33, .33, 4); hs = r.uniform(.65, 1.1, 4)
        def lay(d, i):
            thatch(cv, r, 14, .4, d, .3)
            for x, h in zip(xs, hs):
                if i == 0: scan(cv, r, x, .5 * h * dome(x), d, .45, .45)
                clump(cv, r, x, 22, .85 * h * dome(x), .05, .6, .8, .014, d, .45, kinks=.15)
        layers(lay)

    def lodged(cv, r):
        def lay(d, i):
            thatch(cv, r, 20, .45, d, .3, 1)
            for x in (-.4, -.2, 0): clump(cv, r, x, 26, .6, .06, .3, 1.1, .01, d, .35, lean=.7, kinks=.25)
            if i == 1: culms(cv, r, -.25, 8, .8, .15, d, "spike", .35, lean=.65, kinks=.3)
        layers(lay)

    forms = [lambda c, r: bunch(c, r), lambda c, r: bunch(c, r, "open", .5), brome, spikes,
             lambda c, r: hay(c, r, 1), lambda c, r: hay(c, r, -1), lambda c, r: mat(c, r, 1), lambda c, r: mat(c, r, -1),
             sparse, sparse, forb, tussock, stubble, stubble, lodged, lambda c, r: bunch(c, r, "spike", .75)]
    atlas = np.zeros((TH * ROWS, TW * COLS, 4), np.float32)
    yy, xx = np.mgrid[0:TH, 0:TW]
    edge = np.minimum.reduce([xx, TW - 1 - xx, yy]).astype(np.float32)
    fade = np.clip((edge - 4) / 30, 0, 1)
    for i, f in enumerate(forms):
        cv = Card(); f(cv, np.random.default_rng(100 + i))
        t = cv.done()
        # Ragged foot, so no card ends on a ruled line.
        rr = np.random.default_rng(500 + i)
        foot = ndimage.gaussian_filter1d(rr.standard_normal(TW), 10); foot = foot / foot.std()
        fine = ndimage.gaussian_filter1d(rr.standard_normal(TW), 1.5); fine = fine / fine.std()
        lift = 10 + 7 * foot + 5 * fine + 30 * np.clip(np.abs(xx[0] / TW - .5) * 2 - .5, 0, 1) ** 2
        t = t * np.clip((TH - 6 - yy - lift[None]) / 10 + .5, 0, 1)[..., None].astype(np.float32)
        a = t[..., 3]
        rgb = t[..., :3] / np.maximum(a, 1e-3)[..., None]
        # Normalise exposure-weighted value so every form has the same mean.
        mean = (rgb[..., 0] * a).sum() / a.sum()
        rgb[..., 0] *= .5 / mean
        # Stretch exposure over the full range of each form.
        lo, hi = np.percentile(rgb[..., 2][a > .5], [3, 97])
        rgb[..., 2] = np.clip((rgb[..., 2] - lo) / max(hi - lo, .1), 0, 1)
        # Bleed colour into empty texels so mips keep clean edges.
        w = cv2.GaussianBlur(a, (0, 0), 8)
        fill = cv2.GaussianBlur(rgb * a[..., None], (0, 0), 8) / np.maximum(w, 1e-4)[..., None]
        gm = (rgb * a[..., None]).sum((0, 1)) / a.sum()
        fill = np.where(w[..., None] > .01, fill, gm)
        k = np.clip(a * 3, 0, 1)[..., None]
        rgb = rgb * k + fill * (1 - k)
        j, c = divmod(i, COLS)
        atlas[j * TH:(j + 1) * TH, c * TW:(c + 1) * TW] = np.dstack([rgb, a * fade])
        print(i, f"cover {a.mean():.3f} expo {gm[2]:.2f} hue {gm[1]:.2f}")
    Image.fromarray(u8(atlas), "RGBA").save(OUT / "ground-sward.webp", quality=90, alpha_quality=90, method=6, exact=True)


# ---------------------------------------------------------------- matted base
def grade(c, mean, sat=.6, contrast=1.):
    """Retint a scan in linear light to a target mean albedo."""
    l = to_lin(c)
    l = l / (np.dstack([blur(l[..., i], 120) for i in range(3)]) + 1e-3) * l.mean((0, 1))
    y = lum(l)[..., None]
    l = y + (l - y) * sat
    l = l / l.mean((0, 1))
    l = np.maximum(l, 1e-3) ** contrast
    return l / l.mean((0, 1)) * np.array(mean, np.float32)


def strands(r, n, length, flow, width=2, n_px=N):
    """Tileable layer of pressed straw. Returns value, mask, height."""
    S = 2; W = n_px * S
    img = np.zeros((W, W, 3), np.uint8)
    for i in range(n):
        x, y = r.uniform(0, W, 2)
        a = flow[int(y / S) % n_px, int(x / S) % n_px] + r.normal(0, .6)
        L = length * S * r.uniform(.5, 1.5)
        pts, t, _ = curve(r, x, y, L, a, r.normal(0, .45), 6, r.normal(0, .8) if r.random() < .25 else 0.)
        v = r.uniform(.1, 1.) * (.55 + .45 * i / n)
        w = max(1, int(width * S * r.uniform(.6, 1.3)))
        for ox in (-W, 0, W):
            for oy in (-W, 0, W):
                q = (pts + [ox, oy]).astype(np.int32)
                if q[:, 0].max() < -5 or q[:, 0].min() > W + 5 or q[:, 1].max() < -5 or q[:, 1].min() > W + 5: continue
                cv2.polylines(img, [q], False, (int(v * 255), 255, int((.4 + .6 * i / n) * 255)), w)
    return cv2.resize(img.astype(np.float32) / 255, (n_px, n_px), interpolation=cv2.INTER_AREA)


def relief_of(h, k):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * k
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * k
    return np.dstack([-dx, dy])  # OpenGL convention


def pack(name, color, nrm, height, sd=.28):
    save(name + "-color", to_srgb(color), q=86)
    save(name + "-relief", slopes(nrm, sd), gauss(height, .18), q=84)


def r5set(name):
    """A prepared set from scripts/flagstaff/r5/assets.py."""
    d = Path(os.environ.get("R5_ASSETS", "build/flagstaff/r5-assets/out"))
    arm = load(d / f"{name}-arm.webp")
    return dict(color=load(d / f"{name}-color.webp"), normal=load(d / f"{name}-normal.webp") * 2 - 1,
                ao=arm[..., 0], rough=arm[..., 1], height=arm[..., 2])


def thatch():
    """Matted straw: the prepared grass-matted set, finer strands over it."""
    r = np.random.default_rng(7)
    mean = np.array([.2, .155, .1], np.float32)
    g = r5set("grass-matted"); w = r5set("grass-thatch")
    base = (grade(g["color"], mean, .5, 1.) * .6 + grade(w["color"], mean, .6, 1.1) * .4) * .8
    flow = noise(220, 11) * 1.4 + noise(70, 12) * .7
    dens = gauss(noise(45, 13) + .6 * noise(18, 15), .25)
    s1 = strands(r, 9000, 55, flow, 2.)
    s2 = strands(r, 2600, 110, flow + .3, 2.6)
    m1 = s1[..., 1] * np.clip(.3 + dens, .3, 1); m2 = s2[..., 1] * np.clip(.35 + dens * .9, .35, 1)
    straw = np.array([.25, .2, .135], np.float32)
    v1 = (s1[..., 0] / np.maximum(s1[..., 1], .05))[..., None]; v2 = (s2[..., 0] / np.maximum(s2[..., 1], .05))[..., None]
    c = base * (1 - .3 * blur(m2, 2.5)[..., None])
    c = c * (1 - .6 * m1[..., None]) + straw * (.4 + 1. * v1) * .6 * m1[..., None]
    c = c * (1 - .85 * m2[..., None]) + straw * (.45 + 1.1 * v2) * .85 * m2[..., None]
    fine = blur(m1 + 1.5 * s2[..., 2], 1.2)
    h = z(flat(g["height"], 60)) * .6 + z(flat(w["height"], 60)) * .5 + 1.3 * fine + 1.6 * (dens - .5)
    ao = np.clip(1 + .26 * z(h - blur(h, 20)), .45, 1.5)[..., None]
    c = c * ao * (.7 + .3 * g["ao"][..., None]) * (.88 + .24 * dens[..., None])
    c = c / c.mean((0, 1)) * mean
    nrm = g["normal"][..., :2] * .8 + relief_of(fine + 6 * blur(dens, 10), 1.2)
    pack("thatch", c, nrm, h, .28)


def soil_set(name, src, mean, sat=.7, contrast=1.1, cavity=.18, sd=.3):
    """A ground set graded to a known mean, its cavities baked into colour."""
    g = r5set(src)
    c = grade(g["color"], mean, sat, contrast)
    h = z(flat(g["height"], 90)) * .8 + .35 * z(flat(lum(c), 40))
    ao = np.clip(1 + cavity * z(h - blur(h, 24)), .5, 1.5) * (.55 + .45 * g["ao"] / g["ao"].mean())
    c = c * ao[..., None]
    c = c / c.mean((0, 1)) * np.array(mean, np.float32)
    save(name + "-color", to_srgb(c), q=84)
    save(name + "-relief", slopes(g["normal"][..., :2] + .5 * relief_of(blur(h, 6), 4), sd), gauss(h, .18), q=80)


def soils():
    """Bare ground: dry stony soil on open slopes, broken rubble on banks."""
    soil_set("grit", "ground-dry-rocks", (.2, .15, .1), .9, 1.15, .2, .3)
    soil_set("rubble", "ground-rubble", (.2, .15, .1), .75, 1.1, .2, .32)


def macro():
    """Structure of three aerial scans, one per channel, from colour alone.
    R macro-ground, G macro-meadow, B macro-talus; mean .5, sd .16."""
    d = Path(os.environ.get("R5_ASSETS", "build/flagstaff/r5-assets/out"))
    ch = []
    for name in ["macro-ground", "macro-meadow", "macro-talus"]:
        y = np.log(lum(to_lin(load(d / f"{name}-color.webp"))) + .02)
        # Weight the bands that survive mipmapping at a grazing angle.
        b = [blur(y, s) for s in (4, 14, 40, 100, 260)]
        y = sum(w * z(b[i] - b[i + 1]) for i, w in enumerate((.3, .7, 1.2, 1.1)))
        ch.append(gauss(y, .16))
    save("macro", *ch, q=82)


def needles(r, n, length, dens, flow, width=3., spread=.14, bundle=3, kink=0.):
    """Tileable scatter of long ponderosa needles in fascicles.
    Returns value, mask and stack height."""
    S = 2; W = N * S
    img = np.zeros((W, W, 3), np.uint8)
    for i in range(n):
        x, y = r.uniform(0, W, 2)
        at = int(y / S) % N, int(x / S) % N
        if r.random() > dens[at]: continue
        a0 = flow[at] + r.normal(0, .6) + (math.pi if r.random() < .5 else 0.)
        L = length * S * r.uniform(.6, 1.3)
        v = r.uniform(.1, 1.); bend = r.normal(0, .35)
        w = max(1, int(width * S * r.uniform(.75, 1.25)))
        col = (int(v * 255), 255, int((.3 + .7 * i / n) * 255))
        for _ in range(r.integers(max(1, bundle - 1), bundle + 1)):
            pts, _t, _a = curve(r, x, y, L * r.uniform(.8, 1.1), a0 + r.normal(0, spread), bend + r.normal(0, .15), 5,
                                r.normal(0, kink) if kink else 0.)
            for ox in (-W, 0, W):
                for oy in (-W, 0, W):
                    q = (pts + [ox, oy]).astype(np.int32)
                    if q[:, 0].max() < -9 or q[:, 0].min() > W + 9 or q[:, 1].max() < -9 or q[:, 1].min() > W + 9: continue
                    cv2.polylines(img, [q], False, col, w)
    return cv2.resize(img.astype(np.float32) / 255, (N, N), interpolation=cv2.INTER_AREA)


def duff():
    """Needle duff over 3.2 m. Dark litter and twigs (forest-debris) lie in
    the hollows under drifts of needle mat (needle-twigs), with long
    ponderosa needles on top. The terrain cache holds 1.6 cm texels at
    best, so most of the contrast sits in clumps of 5-40 cm."""
    r = np.random.default_rng(23)
    mean = np.array([.2, .15, .1], np.float32)
    a = r5set("needle-twigs"); b = r5set("forest-debris")
    ca = grade(a["color"], mean, .8, 1.5); cb = grade(b["color"], mean, .7, 1.35)
    ha = z(flat(a["height"], 90)); hb = z(flat(b["height"], 90))
    drift = z(noise(70, 21) + .6 * noise(28, 22) + .3 * noise(10, 24))
    k = blur(np.clip(.65 + 1.3 * (drift + .45 * (ha - hb)), 0, 1), 2.)
    c = cb * np.array([.8, .82, .88], np.float32) * (1 - k[..., None]) + ca * np.array([1.1, 1.04, .95], np.float32) * k[..., None]
    ao_src = b["ao"] / b["ao"].mean() * (1 - k) + a["ao"] / a["ao"].mean() * k
    c = c * (.5 + .5 * ao_src)[..., None]
    flow = noise(160, 25) * 1.6 + noise(50, 26) * .8
    dens = np.clip(.25 + .75 * k, .1, 1)
    s1 = needles(r, 4500, 60, dens, flow, 3.4)
    s2 = needles(r, 1400, 72, dens, flow + .5, 4.6)
    tw = needles(r, 60, 90, np.clip(.8 - .5 * k, .2, 1), flow, 6., 0., 1, .7)
    rust = np.array([.3, .2, .11], np.float32)
    for s, amt in ((s1, .6), (s2, .85)):
        m = s[..., 1:2]; v = s[..., 0:1] / np.maximum(m, .05)
        c = c * (1 - .4 * blur(s[..., 1], 4)[..., None])
        c = c * (1 - amt * m) + rust * (.4 + 1.1 * v) * amt * m
    m = tw[..., 1:2]; v = tw[..., 0:1] / np.maximum(m, .05)
    c = c * (1 - .5 * blur(tw[..., 1], 5)[..., None])
    c = c * (1 - .85 * m) + np.array([.2, .15, .11], np.float32) * (.4 + 1.3 * v) * .85 * m
    fine = blur(s1[..., 2] * .6 + s2[..., 2] + 1.6 * tw[..., 2], 2.5)
    h = .6 * (hb * (1 - k) + ha * k) + 1.1 * fine + 1.3 * drift
    ao = np.clip(1 + .16 * z(h - blur(h, 16)), .6, 1.45)
    c = c * ao[..., None] * np.clip(1 + .1 * drift, .75, 1.25)[..., None]
    # Lift the band of detail that survives the cache.
    y = lum(c)
    c = c * np.clip(1 + .06 * z(blur(y, 4) - blur(y, 24)), .8, 1.25)[..., None]
    c = c / c.mean((0, 1)) * mean
    nrm = (b["normal"][..., :2] * (1 - k[..., None]) + a["normal"][..., :2] * k[..., None]) * .5
    nrm = nrm + relief_of(blur(fine, 2) + 3. * blur(drift, 8), 2.)
    save("duff-color", to_srgb(c), q=84)
    save("duff-relief", slopes(nrm, .3), gauss(h, .18), q=80)


if __name__ == "__main__":
    only = sys.argv[2:]
    for f in [sward, thatch, soils, macro, duff]:
        if not only or f.__name__ in only: f()
