"""Pre-facelift grille. Local coordinates are relative to the optical centre
of the original grille, eleven millimetres off the wheel datum.
"""

import numpy as np
from lines import ease, rounded


def skin(y, z):
    # Fitted X from transverse sections of the scan through the bezel.
    return -2.156 + 0.245 * (z - 0.646) + 0.307 * y * y


def press(p):
    x, y, z = p.T
    r = abs(y - 0.011)
    d = rounded(0.325 + 0.222 * (z - 0.646) - r, 0.064 - abs(z - 0.646), 0.024)
    blend = ease(-0.031, -0.005, d) * ease(-2.055, -2.109, x)
    x += blend * (skin(r, z) + 0.015 * ease(-0.001, 0.011, d) - x)


def build():
    from body import ring, sheet
    from fascia import lettering
    from parts import box, chrome, group, mat, paint, tube

    hood = group("Grille carrier")
    black = mat("Grille cavity", "#020205", 0.0, 0.69)
    blade = mat("Graphite louvres", "#353638", 0.36, 0.38)
    edge = mat("Louvre highlight", "#55575c", 0.57, 0.32)

    def point(y, z, d):
        return skin(y, z) - d, y + 0.011, z

    def width(z):
        return (
            0.320
            + 0.222 * (z - 0.646)
            - 0.024
            + np.sqrt(max(0, 0.024**2 - max(0, abs(z - 0.646) - 0.040) ** 2))
        )

    # Conform the dark backing and the four blade edges to the bonnet bow.
    rows = []
    for z in np.linspace(0.589, 0.703, 49):
        inset = width(z) - 0.012
        rows.append([point(y, z, -0.006) for y in np.linspace(-inset, inset, 49)])
    sheet("Radiator recess", rows, black, hood)

    # Follow both long curved edges between corner radii with uniform stations.
    corners = ring(0.325, 0.064, 0.024, 10)
    path = []
    for a, b in zip(corners, corners[1:] + [corners[0]]):
        for y, h in np.linspace(
            a, b, int(np.linalg.norm(np.subtract(a, b)) / 0.011) + 1, endpoint=False
        ):
            path.append((y + 0.222 * h, h + 0.646))
    for name, radius, d, material in [
        ("Bezel seat", 0.009, -0.006, paint),
        ("Chrome grille surround", 0.0086, 0.003, chrome),
    ]:
        tube(name, [point(y, z, d) for y, z in path], radius, material, hood, True, 20)
    # A black inner return joins the front of the chrome extrusion to the
    # recessed insert. Keep it separate from the light-painted outer seat.
    lining = [
        (
            y - 0.006 * np.clip((y - 0.222 * (z - 0.646)) / 0.29, -1, 1),
            z - 0.006 * np.clip((z - 0.646) / 0.04, -1, 1),
        )
        for y, z in path
    ]
    tube(
        "Grille throat",
        [point(y, z, 0.0015) for y, z in lining],
        0.007,
        black,
        hood,
        True,
        12,
    )
    # Stitch the inset backing to the inside of the rolled surround so
    # neither the painted return nor the bonnet peeks through at a rake.
    rows = []
    for y, z in lining + lining[:1]:
        across = np.clip((y - 0.222 * (z - 0.646)) / 0.29, -1, 1)
        up = np.clip((z - 0.646) / 0.04, -1, 1)
        rows.append(
            [
                point(y, z, 0.003),
                point(y - 0.006 * across, z - 0.005 * up, -0.003),
                point(y - 0.016 * across, z - 0.01 * up, -0.0065),
            ]
        )
    sheet("Grille inside return", rows, black, hood)
    for y in np.arange(-6, 7) * 0.0475:
        tube(
            "Grille fin",
            [point(y + 0.11 * (z - 0.645), z, -0.002) for z in (0.588, 0.704)],
            0.0017,
            edge,
            hood,
        )
    for z in [0.610, 0.634, 0.658, 0.682]:
        ys = np.linspace(-width(z) + 0.007, width(z) - 0.007, 47)
        rows = [
            [point(y, z + h, d) for y in ys]
            for h, d in [
                (-0.006, -0.004),
                (-0.003, 0.008),
                (0.001, 0.009),
                (0.004, -0.005),
            ]
        ]
        sheet("Louvre", rows, blade, hood)
        tube(
            "Satin leading edge", [point(y, z, 0.009) for y in ys], 0.00185, edge, hood
        )
    # The pressed rings share a face. Restrict the depth change to the
    # intersections so the projected arcs stay round from the side.
    for i in range(4):
        points = []
        for a in np.linspace(0, 2 * np.pi, 96, endpoint=False):
            y = (i - 1.5) * 0.064 + 0.043 * np.cos(a)
            z = 0.646 + 0.043 * np.sin(a)
            weave = 0.0016 * np.sin(2 * a) ** 5
            points.append(point(y, z, 0.017 + weave))
        tube("Chrome grille ring", points, 0.0063, chrome, hood, True, 20)
    patch = group("Quattro plaque", hood)
    patch.location = point(0.232, 0.621, 0.011)
    patch.rotation_euler.z = -0.139
    box("Badge insert", (0, 0, 0), (0.006, 0.080, 0.012), chrome, 0.002, patch)
    lettering(patch, "quattro", (-0.0035, 0, 0), 0.069, 0.008, black, -1, 0.00035)


def ducts(p, f):
    """Press three rounded pockets into the lower cover and fit their inserts."""
    from body import sheet
    from parts import mat, tube
    from scipy.interpolate import PchipInterpolator

    # The original wheel scan doubles back on itself below the outboard
    # openings. Use a harmonic Y,Z chart here, holding the sill and outer
    # boundaries fixed. This stops folded triangles catching false highlights.
    from scipy.sparse import csr_matrix, eye
    from scipy.sparse.linalg import spsolve

    x, y, z = p.T
    band = (x < -1.925) & (z > 0.243) & (z < 0.402) & (abs(y) < 0.743)
    faces = f[band[f].any(axis=1)]
    links = csr_matrix(
        (np.ones(faces.size), (faces.ravel(), np.roll(faces, 1, axis=1).ravel())),
        shape=(len(p), len(p)),
    )
    local = (links + links.T)[band]
    local = local.multiply(1 / np.maximum(1, local.sum(axis=1))).tocsr()
    yz = p[:, 1:].copy()
    yz[band] = 0
    p[band, 1:] = spsolve(
        eye(local.shape[0], format="csr") - local[:, band], local @ yz
    )

    # Follow a single transverse profile so the blades run behind the lips.
    rail = PchipInterpolator(
        [0, 0.15, 0.30, 0.40, 0.50, 0.60, 0.66, 0.72, 0.80],
        [2.237, 2.230, 2.214, 2.197, 2.166, 2.130, 2.099, 2.052, 1.932],
    )

    def depth(y, z):
        return -rail(abs(y)) + 0.031 + 0.483 * (0.365 - z)

    x, y, z = p.T
    region = (x < -1.89) & (z < 0.443) & (abs(y) < 0.742)
    h, r = z[region], abs(y[region])
    outline = r - 0.16 * (h - 0.325)
    clearance = np.minimum(0.656 - outline, abs(r - 0.36 + 0.05 * (h - 0.348)) - 0.010)
    radius = 0.006 + 0.045 * ease(0.55, 0.59, r)
    slot = np.minimum(
        rounded(clearance, h - 0.276, radius), rounded(clearance, 0.372 - h, 0.007)
    )
    contact = ease(0.242, 0.273, h) * ease(0.443, 0.36, h) * ease(0.742, 0.656, r)
    x[region] += contact * (
        depth(r, h) + 0.0075 * ease(-0.004, 0.014, slot) - x[region]
    )
    edge = mat("Intake return", "#565556", 0.21, 0.40)
    blade = mat("Lower slat", "#222326", 0.17, 0.37)
    core = mat("Exposed cooler", "#918f8b", 0.24, 0.47)
    for z in (0.298, 0.323, 0.348):
        for start, end in [(-0.345, 0.345), (0.377, 0.651 if z > 0.30 else 0.636)]:
            y = np.linspace(start, end, 56)
            rows = [
                list(zip(depth(y, z + h) + d, y, np.full_like(y, z + h)))
                for h, d in [
                    (-0.005, 0.006),
                    (-0.002, -0.0006),
                    (0.001, -0.0008),
                    (0.005, 0.004),
                ]
            ]
            sheet("Bumper slat", rows, blade)
            tube("Intake blade edge", rows[2], 0.0014, edge)
    for y in [-0.29, -0.205, 0.205, 0.29, 0.44, 0.55]:
        pts = [(depth(y, z) + 0.003, y, z) for z in np.linspace(0.283, 0.366, 14)]
        tube("Grille brace", pts, 0.0023, blade)
    # The driver's opening has no slats. The diagonal bracket exposes the core.
    rows = []
    for z in np.linspace(0.286, 0.349, 25):
        rows.append(
            [
                (depth(y, z) + 0.003, y, z)
                for y in np.linspace(-0.543 - 0.5 * (z - 0.32), -0.402, 33)
            ]
        )
    sheet("Intercooler", rows, core)
    for row in rows[1::2]:
        tube("Foil fin", row, 0.00034, edge, segments=6)

    from parts import chrome, cyl

    zinc = mat("Zinc intake brace", "#a9a8a4", 0.73, 0.30)

    def strap(y, slope, lo, hi, width, metal):
        # Fold the strip edges back into the duct. The wider stay laps the core.
        rows = []
        for height in np.linspace(lo, hi, 16):
            yc = y + slope * (height - 0.32)
            rows.append(
                [
                    (depth(yc + u, height) + d, yc + u, height)
                    for u, d in [
                        (-width, 0.003),
                        (-width, -0.002),
                        (-width + 0.002, -0.003),
                        (width - 0.002, -0.003),
                        (width, -0.002),
                        (width, 0.003),
                    ]
                ]
            )
        sheet("Intercooler bracket", rows, metal)
        tube("Folded bracket edge", [row[-2] for row in rows], 0.00095, chrome)
        for height in (lo + 0.008, hi - 0.008):
            yc = y + slope * (height - 0.32)
            cyl(
                "Intercooler hex bolt",
                (depth(yc, height) - 0.005, yc, height),
                0.0058,
                0.004,
                chrome,
                (-1, -0.4, -0.4),
                6,
                0.00045,
            )

    strap(-0.536, -0.77, 0.282, 0.366, 0.011, zinc)
    strap(-0.583, 0.08, 0.282, 0.366, 0.008, edge)
    strap(-0.386, 0.02, 0.281, 0.36, 0.007, edge)
    y = -0.58
    tube(
        "Intake bridge",
        [
            (depth(a, 0.313) - 0.004, a, 0.313)
            for a in np.linspace(y - 0.014, y + 0.043, 12)
        ],
        0.0031,
        zinc,
    )
