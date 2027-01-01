"""B5 greenhouse fitted to the lowered Quattro, with the scan's original mesh.

The windshield, roof, doors and backlight are regions of one continuous
surface. The glass cuts happen afterwards, so each cut gets identical
vertices on the painted and transparent sides of the weatherstrip.
"""

import numpy as np
from lines import belt, curve, ease, fair_screens, rounded
from scipy.sparse import eye
from scipy.sparse.linalg import spsolve


def _sails(p, adjacency):
    """Unfold each captured mirror and its reflection back into the sail.

    Harmonic extension of the length and elevation angle redistributes the
    captured mirror triangles before fitting the glass. Both coordinates
    have fixed values on the surrounding ring. The new mirrors are separate.
    """
    x, y, z = p.T
    radius = abs(y - 0.010)
    patch = (x > -0.854) & (x < -0.290) & (radius > 0.405) & (z > 0.668) & (z < 1.142)
    if not patch.any():
        return
    graph = adjacency[patch].astype(float)
    angle = np.arctan2(z - 0.50, radius)
    uv = np.column_stack((x, angle))
    uv[patch] = 0
    u, v = spsolve(eye(graph.shape[0], format="csr") - graph[:, patch], graph @ uv).T
    x[patch] = u
    # Start the fit at a nominal distance from the centre of each section.
    norm = np.hypot(radius[patch], z[patch] - 0.5)
    blend = ease(-0.854, -0.71, u) * ease(-0.29, -0.39, u)
    norm += (0.86 - norm) * ease(0.302, 0.410, v) * ease(1.12, 0.815, v) * blend
    y[patch] = 0.010 + np.sign(y[patch]) * norm * np.cos(v)
    z[patch] = 0.5 + norm * np.sin(v)


def _unfold(p, adjacency):
    """Remove the folded wiper ridges before fitting the cowl and sunroof."""
    x, y, z = p.T
    edge = x + 1.103 - 0.413 * y**2
    lip = (edge > -0.122) & (edge < 0.131) & (abs(y) < 0.710) & (z > 0.814)
    roof = (abs(x) < 0.064) & (abs(y) < 0.096) & (z > 1.31)
    patch = lip | roof
    graph = adjacency[patch].astype(float)
    pred = p[:, :2].copy()
    pred[patch] = 0
    p[patch, :2] = spsolve(eye(graph.shape[0], format="csr") - graph[:, patch], graph @ pred)


def fair(p, adjacency=None):
    """Refit the smooth envelope in vertical sections through the raw scan."""
    if adjacency is not None:
        _sails(p, adjacency)
        _unfold(p, adjacency)
    fair_screens(p)
    x, y, z = p.T
    selection = (z > 0.820) & (x > -1.12) & (x < 1.79)
    x, y, z = p[selection].astype(float).T
    # The centreline measured from the two window surrounds sits 10 mm
    # off the hub datum. Carry this offset into the transverse crown.
    r = abs(y - 0.010)
    # fmt: off
    stations = [-1.12, -0.92, -0.70, -0.47, -0.32, -0.20, -0.06, 0.18, 0.40,
                0.60, 0.80, 0.94, 1.10, 1.30, 1.50, 1.67, 1.79]
    height = curve(x, stations,
                   [0.920, 1.022, 1.131, 1.241, 1.305, 1.334, 1.347, 1.355, 1.357,
                    1.354, 1.340, 1.321, 1.277, 1.201, 1.117, 1.036, 0.978], True)
    crown = curve(x, [-1.12, -0.92, -0.68, -0.36, -0.15, 0.14, 0.42, 0.77, 1.10, 1.40, 1.79],
                  [0.29, 0.25, 0.15, 0.134, 0.098, 0.061, 0.066, 0.106, 0.180, 0.207, 0.317], True)
    quartic = curve(x, [-1.12, -0.65, -0.30, 0.18, 0.60, 1.15, 1.45, 1.79],
                    [0.02, 0.21, 0.24, 0.135, 0.202, 0.21, 0.18, 0.03], True)
    # fmt: on
    # Side glass is bowed in both dimensions. Keep one continuous section
    # through the divider between the moving rear light and fixed quarter.
    base = 0.768 - 0.038 * (x - 0.122) ** 2 - 0.040 * np.maximum(x - 0.84, 0) ** 2
    base += 0.013 * ease(1.23, 1.54, x)
    fillet = curve(
        x,
        [-1.12, -0.73, -0.36, 0.1, 0.75, 1.06, 1.30, 1.65, 1.79],
        [0.014, 0.026, 0.039, 0.046, 0.047, 0.052, 0.046, 0.024, 0.01],
        True,
    )
    # Project along rays in each cross section. A rounded maximum of the
    # two implicit surfaces gives the roof and posts a tangent transition.
    angle = np.arctan2(z - 0.50, r)
    u, v = np.cos(angle), np.sin(angle)
    dist = np.hypot(z - 0.5, r)
    for _ in range(5):
        a = dist * u
        b = 0.50 + dist * v
        top = b - height + crown * a**2 + quartic * a**4
        side = a - base + 0.442 * (b - 0.90) + 0.241 * (b - 0.90) ** 2
        t = np.clip(0.5 + 0.5 * (top - side) / fillet, 0, 1)
        delta = side + (top - side) * t + fillet * t * (1 - t)
        derivative = t * (v + u * (2 * crown * a + 4 * quartic * a**3))
        derivative += (1 - t) * (u + v * (0.442 + 0.482 * (b - 0.90)))
        dist -= delta / np.maximum(0.2, derivative)

    # Leave both deck interfaces in place and rejoin the pressed metal below
    # the beltline, including the narrow return just underneath each window.
    front = x + 1.103 - 0.413 * r**2
    back = 1.774 - x - 0.527 * r**2
    weight = ease(-0.027, 0.093, front) * ease(-0.024, 0.105, back)
    weight *= ease(belt(x) - 0.072, belt(x) - 0.005, z)
    p[selection, 1] = y + weight * (0.010 + np.sign(y - 0.010) * dist * u - y)
    p[selection, 2] = z + weight * (0.50 + dist * v - z)


def window_fields(x, y, z):
    """Signed distances for body openings, rubber, dividers and clear panes."""
    r = abs(y - 0.010)
    # fmt: off
    rail = curve(
        x,
        [-0.87, -0.70, -0.53, -0.36, -0.24, -0.13, 0, 0.22, 0.43,
         0.62, 0.76, 0.88, 1.0, 1.15, 1.34],
        [0.852, 0.98, 1.091, 1.192, 1.248, 1.285, 1.302, 1.310, 1.308,
         1.296, 1.278, 1.248, 1.19, 1.075, 0.897],
        True,
    )
    # fmt: on
    sill = belt(x)
    side = np.minimum(rounded(z - sill, rail - z, 0.015), x + 0.87)
    center = 0.207 + 0.175 * (z - 0.90)
    quarter = 1.045 - 0.44 * (z - 0.916)
    bars = np.minimum.reduce(
        [
            abs(x - center) - 0.040,
            abs(x - quarter) - 0.015,
            x + 0.652 - 0.61 * (z - 0.88),
        ]
    )
    opening = np.minimum(rounded(z - sill - 0.010, rail - z - 0.017, 0.014), bars)
    # Fit a single curved border in each screen. The wider lower channels
    # conceal wiper pivots and the parcel shelf under the ceramic frit.
    front_side = 0.691 - 0.408 * (z - 0.90)
    top = -0.345 + 0.285 * r**2 - x
    bottom = x + 1.093 - 0.43 * r**2
    front = rounded(np.minimum(top, bottom), front_side - r, 0.026)
    rear_width = 0.597 - 0.321 * (z - 0.961)
    rear = rounded(
        np.minimum(x - 1.056 + 0.383 * r**2, 1.779 - 0.523 * r**2 - x),
        rear_width - r,
        0.022,
    )
    sun = rounded(0.233 - abs(x - 0.089), 0.414 - r, 0.053)
    mask = np.maximum.reduce([side, front, rear, sun])
    pane = np.maximum.reduce([opening, front - 0.014, rear - 0.014, sun - 0.008])
    return mask, pane
