"""Build a matched, switchable B5 from the supplied S4 and the fitted A4 scan.

Run after scan.py. Pass the supplied ZIP as a positional argument once.
Subsequent runs can use the cached original FBX import in build/donor.
"""

import argparse
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import bpy
import numpy as np
from mathutils import Matrix, Quaternion
from parts import group, mat

work = Path("build/donor").resolve()
original = Path("assets/B5-Scan.blend").resolve()
asset = Path("assets/B5-Rebuilt.blend").resolve()
variants = ("Front", "Sills", "Rear", "Tail", "Rolling", "Bonnet", "Mirrors", "Lights")


def source(archive):
    work.mkdir(parents=True, exist_ok=True)
    with ZipFile(archive) as z:
        for f in z.infolist():
            path = Path(f.filename)
            if (
                path.parent == Path("textures") and path.suffix == ".png"
            ) or f.filename == "source/2000 Audi S4.fbx":
                z.extract(f, work)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(
        filepath=str(work / "source/2000 Audi S4.fbx"),
        use_image_search=False,
        use_anim=False,
    )
    bpy.ops.wm.save_as_mainfile(filepath=str(work / "raw.blend"))


def materials():
    # Rebuild the shaders from the supplied maps. The FBX contains old
    # absolute reflection paths. Use the measured showroom environment.
    swatches = {
        "body": ("#eae4d8", 0.145, 0.305),
        "chrome": ("#dee0e2", 0.98, 0.14),
        "metal": ("#a0a0a2", 0.86, 0.29),
        "rim": ("#cacaca", 0.71, 0.23),
        "outer_rim": ("#cccac7", 0.79, 0.18),
        "inner_rim": ("#494749", 0.45, 0.44),
        "chrome_rim": ("#eeeeee", 0.96, 0.13),
        "window": ("#243445", 0.07, 0.076, 0.47),
        "glass": ("#cfdeeb", 0.04, 0.085, 0.16),
        "detail_glass_red": ("#9c0127", 0.08, 0.119, 0.46),
        "detail_glass_amber": ("#ffae49", 0.19, 0.15, 0.44),
        "detail_glass_clear": ("#e9e8df", 0.07, 0.126, 0.25),
        "reflector": ("#d2cfc6", 0.67, 0.14),
        "textured_reflector": ("#dfdbd9", 0.51, 0.218),
        "tail_light_lod0": ("#ded8d3", 0.26, 0.28),
        "reverse_light_lod0": ("#d1ced0", 0.54, 0.24),
        "head_light": ("#e4e4d5", 0.44, 0.22),
        "black": ("#17181b", 0.04, 0.46),
        "black_glass": ("#0d1015", 0.1, 0.19),
        "rubber_trim": ("#131415", 0.01, 0.51),
        "defrost_lines": ("#6b4a42", 0.41, 0.52),
        "leather": ("#c2beae", 0, 0.55),
        "bump_leather": ("#36373b", 0, 0.52),
        "cloth": ("#273256", 0, 0.75),
        "headliner": ("#faf9f4", 0, 0.93),
        "mottled": ("#42588f", 0, 0.95),
        "plastic": ("#34363c", 0, 0.52),
        "bump_plastic": ("#1d3555", 0, 0.54),
        "bump_plastic3": ("#1d1f21", 0, 0.63),
        "plastic2": ("#35363a", 0.1, 0.49),
        "wood": ("#22325a", 0, 0.41),
        "gauge_needle": ("#f4411a", 0, 0.39),
        "mirrorLeft": ("#829fb2", 1, 0.033),
        "mirrorRight": ("#829fb2", 1, 0.033),
        "mirrorMiddle": ("#c1c7ca", 1, 0.033),
        "tire": ("#242425", 0.0, 0.67),
        "wheel_black": ("#17181b", 0.06, 0.44),
        "misc": ("#666463", 0.51, 0.36),
        "matte_colors": ("#454650", 0.03, 0.47),
    }
    maps = {
        "lights_lod0": (
            "tail_light_lod0",
            "reverse_light_lod0",
            "textured_reflector",
            "reflector",
            "head_light",
        ),
        "nodamage_lod0": (
            "body",
            "frame",
            "emblem",
            "misc",
            "plastic2",
            "matte_colors",
        ),
        "interior_lod0": ("badge", "gauge_emissive", "digital_gauge", "reflector_cp"),
        "wheel_lod0": ("rim", "chrome_rim"),
        "undercarriage": ("undercarriage",),
        "bumper_frame": ("bumper_frame",),
    }
    for old in list(bpy.data.materials):
        key = old.name
        if not old.users:
            continue
        m = mat("B5 " + key, *swatches.get(key, ("#28292d", 0.06, 0.45)))
        nodes = m.node_tree.nodes
        bs = nodes["Principled BSDF"]
        if key in ("body", "detail_glass_red", "rim", "detail_glass_clear"):
            bs.inputs["Coat Weight"].default_value = 1.0
            bs.inputs["Coat Roughness"].default_value = 0.095
        for stem, names in maps.items():
            if key not in names:
                continue
            tex = nodes.new("ShaderNodeTexImage")
            tex.location = (-540, 300)
            tex.image = bpy.data.images.load(
                str(work / "textures" / (stem + ".png")), check_existing=True
            )
            tex.image.pack()
            m.node_tree.links.new(tex.outputs[0], bs.inputs["Base Color"])
        old.user_remap(m)


def aligned():
    bpy.ops.wm.open_mainfile(filepath=str(work / "raw.blend"), use_scripts=False)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.context.view_layer.active_layer_collection = (
        bpy.context.view_layer.layer_collection
    )
    bpy.context.view_layer.update()
    # Hub centres measure -1.334 and 1.2705 on the original, front to rear.
    basis = Matrix(((0, 1, 0, -0.014), (-1, 0, 0, 0), (0, 0, 1, 0.103), (0, 0, 0, 1)))
    objects = {}
    transforms = {
        o: basis @ o.matrix_world for o in bpy.context.scene.objects if o.type == "MESH"
    }
    for o, m in transforms.items():
        if o.data.users > 1:
            o.data = o.data.copy()
        o.parent = None
        o.data.transform(m)
        o.matrix_world = Matrix.Identity(4)
        if not any(s in o.name for s in ("_wheel_", "_caliper", "_rotor")):
            for v in o.data.vertices:
                t = min(1, max(0, (-v.co.x - 1.48) / 0.30))
                v.co.z += 0.033 * t * t * (3 - 2 * t)
        o.data.update()
        objects[o.name] = o
    materials()
    return objects


def part(name):
    if "_steering_wheel_" in name:
        return "Common"
    if "_bumperFa_" in name or "_bumperFrameF_" in name:
        return "Front"
    if "_bumperRa_" in name or "_bumperFrameR_" in name or "_exhausta_" in name:
        return "Rear"
    if "_skirt" in name:
        return "Sills"
    if "_trunk_" in name:
        return "Tail"
    if any(k in name for k in ("_wheel_", "_caliper", "_rotor")):
        return "Rolling"
    if any(
        key in name
        for key in (
            "_glassLHL_",
            "_glassRHL_",
            "_body_detail_glass_clear_",
            "_body_detail_glass_amber_",
            "_body_reflector_",
            "_body_textured_reflector_",
        )
    ):
        return "Lights"
    if "_hooda_" in name:
        return "Bonnet"
    if "_mirrorL_" in name or "_mirrorR_" in name:
        return "Mirrors"
    return "Common"


def prepare(objects):
    # Keep each original component in its own swap group.
    for name, o in list(objects.items()):
        slot = part(name)
        if slot == "Common":
            continue
        if slot in ("Tail", "Bonnet", "Mirrors", "Lights"):
            ref = o.copy()
            ref.data = o.data.copy()
            bpy.context.scene.collection.objects.link(ref)
            ref.name = "S4 " + name[10:]
        else:
            ref = objects.pop(name)
        ref["part"] = "S4" + slot
    bpy.context.view_layer.update()


def own_part(name):
    if name.startswith(
        (
            "Front bumper",
            "Scan Front bumper",
            "Front plate",
            "Air dam web",
            "Front undertray",
            "Bumper slat",
            "Intake blade edge",
            "Grille brace",
            "Intercooler",
            "Foil fin",
            "Folded bracket edge",
            "Intake bridge",
        )
    ):
        return "Front"
    if name.startswith(("Scan Rear bumper", "Rear undertray")):
        return "Rear"
    if name.startswith(("Scan Rocker", "Arch returns and lower trim")):
        return "Sills"
    if name.startswith(
        (
            "WheelFL",
            "WheelFR",
            "WheelRL",
            "WheelRR",
            "BrakeFL",
            "BrakeFR",
            "BrakeRL",
            "BrakeRR",
        )
    ):
        return "Rolling"
    if name in (
        "Powertrain",
        "BonnetStrut",
        "Hood",
        "Showroom",
        "Showroom floor",
    ) or name.startswith(("Softbox", "Inner wheel tub", "Fender return")):
        return "Rig"
    return ""


def transplant():
    # Load the full hierarchy in one operation to keep the nested wheel,
    # fastener and engine transforms. Only link the A4 components being reused.
    with bpy.data.libraries.load(str(original), link=False) as (src, dst):
        names = list(src.objects)
        dst.objects = names.copy()
    names = {obj: name for name, obj in zip(names, dst.objects) if obj}
    for ob, name in names.items():
        root = ob
        while root.parent:
            root = root.parent
        parent = names.get(root, "")
        key = own_part(parent)
        if (
            parent == "Hood"
            and root != ob
            and not name.startswith(
                (
                    "Bonnet inner",
                    "Bonnet cross",
                    "Bonnet side",
                    "Diagonal brace",
                    "Pressing",
                    "Latch striker",
                    "Underhood",
                    "Label print",
                )
            )
        ):
            ob.parent = None
            continue
        if not key:
            continue
        bpy.context.scene.collection.objects.link(ob)
        ob["part"] = key
        if name in ("Scan Front bumper", "Scan Rear bumper"):
            ob["cycles"] = ob.active_material.name
            ob.data.materials[0] = mat("A4 bumper", "#eae5dd", 0.145, 0.31)
        if name == "BonnetStrut" or parent == "BonnetStrut":
            ob.hide_viewport = False
            ob.hide_render = False
        if name == "Showroom":
            bpy.context.scene.camera = ob
    bpy.context.view_layer.update()


def fit_hood(objects):
    import bmesh
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree

    def canopy(obj):
        return BVHTree.FromPolygons(
            [obj.matrix_world @ v.co for v in obj.data.vertices],
            [f.vertices[:] for f in obj.data.polygons],
        )

    skin = bpy.data.objects["Bonnet inner skin"]
    hood = objects["aud_s4_00_cockpit_hooda_body_"]
    # The black inner pressing faces the cabin. Roll the pearl outer
    # skin around its upper edge, tapering into the two shrouded corners.
    liner = objects["aud_s4_00_cockpit_hooda_black_"].data
    # The donor's centre lip rises 22 mm in the last 46 mm of bonnet.
    # Ease that kick up while keeping the lower edge clear of both pivots.
    def ease(t):
        t = min(1, max(0, t))
        return t * t * (3 - 2 * t)

    for data in (hood.data, liner):
        for v in data.vertices:
            x, y, z = v.co
            if x < -1.21 or abs(y) > 0.56:
                continue
            top = 0.934 - 0.12 * y * y
            t = ease((x - 0.385 * y * y + 1.205) / 0.035)
            t *= ease(1 + (z - top) / 0.024) * ease((0.56 - abs(y)) / 0.31)
            v.co.x += 0.011 * t
            v.co.z -= 0.014 * t
        data.update()
    outer = canopy(hood)
    hem = sorted({(v.co.y, v.co.x, v.co.z) for v in liner.vertices
                  if v.co.x > -1.20 and v.co.z > 0.904 and abs(v.co.y) < 0.54})
    # Build the return in the same mesh so it deforms with the bonnet.
    bm = bmesh.new()
    bm.from_mesh(hood.data)
    previous = None
    for y, x, z in hem:
        t = max(0.05, 1 - (y / 0.54) ** 2)
        row = [bm.verts.new((x + dx * t, y, z - drop * t)) for dx, drop in (
            (0, 0), (0.005, 0.001), (0.008, 0.004), (0.010, 0.009),
            (0.010, 0.014), (0.007, 0.016), (-0.003, 0.017),
        )]
        if previous:
            for i in range(1, len(row)):
                bm.faces.new([previous[i - 1], previous[i], row[i], row[i - 1]]).smooth = True
        previous = row
    bm.to_mesh(hood.data)
    bm.free()
    hood.data.update()
    inner = canopy(skin)
    # Retain the pressings' varying depth below the liner. Constrain its
    # perimeter inside the donor's folded edge and swept cowl.
    for ob in bpy.data.objects["Hood"].children:
        inv = ob.matrix_world.inverted()
        for v in ob.data.vertices:
            pt = ob.matrix_world @ v.co
            relief = 0 if ob == skin else min(0, pt.z - inner.find_nearest(pt)[0].z)
            y = 0.957 * pt.y
            x = (
                -2.112
                + 0.224 * (y / 0.7) ** 2
                + (pt.x + 2.152 - 0.185 * (y / 0.7) ** 2) * 0.802
            )
            hit = outer.ray_cast((x, y, 1.45), (0, 0, -1))[0]
            if hit is None:
                hit = outer.find_nearest((x, y, pt.z))[0]
            v.co = inv @ (hit + Vector((0, 0, relief - 0.012)))
        ob.data.update()
    # The old support was articulated about the A4 scan's hinge.
    # Re-seat the same rod at the new mounting pad with its foot fixed.
    support = bpy.data.objects["BonnetStrut"]
    joints = sorted(
        [
            o.matrix_world.translation
            for o in support.children
            if o.name.startswith("Ball joint")
        ],
        key=lambda p: p.z,
    )
    base, tip = joints
    pivot = Vector((-0.925, 0, 0.929))
    mount = outer.ray_cast((-1.665, -0.588, 1.45), (0, 0, -1))[0] - Vector(
        (0, 0, 0.026)
    )
    raised = pivot + Matrix.Rotation(0.995, 3, "Y") @ (mount - pivot)
    axis = tip - base
    scale = Matrix.Scale((raised - base).length / axis.length, 4, axis.normalized())
    spin = axis.rotation_difference(raised - base).to_matrix().to_4x4()
    support.matrix_world = (
        Matrix.Translation(base)
        @ spin
        @ scale
        @ Matrix.Translation(-base)
        @ support.matrix_world
    )
    bpy.context.view_layer.update()


def fit_sills(objects):
    # The S4's integrated door blades are deeper than the A4 rubber sill.
    # Pull in the hidden flange and roll the A4 extrusion up over that joint.
    body = objects["aud_s4_00_lod0_body_body_"]
    for v in body.data.vertices:
        x, y, z = v.co
        if -0.998 < x < 0.913 and z < 0.30 and abs(y) > 0.68:
            v.co.y *= 1.0 - 0.063 * min(1, (0.30 - z) / 0.047)
    body.data.materials.append(mat("Sill flange", "#151619", 0.02, 0.54))
    for f in body.data.polygons:
        if -0.998 < f.center.x < 0.913 and f.center.z < 0.245:
            f.material_index = len(body.data.materials) - 1
    body.data.update()
    # The S4 underside texture includes a flat image of the powertrain.
    # Open that span to the A4 engine while retaining the firewall.
    import bmesh

    frame = objects["aud_s4_00_lod0_body_frame_"].data
    bm = bmesh.new()
    bm.from_mesh(frame)
    remove = []
    for face in bm.faces:
        x, y, z = face.calc_center_median()
        if -2.04 < x < -0.94 and z > 0.502 and abs(y) < 0.685:
            remove.append(face)
    bmesh.ops.delete(bm, geom=remove, context="FACES")
    bm.to_mesh(frame)
    bm.free()
    frame.update()
    for ob in bpy.context.scene.objects:
        if not ob.name.startswith(("Arch returns and lower trim", "Scan Rocker")):
            continue
        for v in ob.data.vertices:
            x, y, z = v.co
            if -0.998 < x < 0.911 and z < 0.302 and abs(y) > 0.75:
                # The original scan rocked a few mm on its longitudinal axis.
                blend = min(1, (-x + 0.911) / 0.07, (x + 0.998) / 0.07)
                radius = (
                    0.844
                    - 0.006 * x
                    + 0.041 * (z - 0.278)
                    - 0.022 * max(0, (0.24 - z) / 0.07) ** 2
                )
                v.co.y += (np.copysign(radius, y) - y) * blend
        ob.data.update()
    # Factory black rubbers instead of the donor's bright greenhouse trim.
    chrome = objects["aud_s4_00_lod0_body_chrome_"]
    chrome.data.materials.append(mat("Satin window reveal", "#171a1f", 0.23, 0.32))
    for polygon in chrome.data.polygons:
        if polygon.center.z > 0.856:
            polygon.material_index = 1


def glass_surface(samples):
    """Fit a smooth, left/right symmetric surface and its reflection normals."""
    from mathutils import Vector

    x, y, z = np.asarray(samples).T
    basis = np.column_stack((np.ones_like(x), x, x**2, x**3, y**2, x * y**2))
    z0, slope, bend, cubic, lateral, taper = np.linalg.lstsq(basis, z, rcond=None)[0]

    def height(x, y):
        centre = z0 + slope * x + bend * x**2 + cubic * x**3
        return centre + (lateral + taper * x) * y**2

    def normal(x, y):
        dx = slope + 2 * bend * x + 3 * cubic * x**2 + taper * y**2
        dy = 2 * (lateral + taper * x) * y
        return Vector((-dx, -dy, 1)).normalized()

    return height, normal


def windshield_aperture(objects, pane, band, trim, front):
    # The two front views show a narrow ceramic edge above the translucent
    # shade. Leave about 39 mm of the donor's 107 mm at the roof centre.
    # Follow the taper of the pillars and keep the outer seals stationary.
    advance = 0.062
    rise = 0.0287
    taper = 0.022
    moved = {}
    for v in pane.vertices:
        edge = min(front, key=lambda p: (p - v.co).length_squared)
        if (edge - v.co).length >= 0.0005:
            continue
        x, y, z = edge
        if z > 1.21:
            x += advance
            y *= 1 - taper
            z += rise
        elif z < 0.95 and x < -0.90:
            # Keep the dashboard return and wiper pockets behind the frit.
            t = np.clip((abs(y) - 0.16) / 0.47, 0, 1)
            dx = -0.021 * (1 - t * t * (3 - 2 * t))
            x += dx
            z += 0.566 * dx
        moved[edge[:]] = v.co = (x, y, z)
    # All three skins must share the edge exactly after quantization.
    for data in (band, trim):
        for v in data.vertices:
            if v.co[:] in moved:
                v.co = moved[v.co[:]]
        data.update()
    pane.update()

    # The old headliner meets the original edge. Carry the leading fold
    # and its fittings with the glass, blending out before the roof opening
    # and the mirror housing. x is measured from the arched top of the pane.
    for finish in ("headliner", "plastic", "reflector", "badge"):
        data = objects[f"aud_s4_00_cockpit_interior_{finish}_"].data
        for v in data.vertices:
            x, y, z = v.co
            if z < 1.192:
                continue
            depth = x + 0.463 - 0.208 * y * y
            if not -0.082 < depth < 0.114:
                continue
            f = min(1 + depth / 0.082, 1 - depth / 0.114)
            f *= min(1, (z - 1.192) / 0.009)
            v.co = (x + f * advance, y * (1 - f * taper), z + f * rise)
        data.update()


def windshield(objects):
    # The windshield has two exactly coincident skins with opposite winding.
    # Cull each from the other side without changing the rest of the black trim.
    band = objects["aud_s4_00_lod0_body_black_glass_"].data
    trim = objects["aud_s4_00_lod0_body_black_"].data
    front = [v.co for v in band.vertices if v.co.x < 0]
    border = {p[:] for p in front}
    backing = trim.materials[0].copy()
    backing.name = "B5 windshield backing"
    backing.use_backface_culling = band.materials[0].use_backface_culling = True
    trim.materials.append(backing)
    for face in trim.polygons:
        if all(trim.vertices[i].co[:] in border for i in face.vertices):
            face.material_index = len(trim.materials) - 1
    # The rear band overlaps separate trim around the stop light.
    for v in band.vertices:
        if v.co.x > 0.96 and abs(v.co.y) < 0.59:
            v.co.z += 0.002
            v.co.x += 0.0009
    band.update()

    # Coincident edges in the original parts can differ by a fraction of a
    # millimetre. Share positions before quantization to avoid light leaks.
    pane = objects["aud_s4_00_cockpit_glassF_window_"].data
    windshield_aperture(objects, pane, band, trim, front)

    # Continue the clear pane's curvature across the ceramic border without
    # changing the rear glass normals.
    _, normal = glass_surface([v.co[:] for v in pane.vertices])
    pane.normals_split_custom_set_from_vertices(
        [normal(*v.co.xy) for v in pane.vertices]
    )
    normals = [n.vector.copy() for n in band.corner_normals]
    for loop in band.loops:
        p = band.vertices[loop.vertex_index].co
        if p.x < 0:
            normals[loop.index] = normal(p.x, p.y)
    band.normals_split_custom_set(normals)


def roof_opening(data, front, rear, width):
    """Cut only the upper sheet, leaving pillars, visors and console intact."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(data)
    for axis, value in ((0, front), (0, rear), (1, -width), (1, width)):
        faces = [f for f in bm.faces if all(v.co.z > 1.20 for v in f.verts)]
        edges = {e for f in faces for e in f.edges}
        normal = [0, 0, 0]
        normal[axis] = 1
        bmesh.ops.bisect_plane(
            bm,
            geom=[*{v for e in edges for v in e.verts}, *edges, *faces],
            plane_co=[value * n for n in normal],
            plane_no=normal,
            dist=1e-7,
        )
    remove = []
    for face in bm.faces:
        x, y, z = face.calc_center_median()
        if z > 1.24 and front < x < rear and abs(y) < width:
            remove.append(face)
    bmesh.ops.delete(bm, geom=remove, context="FACES")
    bm.to_mesh(data)
    bm.free()


def sunroof(objects):
    from body import ring, sheet
    from mathutils.bvhtree import BVHTree
    from flank_fit import roof_return
    from parts import mesh

    def surface(data):
        return BVHTree.FromPolygons(
            [v.co for v in data.vertices], [f.vertices[:] for f in data.polygons]
        )

    roof = objects["aud_s4_00_lod0_body_body_"].data
    liner = objects["aud_s4_00_cockpit_interior_headliner_"].data
    tree, cloth = surface(roof), surface(liner)
    roof_opening(roof, -0.152, 0.330, 0.410)
    roof_opening(liner, -0.029, 0.287, 0.365)

    # Fit one continuous crown to the roof before the cut. Sampling each
    # vertex directly copies every crease in the donor into the reflection.
    samples = [
        tree.ray_cast((x, y, 1.60), (0, 0, -1))[0]
        for x in np.linspace(-0.140, 0.318, 17)
        for y in np.linspace(-0.398, 0.398, 25)
    ]
    crown, normal = glass_surface(samples)

    def point(u, y):
        x = u + 0.089
        return (x, y, crown(x, y) - 0.00075)

    corners = ring(0.229, 0.398, 0.029, 9)
    profile = []
    for a, b in zip(corners, corners[1:] + [corners[0]]):
        profile.extend(
            np.linspace(
                a, b, int(np.linalg.norm(np.subtract(a, b)) / 0.017) + 1, endpoint=False
            )
        )
    n = len(profile)
    rows = [[point(u * t, v * t) for u, v in profile] for t in np.linspace(0.04, 1, 16)]
    faces = [tuple(range(n))]
    for k in range(len(rows) - 1):
        for j in range(n):
            a = k * n + j
            b = k * n + (j + 1) % n
            faces.append((a, a + n, b + n, b))
    glass = mat("A4 solar glass", "#111b28", 0.42, 0.078, 0.58)
    vertices = [v for row in rows for v in row]
    pane = mesh("Glass sunroof", vertices, faces, glass)
    # Exact tangents keep highlights continuous even at the radial grid's
    # centre and along the tightly spaced arcs of the rounded corners.
    pane.data.normals_split_custom_set_from_vertices(
        [normal(x, y) for x, y, _ in vertices]
    )
    seal = mat("A4 glass seal", "#17171b", 0.02, 0.46)

    def rim(surface, center, length, width, height):
        row = []
        for u, v in profile:
            x, y = center + u * length / 0.229, v * width / 0.398
            z = surface(x, y)
            row.append((x, y, z + height))
        return [*row, row[0]]

    # Seat the top of the seal flush with the steel. The pane sits just
    # below the lip, with its dark cassette fully inside the roof cavity.
    binding = [
        rim(crown, 0.089, 0.229 + d, 0.398 + d, h)
        for d, h in [
            (-0.001, -0.002), (0, -0.00075), (0.001, -0.00023),
            (0.004, -0.00016), (0.005, 0),
        ]
    ]
    sheet("Sunroof binding", binding, seal)
    roof_return(roof, crown, binding[-1][:-1])

    # Roll the headliner around the opening, above the console.
    def headliner(x, y):
        return cloth.ray_cast((x, y, 1.6), (0, 0, -1))[0].z

    lip = [
        rim(headliner, 0.129, 0.158 + d, 0.365 + d, h)
        for d, h in [(0.010, 0.002), (0.009, -0.003), (0.005, -0.005),
                     (-0.004, -0.005), (-0.008, -0.002), (-0.009, 0.006)]
    ]
    sheet("Sunroof welt", lip, liner.materials[0])
    sheet("Sunroof cassette", [
        lip[-1],
        rim(headliner, 0.129, 0.149, 0.356, 0.013),
        rim(crown, 0.089, 0.193, 0.362, -0.007),
        rim(crown, 0.089, 0.193, 0.362, -0.002),
        rim(crown, 0.089, 0.228, 0.397, -0.002),
    ], seal)
    return normal


def organize():
    # Keep named groups through gltfpack for constant-time visibility changes.
    names = {
        "B5Shell",
        "Hood",
        "WheelFL",
        "WheelFR",
        "WheelRL",
        "WheelRR",
        "Powertrain",
        "BonnetStrut",
        "FrontRegistration",
    }
    names.update(prefix + key for prefix in ["A4", "S4"] for key in variants)
    roots = {
        key: group(key) for key in sorted(names) if key.startswith(("B5", "A4", "S4"))
    }
    for ob in list(bpy.context.scene.objects):
        if ob.parent or ob in roots.values():
            continue
        label = ob.get("part", "Common")
        if label == "Rig":
            continue
        if label == "Nose":
            label = "Lights"
        if ob.get("hinged") or label == "Bonnet":
            target = "A4Bonnet"
        elif label.startswith("S4"):
            target = label
        elif label in variants:
            target = "A4" + label
        else:
            target = "B5Shell"
        ob.parent = roots[target]
    bpy.context.view_layer.update()
    return names


def dimensions():
    """Use the US bumper envelope without moving lamp shut lines or wheel centres."""
    scene = bpy.context.scene

    def face(ob, axis, sign):
        points = np.array([ob.matrix_world @ v.co for v in ob.data.vertices])
        return sign * np.max(sign * points[:, axis])

    front = scene.objects["Scan Front bumper"]
    rear = scene.objects["Scan Rear bumper"]
    body = scene.objects["aud_s4_00_lod0_body_body_"]
    extension = (4.522 - (face(rear, 0, 1) - face(front, 0, -1))) / 2
    narrow = face(body, 1, 1) - 1.733 / 2
    for group_name in (
        "B5Shell",
        "A4Sills",
        "A4Front",
        "A4Rear",
        "A4Lights",
        "S4Sills",
        "S4Front",
        "S4Rear",
        "S4Lights",
    ):
        for ob in scene.objects[group_name].children_recursive:
            if ob.type != "MESH" or not ob.data.vertices:
                continue
            m = np.array(ob.matrix_world)
            p = np.empty((len(ob.data.vertices), 3), "f")
            ob.data.vertices.foreach_get("co", p.ravel())
            x, y, z = (p @ m[:3, :3].T + m[:3, 3]).T
            delta = np.zeros_like(p)
            if group_name in ("A4Front", "A4Rear", "A4Sills"):
                # The plate, grille slats and their brackets move together.
                t = np.clip((abs(x) - 1.72) / 0.38, 0, 1)
                u = np.clip((0.544 - z) / 0.048, 0, 1)
                delta[:, 0] = (
                    np.sign(x) * extension * t * t * (3 - 2 * t) * u * u * (3 - 2 * u)
                )
            # Blend the outer wings back into the door skins. Leave the
            # windscreen, cabin, bumper centres and plate untouched.
            t = np.clip((abs(y) - 0.69) / 0.19, 0, 1)
            delta[:, 1] = -np.sign(y) * narrow * t * t * (3 - 2 * t)
            if not delta.any():
                continue
            if ob.data.users > 1:
                ob.data = ob.data.copy()
            p += delta @ np.linalg.inv(m[:3, :3]).T
            ob.data.vertices.foreach_set("co", p.ravel())
            ob.data.update()
    scene["Bumper length (m)"] = face(rear, 0, 1) - face(front, 0, -1)
    scene["Body width (m)"] = face(body, 1, 1) - face(body, 1, -1)
    print("Envelope", scene["Bumper length (m)"], scene["Body width (m)"], flush=True)


def export(names):
    from donor_shading import contacts

    with TemporaryDirectory() as tmp:
        raw = Path(tmp) / "donor.gltf"
        bpy.ops.object.select_all(action="DESELECT")
        for ob in bpy.context.scene.objects:
            if ob.type not in ("LIGHT", "CAMERA") and not ob.name.startswith(
                "Showroom"
            ):
                ob.select_set(True)
        bpy.ops.export_scene.gltf(
            filepath=str(raw),
            export_format="GLTF_SEPARATE",
            export_animations=False,
            export_apply=True,
            use_selection=True,
            export_image_format="AUTO",
        )
        doc = json.loads(raw.read_text())
        for node in doc["nodes"]:
            if node.get("name") not in names:
                node.pop("name", None)
        for m in doc["meshes"]:
            m.pop("name", None)
        # Blender exports the greyscale pile map but drops the dye from
        # its Multiply node. Preserve the same linear tint in glTF.
        for material in doc["materials"]:
            if material.get("name") == "B5 mottled":
                tint = bpy.data.materials["B5 mottled"].diffuse_color
                material["pbrMetallicRoughness"]["baseColorFactor"] = list(tint)
        raw.write_text(json.dumps(doc))
        contacts(raw)
        subprocess.run(
            [
                "node_modules/.bin/gltfpack",
                "-i",
                str(raw),
                "-o",
                "public/b5/rebuilt.glb",
                "-cc",
                "-kn",
                "-km",
                "-vpf",
                "-vn",
                "12",
                "-vt",
                "16",
            ],
            check=True,
        )


def walkaround(scene, underhood=False):
    """Share the car between the main scene and the portrait camera cuts."""
    poses = json.loads(Path("app/b5/walkaround.json").read_text())
    frames = (
        0,
        43,
        70,
        89,
        102,
        121,
        144,
        162,
        185,
        211,
        233,
        248,
        319,
        344,
        378,
        410,
        428,
        451,
        480,
        508,
    )
    source, plane, fps = "Walkaround", 480, 30
    if underhood:
        source, plane, fps = "Underhood", 572, 60
        poses = json.loads(Path("app/b5/frontclip.json").read_text())
        frames = (
            0,
            88,
            217,
            290,
            326,
            456,
            497,
            524,
            562,
            625,
            737,
            823,
            940,
            1013,
            1071,
            1120,
        )
    clip = bpy.data.scenes.new(f"{source} | {len(poses)} views")
    for col in scene.collection.children:
        if underhood and col.name in ("Hood", "A4Bonnet", "Powertrain", "BonnetStrut"):
            # Keep each original mesh linked. Only the two bonnet root
            # transforms and visibility change between the two setups.
            parts = bpy.data.collections.new(source + " " + col.name)
            clip.collection.children.link(parts)
            copies = {item: item.copy() for item in col.objects}
            pivot = Matrix.Translation((-0.925, 0, 0.929))
            lift = pivot @ Matrix.Rotation(0.995, 4, "Y") @ pivot.inverted()
            for item, obj in copies.items():
                parts.objects.link(obj)
                if item.parent in copies:
                    obj.parent = copies[item.parent]
                elif col.name in ("Hood", "A4Bonnet"):
                    obj.matrix_world = lift @ item.matrix_world
        else:
            clip.collection.children.link(col)
    for ob in scene.collection.objects:
        if ob.type != "CAMERA":
            clip.collection.objects.link(ob)
    clip.world = scene.world
    clip.render.resolution_x = 1080
    clip.render.resolution_y = 1920
    clip.render.resolution_percentage = 100
    clip.render.fps = fps
    clip.render.engine = "CYCLES"
    clip.cycles.samples = scene.cycles.samples
    clip.cycles.use_denoising = True
    clip.frame_end = frames[-1] + 1
    cameras = bpy.data.collections.new(source + " cameras")
    clip.collection.children.link(cameras)
    basis = Matrix.Rotation(np.pi / 2, 4, "X")
    for frame, (name, pose) in zip(frames, sorted(poses.items()), strict=True):
        x, y, z, qx, qy, qz, qw, focal = pose
        data = bpy.data.cameras.new(name)
        data.sensor_fit = "VERTICAL"
        data.sensor_height = 24
        data.lens = 24 * focal / plane
        data.clip_start = 0.01
        data.display_size = 0.078
        camera = bpy.data.objects.new(name, data)
        cameras.objects.link(camera)
        camera.matrix_world = (
            basis
            @ Matrix.Translation((x, y, z))
            @ Quaternion((qw, qx, qy, qz)).to_matrix().to_4x4()
        )
        camera["Source frame (zero based)"] = frame
        marker = clip.timeline_markers.new(f"{name} | {frame}", frame=frame + 1)
        marker.camera = camera
        if not frame:
            clip.camera = camera
    clip.frame_set(1)
    if not underhood:
        daylight(clip)


def daylight(clip):
    """The walkaround was filmed outdoors in a band of direct sun.

    Use the same direction and shadow boundary as the WebGL camera views.
    Limit the HDR sun disk since the solar source is modelled separately.
    """
    from mathutils import Vector

    for ob in list(clip.collection.objects):
        if ob.type == "LIGHT":
            clip.collection.objects.unlink(ob)
    world = bpy.data.worlds.new("Walkaround | sun and pavement")
    world.use_nodes = True
    nodes = world.node_tree.nodes
    links = world.node_tree.links
    env = nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(str(Path("public/b5/lot.hdr").resolve()))
    env.image.pack()
    env.location = (-580, 100)
    vector = nodes.new("ShaderNodeTexCoord")
    vector.location = (-1020, 100)
    rotate = nodes.new("ShaderNodeVectorRotate")
    rotate.rotation_type = "Z_AXIS"
    rotate.inputs["Angle"].default_value = 2.27
    rotate.location = (-820, 100)
    links.new(vector.outputs["Generated"], rotate.inputs["Vector"])
    links.new(rotate.outputs[0], env.inputs["Vector"])
    limit = nodes.new("ShaderNodeVectorMath")
    limit.operation = "MINIMUM"
    limit.inputs[1].default_value = (3, 3.1, 3.3)
    limit.location = (-345, 100)
    links.new(env.outputs[0], limit.inputs[0])
    links.new(limit.outputs[0], nodes["Background"].inputs[0])
    nodes["Background"].inputs[1].default_value = 0.51
    clip.world = world
    data = bpy.data.lights.new("Walkaround sun", type="SUN")
    data.energy = 5.92
    data.color = (1, 0.833, 0.64)
    data.angle = np.deg2rad(0.98)
    sun = bpy.data.objects.new(data.name, data)
    sun.location = (3.65, 5, 4.83)
    sun.rotation_euler = (
        (Vector((0, 0, 0.62)) - sun.location).to_track_quat("-Z", "Y").to_euler()
    )
    clip.collection.objects.link(sun)
    mesh = bpy.data.meshes.new("Street shadow")
    mesh.from_pydata(
        [
            (3.58, y, z)
            for y, z in [(2.235, -1.2), (11.235, -1.2), (11.235, 5.8), (2.235, 5.8)]
        ],
        [],
        [(0, 1, 2, 3)],
    )
    flag = bpy.data.objects.new("Street shadow", mesh)
    flag.visible_camera = flag.visible_diffuse = flag.visible_glossy = (
        flag.visible_transmission
    ) = False
    flag.display_type = "WIRE"
    clip.collection.objects.link(flag)
    clip.view_settings.look = "AgX - Medium High Contrast"


def cycles_finishes():
    # Separate the grain of the midcoat from the smoother clearcoat.
    for name in ("B5 body", "A4 bumper", "Pearl white"):
        material = bpy.data.materials.get(name)
        if not material or not material.use_nodes:
            continue
        tree = material.node_tree
        bs = tree.nodes.get("Principled BSDF")
        if not bs:
            continue
        bs.inputs["Metallic"].default_value = 0.104
        bs.inputs["Roughness"].default_value = 0.336
        bs.inputs["Coat Weight"].default_value = 1
        bs.inputs["Coat Roughness"].default_value = 0.078
        if bs.inputs["Base Color"].is_linked:
            socket = bs.inputs["Base Color"].links[0].from_socket
            tint = tree.nodes.new("ShaderNodeMixRGB")
            tint.blend_type = "MULTIPLY"
            tint.location = (-265, 310)
            tint.inputs[0].default_value = 1
            tint.inputs[2].default_value = (0.815, 0.776, 0.682, 1)
            tree.links.new(socket, tint.inputs[1])
            tree.links.new(tint.outputs[0], bs.inputs["Base Color"])
        else:
            bs.inputs["Base Color"].default_value = (0.815, 0.776, 0.682, 1)
        coord = tree.nodes.new("ShaderNodeTexCoord")
        coord.location = (-1060, -185)
        for normal, scale, strength, ypos in (
            ("Normal", 1430, 0.085, -55),
            ("Coat Normal", 345, 0.041, -490),
        ):
            noise = tree.nodes.new("ShaderNodeTexNoise")
            noise.inputs["Scale"].default_value = scale
            noise.inputs["Detail"].default_value = 1.5
            noise.location = (-705, ypos)
            bump = tree.nodes.new("ShaderNodeBump")
            bump.location = (-315, ypos)
            bump.inputs["Strength"].default_value = strength
            bump.inputs["Distance"].default_value = 0.0002
            tree.links.new(coord.outputs["Object"], noise.inputs["Vector"])
            tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
            tree.links.new(bump.outputs["Normal"], bs.inputs[normal])
    glass = bpy.data.materials["B5 window"].node_tree.nodes["Principled BSDF"]
    glass.inputs["Alpha"].default_value = 1
    glass.inputs["Base Color"].default_value = (0.089, 0.156, 0.228, 1)
    glass.inputs["IOR"].default_value = 1.46
    glass.inputs["Roughness"].default_value = 0.061
    glass.inputs["Transmission Weight"].default_value = 0.79
    glass.inputs["Coat Weight"].default_value = 0.32


def save(names):
    from registration import scene_stickers

    scene = bpy.context.scene
    for ob in scene.objects:
        if "cycles" in ob:
            ob.data.materials[0] = bpy.data.materials[ob["cycles"]]
    cycles_finishes()
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    with bpy.data.libraries.load(str(original), link=False) as (src, dst):
        dst.worlds = list(src.worlds)
    scene.world = next(w for w in dst.worlds if w and w.use_nodes)
    for name in sorted(names):
        root = scene.objects.get(name)
        if root is None or root.parent:
            continue
        col = bpy.data.collections.new(name)
        scene.collection.children.link(col)
        for ob in [root, *root.children_recursive]:
            if ob.name not in scene.objects:
                continue
            for old in list(ob.users_collection):
                old.objects.unlink(ob)
            col.objects.link(ob)
        col.hide_render = col.hide_viewport = name.startswith("S4") or name in (
            "BonnetStrut",
            "Powertrain",
            "Hood",
        )
    bpy.ops.object.select_all(action="DESELECT")
    walkaround(scene)
    walkaround(scene, underhood=True)
    scene_stickers(scene)
    bpy.data.texts.new("B5 fit").write(
        "1998 A4 with shared B5 parts from the supplied 2000 S4. Toggle matching A4 and S4 collections in pairs to swap parts. The engine and bonnet liner are hidden on the closed car.\n"
        "Walkaround uses 20 fixed cameras. Underhood uses 16 and opens the hood. Markers are one frame above the zero-based source index. Jump to each marker to inspect that view. Lighting and gauge states differ from the WebGL environment.\n"
        "Plate stickers are under A4Tail. Use Sticker18 for the walkaround (frame 411 for the plate), or select a later sticker for the other views. Enable only one per view layer.\n"
        + Path("public/b5/credits.txt").read_text()
    )
    # Keep appended scan data and textures portable when moving the whole car.
    bpy.ops.file.make_paths_relative()
    bpy.ops.wm.save_as_mainfile(filepath=str(asset), compress=True, relative_remap=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("zip", nargs="?", type=Path)
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    if args.zip:
        source(args.zip)
    import bonnet_seam
    import cabin_trim
    import dash_fit
    import donor_flank
    import donor_front
    import donor_rear
    import donor_video
    import fender_fit
    import flank_fit
    import front_fit
    import lamp_fit
    import mirror_refine
    import rear_refine
    import registration
    import rocker_fit

    objects = aligned()
    prepare(objects)
    for name, ob in objects.items():
        ob["part"] = part(name)
    donor_front.fit(objects)
    mirror_refine.fit(objects)
    donor_rear.fit(objects)
    registration.fit()
    transplant()
    registration.fit_front()
    donor_front.intake()
    fit_hood(objects)
    fit_sills(objects)
    donor_flank.fit(objects)
    donor_video.fit(objects)
    dash_fit.fit(objects)
    windshield(objects)
    dash_fit.parked_wipers(objects)
    roof_normal = sunroof(objects)
    cabin_trim.fit(objects)
    names = organize()
    names.update("Sticker" + str(year) for year in registration.YEARS)
    dimensions()
    rear_refine.fit()
    bpy.context.view_layer.update()
    fender_fit.fit()
    rocker_fit.fit()
    bonnet_seam.fit()
    lamp_fit.fit()
    front_fit.fit()
    registration.front_surround()
    flank_fit.fit(roof_normal)
    bpy.context.view_layer.update()
    export(names)
    if not args.preview:
        save(names)


if __name__ == "__main__":
    main()
