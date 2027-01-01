"""A4 registration. Coordinates in mm on the face between the four screws."""

from itertools import pairwise
from math import pi

import bpy
import numpy as np
from fascia import lettering
from parts import box, group, mat, mesh
from plate_text import CENTRES, SERIAL

YEARS = (18, 25, 26, 27)


def scene_stickers(scene):
    """Use a shared plate with one dated insert per Blender view layer."""
    tail = scene.collection.children["A4Tail"]
    for year in YEARS:
        name = "Sticker" + str(year)
        tag = scene.objects[name]
        branch = bpy.data.collections.new(name)
        tail.children.link(branch)
        for obj in [tag, *tag.children_recursive]:
            branch.objects.link(obj)
            tail.objects.unlink(obj)
        for linked in bpy.data.scenes:
            if "A4Tail" not in linked.collection.children:
                continue
            choice = 18 if linked.name.startswith("Walkaround") else 25
            layer = linked.view_layers[0].layer_collection.children["A4Tail"]
            layer.children[name].exclude = choice != year


def _range(face):
    # The snow line is traced from walkaround frame 410 using the four fasteners
    # as the perspective reference. Sublimation on the foil has no raised edge.
    ridge = [
        (-152, 41),
        (-142, 42),
        (-135, 40),
        (-124, 47),
        (-116, 46),
        (-108, 43),
        (-98, 49),
        (-91, 46),
        (-80, 51),
        (-73, 51),
        (-64, 58),
        (-58, 57),
        (-51, 54),
        (-46, 54),
        (-38, 49),
        (-33, 48),
        (-25, 41),
        (-12, 45),
        (-5, 46),
        (4, 43),
        (10, 43),
        (19, 39),
        (25, 39),
        (36, 50),
        (42, 51),
        (54, 60),
        (62, 55),
        (68, 57),
        (78, 48),
        (85, 49),
        (93, 43),
        (103, 48),
        (113, 53),
        (119, 50),
        (122, 51),
        (137, 45),
        (148, 41),
        (152, 42),
    ]
    green = mat("Printed forest", "#183c35", 0.08, 0.39)
    slopes = [
        mat("Granite " + str(i), color, 0.08, 0.45)
        for i, color in enumerate(["#b5b9b3", "#a2aaa7", "#c2c5be", "#969c98"])
    ]
    rng = np.random.default_rng(410)
    vertices, faces, inks = [], [], []

    def polygon(points, ink):
        start = len(vertices)
        vertices.extend([(0.00022, y / 1000, z / 1000) for y, z in points])
        faces.append(tuple(range(start, start + len(points))))
        inks.append(ink)

    for (y, h), (end, z) in pairwise(ridge):
        polygon([(y, h), (end, z), (end, 76), (y, 76)], 0)
        # Broken facets below the summit. The line fades towards the letters.
        n = int((end - y) / 1.6) + 1
        for j in range(n):
            u = (j + rng.uniform(0.1, 0.35)) / n
            base = y + (end - y) * u
            top = h + (z - h) * u - rng.uniform(1.5, 6.5)
            fall = rng.uniform(0.35, 0.98) * (top - 19)
            if rng.random() < 0.21:
                continue
            sign = 1 if z > h else -1
            a, b = base, top
            for i in range(4):
                c = a + sign * rng.uniform(-0.38, 1.03) * fall / 4
                d = b - fall / 4
                if abs(a) < 148 and abs(c) < 148:
                    polygon(
                        [
                            (a, b),
                            (c, d),
                            (c + rng.uniform(0.35, 1.3), d),
                            (a + 0.39, b),
                        ],
                        int(rng.choice([1, 2, 3, 4] if i < 2 else [1, 3])),
                    )
                a, b = c, d - 0.6
    art = mesh("Snow line", vertices, faces, green, face, smooth=False)
    for s in slopes:
        art.data.materials.append(s)
    art.data.polygons.foreach_set("material_index", np.asarray(inks, dtype="i"))


def _emboss(face, origin=(0, 0, 0), direction=1):
    # Both ends use the same 65 mm dies with a 7 mm stroke. The O has
    # a counter-wound inner contour so the plate shows through the centre.
    dies = {
        "C": [[
            (14, 13), (14, 23), (7, 30), (-7, 30), (-14, 23), (-14, -28),
            (-7, -35), (7, -35), (14, -28), (14, -18), (7, -18), (7, -25),
            (4, -28), (-4, -28), (-7, -25), (-7, 20), (-4, 23), (4, 23),
            (7, 20), (7, 13),
        ]],
        "O": [
            [(-14, 23), (-7, 30), (7, 30), (14, 23), (14, -28), (7, -35),
             (-7, -35), (-14, -28)],
            [(-7, 20), (-7, -25), (-4, -28), (4, -28), (7, -25), (7, 20),
             (4, 23), (-4, 23)],
        ],
        "-": [[(-8, 1), (-8, -6), (8, -6), (8, 1)]],
        "M": [[
            (-17, -35), (-17, 30), (-9, 30), (0, -1), (9, 30), (17, 30),
            (17, -35), (10, -35), (10, 7), (3, -17), (-3, -17), (-10, 7),
            (-10, -35),
        ]],
        "T": [[
            (-15, 30), (15, 30), (15, 23), (3.5, 23), (3.5, -35),
            (-3.5, -35), (-3.5, 23), (-15, 23),
        ]],
        "N": [[
            (-15, -35), (-15, 30), (-8, 30), (8, -12), (8, 30), (15, 30),
            (15, -35), (8, -35), (-8, 7), (-8, -35),
        ]],
        "S": [[
            (14, 13), (14, 23), (7, 30), (-7, 30), (-14, 23), (-14, 6),
            (-10, 0), (5, -9), (7, -12), (7, -25), (4, -28), (-4, -28),
            (-7, -25), (-7, -18), (-14, -18), (-14, -28), (-7, -35),
            (7, -35), (14, -28), (14, -10), (10, -4), (-5, 5), (-7, 8),
            (-7, 20), (-4, 23), (4, 23), (7, 20), (7, 13),
        ]],
    }
    forest = mat("Pressed evergreen", "#135545", 0.12, 0.293)
    silver = mat("Pressed edge", "#bccec5", 0.32, 0.36)
    for ink, relief, fillet in [(silver, 0.43, 0.99), (forest, 1.31, 0.24)]:
        curve = bpy.data.curves.new("Pressed plate characters", "CURVE")
        curve.dimensions = "2D"
        curve.fill_mode = "BOTH"
        curve.bevel_resolution = 2
        curve.bevel_depth = fillet / 1000
        for center, letter in zip(CENTRES, SERIAL, strict=True):
            for contour in dies[letter]:
                spline = curve.splines.new("POLY")
                # Preserve long verticals while softening the pressed corners.
                p = np.array(contour, dtype=float)
                for radius in [1.15, 0.5]:
                    d = np.roll(p, -1, axis=0) - p
                    delta = (
                        d
                        * np.minimum(0.245, radius / np.linalg.norm(d, axis=1))[:, None]
                    )
                    p = np.stack(
                        [p + delta, np.roll(p, -1, axis=0) - delta], axis=1
                    ).reshape(-1, 2)
                spline.points.add(len(p) - 1)
                for v, (y, z) in zip(spline.points, p):
                    v.co = ((y + center) / 1000, z / 1000, 0, 1)
                spline.use_cyclic_u = True
        curve.materials.append(ink)
        obj = bpy.data.objects.new("Press", curve)
        bpy.context.collection.objects.link(obj)
        data = bpy.data.meshes.new_from_object(obj)
        bpy.data.objects.remove(obj, do_unlink=True)
        bpy.data.curves.remove(curve)
        obj = bpy.data.objects.new(ink.name, data)
        bpy.context.collection.objects.link(obj)
        obj.parent = face
        obj.rotation_euler = (pi / 2, 0, direction * pi / 2)
        obj.location = origin
        obj.location.x += direction * relief / 1000


def fit_front():
    # The scan stores its lettering separately from the mountain print and
    # carrier. Re-stamp even a cached scan with the current rear plate dies.
    tag = bpy.context.scene.objects["FrontRegistration"]
    for part in list(tag.children):
        if " lettering" in part.name or part.name.startswith(("Registration ", "Plate separator")):
            bpy.data.objects.remove(part, do_unlink=True)
    enamel = next(part for part in tag.children if part.name.startswith("Colorado"))
    center = np.mean([enamel.matrix_local @ v.co for v in enamel.data.vertices], axis=0)
    _emboss(tag, center, -1)
    bpy.context.view_layer.update()


def fit():
    face = bpy.context.scene.objects["Colorado.001"]
    paper = mat("Beaded enamel", "#e0e5df", 0.108, 0.37)
    face.data.materials.clear()
    face.data.materials.append(paper)
    _range(face)
    _emboss(face)
    ink = mat("State ink", "#1f3737", 0.085, 0.43)
    lettering(
        face, "COLORADO", (0.00026, 0.001, -0.053), 0.148, 0.020, ink, depth=0.00008
    )
    blue = mat("Month ink", "#17448e", 0.06, 0.45)
    box(
        "Month film",
        (0.00014, -0.12, -0.055),
        (0.00026, 0.042, 0.026),
        paper,
        0.00011,
        face,
    )
    lettering(face, "12", (0.0004, -0.12, -0.053), 0.020, 0.015, blue, depth=0.00009)
    dark = mat("Year ink", "#241c14", 0.04, 0.46)
    # Use one sticker per registration year.
    for year, color in zip(YEARS, ["#eab029", "#ef6921", "#e8ad1c", "#ef6921"]):
        root = group("Sticker" + str(year), face)
        foil = mat("Registration " + str(year), color, 0.06, 0.4)
        box(
            "Registration film",
            (0.00016, 0.121, -0.055),
            (0.00028, 0.043, 0.027),
            foil,
            0.00012,
            root,
        )
        lettering(
            root,
            str(year),
            (0.00041, 0.119, -0.053),
            0.021,
            0.0165,
            dark,
            depth=0.000068,
        )
        lettering(
            root,
            "COLORADO",
            (0.00042, 0.119, -0.0643),
            0.029,
            0.0032,
            dark,
            depth=0.00006,
        )
        for i in range(5):
            box(
                "Print",
                (0.00041, 0.139, -0.047 - 0.003 * i),
                (0.00007, 0.0022, 0.00079),
                ink,
                parent=root,
            )


def front_surround():
    """Seat the removable plate on the curved nose."""
    from parts import cyl
    from plate_refine import berg_paths

    group = bpy.context.scene.objects["Front plate"]
    # The old scan had a square backing block with a separate floating rim.
    # Keep the four screw heads and the removable registration group.
    for part in list(group.children):
        if not part.name.startswith(("FrontRegistration", "Plate fastener")):
            bpy.data.objects.remove(part, do_unlink=True)
    group.location.x += 0.008
    bpy.context.view_layer.update()
    enamel = bpy.context.scene.objects["Colorado"]
    center = np.mean([group.matrix_world.inverted() @ enamel.matrix_world @ v.co
                      for v in enamel.data.vertices], axis=0)
    graphite = mat("Berg graphite", "#242426", 0.03, 0.43)
    black = mat("Satin black", "#17181a", 0.05, 0.39)
    white = mat("Berg frame ink", "#d8d6ca", 0.06, 0.43)

    # In millimetres from the enamel face. Positive depth points outwards.
    def point(depth, y, z):
        return center + np.array([-depth, -y, z]) * 0.001

    def shell(name, sections, material, closed=False):
        points, faces = [], []
        for depth, w, h, r in sections:
            # Distribute a few stations along the flats for the wrap round
            # the bumper. The inside and outside radii share their tangents.
            for q, (sy, sz) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
                for a in np.linspace(q, q + 1, 8) * pi / 2:
                    y = sy * (w - r) + r * np.cos(a)
                    z = sz * (h - r) + r * np.sin(a)
                    points.append(point(depth(z) if callable(depth) else depth, y, z))
                for t in np.linspace(0.8, -0.8, 9):
                    y, z = (sy * (w - r) * t, sz * h) if q % 2 == 0 else (sy * w, sz * (h - r) * t)
                    points.append(point(depth(z) if callable(depth) else depth, y, z))
        n = len(points) // len(sections)
        for j in range(len(sections) if closed else len(sections) - 1):
            a, b = j * n, ((j + 1) % len(sections)) * n
            for i in range(n):
                k = (i + 1) % n
                faces.append((a + i, a + k, b + k, b + i))
        if not closed:
            faces += [tuple(reversed(range(n))), tuple(range(len(points) - n, len(points)))]
        obj = mesh(name, points, faces, material, group)
        if not closed:
            for face in obj.data.polygons[-2:]:
                face.use_smooth = False
        return obj

    # Continuous carrier with a short return behind the corners. Taper the
    # seat below the bumper so it clears the centre inlet and its slats.
    def backing(z):
        return -np.interp(z, [-82, -53, -34, -14, 0, 40, 65, 82], [14, 16, 25, 30, 25, 23, 26, 33])

    shell("Front tag saddle", [
        (backing, 155, 82, 13), (-10, 159.5, 86, 15), (-8, 160, 86, 15),
        (-6, 159, 85, 14), (-5.4, 157, 83, 13),
    ], black)
    shell("Front dealer surround", [
        (-6, 156, 82, 10), (-5, 158.5, 84, 12), (3.2, 158.5, 84, 12),
        (5.2, 157.8, 83.3, 11.3), (6.1, 156, 81.5, 9.5),
        (6.1, 149, 69.5, 5.5), (5.6, 148, 68.5, 4.5), (4.6, 147.5, 68, 4),
        (0, 147.5, 68, 4), (-0.3, 153, 76, 6), (-6, 153, 76, 6),
    ], graphite, True)
    fasteners = [p for p in group.children if p.name.startswith("Plate fastener")]
    for part in fasteners:
        part.location.x -= 0.0036
        part.scale.x *= 0.78
        part.scale.y *= 0.78
        cyl("Front screw seat", (center[0] - 0.004, part.location.y, part.location.z),
            0.0073, 0.004, black, "X", 20, 0.00045, group)

    # With the plate removed, the mount remains visible. A pressed bridge with two side
    # screws occupies the recess behind it, below the four mounting lugs.
    half = [(0, -18), (112, -18), (119, -24), (119, -68), (134, -68),
            (134, 24), (87, 9), (19, 9), (19, 64), (0, 64)]
    path = half + [(-y, z) for y, z in half[-2:0:-1]]
    count = len(path)
    verts = [point(d, y, z) for d in (-5.9, -2.7) for y, z in path]
    faces = [(i, j, j+count, i+count) for i, j in pairwise([*range(count), 0])]
    faces.append(tuple(range(count, 2*count)))
    mesh("Tag backing bridge", verts, faces, graphite, group, smooth=False, bevel=0.0008)
    for sign in (-1, 1):
        cyl("Tag backing bolt", point(-2, 122 * sign, 0), 0.005, 0.002,
            fasteners[0].active_material, "X", 12, 0.0004, group)
        for h in (-58.5, 58.5):
            box("Screw tab", point(-3.6, 90 * sign, h), (0.0045, 0.016, 0.022),
                black, 0.002, group)

    box("Front dealer tab", point(6, 0, -69), (0.004, 0.194, 0.027),
        graphite, 0.0018, group)

    def print_face(name, depth, paths, ink):
        points, faces = [], []
        for path in paths:
            a = len(points)
            points.extend(point(depth, y, z) for y, z in path)
            cross = sum(y * v - z * u for (y, z), (u, v) in zip(path, path[1:] + path[:1]))
            face = tuple(range(a, len(points)))
            faces.append(face if cross > 0 else face[::-1])
        mesh(name, points, faces, ink, group, smooth=False)

    # The front frame shows three small slanted bars. The shop lettering
    # uses the same artwork as the trunk, offset to the left of the tab.
    for i, color in enumerate(("#e99b34", "#b52035", "#bfbbb6")):
        y = -50 + i * 32
        print_face("Front stripe", 6.45, [[(y, 69), (y+32, 69), (y+36, 80), (y+4, 80)]],
                   mat("Stripe " + color, color, 0.04, 0.47))
    logo = [[(-82 + 0.81 * (y + 0.18 * z), -74 + 0.69 * z) for y, z in path]
            for path in berg_paths()]
    print_face("Front shop mark", 8.35, logo, white)
    lettering(group, "BERGPERFORMANCE.COM", point(8.32, 40, -70), 0.087, 0.005,
              white, -1, 0)
