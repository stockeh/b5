"""B5 front and rear bodywork. All end panels follow the body loft at their seams."""

from math import cos, pi, sin, sqrt

import bpy
from body import NOSE_CROWN, TRIM, belt, boot_edge, ease, side_width
from parts import black, box, chrome, cyl, group, mat, mesh, paint, sphere, tube
from plate_text import CENTRES, SERIAL


def span(a, b, count):
    return [a + (b - a) * i / count for i in range(count + 1)]


def surface(name, rows, material, parent, normal, smooth=True):
    width = len(rows[0])
    faces = []
    for j in range(len(rows) - 1):
        for i in range(width - 1):
            v = i + j * width
            face = (v, v + 1, v + width + 1, v + width)
            faces.append(face if normal > 0 else face[::-1])
    return mesh(name, [p for row in rows for p in row], faces, material, parent, smooth=smooth)


def bonnet_lip(y):
    # Between the lamps the bottom of the bonnet rolls below the bumper seam.
    u = min(1, max(0, (abs(y) - 0.265) / 0.086))
    return 0.023 * (1 - u * u * (3 - 2 * u))


def front(y, t, offset=0):
    # y is the transverse coordinate on the hood edge. t runs from bumper to hood.
    u = abs(y) / 0.822
    x = -2.152 + 0.09 * u**2 + 0.202 * u**12 - 0.043 * (1 - t) * (1 - u**12)
    x -= 0.009 * (t**4 - t**15) * (1 - u**8)
    return (
        x - offset,
        y * side_width(-1.86, 0.58 + 0.122 * t) / 0.822,
        0.58 + t * (0.122 + NOSE_CROWN * (1 - u**3)) - bonnet_lip(y) * (1 - t),
    )


def rear(y, t, offset=0):
    u = abs(y) / 0.822
    # Raked rear face tucked under the lip. At the outer return the lamp and
    # bumper meet the same transverse section of the quarter panel.
    x = boot_edge(u) + 0.055 * (1 - t) * (1 - u**8)
    x += 0.009 * sin(pi * t) * (1 - u**12)
    z = 0.56 + t * (belt(1.975) - 0.56)
    return x + offset, y * side_width(1.975, z) / 0.822, z


def rings(parent, x, z, radius, gauge, direction):
    # Alternate the depth of each arc at the two intersections with its neighbor.
    for index in range(4):
        y = (index - 1.5) * radius * 1.56
        rake = 0.22 if direction < 0 else 0
        tube(
            "Interlocking ring",
            [
                (
                    x + rake * radius * sin(a) + direction * gauge * 0.66 * sin(2 * a),
                    y + radius * cos(a),
                    z + radius * sin(a),
                )
                for a in span(0, 2 * pi, 48)[:-1]
            ],
            gauge,
            chrome,
            parent,
            cyclic=True,
            segments=12,
        )


def lettering(parent, text, position, width, height, material, direction=1, depth=0.001):
    font = bpy.data.curves.new(text, "FONT")
    font.body = text
    font.align_x = "CENTER"
    font.align_y = "CENTER"
    font.extrude = depth
    font.bevel_depth = 0.00025 if depth else 0
    font.bevel_resolution = 1
    font.resolution_u = 4
    label = bpy.data.objects.new(text, font)
    bpy.context.collection.objects.link(label)
    label.rotation_euler = (pi / 2, 0, direction * pi / 2)
    label.location = position
    label.parent = parent
    font.materials.append(material)
    bpy.context.view_layer.update()
    label.scale = (width / label.dimensions.x, height / label.dimensions.y, 1)
    data = bpy.data.meshes.new_from_object(label)
    badge = bpy.data.objects.new(text + " lettering", data)
    bpy.context.collection.objects.link(badge)
    badge.parent = parent
    badge.matrix_basis = label.matrix_basis
    bpy.data.objects.remove(label, do_unlink=True)
    bpy.data.curves.remove(font)
    return badge


def plate(direction, x, z, parent):
    plate_group = group("Front plate" if direction < 0 else "Rear plate", parent)
    ink = mat("Evergreen ink", "#12302c", 0.05, 0.32)
    enamel = mat("Reflective enamel", "#ddded5", 0.28, 0.32)
    box(
        "Plate holder",
        (x - direction * 0.004, 0, z),
        (0.019, 0.329, 0.179),
        black,
        0.008,
        plate_group,
    )
    surface(
        "Colorado",
        [
            [(x + 0.011 * direction, y, z + h) for y in span(-0.152, 0.152, 24)]
            for h in span(-0.075, 0.075, 12)
        ],
        enamel,
        plate_group,
        direction,
    )

    # Colorado's mountain silhouette.
    edge = [
        (-0.15, 0.034),
        (-0.133, 0.038),
        (-0.122, 0.05),
        (-0.105, 0.045),
        (-0.071, 0.058),
        (-0.059, 0.049),
        (-0.032, 0.058),
        (0.002, 0.042),
        (0.025, 0.046),
        (0.049, 0.04),
        (0.092, 0.06),
        (0.106, 0.048),
        (0.116, 0.054),
        (0.142, 0.039),
        (0.15, 0.04),
    ]
    surface(
        "Front Range",
        [
            [(x + 0.013 * direction, y, z + (h if row == 0 else 0.074)) for y, h in edge]
            for row in range(2)
        ],
        ink,
        plate_group,
        direction,
    )
    # Raised dark license surround with the three-color stripe and low shop tab.
    for v in (-1, 1):
        box(
            "Frame edge",
            (x + direction * 0.015, v * 0.154, z),
            (0.009, 0.011, 0.158),
            black,
            0.003,
            plate_group,
        )
        box(
            "Frame lip",
            (x + direction * 0.015, 0, z + v * 0.076),
            (0.009, 0.309, 0.011),
            black,
            0.003,
            plate_group,
        )
    for index, color in enumerate(("#f4a132", "#d52236", "#eeece2")):
        box(
            "Frame stripe",
            (x + direction * 0.021, direction * (index - 1) * 0.03, z + 0.076),
            (0.003, 0.03, 0.01),
            mat("Stripe " + color, color),
            0.001,
            plate_group,
        )
    if direction > 0:
        lettering(
            plate_group,
            "COLORADO",
            (x + 0.014, 0, z - 0.059),
            0.133,
            0.015,
            ink,
            depth=0.0003,
        )
        box(
            "Tag",
            (x + 0.014, 0.121, z - 0.057),
            (0.002, 0.041, 0.023),
            mat("Red tag", "#cf111a"),
            0.001,
            plate_group,
        )
    for center, letter in zip(CENTRES, SERIAL, strict=True):
        pos = (x + 0.014 * direction, direction * center / 1000, z - 0.002)
        if letter == "-":
            box("Registration dash", pos, (0.0018, 0.016, 0.007), ink, 0.0006, plate_group)
            continue
        glyph = lettering(
            plate_group, letter, pos, 0.033 if letter == "M" else 0.029,
            0.077, ink, direction, 0.0007,
        )
        # Keep the plate's T separate from the chrome 1.8T rear badge.
        glyph.name = "Registration glyph " + letter
    tab_width = 0.176 if direction < 0 else 0.076
    box(
        "Frame tab",
        (x + direction * 0.021, -direction * 0.042, z - 0.071),
        (0.008, tab_width, 0.03),
        black,
        0.003,
        plate_group,
    )
    lettering(
        plate_group,
        "berg",
        (x + 0.026 * direction, -direction * 0.042, z - 0.068),
        0.059,
        0.022,
        enamel,
        direction,
        0.0004,
    )
    for y in (-0.09, 0.09):
        for h in (-0.059, 0.058):
            cyl(
                "Plate fastener",
                (x + 0.015 * direction, y, z + h),
                0.006,
                0.004,
                chrome,
                "X",
                16,
                0.001,
                plate_group,
            )
    if direction > 0:
        for part in plate_group.children:
            part.location.x -= x
            part.location.z -= z
        plate_group.location = (x, 0, z)
        plate_group.rotation_euler.y = -0.28


def grille():
    hood = group("Grille", "Hood")
    rubber = mat("Grille cavity", "#050608", 0, 0.68)
    graphite = mat("Grille louvre", "#27292c", 0.53, 0.42)
    trim = mat("Anodized edge", "#6c7179", 0.77, 0.29)

    # Outer edge is directly under the hood crease. Rolled chrome gasket surrounds
    # a recessed field so the radiator core remains visible through the slats.
    def half(t):
        return 0.327 + 0.042 * t - 0.021 * (1 - t) ** 9 + 0.018 * t**12

    def opening(t):
        return (
            0.291
            + 0.042 * t
            - 0.026 * (max(0, 1 - (t - 0.106) / 0.109) ** 3 + max(0, 1 - (0.863 - t) / 0.087) ** 3)
        )

    def edge(t):
        return front(opening(t), t, 0.005)

    for s in (-1, 1):
        rows = [
            [front(s * y, t) for y in span(opening(t), half(t), 6)] for t in span(0.106, 0.863, 36)
        ]
        surface("Bonnet return", rows, paint, hood, -s)
        for t0, t1 in [(0, 0.106), (0.863, 1)]:
            surface(
                "Bonnet moulding",
                [[front(s * y, t) for y in span(0, half(t), 30)] for t in span(t0, t1, 5)],
                paint,
                hood,
                -s,
            )
        tube(
            "Bonnet shut line",
            [front(s * half(t), t) for t in span(0, 1, 18)],
            0.0026,
            rubber,
            hood,
        )
        for t in (0.106, 0.863):
            tube(
                "Chrome bezel",
                [front(s * y, t, 0.005) for y in span(0, opening(t), 24)],
                0.009,
                chrome,
                hood,
                segments=12,
            )
        tube(
            "Chrome return",
            [(x, s * y, z) for x, y, z in map(edge, span(0.106, 0.863, 48))],
            0.009,
            chrome,
            hood,
            segments=12,
        )
        surface(
            "Bezel reveal",
            [
                [front(s * opening(t), t, d) for d in (-0.034, 0.004)]
                for t in span(0.106, 0.863, 36)
            ],
            graphite,
            hood,
            1,
        )
    for t in (0.106, 0.863):
        surface(
            "Bezel shelf",
            [[front(y, t, d) for y in span(-opening(t), opening(t), 32)] for d in (-0.034, 0.004)],
            graphite,
            hood,
            1,
        )
    for i in range(-6, 7):
        y = i * 0.048
        tube(
            "Radiator grille upright",
            [front(y, t, -0.021) for t in (0.123, 0.846)],
            0.0035,
            rubber,
            hood,
        )
    for t in (0.252, 0.408, 0.564, 0.72):
        rows = [
            [front(y, t + h, d) for y in span(-opening(t), opening(t), 40)]
            for h, d in (
                (-0.034, -0.03),
                (-0.018, -0.008),
                (0.009, -0.006),
                (0.03, -0.026),
            )
        ]
        surface("Slat", rows, graphite, hood, -1)
        tube(
            "Louvre polished edge",
            [front(y, t + 0.004, -0.006) for y in span(-opening(t), opening(t), 32)],
            0.0024,
            trim,
            hood,
        )
    rings(hood, -2.181, 0.642, 0.047, 0.0069, -1)
    box("Grille emblem", (-2.17, 0.218, 0.614), (0.012, 0.092, 0.02), black, 0.003, hood)
    lettering(hood, "quattro", (-2.177, 0.218, 0.614), 0.081, 0.012, chrome, -1)


def headlamps(s):
    lamp = group("Left headlight" if s < 0 else "Right headlight")
    dark = mat("Lamp pocket", "#17191f", 0.4, 0.24)
    amber = mat("Indicator bulb", "#b77f51", 0.65, 0.19, emission=0.12)
    mirror = mat("Headlight silvering", "#cdcec8", 0.91, 0.165, emission=0.06)
    lens = mat("Lens crystal", "#b8b8ae", 0.095, 0.12, 0.54)
    smoked = mat("Lens smoke", "#1a1b21", 0.10, 0.12, 0.71)
    warm = mat("Halogen", "#fffcec", 0.02, 0.11, emission=6)
    city = mat("City bulb", "#ffb451", 0.05, 0.16, emission=3)
    high = mat("High beam", "#ece1ca", 0.81, 0.28, emission=0.19)

    def inner(t):
        return 0.327 + 0.042 * t - 0.021 * (1 - t) ** 9 + 0.018 * t**12

    def outer(t):
        return 0.815 - 0.011 * t**2 - 0.071 * t**8 - 0.006 * (1 - t) ** 10

    def corner(t):
        return 0.642 + 0.019 * t

    # The pressed lens tucks under the top edge of the hood. The bottom
    # corner is rounded off just above the dip in the bumper.
    def leading(t):
        return inner(t) + 0.025 * t**14 + 0.034 * (1 - t) ** 14

    surface(
        "Lamp surround",
        [
            [front(s * y, t, 0.003) for y in span(inner(t), leading(t) + 0.0001, 6)]
            for t in span(0, 1, 44)
        ],
        paint,
        lamp,
        -s,
    )

    # Painted surround above the curved corner lamp, and darkened reflector backing.
    surface(
        "Wing tip",
        [[front(s * y, t) for y in span(outer(t), 0.822, 20)] for t in span(0, 1, 24)],
        paint,
        lamp,
        -s,
    )
    surface(
        "Lamp body",
        [[front(s * y, t, -0.036) for y in span(inner(t), outer(t), 60)] for t in span(0, 1, 24)],
        dark,
        lamp,
        -s,
    )
    for y_at in (leading, corner, outer):
        surface(
            "Lens reveal",
            [[front(s * y_at(t), t, d) for d in (-0.038, 0.001)] for t in span(0, 1, 36)],
            dark,
            lamp,
            s,
        )
        tube(
            "Sealing strip",
            [front(s * y_at(t), t, 0.001) for t in span(0, 1, 36)],
            0.004,
            dark,
            lamp,
        )
    for t in (0, 1):
        tube(
            "Lamp trim",
            [front(s * y, t) for y in span(leading(t), outer(t), 64)],
            0.005,
            dark,
            lamp,
        )
        surface(
            "Lamp wall",
            [[front(s * y, t, d) for y in span(leading(t), outer(t), 64)] for d in (-0.037, 0)],
            dark,
            lamp,
            s,
        )

    surface(
        "Headlamp seal",
        [
            [front(s * y, t, -0.001) for y in span(inner(t) - 0.003, leading(t) + 0.002, 3)]
            for t in span(0, 1, 24)
        ],
        dark,
        lamp,
        -s,
    )

    # The outboard corner narrows toward the tip of the wing.
    def housing(y, t, u):
        x, yp, z = front(s * y, t, -0.035)
        return (x + (-1.975 - x) * u, yp, z)

    for y_at in (inner, corner):
        surface(
            "Housing wall",
            [[housing(y_at(t), t, u) for u in (0, 1)] for t in span(0, 1, 18)],
            dark,
            lamp,
            s,
        )
    for t in (0, 1):
        surface(
            "Housing cover",
            [[housing(y, t, u) for y in span(inner(t), corner(t), 20)] for u in (0, 1)],
            dark,
            lamp,
            s,
        )
    surface(
        "Headlamp housing",
        [[housing(y, t, 1) for y in span(inner(t), corner(t), 20)] for t in span(0, 1, 18)],
        dark,
        lamp,
        s,
    )
    for y in (0.439, 0.628):
        cyl(
            "Lamp access cap",
            (-1.972, s * y, 0.648),
            0.051,
            0.036,
            black,
            "X",
            32,
            0.005,
            lamp,
        )
        cyl(
            "Beam adjuster",
            (-2.013, s * y, 0.699),
            0.011,
            0.017,
            black,
            "Z",
            12,
            0.002,
            lamp,
        )
    # The free-form high beam reflector surrounds the round low beam projector.
    for y0, width, height, bulb in (
        (0.426, 0.078, 0.402, high),
        (0.576, 0.069, 0.412, warm),
        (0.716, 0.044, 0.346, amber),
    ):
        rows = []
        for r in span(0.13, 1, 11):
            row = []
            for a in span(0, 2 * pi, 56):
                power = 5 if bulb == high else 2
                scale = r / (abs(cos(a)) ** power + abs(sin(a)) ** power) ** (1 / power)
                t = 0.51 + height * scale * sin(a)
                y = y0 + width * scale * cos(a) + 0.031 * (t - 0.5)
                # Prismatic steps in the deep inner reflector change where the
                # showroom light catches it as the camera moves.
                step = 0.0025 * sin(13 * a) * r if bulb == high else 0
                row.append(front(s * y, t, -0.033 + 0.026 * r * r + step))
            rows.append(row)
        finish = mirror if bulb != amber else mat("Corner housing", "#38383c", 0.79, 0.19)
        surface("Reflector bowl", rows, finish, lamp, s, smooth=False)
        sphere(
            "Bulb",
            front(s * y0, 0.51, -0.019),
            (0.012, 0.015, 0.016),
            bulb,
            lamp,
            segments=24,
        )
        tube("Reflector rim", rows[-1], 0.0015, chrome, lamp)
    # The moulded glass envelope follows the sloped lens plane.
    for radius, gauge, finish in (
        (0.047, 0.0026, chrome),
        (0.042, 0.0015, dark),
        (0.036, 0.001, chrome),
    ):
        tube(
            "Projector bezel",
            [
                front(
                    s * (0.582 + radius * cos(a)),
                    0.511 + radius * sin(a) / 0.14,
                    -0.007,
                )
                for a in span(0, 2 * pi, 48)[:-1]
            ],
            gauge,
            finish,
            lamp,
            cyclic=True,
        )
    for h in (0.09, 0.13, 0.17, 0.83, 0.87):
        tube(
            "Striped side reflector",
            [front(s * y, h, -0.006) for y in span(0.388, 0.493, 20)],
            0.0011,
            chrome,
            lamp,
            segments=5,
        )
    for h in (0.12, 0.19, 0.24, 0.73, 0.79, 0.85):
        tube(
            "Indicator flutes",
            [front(s * y, h, -0.008) for y in span(0.68, 0.745, 15)],
            0.0014,
            chrome,
            lamp,
            segments=5,
        )
    glass = mat("Lens projector", "#eff9ff", 0.23, 0.08, 0.28)
    rows = [
        [
            front(
                s * (0.582 + r * cos(a)),
                0.511 + r * sin(a) / 0.14,
                0.002 - 0.01 * (r / 0.035) ** 2,
            )
            for a in span(0, 2 * pi, 44)
        ]
        for r in span(0.001, 0.035, 10)
    ]
    surface("Projector lens", rows, glass, lamp, s)
    sphere(
        "Parking lamp",
        front(s * 0.526, 0.215, -0.005),
        (0.008, 0.009, 0.01),
        city,
        lamp,
        segments=20,
    )
    for start, end, cover, count in (
        (leading, corner, lens, 75),
        (corner, outer, smoked, 39),
    ):
        # Fine optical flutes are formed in the glass itself, fading to clear
        # over the main projector. No opaque lines over the reflectors.
        rows = []
        for t in span(0, 1, 19):
            row = []
            for i, y in enumerate(span(start(t), end(t), count)):
                flute = 0.00094 if cover == smoked else 0.00082 * max(0.41, 1 - t * 1.75)
                row.append(front(s * y, t, 0.002 + 0.005 * sin(pi * t) + flute * (i % 2)))
            rows.append(row)
        surface("Pressed glass", rows, cover, lamp, -s, smooth=False)


def tail():
    boot = group("Decklid")
    recess = mat("Tail recess", "#0c0d0d", 0.3, 0.33)
    red = mat("Red prismatic reflector", "#dc0616", 0.29, 0.18, emission=0.28)
    stop = mat("Stop light", "#ff0610", 0.18, 0.17, emission=0.94)
    upper = mat("Upper tail reflector", "#9a1018", 0.28, 0.18, emission=0.11)
    red_dark = mat("Bordeaux reflector", "#800510", 0.33, 0.17, emission=0.07)
    crystal = mat("Clear reversing reflector", "#d2d0c8", 0.51, 0.21)
    light = mat("Lens ruby", "#e70111", 0.23, 0.12, 0.34)
    clear = mat("Lens reversing", "#e5e0de", 0.27, 0.10, 0.29)

    def seam(t):
        return 0.46 + 0.077 * t**1.55

    def contour(y, t):
        # Wide Euro recess with a short Colorado plate on a separate plinth.
        edge = 0.285 + 0.026 * t
        bevel = min(
            1,
            max(0, (edge - abs(y)) / 0.03),
            max(0, (t - 0.174) / 0.065),
            max(0, (0.984 - t) / 0.168),
        )
        return rear(y, t, -0.043 * bevel)

    surface(
        "Boot panel",
        [[contour(y, t) for y in span(-seam(t), seam(t), 140)] for t in span(0, 1, 44)],
        paint,
        boot,
        1,
    )
    for s in (-1, 1):
        tube(
            "Boot shut line",
            [rear(s * seam(t), t, 0.001) for t in span(0, 1, 24)],
            0.0018,
            recess,
            boot,
        )
        for a, b in ((0, 0.19), (0.989, 1)):
            surface(
                "Rear quarter",
                [[rear(s * y, t) for y in span(seam(t), 0.822, 48)] for t in span(a, b, 6)],
                paint,
                boot,
                s,
            )
        lamp = group("Left tail lamp" if s < 0 else "Right tail lamp")
        tube(
            "Lower quarter joint",
            [rear(s * 0.822, t) for t in span(0, 0.19, 6)],
            0.0015,
            recess,
            boot,
        )

        def edge(t):
            # Continue past the rear face along the side. A rounded rectangle
            # gives the lens its almost vertical, softly radiused leading edge.
            v = (t - 0.5895) / 0.3995
            return 0.824 + 0.064 * sqrt(max(0, 1 - v**4))

        def wrap(y, t, depth):
            # Offset each layer outward as the surface normal turns through
            # the corner. This keeps the prisms entirely behind the lens.
            side = 1 if y > 0 else -1
            x, yp, z = rear(side * min(0.822, abs(y)), t)
            if abs(y) > 0.822:
                x -= abs(y) - 0.822
                yp = side * side_width(x, z)
            a = ease((abs(y) - 0.706) / 0.116) * pi / 2
            return x + depth * cos(a), yp + side * depth * sin(a), z

        for y_at in (seam, edge):
            tube(
                "Lamp gasket",
                [wrap(s * y_at(t), t, 0.004) for t in span(0.19, 0.989, 48)],
                0.0024,
                recess,
                lamp,
            )
        for t in (0.19, 0.989):
            tube(
                "Lamp gasket",
                [wrap(s * y, t, 0.004) for y in span(seam(t), edge(t), 42)],
                0.0024,
                recess,
                lamp,
            )

        for a, b, base, glass in (
            (0.19, 0.445, stop, light),
            (0.445, 0.589, crystal, clear),
            (0.589, 0.779, red_dark, light),
            (0.779, 0.989, upper, light),
        ):
            for start, end, back, cover in (
                (seam, lambda t: 0.747, base, glass),
                (lambda t: 0.747, edge, red, light),
            ):
                rows = []
                samples = [a + (b - a) * (1 - cos(v)) / 2 for v in span(0, pi, 12)]
                for j, t in enumerate(samples):
                    row = []
                    for i, y in enumerate(span(start(t), end(t), 36)):
                        if back == stop:
                            offset = 0.001 + 0.004 * (j % 2)
                        elif back == crystal:
                            offset = 0.001 + 0.002 * (i % 2 + j % 2)
                        else:
                            offset = 0.002 + 0.001 * (i % 2)
                        row.append(wrap(s * y, t, offset))
                    rows.append(row)
                surface("Prism array", rows, back, lamp, s, smooth=False)
                surface(
                    "Lamp lens",
                    [[wrap(s * y, t, 0.006) for y in span(start(t), end(t), 36)] for t in samples],
                    cover,
                    lamp,
                    s,
                )
                for t in span(a, b, 5 if back == stop else 1)[:-1]:
                    tube(
                        "Lens striation",
                        [wrap(s * y, t, 0.005) for y in span(start(t), end(t), 24)],
                        0.0018,
                        chrome if back == crystal else back,
                        lamp,
                        segments=4,
                    )
    tube(
        "Deck seal",
        [rear(y, 0.009) for y in span(-0.46, 0.46, 36)],
        0.0025,
        recess,
        boot,
    )
    tube(
        "Decklid crease",
        [rear(y, 0.191, 0.001) for y in span(-0.451, 0.451, 72)],
        0.0025,
        paint,
        boot,
    )
    rings(boot, 2.099, 0.872, 0.026, 0.0033, 1)
    box("Tailgate grip backing", (2.087, 0, 0.795), (0.045, 0.531, 0.038), paint, 0.006, boot)
    box("Plate plinth", (2.090, 0, 0.696), (0.034, 0.312, 0.159), black, 0.004, boot, (0, -0.28, 0))
    box("Tailgate grip", (2.108, 0, 0.795), (0.026, 0.545, 0.042), paint, 0.009, boot)
    cyl("Trunk lock", (2.123, 0, 0.793), 0.012, 0.004, chrome, "X", 24, 0.001, boot)
    box("Keyway", (2.126, 0, 0.793), (0.002, 0.002, 0.012), recess, 0.0005, boot)
    plate(1, 2.108, 0.696, boot)
    for y, label, w, h in (
        (-0.414, "A", 0.052, 0.04),
        (-0.362, "4", 0.043, 0.027),
        (0.393, "1.8T", 0.091, 0.034),
    ):
        # Seat each badge tangent to the crown of the decklid.
        z = 0.681 + h / 2
        t = (z - 0.56) / (belt(1.975) - 0.56)
        badge = lettering(
            boot,
            label,
            (rear(y, t)[0] + 0.0028, y, z),
            w,
            h,
            chrome,
            1,
            0.003,
        )
        badge.rotation_euler.z += 0.195 * y
        badge.rotation_euler.x -= 0.205
    box(
        "Decklid emblem",
        (2.125, 0.393, 0.67),
        (0.009, 0.083, 0.015),
        black,
        0.002,
        boot,
        (0, -0.17, 0.08),
    )
    script = lettering(boot, "quattro", (2.130, 0.393, 0.67), 0.075, 0.009, chrome)
    script.rotation_euler.z += 0.08
    script.rotation_euler.x -= 0.17


def bumper(direction):
    nose = direction == -1
    parent = group("Front bumper" if nose else "Rear bumper")
    top = 0.58 if nose else 0.56
    end = -1.86 if nose else 1.975
    center = -1.35 if nose else 1.26
    crown = 0.09 if nose else 0.065
    edge = 2.195 if nose else 2.151

    def point(y, z, extension, flare):
        u = abs(y) / 0.822
        x = edge - crown * u * u - (edge - abs(end) - crown) * u**12
        # Round the shoulder into the wing, drawing the lower apron inward.
        blend = max(0, min(1, (top - z) / 0.068))
        drop = max(0, min(1, (0.41 - z) / 0.27))
        # Keep the curved return close to the tyre as the shoulder blends into the apron.
        x -= (0.038 if nose else 0.018) * u**5 * (1 - u**7) * blend
        x += extension * (1 - 0.68 * u**12) - (0.016 if nose else 0.038) * drop**2
        width = 0.842 + flare - blend * (0.017 * u**8 + 0.022 * drop * u**3)
        height = z + (0.023 if nose else 0.048) * drop**2
        if nose:
            height -= bonnet_lip(y) * max(0, (z - 0.517) / 0.063)
        return direction * x, y * width / 0.822, height

    def skirt(s, z, extension, flare):
        x, y, _ = point(s * 0.822, z, extension, flare)
        arch = center + direction * sqrt(0.36**2 - max(0, z - 0.315) ** 2)
        w = 0.866 if z >= 0.28 else 0.85
        points = []
        for u in span(0, 1, 18):
            xp = x + (arch - x) * u
            # Exponential roll into the flat side, tangent at the corner.
            width = w - abs(y)
            yp = w - width * (1 - u) ** (3 if nose else 2.6)
            if nose:
                yp += 0.003 * sin(pi * u) ** 2
            else:
                yp -= 0.022 * ease((0.365 - z) / 0.19) * sin(pi * u) ** 2
            blend = max(0, 1 - (top - z) / 0.036)
            yp += (side_width(xp, top) - yp) * blend
            points.append(
                (
                    xp,
                    s * yp,
                    z
                    + ((0.023 if nose else 0.048) * max(0, min(1, (0.41 - z) / 0.27)) ** 2)
                    * (1 - u * u),
                )
            )
        return points

    # Height, center extension, and side flare run up from the lower air dam
    # through a small recessed horizontal seam into the painted bumper.
    if nose:
        lower = [
            (0.155, -0.095, -0.028),
            (0.161, -0.084, -0.025),
            (0.169, -0.08, -0.022),
            (0.205, -0.041, -0.008),
            (0.249, -0.003, 0.003),
            (0.265, 0.004, 0.004),
            (0.278, 0.004, 0.006),
        ]
        upper = [
            (0.278, 0.004, 0.006),
            (0.281, 0.014, 0.01),
            (0.286, 0.019, 0.013),
            (0.301, 0.025, 0.015),
            (0.398, 0.040, 0.019),
            (0.418, 0.042, 0.02),
            (0.473, 0.045, 0.021),
            (0.495, 0.044, 0.02),
            (0.512, 0.041, 0.019),
            (0.528, 0.036, 0.017),
            (0.548, 0.026, 0.012),
            (0.562, 0.016, 0.008),
            (0.575, 0.005, 0.002),
            (0.58, 0, 0),
        ]
    else:
        lower = [
            (0.19, -0.069, -0.021),
            (0.202, -0.061, -0.015),
            (0.215, -0.041, -0.011),
            (0.252, 0.027, 0.002),
            (0.268, 0.04, 0.005),
            (0.282, 0.041, 0.007),
            (0.31, 0.042, 0.008),
        ]
        upper = [
            (0.31, 0.042, 0.008),
            (0.314, 0.053, 0.012),
            (0.328, 0.059, 0.014),
            (0.376, 0.076, 0.016),
            (0.424, 0.085, 0.019),
            (0.467, 0.086, 0.021),
            (0.492, 0.080, 0.02),
            (0.512, 0.068, 0.017),
            (0.529, 0.047, 0.013),
            (0.543, 0.019, 0.008),
            (0.552, 0.003, 0.002),
            (0.56, 0, 0),
        ]

    panels = [(lower, TRIM, "Valance")]
    if nose:
        panels.extend([(upper[:4], paint, "Lower bumper"), (upper[4:], paint, "Upper bumper")])
    else:
        panels.append((upper, paint, "Bumper cover"))
    for profile, finish, name in panels:
        rows = []
        for row in profile:
            corners = [point(y, *row) for y in span(-0.822, 0.822, 132)]
            rows.append(skirt(-1, *row)[:0:-1] + corners + skirt(1, *row)[1:])
        surface(name, rows, finish, parent, direction)
    tube(
        "Bumper split",
        [point(y, top, 0, 0) for y in span(-0.822, 0.822, 144)],
        0.002,
        black,
        parent,
    )
    for s in (-1, 1):
        tube("Bumper split", skirt(s, top, 0, 0), 0.002, black, parent)
    # Close off the lower edge of the valance below the chassis.
    z, extension, flare = lower[0]
    rim = [point(y, z, extension, flare) for y in span(-0.822, 0.822, 132)]
    surface(
        "Undertray",
        [rim, [(center + 0.355 * direction, y, z) for _, y, _ in rim]],
        black,
        parent,
        -direction,
    )
    if not nose:
        for y in (-0.519, -0.438):
            # Double-walled exhaust, dark inner bore and rolled polished lip.
            rows = [
                [(x, y + r * cos(a), 0.235 + r * sin(a)) for a in span(0, 2 * pi, 40)]
                for x, r in (
                    (1.77, 0.038),
                    (2.14, 0.038),
                    (2.143, 0.037),
                    (2.144, 0.035),
                    (2.141, 0.033),
                    (2.127, 0.033),
                    (2.12, 0.033),
                )
            ]
            surface(
                "Exhaust outlet",
                rows,
                mat("Exhaust stainless", "#524e47", 0.87, 0.41),
                parent,
                1,
            )
            cyl(
                "Exhaust bore",
                (2.128, y, 0.235),
                0.033,
                0.002,
                black,
                "X",
                32,
                parent=parent,
            )
        return

    ys = span(-0.54, 0.54, 64)
    surface(
        "Bumper return",
        [
            [front(y, 0) for y in ys],
            [front(y, 0, -0.016) for y in ys],
            [(-2.023, y, 0.56) for y in ys],
        ],
        black,
        parent,
        -1,
    )
    plate(-1, -2.25, 0.432, parent)
    intake = mat("Intake shadow", "#050608", 0, 0.84)
    slat = mat("Intake ribs", "#222225", 0.13, 0.42)
    for s in (-1, 1):
        # Washer jet covers lean back with the bumper shoulder.
        box(
            "Washer cover",
            (-2.18, s * 0.504, 0.545),
            (0.06, 0.104, 0.014),
            paint,
            0.006,
            parent,
            (0, -0.64, -s * 0.13),
        )

        def opening(t):
            # Rounded ends of the outside apertures and narrow painted dividers.
            return (
                0.357 + 0.015 * t,
                0.377 + 0.015 * t,
                0.675 - 0.058 * (1 - t) ** 3 - 0.013 * t**10,
            )

        def lip(t, y, depth=0, side=s):
            return point(
                side * y,
                0.301 + 0.097 * t,
                0.025 + 0.015 * t + depth,
                0.015 + 0.004 * t,
            )

        for k in (0, 2):
            rows = []
            for t in span(0, 1, 22):
                edges = opening(t)
                a, b = (edges[0], edges[1]) if k == 0 else (edges[2], 0.822)
                row = [lip(t, y) for y in span(a, b, 24)]
                if k == 2:
                    row += skirt(s, 0.301 + 0.097 * t, 0.025 + 0.015 * t, 0.015 + 0.004 * t)[1:]
                rows.append(row)
            surface("Inlet surround", rows, paint, parent, -s)
        for outer in (True, False):

            def duct(t, u, depth, outer=outer, lip=lip, opening=opening):
                a, b, c = opening(t)
                y = b + (c - b) * u if outer else a * u
                return lip(t, y, depth)

            for u in (0, 1) if outer else (1,):
                surface(
                    "Vent end",
                    [[duct(t, u, d) for d in (-0.076, -0.012, -0.002, 0)] for t in span(0, 1, 22)],
                    slat,
                    parent,
                    s,
                )
            for t in (0, 1):
                surface(
                    "Vent return",
                    [[duct(t, u, d) for u in span(0, 1, 32)] for d in (-0.076, -0.012, -0.002, 0)],
                    slat,
                    parent,
                    s,
                )
            surface(
                "Cooling inlet",
                [[duct(t, u, -0.075) for u in span(0, 1, 32)] for t in span(0, 1, 22)],
                intake,
                parent,
                -s,
            )
            if outer and s < 0:
                core = mat("Intercooler alloy", "#bfc0bc", 0.62, 0.41)
                box(
                    "Charge cooler",
                    duct(0.44, 0.28, -0.049),
                    (0.034, 0.14, 0.087),
                    slat,
                    0.006,
                    parent,
                    (0, 0, 0.12),
                )
                for t in span(0.055, 0.78, 19):
                    tube(
                        "Heat exchanger fin",
                        [duct(t, u, -0.029) for u in (0.055, 0.489)],
                        0.00125,
                        core,
                        parent,
                        segments=5,
                    )
                for u in (0.06, 0.485, 0.62):
                    tube(
                        "Cooler support",
                        [duct(t, u + 0.06 * t, -0.025) for t in (0.025, 0.94)],
                        0.007,
                        core,
                        parent,
                    )
                tube(
                    "Cooler hose",
                    [
                        duct(t, u, -0.045)
                        for t, u in (
                            (0.23, 0.49),
                            (0.26, 0.74),
                            (0.37, 0.8),
                            (0.93, 0.82),
                        )
                    ],
                    0.019,
                    black,
                    parent,
                )
                continue
            for t in (0.213, 0.432, 0.651):
                surface(
                    "Intake blade",
                    [
                        [duct(t + h, u, d) for u in span(0, 1, 32)]
                        for h, d in (
                            (-0.035, -0.042),
                            (-0.021, -0.008),
                            (0.015, -0.008),
                            (0.035, -0.039),
                        )
                    ],
                    slat,
                    parent,
                    -s,
                )
            for u in (0.31, 0.68):
                tube(
                    "Intake upright",
                    [duct(t, u, -0.022) for t in (0, 1)],
                    0.003,
                    black,
                    parent,
                )
        for i in range(4):
            a = i * 0.153 + 0.018
            surface(
                "Lower intake",
                [
                    [point(s * y, z, d, 0.002) for y in span(a, a + 0.134, 12)]
                    for z, d in ((0.207, -0.029), (0.249, 0.003))
                ],
                intake,
                parent,
                -s,
            )


def build():
    grille()
    for s in (-1, 1):
        headlamps(s)
        bumper(s)
    tail()
