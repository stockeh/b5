"""B5 cabin. Dimensions are in metres, with +X pointing towards the boot."""

from math import cos, pi, radians, sin, tau

import bpy
from mathutils import Matrix, Vector
from parts import black, box, chrome, cyl, link, mat, mesh, sphere, tube

navy = mat("Dashboard · maritime blue", "#253441", rough=0.7)
nap = mat("Deep blue carpet", "#203858", rough=0.97)
mats = mat("Velour floor mats", "#284568", rough=0.92)
hide = mat("Ivory Nappa", "#e1d9c9", rough=0.56)
welting = mat("Ivory piping", "#c4bdb2", rough=0.53)
lining = mat("Pearl headlining", "#d0cfc6", rough=0.89)
rubber = mat("Recess shadow", "#080b10", rough=0.88)
leather = mat("Steering leather", "#1e2429", rough=0.56)
face = mat("Instrument graphite", "#1e2529", rough=0.7)
aluminum = mat("Brushed aluminium", "#acb2b4", 0.75, 0.33)
walnut = mat("Polished walnut", "#532e1c", 0.0, 0.29)
walnut.node_tree.nodes["Principled BSDF"].inputs["Coat Weight"].default_value = 0.76
white = mat("Backlit numerals", "#fff3d6", emission=0.38)
red = mat("LCD · carmine", "#fc331a", emission=0.95)
screen = mat("LCD surround", "#260e0e", rough=0.29)
belt = mat("Woven belts", "#293136", rough=0.94)
scarlet = mat("Belt release red", "#be2219", rough=0.53)
thread = mat("Wheel topstitch", "#414347", rough=0.72)
inlay = mat("Horn leather", "#293037", rough=0.53)
ink = mat("Instrument markings", "#d9ddda", emission=0.13)
lcd = mat("Mileage digits", "#dc1f19", emission=0.69)


def signed_power(n, power):
    return abs(n) ** power * (-1 if n < 0 else 1)


def outline(x, y, z, a, b, power=0.5, steps=32):
    return [
        (
            x + a * signed_power(cos(tau * i / steps), power),
            y + b * signed_power(sin(tau * i / steps), power),
            z,
        )
        for i in range(steps)
    ]


def loft(name, sections, material, parent, power=0.5, transform=None):
    """Loft closed horizontal superellipses, with optional local coordinates."""
    rings = [outline(*section, power) for section in sections]
    vertices = [point for ring in rings for point in ring]
    if transform:
        vertices = [transform(*v) for v in vertices]
    n = len(rings[0])
    faces = [list(reversed(range(n))), list(range(len(vertices) - n, len(vertices)))]
    for start in range(0, len(vertices) - n, n):
        for i in range(n):
            v = start + i
            u = start + (i + 1) % n
            faces.append((v, u, u + n, v + n))
    return mesh(name, vertices, faces, material, parent)


def label(text, center, size, material, parent, tilt=0):
    """Convert the built-in vector font to a glTF-compatible face."""
    font = bpy.data.curves.new(text, "FONT")
    font.body = text
    font.resolution_u = 4
    font.align_x = font.align_y = "CENTER"
    font.size = size
    letters = bpy.data.objects.new(text, font)
    bpy.context.collection.objects.link(letters)
    data = bpy.data.meshes.new_from_object(letters)
    data.transform(
        Matrix.Translation(center)
        @ Matrix.Rotation(tilt, 4, "Y")
        @ Matrix.Rotation(pi / 2, 4, "Z")
        @ Matrix.Rotation(pi / 2, 4, "X")
    )
    data.materials.append(material)
    link(text, data, parent)
    bpy.data.objects.remove(letters, do_unlink=True)
    bpy.data.curves.remove(font)


def headrest(parent, x, y, z):
    for side in (-1, 1):
        cyl(
            "Head restraint guide",
            (x, y + side * 0.071, z - 0.075),
            0.006,
            0.11,
            chrome,
            segments=12,
            parent=parent,
        )
        cyl(
            "Headrest boot",
            (x, y + side * 0.071, z - 0.094),
            0.014,
            0.012,
            black,
            segments=16,
            bevel=0.002,
            parent=parent,
        )
    if parent != "Rear bench":
        axis = 1 if y > 0 else -1
        cyl(
            "Release collar",
            (x, y + axis * 0.130, z - 0.026),
            0.016,
            0.006,
            welting,
            "Y",
            24,
            0.001,
            parent,
        )
        cyl(
            "Headrest release",
            (x, y + axis * 0.134, z - 0.026),
            0.012,
            0.004,
            hide,
            "Y",
            24,
            0.001,
            parent,
        )
    loft(
        "Head restraint",
        [
            (x + dx, y, z + dz, a, b)
            for dx, dz, a, b in [
                (0, -0.072, 0.038, 0.095),
                (0, -0.068, 0.061, 0.118),
                (0, -0.054, 0.077, 0.130),
                (0, -0.015, 0.083, 0.134),
                (0.003, 0.031, 0.080, 0.132),
                (0.008, 0.061, 0.070, 0.125),
                (0.012, 0.077, 0.054, 0.112),
                (0.014, 0.084, 0.026, 0.084),
            ]
        ],
        hide,
        parent,
        0.66,
    )
    for sign in (-1, 1):
        tube(
            "French seam",
            [
                (x + dx, y + sign * 0.100, z + dz)
                for dx, dz in [
                    (-0.063, -0.052),
                    (-0.069, -0.018),
                    (-0.063, 0.031),
                    (-0.050, 0.060),
                    (-0.031, 0.073),
                    (0.013, 0.078),
                    (0.055, 0.072),
                    (0.074, 0.047),
                    (0.079, 0.014),
                    (0.073, -0.042),
                ]
            ],
            0.0014,
            welting,
            parent,
        )


def front_seat(y):
    parent = "Driver seat" if y < 0 else "Passenger seat"
    for sign in (-1, 1):
        cyl(
            "Recline control",
            (0.11, y + sign * 0.25, 0.47),
            0.044,
            0.028,
            navy,
            "Y",
            24,
            0.004,
            parent,
        )
        box(
            "Runner", (-0.041, y + sign * 0.181, 0.279), (0.522, 0.032, 0.042), black, 0.005, parent
        )
    box("Seat base", (-0.052, y, 0.345), (0.477, 0.503, 0.11), navy, 0.038, parent)
    loft(
        "Thigh cushion",
        [
            (-0.084, y, z, a, b)
            for z, a, b in [
                (0.365, 0.184, 0.185),
                (0.38, 0.221, 0.240),
                (0.414, 0.233, 0.246),
                (0.451, 0.230, 0.214),
                (0.457, 0.198, 0.166),
            ]
        ],
        hide,
        parent,
    )
    for x, length, height in [(-0.240, 0.168, 0.451), (-0.031, 0.252, 0.421)]:
        box(
            "Seat insert",
            (x, y, height),
            (length, 0.349, 0.099),
            hide,
            0.041,
            parent,
            (0, 0.122, 0),
        )
    for sign in (-1, 1):
        loft(
            "Thigh bolster",
            [
                (-0.082, y + sign * 0.202, z, a, b)
                for z, a, b in [
                    (0.373, 0.173, 0.036),
                    (0.397, 0.215, 0.049),
                    (0.434, 0.230, 0.056),
                    (0.488, 0.215, 0.057),
                    (0.513, 0.173, 0.038),
                    (0.517, 0.132, 0.021),
                ]
            ],
            hide,
            parent,
            0.72,
        )
    # Backrest pitch increases above the lumbar support.
    loft(
        "Back shell",
        [
            (x, y, z, a, b)
            for x, z, a, b in [
                (0.111, 0.399, 0.044, 0.197),
                (0.117, 0.443, 0.071, 0.236),
                (0.124, 0.51, 0.077, 0.248),
                (0.161, 0.705, 0.072, 0.241),
                (0.209, 0.913, 0.061, 0.222),
                (0.224, 0.993, 0.053, 0.207),
                (0.226, 1.022, 0.042, 0.189),
                (0.227, 1.033, 0.024, 0.126),
            ]
        ],
        hide,
        parent,
        0.42,
    )
    for z, height in [(0.549, 0.166), (0.739, 0.222), (0.926, 0.174)]:
        box(
            "Backrest insert",
            (0.058 + 0.223 * (z - 0.55), y, z),
            (0.094, 0.33, height),
            hide,
            0.032,
            parent,
            (0, 0.22, 0),
        )
    for sign in (-1, 1):
        profile = [
            (0.052, 0.452, 0.037, 0.042),
            (0.052, 0.505, 0.079, 0.066),
            (0.067, 0.609, 0.082, 0.065),
            (0.089, 0.740, 0.079, 0.064),
            (0.130, 0.857, 0.066, 0.058),
            (0.159, 0.955, 0.050, 0.051),
            (0.182, 0.994, 0.036, 0.038),
            (0.195, 1.009, 0.021, 0.024),
        ]
        loft(
            "Side bolster",
            [(x, y + sign * (0.193 - 0.05 * (z - 0.46)), z, a, b) for x, z, a, b in profile],
            hide,
            parent,
            0.83,
        )
        tube(
            "Backrest piping",
            [(x - a, y + sign * (0.193 - 0.05 * (z - 0.46)), z) for x, z, a, b in profile],
            0.0016,
            welting,
            parent,
        )
    # Twin stitch lines and a narrow welt around the seatback pocket.
    for side in (-1, 1):
        for z, height in [(0.549, 0.166), (0.739, 0.222), (0.926, 0.174)]:
            pitch = Matrix.Rotation(0.22, 3, "Y")
            center = Vector((0.058 + 0.223 * (z - 0.55), y, z))
            line = [
                center + pitch @ Vector((-0.047, side * 0.132, dz * (height / 2 - 0.03)))
                for dz in (-1, 1)
            ]
            tube("Seat panel seam", line, 0.0012, welting, parent, segments=6)
    tube(
        "Seatback pocket top",
        [
            (x, y + dy, 0.714)
            for x, dy in [
                (0.216, -0.205),
                (0.23, -0.165),
                (0.237, -0.124),
                (0.241, 0),
                (0.237, 0.124),
                (0.23, 0.165),
                (0.216, 0.205),
            ]
        ],
        0.003,
        welting,
        parent,
    )
    headrest(parent, 0.228, y, 1.131)
    buckle_y = y + (0.267 if y < 0 else -0.267)
    box("Belt buckle", (0.052, buckle_y, 0.47), (0.045, 0.037, 0.105), black, 0.007, parent)
    box("Belt release", (0.052, buckle_y, 0.525), (0.035, 0.027, 0.009), scarlet, 0.003, parent)


def rear_seat():
    parent = "Rear bench"
    box("Rear cushion", (0.843, 0, 0.408), (0.528, 1.044, 0.168), hide, 0.075, parent)
    box(
        "Rear backrest", (1.153, 0, 0.689), (0.174, 1.034, 0.559), hide, 0.071, parent, (0, 0.29, 0)
    )
    box(
        "Shoulder support",
        (1.21, 0, 0.818),
        (0.115, 1.388, 0.237),
        hide,
        0.041,
        parent,
        (0, 0.29, 0),
    )
    for side in (-1, 1):
        y = side * 0.365
        box(
            "Rear cushion wing",
            (0.737, side * 0.578, 0.407),
            (0.314, 0.228, 0.168),
            hide,
            0.065,
            parent,
        )
        box(
            "Rear insert",
            (1.079, y, 0.701),
            (0.093, 0.31, 0.510),
            hide,
            0.042,
            parent,
            (0, 0.29, 0),
        )
        box(
            "Rear bolster",
            (1.059, side * 0.18, 0.705),
            (0.124, 0.096, 0.497),
            hide,
            0.045,
            parent,
            (0, 0.29, 0),
        )
        headrest(parent, 1.227, y, 1.025)
        box(
            "Rear shoulder belt",
            (1.018, side * 0.486, 0.720),
            (0.009, 0.043, 0.501),
            belt,
            0.004,
            parent,
            (0, 0.29, 0),
        )
    box(
        "Folding armrest",
        (1.061, 0, 0.701),
        (0.109, 0.263, 0.44),
        hide,
        0.043,
        parent,
        (0, 0.29, 0),
    )
    box("Parcel shelf", (1.463, 0, 0.909), (0.526, 1.31, 0.058), navy, 0.022, parent)
    for y in (-0.431, 0.431):
        cyl(
            "Rear speaker",
            (1.413, y, 0.94),
            0.095,
            0.008,
            black,
            segments=32,
            bevel=0.002,
            parent=parent,
        )
    box("Third stop lamp", (1.58, 0, 0.962), (0.101, 0.268, 0.047), black, 0.012, parent)
    box("Stop lamp lens", (1.632, 0, 0.962), (0.004, 0.235, 0.025), screen, 0.002, parent)


def odometer(x, y, z, parent):
    """Seven-segment display in the lower half of the speedometer."""
    box("Mileage LCD", (x, y, z), (0.001, 0.037, 0.018), screen, 0.001, parent)
    segments = [
        (-1, 1, 1, 1),
        (1, 1, 1, 0),
        (1, 0, 1, -1),
        (-1, -1, 1, -1),
        (-1, 0, -1, -1),
        (-1, 1, -1, 0),
        (-1, 0, 1, 0),
    ]
    lit = ("abcdef", "bc", "abdeg", "abcdg", "bcfg", "acdfg", "acdefg", "abc", "abcdefg", "abcdfg")
    verts, faces = [], []
    for digits, center in [("250879", z + 0.004), ("17664", z - 0.004)]:
        for i, value in enumerate(reversed(digits)):
            cy = y + 0.012 - 0.0047 * i
            for letter in lit[int(value)]:
                a, b, c, d = segments[ord(letter) - ord("a")]
                py = cy + 0.00155 * (a + c) / 2
                pz = center + 0.0026 * (b + d) / 2
                w = 0.00028 if a == c else 0.00146
                h = 0.00028 if b == d else 0.00121
                j = len(verts)
                verts.extend(
                    (x + 0.0007, py + u, pz + v) for u, v in [(-w, -h), (w, -h), (w, h), (-w, h)]
                )
                faces.append((j, j + 1, j + 2, j + 3))
    mesh("Odometer and trip", verts, faces, lcd, parent, smooth=False)
    label("mi", (x + 0.0007, y - 0.014, z - 0.004), 0.0044, lcd, parent)
    box(
        "Decimal",
        (x + 0.0007, y + 0.0097, z - 0.0064),
        (0.0003, 0.00074, 0.00074),
        lcd,
        parent=parent,
    )


def gauges():
    parent = "Instrument cluster"
    x, y, z = -0.46, -0.38, 0.832

    def polar(center, angle, radius):
        return center + radius * sin(angle), z + radius * cos(angle)

    # Rounded, overhanging instrument binnacle.
    loft(
        "Binnacle",
        [
            (u, y, h, a, b)
            for u, h, a, b in [
                (-0.615, 0.739, 0.145, 0.204),
                (-0.615, 0.805, 0.152, 0.205),
                (-0.615, 0.862, 0.155, 0.190),
                (-0.615, 0.888, 0.149, 0.171),
                (-0.615, 0.912, 0.147, 0.143),
                (-0.615, 0.925, 0.125, 0.112),
                (-0.615, 0.935, 0.085, 0.075),
                (-0.615, 0.94, 0.02, 0.041),
            ]
        ],
        navy,
        parent,
    )
    loft(
        "Gauge bezel",
        [
            (x - 0.028, y, h - 0.027, a, b)
            for h, a, b in [
                (0.786, 0.013, 0.180),
                (0.797, 0.024, 0.188),
                (0.848, 0.027, 0.175),
                (0.891, 0.025, 0.153),
                (0.927, 0.023, 0.131),
                (0.943, 0.017, 0.088),
                (0.947, 0.009, 0.052),
            ]
        ],
        rubber,
        parent,
        0.45,
    )
    # The three separate lips give the cluster its curved, recessed opening.
    arch = [
        (0, 0.914),
        (0.062, 0.914),
        (0.098, 0.911),
        (0.127, 0.904),
        (0.147, 0.892),
        (0.163, 0.874),
        (0.18, 0.848),
        (0.19, 0.819),
        (0.194, 0.791),
        (0.193, 0.777),
        (0.187, 0.770),
        (0.174, 0.767),
    ]
    for depth, r, material in [
        (-0.014, 0.015, navy),
        (-0.002, 0.006, black),
        (0.002, 0.002, leather),
    ]:
        edges = [(x + depth, y - a, h) for a, h in arch[:0:-1]]
        edges.extend((x + depth, y + a, h) for a, h in arch)
        tube("Binnacle lip", edges, r, material, parent, cyclic=True, segments=12)
    for side in (-1, 1):
        tach = side == -1
        center = y + side * 0.082
        cyl("Dial edge", (x, center, z), 0.056, 0.004, black, "X", 64, parent=parent)
        cyl("Dial face", (x + 0.002, center, z), 0.054, 0.002, face, "X", 64, parent=parent)
        count = 40 if tach else 32
        for i in range(count + 1):
            angle = radians(-133 + 266 * i / count)
            major = i % (5 if tach else 4) == 0
            length = 0.005 if major else 0.0024
            marker = scarlet if tach and i >= 33 else white

            box(
                "Graduation",
                (x + 0.0034, *polar(center, angle, 0.052 - length / 2)),
                (0.0005, 0.00095 if major else 0.00053, length),
                marker,
                parent=parent,
                rot=(-angle, 0, 0),
            )
            if major:
                number = i // 5 if tach else i * 5
                label(
                    str(number), (x + 0.0035, *polar(center, angle, 0.041)), 0.0092, marker, parent
                )
        label(
            "1/min x 1000" if tach else "MPH",
            (x + 0.0035, center + 0.016, z - 0.011),
            0.0048,
            white,
            parent,
        )
        if not tach:
            for kph in range(20, 261, 20):
                angle = radians(-133 + 266 * kph / 257.5)
                label(str(kph), (x + 0.0035, *polar(center, angle, 0.032)), 0.0051, scarlet, parent)
            odometer(x + 0.0036, center, z - 0.033, parent)
            # Red warning light visible in the supplied instrument photo.
            cyl(
                "Brake lamp",
                (x + 0.0036, center - 0.019, z + 0.011),
                0.005,
                0.0008,
                screen,
                "X",
                16,
                parent=parent,
            )
            label("(!)", (x + 0.0041, center - 0.019, z + 0.011), 0.0068, lcd, parent)
        else:
            cyl(
                "Analog clock",
                (x + 0.0036, center, z - 0.034),
                0.015,
                0.001,
                rubber,
                "X",
                32,
                parent=parent,
            )
            for i in range(12):
                a = i * tau / 12
                pos = (x + 0.0043, center + 0.011 * sin(a), z - 0.034 + 0.011 * cos(a))
                if i % 3:
                    box("Hour", pos, (0.0004, 0.0007, 0.002), ink, parent=parent, rot=(-a, 0, 0))
                else:
                    label(str(i or 12), pos, 0.0048, ink, parent)
            tube(
                "Clock hands",
                [
                    (x + 0.0048, center - 0.006, z - 0.031),
                    (x + 0.0048, center, z - 0.034),
                    (x + 0.0048, center + 0.009, z - 0.029),
                ],
                0.0006,
                white,
                parent,
            )
        angle = radians(-102 if tach else -133)
        tube(
            "Pointer",
            [(x + 0.005, center, z), (x + 0.005, *polar(center, angle, 0.053))],
            0.00086,
            white,
            parent,
        )
        cyl("Spindle", (x + 0.006, center, z), 0.006, 0.004, black, "X", 24, 0.001, parent)
    for offset, height, mark, pointer in [
        (-0.156, 0.794, "°F", -0.56),
        (0.156, 0.794, "Volt", 0.33),
        (-0.021, 0.872, "C     H", -0.04),
        (0.021, 0.872, "E     F", 0.65),
    ]:
        center = y + offset
        cyl("Auxiliary dial", (x, center, height), 0.019, 0.006, face, "X", 32, parent=parent)
        for i in range(-4, 5):
            a = i * 0.32
            box(
                "Graduation",
                (x + 0.0035, center + 0.016 * sin(a), height + 0.016 * cos(a)),
                (0.001, 0.0008, 0.003),
                white,
                parent=parent,
                rot=(-a, 0, 0),
            )
        tube(
            "Gauge pointer",
            [
                (x + 0.004, center, height),
                (x + 0.004, center + 0.014 * sin(pointer), height + 0.014 * cos(pointer)),
            ],
            0.00065,
            white,
            parent,
        )
        label(mark, (x + 0.0038, center, height - 0.008), 0.005, ink, parent)
        if abs(offset) > 0.1:
            label(
                "250" if offset < 0 else "12",
                (x + 0.0038, center, height + 0.008),
                0.0047,
                ink,
                parent,
            )
        elif offset > 0:
            label("UNLEADED", (x + 0.0038, center, height + 0.005), 0.0034, ink, parent)
        cyl(
            "Gauge hub",
            (x + 0.0046, center, height),
            0.0032,
            0.001,
            leather,
            "X",
            16,
            parent=parent,
        )
    box("Driver display", (x + 0.002, y, 0.817), (0.004, 0.047, 0.067), face, 0.001, parent)
    box("Driver display inset", (x + 0.004, y, 0.817), (0.001, 0.043, 0.063), rubber, parent=parent)
    for dy in (-0.042, 0.042):
        cyl("Trip reset", (x + 0.011, y + dy, 0.786), 0.0034, 0.016, black, "X", 16, 0.001, parent)


def steering():
    parent = "Steering wheel"
    tilt = -0.421
    rot = Matrix.Rotation(tilt, 3, "Y")

    def point(x, y, z):
        return Vector((-0.259, -0.38, 0.836)) + rot @ Vector((x, y, z))

    def ring(name, x, y, z, r, radius, material, steps=48, segments=8):
        points = [
            point(x, y + r * cos(i * tau / steps), z + r * sin(i * tau / steps))
            for i in range(steps)
        ]
        tube(name, points, radius, material, parent, True, segments)

    tube(
        "Column",
        [point(-0.29, 0, -0.012), point(-0.031, 0, -0.012)],
        0.046,
        leather,
        parent,
        segments=24,
    )
    ring("Hand-stitched leather rim", 0, 0, 0.009, 0.173, 0.017, leather, 144, 20)
    ring("Seam", 0.007, 0, 0.009, 0.156, 0.0011, black, 128)
    # Offset topstitch on the inside edge of the leather wrap.
    stitches, triangles = [], []
    for i in range(178):
        angle = i * tau / 178
        start = len(stitches)
        for a in (angle, angle + 0.020):
            for dx, r in ((0.0102, 0.159), (0.0111, 0.1598)):
                a += 0.003
                stitches.append(point(dx, r * cos(a), 0.009 + r * sin(a)))
        triangles.append((start, start + 1, start + 3, start + 2))
    mesh("Topstitch", stitches, triangles, thread, parent)
    for side in (-1, 1):
        tube(
            "Control stalk",
            [
                point(-0.08, 0, 0),
                point(-0.08, 0.121 * side, 0.015),
                point(-0.051, 0.184 * side, 0.025),
            ],
            0.008,
            black,
            parent,
            segments=12,
        )
        tube(
            "Stalk switch",
            [point(-0.063, 0.159 * side, 0.02), point(-0.049, 0.19 * side, 0.026)],
            0.013,
            black,
            parent,
            segments=16,
        )
        for step in range(3):
            tube(
                "Stalk selector",
                [
                    point(
                        -0.058 + step * 0.003, side * (0.168 + step * 0.005), 0.022 + 0.001 * step
                    ),
                    point(
                        -0.057 + step * 0.003, side * (0.17 + step * 0.005), 0.0225 + 0.001 * step
                    ),
                ],
                0.0136,
                leather,
                parent,
                segments=16,
            )
        # The spoke and thumb saddle swell into the leather at nine and three o'clock.
        loft(
            "Upper spoke",
            [
                (0, 0.002, 0.039, 0.033, 0.061),
                (0, 0.002, 0.077, 0.029, 0.05),
                (0, 0.006, 0.099, 0.025, 0.033),
                (0, 0.008, 0.125, 0.021, 0.025),
                (0, 0.009, 0.142, 0.02, 0.028),
                (0, 0.013, 0.156, 0.018, 0.041),
                (0, 0.013, 0.165, 0.015, 0.037),
                (0, 0.011, 0.172, 0.011, 0.024),
            ],
            leather,
            parent,
            0.71,
            lambda x, z, distance, side=side: point(-side * x - 0.004, side * distance, z),
        )
    loft(
        "Lower spoke",
        [
            (-0.003, 0, -0.164, 0.014, 0.028),
            (-0.004, 0, -0.158, 0.018, 0.036),
            (-0.006, 0, -0.141, 0.018, 0.030),
            (-0.003, 0, -0.127, 0.021, 0.031),
            (0.002, 0, -0.098, 0.025, 0.042),
            (0.003, 0, -0.072, 0.030, 0.061),
            (0.001, 0, -0.045, 0.033, 0.077),
        ],
        leather,
        parent,
        0.7,
        point,
    )
    # Wide shoulder and narrow lower lobe of the three-spoke airbag.
    loft(
        "Padded airbag",
        [
            (0, 0, d, a, b)
            for d, a, b in [
                (-0.056, 0.047, 0.047),
                (-0.031, 0.085, 0.074),
                (-0.008, 0.094, 0.082),
                (0.009, 0.093, 0.081),
                (0.021, 0.086, 0.076),
                (0.029, 0.076, 0.070),
                (0.032, 0.059, 0.059),
                (0.032, 0.042, 0.042),
            ]
        ],
        leather,
        parent,
        0.91,
        lambda y, z, x: point(x, y * (1 + 1.7 * z), z - 0.014),
    )
    axis = rot @ Vector((1, 0, 0))
    ring("Horn switch seam", 0.032, 0, -0.014, 0.058, 0.0013, black, 96)
    cyl("Horn surround", point(0.032, 0, -0.014), 0.057, 0.006, inlay, axis, 96, 0.0018, parent)
    cyl("Emblem recess", point(0.035, 0, -0.014), 0.043, 0.002, leather, axis, 80, 0.0008, parent)
    ring("Hub piping", 0.035, 0, -0.014, 0.0435, 0.00075, black, 96)
    # Staggered perforations follow the circular horn surround in the photo.
    dots, faces = [], []
    for i in range(5):
        count = 110 + 6 * i
        for j in range(count):
            angle = tau * (j + i / 2) / count
            radius = 0.0456 + 0.00235 * i
            y, z = radius * cos(angle), radius * sin(angle) - 0.014
            faces.append(tuple(range(len(dots), len(dots) + 6)))
            for k in range(6):
                a = tau * k / 6
                dots.append(point(0.0352, y + 0.00072 * cos(a), z + 0.00072 * sin(a)))
    mesh("Perforated leather", dots, faces, rubber, parent, smooth=False)
    for i in range(4):
        ring(
            "Four rings",
            0.0375 + (i % 2) * 0.0004,
            (i - 1.5) * 0.012,
            -0.014,
            0.008,
            0.00115,
            chrome,
            32,
        )
    label("AIRBAG", point(0.0364, 0, -0.041), 0.0055, inlay, parent, tilt)


def dashboard():
    parent = "Maritime blue dash"
    loft(
        "Dash pad",
        [
            (x, 0, z, a, b)
            for x, z, a, b in [
                (-0.74, 0.541, 0.121, 0.660),
                (-0.713, 0.567, 0.163, 0.697),
                (-0.692, 0.653, 0.179, 0.721),
                (-0.686, 0.738, 0.184, 0.737),
                (-0.681, 0.805, 0.199, 0.739),
                (-0.687, 0.859, 0.202, 0.742),
                (-0.688, 0.878, 0.178, 0.712),
                (-0.756, 0.899, 0.090, 0.675),
                (-0.795, 0.910, 0.046, 0.63),
            ]
        ],
        navy,
        parent,
        0.13,
    )
    box("Glove box seam", (-0.509, 0.424, 0.659), (0.046, 0.525, 0.186), rubber, 0.013, parent)
    box("Glove compartment", (-0.526, 0.424, 0.659), (0.091, 0.518, 0.179), navy, 0.015, parent)
    box("Latch recess", (-0.48, 0.414, 0.696), (0.006, 0.111, 0.048), rubber, 0.003, parent)
    box("Latch", (-0.474, 0.414, 0.704), (0.014, 0.106, 0.030), leather, 0.004, parent)
    cyl("Glove box lock", (-0.466, 0.45, 0.703), 0.007, 0.002, aluminum, "X", 16, parent=parent)
    box("Lock slot", (-0.464, 0.45, 0.703), (0.002, 0.0015, 0.01), black, parent=parent)
    label("AIRBAG", (-0.469, 0.511, 0.828), 0.007, thread, parent)
    for side in (-1, 1):
        box("Beltline", (-0.516, side * 0.432, 0.765), (0.047, 0.581, 0.027), walnut, 0.006, parent)
        box(
            "Brightwork",
            (-0.492, side * 0.432, 0.752),
            (0.004, 0.58, 0.003),
            aluminum,
            parent=parent,
        )
    for y in (-0.64, 0, 0.64):
        width = 0.288 if not y else 0.121
        box("Vent surround", (-0.52, y, 0.833), (0.085, width, 0.081), navy, 0.013, parent)
        count = 3 if not y else 1
        for i in range(count):
            mid = y + width * (i - (count - 1) / 2) / count
            span = width / count - 0.014
            box("Air vent", (-0.479, mid, 0.833), (0.014, span, 0.062), rubber, 0.006, parent)
            for j in range(-2, 3):
                box(
                    "Duct fin",
                    (-0.474, mid + j * (span / 6), 0.833),
                    (0.007, 0.002, 0.054),
                    black,
                    parent=parent,
                )
            for j in range(-3, 4):
                box(
                    "Louver",
                    (-0.471, mid, 0.833 + j * 0.0076),
                    (0.007, span - 0.004, 0.0026),
                    leather,
                    parent=parent,
                )
            box(
                "Vent tab",
                (-0.467, mid + 0.013, 0.833),
                (0.007, 0.019, 0.009),
                black,
                0.002,
                parent,
            )
            box(
                "Airflow adjuster",
                (-0.473, mid, 0.799),
                (0.013, 0.035, 0.007),
                black,
                0.002,
                parent,
            )
            box("Index", (-0.466, mid, 0.799), (0.001, 0.001, 0.004), white, parent=parent)
    for sign in (-1, 1):
        for row in range(3):
            y = sign * (0.109 + 0.203 * row)
            box(
                "Defroster channel", (-0.806, y, 0.912), (0.028, 0.19, 0.007), rubber, 0.002, parent
            )
            for i in range(-11, 12):
                box(
                    "Defroster slot",
                    (-0.806, y + i * 0.008, 0.916),
                    (0.026, 0.0025, 0.002),
                    navy,
                    parent=parent,
                    rot=(0, 0, -0.23 * sign),
                )
    box(
        "Passenger airbag seam",
        (-0.523, 0.367, 0.826),
        (0.091, 0.417, 0.094),
        rubber,
        0.015,
        parent,
    )
    box("Passenger airbag lid", (-0.527, 0.367, 0.826), (0.107, 0.411, 0.088), navy, 0.013, parent)
    box("Airbag badge", (-0.473, 0.512, 0.828), (0.004, 0.054, 0.017), leather, 0.001, parent)
    loft(
        "Center stack",
        [
            (x, 0, z, a, b)
            for x, z, a, b in [
                (-0.47, 0.312, 0.148, 0.123),
                (-0.468, 0.417, 0.144, 0.128),
                (-0.485, 0.455, 0.103, 0.133),
                (-0.492, 0.538, 0.066, 0.137),
                (-0.492, 0.738, 0.065, 0.138),
                (-0.495, 0.761, 0.065, 0.138),
                (-0.505, 0.776, 0.058, 0.142),
                (-0.528, 0.785, 0.052, 0.15),
                (-0.523, 0.805, 0.04, 0.151),
            ]
        ],
        navy,
        parent,
        0.21,
    )
    box("Radio surround", (-0.448, 0, 0.622), (0.044, 0.230, 0.304), black, 0.012, parent)
    for i in range(-3, 4):
        box(
            "Rocker switch",
            (-0.421, i * 0.030, 0.744),
            (0.016, 0.027, 0.033),
            screen if not i else leather,
            0.003,
            parent,
        )
    # Printed symbols on the rocker bank have no dependence on symbol fonts.
    for i in (-2, -1):
        y = i * 0.03
        tube(
            "Fog lamp",
            [
                (-0.412, y + dy, 0.744 + dz)
                for dy, dz in [
                    (-0.0005, 0.005),
                    (0.004, 0.005),
                    (0.008, 0.002),
                    (0.008, -0.002),
                    (0.004, -0.005),
                    (-0.0005, -0.005),
                ]
            ],
            0.00054,
            ink,
            parent,
            True,
        )
        for dz in (-0.003, 0, 0.003):
            tube(
                "Fog beam",
                [
                    (-0.412, y - 0.002, 0.744 + dz),
                    (-0.412, y - 0.008, 0.744 + dz - 0.0017 * (i + 2)),
                ],
                0.00054,
                ink,
                parent,
            )
    tube(
        "Heated glass",
        [
            (-0.412, 0.03 + dy, 0.744 + dz)
            for dy, dz in [(-0.008, -0.005), (-0.007, 0.005), (0.007, 0.005), (0.008, -0.005)]
        ],
        0.00052,
        ink,
        parent,
        True,
    )
    for dy in (-0.003, 0, 0.003):
        tube(
            "Heating wire",
            [(-0.412, 0.03 + dy + 0.00048 * sin(i), 0.741 + i * 0.001) for i in range(7)],
            0.00043,
            ink,
            parent,
        )
    tube(
        "Hazard symbol",
        [(-0.412, y, z) for y, z in [(-0.007, 0.738), (0, 0.750), (0.007, 0.738)]],
        0.0009,
        red,
        parent,
        True,
    )

    def key(title, y, z, width=0.024, height=0.014):
        box("Key " + title, (-0.411, y, z), (0.009, width, height), leather, 0.002, parent)
        if title:
            label(title, (-0.406, y, z), 0.0057, red, parent)

    # Single-DIN Concert cassette fascia above the early B5 climate controller.
    box("Concert cassette", (-0.422, 0, 0.674), (0.018, 0.219, 0.093), rubber, 0.005, parent)
    box("Cassette slot", (-0.413, 0.005, 0.705), (0.008, 0.123, 0.012), leather, 0.002, parent)
    box("Dust flap", (-0.409, 0.005, 0.705), (0.002, 0.108, 0.006), black, parent=parent)
    box("Tuner LCD", (-0.411, 0.005, 0.677), (0.005, 0.126, 0.028), screen, 0.002, parent)
    label("FM  1       96.3", (-0.407, 0.005, 0.677), 0.011, red, parent)
    for i, button in enumerate(["CD", "AM", "FM", "TAPE"]):
        key(button, -0.086, 0.705 - i * 0.021, 0.033, 0.018)
    for i in range(6):
        key(str(i + 1), -0.049 + i * 0.021, 0.642, 0.018)
    knob = (-0.408, 0.088, 0.678)
    cyl("Volume", knob, 0.015, 0.019, black, "X", 32, 0.003, parent)
    cyl("Knob cap", (-0.398, 0.088, 0.678), 0.012, 0.002, leather, "X", 32, 0.001, parent)
    box("Index", (-0.397, 0.088, 0.687), (0.001, 0.0016, 0.005), red, parent=parent)
    key("TP", 0.088, 0.707)
    key("MODE", 0.088, 0.643)

    box("Climatronic", (-0.422, 0, 0.564), (0.018, 0.215, 0.094), black, 0.005, parent)
    box("Climate LCD", (-0.411, 0.006, 0.578), (0.007, 0.101, 0.043), screen, 0.003, parent)
    label("72 °F     AUTO", (-0.407, 0.006, 0.581), 0.012, red, parent)
    for i in range(5):
        box(
            "Fan step",
            (-0.407, 0.02 + 0.004 * i, 0.566 + 0.0005 * i),
            (0.0007, 0.003, 0.002 + i * 0.001),
            red,
            parent=parent,
        )
    for y, keys in [
        (-0.089, ("FRONT", "ECON", "REAR")),
        (-0.062, ("+", "TEMP", "-")),
        (0.071, ("+", "FAN", "-")),
        (0.093, ("AUTO", "OFF", "AIR")),
    ]:
        for i, button in enumerate(keys):
            key(button, y, 0.59 - i * 0.026, 0.024 if y < 0 else 0.02, 0.023)
    key("REC", -0.032, 0.54, 0.023, 0.019)
    for i, angle in enumerate([pi / 2, 0, -pi / 2]):
        y = -0.007 + 0.025 * i
        key("", y, 0.54, 0.023, 0.019)
        tube(
            "Air direction",
            [
                (
                    -0.406,
                    y + u * cos(angle) - v * sin(angle),
                    0.54 + v * cos(angle) + u * sin(angle),
                )
                for u, v in [
                    (-0.005, 0),
                    (0.0004, 0),
                    (0.0004, -0.0024),
                    (0.0048, 0),
                    (0.0004, 0.0024),
                    (0.0004, 0),
                ]
            ],
            0.00061,
            red,
            parent,
        )
    box("Ashtray surround", (-0.421, 0, 0.49), (0.028, 0.212, 0.052), rubber, 0.005, parent)
    box("Ashtray lid", (-0.408, 0, 0.49), (0.009, 0.204, 0.046), navy, 0.003, parent)
    box("Lid pull", (-0.402, 0, 0.498), (0.005, 0.081, 0.008), black, 0.002, parent)
    for i in range(3):
        y = -0.486 + i * 0.102
        tube("Pedal lever", [(-0.722, y, 0.577), (-0.648, y, 0.352)], 0.009, black, parent)
        box(
            ("Clutch", "Brake", "Accelerator")[i],
            (-0.645, y, 0.352),
            (0.018, 0.058, 0.099),
            rubber,
            0.008,
            parent,
            (0, -0.36, 0),
        )


def transmission():
    parent = "Five-speed manual"
    box("Transmission tunnel", (0.008, 0, 0.331), (1.194, 0.241, 0.192), navy, 0.05, parent)
    box("Center armrest", (0.258, 0, 0.493), (0.358, 0.178, 0.202), navy, 0.036, parent)
    box("Armrest lid", (0.258, 0, 0.614), (0.362, 0.181, 0.069), hide, 0.029, parent)
    box("Brake recess", (-0.006, -0.052, 0.424), (0.261, 0.059, 0.019), rubber, 0.009, parent)
    tube(
        "Parking brake",
        [(0.09, -0.052, 0.431), (-0.102, -0.052, 0.485)],
        0.016,
        leather,
        parent,
        segments=20,
    )
    cyl("Brake button", (-0.107, -0.052, 0.487), 0.008, 0.016, chrome, "X", 16, parent=parent)
    x = -0.249
    box("Shift surround", (x, 0, 0.424), (0.213, 0.206, 0.032), walnut, 0.015, parent)
    tube("Gaiter bezel", outline(x, 0, 0.441, 0.086, 0.083, 0.34), 0.003, aluminum, parent, True)
    boot = loft(
        "Shift boot",
        [
            (x + dx, 0, z, a, a * 0.93)
            for dx, z, a in [
                (0, 0.44, 0.085),
                (-0.004, 0.451, 0.081),
                (0.006, 0.467, 0.065),
                (0.008, 0.472, 0.053),
                (0.012, 0.477, 0.061),
                (0.015, 0.496, 0.052),
                (0.013, 0.501, 0.037),
                (0.019, 0.51, 0.041),
                (0.026, 0.538, 0.015),
            ]
        ],
        leather,
        parent,
        0.56,
    )
    # Gather the four leather panels towards the gear lever. The wide fold on
    # the driver's side falls away from the tighter pleat on the far side.
    for index, vertex in enumerate(boot.data.vertices):
        row, column = divmod(index, 32)
        t = row / 8
        bulge = sin(pi * t)
        a = column * tau / 32
        fold = sin(3 * a - 1.8 * t) + 0.55 * cos(5 * a + 2 * t)
        vertex.co.x += 0.005 * bulge * fold * cos(a)
        vertex.co.y += 0.004 * bulge * (fold * sin(a) + 0.7)
        vertex.co.z += 0.007 * bulge * sin(2 * a - 1.5 * t)
    boot.data.update()
    for i in (4, 12, 20, 28):
        tube(
            "Gaiter welt",
            [boot.data.vertices[i + 32 * j].co for j in range(9)],
            0.0009,
            thread,
            parent,
            segments=6,
        )
    x += 0.026
    cyl("Shift collar", (x, 0, 0.544), 0.014, 0.026, aluminum, segments=24, parent=parent)
    sphere("Shift knob", (x, 0, 0.574), (0.029, 0.029, 0.031), leather, parent, 32)
    tube("Shift knob ring", outline(x, 0, 0.600, 0.016, 0.016, 1), 0.0012, aluminum, parent, True)
    cyl("Knob insert", (x, 0, 0.602), 0.016, 0.0066, black, segments=32, bevel=0.001, parent=parent)
    for i in (-1, 0, 1):
        tube(
            "Shift gate",
            [(x - 0.005, i * 0.008, 0.6056), (x + 0.005, i * 0.008, 0.6056)],
            0.0005,
            white,
            parent,
        )
    tube("Neutral", [(x, -0.008, 0.6056), (x, 0.008, 0.6056)], 0.0005, white, parent)
    for sign, row in [(-1, "135"), (1, "24R")]:
        for i, digit in enumerate(row):
            label(digit, (x + 0.009 * sign, (i - 1) * 0.008, 0.6056), 0.005, white, parent, -pi / 2)


def doors(side):
    from body import belt as beltline
    from body import pillar_y

    for front, left, right in [(True, -0.839, 0.228), (False, 0.235, 1.13)]:
        parent = ("Front" if front else "Rear") + " door card " + ("L" if side < 0 else "R")
        high = beltline(left)
        mid = (left + right) * 0.5
        width = right - left
        # The rear wheel tub projects into the lower rear door.
        end = right if front else 0.893
        box(
            "Lower door",
            ((left + end) / 2, side * 0.753, 0.478),
            (end - left, 0.1, 0.482),
            navy,
            0.029,
            parent,
        )
        box(
            "Window ledge",
            (mid, side * 0.754, high - 0.113),
            (width, 0.112, 0.225),
            navy,
            0.027,
            parent,
        )
        box(
            "Leather door inset",
            (mid, side * 0.694, 0.736),
            (width - 0.094, 0.028, 0.132),
            hide,
            0.013,
            parent,
        )
        box(
            "Door capping",
            (mid, side * 0.696, 0.826),
            (width - 0.041, 0.018, 0.032),
            walnut,
            0.007,
            parent,
        )
        box(
            "Bright line",
            (mid, side * 0.687, 0.811),
            (width - 0.052, 0.004, 0.003),
            aluminum,
            parent=parent,
        )
        box(
            "Padded armrest",
            (mid, side * 0.676, 0.623),
            (width * 0.68, 0.081, 0.067),
            navy,
            0.026,
            parent,
        )
        lever = left + 0.482 if front else left + 0.176
        box(
            "Handle recess",
            (lever, side * 0.676, 0.775),
            (0.145, 0.022, 0.05),
            black,
            0.010,
            parent,
        )
        tube(
            "Release lever",
            [
                (lever + dx, side * y, 0.775)
                for dx, y in [(-0.055, 0.672), (-0.041, 0.656), (-0.023, 0.653), (0.045, 0.658)]
            ],
            0.007,
            chrome,
            parent,
        )
        # The pull bends away from the door card, leaving room for a hand behind it.
        base = mid + (0.063 if front else -0.014)
        tube(
            "Door pull",
            [
                (base + dx, side * d, z)
                for dx, d, z in [
                    (0.144, 0.668, 0.62),
                    (0.136, 0.636, 0.633),
                    (0.113, 0.628, 0.656),
                    (0.007, 0.628, 0.733),
                    (-0.014, 0.643, 0.749),
                    (-0.024, 0.682, 0.757),
                ]
            ],
            0.016,
            navy,
            parent,
            segments=14,
        )
        driver = side < 0 and front
        count = 2 if driver else 1
        switch = mid - (0.124 if front else 0.148)
        box(
            "Control panel",
            (switch, side * 0.669, 0.658),
            (0.085 if driver else 0.052, 0.072, 0.01),
            leather,
            0.004,
            parent,
        )
        for row in range(count):
            for i in range(count):
                px = switch + (i - (count - 1) * 0.5) * 0.037
                py = side * (0.669 + (row - (count - 1) * 0.5) * 0.031)
                box(
                    "Electric window",
                    (px, py, 0.666),
                    (0.029, 0.026, 0.014),
                    black,
                    0.004,
                    parent,
                    rot=(0, 0, -0.045),
                )
                tube(
                    "Switch icon",
                    [
                        (px + dx, py + dy, 0.6734)
                        for dx, dy in [
                            (-0.004, -0.004),
                            (-0.004, 0.003),
                            (0.003, 0.005),
                            (0.003, -0.004),
                        ]
                    ],
                    0.00049,
                    ink,
                    parent,
                    True,
                )
        if driver:
            cyl(
                "Mirror dial",
                (switch - 0.071, side * 0.664, 0.666),
                0.018,
                0.031,
                leather,
                "Z",
                24,
                0.004,
                parent,
            )
            box(
                "Mirror mark",
                (switch - 0.081, side * 0.664, 0.682),
                (0.006, 0.0016, 0.001),
                ink,
                parent=parent,
            )

        box(
            "Map pocket",
            (mid + 0.058, side * 0.68, 0.417),
            (0.45, 0.069, 0.108),
            navy,
            0.028,
            parent,
        )
        box(
            "Map pocket opening",
            (mid + 0.058, side * 0.676, 0.468),
            (0.394, 0.043, 0.008),
            rubber,
            0.003,
            parent,
        )
        cyl(
            "Door speaker",
            (left + 0.168, side * 0.698, 0.433),
            0.077,
            0.01,
            black,
            "Y",
            32,
            0.003,
            parent,
        )
        for row in range(-8, 9):
            half = (0.071**2 - (0.008 * row) ** 2) ** 0.5
            box(
                "Grille bar",
                (left + 0.168, side * 0.692, 0.433 + 0.008 * row),
                (half * 2, 0.002, 0.003),
                leather,
                parent=parent,
            )
        tube(
            "Window channel",
            [(x, side * 0.758, beltline(x) - 0.004) for x in (left, mid, right)],
            0.009,
            black,
            parent,
        )
    parent = "Shoulder belts"
    rail = [
        (0.271, side * (pillar_y(z, 0.271) - 0.044), z)
        for z in (0.708, 0.915, 1.05, 1.16, 1.263, 1.281)
    ]
    tube("B pillar", rail, 0.034, navy, parent, segments=16)
    tube(
        "Belt hanger",
        [(0.26, side * 0.622, 1.135), (0.26, side * 0.663, 1.135)],
        0.021,
        black,
        parent,
    )
    box(
        "Seat belt",
        (0.259, side * 0.64, 0.802),
        (0.044, 0.006, 0.641),
        belt,
        0.002,
        parent,
        (side * 0.031, 0, 0),
    )


def ceiling():
    from body import ROOF, canopy, pillar_y, profile, sheet, steps

    parent = "Roof lining"
    # Continue the dash into the lower windshield frit. The scuttle and wiper
    # pivots stay with the cabin when the exterior is culled in first person.
    sheet(
        "Lower windscreen mask",
        [
            [
                canopy(x, t, h)
                for x, h in [
                    (-0.838, -0.091),
                    (-0.838, -0.013),
                    (-0.829, -0.005),
                    (-0.815, -0.004),
                    (-0.793, -0.010),
                    (-0.773, -0.046),
                ]
            ]
            for t in steps(-0.99, 0.99, 50)
        ],
        rubber,
        parent,
        flip=True,
    )
    for y in (-0.168, 0.601):
        x, y, z = canopy(-0.831, y / pillar_y(profile(ROOF, -0.831)))
        cyl("Wiper spindle", (x, y, z - 0.004), 0.013, 0.028, black, "Z", 16, 0.002, parent)
    sheet(
        "Tinted roof panel",
        [[canopy(x, t, -0.019) for t in steps(-0.62, 0.62, 20)] for x in steps(-0.11, 0.375, 16)],
        mat("Moonroof tint", "#19242c", 0.42, 0.16),
        parent,
        flip=True,
    )
    for left, right, start, end in [
        (-0.194, -0.086, -0.986, 0.986),
        (0.36, 0.90, -0.986, 0.986),
        (-0.086, 0.36, -0.986, -0.576),
        (-0.086, 0.36, 0.576, 0.986),
    ]:
        rows = [
            [canopy(x, t, -0.032) for t in steps(start, end, 14)] for x in steps(left, right, 15)
        ]
        sheet("Headliner", rows, lining, parent, flip=True)
    for side in (-1, 1):
        # Triangular sail trim inside the mirror base.
        loft(
            "Mirror sail",
            [
                (-0.669, side * 0.74, 0.847, 0.119, 0.024),
                (-0.669, side * 0.74, 0.877, 0.119, 0.024),
                (-0.666, side * 0.733, 0.892, 0.103, 0.019),
                (-0.635, side * 0.724, 0.947, 0.043, 0.014),
                (-0.613, side * 0.718, 0.992, 0.007, 0.009),
            ],
            leather,
            parent,
            0.4,
        )
        sheet(
            "Windscreen pillar seam",
            [
                [
                    canopy(x, side * t, h)
                    for t, h in [(0.921, -0.022), (0.959, -0.043), (0.994, -0.035), (1.005, -0.033)]
                ]
                for x in steps(-0.834, -0.172, 26)
            ],
            rubber,
            parent,
            flip=side > 0,
        )
        tube(
            "A pillar cover",
            [canopy(x, side * 0.945, -0.048) for x in steps(-0.831, -0.173, 26)],
            0.026,
            lining,
            parent,
            segments=16,
        )
        tube(
            "Roof rail padding",
            [canopy(x, side * 0.945, -0.033) for x in steps(-0.179, 1.609, 36)],
            0.026,
            lining,
            parent,
            segments=12,
        )
        box(
            "Visor",
            (-0.106, side * 0.345, 1.259),
            (0.158, 0.373, 0.025),
            lining,
            0.011,
            parent,
            (0, -0.20, 0),
        )
        for x in (0.055, 0.677):
            tube(
                "Assist handle",
                [
                    (x + dx, side * 0.516, z - 0.027)
                    for dx, z in [
                        (-0.086, 1.302),
                        (-0.081, 1.279),
                        (-0.06, 1.274),
                        (0.06, 1.274),
                        (0.081, 1.279),
                        (0.086, 1.302),
                    ]
                ],
                0.009,
                lining,
                parent,
            )
    box("Overhead console", (-0.129, 0, 1.254), (0.125, 0.228, 0.037), navy, 0.016, parent)
    box("Courtesy lamp", (-0.13, 0, 1.234), (0.061, 0.138, 0.009), lining, 0.004, parent)
    parent = "Rear-view mirror"
    tube(
        "Mirror arm",
        [(-0.353, 0, 1.241), (-0.267, 0, 1.206), (-0.247, 0, 1.175)],
        0.014,
        black,
        parent,
    )
    box(
        "Mirror case",
        (-0.244, 0, 1.174),
        (0.033, 0.244, 0.074),
        leather,
        0.016,
        parent,
        (0, 0, -0.219),
    )
    box(
        "Mirror glass",
        (-0.227, -0.004, 1.174),
        (0.004, 0.227, 0.059),
        mat("Rear-view silver", "#71828b", 0.93, 0.12),
        0.002,
        parent,
        (0, 0, -0.219),
    )


def build():
    box("Carpet", (0, 0, 0.234), (1.771, 1.556, 0.061), nap, 0.021, "Floor")
    box("Toe board", (-0.821, 0, 0.562), (0.083, 1.49, 0.641), nap, 0.024, "Floor")
    for side in (-1, 1):
        box("Footwell", (-0.5, side * 0.38, 0.268), (0.56, 0.46, 0.009), mats, 0.004, "Floor")
        front_seat(side * 0.38)
        doors(side)
    rear_seat()
    dashboard()
    steering()
    transmission()
    gauges()
    ceiling()
