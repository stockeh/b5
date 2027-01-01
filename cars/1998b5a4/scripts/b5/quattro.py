"""Make a local Blender study from the original nmt-ltd Sketchfab archive.

From the repository root after building the showroom:
uv run --python 3.11 --with 'numpy<2' --with bpy==4.5.4 python scripts/b5/quattro.py references/1998-audi-a4-quattro.zip

The source study stays local. scan.py converts its aligned mesh for the showroom.
"""

import argparse
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

CREDIT = """1998 Audi A4 Quattro by nmt-ltd
https://sketchfab.com/3d-models/1998-audi-a4-quattro-c3faf02dd40b400093e71ecbae22ff6a
CC BY 4.0 • https://creativecommons.org/licenses/by/4.0/

Use the view layer menu to switch between the three versions.
01  A4 1.8T is the editable showroom car. Its parts remain independent.
02  Quattro scan is the original textured scan, rotated, translated and uniformly
scaled to fit the four hubs. The captured ground is still part of the mesh.
03  Body study is a new symmetric quad surface sampled from that scan.
It is a guide for the body envelope. Glass and panels share a continuous skin.
The shape key estimates the change in stance in the side views.
Set it to zero to see the original height. Disable the wheel opening modifier
to edit the continuous surface. Opening radii and suspension drop are estimates.
Only the showroom car is used in the local WebGL viewer.
"""

# Similarity fit of the four hubs after Blender's FBX axis conversion.
# Front and rear axle positions are -1.35 m and 1.26 m on the X axis.
ALIGN = Matrix(
    (
        (-0.44291368, -0.92170015, -0.01682222, 2.09832767),
        (0.92164327, -0.44313757, 0.01376484, -3.0716144),
        (-0.01969388, -0.00919833, 1.0225039, 1.60587236),
        (0, 0, 0, 1),
    )
)


def import_scan(archive, collection):
    with TemporaryDirectory() as tmp, ZipFile(archive) as outer:
        with ZipFile(BytesIO(outer.read("source/finalized.zip"))) as inner:
            for name in ("model.fbx", "tex_u1_v1_diffuse.jpg", "tex_u1_v1_normal.jpg"):
                (Path(tmp) / name).write_bytes(inner.read(name))
        bpy.ops.import_scene.fbx(
            filepath=str(Path(tmp) / "model.fbx"),
            use_anim=False,
            use_image_search=False,
        )
        obj = bpy.context.selected_objects[0]
        assert len(obj.data.vertices) == 499994 and len(obj.data.polygons) == 999948
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        collection.objects.link(obj)
        obj.name = "Quattro • aligned scan"
        obj["Source"] = CREDIT.split("\n\n")[0]
        obj.data.transform(ALIGN @ obj.matrix_world)
        obj.matrix_world = Matrix.Identity(4)
        obj.data.update()
        nodes = obj.active_material.node_tree.nodes
        for node in nodes:
            if node.type == "TEX_IMAGE":
                node.image.pack()
                node.image.filepath = "//" + Path(node.image.filepath).name
                if "diffuse" in node.image.name:
                    nodes.active = node
        bpy.context.view_layer.update()
        return obj


def cage():
    """An open bottom box avoids poles at the centre of the roof."""
    vertices, faces, indices = [], [], {}
    nx, ny, nz = 56, 22, 26

    def index(point):
        if point not in indices:
            indices[point] = len(vertices)
            vertices.append(point)
        return indices[point]

    def patch(p, us, vs, reverse):
        for u in us:
            for v in vs:
                ring = [index(p(u + i, v + j)) for i, j in ((0, 0), (1, 0), (1, 1), (0, 1))]
                faces.append(ring[::-1] if reverse else ring)

    patch(lambda i, j: (i, j, nz), range(-nx, nx), range(-ny, ny), False)
    for side in (-1, 1):
        patch(lambda j, k, s=side: (s * nx, j, k), range(-ny, ny), range(nz), side < 0)
        patch(lambda i, k, s=side: (i, s * ny, k), range(-nx, nx), range(nz), side > 0)
    return np.array(vertices) * (2.2 / nx, 0.85 / ny, 1.06 / nz), faces


def sample(scan):
    tree = BVHTree.FromObject(scan, bpy.context.evaluated_depsgraph_get())
    rays, faces = cage()
    origin = Vector((0, 0, 0.33))
    points = []
    for ray in rays:
        d = Vector(ray)
        h, _, _, _ = tree.ray_cast(origin + 1.6 * d, -d)
        if h is None:
            raise RuntimeError(f"Missing scan sample at {ray}")
        points.append(h)
    p = np.array(points)
    # A side mirror and the wheel faces otherwise become part of the body.
    x, y, z = p.T
    side = np.sign(y)
    # Fill the shadow of the mirror in ray space. Projecting only the Y
    # coordinate would leave a fold in the side glass at its mounting point.
    mask = (x > -0.91) & (x < -0.36) & (z > 0.924) & (z < 1.18)
    mask &= np.abs(y) > 0.707
    a = np.array(faces)
    src, dst = a.ravel(), np.roll(a, 1, axis=1).ravel()
    count = np.bincount(src)
    for _ in range(100):
        avg = np.bincount(src, weights=np.abs(y[dst])) / count
        y[mask] = side[mask] * avg[mask]
    p[mask] = rays[mask] * (y[mask] / rays[mask, 1])[:, None] + np.array(origin)
    radius = np.hypot(np.minimum(abs(x + 1.35), abs(x - 1.26)), z - 0.315)
    well = (radius < 0.424) & (abs(y) > 0.58)
    shoulder = np.where(x < 0, 0.863, 0.846)
    weight = np.clip((0.424 - radius) / 0.036, 0, 1)
    y[well] += (side * shoulder - y)[well] * weight[well]
    # Average matching longitudinal stations and relax small photogrammetry spikes.
    lookup = {tuple(v): i for i, v in enumerate(rays)}
    opposite = [lookup[x, -y, z] for x, y, z in rays]
    p = (p + p[opposite] * (1, -1, 1)) / 2
    for _ in range(5):
        totals = np.array([np.bincount(src, weights=c[dst]) for c in p.T]).T
        p += 0.45 * (totals / count[:, None] - p)
        p[rays[:, 2] == 0, 2] = 0.33
    return p, faces


def ride_height(obj):
    obj.shape_key_add(name="Original ride height")
    key = obj.shape_key_add(name="Estimated drop • 45 mm front, 75 mm rear")
    for v in key.data:
        v.co.z -= 0.045 + 0.030 * (v.co.x + 1.35) / 2.61
    key.value = 1
    return key


def body_study(scan, collection):
    p, faces = sample(scan)
    mesh = bpy.data.meshes.new("Quattro • quad envelope")
    mesh.from_pydata(p.tolist(), [], faces)
    mesh.shade_smooth()
    obj = bpy.data.objects.new("Quattro • resampled body", mesh)
    obj["Source"] = CREDIT.split("\n\n")[0]
    collection.objects.link(obj)
    key = ride_height(obj)
    clay = bpy.data.materials.new("Body study • clay")
    clay.diffuse_color = (0.48, 0.57, 0.65, 1.0)
    mesh.materials.append(clay)
    sub = obj.modifiers.new("Smooth quad surface", "SUBSURF")
    sub.levels = sub.render_levels = 1
    # The Boolean cutters remain editable and do not affect the original cage.
    from math import cos, sin, tau

    vertices, polygons = [], []
    for x, r in [(-1.35, 0.396), (1.26, 0.390)]:
        start = len(vertices)
        for y in (-1.15, 1.15):
            vertices.extend(
                (x + r * cos(i * tau / 96), y, 0.315 + r * sin(i * tau / 96)) for i in range(96)
            )
        for i in range(96):
            a, b = start + i, start + (i + 1) % 96
            polygons.append([a, a + 96, b + 96, b])
        polygons.append(list(range(start, start + 96)))
        polygons.append(list(range(start + 191, start + 95, -1)))
    data = bpy.data.meshes.new("Arch tools")
    data.from_pydata(vertices, [], polygons)
    cutter = bpy.data.objects.new("Wheel openings", data)
    collection.objects.link(cutter)
    cutter.display_type = "WIRE"
    cutter.hide_render = True
    # Keep the cuts on the body as the user blends the two stances.
    driver = ride_height(cutter).driver_add("value").driver
    driver.type = "AVERAGE"
    source = driver.variables.new().targets[0]
    source.id_type = "KEY"
    source.id = mesh.shape_keys
    source.data_path = key.path_from_id("value")
    # Give the open skin a closed boundary before cutting the two arches.
    skin = obj.modifiers.new("Shell thickness", "SOLIDIFY")
    skin.thickness = 0.002
    skin.offset = -1
    cut = obj.modifiers.new("Wheel openings", "BOOLEAN")
    cut.operation = "DIFFERENCE"
    cut.solver = "MANIFOLD"
    cut.object = cutter
    return obj, cutter


def main(archive, output):
    bpy.ops.wm.open_mainfile(filepath=str(Path("assets/B5.blend").resolve()), use_scripts=False)
    bpy.context.preferences.filepaths.save_version = 0
    scene = bpy.context.scene
    base = bpy.context.view_layer
    base.name = "01  A4 1.8T"
    base.active_layer_collection = base.layer_collection
    raw = bpy.data.collections.new("Scan • nmt-ltd")
    guide = bpy.data.collections.new("Body study • nmt-ltd")
    for c in (raw, guide):
        scene.collection.children.link(c)
    scan = import_scan(archive, raw)
    obj, cutter = body_study(scan, guide)
    bpy.ops.object.select_all(action="DESELECT")
    for name, collection, target in [
        ("02  Quattro scan", raw, scan),
        ("03  Body study", guide, obj),
    ]:
        layer = scene.view_layers.new(name)
        for child in layer.layer_collection.children:
            if child.collection != collection:
                child.exclude = True
        layer.objects.active = target
        layer.active_layer_collection = layer.layer_collection.children[collection.name]
        if target == obj:
            cutter.hide_set(True, view_layer=layer)
        layer.use = False
        base.layer_collection.children[collection.name].exclude = True
    note = bpy.data.texts.new("READ ME • source and view layers")
    note.write(CREDIT)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type != "VIEW_3D":
                continue
            space = area.spaces.active
            space.shading.type = "SOLID"
            space.shading.color_type = "TEXTURE"
            space.overlay.show_overlays = False
            view = space.region_3d
            view.view_location = (0, 0, 0.71)
            view.view_distance = 4
            view.view_perspective = "ORTHO"
            view.view_rotation = Vector((0, 1, 0)).to_track_quat("-Z", "Y")
    bpy.context.window.view_layer = base
    out = output.expanduser().resolve()
    out.parent.mkdir(exist_ok=True, parents=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(out), compress=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output", type=Path, default=Path("build/B5-Quattro.blend"))
    args = parser.parse_args()
    main(args.archive.expanduser(), args.output)
