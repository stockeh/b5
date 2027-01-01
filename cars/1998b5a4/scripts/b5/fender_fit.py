"""Fit both front wings and the outer A4 cover to a common arch and shut line.
The section tables are millimetres in body coordinates, after dimensions().
"""

import bmesh
import bpy
import numpy as np
from parts import mat
from scipy.interpolate import CubicSpline, RectBivariateSpline

CUT = -1942.0

# Both sides of the join at CUT use these same stations, including
# the small return under the headlamp. Heights are pre-rake in mm.
LOWER = np.linspace(242, 403, 25)
BAND = [407, 411, 416, 421, 427, 434, 442, 453, 465, 476, 485, 491, 495]
ROLL = np.linspace(0, 1, 21)[1:]
RETURN = [(0.45, 0.88), (1.3, 1.61), (2.7, 1.96), (5, 2.05), (28, 2.1)]


def shoulder_height(t, lip):
    # Cubic rise from the upright wall to the painted ledge.
    return 495 + 3 * (1 - t) ** 2 * t * 16.7 + (3 * (1 - t) * t**2 * 0.78 + t**3) * (lip - 495)


def ease(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _crown(x):
    # Measured relative to the tire in the side and front views.
    # The stamped opening on the donor sits low at twelve o'clock. Keep
    # the two ends tangent to the unchanged bumper joint and door foot.
    return np.maximum(0, 1 - abs((x + 1350) / 256) ** 2.8) ** 1.65


def _arch(x, y, z, liner=False):
    # Trace the inner edge of the raised donor wing. The original shoulder
    # has a flat near the headlight and a second one in front of the marker.
    # Match the continuous A4 ellipse through the seam, crown and sill,
    # keeping the original 35 mm gap over the tyre at static ride height.
    dx, dz = x + 1350, z - 315
    theta = np.arctan2(dx, dz)
    u, v = np.sin(theta), np.cos(theta)
    radius = np.hypot(dx, dz)
    lip = np.array([
        (-261.9, 259.2), (-233.7, 276), (-196.2, 295.8), (-153.7, 317.3),
        (-107.8, 336.6), (-61.8, 348.7), (-14.3, 354.1), (36, 352.8),
        (86.2, 343.9), (130.5, 327.9), (173.9, 304.5), (212.4, 277),
        (249.5, 245.5), (279.1, 217.6), (303.8, 186.2), (330.1, 148.2),
    ])
    a, b = lip.T
    source = CubicSpline(np.arctan2(a, b), np.hypot(a, b))
    old = source(np.clip(theta, source.x[0], source.x[-1]))
    target = 1 / np.hypot(u / 381, v / 354)
    weight = (
        ease(-1620, -1560, x) * ease(1.26, 0.58, theta)
        * ease(-990, -1035, x) * ease(406, 499, z) * ease(758, 830, abs(y))
    )
    # Carry the correction across the whole folded rim, then fade through
    # the shoulder before reaching the existing hood or lamp shut lines.
    d = radius - old
    delta = (target - old) * weight * ease(97, 29, d)
    if not liner:
        # The flat return is narrower on the A4. Ease the flare back into
        # the door panel instead of carrying the S4 bulge to the repeater.
        delta -= 4.5 * weight * ease(0, 23, d) * ease(44, 24, d)
        y -= np.sign(y) * 4.7 * weight * ease(0.18, 0.65, theta) * ease(73, 16, d)
    x += u * delta
    z += v * delta
    if liner:
        # Recess the upper splash guard inside the outer rolled lip so a
        # compressed, steered wheel has room to travel into the arch.
        z += 27 * ease(862, 834, abs(y)) * ease(442, 605, z) * ease(405, 155, abs(dx))
        # Tuck the inboard plastic behind the boot of the original shell.
        # The scan and donor liners crossed each other aft of the wheel.
        tuck = ease(80, 190, dx) * ease(465, 390, dx) * ease(254, 285, z)
        x += 15 * tuck * u
        z += 15 * tuck * np.maximum(v, 0)
        y -= 11 * np.sign(y) * ease(735, 838, abs(y)) * tuck


def _shoulder(mesh):
    # The scan follows the arch in radial strips. Fair the normals across
    # neighbouring strips in arc length and distance from the turned edge.
    # Keep the folded lip, lamp and door shut lines out of this averaging.
    p = np.array([v.co[:] for v in mesh.vertices]) * 1000
    n = np.array([v.normal[:] for v in mesh.vertices])
    x, y, z = p.T
    dx, dz = x + 1350, z - 315
    theta = np.arctan2(dx, dz)
    d = np.hypot(dx, dz) - 1 / np.hypot(np.sin(theta) / 381, np.cos(theta) / 354)
    weight = (
        ease(-1655, -1590, x) * ease(-972, -1030, x)
        * ease(493, 562, z) * ease(747, 693, z)
        * ease(21, 36, d) * ease(112, 72, d)
    )
    target = np.zeros_like(n)
    for sign in (-1, 1):
        i = np.flatnonzero(
            (x > -1680) & (x < -970) & (sign * y > 800)
            & (z > 485) & (z < 760) & (d > 3) & (d < 138)
            & (sign * n[:, 1] > 0.65)
        )
        spread = 10 + 11 * ease(0.07, 0.57, theta[i])
        r = ((d[i, None] - d[i]) / spread[:, None]) ** 2
        a = ((theta[i, None] - theta[i]) / 0.13) ** 2
        w = np.exp(-0.5 * (r + a))
        fair = w @ n[i] / w.sum(axis=1)[:, None]
        target[i] = n[i] + 0.92 * weight[i, None] * (fair - n[i])
    target /= np.maximum(1e-6, np.linalg.norm(target, axis=1)[:, None])
    mesh.normals_split_custom_set_from_vertices(target.tolist())


def wing():
    for n in ("body", "black", "frame"):
        o = bpy.context.scene.objects["aud_s4_00_lod0_body_" + n + "_"]
        p = np.array([v.co[:] for v in o.data.vertices]) * 1000
        x, y, z = p.T
        h = np.abs(y)
        # Restore the horizontal stamped flange and roll. The original S4
        # moulding descends by 17 mm where the arch meets the A4 fascia.
        m = (x > -1836) & (x < -1500) & (z < 648) & (h > 772)
        old = np.interp(
            x,
            [-1835, -1779, -1757, -1730, -1721, -1666, -1631, -1626, -1609, -1590],
            [573.35, 573.35, 572.7, 570.8, 570, 562.6, 556.6, 559.3, 570.9, 582],
        )
        rise = np.where(
            x < -1630,
            573.3 - old,
            np.interp(
                x,
                [-1630, -1626, -1609, -1590, -1569, -1548, -1510],
                [16.6, 14.5, 10.8, 7, 4.2, 2, 0],
            ),
        )
        amount = rise * (1 - ease(old + 15, old + 68, z))
        z[m] += amount[m]
        x[m] += (0.92 * amount * ease(-1720, -1652, x))[m]
        crown = 21.5 * _crown(x)
        z += crown * ease(760, 805, h) * ease(520, 585, z) * ease(798, 674, z)
        _arch(x, y, z)
        o.data.vertices.foreach_set("co", (p * 0.001).astype("f").ravel())
        o.data.update()
        if n == "body":
            _shoulder(o.data)


def _trim_liner(o):
    bm = bmesh.new()
    bm.from_mesh(o.data)
    for c in [CUT, -1580.0]:
        bmesh.ops.bisect_plane(
            bm,
            geom=list(bm.verts) + list(bm.edges) + list(bm.faces),
            plane_co=(c * 0.001, 0, 0),
            plane_no=(1, 0, 0),
            dist=1e-7,
        )
    kill = [
        v
        for v in bm.verts
        if CUT * 0.001 + 1e-6 < v.co.x < -1.580001
    ]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()


def patch(label, grid, material, parent, sign):
    m, n, _ = grid.shape
    starts = (np.arange(m - 1)[:, None] * n + np.arange(n - 1)).ravel()
    f = np.column_stack([starts, starts + n, starts + n + 1, starts + 1])
    if sign < 0:
        f = f[:, ::-1]
    grid[:, :, 1] *= sign
    mesh = bpy.data.meshes.new(label)
    mesh.from_pydata((grid.reshape(-1, 3) * 0.001).tolist(), [], f.tolist())
    mesh.materials.append(material)
    mesh.shade_smooth()
    mesh.update()
    ob = bpy.data.objects.new(label, mesh)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = parent.parent
    ob["part"] = parent["part"]
    return ob


def polish(obj, grid):
    # Use the differential of the fitted surface across both sides of the
    # joint so the narrow source triangles cannot interrupt a reflection.
    p = np.array([v.co[:] for v in obj.data.vertices]) * 1000
    x, y, z = p.T
    ni = np.array([v.normal[:] for v in obj.data.vertices])
    h = ease(-2030, -1950, x) * (1 - ease(-1920, -1875, x)) * ease(562, 557, z)
    nt = np.column_stack((-grid.ev(x, z, dx=1), np.sign(y), -grid.ev(x, z, dy=1)))
    nt /= np.linalg.norm(nt, axis=1)[:, None]
    q = ni + (nt - ni) * h[:, None]
    q /= np.maximum(1e-6, np.linalg.norm(q, axis=1)[:, None])
    obj.data.normals_split_custom_set_from_vertices(q.tolist())


def cover_inset(x, z):
    # In the head-on reference the tire shoulder appears alongside the
    # lower cover. Draw the arch end inward below its widest section, then
    # turn the black valance farther under the car. Dimensions in mm before
    # front_fit's vertical rake. Leave the forward intake splice stationary.
    return ease(CUT, -1731, x) * (30 * ease(488, 244, z) + 39 * ease(242, 147, z))


def cover_surface():
    # Horizontal slices of the pressed cover from the lamp around to the opening.
    x = np.array([-2015, CUT, -1890, -1830, -1775, -1720, -1665, -1610])
    z = np.array([242, 300, 395, 460, 490, 511, 533, 550, 562.5])
    return RectBivariateSpline(
        x,
        z,
        np.array(
            [
                [692, 709, 738, 750, 750, 743, 724, 704, 683],
                [760, 769, 781, 785, 785, 782, 767, 749, 738],
                [784, 790, 801, 804, 804, 801, 789, 773, 758],
                [805, 810, 818, 820, 820, 816, 804, 791, 778],
                [825, 826, 830, 831, 831, 828, 820, 810, 798],
                [844, 845, 842, 841, 841, 840, 836, 829, 819],
                [849, 849, 849, 847, 847, 847, 846, 844, 844],
                [850, 850, 850, 849, 849, 849, 849, 849, 849],
            ]
        ) - cover_inset(x[:, None], z),
    )


def fit():
    wing()
    scene = bpy.context.scene
    bumper = scene.objects["Scan Front bumper"]
    arch = scene.objects["Arch returns and lower trim"]
    _trim_liner(arch)
    grid = cover_surface()
    opening = CubicSpline(
        [147, 242, 315, 400, 475, 530, 565, 575, 592],
        [-1731, -1731, -1727, -1714, -1684, -1647, -1614, -1603, -1582],
    )
    # The wheel liner stays on the scan. Its front edge supplies the
    # common section for the black return at the end of the new cover.
    p = np.array([v.co[:] for v in arch.data.vertices]) * 1000
    x, y, z = p.T
    w = ease(-2010, -1957, x) * (x < CUT + 0.01)
    z += 14 * _crown(x) * ease(530, 650, abs(y)) * ease(530, 620, z)
    _arch(x, y, z, liner=True)
    h = grid.ev(x, z)
    t = np.clip((242 - z) / 95, 0, 1)
    h -= 57 * t * t + 2 * ease(242, 235, z)
    y += (np.sign(y) * h - y) * w
    arch.data.vertices.foreach_set("co", (p * 0.001).astype("f").ravel())
    arch.data.update()
    paint = bumper.active_material
    rubber = arch.active_material
    gasket = mat("A4 front joint liner", "#17151a", 0.015, 0.68)
    for sign in [1, -1]:

        def section(o, sign=sign):
            s = np.asarray([v.co[:] for v in o.data.vertices]) * 1000
            s = s[(abs(s[:, 0] - CUT) < 0.002) & (sign * s[:, 1] > 590)]
            s = s[s[:, 2].argsort()]
            return s[:, 2], sign * s[:, 1]

        # Use the same contour as the nose from the lower seam to
        # the rounded lip just below the indicator.
        z = np.r_[LOWER, BAND, shoulder_height(ROLL, 562)]

        def coords(z):
            a = opening(z)
            x = CUT + (a[:, None] - CUT) * np.linspace(0, 1, 107)
            return x, np.broadcast_to(z[:, None], x.shape).copy()

        x, v = coords(z)
        y = grid.ev(x, v)
        y -= ease(515, 562, v) * CubicSpline(
            [-1942, -1890, -1828, -1779, -1730, -1690, -1657, -1632, -1610],
            [0, 0, 1.7, 0.3, 2.3, 6.5, 6.2, 5, 1.1],
        )(x)
        # The cover rounds into the wheel opening, leaving a thin bright
        # return. Make this a real rolled edge on both sides of the car.
        y -= 4.2 * ease(24, 0, x[:, -1:] - x) * ease(571, 518, v)
        h = 562.15 + 5.35 * ease(-1841, -1823, x)
        v += ease(529, 562, v) * (h - 562) * ease(CUT, -1898, x)
        a = np.stack((x, y, v), axis=-1)
        x, y, v = a[-1].T
        edge = []
        for depth, lift in RETURN:
            edge.append(np.array([x, y - depth, v + lift]).T)
        wall = np.concatenate([a, np.array(edge)])
        # The pressed arch turns in behind the tire. Mirror each side from
        # the same control polygon to keep the rolled edge consistent.
        lip = wall[:, -1].copy()
        liner = np.stack(
            [lip, lip - [0.6, 1, 0], lip - [1.4, 3, 0], lip - [1.4, 31, 0]], axis=1
        )
        shell = patch("Front wing closure", wall, paint, bumper, sign)
        polish(shell, grid)
        shell.data.materials.append(gasket)
        for face in shell.data.polygons[-(len(x) - 1) :]:
            face.material_index = 1
        patch("Front lip turnover", liner, paint, bumper, sign)
        # The old scan liner shares its boundary with the scan's lip. Restore
        # the black shield out to the retained upper arch, behind the new fold.
        k = np.r_[np.linspace(242, 565, 70), np.linspace(567, 601, 15)]
        rise = ease(511, 600, k)
        shield = np.stack(
            [opening(k) - 2 - 6 * rise, 819 - cover_inset(opening(k), k), k + 16 * rise],
            axis=-1,
        )
        shell = np.stack(
            [
                shield,
                shield - [1, 29, 0],
                shield - [6, 116, -4],
                shield - [20, 295, -18],
            ],
            axis=1,
        )
        patch("A4 front shield", shell, rubber, arch, sign)
        seam = np.stack([edge[3] - [0, 4, 2], edge[3] + [0, -4, 5.1]])
        seam = seam[:, seam[0, :, 0] > -1838]
        patch("Front wing seam", seam, gasket, bumper, sign)
        zt, yt = section(arch)
        z = np.unique(np.r_[zt, np.linspace(148, 241, 24)])
        x, v = coords(z)
        t = (242 - v) / 95
        y = grid.ev(x, np.full_like(x, 242.0))
        # The fitted grid already contains the inset at the painted joint.
        y -= cover_inset(x, v) - cover_inset(x, 242)
        y -= 2 + 12 * t * t + (45 * t * t) * (1 - ease(CUT, -1730, x))
        y += (
            np.interp(v, zt, yt) - (grid.ev(CUT + v * 0, 242 + v * 0) - 2 - 57 * t * t)
        ) * (1 - ease(CUT, -1835, x))
        apron = np.stack([x, y, v], axis=-1)
        apron = np.concatenate([apron, a[:1]])
        lip = apron[:, -1].copy()
        # Fold the chin back into the mud shield. The back edge sits
        # behind the valance and rolls up clear of the steering envelope.
        liner = np.stack(
            [
                lip, lip - [0.8, 1, 0], lip - [1.4, 3, 0], lip - [1.4, 19, 0],
                lip + [5, -32, 4], lip + [12, -80, 10], lip + [12, -172, 13],
            ],
            axis=1,
        )
        liner[:, 5:, 0] += 20 * ease(199, 167, lip[:, 2:3])
        patch("Chin return", apron, rubber, arch, sign)
        patch("Chin arch return", liner, rubber, arch, sign)
