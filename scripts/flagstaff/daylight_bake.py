"""Bake the low-sun sky and light tables used by components/flagstaff/daylight.ts.

    uv run --with numpy python scripts/flagstaff/daylight_bake.py

Spectral single scattering (16 bands, 400-700 nm) through a spherical
atmosphere with Rayleigh, aerosol and ozone, plus Hillaire's (2020)
isotropic multiple-scattering term with ground bounce. Spectra are
integrated against the CIE 1931 observer and white balanced to sunlight
outside the atmosphere. The result is a compact table: one normalized
sky dome per solar elevation, stored as a few principal components of
log radiance, and the
matching direct beam and sky irradiance.
"""
import base64, json, pathlib
import numpy as np

GROUND, TOP, EYE = 6360., 6460., 2.0
# Clear Front Range air. Chosen by a grid search against sky samples from
# the reference drive; the error surface is flat, so mid-range values stand.
AEROSOL, ANGSTROM, OZONE, AEROSOL_HEIGHT, ALBEDO, ASYM = 6e-3, 1.0, 1.2, 1.2, .2, .7

lam = np.arange(400, 701, 20.)
def lobe(m, s1, s2):
    s = np.where(lam < m, s1, s2)
    return np.exp(-.5 * ((lam - m) / s) ** 2)
# Wyman, Sloan and Shirley multi-lobe fit of the CIE 1931 observer.
CMF = np.stack([1.056*lobe(599.8, 37.9, 31.0) + .362*lobe(442.0, 16.0, 26.7) - .065*lobe(501.1, 20.4, 26.2),
                .821*lobe(568.8, 46.9, 40.5) + .286*lobe(530.9, 16.3, 31.1),
                1.217*lobe(437.0, 11.8, 36.0) + .681*lobe(459.0, 26.0, 13.8)])
XYZ = np.array([[3.2406, -1.5372, -.4986], [-.9689, 1.8758, .0415], [.0557, -.2040, 1.0570]])
m = lam * 1e-9
SOLAR = 1 / (m**5 * (np.exp(1.4388e-2 / (m * 5800)) - 1))
TO_RGB = (CMF * (SOLAR / SOLAR.max())).T @ XYZ.T
TO_RGB /= TO_RGB.sum(0)
LUMA = np.array([.2126, .7152, .0722])

RAY = (550 / lam) ** 4 * 13.558e-3
MIE = AEROSOL * (550 / lam) ** ANGSTROM
MIE_X = MIE * 1.11
# Chappuis band, about 300 Dobson units.
OZ = np.interp(lam, [400, 450, 500, 550, 600, 650, 700], [0, .2, 1.2, 3.3, 5.1, 2.6, .9]) / 5.1 * 3.4e-3 * OZONE

def density(h):
    return np.exp(-h / 8.), np.exp(-h / AEROSOL_HEIGHT), np.maximum(0, 1 - np.abs(h - 25) / 15)

def transmittance(h, mu, n=48):
    r = GROUND + h
    edge = -np.sqrt(np.maximum(0, 1 - (GROUND / r) ** 2))
    L = -r * mu + np.sqrt(np.maximum(0, r*r*(mu*mu - 1) + TOP*TOP))
    t = (np.arange(n) + .5) / n
    tt, dt = L[..., None] * t**2, L[..., None] * (2 * t / n)
    z = np.sqrt(r[..., None]**2 + tt**2 + 2*r[..., None]*mu[..., None]*tt) - GROUND
    a, b, c = density(np.maximum(z, 0))
    od = (a*dt).sum(-1)[..., None]*RAY + (b*dt).sum(-1)[..., None]*MIE_X + (c*dt).sum(-1)[..., None]*OZ
    return np.where((mu < edge)[..., None], 0., np.exp(-od))

def bilinear(t, x, y):
    w, h = t.shape[1] - 1, t.shape[0] - 1
    i, j = np.minimum(x.astype(int), w-1), np.minimum(y.astype(int), h-1)
    fx, fy = (x - i)[..., None], (y - j)[..., None]
    return (t[j, i]*(1-fx) + t[j, i+1]*fx)*(1-fy) + (t[j+1, i]*(1-fx) + t[j+1, i+1]*fx)*fy

H, MU = np.meshgrid(60*(np.arange(48)/47)**2, -.3 + 1.3*(np.arange(160)/159)**2, indexing="ij")
TT = transmittance(H, MU)
def T(h, mu):
    return bilinear(TT, np.sqrt(np.clip((mu + .3)/1.3, 0, 1))*159, np.sqrt(np.clip(h/60, 0, 1))*47)

def march(origin, D, L, edges):
    t, w = (edges[1:] + edges[:-1]) / 2, np.diff(edges)
    P = D[..., None, :] * (L[..., None]*t)[..., None] + origin
    dt = (L[..., None]*w)[..., None]
    r = np.linalg.norm(P, axis=-1)
    z = np.maximum(r - GROUND, 0)
    a, b, c = density(z)
    sr, sm = a[..., None]*RAY, b[..., None]*MIE
    ext = np.maximum(sr + b[..., None]*MIE_X + c[..., None]*OZ, 1e-9)
    step = np.exp(-ext*dt)
    through = np.concatenate([np.ones_like(step[..., :1, :]), np.cumprod(step, -2)[..., :-1, :]], -2)
    return P, r, z, sr, sm, through*(1-step)/ext, through[..., -1, :]*step[..., -1, :]

def multiple():
    hs, ms = 40*(np.arange(16)/15)**2, -.2 + 1.2*(np.arange(32)/31)**1.5
    n = 64; k = np.arange(n) + .5
    zc = 1 - 2*k/n; ph = k*2.39996; rr = np.sqrt(1 - zc**2)
    D = np.stack([rr*np.cos(ph), zc, rr*np.sin(ph)], -1)
    out = np.zeros((16, 32, len(lam)))
    for j, h in enumerate(hs):
        r0 = GROUND + max(h, .05); o = np.array([0, r0, 0])
        disc = r0*r0*(zc*zc - 1) + GROUND*GROUND
        hit = (zc < 0) & (disc > 0)
        L = np.where(hit, -r0*zc - np.sqrt(np.maximum(disc, 0)), -r0*zc + np.sqrt(r0*r0*(zc*zc - 1) + TOP*TOP))
        P, r, z, sr, sm, w, end = march(o, D, L, np.linspace(0, 1, 17))
        sc = sr + sm
        f = (w*sc).sum(1).mean(0)
        N = (D*L[:, None] + o); N /= np.linalg.norm(N, axis=-1, keepdims=True)
        for i, mu in enumerate(ms):
            s = np.array([np.sqrt(1 - mu*mu), mu, 0])
            L2 = (w*sc*T(z, (P@s)/r)/(4*np.pi)).sum(1)
            cg = N@s
            L2 += hit[:, None]*end*T(np.zeros(n), cg)*np.maximum(cg, 0)[:, None]*ALBEDO/np.pi
            out[j, i] = L2.mean(0)/(1 - f)
    return out
MS = multiple()
def multi(h, mu):
    return bilinear(MS, (np.clip((mu + .2)/1.2, 0, 1))**(1/1.5)*31, np.sqrt(np.clip(h/40, 0, 1))*15)

def dirs(el, az):
    el, az = np.radians(el), np.radians(az)
    return np.stack([np.cos(el)*np.cos(az), np.sin(el), np.cos(el)*np.sin(az)], -1)

def sky(D, elevation):
    e = np.radians(elevation); s = np.array([np.cos(e), np.sin(e), 0])
    D = D.copy(); D[..., 1] = np.maximum(D[..., 1], .004); D /= np.linalg.norm(D, axis=-1, keepdims=True)
    r0 = GROUND + EYE; c = D[..., 1]
    L = np.minimum(-r0*c + np.sqrt(r0*r0*(c*c - 1) + TOP*TOP), 800)
    mu = D@s
    pr = (3/(16*np.pi)*(1 + mu*mu))[..., None, None]
    pm = ((1 - ASYM**2)/(4*np.pi*(1 + ASYM**2 - 2*ASYM*mu)**1.5))[..., None, None]
    P, r, z, sr, sm, w, _ = march(np.array([0, r0, 0]), D, L, np.linspace(0, 1, 41)**2)
    cs = (P@s)/r
    src = T(z, cs)*(sr*pr + sm*pm) + (sr + sm)*multi(z, cs)
    return np.maximum((w*src).sum(-2)@TO_RGB, 0)

# Same parameterization as sky-model.ts.
LADDER = [-6, -4, -2, -1, 0, 1, 2, 3, 4, 5.5, 7, 9, 12, 16, 22, 30]
N = 16
E, A = np.meshgrid((np.arange(N)/(N-1))**2*90, (np.arange(N)/(N-1))**1.5*180, indexing="ij")
band = np.exp(-((np.radians(E) - .3)/.3)**2) + .05
IE, IA = np.meshgrid(np.linspace(4.5, 85.5, 10), np.linspace(9, 171, 10), indexing="ij")
IW = np.sin(np.radians(IE))*np.cos(np.radians(IE))

domes, rows, clouds = [], [], []
for el in LADDER:
    K = sky(dirs(E, A), el)
    mean = ((K@LUMA)*band).sum()/band.sum()
    domes.append(K/mean)
    beam = np.maximum(transmittance(np.array(EYE), np.array(np.sin(np.radians(el))))@TO_RGB, 0)
    irr = (sky(dirs(IE, IA), el)*IW[..., None]).sum((0, 1))/IW.sum()*np.pi
    rows.append([round(float(v), 5) for v in [*beam, *irr, mean]])
    mu = np.array(np.sin(np.radians(el)))
    aloft = [np.maximum(transmittance(np.array(h), mu)@TO_RGB, 0) for h in (4.5, 11.)]
    clouds.append([round(float(v), 4) for v in np.concatenate(aloft)])

# A compact basis: each dome is a mean plus K principal components of the
# log radiance, mixed by per-elevation weights.
X = np.log2(np.maximum(np.array(domes), 2**-8)).reshape(len(LADDER), -1)
centre = X.mean(0)
U, S, V = np.linalg.svd(X - centre, full_matrices=False)
K = 6
basis = V[:K]*S[:K, None]/np.sqrt(len(LADDER))
weights = U[:, :K]*np.sqrt(len(LADDER))
err = np.abs(centre + weights@basis - X)
print(f"basis of {K}: mean error {err.mean():.3f} stops, 99th pct {np.percentile(err, 99):.3f}")
stack = np.vstack([centre, basis])
scale = np.abs(stack).max(1)
q = np.round(stack/scale[:, None]*127).astype(np.int8)
blob = base64.b64encode(q.tobytes()).decode()
lines = "\n".join(f'  "{blob[i:i+120]}" +' for i in range(0, len(blob), 120))[:-2] + ";"
fmt = lambda v: json.dumps([round(float(x), 4) for x in v])
out = pathlib.Path(__file__).resolve().parents[2]/"components/flagstaff/daylight-table.ts"
out.write_text(f"""// Generated by scripts/flagstaff/daylight_bake.py. Do not edit.
export const daylightLadder = {json.dumps(LADDER)};
// Per elevation: direct beam rgb, sky irradiance rgb, mean sky radiance.
export const daylightRows = [
{chr(10).join("  " + json.dumps(r) + "," for r in rows)}
];
// Sunlight reaching cumulus (4.5 km) and cirrus (11 km) above sea level.
export const daylightAloft = [
{chr(10).join("  " + json.dumps(r) + "," for r in clouds)}
];
// {N}x{N} domes of log2 radiance normalized to a mean of 1, as a centre
// plus {K} principal components stored in signed bytes.
export const daylightScale = {fmt(scale)};
export const daylightWeights = [
{chr(10).join("  " + fmt(w) + "," for w in weights)}
];
export const daylightBasis =
{lines}
""")
for el, r in zip(LADDER, rows): print(el, r)
