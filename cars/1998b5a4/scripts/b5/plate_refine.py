"""Rear Colorado tag and removable dealer frame, walkaround at 13.66 s.

The frame and carrier have different corner radii and stand separately
from the aluminium plate. Profile dimensions here are in millimetres.
"""

from math import cos, pi, sin, sqrt

from mathutils import Matrix
from parts import box, cyl, mat, mesh

SEAT = Matrix.Translation((2.1403, 0, 0.7072)) @ Matrix.Rotation(-0.351, 4, "Y")


def _attach(ob):
    ob["part"] = "Tail"
    ob.matrix_world = SEAT @ ob.matrix_basis
    return ob


def _outline(w, h, r, sculpt=False):
    """Rounded perimeter with integral mounting lugs on the inner opening."""
    points = []
    # Walk counterclockwise from the outer right corner.
    for q, (sy, sz) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        for i in range(11):
            angle = (q + i * 0.1) * pi / 2
            points.append(
                (sy * (w - r) + r * cos(angle), sz * (h - r) + r * sin(angle))
            )
        if q not in (0, 2):
            continue
        for j in range(1, 145):
            y = sy * (w - r) * (1 - j / 72.5)
            height = h
            if sculpt:
                # The fasteners sit in four semicircular ears. The bottom
                # crossbar partially obscures the lower state lettering.
                if q == 0:
                    height -= 2 * min(1, j / 3, (145 - j) / 3)
                d = abs(abs(y) - 88.9)
                if d < 9:
                    height = min(height, 60.3 - sqrt(81 - d * d))
                elif d < 11:
                    height = min(height, 60.3 + (height - 60.3) * (d - 9) / 2)
                if q == 2 and abs(y + 35) < 39:
                    height = min(height, 57.8 + 1.7 * max(0, abs(y + 35) - 34))
            points.append((y, sz * height))
    return points


def _tray(name, x0, x1, w, h, r, material):
    outline = _outline(w, h, r)
    n = len(outline)
    pts = [(0.001 * x, 0.001 * y, 0.001 * z) for x in [x0, x1] for y, z in outline]
    faces = [tuple(reversed(range(n))), tuple(range(n, n * 2))]
    faces += [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return _attach(mesh(name, pts, faces, material, bevel=0.00047))


def _frame(material):
    # Closed C-section with a small rolled perimeter highlight. The front
    # lip sits 4.8 mm above the state plate and wraps its trimmed edges.
    rows = [
        (-4.8, 158.5, 83.4, 8, False),
        (-4, 159.3, 84.2, 8.8, False),
        (3.5, 159.3, 84.2, 8.8, False),
        (4.45, 158.95, 83.85, 8.45, False),
        (4.8, 158.15, 83.05, 7.65, False),
        (4.8, 150.3, 68.5, 3.8, True),
        (4.53, 149.55, 67.75, 3.05, True),
        (3.8, 149.3, 67.5, 2.8, True),
        (0.16, 149.3, 67.5, 2.8, True),
        (0.16, 153.45, 77.6, 5, False),
        (-4.8, 153.45, 77.6, 5, False),
    ]
    pts = []
    faces = []
    for x, w, h, r, sculpt in rows:
        ring = _outline(w, h, r, sculpt)
        pts.extend((x * 0.001, y * 0.001, z * 0.001) for y, z in ring)
    n = len(ring)
    for j in range(len(rows)):
        a, b = j * n, ((j + 1) % len(rows)) * n
        for i in range(n):
            k = (i + 1) % n
            faces.append((a + i, a + k, b + k, b + i))
    frame = mesh("Berg removable surround", pts, faces, material)
    for p in frame.data.polygons:
        if p.index // n in (4, 8, 10):
            p.use_smooth = False
    _attach(frame)


def _mark(name, x, paths, material):
    """Trace a screen-printed mark on the front face of the surround."""
    points, faces = [], []
    for path in paths:
        base = len(points)
        points.extend((0.001 * x, 0.001 * u, 0.001 * v) for u, v in path)
        sign = sum(u * t - v * s for (u, v), (s, t) in zip(path, path[1:] + path[:1]))
        face = tuple(range(base, len(points)))
        faces.append(face if sign > 0 else tuple(reversed(face)))
    _attach(mesh(name, points, faces, material, smooth=False))


def berg_paths():
    return [
        [(0, 22), (8, 22), (8, 0), (2, 0), (2, 20), (0, 20)],
        [(8, 16), (22, 16), (22, 0), (8, 0), (8, 4), (15, 4), (15, 12), (8, 12)],
        [
            (25, 0),
            (25, 16),
            (44, 16),
            (44, 7),
            (33, 7),
            (33, 9),
            (38, 9),
            (38, 12),
            (31, 12),
            (31, 4),
            (43, 4),
            (43, 0),
        ],
        [(46, 0), (46, 16), (64, 16), (64, 9), (58, 9), (58, 12), (52, 12), (52, 0)],
        [(66, 0), (66, 16), (78, 16), (78, 12), (72, 12), (72, 4), (78, 4), (78, 0)],
        [(78, 16), (85, 16), (85, -6), (68, -6), (68, -3), (78, -3)],
    ]


def _artwork():
    from fascia import lettering

    white = mat("Berg frame ink", "#d8d6ca", 0.06, 0.43)
    _mark(
        "Frame summit outline",
        5.02,
        [
            [
                (-46, 68),
                (-38, 74),
                (-34, 73),
                (-20, 81),
                (-9, 76),
                (1, 81),
                (12, 75),
                (17, 76),
                (24, 72),
                (30, 76),
                (36, 74),
                (45, 68),
            ]
        ],
        white,
    )
    _mark(
        "Frame ochre peak",
        5.24,
        [[(-42, 69), (-37, 72), (-33, 71), (-20, 79), (-12, 75), (-13, 69)]],
        mat("Frame ochre", "#e99b34", 0.02, 0.54),
    )
    _mark(
        "Frame carmine peak",
        5.25,
        [[(-15, 69), (-14, 75), (-9, 74), (1, 79), (12, 73), (15, 69)]],
        mat("Frame carmine", "#b52035", 0.02, 0.44),
    )
    # Lower-left shop mark follows the distinctive squared 'berg' vinyl.
    paths = berg_paths()
    _mark(
        "Frame berg script",
        5.1,
        [
            [(-70 + 0.8 * (u + 0.18 * v), -75 + 0.72 * v) for u, v in path]
            for path in paths
        ],
        white,
    )
    for msg, y, z, width in [
        ("PERFORMANCE", -0.047, -0.0788, 0.044),
        ("BERGPERFORMANCE.COM", 0.040, -0.071, 0.081),
    ]:
        _attach(
            lettering(None, msg, (0.00508, y, z), width, 0.0045, white, depth=0.000065)
        )


def fit_plate():
    carrier = mat("Plate carrier ABS", "#141516", 0.02, 0.58)
    frame = mat("Berg graphite", "#313034", 0.08, 0.41)
    zinc = mat("Plate zinc", "#aca99f", 0.64, 0.38)
    _tray("Plate support pedestal", -42, -13, 135, 56, 9, carrier)
    shoe = _tray("Lower backing shoe", -17, -6.2, 156, 88, 10, carrier)
    shoe.matrix_world = SEAT @ Matrix.Translation((0, 0, -0.0055))
    _tray("Carrier ledge", -6.4, -1.1, 154.5, 84, 7, carrier)
    _tray("Embossing blank", -1.4, -0.2, 152.4, 76.2, 5, zinc)
    _frame(frame)
    _artwork()
    for y in (-0.0889, 0.0889):
        for z in (-0.0603, 0.0603):
            _attach(
                cyl(
                    "Berg bolt recess",
                    (0.0049, y, z),
                    0.0065,
                    0.00086,
                    carrier,
                    "X",
                    32,
                    0.0003,
                )
            )
            _attach(
                cyl(
                    "Tag screw head",
                    (0.00568, y, z),
                    0.00448,
                    0.00155,
                    zinc,
                    "X",
                    32,
                    0.00062,
                )
            )
            for a in (0.33, 1.9):
                _attach(
                    box(
                        "Tag screw drive",
                        (0.0065, y, z),
                        (0.00023, 0.00118, 0.0046),
                        carrier,
                        0.0001,
                        rot=(a, 0, 0),
                    )
                )
    uv = [(0, 0), (1, 0), (1, 1), (0, 1)]
    face = _attach(
        mesh(
            "Colorado.001",
            [(0, (u - 0.5) * 0.3048, (v - 0.5) * 0.1524) for u, v in uv],
            [(0, 1, 2, 3)],
            mat("Colorado enamel", "#d3d4c6", 0.16, 0.4),
            smooth=False,
        )
    )
    texcoords = face.data.uv_layers.new()
    for corner, point in zip(texcoords.data, uv):
        corner.uv = point
    if face.name != "Colorado.001":
        raise ValueError("Plate face name collision")
