"""A4 lower door seals, rolled sill and tucked floor flange. Coordinates in metres."""

import itertools

import bmesh
import bpy
from parts import mat, mesh


def _remove_skirt(group):
    # The earlier scan extrusion is attached to the arch liners. Keep both
    # liners, folding just their lower ends into the narrower fender lips.
    for ob in list(group.children):
        if ob.name.startswith(("Scan Rocker", "Door bottom strip", "Lower strip seam")):
            bpy.data.objects.remove(ob, do_unlink=True)
    for brake in ("BrakeRL", "BrakeRR"):
        for ob in list(bpy.context.scene.objects[brake].children):
            if (
                ob.name.startswith("Wheel arch end seal")
                and ob.matrix_world.translation.x < 1.26
            ):
                bpy.data.objects.remove(ob, do_unlink=True)
    data = bpy.context.scene.objects["Arch returns and lower trim"].data
    bm = bmesh.new()
    bm.from_mesh(data)
    old = [v for v in bm.verts if -0.9879 < v.co.x < 0.8979 and v.co.z < 0.2531]
    bmesh.ops.delete(bm, geom=old, context="VERTS")
    for v in bm.verts:
        x, _y, z = v.co
        if -1.02 < x < 0.93 and z < 0.399:
            t = min(1, (0.399 - z) / 0.085)
            v.co.x += t * (0.015 if x < 0 else -0.013)
            v.co.y *= 1 - 0.015 * t
    bm.to_mesh(data)
    bm.free()
    data.update()


def _flange():
    # The S4 skirt concealed a 110 mm vertical flange and a matching edge
    # of the undertray. Meet both at one turned-in seam behind the A4 sill.
    for part in ("body_black_", "body_body_", "undercarriagea_undercarriage_"):
        data = bpy.context.scene.objects["aud_s4_00_lod0_" + part].data
        for v in data.vertices:
            x, y, z = v.co
            if -0.98 < x < 0.89 and 0.67 < abs(y) < 0.75 and 0.126 < z < 0.132:
                v.co.y = (0.693 - 0.006 * x) * (1 if y > 0 else -1)
                v.co.z += 0.040
            elif (
                part == "body_black_"
                and -0.98 < x < 0.89
                and abs(y) > 0.8
                and z < 0.275
            ):
                v.co.y *= 1 - 0.025 * min(1, (0.275 - z) / 0.032)
        data.update()


def _strip(group, side, name, profile, left, right, material, radius, bend=None):
    # Each profile runs clockwise when viewed from the rear. Independent
    # swept end curves wrap the rubber down and around the door corners.
    verts, faces = [], []
    n = len(profile)
    edge = ((0, 1), (0.3, 0.3), (1, 0), (3, 0))
    for boundary, direction, steps in ((left, 1, edge), (right, -1, reversed(edge))):
        for step, inset in steps:
            for y, z in profile:
                x = boundary(z) + direction * step * radius
                if bend:
                    x += bend(y)
                verts.append(
                    (x, side * (y - 0.0054 * x - radius * inset), z - 0.009 * x)
                )
    for layer in range(len(verts) // n - 1):
        for j in range(n):
            a = layer * n + j
            b = layer * n + (j + 1) % n
            faces.append((a, a + n, b + n, b))
    faces.extend([tuple(range(n)), tuple(reversed(range(len(verts) - n, len(verts))))])
    if side < 0:
        faces = [face[::-1] for face in faces]
    ob = mesh(name, verts, faces, material, group)
    ob["part"] = "Sills"
    ob.data.polygons[-1].use_smooth = ob.data.polygons[-2].use_smooth = False


def _returns(group, side, rubber):
    # The original floor has a single flat triangle above the rear section
    # of the exhaust. Turn the floor down behind the jack point so there's
    # no daylight through the sill, without moving the exhaust or the wheels.
    floor = [
        (0.504, 0.196),
        (0.703, 0.196),
        (0.702, 0.181),
        (0.695, 0.167),
        (0.683, 0.159),
        (0.669, 0.156),
        (0.645, 0.155),
        (0.613, 0.151),
        (0.596, 0.148),
        (0.522, 0.147),
        (0.502, 0.154),
    ]
    _strip(
        group,
        side,
        "A4 rear floor return",
        floor,
        lambda z: 0.425 + (0.196 - z) * 1.4,
        lambda z: 0.868,
        mat("A4 floor liner", "#151514", 0.02, 0.91),
        0.003,
    )
    # The wheel liner turns in toward the rear tub. Its outer lip dips
    # just below the jack point, as seen in the profile view.
    rear = [
        (0.512, 0.302),
        (0.763, 0.300),
        (0.803, 0.292),
        (0.814, 0.264),
        (0.820, 0.248),
        (0.818, 0.222),
        (0.812, 0.158),
        (0.809, 0.146),
        (0.803, 0.141),
        (0.788, 0.141),
        (0.769, 0.146),
        (0.727, 0.161),
        (0.691, 0.167),
        (0.584, 0.173),
        (0.512, 0.174),
    ]
    _strip(
        group,
        side,
        "A4 rear arch liner",
        rear,
        lambda z: 0.878 - 0.088 * (0.262 - z),
        lambda z: 0.889 - 0.088 * (0.262 - z),
        mat("A4 wheelhouse liner", "#242528", 0.03, 0.79),
        0.0015,
        bend=lambda y: 0.028 * ((0.81 - y) / 0.3) ** 2,
    )
    # The existing front liner reaches 802 mm out from the centreline.
    # Wrap the remaining 18 mm around the forward jack point cover.
    front = [
        (0.786, 0.259),
        (0.819, 0.259),
        (0.822, 0.246),
        (0.817, 0.207),
        (0.808, 0.175),
        (0.800, 0.166),
        (0.794, 0.166),
        (0.786, 0.174),
    ]
    _strip(
        group,
        side,
        "A4 front wheel opening lip",
        front,
        lambda z: -0.974 + 0.085 * (0.262 - z),
        lambda z: -0.961 + 0.085 * (0.262 - z),
        rubber,
        0.0015,
    )


def _side(group, side):
    rubber = bpy.data.materials["A4 lower door rubber"]
    seal = bpy.data.materials["A4 sill seal"]
    coating = mat("Sill stone guard", "#34312f", 0.02, 0.49)
    # The inspection view shows a narrow bead below the door
    # rubbers. Its lower face rolls away from the light, into the floor.
    front = lambda z: -0.974 + 0.09 * (0.302 - z)
    back = lambda z: 0.885 - 0.12 * (0.302 - z)
    base = [
        (0.775, 0.297),
        (0.821, 0.297),
        (0.825, 0.293),
        (0.825, 0.259),
        (0.824, 0.255),
        (0.824, 0.251),
        (0.826, 0.248),
        (0.826, 0.246),
        (0.825, 0.243),
        (0.823, 0.237),
        (0.820, 0.234),
        (0.818, 0.232),
        (0.817, 0.230),
        (0.817, 0.228),
        (0.817, 0.225),
        (0.816, 0.222),
        (0.814, 0.217),
        (0.810, 0.211),
        (0.801, 0.205),
        (0.788, 0.199),
        (0.768, 0.193),
        (0.733, 0.187),
        (0.704, 0.183),
        (0.693, 0.175),
        (0.680, 0.176),
        (0.674, 0.199),
    ]
    # A shallow split at either jacking cover, independent of the door gaps.
    for lo, hi in (
        (front, lambda z: -0.868),
        (lambda z: -0.865, lambda z: 0.833),
        (lambda z: 0.836, back),
    ):
        _strip(group, side, "A4 rolled sill", base, lo, hi, coating, 0.002)
    blade = [
        (0.809, 0.300),
        (0.827, 0.301),
        (0.832, 0.301),
        (0.835, 0.299),
        (0.837, 0.294),
        (0.838, 0.285),
        (0.837, 0.275),
        (0.835, 0.268),
        (0.832, 0.262),
        (0.828, 0.258),
        (0.821, 0.257),
        (0.808, 0.258),
    ]

    def turn(z):
        return max(0, (0.288 - z) / 0.031) ** 2

    breaks = [
        front,
        lambda z: -0.883 + 0.025 * turn(z),
        lambda z: 0.170 + 0.017 * turn(z),
        lambda z: 0.848 - 0.008 * turn(z),
        back,
    ]
    for index, (lo, hi) in enumerate(itertools.pairwise(breaks)):
        edge = index in (0, 3)
        profile = (
            [(y - 0.004 * min(1, max(0, (y - 0.825) / 0.009)), z) for y, z in blade]
            if edge
            else blade
        )
        _strip(
            group,
            side,
            "A4 arch shoe" if edge else "A4 door rubber",
            profile,
            lambda z, lo=lo: lo(z) + 0.0017,
            lambda z, hi=hi: hi(z) - 0.0017,
            rubber,
            0.002,
        )
    bead = [(0.813, 0.303), (0.831, 0.303), (0.832, 0.300), (0.813, 0.296)]
    _strip(group, side, "A4 upper weather seal", bead, front, back, seal, 0.001)
    _returns(group, side, rubber)


def fit():
    group = bpy.context.scene.objects["A4Sills"]
    _remove_skirt(group)
    _flange()
    for side in (-1, 1):
        _side(group, side)
    bpy.context.view_layer.update()
