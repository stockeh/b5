"""Bake the spectral atmosphere used by components/flagstaff/atmosphere-model.ts.

    uv run --with numpy python scripts/flagstaff/atmosphere_bake.py

Radiative transfer through a spherical atmosphere in 34 bands from 390 to
720 nm, seen from 2 km above sea level over the 1.4 km High Plains.

- Rayleigh scattering after Bodhaine et al. (1999).
- Aerosol in three layers (boundary layer, free troposphere, stratospheric
  sulphate) with a phase function computed by Mie theory for a bimodal
  continental size distribution and fitted with three Henyey-Greenstein lobes.
- Chappuis absorption by 360 Dobson units of ozone.
- Refraction bends grazing sunlight around the limb, and the finite solar
  disc softens the terminator.
- Four orders of scattering. The second order keeps its direction, so light
  from the bright twilight arch reaches the air inside the Earth's shadow.

Spectra are lit by the ASTM E-490 solar spectrum, integrated against the
CIE 1931 observer and adapted (Bradford) to midday sunlight at the ground.
Radiance is per unit of extraterrestrial solar irradiance.
"""
import base64, json, pathlib
import numpy as np

R0, FLOOR, TOPH, EYE = 6371., 1.4, 80., 2.0
RG, RT = R0 + FLOOR, R0 + TOPH
AEROSOL, LAYER, ANGSTROM, SSA = .035, 1.8, 1.4, .92   # boundary-layer depth at 550 nm, scale height km
FREE, STRAT = .012, 1.e-3                              # free troposphere depth, stratospheric peak /km (about .011 in total)
OZONE, ALBEDO = 360., .2

lam = np.arange(390, 721, 10.)
NL = len(lam)
LUMA = np.array([.2126, .7152, .0722])


def lobe(m, s1, s2):
    return np.exp(-.5 * ((lam - m) / np.where(lam < m, s1, s2)) ** 2)


# Wyman, Sloan and Shirley (2013) fit of the CIE 1931 observer.
CMF = np.stack([1.056 * lobe(599.8, 37.9, 31.0) + .362 * lobe(442.0, 16.0, 26.7) - .065 * lobe(501.1, 20.4, 26.2),
                .821 * lobe(568.8, 46.9, 40.5) + .286 * lobe(530.9, 16.3, 31.1),
                1.217 * lobe(437.0, 11.8, 36.0) + .681 * lobe(459.0, 26.0, 13.8)])
XYZ = np.array([[3.2406, -1.5372, -.4986], [-.9689, 1.8758, .0415], [.0557, -.2040, 1.0570]])
BRADFORD = np.array([[.8951, .2664, -.1614], [-.7502, 1.7135, .0367], [.0389, -.0685, -1.0296]])
D65 = np.array([.95047, 1, 1.08883])
SOLAR = np.array([1.10, 1.65, 1.70, 1.72, 1.60, 1.84, 2.05, 2.04, 1.98, 2.03, 1.97, 1.93, 1.90, 1.84, 1.92, 1.88, 1.86,
                  1.83, 1.84, 1.84, 1.78, 1.76, 1.72, 1.69, 1.66, 1.63, 1.58, 1.55, 1.53, 1.50, 1.47, 1.42, 1.40, 1.37])

um = lam / 1000
HR = 8.4
RAY = .0021520 * (1.0455996 - 341.29061 / um ** 2 - .90230850 * um ** 2) / (1 + .0027059889 / um ** 2 - 85.968563 * um ** 2) / HR
# Ozone cross section in 1e-21 cm2 (Serdyuchenko et al. 2014, 233 K).
OZ_X = np.array([.01, .01, .02, .04, .07, .12, .20, .36, .41, .75, .84, 1.25, 1.60, 1.85, 2.75, 3.10, 3.55, 4.10, 4.80,
                 4.65, 4.55, 5.15, 4.70, 4.00, 3.50, 2.90, 2.45, 2.15, 1.75, 1.45, 1.15, .95, .85, .80])


def ozone(h): return np.exp(-.5 * ((h - 22) / 6.5) ** 2) + .08 * np.exp(-.5 * ((h - 8) / 6) ** 2)


hh = np.linspace(0, 80, 8001)
OZ = OZ_X * 1e-21 * 2.687e16 * OZONE / np.trapezoid(ozone(hh), hh)
MIE_X = (550 / lam) ** ANGSTROM
MIE = MIE_X * SSA


def aerosol(h):
    a = np.maximum(h - FLOOR, 0)
    return AEROSOL / LAYER * np.exp(-a / LAYER) + FREE / 6 * np.exp(-a / 6) + STRAT * np.exp(-.5 * ((h - 19) / 4.5) ** 2)


def density(h): return np.exp(-h / HR), aerosol(h), ozone(h)


def depth(a, b, c): return a[..., None] * RAY + b[..., None] * MIE_X + c[..., None] * OZ


RAYf, MIEf, MIEXf, OZf = [v.astype(np.float32) for v in (RAY, MIE, MIE_X, OZ)]
ALB = (ALBEDO * np.interp(lam, [400, 550, 700], [.8, 1., 1.2])).astype(np.float32)


# ---------- Mie theory ----------
def mie(x, m, mu):
    nmax = int(x + 4 * x ** (1 / 3) + 2)
    y = m * x
    nmx = int(max(nmax, abs(y)) + 16)
    D = np.zeros(nmx + 1, complex)
    for n in range(nmx, 0, -1): D[n - 1] = n / y - 1 / (D[n] + n / y)
    psi0, psi1, chi0, chi1 = np.cos(x), np.sin(x), -np.sin(x), np.cos(x)
    xi1 = psi1 - 1j * chi1
    S1 = np.zeros_like(mu, complex); S2 = S1.copy()
    pi0, pi1, q = np.zeros_like(mu), np.ones_like(mu), 0.
    for n in range(1, nmax + 1):
        psi, chi = (2 * n - 1) / x * psi1 - psi0, (2 * n - 1) / x * chi1 - chi0
        xi = psi - 1j * chi
        an = ((D[n] / m + n / x) * psi - psi1) / ((D[n] / m + n / x) * xi - xi1)
        bn = ((D[n] * m + n / x) * psi - psi1) / ((D[n] * m + n / x) * xi - xi1)
        q += (2 * n + 1) * (abs(an) ** 2 + abs(bn) ** 2)
        fn, tau = (2 * n + 1) / (n * (n + 1)), n * mu * pi1 - (n + 1) * pi0
        S1 += fn * (an * pi1 + bn * tau); S2 += fn * (an * tau + bn * pi1)
        psi0, psi1, chi0, chi1, xi1 = psi1, psi, chi1, chi, xi
        pi0, pi1 = pi1, ((2 * n + 1) * mu * pi1 - (n + 1) * pi0) / n
    return (abs(S1) ** 2 + abs(S2) ** 2) / 2, np.pi * 2 * q / x ** 2 * x * x


def hg(mu, g): return (1 - g * g) / (4 * np.pi * (1 + g * g - 2 * g * mu) ** 1.5)


def fit_phase():
    th = np.radians(np.concatenate([np.linspace(0, 10, 21), np.linspace(12, 180, 85)]))
    mu = np.cos(th)
    p = 0
    # Fine accumulation mode and coarse dust, sharing the scattering cross section.
    for rm, sg, share in ((.1, 1.7, .75), (1., 1.9, .25)):
        tot = norm = 0
        for r in np.geomspace(rm / sg ** 2.5, rm * sg ** 2.5, 40):
            w = np.exp(-.5 * (np.log(r / rm) / np.log(sg)) ** 2)
            I, c = mie(2 * np.pi * r / .55, 1.45 + .005j, mu)
            tot, norm = tot + w * I, norm + w * c
        p = p + share * tot / norm

    def model(q): return (1 - q[3] - q[4]) * hg(mu, q[0]) + q[3] * hg(mu, q[1]) + q[4] * hg(mu, q[2])
    err = lambda q: np.mean(np.log(model(q) / p) ** 2)
    q, step = np.array([.7, -.6, .95, .02, .1]), np.array([.1, .2, .03, .02, .05])
    lo, hi = np.array([.3, -.9, .9, .002, .02]), np.array([.85, -.1, .97, .3, .4])
    best = err(q)
    for _ in range(400):
        moved = False
        for i in range(5):
            for s in (1, -1):
                c = q.copy(); c[i] = np.clip(c[i] + s * step[i], lo[i], hi[i])
                e = err(c)
                if e < best: q, best, moved = c, e, True
        if not moved: step *= .6
    print("Mie fit g, g_back, g_core, w_back, w_core:", np.round(q, 4), "rms log error", round(float(np.sqrt(best)), 3))
    return q


G1, G2, G3, W2, W3 = fit_phase()
def broad(mu): return (1 - W2 - W3) * hg(mu, G1) + W2 * hg(mu, G2)
def core(mu): return W3 * hg(mu, G3)
def phase_m(mu): return broad(mu) + core(mu)
def phase_r(mu): return 3 / (16 * np.pi) * (1 + mu * mu)


# ---------- transmittance ----------
def dip(h): return np.arccos(np.clip(RG / (R0 + h), -1, 1))


def columns(h, e, n=64):
    """Column densities toward a sun at geometric elevation e."""
    r = R0 + h
    ht = np.maximum(np.where(e < 0, r * np.cos(e) - R0, h), FLOOR)
    # Bending between the tangent point and space is 0.57 degrees at sea level.
    b = np.radians(.57) * np.exp(-ht / 7.6)
    b = b * np.where(e < 0, 1 + .6 * np.clip(-e / np.radians(1.2), 0, 1), 1 / (1 + np.maximum(e, 0) / np.radians(1.5)) ** 1.2)
    ea = e + b
    mu = np.sin(ea)
    L = -r * mu + np.sqrt(np.maximum(r * r * (mu * mu - 1) + RT * RT, 0))
    t0 = np.clip(-r * mu, 0, None)
    u = np.linspace(-1, 1, n + 1)
    edges = np.where(u < 0, t0[..., None] * (1 - u ** 2), t0[..., None] + (L - t0)[..., None] * u ** 2)
    t, dt = .5 * (edges[..., 1:] + edges[..., :-1]), np.diff(edges, axis=-1)
    z = np.sqrt(r[..., None] ** 2 + t * t + 2 * (r * mu)[..., None] * t) - R0
    a, bb, c = density(np.maximum(z, FLOOR))
    vis = np.clip(.5 + (ea + dip(h)) / np.radians(.53), 0, 1)
    return (a * dt).sum(-1), (bb * dt).sum(-1), (c * dt).sum(-1), vis


def transmit(h, e):
    a, b, c, v = columns(np.asarray(h, float), np.asarray(e, float))
    return np.exp(-depth(a, b, c)) * v[..., None]


# Adapt to sunlight at 45 degrees, as a daylight white balance does.
white = (CMF * SOLAR * transmit(EYE, np.radians(45))).sum(1)
CAT = np.linalg.inv(BRADFORD) @ np.diag((BRADFORD @ D65) / (BRADFORD @ (white / white[1]))) @ BRADFORD
TO_RGB = ((CMF * SOLAR) / (CMF[1] * SOLAR).sum()).T @ (XYZ @ CAT).T


def rgb(x):
    c = x @ TO_RGB
    # Bring out-of-gamut colour to the boundary at constant luminance.
    y = np.maximum(c @ LUMA, 0)[..., None]
    low = c.min(-1, keepdims=True)
    k = np.where(low < 0, y / np.maximum(y - low, 1e-30), 1)
    return np.maximum(y + (c - y) * k, 0)


def bil(t, x, y):
    h, w = t.shape[0] - 1, t.shape[1] - 1
    x, y = np.clip(x, 0, w), np.clip(y, 0, h)
    i, j = np.minimum(x.astype(int), w - 1), np.minimum(y.astype(int), h - 1)
    fx, fy = (x - i)[..., None].astype(np.float32), (y - j)[..., None].astype(np.float32)
    return (t[j, i] * (1 - fx) + t[j, i + 1] * fx) * (1 - fy) + (t[j + 1, i] * (1 - fx) + t[j + 1, i + 1] * fx) * fy


TH, TM = 64, 192
T_H = FLOOR + (TOPH - FLOOR) * (np.arange(TH) / (TH - 1)) ** 2
gh, gx = np.meshgrid(T_H, np.arange(TM) / (TM - 1), indexing="ij")
TT = transmit(gh, np.radians(-1.5 + 100 * gx ** 2.5) - dip(gh)).astype(np.float32)


def T(h, mu):
    d = np.degrees(np.arcsin(np.clip(mu, -1, 1)) + dip(h))
    return bil(TT, np.clip((d + 1.5) / 100, 0, 1) ** .4 * (TM - 1), np.sqrt(np.clip((h - FLOOR) / (TOPH - FLOOR), 0, 1)) * (TH - 1))


def path_len(r, mu):
    disc = r * r * (mu * mu - 1) + RG * RG
    hit = (mu < 0) & (disc > 0)
    return np.where(hit, -r * mu - np.sqrt(np.maximum(disc, 0)), -r * mu + np.sqrt(np.maximum(r * r * (mu * mu - 1) + RT * RT, 0))), hit


def march(o, D, L, n, power):
    ed = np.linspace(0, 1, n + 1) ** power
    t = L[..., None] * (.5 * (ed[1:] + ed[:-1]))
    dt = (L[..., None] * np.diff(ed))[..., None].astype(np.float32)
    P = o + D[..., None, :] * t[..., None]
    r = np.linalg.norm(P, axis=-1)
    z = np.maximum(r - R0, FLOOR)
    a, b, c = [v[..., None].astype(np.float32) for v in density(z)]
    sr, sm = a * RAYf, b * MIEf
    ext = np.maximum(sr + b * MIEXf + c * OZf, 1e-9)
    st = np.exp(-ext * dt)
    cum = np.cumprod(st, -2)
    th = np.concatenate([np.ones_like(st[..., :1, :]), cum[..., :-1, :]], -2)
    return P / r[..., None], z, (th * (1 - st) / ext), sr, sm, cum[..., -1, :]


# ---------- multiple scattering ----------
MH, ME = 20, 48
M_H = FLOOR + .05 + 60 * (np.arange(MH) / (MH - 1)) ** 2
def m_el(x): return np.radians(-24 + 114 * x ** 1.8)
def m_inv(mu): return np.clip((np.degrees(np.arcsin(np.clip(mu, -1, 1))) + 24) / 114, 0, 1) ** (1 / 1.8)
def mlook(t, h, mu): return bil(t, m_inv(mu) * (ME - 1), np.sqrt(np.clip((h - FLOOR - .05) / 60, 0, 1)) * (MH - 1))

OE = np.array([-60, -15, -4, 0, 4, 10, 20, 40, 75.])
OA = np.array([0, 20, 45, 90, 135, 180.])


def dirs(el, az):
    el, az = np.radians(el), np.radians(az)
    return np.stack([np.cos(el) * np.cos(az), np.sin(el), np.cos(el) * np.sin(az)], -1)


def multiple(orders=4, n=192):
    k = np.arange(n) + .5
    zc = 1 - 2 * k / n; ph = k * 2.39996; rr = np.sqrt(1 - zc ** 2)
    D = np.stack([rr * np.cos(ph), zc, rr * np.sin(ph)], -1)
    oe, oa = np.meshgrid(OE, OA, indexing="ij")
    C = dirs(oe, oa).reshape(-1, 3) @ D.T
    WR = (phase_r(C) / phase_r(C).sum(1, keepdims=True)).astype(np.float32)
    WM = (broad(C) / broad(C).sum(1, keepdims=True)).astype(np.float32)
    E = m_el(np.arange(ME) / (ME - 1))
    S = np.stack([np.cos(E), np.sin(E), 0 * E], -1)
    up = (np.maximum(zc, 0)[:, None] * 4 * np.pi / n).astype(np.float32)
    J = np.zeros((MH, ME, NL), np.float32); G = np.zeros((ME, NL), np.float32)
    JR = np.zeros((MH, ME, len(C), NL), np.float32); JM = np.zeros_like(JR)
    geo = []
    for j, h in enumerate(M_H):
        o = np.array([0, R0 + h, 0.])
        L, hit = path_len(R0 + h, zc)
        U, z, w, sr, sm, end = march(o, D, L, 20, 1.5)
        N = o + D * L[:, None]; N /= np.linalg.norm(N, axis=-1, keepdims=True)
        wr, wm, end = w * sr, w * sm, end * hit[:, None]
        geo.append((U, z, wr + wm, end, N))
        for i, s in enumerate(S):
            mu, tr, cg = (D @ s)[:, None], T(z, U @ s), N @ s
            L1 = (wr * tr).sum(1) * phase_r(mu) + (wm * tr).sum(1) * phase_m(mu)
            L1 = (L1 + end * T(np.full(n, FLOOR), cg) * np.maximum(cg, 0)[:, None] * ALB / np.pi).astype(np.float32)
            J[j, i], JR[j, i], JM[j, i] = L1.mean(0), WR @ L1, WM @ L1
            if j == 0: G[i] = (L1 * up).sum(0)
    rest, cur = np.zeros_like(J), J
    for _ in range(orders - 1):
        nxt, G2 = np.zeros_like(J), np.zeros_like(G)
        for j, (U, z, ws, end, N) in enumerate(geo):
            for i, s in enumerate(S):
                gi = np.round(m_inv(N @ s) * (ME - 1)).astype(int)
                L2 = (ws * mlook(cur, z, U @ s)).sum(1) + end * G[gi] * ALB / np.pi
                nxt[j, i] = L2.mean(0)
                if j == 0: G2[i] = (L2 * up).sum(0)
        rest += nxt; cur, G = nxt, G2
    return JR + rest[:, :, None], JM + rest[:, :, None], J + rest


JR, JM, JISO = multiple()


def toward(t, el, az):
    i, j = np.interp(el, OE, np.arange(len(OE))), np.interp(az, OA, np.arange(len(OA)))
    a, b = min(int(i), len(OE) - 2), min(int(j), len(OA) - 2)
    fi, fj = i - a, j - b
    t = t.reshape(MH, ME, len(OE), len(OA), NL)
    return (t[:, :, a, b] * (1 - fj) + t[:, :, a, b + 1] * fj) * (1 - fi) + (t[:, :, a + 1, b] * (1 - fj) + t[:, :, a + 1, b + 1] * fj) * fi


# ---------- dome ----------
# Same parameterization as atmosphere-model.ts.
LADDER = [-14, -12, -10, -8, -7, -6, -5, -4, -3, -2.5, -2, -1.5, -1, -.5, 0, .5, 1, 1.5, 2, 3, 4, 5, 6.5, 8, 10, 13, 16, 20, 25, 30]
COLS, ROWS, LOW = 32, 32, -2.
EL = LOW + (90 - LOW) * (np.arange(ROWS) / (ROWS - 1)) ** 2
AZ = 180 * (np.arange(COLS) / (COLS - 1)) ** 1.6
A, Ev = np.meshgrid(AZ, EL)
D = dirs(Ev, A)
o = np.array([0, R0 + EYE, 0.])
L, hit = path_len(R0 + EYE, D[..., 1])
L = np.minimum(L, 1100)
U, Z, W, SR, SM, END = march(o, D, L, 64, 2.)
WR, WM = W * SR, W * SM
NG = o + D * L[..., None]; NG /= np.linalg.norm(NG, axis=-1, keepdims=True)
SRC = [[(toward(JR, e, a), toward(JM, e, a)) for a in AZ] for e in EL]
band = np.exp(-((np.radians(np.maximum(Ev, 0)) - .3) / .3) ** 2) + .05
# Solid angle of each cell for irradiance on the ground.
de = np.gradient(np.radians(EL))[:, None]; da = np.gradient(np.radians(AZ))[None, :]
cosw = np.maximum(np.sin(np.radians(Ev)), 0) * np.cos(np.radians(Ev)) * de * da
cosw *= np.pi / cosw.sum()

# Altitudes (km above sea level) of the exported profiles.
PROFILE = FLOOR + 30 * (np.arange(COLS) / (COLS - 1)) ** 2


def dome(elevation):
    e = np.radians(elevation); s = np.array([np.cos(e), np.sin(e), 0])
    mu = D @ s
    base = np.zeros((ROWS, COLS, NL), np.float32); glow = np.zeros_like(base)
    for a in range(ROWS):
        cs = U[a] @ s; tr = T(Z[a], cs)
        ray = (WR[a] * tr).sum(1) * phase_r(mu[a])[:, None]
        m = (WM[a] * tr).sum(1)
        for b in range(COLS):
            r_, m_ = SRC[a][b]
            ms = (WR[a, b] * mlook(r_, Z[a, b], cs[b]) + WM[a, b] * mlook(m_, Z[a, b], cs[b])).sum(0)
            base[a, b] = ray[b] + ms + m[b] * broad(mu[a, b])
            glow[a, b] = m[b] * W3
        if hit[a].any():
            cg = NG[a] @ s
            g = T(np.full(COLS, FLOOR), cg) * np.maximum(cg, 0)[:, None] + 2 * np.pi * mlook(JISO, np.full(COLS, FLOOR), cg)
            base[a] += hit[a][:, None] * END[a] * g * ALB / np.pi
    return rgb(base), rgb(glow), mu


domes, rows, profiles = [], [], []
for el in LADDER:
    K, Gl, mu = dome(el)
    full = K + Gl * hg(mu, G3)[..., None]
    mean = ((K @ LUMA) * band).sum() / band.sum()
    irr = (full * cosw[..., None]).sum((0, 1))
    beam = rgb(transmit(EYE, np.radians(el)))
    # Colour of the narrow forward lobe, taken around the sun.
    near = (mu > np.cos(np.radians(12))) | ((A < 6) & (Ev < max(el, 0) + 8))
    tint = Gl[near].sum(0); tint = tint / max(tint @ LUMA, 1e-30)
    gy = Gl @ LUMA
    domes.append(np.concatenate([K, gy[..., None]], -1) / mean)
    rows.append([*beam, *irr, mean, *tint])
    mu_p = np.full(COLS, np.sin(np.radians(el)))
    profiles.append(np.stack([rgb(transmit(PROFILE, np.full(COLS, np.radians(el)))), rgb(mlook(JISO, PROFILE, mu_p))]))
    print(f"{el:6.1f} beam {np.round(beam, 4)} sky {irr @ LUMA:.2e} mean {mean:.2e}")

# Log-encoded bytes: luminance, then the two chroma ratios at finer steps,
# then the aureole. Each plane is delta coded along azimuth.
X = np.log2(np.maximum(np.array(domes), 2 ** -14))
Yl = np.log2(np.maximum(np.array(domes)[..., :3] @ LUMA, 2 ** -14))
RANGES = [(-8., 8.), (-4., 4.), (-4., 4.), (-12., 4.)]
planes = np.stack([Yl, X[..., 0] - Yl, X[..., 2] - Yl, X[..., 3]], 1)
q = np.stack([np.round(np.clip((planes[:, i] - lo) / (hi - lo), 0, 1) * 255) for i, (lo, hi) in enumerate(RANGES)], 1).astype(np.int32)
delta = np.diff(q, axis=-1, prepend=0) % 256
blob = base64.b64encode(delta.astype(np.uint8).tobytes()).decode()

# Profiles as log2 bytes over a fixed absolute range.
PLO, PHI = -30., 2.
pq = np.round((np.clip(np.log2(np.maximum(np.array(profiles), 1e-12)), PLO, PHI) - PLO) / (PHI - PLO) * 255).astype(np.uint8)
pblob = base64.b64encode(pq.tobytes()).decode()

# Finer table of the direct beam for clouds and other consumers: 48
# elevations from -8 to 90 degrees, dense near the horizon, over the same
# altitudes. Little-endian 16-bit log2 in steps of 1/2000 stop below +2;
# 0 means no light.
BEAM_N, BEAM_LOW, BEAM_STEP = 48, -8., 2000.
beam_e = BEAM_LOW + (90 - BEAM_LOW) * (np.arange(BEAM_N) / (BEAM_N - 1)) ** 2.5
bh, be = np.meshgrid(PROFILE, np.radians(beam_e))
bq = np.round(np.clip(65535 + BEAM_STEP * (np.log2(np.maximum(rgb(transmit(bh, be)), 1e-12)) - 2), 0, 65535)).astype("<u2")
bblob = base64.b64encode(bq.tobytes()).decode()

# Effective RGB extinction per km at the observer, for the analytic interface.
def eff(v): return [round(float(x), 6) for x in -np.log(np.exp(-v) @ TO_RGB / TO_RGB.sum(0))]
a, b, _ = density(np.array(EYE))

wrap = lambda s: "[\n" + "\n".join(f'  "{s[i:i + 160]}",' for i in range(0, len(s), 160)) + '\n].join("");'
sig = lambda v: json.dumps([float(f"{x:.4g}") for x in v])
out = pathlib.Path(__file__).resolve().parents[2] / "components/flagstaff/atmosphere-table.ts"
out.write_text(f"""// Generated by scripts/flagstaff/atmosphere_bake.py. Do not edit.
export const atmosphereLadder = {json.dumps(LADDER)};
export const atmosphereGrid = {{ columns: {COLS}, rows: {ROWS}, low: {LOW}, spread: 1.6, ranges: {json.dumps(RANGES)}, eye: {EYE}, ground: {FLOOR} }};
// Fitted Mie phase: g and weight of the broad, back and narrow lobes.
export const atmospherePhase = {sig([G1, 1 - W2 - W3, G2, W2, G3, W3])};
// Extinction per km at {EYE} km and scale heights in km.
export const atmosphereMedium = {{ rayleigh: {json.dumps(eff(RAY * a))}, rayleighHeight: {HR}, aerosol: {json.dumps(eff(MIE_X * b))}, aerosolHeight: {LAYER}, albedo: {SSA} }};
// Per elevation: direct beam rgb, sky irradiance rgb, mean sky radiance,
// and the colour of the narrow aerosol lobe.
export const atmosphereRows = [
{chr(10).join("  " + sig(r) + "," for r in rows)}
];
export const atmosphereProfile = {{ floor: {PLO}, span: {PHI - PLO}, top: 30 }};
export const atmosphereProfiles =
{wrap(pblob)}
// Direct beam over elevation (outer) and altitude (inner).
export const atmosphereBeam = {{ count: {BEAM_N}, low: {BEAM_LOW}, power: 2.5, step: {BEAM_STEP} }};
export const atmosphereBeams =
{wrap(bblob)}
export const atmosphereDomes =
{wrap(blob)}
""")
print("wrote", out, out.stat().st_size // 1024, "KiB")
