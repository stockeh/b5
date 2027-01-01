"""Rear sections of the lowered scan, Euro plate recess and applied trim."""

import numpy as np
from lines import curve, ease, rounded
from scipy.interpolate import RectBivariateSpline

# Paired horizontal rays from x=1.47, in mm, with outliers at the lamps and
# fender reflections faired between adjacent sections. A radial fit allows the
# scan to turn continuously from the rear face onto the sides of the quarter.
ANGLES = [0, 10, 20, 30, 35, 40, 44, 48, 52, 56, 60, 67, 75, 84, 95, 103]
# fmt: off
SECTIONS = [
    # height, then distance from the centre at each azimuth
    [280, 709, 717, 742, 785, 814, 849, 873, 882, 875, 860, 844, 822, 816, 835, 849, 863],
    [320, 734, 743, 767, 810, 839, 873, 894, 904, 896, 878, 861, 838, 827, 837, 850, 865],
    [370, 761, 769, 794, 839, 868, 901, 920, 926, 914, 895, 876, 850, 836, 842, 851, 870],
    [430, 779, 787, 813, 859, 891, 922, 941, 945, 931, 909, 889, 861, 842, 847, 852, 872],
    [480, 772, 780, 805, 852, 882, 916, 937, 943, 933, 912, 891, 862, 841, 850, 853, 872],
    [515, 750, 759, 784, 834, 864, 895, 916, 927, 926, 908, 888, 859, 837, 851, 852, 871],
    [543, 720, 728, 753, 798, 828, 864, 890, 905, 911, 899, 878, 851, 832, 848, 850, 870],
    [567, 710, 718, 743, 784, 812, 842, 866, 887, 895, 888, 873, 843, 823, 833, 846, 870],
    [608, 705, 713, 738, 782, 810, 841, 865, 886, 895, 888, 873, 841, 821, 820, 834, 868],
    [681, 699, 707, 732, 775, 805, 837, 863, 885, 894, 884, 865, 836, 815, 804, 822, 850],
    [740, 692, 700, 726, 769, 798, 830, 856, 879, 885, 877, 855, 826, 805, 791, 808, 836],
    [818, 675, 684, 710, 755, 784, 815, 839, 852, 856, 849, 827, 795, 775, 764, 771, 803],
    [868, 661, 670, 696, 746, 781, 815, 840, 852, 846, 823, 800, 766, 750, 739, 752, 782],
    [900, 650, 659, 689, 749, 785, 822, 849, 853, 834, 805, 783, 747, 722, 702, 724, 755],
    [930, 644, 653, 686, 745, 782, 822, 852, 843, 808, 775, 743, 700, 675, 657, 682, 711],
]
# fmt: on


def face(r, z):
    """The upper crease is almost vertical beneath the lip. The lower pressing
    angles out towards the bumper underneath the badges."""
    x = curve(
        z,
        [
            0.54,
            0.564,
            0.60,
            0.64,
            0.69,
            0.747,
            0.792,
            0.816,
            0.835,
            0.875,
            0.903,
            0.919,
            0.929,
            0.935,
        ],
        [
            2.193,
            2.180,
            2.176,
            2.173,
            2.168,
            2.160,
            2.151,
            2.146,
            2.139,
            2.133,
            2.126,
            2.119,
            2.114,
            2.103,
        ],
    )
    # Follow the existing badge seats, then straighten to the spoiler.
    sweep = curve(
        z,
        [0.76, 0.795, 0.816, 0.835, 0.875, 0.903, 0.919, 0.929, 0.936],
        [0.179, 0.177, 0.165, 0.147, 0.122, 0.089, 0.060, 0.041, 0.017],
    )
    x -= r * r * sweep + 0.065 * r**6
    # Press a narrow radiused plate well and retain the height of the handle.
    distance = rounded(0.316 + 0.040 * (z - 0.675) - r, np.minimum(z - 0.596, 0.798 - z), 0.031)
    return x - 0.052 * ease(0, 0.024, distance)


def _unfold(p, f):
    """Unfold the self-overlap left by a reflection on the flat rear deck.

    Hold the surrounding loop fixed. A harmonic map of the original patch
    preserves the scan's topology, UV corners and the tangent of the lid.
    """
    x, y, z = p.T
    patch = ((x - 2.01) / 0.065) ** 2 + ((y + 0.152) / 0.098) ** 2 < 1
    patch &= abs(z - 0.936 - 0.058 * (2.103 - x)) < 0.001
    # Near the spoiler ends the scan doubles back under the lip. A diagonal
    # parameter (x-z) spans the horizontal and vertical faces continuously.
    corner = (
        (abs((x - z - 1.174) / 0.042) ** 3 + abs((abs(y) - 0.536) / 0.085) ** 3 < 1)
        & (x > 2.02)
        & (z > 0.85)
    )
    _harmonic(p, f, patch | corner)
    # Feather the return over its fixed boundary to keep a continuous tangent.
    corner = (x > 2.02) & (z > 0.85) & (_roll_weight(x - z, abs(y)) > 0)
    t, r = x[corner] - z[corner], abs(y[corner])
    dist = (_ROLL.ev(t, r) - x[corner]) * _roll_weight(t, r)
    x[corner] += dist
    z[corner] += dist
    # Return the seam to the same vertical section on both sides of the
    # remapped area. The original sampling is sparse beneath the corner.
    sel = (x > 2.04) & (z > 0.79) & (z < 0.919) & (abs(abs(y) - 0.555) < 0.048)
    r, b = abs(y[sel]), z[sel]
    w = ease(0.79, 0.826, b) * ease(0.919, 0.898, b) * ease(0.048, 0.017, abs(r - 0.555))
    target = curve(
        b,
        [0.79, 0.818, 0.835, 0.875, 0.903, 0.92],
        [2.096, 2.0917, 2.0912, 2.0933, 2.096, 2.098],
    )
    target += face(r, b) - face(0.562, b)
    x[sel] += w * (target - x[sel])


# Sections through the tips of the boot lid at 45 degrees. Each row gives
# X in mm at the lateral distances below, using the paired scan profiles.
# fmt: off
_ROLL = RectBivariateSpline(
    [1.130,1.140,1.150,1.155,1.160,1.165,1.170,1.175,1.180,1.190,1.200,1.210,1.230],
    [.35,.42,.50,.54,.56,.58,.60,.62,.64],
    np.array([
        [2068,2068,2068,2068,2068,2068,2066,2056,2031],
        [2077,2077,2077,2077,2077,2076,2074,2064,2034],
        [2087,2087,2087,2087,2087,2086,2083,2069,2036],
        [2092,2092,2092,2092,2092,2090,2086,2070,2038],
        [2096,2096,2096,2096,2095,2093,2086,2070,2038],
        [2101,2101,2100,2099,2098,2095,2086,2070,2038],
        [2105,2104,2103,2101,2099,2096,2086,2069,2038],
        [2107,2106,2104,2101,2099,2095,2086,2067,2038],
        [2110,2107,2104,2101,2098,2094,2084,2064,2038],
        [2112,2109,2104,2099,2096,2092,2080,2060,2036],
        [2113,2110,2103,2098,2095,2091,2077,2057,2035],
        [2114,2110,2102,2097,2093,2089,2075,2057,2035],
        [2116,2110,2101,2096,2091,2085,2072,2058,2037],
    ])/1000,
)
# fmt: on


def _roll_weight(t, r):
    return ease(0.042, 0.029, abs(t - 1.174)) * ease(0.098, 0.065, abs(r - 0.536))


def _harmonic(p, f, patch):
    from scipy.sparse import csr_matrix, diags
    from scipy.sparse.linalg import spsolve

    indices, local = np.unique(f[patch[f].any(1)], return_inverse=True)
    moving = patch[indices]
    if not moving.any():
        return
    src = local.ravel()
    dst = np.roll(local.reshape(-1, 3), -1, axis=1).ravel()
    neighbors = csr_matrix((np.ones(len(src)), (src, dst)), shape=(len(indices),) * 2)
    system = diags(np.bincount(src), dtype=float) - neighbors
    fixed = p[indices[~moving]]
    p[indices[moving]] = spsolve(system[moving][:, moving], -system[moving][:, ~moving] @ fixed)


def fair(p, f=None):
    """Move existing vertices only, keeping all per-corner UVs and the arch cuts."""
    selected = (p[:, 0] > 1.13) & (p[:, 2] < 1.0)
    q = p[selected].astype(float)
    x, y, z = q.T
    r = abs(y)
    radius = np.hypot(x - 1.47, r)
    angle = np.rad2deg(np.arctan2(r, x - 1.47))
    sections = np.asarray(SECTIONS) / 1000
    fit = RectBivariateSpline(sections[:, 0], ANGLES, sections[:, 1:])
    u = fit.ev(z, angle)
    # The painted apron has a narrow shoulder just above the lower return.
    u += 0.004 * ease(0.365, 0.414, z) * ease(0.474, 0.414, z) * ease(89, 65, angle)
    toward_side = ease(1.16, 1.41, x) * ease(103, 93, angle)
    wheel = np.hypot(x - 1.26, np.maximum(0, z - 0.315))
    toward_side *= ease(0.402, 0.515, wheel)
    weight = toward_side * ease(0.949, 0.91, z) * ease(0.086, 0.024, abs(u - radius))
    # Press the central face in X only, leaving the license mounting coordinates
    # and the width of the shut line fixed. The bumper uses the full radial fit.
    center = ease(0.52, 0.567, z) * ease(0.656, 0.567, r)
    radial = (
        (0.87 + 0.08 * ease(0.51, 0.568, z))
        * (u - radius)
        * weight
        * (1 - center)
        / np.maximum(radius, 0.01)
    )
    x += radial * (x - 1.47)
    y += radial * y
    # Keep the flat top welded to the upper edge as the face rolls over.
    weight = center * ease(0.937, 0.925, z) * ease(1.985, 2.067, x)
    x += 0.96 * weight * (face(abs(y), z) - x)
    # Straight crown alongside the lid joint, feathered into the glass seal.
    w = ease(0.918, 0.949, z) * ease(0.42, 0.54, r) * ease(0.65, 0.589, r)
    w *= ease(0, 0.057, x - 1.774 + 0.527 * r * r) * ease(1.0, 0.98, z)
    z += w * (0.936 + 0.058 * (2.103 - x) - z)
    p[selected] = q
    if f is not None:
        _unfold(p, f)


def normals(p, n):
    """Evaluate the loft and lid tangents before interpolation to the web mesh.

    The dense scan has uneven sample spacing across the bumper. Smoothing
    normals by adjacency alone would make the highlights follow that spacing.
    """
    selected = (p[:, 0] > 1.22) & (p[:, 2] < 0.967)
    x, y, z = p[selected].astype(float).T
    r = abs(y)
    radius = np.hypot(x - 1.47, r)
    theta = np.arctan2(r, x - 1.47)
    angle = np.rad2deg(theta)
    c, s = np.cos(theta), np.sin(theta)

    def unit(a):
        return a / np.maximum(1.0e-8, np.linalg.norm(a, axis=1, keepdims=True))

    # Implicit surface F = radial distance - section(height, angle).
    # Mirror the first few stations to enforce zero slope on the centreline.
    table = np.asarray(SECTIONS) / 1000
    fit = RectBivariateSpline(
        table[:, 0],
        np.radians([-30, -20, -10, *ANGLES]),
        np.column_stack((table[:, 4:1:-1], table[:, 1:])),
    )
    u = fit.ev(z, theta)
    slope = fit.ev(z, theta, dy=1) / np.maximum(0.1, u)
    up = -fit.ev(z, theta, dx=1)
    shoulder = ease(0.303, 0.355, z) * ease(0.486, 0.442, z) * ease(89, 65, angle)
    up += shoulder * (-0.43 + 0.47 * ease(0.404, 0.427, z) - up)
    radial = unit(np.column_stack((c + s * slope, np.sign(y) * (s - c * slope), up)))
    wheel = np.hypot(x - 1.26, np.maximum(0, z - 0.315))
    weight = ease(1.22, 1.48, x) * ease(103, 93, angle) * ease(0.39, 0.485, wheel)
    weight *= ease(0.057, 0.015, abs(u - radius)) * ease(0.93, 0.88, z)
    weight *= ease(0.275, 0.322, z)
    # The harmonic repair below the left lamp has no measured normals.
    # Continue the measured radial field to the lower edge there.
    apron = ease(0.153, 0.105, abs(y + 0.405)) * ease(0.36, 0.315, z) * ease(2.05, 2.1, x)
    weight = np.maximum(weight, apron)
    field = n[selected].astype(float)
    field += weight[:, None] * (radial - field)

    # Sample the pressed recess either side of the local normal. The soft
    # return on the upper crease runs into the lip over the final 17 mm.
    h = 0.004
    dxdy = (face(abs(y + h), z) - face(abs(y - h), z)) / (2 * h)
    dxdz = (face(r, z + h) - face(r, z - h)) / (2 * h)
    panel = unit(np.column_stack((np.ones_like(x), -dxdy, -dxdz)))
    top = np.array([0.058, 0.0, 1.0])
    roll = ease(0.916, 0.936, z) * ease(2.131, 2.097, x)
    panel += roll[:, None] * (top - panel)
    w = ease(0.53, 0.567, z) * ease(0.656, 0.555, r) * ease(1.967, 2.056, x)
    field += w[:, None] * (panel - field)
    wt = ease(0.925, 0.936, z) * ease(0.665, 0.542, r) * ease(2.120, 2.101, x)
    wt *= ease(0.0, 0.06, x - 1.774 + 0.527 * r * r) * ease(0.967, 0.949, z)
    field += wt[:, None] * (top - field)
    t = x - z
    mask = (x > 2.02) & (z > 0.85) & (_roll_weight(t, r) > 0)
    a, b = t[mask], r[mask]
    slope = _ROLL.ev(a, b, dx=1)
    lateral = _ROLL.ev(a, b, dy=1)
    corner = unit(np.column_stack((1 - slope, -np.sign(y[mask]) * lateral, slope)))
    field[mask] += _roll_weight(a, b)[:, None] * (corner - field[mask])
    n[selected] = unit(field)


def _emblem(tree):
    from parts import chrome, group, mat, mesh

    # Audi's four circles share the same diameter. Sweep a shallow polished
    # rounded section around each with alternating over/under crossover relief.
    parent = group("Decklid four rings")
    under = mat("Emblem backing", "#323335", 0.49, 0.35)
    radius, pitch, height = 0.0265, 0.0409, 0.871
    a = np.arange(104) * 2 * np.pi / 104
    y = np.concatenate([(i - 1.5) * pitch + radius * np.cos(a) for i in range(4)])
    z = np.tile(height + radius * np.sin(a), 4)
    # Fit a common smooth mounting surface over just the badge footprint.
    samples = [tree.ray_cast((2.35, float(b), float(c)), (-1, 0, 0))[0].x for b, c in zip(y, z)]
    coords = np.column_stack((np.ones(len(y)), y * y, z - height, (z - height) ** 2))
    skin = (coords @ np.linalg.lstsq(coords, samples, rcond=None)[0]).reshape(4, -1)
    for i in range(4):
        cy = (i - 1.5) * pitch
        for backing in (True, False):
            if backing:
                # Seat the dark carrier in the metal at each crossing.
                section = [
                    (-0.0028, -0.001),
                    (0.0028, -0.001),
                    (0.0028, 0.002),
                    (-0.0028, 0.002),
                ]
            else:
                section = [
                    (-0.0029, -0.0017),
                    (0.0029, -0.0017),
                    (0.0031, 0.0001),
                    (0.0028, 0.0012),
                    (0.0019, 0.0018),
                    (0.0006, 0.0022),
                    (-0.0007, 0.0022),
                    (-0.002, 0.0017),
                    (-0.0028, 0.001),
                    (-0.0031, 0),
                ]
            vs, fs = [], []
            m = len(section)
            for j, t in enumerate(a):
                base = skin[i, j]
                if not backing:
                    base += 0.00365 + 0.0017 * np.sin(2 * t)
                for k, (delta, h) in enumerate(section):
                    delta *= 1.15
                    vs.append(
                        (
                            base + h,
                            cy + (radius + delta) * np.cos(t),
                            height + (radius + delta) * np.sin(t),
                        )
                    )
                    u = j * m
                    v = (j + 1) % len(a) * m
                    next_k = (k + 1) % m
                    fs.append((u + k, v + k, v + next_k, u + next_k))
            mesh(
                "Ring foot" if backing else "Chrome deck ring",
                vs,
                fs,
                under if backing else chrome,
                parent,
            )


def _reverse(tree, side):
    from parts import group, mat, mesh

    group_obj = group("Reversing lens " + ("left" if side < 0 else "right"))
    silver = mat("Reverse prisms", "#bcb9bc", 0.82, 0.13)
    edge = mat("Reverse border", "#48252a", 0.36, 0.32)
    clear = mat("Reverse glass", "#9e9d9f", 0.18, 0.18, 0.19)

    # The outer edge follows the bend past the boot shut line.
    def point(u, v, depth):
        z = 0.679 + 0.039 * v
        inner = 0.505 + 0.257 * (z - 0.585)
        r = inner + u * (0.709 - 0.17 * (z - 0.68) - inner)
        hit = tree.ray_cast((2.35, side * r, z), (-1, 0, 0))[0]
        return (hit.x + depth, side * r, z)

    for label, material, depth, n, w in [
        ("Foil", edge, 0.0014, 52, 8),
        ("Flutes", silver, 0.0024, 48, 10),
        ("Cover", clear, 0.0049, 52, 8),
    ]:
        vs, fs = [], []
        for j, v in enumerate(np.linspace(0, 1, w + 1)):
            for i, u in enumerate(np.linspace(0, 1, n + 1)):
                if material == silver:
                    q = point(
                        0.009 + 0.982 * u,
                        0.04 + 0.92 * v,
                        depth
                        + (0.00046 + 0.00042 * v) * (i % 2)
                        + 0.00110 * (j % 2)
                        + 0.00034 * np.sin(7 * u),
                    )
                else:
                    q = point(u, v, depth)
                vs.append(q)
                if i and j:
                    k = len(vs) - 1
                    face = (k - n - 2, k - n - 1, k, k - 1)
                    fs.append(face if side > 0 else face[::-1])
        mesh("Reverse " + label, vs, fs, material, group_obj, smooth=material != silver)


def _pressings(tree):
    from body import sheet
    from parts import box, chrome, mat, paint, tube

    # A folded upper lip separates the badge panel from the plate surround.
    # Conform both returns to the actual local depth of the stamping.
    crease = mat("Deck fold", "#8c847a", 0.24, 0.44)
    for finish, section in [
        (crease, [(-0.0027, -0.0004), (-0.0014, 0.0016), (0, 0.0018)]),
        (paint, [(0, 0.0018), (0.0012, 0.0014), (0.0036, -0.0005)]),
    ]:
        rows = []
        for y in np.linspace(-0.554, 0.554, 154):
            row = []
            for h, depth in section:
                z = 0.816 + h
                hit = tree.ray_cast((2.35, float(y), z), (-1, 0, 0))[0]
                row.append((hit.x + depth, y, z))
            rows.append(row)
        sheet("Deck fold return", rows, finish)

    # The short lower pressings end just outside the plate recess.
    for side in (-1, 1):
        rows = []
        for y in np.linspace(0.316, 0.478, 50):
            row = []
            for h, d in [(-0.005, -0.001), (-0.002, 0.001), (0.000, 0.0016), (0.003, -0.001)]:
                z = 0.613 + h
                hit = tree.ray_cast((2.35, float(y * side), z), (-1, 0, 0))[0]
                row.append((hit.x + d, y * side, z))
            rows.append(row)
        sheet("Lower deck fold", rows, paint, flip=side < 0)
    # One curved pull nestles inside the rolled recess. Its front face follows
    # the transverse crown of the lid and folds over the key barrel on the 1.8T.
    profile = [
        (2.098, 0.765),
        (2.148, 0.765),
        (2.154, 0.765),
        (2.156, 0.766),
        (2.157, 0.768),
        (2.156, 0.778),
        (2.154, 0.787),
        (2.152, 0.792),
        (2.150, 0.795),
        (2.147, 0.7965),
        (2.143, 0.797),
        (2.099, 0.797),
    ]
    rows = []
    for y in np.linspace(-0.314, 0.314, 217):
        rise = float(ease(0.042, 0.009, abs(y)))
        tip = float(ease(0.292, 0.314, abs(y)))
        row = []
        for x, z in profile:
            barrel = rise * float(ease(2.144, 2.154, x))
            # A ramp where the lit face meets the lock surround.
            depth = barrel * (0.012 + 0.002 * max(0, 1 - abs(z - 0.783) / 0.015))
            x += depth - 0.18 * y * y - tip * 0.004
            z += 0.003 * barrel - max(0, z - 0.771) * 0.36 * tip
            row.append((x, y, z))
        rows.append(row)
    sheet("Tailgate grip", rows, paint)
    shade = mat("Handle underside", "#403b37", 0.1, 0.6)
    lens = mat("Plate light glass", "#999796", 0.2, 0.21)
    sheet(
        "Handle underside", [[(x, y, z - 0.0007) for x, y, z in row[:3]] for row in rows], shade
    )
    for side in (-1, 1):
        box(
            "Plate light",
            (2.128, side * 0.199, 0.764),
            (0.023, 0.067, 0.003),
            lens,
            0.0014,
            rot=(0, 0, side * 0.07),
        )
    from parts import cyl

    cyl("Lock sleeve", (2.161, 0, 0.783), 0.013, 0.02, shade, "X", 48, 0.001)
    circle = np.arange(52) * 2 * np.pi / 52
    tube(
        "Chrome lock surround",
        [(2.172, 0.0124 * np.cos(t), 0.783 + 0.0124 * np.sin(t)) for t in circle],
        0.00125,
        chrome,
        cyclic=True,
        segments=10,
    )


def details(p, f):
    from mathutils.bvhtree import BVHTree

    selection = f[p[f[:, 0], 0] > 1.84]
    ids, indices = np.unique(selection, return_inverse=True)
    tree = BVHTree.FromPolygons(
        p[ids].tolist(), indices.reshape(-1, 3).tolist(), all_triangles=True
    )
    _emblem(tree)
    _pressings(tree)
    _scripts(tree)
    _tailpipes()
    _backlight(p, f)
    for side in (-1, 1):
        _reverse(tree, side)


def _scripts(tree):
    """Chrome lettering traced in millimetres from the rear-facing photo.
    Use a real bevel to catch the sky, especially around the open 4."""
    import bpy
    from fascia import lettering
    from parts import box, chrome, group, mat

    parent = group("Decklid scripts")
    backing = mat("Emblem backing", "#323335", 0.49, 0.35)
    red = mat("Turbo insert", "#971325", 0.27, 0.25)

    def badge(label, y, z, paths):
        x = tree.ray_cast((2.35, y, z), (-1, 0, 0))[0].x
        shape = bpy.data.curves.new(label, "CURVE")
        shape.dimensions = "2D"
        shape.fill_mode = "BOTH"
        shape.bevel_depth = 0.00135
        shape.bevel_resolution = 4
        shape.extrude = 0.0029
        for path in paths:
            line = shape.splines.new("POLY")
            line.points.add(len(path) - 1)
            for pt, (u, v) in zip(line.points, path):
                pt.co = (u / 1000, v / 1000, 0, 1)
            line.use_cyclic_u = True
        shape.materials.append(chrome)
        part = bpy.data.objects.new(label + " lettering", shape)
        bpy.context.collection.objects.link(part)
        bpy.context.view_layer.update()
        lettering_mesh = bpy.data.meshes.new_from_object(part)
        bpy.data.objects.remove(part, do_unlink=True)
        bpy.data.curves.remove(shape)
        part = bpy.data.objects.new(label + " lettering", lettering_mesh)
        bpy.context.collection.objects.link(part)
        part.parent = parent
        part.location = (x + 0.002, y, z)
        part.rotation_euler = (np.pi / 2 - 0.135, 0, np.pi / 2 + 0.36 * y)
        return x

    badge(
        "A",
        -0.448,
        0.666,
        [
            [(-28, 0), (-2, 38), (2, 38), (28, 0), (23, 0), (17, 9), (-17, 9), (-23, 0)],
            [(-15, 12), (15, 12), (0, 34)],
        ],
    )
    badge(
        "4",
        -0.391,
        0.666,
        [
            [
                (-20, 5),
                (-20, 11),
                (12, 24),
                (17, 24),
                (17, 8),
                (20, 8),
                (20, 5),
                (17, 5),
                (17, 0),
                (13, 0),
                (13, 5),
            ],
            [(-17, 8), (13, 8), (13, 21), (-17, 10)],
        ],
    )
    badge("1", 0.369, 0.673, [[(-5, 20), (0, 23), (4, 23), (4, 0), (0, 0), (0, 19), (-5, 17)]])
    badge(".", 0.380, 0.673, [[(-1, 0), (1, 0), (1, 2), (-1, 2)]])
    badge(
        "8",
        0.401,
        0.673,
        [
            [
                (-11, 0),
                (-15, 2),
                (-16, 5),
                (-16, 9),
                (-14, 12),
                (-15, 14),
                (-15, 19),
                (-13, 22),
                (-11, 23),
                (11, 23),
                (13, 22),
                (15, 19),
                (15, 14),
                (14, 12),
                (16, 9),
                (16, 5),
                (15, 2),
                (11, 0),
            ],
            [(-10, 3), (10, 3), (12, 5), (12, 8), (10, 10), (-10, 10), (-12, 8), (-12, 5)],
            [
                (-10, 13),
                (10, 13),
                (12, 15),
                (12, 18),
                (10, 20),
                (-10, 20),
                (-12, 18),
                (-12, 15),
            ],
        ],
    )
    x = badge(
        "T",
        0.442,
        0.673,
        [[(-13, 20), (-13, 23), (13, 23), (13, 20), (2, 20), (2, 0), (-2, 0), (-2, 20)]],
    )
    box(
        "Red T insert",
        (x + 0.0047, 0.442, 0.682),
        (0.001, 0.003, 0.016),
        red,
        0.0004,
        parent,
        (0, -0.13, 0.159),
    )
    y, z = 0.411, 0.661
    x = tree.ray_cast((2.35, y, z), (-1, 0, 0))[0].x
    box(
        "Decklid emblem",
        (x + 0.002, y, z),
        (0.006, 0.081, 0.012),
        backing,
        0.0015,
        parent,
        (0, -0.13, 0.148),
    )
    part = lettering(parent, "quattro", (x + 0.0063, y, z), 0.071, 0.008, chrome, depth=0.001)
    part.rotation_euler.x -= 0.135
    part.rotation_euler.z += 0.148


def _tailpipes():
    """Roll the rim into the bore, keeping both outlets circular and parallel."""
    from body import sheet
    from parts import cyl, mat

    metal = mat("Exhaust stainless", "#605b53", 0.82, 0.44)
    soot = mat("Tailpipe soot", "#090907", 0.04, 0.82)
    for y in (-0.453, -0.375):
        z = 0.207
        for finish, section in [
            (
                metal,
                [
                    (2.036, 0.035),
                    (2.171, 0.035),
                    (2.177, 0.036),
                    (2.179, 0.0355),
                    (2.18, 0.034),
                    (2.179, 0.0325),
                    (2.177, 0.032),
                    (2.174, 0.032),
                ],
            ),
            (soot, [(2.174, 0.032), (2.12, 0.032)]),
        ]:
            rows = [
                [(x, y + r * np.cos(a), z + r * np.sin(a)) for x, r in section]
                for a in np.linspace(0, 2 * np.pi, 57)
            ]
            sheet("Twin outlet", rows, finish)
        cyl("Exhaust bore", (2.122, y, z), 0.032, 0.002, soot, "X")


def _backlight(p, f):
    """Mount the small driver's side shop sticker close to the rear glass."""
    from fascia import lettering
    from mathutils.bvhtree import BVHTree
    from parts import group, mat

    selected = f[(p[f[:, 0], 2] > 0.943) & (p[f[:, 0], 0] > 1.2)]
    ids, idx = np.unique(selected, return_inverse=True)
    glass = BVHTree.FromPolygons(
        p[ids].tolist(), idx.reshape(-1, 3).tolist(), all_triangles=True
    )
    ink = mat("Vinyl lettering", "#e7e8df", 0, 0.42)
    parent = group("Backlight decal")
    for text, width, height, dx in (
        ("berg", 0.114, 0.028, 0),
        ("PERFORMANCE", 0.075, 0.005, 0.032),
    ):
        badge = lettering(parent, text, (0, 0, 0), width, height, ink, depth=0.00005)
        # Project the individual letters along the top of the curved lower frit.
        for v in badge.data.vertices:
            a, b, c = badge.matrix_basis @ v.co
            y = b - 0.454 + 0.86 * c
            if dx:
                y -= 0.024
            x = 1.696 - 0.523 * (y - 0.010) ** 2 - 1.86 * c + dx
            hit = glass.ray_cast((x, y, 1.5), (0, 0, -1))[0]
            v.co = (x, y, hit.z + 0.0017 + a)
        badge.location = (0, 0, 0)
        badge.rotation_euler = (0, 0, 0)
        badge.scale = (1, 1, 1)


def recess(obj):
    """Trace the rounded reveal on the final mesh in the plane of the lid.

    Scanning the steep sides of the well leaves long faces and highlight
    spikes. Add supporting vertices only in the rolled 24 mm band.
    """
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)

    def margin(vertex):
        _x, y, z = vertex.co
        return min(0.316 + 0.040 * (z - 0.675) - abs(y), z - 0.596, 0.798 - z)

    edges = [
        edge
        for edge in bm.edges
        if not edge.is_boundary
        and edge.calc_length() > 0.004
        and any(v.co.x > 2.047 and -0.012 < margin(v) < 0.043 for v in edge.verts)
    ]
    bmesh.ops.subdivide_edges(bm, edges=edges, cuts=1, use_grid_fill=True)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
    bm.to_mesh(obj.data)
    bm.free()
    verts = obj.data.vertices
    q = np.empty((len(verts), 3), dtype="f")
    verts.foreach_get("co", q.ravel())
    x, y, z = q.T
    idx = (x > 2.036) & (abs(y) < 0.38) & (z > 0.574) & (z < 0.82)
    x[idx] = face(abs(y[idx]), z[idx])
    verts.foreach_set("co", q.ravel())
    obj.data.update()


def valance(p, adjacency, ids, edges):
    """Unfold the scanned tailpipe stub into the lower edge before extrusion."""
    from scipy.sparse import csr_matrix, eye
    from scipy.sparse.linalg import spsolve

    x, y, z = p.T
    region = (x > 2.077) & (z < 0.332) & (abs(y + 0.405) < 0.114)
    moving = region[ids]
    # Space the folded boundary points monotonically between fixed stations.
    graph = csr_matrix((np.ones(len(edges)), edges.T), shape=(len(ids),) * 2)
    graph = graph + graph.T
    graph = graph.multiply(1 / np.maximum(1, graph.sum(1))).tocsr()
    src = graph[moving]
    y[ids[moving]] = spsolve(
        eye(src.shape[0], format="csr") - src[:, moving], src[:, ~moving] @ y[ids[~moving]]
    )
    region[ids] = False
    src = adjacency[region].astype(float)
    yz = p[:, 1:].copy()
    yz[region] = 0
    p[region, 1:] = spsolve(eye(src.shape[0], format="csr") - src[:, region], src @ yz)
    # The original bumper crown can be measured on either side of the tip.
    m = (z < 0.346) & (abs(y + 0.405) < 0.158) & (x > 2.07)
    w = ease(0.346, 0.309, z[m]) * ease(0.158, 0.114, abs(y[m] + 0.405))
    x[m] += w * (2.179 - 0.182 * y[m] ** 2 + 0.64 * (z[m] - 0.277) - x[m])


def straight_lip():
    """The dark satin strip stays straight across the deck. Its ends roll
    down over the last 15 mm without extending over the trunk joint."""
    from parts import mat, mesh

    finish = mat("Satin deck lip", "#18191c", 0.16, 0.34)
    section = [
        (-16, -2),
        (12, -2.8),
        (13, -1),
        (14, 5.5),
        (14, 9.2),
        (13.6, 10.6),
        (12.6, 11.4),
        (10.5, 11.5),
        (7, 11),
        (0, 9.2),
        (-9, 6),
        (-15, 3),
        (-16, 2),
    ]
    stations = [
        (0, 1, 1),
        (510, 1, 1),
        (533, 1, 1),
        (540, 0.992, 0.97),
        (546, 0.96, 0.83),
        (548.3, 0.9, 0.69),
        (549, 0.78, 0.47),
    ]
    verts, faces = [], []
    n = len(section)
    for y, w, h in [(-y, w, h) for y, w, h in stations[:0:-1]] + stations:
        k = len(verts)
        for i, (x, z) in enumerate(section):
            verts.append((2.089 + x * w * 0.001, y * 0.001, 0.936 + z * h * 0.001))
            if k:
                j = (i + 1) % n
                faces.append((k - n + i, k + i, k + j, k - n + j))
    faces.extend([tuple(range(n)), tuple(reversed(range(len(verts) - n, len(verts))))])
    mesh("Euro deck spoiler", verts, faces, finish)
