"""Bonded windscreen mount and driver's day/night prism for the fitted shell."""

import bpy
from body import ring
from mathutils import Vector
from parts import box, cyl, mat, mesh, sphere, tube


def fit(parent):
    bpy.data.batch_remove(list(parent.children))
    # Cancel the cockpit's lateral fit and vertical offset. The shoe is on
    # the actual windshield and the prism plane is also used for reflections.
    parent.scale.y = 1 / 0.96
    parent.location.z = 0.014
    center = Vector((-0.33, -0.012, 1.164))
    normal = Vector((0.9207, -0.386, -0.059)).normalized()
    right = Vector((0, 0, 1)).cross(normal).normalized()
    up = normal.cross(right)
    shell = mat("Mirror moulding", "#363636", 0.025, 0.47)
    edge = mat("Prism bezel", "#19191a", 0.03, 0.35)
    graphite = mat("Mirror swivel", "#202022", 0.12, 0.46)
    glass = mat("Rear-view silver", "#71828b", 0.93, 0.12)
    glass.node_tree.nodes.get("Principled BSDF").inputs["Roughness"].default_value = 0.044

    def outline(depth, width, height, radius):
        return [
            center + 0.001 * (normal * depth + right * (u * (1 + v * 0.00055)) + up * v)
            for u, v in ring(width, height, radius, 9)
        ]

    def loft(label, finish, sections, cap=False):
        verts, faces = [], []
        for section in sections:
            loop = outline(*section)
            n, k = len(loop), len(verts)
            verts.extend(loop)
            if k:
                for i in range(n):
                    j = (i + 1) % n
                    faces.append((k - n + i, k - n + j, k + j, k + i))
            elif cap:
                faces.append(tuple(reversed(range(n))))
        mesh(label, verts, faces, finish, parent)

    # Moulded back shell flattens out towards its centre attachment. Keep a
    # real recess inside the narrow, separately clipped black retaining ring.
    loft(
        "Mirror case",
        shell,
        [
            (-36, 37, 12, 10),
            (-34, 74, 20, 15),
            (-30, 100, 27, 18),
            (-26, 111, 31, 17),
            (-20, 117, 34, 16),
            (-15, 118, 35, 16),
            (-7, 118.5, 35, 16),
            (-6.5, 118, 34.5, 16),
        ],
        cap=True,
    )
    loft(
        "Prism retainer",
        edge,
        [
            (-7, 118, 34.5, 16),
            (-6, 118.5, 35, 16),
            (-1, 118.5, 35, 16),
            (1.5, 117.5, 34, 15),
            (2.5, 115, 31.5, 13),
            (2.5, 113, 29.5, 12),
            (1.8, 112, 28.5, 11),
            (-1, 112, 28.5, 11),
        ],
    )
    pane = outline(0, 112.6, 29.2, 11.4)
    mesh("Rear-view prism", pane, [tuple(range(len(pane)))], glass, parent, smooth=False)

    # The cabin view shows the short offset arm curving into the circular shoe.
    axis = Vector((-0.425, 0, 0.905)).normalized()
    pad = Vector((-0.46, 0, 1.2457))
    for d, r, h, finish in ((1.8, 21, 3, edge), (8, 20, 11, graphite), (15, 17, 9, shell)):
        cyl(
            "Windshield shoe",
            pad - d * 0.001 * axis,
            r * 0.001,
            h * 0.001,
            finish,
            axis,
            48,
            0.001,
            parent,
        )
    socket = center - normal * 0.042
    cyl(
        "Mirror socket", center - normal * 0.036, 0.015, 0.015, shell, normal, 40, 0.002, parent
    )
    sphere("Swivel", socket, (0.013,) * 3, graphite, parent)
    tube(
        "Mirror arm",
        [
            pad - 0.014 * axis,
            (-0.446, 0, 1.215),
            (-0.440, 0, 1.205),
            (-0.433, 0, 1.198),
            (-0.421, 0.001, 1.191),
            socket,
        ],
        0.010,
        graphite,
        parent,
        segments=24,
    )
    box(
        "Dimmer lever",
        center - up * 0.036 - normal * 0.01,
        (0.018, 0.033, 0.011),
        edge,
        0.004,
        parent,
        (0, 0.37, -0.397),
    )
