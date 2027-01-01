"""B5 running gear. Profiles are in millimeters relative to the driver's hub.

Positive offset points out of the car, toward the face of the alloy.
"""

from math import cos, pi, radians, sin, tau

import bpy
from parts import black, box, chrome, cyl, group, mat, mesh, tube

silver = mat("Avus silver powder coat", "#cdced0", 0.74, 0.245)
coat = silver.node_tree.nodes["Principled BSDF"].inputs
coat["Coat Weight"].default_value = 0.36
coat["Coat Roughness"].default_value = 0.162
turned = mat("Diamond turned lip", "#e3e1dd", 0.91, 0.21)
inner = mat("Rim barrel", "#737477", 0.77, 0.39)
alloy = mat("Centre cap alloy", "#797b80", 0.8, 0.325)
rubber = mat("Tire sidewalls", "#1a1b1d", 0.02, 0.6)
tread = mat("Tire tread", "#222324", 0, 0.71)
recess = mat("Recess shadow", "#0e0f10", 0.04, 0.65)
steel = mat("Rotor friction faces", "#a19e94", 0.81, 0.39)
oxide = mat("Hub patina", "#533729", 0.48, 0.72)
hub_face = mat("Hub mounting face", "#9c8972", 0.73, 0.48)
casting = mat("Caliper casting", "#706d61", 0.56, 0.58)
iron = mat("Hub iron", "#69513c", 0.58, 0.57)
zinc = mat("Zinc plated fasteners", "#b3ab98", 0.77, 0.42)
yellow = mat("Damper paint", "#ca901e", 0.17, 0.32)
blue = mat("Spring enamel", "#103558", 0.32, 0.32)


def radial(r, depth, angle, tangent=0):
    return (
        (r * cos(angle) - tangent * sin(angle)) * 0.001,
        -depth * 0.001,
        (r * sin(angle) + tangent * cos(angle)) * 0.001,
    )


def surface(rows, wrap=False):
    """Connect successive profile stations around a closed loop."""
    width = len(rows[0])
    faces = []
    for row in range(len(rows) if wrap else len(rows) - 1):
        start = row * width
        end = (row + 1) % len(rows) * width
        for i in range(width):
            j = (i + 1) % width
            faces.append((start + i, end + i, end + j, start + j))
    return [v for row in rows for v in row], faces


def lathe(parent, name, profile, material, count=96, closed=True, flatten=False):
    rows = []
    for r, d in profile:
        points = [radial(r, d, i * tau / count) for i in range(count)]
        if flatten:
            points = [(x, y, max(-0.315, z)) for x, y, z in points]
        rows.append(points)
    return mesh(name, *surface(rows, closed), material, parent)


def sidewall_markings(parent):
    """Wrap raised rubber lettering onto the curved outer shoulder."""
    font = bpy.data.curves.new("Sidewall lettering", "FONT")
    font.align_x = "CENTER"
    font.align_y = "CENTER"
    font.extrude = 0.65
    font.resolution_u = 2
    font.space_character = 1.12
    label = bpy.data.objects.new("Mold", font)
    bpy.context.collection.objects.link(label)
    vertices, faces = [], []
    for text, size, angle in (
        ("225/40 R18", 14, 0.71),
        ("MICHELIN", 21, 1.71),
        ("RADIAL   TUBELESS", 13, -1.3),
        ("OUTSIDE", 12, -2.7),
    ):
        font.body = text
        font.size = size
        bpy.context.view_layer.update()
        letters = label.to_mesh()
        start = len(vertices)
        for vertex in letters.vertices:
            x, y, z = vertex.co
            r = 269 + y
            depth = 110 - max(0, r - 263) * 2 / 15
            vertices.append(radial(r, depth + z + 0.3, angle - x / 269))
        for poly in letters.polygons:
            faces.append(tuple(start + k for k in poly.vertices))
        label.to_mesh_clear()
    bpy.data.objects.remove(label, do_unlink=True)
    bpy.data.curves.remove(font)
    mesh("Sidewall lettering", vertices, faces, rubber, parent, smooth=False)


def tire(parent):
    # Raised rim protector, bowed sidewall, and a rounded shoulder.
    shoulder = [
        (218, 91),
        (233, 104),
        (239, 110),
        (243, 111),
        (250, 109),
        (263, 110),
        (278, 108),
        (291, 105),
        (302, 101),
        (310, 95),
        (314, 88),
        (317, 78),
    ]
    # Keep the crown open underneath the tread so the channel floors are visible.
    for edge in (shoulder, [(r, -d) for r, d in reversed(shoulder)]):
        lathe(parent, "Sidewall", edge, rubber, 112, False, True)
    profile = [shoulder[-1]]
    for track in (56, 20, -20, -56):
        h = 319 if abs(track) < 50 else 318
        profile.extend(
            [
                (h, track + 5),
                (h, track + 4),
                (311, track + 2),
                (311, track - 2),
                (h, track - 4),
                (h, track - 5),
            ]
        )
    lathe(parent, "Grooved tread", [*profile, (317, -78)], tread, 112, False, True)

    # Offset the cross-grooves between the two shoulders of the tire.
    verts, faces = [], []
    for side in (-1, 1):
        for j in range(68):
            angle = tau * (j + side * 0.22 + 0.08 * sin(2.38 * j)) / 68
            start = len(verts)
            for r, d, shift in [
                (318.7, 61, 0),
                (317.6, 78, 0.022),
                (314.5, 88, 0.027),
                (310.5, 95, 0.028),
                (302.5, 101, 0.035),
                (296.5, 103, 0.05),
            ]:
                for a in (angle + shift, angle + shift + 0.011 * side):
                    x, y, z = radial(r, side * d, a)
                    verts.append((x, y, max(-0.31495, z)))
            for i in range(start, start + 10, 2):
                faces.append((i, i + 1, i + 3, i + 2))
    mesh("Shoulder sipes", verts, faces, recess, parent)
    for radius, depth in (
        (248, 109.8),
        (253, 109.4),
        (256, 109.65),
        (282, 107.25),
        (285, 106.6),
    ):
        lathe(
            parent,
            "Mold line",
            [
                (radius - 1, depth - 0.6),
                (radius, depth + 0.4),
                (radius + 1, depth - 0.6),
            ],
            rubber,
            closed=False,
        )
    sidewall_markings(parent)


def spokes(parent):
    # Two blades meet in a rounded fillet near the hub, then split all the
    # way to the flange. Stations give radius, face offset and both edges.
    stations = [
        (66, 90, 49, 0.1),
        (71, 102, 49, 0.1),
        (75, 103.6, 45, 0.1),
        (79, 104.4, 41, 0.1),
        (81, 104.7, 39.4, 0.1),
        (84, 105.2, 38, 0.1),
        (85, 105.4, 37, 4),
        (87, 105.9, 36.4, 6.5),
        (90, 106.4, 35.6, 8),
        (93, 106.8, 35, 8.6),
        (98, 107.1, 34, 8.7),
        (112, 107.3, 33.6, 8.8),
        (156, 107, 32, 9),
        (188, 105.5, 31, 9),
        (206, 103.6, 30.8, 9),
        (217, 101.8, 31, 9),
        (224, 100.5, 32, 9),
        (228, 99, 32, 9),
        (231, 95, 32, 9),
    ]
    vertices, faces = [], []
    for spoke in range(5):
        angle = tau * spoke / 5
        for side in (-1, 1):
            rows = []
            for r, depth, width, slot in stations:
                width += min(4.2, max(0, (r - 74) * 0.28))
                slot *= 0.95
                # Convex faces with narrow, polished bevels over broader cast sides.
                section = [
                    (-width + 3, -37),
                    (-width + 1, -35),
                    (-width, -6),
                    (-width + 0.3, -3.5),
                    (-width + 1.5, -1.8),
                    (-width + 4, -0.35),
                    (-width + 6, 0),
                    (-(width + slot) / 2, 0.49),
                    (-slot - 3, 0),
                    (-slot - 1.7, -0.35),
                    (-slot - 0.3, -1.8),
                    (-slot, -3),
                    (-slot, -32),
                    (-slot - 2, -36),
                ]
                rows.append(
                    [radial(r, depth + d, angle, side * w) for w, d in section[::side]]
                )
            verts, quads = surface(rows)
            for face in quads:
                faces.append(tuple(len(vertices) + k for k in face))
            vertices.extend(verts)
    mesh("Split spokes", vertices, faces, silver, parent)


def rim_details(parent, spoke, logo, valve):
    # Index the logo, valve and spokes independently as in the side photographs.
    for obj in parent.children:
        if obj.name.startswith("Split spokes"):
            obj.rotation_euler.y = radians(-spoke)
        elif obj.name.startswith("Sidewall lettering"):
            obj.rotation_euler.y = radians(82.5 - spoke)
    angle = radians(logo)
    for i in range(4):
        tube(
            "Raised four rings",
            [
                radial(
                    (i - 1.5) * 12.5 + 8.8 * cos(tau * k / 24),
                    107.8,
                    angle,
                    8.8 * sin(tau * k / 24),
                )
                for k in range(24)
            ],
            0.0014,
            chrome,
            parent,
            cyclic=True,
            segments=6,
        )
    cyl(
        "Cap release hole",
        radial(29, 106.8, angle + pi / 2),
        0.0029,
        0.001,
        recess,
        "Y",
        16,
        0,
        parent,
    )
    angle = radians(valve)
    tube(
        "Valve grommet",
        [radial(210, 68, angle), radial(204, 75, angle)],
        0.008,
        black,
        parent,
        segments=16,
    )
    tube(
        "Valve stem",
        [radial(210, 68, angle), radial(194, 84, angle)],
        0.0046,
        black,
        parent,
        segments=12,
    )


def wheel(parent):
    tire(parent)
    lathe(
        parent,
        "Inner barrel",
        [
            (199, 57),
            (214, 85),
            (222, 85),
            (220, -94),
            (232, -98),
            (232, -103),
            (214, -103),
            (211, -93),
            (198, -10),
            (196, 14),
        ],
        inner,
    )
    lathe(
        parent,
        "Alloy rim",
        [
            (196, 14),
            (199, 55),
            (203, 73),
            (211, 90),
            (222, 97),
            (230, 99),
            (232, 95),
            (220, 76),
        ],
        silver,
    )
    lathe(
        parent,
        "Rim flange",
        [(226, 97), (230, 99), (233, 99), (235, 97), (235, 93), (229, 93)],
        turned,
    )
    spokes(parent)
    lathe(
        parent,
        "Hub pad",
        [
            (32, 62),
            (57, 85),
            (74, 98),
            (76, 104.3),
            (78, 104.9),
            (81, 105.2),
            (83, 105.1),
            (84.5, 104.7),
            (86, 98),
            (86, 80),
            (72, 62),
        ],
        silver,
    )
    lathe(
        parent,
        "Hub cap seal",
        [(30, 91), (72, 94), (74, 104.2), (76.6, 104.2), (77, 90)],
        recess,
    )
    lathe(
        parent,
        "Hub cap",
        [
            (42, 93),
            (46, 97),
            (52, 98),
            (61, 99),
            (70, 102),
            (72, 103),
            (74, 103),
            (74, 101),
            (73, 92),
            (46, 88),
        ],
        silver,
    )
    lathe(
        parent,
        "Medallion gasket",
        [(30, 105), (48, 103), (50.1, 98.1), (33, 94)],
        recess,
        64,
    )
    lathe(
        parent,
        "Medallion bezel",
        [
            (34, 105),
            (36, 107),
            (40, 107.5),
            (45, 107),
            (48, 105),
            (49, 102),
            (49, 98),
            (35, 96),
        ],
        turned,
        64,
    )
    cyl(
        "Centre medallion", (0, -0.104, 0), 0.034, 0.005, alloy, "Y", 64, 0.0009, parent
    )
    for i in range(7):
        a = pi / 2 + i * tau / 7
        cyl(
            "Bezel fastener",
            radial(43, 107.45, a),
            0.0039,
            0.0019,
            turned,
            "Y",
            12,
            0.00045,
            parent,
        )
        cyl(
            "Hex socket",
            radial(43, 108.45, a),
            0.0019,
            0.0003,
            casting,
            "Y",
            6,
            0,
            parent,
        )


def rotor(parent):
    # Connect each annulus to its own sweep of drilled holes. The bore chamfers
    # catch light even through the narrow openings in the wheel.
    verts, faces, bores = [], [], []
    for band in range(3):
        r = 92.5 + band * 20
        for column in range(18):
            angle = column * tau / 18 + band * 0.087
            rows = []
            for row in range(4):
                points = []
                for i in range(12):
                    phase = tau * (i + 0.5) / 12
                    u, v = cos(phase), sin(phase)
                    if row == 0:
                        scale = max(abs(u), abs(v))
                        # Adjacent bands meet at the same angular offset.
                        a = angle + v / scale * pi / 18 + u / scale * 0.0435
                        radius = r + u / scale * 10
                        point = radial(radius, 24, a)
                    else:
                        radius = 2.95 if row == 1 else 2.2
                        depth = (24, 23, 15)[row - 1]
                        point = radial(r + radius * u, depth, angle, radius * v)
                    points.append(point)
                rows.append(points)
            points, quads = surface(list(reversed(rows)))
            for i, face in enumerate(quads):
                if i < 12:
                    bores.append(len(faces))
                faces.append(tuple(len(verts) + k for k in face))
            verts.extend(points)
    disc = mesh("Cross drilled front rotor", verts, faces, steel, parent, smooth=False)
    disc.data.materials.append(recess)
    for i in bores:
        disc.data.polygons[i].material_index = 1
    # Two swept faces with open cooling slots between each pair of vanes.
    lathe(
        parent,
        "Vented disc",
        [
            (82.5, 24),
            (82.5, 15),
            (142.5, 15),
            (142.5, 24),
            (144, 23),
            (144, 14),
            (143, 13),
            (79, 13),
            (79, 24),
        ],
        steel,
        108,
    )
    lathe(
        parent,
        "Inboard face",
        [(77, 6), (142, 6), (144, 5), (144, -1), (142, -2), (77, -2)],
        steel,
        108,
    )
    lathe(
        parent,
        "Vent shadow",
        [(115, 13.1), (133, 13.1), (133, 5.9), (115, 5.9)],
        recess,
    )
    for i in range(48):
        a = i * tau / 48
        box(
            "Cooling vane",
            radial(138, 9.5, a),
            (0.010, 0.0075, 0.005),
            casting,
            0.0006,
            parent,
            rot=(0, -a, 0),
        ).modifiers["Edge radius"].segments = 1
    for radius in (83, 84.5, 140.5, 142):
        lathe(
            parent,
            "Wear ridge",
            [(radius - 0.35, 24.14), (radius + 0.35, 24.14)],
            casting,
            closed=False,
        )


def lug_flange(parent):
    # Five sectors. Each face runs from the edge of its wedge to a turned,
    # countersunk bore with a dark inner wall and recessed thread shadow.
    vertices, faces, materials = [], [], []
    for i in range(5):
        angle = i * tau / 5 + pi / 2
        rows = [[] for _ in range(5)]
        for k in range(24):
            phase = k * tau / 24
            u, v = cos(phase), sin(phase)
            norm = max(abs(u), abs(v))
            rows[0].append(
                radial(57.5 + 16.5 * u / norm, 62, angle + v / norm * pi / 5)
            )
            for layer, (size, depth) in enumerate(
                [(9, 62), (7.6, 61.2), (6.8, 59.5), (6.8, 50)], 1
            ):
                rows[layer].append(radial(56 + size * u, depth, angle, size * v))
        points, quads = surface(rows[::-1])
        faces.extend(tuple(len(vertices) + idx for idx in q) for q in quads)
        vertices.extend(points)
        materials.extend([2] * 24 + [1] * 48 + [0] * 24)
    flange = mesh(
        "Wheel mounting face", vertices, faces, hub_face, parent, smooth=False
    )
    flange.data.materials.append(oxide)
    flange.data.materials.append(recess)
    for face, idx in zip(flange.data.polygons, materials):
        face.material_index = idx
    lathe(
        parent,
        "Rotor hat",
        [
            (23, 50),
            (73.9, 50),
            (73.9, 62),
            (76, 61),
            (79, 58),
            (80, 56),
            (80, 34),
            (80.5, 30),
            (82.5, 26),
            (82.5, 7),
            (23, 6),
        ],
        iron,
    )
    lathe(parent, "Bore backing", [(39, 50.1), (73, 50.1)], recess, closed=False)
    lathe(parent, "Pilot seat", [(26, 62), (41.3, 62), (41, 51), (26, 51)], iron)
    lathe(
        parent,
        "Outer wear bevel",
        [(74, 62.05), (75.4, 61.5), (76, 60.8)],
        oxide,
        closed=False,
    )
    lathe(
        parent,
        "Hat shoulder",
        [(80, 30), (81, 28), (82.62, 26), (83, 24)],
        oxide,
        closed=False,
    )


def casting_profile(parent, name, edge, inner, outer, material, rounding):
    """Sweep a traced XZ profile outward from the rotor into a rounded casting."""
    count = len(edge)
    vertices = [
        (x * 0.001, -depth * 0.001, z * 0.001)
        for depth in (inner, outer)
        for x, z in edge
    ]
    area = sum(x * zz - xx * z for (x, z), (xx, zz) in zip(edge, edge[1:] + edge[:1]))
    ring = list(range(count))[:: 1 if area > 0 else -1]
    faces = [ring[::-1], [i + count for i in ring]]
    faces.extend(
        (i, j, j + count, i + count) for i, j in zip(ring, ring[1:] + ring[:1])
    )
    obj = mesh(name, vertices, faces, material, parent, True, rounding * 0.001)
    obj.modifiers["Edge radius"].segments = 3
    return obj


def caliper(parent, radius):
    # Trailing carrier, separate pad backplates, open arch over the rotor rim
    # and a floating bridge with the anti-rattle spring seated on its ears.
    def cast(name, profile, near, far, finish, bevel, sign=1):
        casting_profile(
            parent,
            name,
            [(radius + x, z * sign) for x, z in profile],
            near,
            far,
            finish,
            bevel,
        )

    for sign in (-1, 1):
        cast(
            "Carrier guide",
            [(-38, 55), (-27, 45), (7, 52), (-1, 70), (-16, 87), (-36, 78)],
            -29,
            -6,
            casting,
            3,
            sign,
        )
        cast(
            "Sliding bridge",
            [
                (7, 13),
                (17, 17),
                (14, 43),
                (4, 65),
                (-9, 78),
                (-25, 73),
                (-13, 55),
                (-1, 40),
            ],
            -28,
            42,
            casting,
            3,
            sign,
        )
        cast(
            "Abutment spring",
            [(-35, 77), (-31, 65), (-13, 69), (-5, 66), (-10, 79), (-17, 85)],
            36,
            45,
            zinc,
            1.7,
            sign,
        )
        cast(
            "Carrier ear",
            [(-41, 73), (-32, 61), (-11, 66), (-10, 75), (-22, 83)],
            27,
            41,
            casting,
            2.6,
            sign,
        )
        cyl(
            "Slide sleeve",
            radial(radius - 23, -28, sign * 0.505),
            0.010,
            0.039,
            black,
            "Y",
            16,
            0.001,
            parent,
        )
        cyl(
            "Slide pin cap",
            radial(radius - 23, -48, sign * 0.505),
            0.007,
            0.007,
            iron,
            "Y",
            6,
            0.0007,
            parent,
        )
    pad = [
        (-47, -46),
        (-32, -63),
        (-18, -61),
        (-7, -39),
        (-3, -18),
        (-3, 18),
        (-7, 39),
        (-18, 61),
        (-32, 63),
        (-47, 46),
        (-38, 22),
        (-36, 0),
        (-38, -22),
    ]
    cast("Brake pad", pad, 24.2, 34, recess, 1.3)
    cast("Pad backplate", pad, 34, 37, casting, 1.2)
    cast(
        "Backing plate shim",
        [
            (-34, -32),
            (-26, -45),
            (-16, -44),
            (-16, 44),
            (-26, 45),
            (-34, 32),
            (-30, 11),
            (-30, -11),
        ],
        37,
        38,
        recess,
        0.45,
    )
    cast(
        "Caliper palm",
        [
            (14, -32),
            (17, -20),
            (19, 0),
            (17, 20),
            (14, 32),
            (6, 45),
            (-8, 50),
            (-25, 42),
            (-31, 24),
            (-28, 16),
            (-18, 11),
            (-18, -11),
            (-28, -16),
            (-31, -24),
            (-25, -42),
            (-8, -50),
            (6, -45),
        ],
        37,
        51,
        casting,
        4,
    )
    cast(
        "Cast stiffener",
        [
            (4, -34),
            (8, -18),
            (9, 10),
            (3, 33),
            (-10, 38),
            (-5, 20),
            (-4, 0),
            (-7, -24),
            (-11, -37),
        ],
        48,
        55,
        casting,
        3,
    )
    cyl(
        "Piston housing",
        radial(radius - 21, -29, 0),
        0.037,
        0.05,
        casting,
        "Y",
        32,
        0.005,
        parent,
    )
    cyl(
        "Piston boot",
        radial(radius - 21, -6, 0),
        0.032,
        0.011,
        rubber,
        "Y",
        24,
        0.002,
        parent,
    )
    for sign in (-1, 1):
        x, z = radius - 18, sign * 31
        cyl(
            "Spring socket",
            (x * 0.001, -0.051, z * 0.001),
            0.005,
            0.0015,
            recess,
            "Y",
            16,
            0,
            parent,
        )
        tube(
            "Spring pin",
            [
                (x * 0.001, -0.052, z * 0.001),
                (x * 0.001, -0.056, z * 0.001),
                ((x + 7) * 0.001, -0.057, z * 0.001),
            ],
            0.0017,
            zinc,
            parent,
        )
    clip = [
        (-23, 76, 44),
        (-15, 74, 46),
        (-11, 68, 49),
        (-10, 60, 53),
        (-12, 50, 55),
        (-11, 32, 57),
        (-10, 24, 57),
        (-11, 19, 57),
        (-15, 15, 57),
        (-20, 12, 57),
    ]
    tube(
        "Retaining spring",
        [
            ((radius + x) * 0.001, -d * 0.001, sign * z * 0.001)
            for sign in (-1, 1)
            for x, z, d in clip[::-sign]
        ],
        0.0017,
        zinc,
        parent,
    )
    cyl(
        "Bleed screw",
        (radius * 0.001, -0.009, 0.066),
        0.0048,
        0.011,
        iron,
        "Z",
        6,
        0.0005,
        parent,
    )
    cyl(
        "Bleeder cap",
        (radius * 0.001, -0.009, 0.074),
        0.0048,
        0.009,
        rubber,
        "Z",
        12,
        0.001,
        parent,
    )


def brake(parent, front):
    if front:
        rotor(parent)
    else:
        lathe(
            parent,
            "Rear disc",
            [(72, 24), (121, 24), (123, 22), (123, 12), (72, 12)],
            steel,
        )
    lug_flange(parent)
    lathe(
        parent,
        "Hub pilot",
        [(18, 60), (19, 71), (27, 71), (29, 69), (29, 61)],
        iron,
        48,
    )
    lathe(
        parent,
        "Hub shoulder",
        [(29, 65), (39, 65), (41, 64), (42, 62), (28, 61)],
        iron,
        64,
    )
    lathe(
        parent,
        "Oxidized hub groove",
        [(36, 65.1), (38, 65.1), (38, 64), (36, 64)],
        oxide,
        64,
    )
    lathe(
        parent,
        "Axle washer",
        [(14, 72), (19, 72), (22, 70), (20, 67), (15, 66)],
        turned,
        48,
    )
    cyl("Axle bolt", (0, -0.067, 0), 0.016, 0.012, iron, "Y", 32, 0.001, parent)
    cyl("Axle socket", (0, -0.0731, 0), 0.009, 0.0006, oxide, "Y", 6, 0, parent)
    cyl(
        "Disc retaining screw",
        radial(61, 62.6, 2.28),
        0.004,
        0.001,
        steel,
        "Y",
        16,
        0,
        parent,
    )
    cyl("Torx drive", radial(61, 63.15, 2.28), 0.002, 0.0003, recess, "Y", 6, 0, parent)
    radius = 144 if front else 123
    caliper(parent, radius)
    tube(
        "Braided brake line",
        [
            (radius * 0.001, 0.02, 0),
            (0.16, 0.06, 0.04),
            (0.17, 0.14, 0.11),
            (0.17, 0.152, 0.13),
            (0.161, 0.16, 0.158),
            (0.146, 0.174, 0.17),
            (0.127, 0.195, 0.17),
            (0.127, 0.23, 0.17),
        ],
        0.005,
        black,
        parent,
    )
    cyl(
        "Brake line ferrule",
        (0.127, 0.203, 0.17),
        0.009,
        0.028,
        zinc,
        "Y",
        8,
        0,
        parent,
    )
    # Bent steel backing shield. The leading edge clears the slider boots.
    shield = [
        [
            radial(r, d, 0.72 + (tau - 1.44) * i / 54)
            for r, d in [
                (50, -9),
                (radius - 6, -9),
                (radius + 2, -8),
                (radius + 6, -10),
                (radius + 6, -12),
                (radius, -11),
                (50, -12),
            ]
        ]
        for i in range(55)
    ]
    mesh("Dust shield", *surface(shield), black, parent)


def suspension(parent):
    cyl("Gas damper", (0, 0.172, 0.147), 0.025, 0.212, yellow, "Z", 24, 0.001, parent)
    cyl(
        "Lower damper eye",
        (0, 0.172, 0.026),
        0.029,
        0.051,
        casting,
        "Y",
        24,
        0.003,
        parent,
    )
    cyl(
        "Damper sleeve", (0, 0.172, 0.027), 0.019, 0.059, rubber, "Y", 24, 0.003, parent
    )
    cyl("Damper collar", (0, 0.172, 0.162), 0.029, 0.015, iron, "Z", 24, 0.001, parent)
    cyl("Damper band", (0, 0.172, 0.209), 0.0253, 0.016, alloy, "Z", 24, 0, parent)
    box(
        "Damper label",
        (0.003, 0.147, 0.203),
        (0.014, 0.001, 0.032),
        blue,
        0.0003,
        parent,
    )
    box(
        "Damper label print",
        (0.003, 0.1464, 0.207),
        (0.011, 0.0005, 0.013),
        zinc,
        0.0002,
        parent,
    )
    cyl("Piston rod", (0, 0.172, 0.265), 0.013, 0.112, chrome, "Z", 16, 0, parent)
    cyl("Spring perch", (0, 0.172, 0.142), 0.066, 0.012, black, "Z", 32, 0.003, parent)
    tube(
        "Coil spring",
        [
            (
                0.052 * cos(i * pi / 10),
                0.172 + 0.052 * sin(i * pi / 10),
                0.151 + i * 0.0016,
            )
            for i in range(100)
        ],
        0.0066,
        blue,
        parent,
    )
    # The upper perch compresses the spring against the underside of the tower.
    cyl(
        "Upper spring perch",
        (0, 0.172, 0.316),
        0.067,
        0.017,
        black,
        "Z",
        32,
        0.003,
        parent,
    )
    cyl(
        "Strut bearing", (0, 0.172, 0.33), 0.054, 0.022, casting, "Z", 32, 0.002, parent
    )
    cyl("Strut tower", (0, 0.172, 0.35), 0.077, 0.034, black, "Z", 32, 0.005, parent)
    for i in range(5):
        cyl(
            "Dust boot",
            (0, 0.172, 0.295 - i * 0.009),
            0.025,
            0.011,
            rubber,
            "Z",
            20,
            0.003,
            parent,
        )
    cyl("CV joint", (0, 0.054, 0), 0.046, 0.112, casting, "Y", 24, 0.003, parent)
    folds = [(43, -94), (45, -102)]
    for k in range(5):
        r = 42 - 4 * k
        d = -104 - 11 * k
        folds.extend([(r - 7, d), (r, d - 4), (r, d - 7)])
    folds.extend([(21, -161), (21, -172)])
    lathe(parent, "CV bellows", folds, rubber, 24, False)
    lathe(parent, "CV band", [(21.5, -164), (21.5, -170)], zinc, 24, False)
    cyl("Driveshaft", (0, 0.217, 0), 0.016, 0.29, black, "Y", 16, 0, parent)
    for sign in (-1, 1):
        # The face of the liner is just over 200 mm inboard from the wheel centre.
        for z, span in [(-0.103, 0.186), (0.128, 0.151)]:
            tube(
                "Lower link" if z < 0 else "Upper link",
                [
                    (0, 0.095, z * 0.8),
                    (0.085 * sign, 0.15, z),
                    (0.136 * sign, 0.165, z),
                    (span * sign, 0.19, z),
                ],
                0.017 if z < 0 else 0.013,
                casting,
                parent,
            )
            cyl(
                "Link bushing",
                (span * sign, 0.195, z),
                0.026,
                0.056,
                rubber,
                "Y",
                20,
                0.003,
                parent,
            )
            x = sign * span
            cyl(
                "Pivot washer",
                (x, 0.161, z),
                0.017,
                0.004,
                zinc,
                "Y",
                24,
                0.0004,
                parent,
            )
            cyl("Pivot head", (x, 0.156, z), 0.011, 0.007, iron, "Y", 6, 0.0008, parent)
            box(
                "Chassis bracket",
                (span * sign, 0.216, z),
                (0.081, 0.036, 0.068),
                black,
                0.008,
                parent,
            )
    tube(
        "Steering knuckle",
        [(0, 0.083, -0.08), (0, 0.083, 0.012), (0, 0.172, 0.115)],
        0.025,
        casting,
        parent,
    )
    tube(
        "Upper ball joint carrier",
        [(0, 0.098, 0.045), (0, 0.095, 0.109), (0, 0.154, 0.12)],
        0.02,
        casting,
        parent,
    )

    # Close the gap between the scan return and inboard splash panel.
    for sign in (-1, 1):
        box(
            "Wheel arch end seal",
            (sign * 0.347, 0.139, -0.046),
            (0.028, 0.17, 0.182),
            rubber,
            0.012,
            parent,
        )
    # Stiffening beads and fasteners in the pressed wheel housing.
    for radius in (305, 338):
        tube(
            "Inner tub rib",
            [radial(radius, -205, i * pi / 48) for i in range(49)],
            0.009,
            black,
            parent,
        )
    for i in (1, 3, 5, 11, 13, 15):
        cyl(
            "Liner retainer",
            radial(322, -202, i * pi / 16),
            0.01,
            0.008,
            rubber,
            "Y",
            12,
            0.001,
            parent,
        )


def build():
    # Reuse the wheel mesh data on all corners. Brake assemblies differ by axle.
    originals = {}
    for axle, x in (("F", -1.35), ("R", 1.26)):
        for side, y in (("L", -0.75), ("R", 0.75)):
            for part in ("Wheel", "Brake"):
                parent = group(part + axle + side)
                key = part if part == "Wheel" else part + axle
                if key in originals:
                    for obj in originals[key].children:
                        link = obj.copy()
                        obj.users_collection[0].objects.link(link)
                        link.parent = parent
                else:
                    if part == "Wheel":
                        wheel(parent)
                    else:
                        brake(parent, axle == "F")
                        suspension(parent)
                    originals[key] = parent
                parent.location = (x, y, 0.315)
                if side == "R":
                    if part == "Wheel":
                        parent.rotation_euler.z = pi  # Keep the lettering legible.
                    else:
                        parent.scale.y = -1  # Both calipers trail the axle.

    # Rotation values in degrees in the wheel's local XZ plane.
    for position, spoke, logo, valve in [
        ("FL", 82.5, 29, 118.5),
        ("RL", 105, 126, 213),
        ("FR", 61, 49, 313),
        ("RR", 52, 57, 304),
    ]:
        rim_details(group("Wheel" + position), spoke, logo, valve)
