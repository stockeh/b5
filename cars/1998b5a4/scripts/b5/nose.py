"""Fair the Quattro's retained triangles in local front-panel coordinates."""

import numpy as np
from scipy.interpolate import BSpline, PchipInterpolator
from scipy.sparse import csr_matrix
from scipy.sparse.linalg import spsolve


def _join(a, b, radius):
    # Positive inside, preserving the signed distance on the straight runs.
    u, v = radius - a, radius - b
    return radius - np.hypot(np.maximum(u, 0), np.maximum(v, 0)) - np.minimum(np.maximum(u, v), 0)


def lens(x, y, z):
    """Headlight and indicator seal. Keep in sync with app/b5/lenses.ts."""
    # Along the curved lens, the corner lamp continues nearly parallel to X.
    # Account for the scan's small lateral offset at the front of the car.
    u = 0.78 * (abs(y) - 0.375) + 0.64 * (x + 2.117) - 0.016 * np.sign(y)
    low = z - 0.572
    high = 0.698 - 0.008 * u - z
    inner = 0.93 * (u + 0.006 - 0.392 * low)
    outer = 0.474 - u
    # The top of the corner lamp sweeps back in a broad arc. Its base and
    # the two ends beside the grille have much tighter radii.
    top = np.minimum(_join(inner, high, 0.022), _join(outer, 1.24 * high, 0.139))
    bottom = _join(np.minimum(inner, outer), low, 0.009)
    return np.minimum(np.minimum(top, bottom), np.minimum(-1.71 - x, abs(y) - 0.29))


def _ease(a, b, value):
    t = np.clip((value - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _basis(values, step):
    knots = np.arange(values.min() - 3.5 * step, values.max() + 4.5 * step, step)
    return BSpline.design_matrix(values, knots, 3)


def _offset(u, v, h, du, dv):
    """Robust bicubic fit in a panel's tangent plane, in metres."""
    a, b = _basis(u, du), _basis(v, dv)
    # Cubic splines have just 4 x 4 non-zero terms per observation.
    row = np.arange(0, 16 * (len(h) + 1), 16)
    col = a.indices.reshape(-1, 4, 1) * b.shape[1] + b.indices.reshape(-1, 1, 4)
    weight = a.data.reshape(-1, 4, 1) * b.data.reshape(-1, 1, 4)
    design = csr_matrix(
        (weight.ravel(), col.ravel(), row),
        shape=(len(h), a.shape[1] * b.shape[1]),
    )
    # Reject the small pits on reflective surfaces. The ridge term conditions
    # under-sampled controls at the perimeter, where the correction fades out.
    confidence = np.ones_like(h)
    for _ in range(3):
        system = design.T.multiply(confidence)
        lhs = (system @ design).tocsc()
        lhs.setdiag(lhs.diagonal() + 1e-6)
        delta = design @ spsolve(lhs, system @ h) - h
        confidence = 1 / (1 + (delta / 0.006) ** 2)
    return np.clip(delta, -0.023, 0.023)


def fair(p, adjacency=None):
    """Fair the existing scan in place. Retain its UVs, topology and arch lips."""
    mask = (p[:, 0] < -0.81) & (abs(p[:, 1]) > 0.20)
    # The capture folds back onto itself inside the lamp pockets. First
    # relax those triangles on the original edge graph. Keep the arch and
    # crease above each light outside this relaxation band.
    if adjacency is not None:
        q = p[mask]
        x, y, z = q.T
        blend = _ease(-1.608, -1.80, x) * _ease(0.26, 0.38, abs(y))
        blend *= _ease(0.242, 0.31, z) * _ease(0.82, 0.704, z)
        blend *= 0.28 + 0.72 * _ease(0.45, 0.58, z)
        blend *= _ease(0.368, 0.43, np.hypot(x + 1.35, np.maximum(0, z - 0.315)))
        a = adjacency[mask][:, mask]
        a = a.multiply(1 / np.maximum(a.sum(1), 1e-8)).tocsr()
        for _ in range(122):
            q += 0.53 * (a @ q - q) * blend[:, None]
        p[mask] = q
    nose = p[mask]
    x, y, z = nose.T
    s = np.sign(y)
    r = abs(y)
    arch = np.hypot((x + 1.35) / 0.362, np.maximum(0, z - 0.315) / 0.351)
    keep = _ease(1.071, 1.254, arch)

    # Oblique coordinates let a single patch run from both headlights right
    # round the bumper corners. Mirror about the centreline of the aligned car.
    q = (x < -1.55) & (z < 0.787)
    a, b = x[q] + 2.117, r[q] - 0.375 - 0.010 * s[q]
    u = 0.78 * b + 0.64 * a
    h = 0.78 * a - 0.64 * b
    blend = _ease(0.277, 0.331, z[q]) * _ease(0.753, 0.685, z[q])
    blend *= _ease(-1.626, -1.81, x[q]) * _ease(0.308, 0.423, r[q])
    delta = _offset(u, z[q], h, 0.079, 0.027) * blend * keep[q] / (0.78**2 + 0.64**2)
    x[q] += 0.78 * delta
    y[q] -= s[q] * 0.64 * delta

    # Roll across the stampings to the fender wall. Preserve the twin bonnet
    # creases and blend into the fixed cowl, mirror mount and rolled wheel lip.
    q = (x > -2.11) & (z > 0.54) & (z < 0.98)
    a, b = abs(y[q]) - 0.011 * s[q], z[q]
    u = 0.8 * a - 0.6 * b
    h = 0.6 * a + 0.8 * b
    fold = 0.38 + 0.16 * (x[q] + 2)
    blend = _ease(-2.035, -1.866, x[q]) * _ease(-0.866, -0.982, x[q])
    blend *= _ease(0.61, 0.703, b) * _ease(0.943, 0.879, b)
    blend *= _ease(fold + 0.018, fold + 0.104, a)
    delta = _offset(x[q], u, h, 0.107, 0.056) * blend * keep[q]
    y[q] += s[q] * 0.6 * delta
    z[q] += 0.8 * delta
    p[mask] = nose
    if adjacency is not None:
        _valance(p, adjacency)


def _valance(p, adjacency):
    """Unfold the small return in the raw lower rim before trim() turns it in."""
    select = (p[:, 0] < -1.61) & (p[:, 2] < 0.54) & (abs(p[:, 1]) > 0.44)
    graph = adjacency[select][:, select].copy()
    # An open edge belongs to one triangle and has one shared neighbour.
    topology = graph.copy()
    topology.data[:] = 1
    shared = topology.multiply(topology @ topology).tocoo()
    boundary = np.unique(shared.row[shared.data == 1])
    pts = p[select]
    x, y, z = pts.T
    corners = (x < -1.66) & (abs(y) > 0.52) & (z < 0.395)
    rim = boundary[corners[boundary]]
    # Scan gaps leave a few triangles doubled back near the tyre. Relax
    # positions on the rim first, then carry that motion into the panels.
    chains = topology[rim][:, rim]
    chains = chains.multiply(1 / np.maximum(1, chains.sum(1))).tocsr()
    edge = pts[rim].copy()
    w = _ease(-2.05, -1.91, x[rim]) * _ease(0.37, 0.294, z[rim])
    for _ in range(12):
        edge += 0.47 * w[:, None] * (chains @ edge - edge)
    on_rail = edge[:, 0] < -1.743
    # Blend the last point of the bottom edge into the wheel opening.
    base = on_rail.astype(float)
    for _ in range(40):
        base = np.maximum(base, chains @ base)
    edge[:, 2] += base * _ease(-2.05, -1.91, x[rim]) * (0.242 - edge[:, 2])
    delta = np.zeros_like(pts)
    for _ in range(76):
        delta[rim] = edge - pts[rim]
        delta = graph @ delta
    delta[rim] = edge - pts[rim]
    pts += delta
    # The lower rail rolls out gently into the straight edge of the arch.
    curve = PchipInterpolator(
        [-2.066, -2.025, -1.975, -1.90, -1.80, -1.747, -1.713, -1.65],
        [0.636, 0.691, 0.736, 0.782, 0.815, 0.838, 0.858, 0.858],
    )
    flank = _ease(-2.057, -1.934, x) * _ease(-1.664, -1.712, x)
    taper = _ease(-1.713, -1.856, x)
    width = curve(np.clip(x, -2.066, -1.65)) + taper * (
        0.009 * np.sign(y) + 0.027 * _ease(0.242, 0.412, z)
    )
    y += flank * _ease(0.454, 0.336, z) * (np.sign(y) * width - y)
    p[select] = pts


def fair_normals(p, n):
    """Use median tangent stations to remove glints from folded apron faces."""
    mask = (p[:, 0] < -1.63) & (p[:, 2] < 0.563) & (abs(p[:, 1]) > 0.264)
    x, y, z = p[mask].T
    u = 0.78 * (abs(y) - 0.375) + 0.64 * (x + 2.117)
    yaw = PchipInterpolator(
        [-0.13, 0, 0.10, 0.19, 0.25, 0.31, 0.375, 0.49, 0.57, 0.65, 0.74],
        [0.156, 0.256, 0.342, 0.43, 0.554, 0.793, 1.023, 1.25, 1.347, 1.396, 1.506],
    )(np.clip(u, -0.13, 0.74))
    tilt = PchipInterpolator(
        [0.236, 0.278, 0.337, 0.395, 0.444, 0.487, 0.53, 0.563],
        [-0.605, -0.477, -0.346, -0.232, 0, 0.296, 0.591, 0.555],
    )(np.clip(z, 0.236, 0.563))
    tilt *= 1 - 0.79 * _ease(0.185, 0.623, u)
    radius = np.sqrt(1 - tilt**2)
    target = np.stack([-radius * np.cos(yaw), np.sign(y) * radius * np.sin(yaw), tilt], axis=1)
    blend = _ease(-1.63, -1.707, x) * _ease(0.264, 0.413, abs(y)) * _ease(0.563, 0.449, z)
    fitted = n[mask] + blend[:, None] * (target - n[mask])
    n[mask] = fitted / np.maximum(np.linalg.norm(fitted, axis=1, keepdims=True), 1e-8)


def arch_returns(p, adjacency, ids, edges, isarch):
    """Unfold the two front splash guards in a chart following the arch.
    The edge of the scan doubles back where the wheels have been removed.
    First space the edge points along the sill, then the radiused opening.
    """
    from scipy.sparse import eye

    q = p[ids]
    x, y, z = q.T
    sign = np.sign(x + 1.35)
    sill = np.where(sign < 0, 0.242, 0.253)
    zone = (abs(y) > 0.686) & (abs(abs(x + 1.35) - 0.362) < 0.14) & (z < 0.55)
    # A 1D coordinate continues around the transition from valance to lip.
    t = np.where(isarch, z - sill, np.minimum(0.0, 0.362 - abs(x + 1.35)))
    links = csr_matrix((np.ones(len(edges)), edges.T), shape=(len(x),) * 2)
    links = links + links.T
    links = links.multiply(1 / np.maximum(1, links.sum(1))).tocsr()
    smooth = _ease(0.55, 0.47, z) * _ease(0.14, 0.112, abs(abs(x + 1.35) - 0.362)) * zone
    for _ in range(24):
        t += 0.56 * smooth * (links @ t - t)
    z[zone] = (sill + np.maximum(t, 0))[zone]
    isarch[zone] = t[zone] >= 0

    def reach(h):
        return 0.362 * np.sqrt(np.maximum(0.01, 1 - (np.maximum(0, h - 0.315) / 0.351) ** 2))

    x[zone] = (-1.35 + sign * (reach(z) - np.minimum(t, 0)))[zone]
    blend = _ease(-0.11, -0.005, t) * zone
    y += blend * (np.sign(y) * 0.858 - y)
    p[ids] = q
    x, y, z = p.T
    s = np.sign(x + 1.35)
    radius = abs(x + 1.35) - reach(z)
    band = (abs(y) > 0.678) & (abs(radius) < 0.130) & (z < 0.549) & (x < -0.831)
    band[ids] = False
    local = adjacency[band].astype(float)
    chart = np.column_stack((radius, abs(y), z))
    chart[band] = 0
    r, width, h = spsolve(eye(local.shape[0], format="csr") - local[:, band], local @ chart).T
    x[band] = -1.35 + s[band] * (reach(h) + np.maximum(r, 0.0002))
    y[band] = np.sign(y[band]) * width
    z[band] = h
    return q
