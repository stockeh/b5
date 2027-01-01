"""A4 rear cover, shaped on transverse sections of the measured shell.

Run after donor.dimensions(). The section coordinates are millimetres in
the car frame, measured about X=1470 at the rear wheel opening.
"""

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from parts import box, mat, mesh


def _ease(a, b, v):
    u = np.clip((v - a) / (b - a), 0, 1)
    return u * u * (3 - 2 * u)


def _profile(angle, keys, radii):
    """C2 spline through each measured section, mirrored at the centre."""
    x = np.r_[-np.array(keys[:0:-1]), keys]
    y = np.r_[radii[:0:-1], radii]
    h = np.diff(x)
    system = np.diag(2 * (h[1:] + h[:-1])) + np.diag(h[1:-1], 1) + np.diag(h[1:-1], -1)
    k = np.r_[0, np.linalg.solve(system, 6 * np.diff(np.diff(y) / h)), 0]
    i = np.clip(np.searchsorted(x, angle) - 1, 0, len(h) - 1)
    t = (angle - x[i]) / h[i]
    b = 1 - t
    return (
        y[i] * b
        + y[i + 1] * t
        + h[i] ** 2 / 6 * ((b**3 - b) * k[i] + (t**3 - t) * k[i + 1])
    )


def _fair(rows, passes=2):
    # Cut the corners of the control polygon to form the small edge radii.
    grid = np.array(rows)
    for _ in range(passes):
        q = (grid[:-1] * 3 + grid[1:]) / 4
        r = (grid[1:] * 3 + grid[:-1]) / 4
        grid = np.concatenate(
            (grid[:1], np.stack((q, r), axis=1).reshape((-1, *q.shape[1:])), grid[-1:])
        )
    return grid


def _skin(name, rows, finish, existing=None):
    m, n, _ = rows.shape
    starts = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
    faces = np.column_stack((starts, starts + n, starts + n + 1, starts + 1))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata((rows.reshape(-1, 3) * 0.001).tolist(), [], faces.tolist())
    mesh.materials.append(finish)
    mesh.shade_smooth()
    mesh.update()
    if existing is not None:
        existing.data = mesh
        if "cycles" in existing:
            del existing["cycles"]
        return existing
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = bpy.context.scene.objects["A4Rear"]
    ob["part"] = "Rear"
    return ob


def _remove_old_valance():
    # The original wheel-well returns and the scan's skirt are one mesh.
    # Keep the arch faces, through and including the rear vertical closure.
    ob = bpy.context.scene.objects["Arch returns and lower trim"]
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    verts = [
        v
        for v in bm.verts
        if v.co.x > 1.54 and v.co.z < 0.2952 and (v.co.x > 1.6221 or v.co.z < 0.2949)
    ]
    bmesh.ops.delete(bm, geom=verts, context="VERTS")
    bm.to_mesh(ob.data)
    bm.free()


def _cover():
    scene = bpy.context.scene
    old = scene.objects["Scan Rear bumper"]
    paint = old.active_material
    rubber = bpy.data.materials["Scan returns"]
    _remove_old_valance()
    # Shorten the tray behind the valance and mitre its corners so the
    # hidden closure stays clear of the rounded bumper.
    tray = scene.objects["Rear undertray"]
    bm = bmesh.new()
    bm.from_mesh(tray.data)
    for v in bm.verts:
        if v.co.x > 0:
            v.co.x = 2.001 - tray.matrix_world.translation.x
    for sign in (1, -1):
        plane = tray.matrix_world.inverted() @ Vector((2.00, sign * 0.410, 0.22))
        section = bmesh.ops.bisect_plane(
            bm,
            geom=list(bm.verts) + list(bm.edges) + list(bm.faces),
            plane_co=plane,
            plane_no=Vector((1, sign, 0)),
            clear_outer=True,
        )["geom_cut"]
        bmesh.ops.holes_fill(
            bm, edges=[e for e in section if isinstance(e, bmesh.types.BMEdge)]
        )
    bm.to_mesh(tray.data)
    bm.free()
    # Sample densely at the quarter-panel step and outlet cut-out.
    side = np.unique(
        np.r_[
            np.linspace(0, 90, 151), np.linspace(34, 38, 15), np.linspace(19, 37, 39)
        ].round(6)
    )
    d = np.r_[-side[:0:-1], side]
    u = abs(d)
    # The A4 boot hem and the strip under each lamp differ in height by 11 mm.
    # Start the cover just below each. Carry the corner into the same shoulder
    # to avoid the tall flat ledge around the old scan.
    belt = _profile(
        u,
        [
            0,
            10,
            20,
            25,
            30,
            34,
            36,
            39,
            42,
            45,
            48,
            51,
            54,
            57,
            60,
            64,
            68,
            72,
            76,
            78,
            80,
            82,
            84,
            86,
            88,
            90,
        ],
        [
            679.5,
            687,
            712,
            731,
            756,
            779,
            790,
            805,
            819,
            833,
            846,
            853,
            855,
            850,
            843,
            832,
            821,
            813,
            808,
            806,
            806,
            811,
            820,
            830,
            834,
            835,
        ],
    )
    forward = _ease(50, 78, u)
    ztop = 555.1 + 11.9 * _ease(35.53, 36.50, u) - 1.2 * forward
    # Crease between painted skin and textured lower apron.
    zfoot = 314 - 15 * _ease(48, 76, u)
    # The pressed line on the painted cover turns into the slope
    # about halfway down, fading out at the wheel opening.
    crease = 433 - 17 * _ease(35, 55, u)
    # The square shoulder rolls over quickly in 3059 at 12.60 s, above a
    # nearly vertical section ending in a shallow break and a tucked lower face.
    keys = [
        0,
        10,
        20,
        25,
        30,
        35,
        40,
        43,
        45,
        47,
        50,
        53,
        56,
        60,
        64,
        68,
        72,
        76,
        80,
        84,
        87,
        90,
    ]
    shoulder = _profile(
        u,
        keys,
        [
            797.534,
            803.5,
            821,
            834,
            851,
            871.5,
            891,
            898.5,
            901.5,
            902,
            901.3,
            899.7,
            895.1,
            883.5,
            867,
            854,
            845,
            836,
            829,
            817,
            814,
            811,
        ],
    )
    corner = 1 - _ease(43, 76, u)
    foot = (
        shoulder
        - 35 * corner
        - 17 * (1 - corner)
        + 5 * _ease(16, 35, u) * (1 - _ease(51, 64, u))
    )

    # The two golden-hour views constrain the shoulder and the
    # lower break separately. Leave the centre and hem in place.
    shoulder += 5 * _ease(25, 40, u) * (1 - _ease(52, 65, u))
    foot -= 7 * _ease(24, 39, u) * (1 - _ease(54, 68, u))

    # The lower corner blends into a flatter flank below the lamp.
    foot += 15 * _ease(46, 58, u) * (1 - _ease(62, 75, u))
    shoulder += 1.6 * _ease(44, 51, u) * (1 - _ease(52, 58, u))

    # Fair the reflected line onto the arch where the sections rotate.
    # The source belt remains the datum for the complete upper joint.
    weights = np.exp(-0.5 * ((u[:, None] - u[None, :]) / 3.8) ** 2)
    weights /= weights.sum(axis=1, keepdims=True)
    strength = _ease(52, 63, u) * (1 - _ease(78, 89, u))

    # Bend the ends of the section to trace the actual wheel-arch cut.
    def line(r, z, trim=0):
        z = z + np.zeros_like(d)
        arch = 1260 + 362 * np.sqrt(
            np.clip(1 - (np.maximum(z - 315, 0) / 314) ** 2, 0, 1)
        )
        angle = u - (90 - np.degrees(np.arctan2(838, arch - 1470))) * _ease(61, 91, u)
        x = 1470 + r * np.cos(np.radians(angle))
        y = r * np.sin(np.radians(angle))
        t = _ease(71, 90, u)
        x += (arch - x[-1]) * t
        # Carry the wheel opening into the quarter, losing the strong
        # scan flare as it approaches the top joint.
        top = _ease(492, 565, z)
        wing = 838.32 - 3.5 * top - trim - 4 * (1 - top) * _ease(370, 286, z)
        gap = x - arch
        slope = (1 - top) * 0.18 + top * 0.305
        profile = wing - slope * gap * (1 - 0.28 * _ease(100, 255, gap))
        profile += top * (1 - _ease(18, 95, gap)) * gap * 0.19
        blend = _ease(63 + 7 * top, 88 + top, u)
        y += (profile - y) * blend
        mix = strength * (1 - top)
        x += (weights @ x - x) * mix
        y += (weights @ y - y) * mix
        return np.stack([x, y * np.sign(d), z], axis=-1)

    first = belt + 2.7
    high = 556 + 9 * _ease(33, 46, u)
    shoulder_z = 557 + 9 * _ease(37, 62, u)

    def upper(travel):
        # Use a slightly longer roll down the side to blend into the arch.
        taper = _ease(37, 55, u) * (1 - _ease(64, 79, u))
        blend = travel - 2.8 * taper * (travel * (1 - travel)) ** 2
        return first + (shoulder - first) * blend

    cover = _fair(
        [
            line(first - 13, ztop - 0.5, 13),
            line(first - 3.8, ztop, 3.8),
            line(first - 1, ztop, 1),
            line(first, ztop - 1.2),
            line(upper(0.031), 0.8 * ztop + 0.2 * high - 7),
            line(upper(0.14), 0.22 * ztop + 0.78 * high - 13),
            line(upper(0.333), high - 18),
            line(upper(0.58), shoulder_z - 24),
            line(upper(0.774), shoulder_z - 31),
            line(upper(0.901), shoulder_z - 43),
            line(upper(0.967), shoulder_z - 59),
            line(upper(0.99), shoulder_z - 79),
            line(shoulder, 465),
            line(shoulder, crease + 8),
            line(shoulder - 0.42, crease + 2),
            line(shoulder - 1.12, crease - 2),
            line(shoulder - 2.45, crease - 7),
            line(shoulder - (shoulder - foot) * 0.36, crease - 43),
            line(foot + 5.2, zfoot + 14),
            line(foot + 0.55, zfoot + 2),
            line(foot - 0.4, zfoot + 0.35),
            line(foot - 1.8, zfoot, 1.8),
            line(foot - 13, zfoot, 13),
        ]
    )
    _skin("A4 cover | continuous return", cover, paint, old)
    # The gasket sits inside the reveal, behind the painted bead.
    seal = mat("A4 bumper gasket", "#252126", 0.015, 0.7)
    _skin(
        "Bumper joint liner",
        np.stack(
            [
                line(belt - 4, ztop + 4, 4),
                line(belt - 1.6, ztop + 1, 1.6),
                line(belt - 1.6, ztop - 5, 1.6),
            ]
        ),
        seal,
    )
    # A twin-outlet recess shifts the valance into the underbody only on
    # the left. Shape it in local plate coordinates before forming the roll.
    depth = 1 - _ease(47, 76, u) * 0.63

    def val(step, drop):
        points = line(foot - step * depth, zfoot - drop, step * 0.46)
        # Cut the return around the actual tube axes, even inside the
        # apron where radial sections have already turned under the car.
        cut = (1 - _ease(42, 106, abs(points[:, 1] + 413.37))) * max(drop - 9, 0)
        points[:, 0] -= 0.77 * cut
        points[:, 2] += 0.80 * cut
        return points

    apron = _fair(
        [
            val(11, -3),
            val(7, 0.1),
            val(6, 2),
            val(6.5, 6),
            val(11, 23),
            val(15.5, 37),
            val(17, 44),
            val(17.3, 49),
            val(16, 54),
            val(16, 59),
            val(21, 65),
            val(29, 72),
            val(43, 83),
            val(70, 94),
            val(95, 101),
            val(131, 107),
        ]
    )
    _skin("A4 textured rear apron", apron, rubber)
    # Roll both ends into the wheelhouse. The old vertical returns stop
    # at the bumper seam, leaving daylight behind the rear splash guards.
    for edge in (apron[:, 0], apron[:, -1]):
        side = np.sign(edge[0, 1])
        tuck = np.stack([
            edge,
            edge - [1.4, side * 0.8, 0],
            edge - [2.5, side * 2.5, 0],
            edge - [3.0, side * 9, 0],
            edge - [3.0, side * 104, 0],
        ], axis=1)
        _skin("A4 rear apron return", tuck if side > 0 else tuck[:, ::-1], rubber)
    # Joint between the quarter and the small painted underlamp panel.
    # The donor has a moulded groove, but leaves it the same colour as paint.
    for sign in [-1, 1]:
        rows = []
        for z in (621.2, 618, 595.5, 573, 566):
            x = 1929.0 + (z - 595.5) * 0.029
            y = 717.2 + (z - 595.5) * 0.13
            rows.append(
                [
                    (x - sign * 1.25, sign * y + 0.625, z),
                    (x + sign * 1.25, sign * y - 0.625, z),
                ]
            )
        _skin("A4 underlamp reveal", np.array(rows)[:, ::-1], seal)


def _outlets():
    # The two circular mouths on the original S4 are 73.34 mm apart.
    # Match their 65 mm rolled outside diameter, 53 mm bore and 0.37
    # slash cut. The rear views put the bottom of the roll just
    # below the A4 apron. Only the tail section differs from the donor.
    parent = bpy.context.scene.objects["A4Rear"]
    shell = mat("Heat darkened exhaust", "#413c38", 0.69, 0.48)
    lip = mat("Rolled exhaust steel", "#88837e", 0.83, 0.34)
    soot = mat("Tailpipe soot", "#090907", 0.04, 0.82)
    # A dark silencer end plate fills the recess behind the two necks.
    box(
        "Rear silencer", (1.925, -0.41337, 0.253), (0.164, 0.198, 0.106),
        shell, bevel=0.016, parent=parent,
    )
    section = [
        # Distance behind the mouth, radius, material for following strip.
        (172, 30.4, 0), (17, 30.4, 0), (9, 31.6, 0), (5, 32.4, 1),
        (2.7, 32.3, 1), (1, 31.6, 1), (0, 30.1, 1), (0.3, 28.5, 1),
        (1.6, 27.1, 1), (4, 26.5, 0), (10, 26.5, 2), (104, 26.5, 2),
    ]
    count = 48
    theta = np.arange(count) * (2 * np.pi / count)
    for axis in (-450.04, -376.70):
        rows, faces = [], []
        for j, (depth, radius, _) in enumerate(section):
            dz = radius * np.sin(theta)
            x = 2166 - depth + (0.37 if j else 0) * dz
            rows.extend(zip(x, axis + radius * np.cos(theta), 245 + dz))
            if j:
                for i in range(count):
                    a = (j - 1) * count + i
                    b = (j - 1) * count + (i + 1) % count
                    faces.append((a, b, b + count, a + count))
        faces.append(tuple(range(len(rows) - count, len(rows))))
        obj = mesh("Twin outlet", (np.array(rows) * 0.001).tolist(), faces, shell, parent)
        obj.data.materials.append(lip)
        obj.data.materials.append(soot)
        for face in obj.data.polygons:
            face.material_index = section[face.index // count][2]
        obj.data.polygons[-1].use_smooth = False


def _pressing():
    # The lower scribe on the A4 stamping continues from the foot of the
    # number-plate well. Move the donor swage down to meet that tangent.
    # Keep the folded edge, lock, weatherseal and light apertures fixed.
    scene = bpy.context.scene
    for finish in ("body", "black"):
        mesh = scene.objects["aud_s4_00_lod0_trunk_" + finish + "_"].data
        pts = np.array([v.co[:] for v in mesh.vertices]) * 1000
        x, y, z = pts.T
        r = abs(y)
        h = np.interp(r, [300, 322, 380, 458], [642, 642, 640.7, 639.5])
        side = _ease(299, 320, r) * (1 - _ease(476.2, 482, r))
        lower = (
            side * _ease(595, 632, z) * (1 - _ease(646, 674, z)) * _ease(2080, 2105, x)
        )
        x -= 1.04 * np.exp(-(((z - h) / 1.49) ** 2)) * lower
        z -= 19.4 * lower
        corner = _ease(430, 475, r) * lower
        x += 0.94 * corner
        y -= 4.8 * np.sign(y) * corner
        # The recess flares slightly from the pull down toward the plate.
        q = _ease(162, 287, r) * (1 - _ease(315, 406, r)) * _ease(2040, 2100, x)
        delta = q * _ease(580, 620, z) * (1 - _ease(770, 836, z)) * 11
        x -= 0.19 * ((r + delta) ** 2 - r**2) * 0.001 * _ease(2100, 2135, x)
        y += np.sign(y) * delta
        mesh.vertices.foreach_set("co", (pts * 0.001).astype("f").ravel())
        mesh.update()


def fit():
    """Apply just the fitted A4 rear geometry after dimensioning."""
    _cover()
    _outlets()
    _pressing()
