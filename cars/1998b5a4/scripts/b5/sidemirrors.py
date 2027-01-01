"""B5 folding exterior mirrors. Local dimensions are millimetres from the silver."""

from math import cos, sin

import bpy
from mathutils import Vector
from parts import mat, mesh, paint


def boundary():
    """The outer radius rolls over earlier than the inboard corner at the sail."""
    path = [
        # Cubic Bezier controls in the transverse and vertical directions.
        ((-59, -49), (-15, -51), (44, -52), (68, -50)),
        ((68, -50), (79, -49), (86, -40), (86, -28)),
        ((86, -28), (86, -13), (84, 6), (79, 17)),
        ((79, 17), (74, 28), (68, 37), (54, 41)),
        ((54, 41), (18, 48), (-38, 52), (-68, 51)),
        ((-68, 51), (-81, 50), (-85, 45), (-86, 33)),
        ((-86, 33), (-87, 15), (-85, -7), (-82, -25)),
        ((-82, -25), (-79, -40), (-73, -48), (-59, -49)),
    ]
    for a, b, c, d in path:
        for j in range(10):
            s = j / 10
            t = 1 - s
            yield tuple(
                t**3 * p + 3 * t**2 * s * q + 3 * t * s**2 * r + s**3 * u
                for p, q, r, u in zip(a, b, c, d)
            )


def loft(name, rows, finish, flip, cap=False, smooth=False):
    """Stitch whole rings to avoid the split highlights of an open sheet."""
    n = len(rows[0])
    faces = []
    for i in range(len(rows) - 1):
        for j in range(n):
            a, b = n * i + j, n * i + (j + 1) % n
            faces.append((a, a + n, b + n, b))
    if cap:
        faces.append(tuple(range(n)))
    if cap == "both":
        faces.append(tuple(range(len(rows) * n - 1, (len(rows) - 1) * n - 1, -1)))
    if flip:
        faces = [f[::-1] for f in faces]
    obj = mesh(name, [v for row in rows for v in row], faces, finish)
    if smooth:
        sub = obj.modifiers.new("Moulding radius", "SUBSURF")
        sub.levels = sub.render_levels = 1
    return obj


def build(side, suffix):
    # Independent aim from the glass edges in the rear and side views.
    driver = side < 0
    center = Vector((-0.582, -0.884, 0.967) if driver else (-0.550, 0.862, 0.979))
    yaw = 0.353 if driver else 0.52
    pitch = 0.077
    normal = Vector((cos(pitch) * cos(yaw), -side * cos(pitch) * sin(yaw), sin(pitch)))
    across = Vector((sin(yaw), side * cos(yaw), 0))
    up = normal.cross(across) * side
    curve = 3900 if driver else 1380
    contour = list(boundary())

    def at(x, y, z):
        return center + (x * normal + y * across + z * up) / 1000

    def face(y, z, d=0):
        return at(d - (y * y + z * z) / (2 * curve), y, z)

    plastic = mat("Mirror pivot graphite", "#22252a", 0.04, 0.53)
    seal = mat("Mirror glass gasket", "#101316", 0.04, 0.51)
    glass = mat(
        ("Driver" if driver else "Passenger") + " mirror silver", "#6897b9", 1, 0.031
    )

    # The far edge of the white wrap extends down to the glass. A returning
    # lower lip overhangs the black pivot on the inboard two thirds.
    def cap(x, y, z, r):
        t = min(1, max(0, (x + 108) / 112))
        toe = max(0, min(1, (85 - y) / 29))
        toe = toe**2 * (3 - 2 * toe)
        lower = min(1, max(0, (-z - 4) / 44))
        height = z * r - 16 * (1 - r)
        height += 19 * toe * lower * (1 - t**2.5) * r
        # Most of the fold lies in a nearly horizontal line across the nose.
        north = max(0, height + 16)
        x += (0.245 * north + 0.0095 * north**2 - 0.23 * y * r) * (1 - t) ** 1.7
        # The aerodynamic nose points along the car's axis, rather than
        # along the rearward viewing axis of the glass.
        lead = max(0, min(1, -x / 116))
        nose = min(0, x + 14)
        nose *= min(1, -nose / 30)
        drift = 0.49 if driver else 0.436
        scale = 0.745 if driver else 0.463
        breadth = y * r + drift * nose
        inboard = (y - (y**2 + 225) ** 0.5) * 0.5
        breadth += 0.65 * inboard * r * lead * (0.96 if driver else 0.25)
        height += (16 if driver else 10) * lead - 12 * lead**2 + 4 * z * r / 50
        return at(x + (scale - 1) * nose, breadth, height)

    rows = []
    for x, scale in [
        (-113, 0.03),
        (-112.6, 0.18),
        (-111, 0.39),
        (-108, 0.59),
        (-103, 0.79),
        (-91, 0.94),
        (-67, 1.056),
        (-42, 1.114),
        (-16, 1.126),
        (2, 1.125),
        (10.5, 1.116),
        (12.7, 1.105),
        (13.4, 1.088),
        (13.4, 1.073),
        (12.5, 1.061),
        (10, 1.056),
        (1, 1.054),
        (-12, 1.045),
    ]:
        rows.append([cap(x, y, z, scale) for y, z in contour])
    loft("Mirror cover " + suffix, rows, paint, side > 0, cap=True, smooth=True)

    rows = [
        [face(y * r, z * r, depth) for y, z in contour]
        for r, depth in [
            (1.07, -11),
            (1.045, -6),
            (1.036, -0.8),
            (1.029, 0.25),
            (1.008, 0.45),
            (0.997, -0.3),
        ]
    ]
    loft("Mirror seal " + suffix, rows, seal, side > 0)
    rows = [[face(y * j / 14, z * j / 14) for y, z in contour] for j in range(1, 15)]
    loft("Mirror " + suffix, rows, glass, side < 0, cap=True)

    if not driver:
        warning(face)

    # The sail is flush on the inclined A-pillar. Blend it into a narrow
    # curved stem, then flare again to support the underside of the cap.
    root = [
        (-777, 888),
        (-727, 886),
        (-607, 888),
        (-582, 894),
        (-576, 904),
        (-583, 965),
        (-587, 977),
        (-598, 974),
        (-647, 951),
        (-742, 914),
    ]
    stem = [
        (-693, 916),
        (-681, 908),
        (-621, 908),
        (-610, 914),
        (-610, 919),
        (-610, 948),
        (-615, 951),
        (-644, 957),
        (-670, 959),
        (-693, 946),
    ]
    rows = []
    for alpha, reach in [
        (0, -21),
        (0, -4),
        (0, 6),
        (0.01, 10),
        (0.14, 13),
        (0.64, 27),
        (0.95, 55),
        (1, 82),
        (1, 96 if driver else 76),
    ]:
        row = []
        for (x0, z0), (x1, z1) in zip(root, stem):
            x = x0 + (x1 - x0 + (0 if driver else 28)) * alpha
            z = z0 + (z1 - z0 + (0 if driver else 8)) * alpha
            y = 758 - 0.50 * (z - 892) - 0.000025 * (x - 100) ** 2
            y += reach + alpha * 0.39 * (z - 912)
            point = Vector((x, 10 + side * y, z)) / 1000
            # Keep the swivel at least 15 mm behind the reflective surface.
            point.x -= alpha * max(0, (point - center).dot(normal) + 0.018) / normal.x
            row.append(point)
        rows.append(row)
    loft("Mirror base " + suffix, rows, plastic, side < 0, cap="both", smooth=True)

    # A horizontal swivel tray, with a thin parting line below the shell.
    rows = []
    for rise, scale in [
        (-54, 0.05),
        (-54, 0.80),
        (-53, 0.94),
        (-49, 1),
        (-36, 1),
        (-28, 0.92),
        (-20, 0.81),
        (-20, 0.05),
    ]:
        rows.append(
            [
                at(
                    (-46 if driver else -34) + (0.64 if driver else 0.438) * z * scale,
                    (-39 if driver else -37) + 0.90 * y * scale,
                    rise + (4 if driver else 1),
                )
                for y, z in contour
            ]
        )
    loft("Mirror swivel " + suffix, rows, plastic, side < 0, cap="both", smooth=True)


def warning(face):
    """Conform the passenger-side safety legend to its convex glass."""
    name = "Passenger mirror inscription"
    label = bpy.data.curves.new(name, "FONT")
    label.body = "OBJECTS IN MIRROR ARE\nCLOSER THAN THEY APPEAR"
    label.align_x = "CENTER"
    label.align_y = "CENTER"
    label.resolution_u = 3
    source = bpy.data.objects.new(name, label)
    bpy.context.collection.objects.link(source)
    bpy.context.view_layer.update()
    data = bpy.data.meshes.new_from_object(source)
    width, height, _ = source.dimensions
    for vertex in data.vertices:
        x, y, _ = vertex.co
        vertex.co = face(123 * x / width, 12 * y / height - 36, 0.13)
    data.materials.append(mat("Mirror inscription", "#bcc6ce", 0, 0.53))
    data.update()
    bpy.data.objects.remove(source, do_unlink=True)
    bpy.data.curves.remove(label)
    bpy.context.collection.objects.link(bpy.data.objects.new(name, data))
