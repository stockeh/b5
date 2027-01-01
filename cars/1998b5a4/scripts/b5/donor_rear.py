"""Fit the Euro rear plate pressing and trim to the donor trunk."""

from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils.bvhtree import BVHTree


def _press(lid):
    """Retain the shut lines, OEM grip, lock, and upper double fold. Move
    the sides of the US plate pocket out to the measured width.
    Compensate the crown in depth, leaving the number plate bed planar.
    """
    mesh = lid.data
    pts = np.empty((len(mesh.vertices), 3), dtype="f")
    mesh.vertices.foreach_get("co", pts.ravel())
    x, y, z = pts.T
    r = np.abs(y)
    # The central 60 mm hold the key barrel and the two seams of its boss.
    delta = np.interp(
        r,
        [0, 0.03, 0.112, 0.175, 0.21, 0.31, 0.437],
        [0, 0, 0.062, 0.102, 0.107, 0.058, 0],
    )
    delta *= np.interp(z, [0.565, 0.605, 0.832, 0.865], [0, 1, 1, 0])
    delta *= np.interp(x, [2.025, 2.067], [0, 1])
    span = r + delta
    crown = 0.198 * (span * span - r * r)
    bed = np.interp(r, [0.173, 0.201], [1, 0]) * np.interp(
        z, [0.615, 0.633, 0.781, 0.791], [0, 1, 1, 0]
    )
    # Give the plate a deeper seating under the pull without moving the grip.
    x -= crown * (1 - bed) + 0.010 * bed
    y += np.sign(y) * delta
    # The lip of the thumb grip overlaps the upper frame in the walkaround.
    # Lower only the folded return and leave the lock barrel seat fixed.
    z -= (
        0.0021
        * np.interp(z, [0.780, 0.791, 0.794, 0.801], [0, 1, 1, 0])
        * np.interp(x, [2.111, 2.126], [0, 1])
    )
    mesh.vertices.foreach_set("co", pts.ravel())
    mesh.update()
    return BVHTree.FromPolygons(pts, [list(f.vertices) for f in mesh.polygons])


def _lip(template, tree):
    """Seat the A4 spoiler section on a common straight transverse datum,
    with the slight crown and plan-view sweep of the donor deck."""
    profile = [v.co for v in template.data.vertices if abs(v.co.y) < 0.00001]
    n = len(profile)
    verts, faces = [], []
    stations = np.r_[np.linspace(0, 0.506, 42), 0.519, 0.527, 0.532, 0.534, 0.535]
    for y in np.r_[-stations[:0:-1], stations]:
        k = len(verts)
        taper = np.interp(
            abs(y), [0.519, 0.527, 0.532, 0.534, 0.535], [1, 0.97, 0.83, 0.69, 0.47]
        )
        x = 2.090 - 0.244 * y * y
        hit = tree.ray_cast((x, y, 1.2), (0, 0, -1))[0]
        for i, v in enumerate(profile):
            dx = (v.x - 2.089) * (0.6 + 0.4 * taper)
            verts.append((x + dx, y, hit.z - 0.075 * dx + (v.z - 0.936) * taper * 1.23))
            if k:
                j = (i + 1) % n
                faces.append((k - n + i, k + i, k + j, k - n + j))
    faces.extend([tuple(range(n)), tuple(reversed(range(len(verts) - n, len(verts))))])
    mesh = bpy.data.meshes.new("A4 deck lip")
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(template.active_material)
    mesh.shade_smooth()
    mesh.update()
    template.data = mesh


def _hardware(tree):
    names = {
        "Euro deck spoiler",
        "A lettering",
        "4 lettering",
        ". lettering",
        "8 lettering",
        "T lettering",
        "Red T insert",
        "Decklid emblem",
        "quattro lettering",
    }
    source = Path("assets/B5-Scan.blend")
    with bpy.data.libraries.load(str(source.resolve())) as (src, dst):
        # Earlier scan masters gave the first two 1s to the plates.
        names.add("1 lettering.002" if "1 lettering.002" in src.objects else "1 lettering")
        names.update(
            n for n in src.objects if n.startswith(("Ring foot", "Chrome deck ring"))
        )
        dst.objects = sorted(names.intersection(src.objects))
    for ob in dst.objects:
        ob["part"] = "Tail"
        transform = ob.matrix_basis.copy()
        parent = ob.parent
        script = parent and parent.name.startswith("Decklid scripts")
        while parent:
            transform = parent.matrix_basis @ transform
            parent = parent.parent
        ob.parent = None
        if ob.name.startswith("Euro deck spoiler"):
            _lip(ob, tree)
        elif ob.name.startswith(("Ring foot", "Chrome deck ring")):
            # Project the chrome crossover relief from the same smooth seat
            # used by decklid._emblem onto the donor's differently raked lid.
            for v in ob.data.vertices:
                x, y, z = v.co
                h = z - 0.871
                seat = 2.13323 - 0.17023 * h - 1.34849 * h * h - 0.11945 * y * y
                y *= 0.967
                z = 0.887 + h * 0.967
                hit = tree.ray_cast((2.35, y, z), (-1, 0, 0))[0]
                v.co = (hit.x + x - seat, y, z)
            ob.data.update()
        elif script:
            _, y, z = transform.translation
            # Fit each glyph tangent to the lid, including its chrome bevel.
            y -= np.sign(y) * 0.009
            dz = 0.018
            surface = tree.ray_cast((2.35, y, z + dz), (-1, 0, 0))[0].x
            depth = 0.002
            if ob.name.startswith(("quattro", "Red T")):
                depth = 0.0064 if ob.name.startswith("quattro") else 0.0047
            transform.translation = (surface + depth, y, z + dz)
        ob.matrix_world = transform
        bpy.context.collection.objects.link(ob)


def _decal(pane):
    """Small white cut vinyl inside the driver's corner of the rear window."""
    from parts import mat, mesh

    surface = BVHTree.FromPolygons(
        [v.co for v in pane.vertices], [p.vertices[:] for p in pane.polygons]
    )
    # Width, rake and the short underline follow the rear three-quarter photo.
    marks = [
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
        [(4, -6), (40, -6), (40, -4), (4, -4)],
        [(44, -6), (57, -6), (57, -4), (44, -4)],
    ]
    pts, faces = [], []
    for path in marks:
        start = len(pts)
        for u, v in path:
            y = -0.469 + 0.00148 * (u + 0.21 * v)
            x = 1.610 - 0.396 * y * y - 0.0021 * v
            hit = surface.ray_cast((x, y, 1.55), (0, 0, -1))[0]
            pts.append((x, y, hit.z + 0.0019))
        faces.append(tuple(reversed(range(start, len(pts)))))
    mark = mesh(
        "Rear window vinyl",
        pts,
        faces,
        mat("Window vinyl", "#ddddda", 0.045, 0.47),
        smooth=False,
    )
    mark["part"] = "Tail"


def fit(objects):
    """Keep optical stacks common to both variants and fit the A4 trim."""
    prefix = "aud_s4_00_lod0_"
    # Match the darker ruby lenses in the shade of the deck. Browser
    # materials also account for the bulb reflectors behind this surface.
    lens = bpy.data.materials["B5 detail_glass_red"]
    bs = lens.node_tree.nodes["Principled BSDF"]
    bs.inputs["Alpha"].default_value = 0.64
    bs.inputs["Coat Weight"].default_value = 0.66
    bs.inputs["Roughness"].default_value = 0.168
    reverse = bpy.data.materials["B5 reverse_light_lod0"]
    reverse.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.33
    _decal(objects[prefix + "glassR_window_"].data)
    emblem = objects.pop(prefix + "trunk_emblem_", None)
    if emblem is not None:
        bpy.data.objects.remove(emblem, do_unlink=True)
    for name, ob in objects.items():
        if name.startswith(prefix + "trunk_"):
            ob["part"] = "Tail"
    chrome = objects[prefix + "trunk_chrome_"].data
    bm = bmesh.new()
    bm.from_mesh(chrome)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z > 0.84], context="VERTS")
    bm.to_mesh(chrome)
    bm.free()
    tree = _press(objects[prefix + "trunk_body_"])
    from plate_refine import fit_plate

    _hardware(tree)
    fit_plate()
    _lock_and_trim(tree)


def _lock_and_trim(tree):
    """The barrel has a brushed inner face with a polished sleeve and key slot.
    The dark lower seam sits under the folded handle, clear of the plate lights."""
    from parts import box, cyl, mat, tube

    steel = mat("Lock barrel", "#96928b", 0.61, 0.36)
    gasket = mat("Trunk pull seal", "#322e2a", 0.02, 0.57)
    slot = mat("Barrel slot", "#141417", 0.06, 0.57)
    items = [
        cyl(
            "Lock barrel gasket",
            (2.1352, 0, 0.8092),
            0.01065,
            0.00113,
            gasket,
            "X",
            48,
            0.0004,
        ),
        cyl(
            "Brushed key barrel",
            (2.1359, 0, 0.8092),
            0.00955,
            0.0015,
            steel,
            "X",
            48,
            0.0006,
        ),
        box(
            "Key slot",
            (2.13672, 0, 0.8092),
            (0.00045, 0.00185, 0.0114),
            slot,
            0.00019,
            rot=(0.08, 0, 0),
        ),
    ]
    # The chrome ferrule wraps round the lock, with a slim dark separation
    # from the brushed centre. A round wire profile keeps grazing glints.
    for radius, x, thickness, finish in [
        (0.01285, 2.1346, 0.00112, gasket),
        (0.0114, 2.1359, 0.00164, mat("Polished lock bezel", "#c4c0b9", 0.9, 0.18)),
    ]:
        loop = [
            (x, radius * np.cos(t), 0.8092 + radius * np.sin(t))
            for t in np.linspace(0, 2 * np.pi, 64, endpoint=False)
        ]
        items.append(
            tube("Barrel bezel", loop, thickness, finish, cyclic=True, segments=12)
        )
    for side in (-1, 1):
        under = []
        for r in np.linspace(0.028, 0.317, 84):
            hit = tree.ray_cast((2.25, side * r, 0.793), (-1, 0, 0))[0]
            under.append(
                (
                    hit.x + 0.00012,
                    side * r,
                    0.7917 - 0.0021 * np.interp(hit.x, [2.111, 2.126], [0, 1]),
                )
            )
        items.append(tube("Pull lower seam", under, 0.00115, gasket))
    # The handle is a separate piece with a thin seal above the rolled
    # shoulder. Follow the deck crown and wrap around the rounded corners.
    path = []
    for y in np.linspace(-0.283, 0.283, 143):
        path.append((y, 0.8302 - 0.028 * y * y))
    for side in (-1, 1):
        for t in np.linspace(0.04, np.pi / 2, 32):
            p = (side * (0.283 + 0.034 * np.sin(t)), 0.796 + 0.032 * np.cos(t))
            if side == -1:
                path.insert(0, p)
            else:
                path.append(p)
    seat = []
    for y, z in path:
        hit = tree.ray_cast((2.25, y, z), (-1, 0, 0))[0]
        if hit:
            seat.append((hit.x - 0.00024, y, z))
    items.append(
        tube("Grip gasket", seat, 0.00065, mat("Grip shadow", "#979082", 0.03, 0.58))
    )
    for ob in items:
        ob["part"] = "Tail"
