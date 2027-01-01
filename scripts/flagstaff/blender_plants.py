"""Pine prototypes and non-destructive Geometry Nodes scatter for the master scene."""

import json
from math import cos, pi, sin

import bpy
import numpy as np
from blender_land import PUBLIC, mesh
from blender_materials import aspen_material, leaves
from mathutils import Vector
from scipy.spatial.transform import Rotation


def scatter(world, group, library, name, xyz, sizes, rng, turn=None, variant=None):
    """Use editable, per-point scale and heading in a single geometry node modifier."""
    if turn is None:
        turn = np.column_stack((np.zeros((len(xyz), 2)), rng.uniform(-pi, pi, len(xyz))))
    d, idx = world.side_tree.query(xyz[:, :2], distance_upper_bound=10, workers=4)
    keep = d > world.widths[idx.clip(max=len(world.widths) - 1)] + 0.2
    xyz, sizes, turn = xyz[keep], sizes[keep], turn[keep]
    data = bpy.data.meshes.new(name)
    data.vertices.add(len(xyz))
    data.vertices.foreach_set("co", xyz.astype("f").ravel())
    for attr, values in [("Scale", sizes), ("Rotation", turn)]:
        data.attributes.new(attr, "FLOAT_VECTOR", "POINT").data.foreach_set(
            "vector", values.astype("f").ravel()
        )
    if variant is not None:
        data.attributes.new("Specimen", "INT", "POINT").data.foreach_set(
            "value", np.asarray(variant[keep], dtype="i")
        )
    item = bpy.data.objects.new(name, data)
    group.objects.link(item)
    nodes = bpy.data.node_groups.new(name, "GeometryNodeTree")
    nodes.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    nodes.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    source = nodes.nodes.new("NodeGroupInput")
    source.location = (-320, 350)
    target = nodes.nodes.new("NodeGroupOutput")
    target.location = (360, 250)
    variants = nodes.nodes.new("GeometryNodeCollectionInfo")
    variants.location = (-320, 150)
    variants.inputs["Collection"].default_value = library
    variants.inputs["Separate Children"].default_value = True
    instancer = nodes.nodes.new("GeometryNodeInstanceOnPoints")
    instancer.location = (40, 250)
    instancer.inputs["Pick Instance"].default_value = True
    nodes.links.new(source.outputs[0], instancer.inputs["Points"])
    nodes.links.new(variants.outputs[0], instancer.inputs["Instance"])
    for i, which in enumerate(["Rotation", "Scale"]):
        getter = nodes.nodes.new("GeometryNodeInputNamedAttribute")
        getter.location = (-320, -90 - 200 * i)
        getter.data_type = "FLOAT_VECTOR"
        getter.inputs["Name"].default_value = which
        nodes.links.new(getter.outputs[0], instancer.inputs[which])
    nodes.links.new(instancer.outputs[0], target.inputs[0])
    if variant is not None:
        getter = nodes.nodes.new("GeometryNodeInputNamedAttribute")
        getter.location = (-320, -505)
        getter.data_type = "INT"
        getter.inputs["Name"].default_value = "Specimen"
        nodes.links.new(getter.outputs[0], instancer.inputs["Instance Index"])
    item.modifiers.new(name, "NODES").node_group = nodes


def pine(group, index, bark, needles, rng):
    """Build a 14 m reference pine with 5 m crown, bowed stems and crossed sprays."""
    vertices, uvs, faces, slots = [], [], [], []

    def quad(points, uv, slot):
        n = len(vertices)
        vertices.extend(points)
        uvs.extend(uv)
        faces.extend(((n, n + 1, n + 2), (n + 2, n + 3, n)))
        slots.extend((slot, slot))

    def stem(a, b, lower, upper, segments, y=0):
        axis = (b - a).normalized()
        right = axis.orthogonal().normalized()
        front = axis.cross(right)
        length = (b - a).length
        for i in range(segments):
            angle = i * 2 * pi / segments
            following = (i + 1) * 2 * pi / segments
            p = right * cos(angle) + front * sin(angle)
            q = right * cos(following) + front * sin(following)
            u, v = lower * angle, lower * following
            quad(
                (a + p * lower, a + q * lower, b + q * upper, b + p * upper),
                ((u, y), (v, y), (v, y + length), (u, y + length)),
                0,
            )

    # Trunk flare and fluting follow a continuous cambium profile. Bend the
    # leader, use a denser set of rings around the root collar and give
    # each specimen a different lean, taper and bark phase.
    bow = rng.uniform(-0.29, 0.29, 2)
    lean = rng.uniform(-0.057, 0.057, 2)
    girth = rng.uniform(0.74, 1.13)

    def trunk(z):
        return Vector(
            (bow[0] * sin(z / 3) + lean[0] * z, bow[1] * (cos(z / 5) - 1) + lean[1] * z, z)
        )

    def radius(z):
        return girth * (0.012 + 0.181 * (1 - z / 14) + 0.103 * max(0, 1 - z / 1.15) ** 2)

    phase = rng.uniform(0, 2)
    base = None
    last = 0
    for z in [-0.9, -0.23, 0, 0.11, 0.3, 0.6, 1, 1.7, 2.8, 4, 6, 8, 10, 12, 14]:
        ring = []
        for i in range(21):
            a = i * pi / 10
            flare = 0.03 + max(0, 1 - z) * 0.15
            rho = radius(z) * (1 + flare * (sin(5 * a + phase) + 0.38 * cos(8 * a + z)))
            ring.append(trunk(z) + Vector((rho * cos(a), rho * sin(a), 0)))
        if base is not None:
            for i in range(20):
                u, v = phase + i * 0.069, phase + (i + 1) * 0.069
                quad(
                    (base[i], base[i + 1], ring[i + 1], ring[i]),
                    ((u, last), (v, last), (v, z), (u, z)),
                    0,
                )
        base, last = ring, z
    for i in range(6):
        a = i * pi / 3 + rng.uniform(-0.32, 0.32)
        root = Vector((cos(a), sin(a), 0))
        joint = root * rng.uniform(0.30, 0.43) + Vector((0, 0, 0.01))
        stem(trunk(0.15), joint, 0.118 * girth, 0.095, 7)
        stem(joint, joint + root * rng.uniform(0.22, 0.39) - Vector((0, 0, 0.71)), 0.096, 0.036, 6)

    # Grow a loose crown of irregular whorls. Slender secondary branches
    # fan out from the main stem. Broken snags remain below live foliage.
    def spray(start, end, width, roll):
        along = (end - start).normalized()
        side = Vector((-along.y, along.x, 0)).normalized()
        transverse = side * cos(roll) + along.cross(side) * sin(roll)
        top = transverse.cross(along)
        # A convex spray with a bowed midrib. Shared vertices keep
        # reflected light continuous as the viewer passes through shadows.
        for j in range(4):
            t = j / 3
            mid = start.lerp(end, t)
            mid.z -= width * 0.32 * sin(t * pi)
            for i in range(3):
                u = i - 1
                k = len(vertices)
                vertices.append(
                    mid
                    + transverse * (width * u)
                    + top * (0.14 - 0.32 * u * u + 0.13 * t * u) * width
                )
                uvs.append((i / 2, t))
                if i < 2 and j < 3:
                    faces.extend(((k, k + 1, k + 3), (k + 3, k + 1, k + 4)))
                    slots.extend((1, 1))

    skirt = [2.1, 5.2, 6.1, 3.4, 4.0, 5.9, 6.0, 2.9, 4.9][index]
    for i, h in enumerate(np.linspace(1, 13.9, 28)):
        for j in range(rng.integers(2, 7)):
            z = h + rng.uniform(-0.25, 0.25)
            angle = j * 1.48 + i * 2.4 + rng.uniform(-0.51, 0.51)
            direction = Vector((cos(angle), sin(angle), 0))
            side = Vector((-sin(angle), cos(angle), 0))
            root = trunk(z)
            if z < skirt or rng.random() < 0.12:
                if rng.random() < 0.55:
                    tip = root + direction * rng.uniform(0.19, 0.83)
                    tip.z += rng.uniform(-0.34, 0.24)
                    stem(root, tip, rng.uniform(0.018, 0.051), 0.010, 5)
                    if rng.random() < 0.35:
                        stem(
                            root.lerp(tip, 0.62),
                            tip + side * 0.21 - Vector((0, 0, 0.18)),
                            0.015,
                            0.005,
                            4,
                        )
                continue
            length = min(2.72, (14.45 - z) * 0.56) * rng.uniform(0.58, 1.13)
            rise = length * (z / 22 - 0.24 + rng.uniform(-0.25, 0.28))
            joint = root + direction * length * 0.42 + side * rng.uniform(-0.17, 0.17)
            joint.z += rise * 0.36 - length * 0.088
            tip = root + direction * length + Vector((0, 0, rise))
            stem(root, joint, 0.037, 0.023, 6)
            stem(joint, joint.lerp(tip, 0.86), 0.024, 0.006, 5)
            spray(joint, tip, length * 0.33, rng.uniform(-0.48, 0.48))
            spray(
                joint.lerp(tip, 0.18),
                tip + Vector((0, 0, length * 0.08)),
                length * 0.26,
                rng.uniform(1.08, 2.06),
            )
            for side_sign in [-1, 1]:
                for fraction in (0.02, 0.47):
                    origin = joint.lerp(tip, fraction + rng.uniform(-0.23, 0.17))
                    end = (
                        origin
                        + (side * side_sign * rng.uniform(0.15, 0.37) + direction * 0.28) * length
                    )
                    end.z += rng.uniform(-0.105, 0.19) * length
                    stem(origin, origin.lerp(end, 0.58), 0.013, 0.003, 4)
                    spray(origin, end, length * 0.18, rng.uniform(-0.86, 0.86))
                    if rng.random() < 0.72:
                        spray(
                            origin,
                            end + Vector((0, 0, length * 0.07)),
                            length * 0.14,
                            rng.uniform(0.9, 2.25),
                        )
    mesh(group, f"Ponderosa {index + 1}", vertices, faces, uvs, [bark, needles], slots)


def vegetation(world, group, bark, rocks):
    rng = np.random.default_rng(30621)
    library = bpy.data.collections.new("Ponderosa specimens")
    needles = leaves()
    for i in range(9):
        pine(library, i, bark, needles, rng)

    stems = json.loads((PUBLIC.parents[1] / "build/flagstaff/blender-stems.json").read_text())
    ivory = aspen_material()
    models = {}
    for key, parts in stems.items():
        models[key] = bpy.data.collections.new(f"{key} specimens")
        for part in parts:
            vertices = np.array(part["xyz"]).reshape(-1, 3)[:, [0, 2, 1]] * (1, -1, 1)
            faces = np.array(part["faces"]).reshape(-1, 3)
            uv = np.array(part["uv"]).reshape(-1, 2) * 2
            mesh(models[key], key, vertices, faces, uv, [ivory if key == "aspen" else bark])

    # Import the exact same inferred winter trees and road-clearance
    # decisions as the interactive view. Native Blender geometry is more
    # detailed, but footprint, species, heading and lean are shared.
    cache = PUBLIC.parents[1] / "build/flagstaff"
    trees = np.fromfile(cache / "blender-canopy.bin", dtype="<f4").reshape(-1, 9)
    for category, (specimens, name, w, h) in enumerate(
        [
            (library, "Lidar canopy", 5.5, 14),
            (models["aspen"], "Winter aspens", 4.2, 12),
            (models["creek"], "Gregory Creek", 6.6, 10.8),
            (models["brush"], "Leafless scrub", 1, 1),
        ]
    ):
        rows = trees[trees[:, 8] == category]
        xy = rows[:, :2] * [1, -1]
        xyz = np.column_stack((xy, world.contact(xy) - [0.19, 0.08, 0.08, 0.025][category]))
        scales = rows[:, [2, 2, 3]] / [w, w, h]
        a = rows[:, 4]
        tilt_x, tilt_y = rows[:, 6], -rows[:, 7] * 0.081
        turn = np.column_stack(
            (tilt_x * np.sin(a) - tilt_y * np.cos(a), tilt_x * np.cos(a) + tilt_y * np.sin(a), a)
        )
        scatter(world, group, specimens, name, xyz, scales, rng, turn=turn, variant=rows[:, 5])

    # Decompose the same column-major local transforms from the web bank
    # survey, accounting for WebGL's Y-up to Blender's Z-up basis change.
    blocks = np.fromfile(cache / "blender-blocks.bin", dtype="<f4").reshape(-1, 18)
    basis = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]])
    xyz = blocks[:, 12:15] @ basis.T
    xyz[:, 2] = np.minimum(xyz[:, 2], world.contact(xyz[:, :2]))
    matrix = blocks[:, :16].reshape(-1, 4, 4).transpose(0, 2, 1)
    matrix = basis @ matrix[:, :3, :3] @ basis.T
    scales = np.linalg.norm(matrix, axis=1)
    turns = Rotation.from_matrix(matrix / scales[:, None, :]).as_euler("xyz")
    scatter(
        world, group, rocks, "Roadside talus", xyz, scales, rng, turn=turns, variant=blocks[:, 16]
    )
    # Wash small gravel onto the verge rather than stopping at a clean seam.
    count = int(world.s[-1] * 6)
    ids = rng.integers(len(world.s), size=count)
    offset = (3.72 + rng.exponential(0.77, count)) * rng.choice([-1, 1], count)
    xy = world.xyz[ids, :2] + world.across[ids] * offset[:, None]
    z = world.contact(xy) + 0.051 * np.clip((4.43 - abs(offset)) / 0.5, 0, 1)
    sizes = rng.uniform(0.57, 1.15, (count, 3)) * np.clip(
        rng.lognormal(-2.76, 0.73, (count, 1)), 0.021, 0.22
    )
    scatter(world, group, rocks, "Shoulder gravel", np.column_stack((xy, z)), sizes, rng)
    verge(world, group, rng)


def verge(world, group, rng):
    from blender_materials import grass

    straw = grass()
    specimens = bpy.data.collections.new("Bunchgrass specimens")
    for i in range(3):
        points, uv, faces = [], [], []
        for _ in range(42):
            width = rng.uniform(0.003, 0.007)
            height = rng.uniform(0.31, 0.59)
            reach = rng.uniform(0.04, 0.48)
            a = rng.uniform(-pi, pi)
            strip = rng.integers(0, 8)
            for t in (0, 0.45, 0.79, 1):
                z = height * t - reach * 0.68 * t**3 - 0.05
                r = (0.21 + t**2) * reach
                for side in (-1, 1):
                    w = side * width * (1 - 0.97 * t**3)
                    points.append((r * cos(a) + w * sin(a), r * sin(a) - w * cos(a), z))
                    uv.append(((strip + 0.5 + side * 0.44) / 8, t))
                if t:
                    k = len(points) - 2
                    faces.extend(((k - 2, k, k - 1), (k - 1, k, k + 1)))
        mesh(specimens, f"Dry tuft {i + 1}", points, faces, uv, [straw])
    count = int(world.s[-1] * 34)
    ids = rng.integers(len(world.s), size=count)
    offsets = rng.uniform(4.05, 18, count) * rng.choice([-1, 1], count)
    xy = (
        world.at(world.s[ids] + rng.uniform(-0.5, 0.5, count))[:, :2]
        + world.across[ids] * offsets[:, None]
    )
    z = world.contact(xy)
    rise = world.ground(xy + (0, -1)) - world.ground(xy + (0, 1))
    east = world.ground(xy + (-1, 0)) - world.ground(xy + (1, 0))
    steep = np.hypot(rise, east)
    keep = (steep < 2.48) & (rise < 1.87) & (world.tree.query(xy)[0] > 4.25)
    xyz = np.column_stack((xy, z))[keep]
    sizes = rng.uniform(0.47, 1.23, (len(xyz), 1)) * rng.uniform(0.76, 1.1, (len(xyz), 3))
    _, trace, _ = world.pasture(xy[keep])
    clear = trace < 0.24
    scatter(world, group, specimens, "Winter grass", xyz[clear], sizes[clear], rng)
    # At Walker the recording resolves a dense, frosted mat. Bend the
    # blades with an eastward wind and preserve the worn pedestrian path.
    xy = rng.uniform([-3853, -7359], [-3812, -7325], (89000, 2))
    falloff = np.clip(
        np.minimum.reduce([xy[:, 0] + 3853, -3812 - xy[:, 0], xy[:, 1] + 7359, -7325 - xy[:, 1]])
        / 8,
        0,
        1,
    )
    _, trace, drift = world.pasture(xy)
    clear = (
        (trace < 0.17)
        & (world.tree.query(xy)[0] > 4.28)
        & (drift < rng.uniform(0.66, 1.46, len(xy)))
    )
    clear &= rng.random(len(xy)) < falloff
    xy = xy[clear]
    z = world.contact(xy)
    height = rng.uniform(0.16, 0.51, len(xy)) * (
        0.74 + 0.28 * np.sin(xy[:, 0] * 2.33 + xy[:, 1] * 1.24)
    )
    scale = np.column_stack(
        (rng.uniform(0.46, 0.87, len(xy)), rng.uniform(0.37, 0.76, len(xy)), height)
    )
    tilt = rng.uniform([-0.18, 0.18, -pi], [0.18, 0.42, pi], (len(xy), 3))
    scatter(
        world, group, specimens, "Frosted pasture", np.column_stack((xy, z)), scale, rng, turn=tilt
    )
