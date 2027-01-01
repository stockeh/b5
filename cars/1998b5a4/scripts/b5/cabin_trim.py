"""Blue B5 door cards, carpet and dashboard with white upholstery and roof."""

from pathlib import Path

import bmesh
import bpy
import dash_fit
import floor_mats
import numpy as np
from parts import mat
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components


def trim_sections(mesh, select):
    """Keep each switch, bezel and moulding intact across its bevels."""
    points = np.array([v.co[:] for v in mesh.vertices])
    a, b = np.array([e.vertices[:] for e in mesh.edges]).T
    edges = coo_matrix((np.ones(len(a)), (a, b)), shape=(len(points),) * 2)
    count, part = connected_components(edges, directed=False)
    low = np.full((count, 3), np.inf)
    high = -low
    np.minimum.at(low, part, points)
    np.maximum.at(high, part, points)
    slots = {mesh.materials[0]: 0}
    indices = []
    for lo, hi in zip(low, high):
        finish = select(lo, hi)
        if finish and finish not in slots:
            slots[finish] = len(mesh.materials)
            mesh.materials.append(finish)
        indices.append(slots.get(finish, 0))
    for face in mesh.polygons:
        face.material_index = indices[part[face.vertices[0]]]
    return part, low, high


def relief(name, height):
    """Bake periodic height gradients so the normal map can mip down at a distance."""
    slopes = [(np.roll(height, 1, i) - np.roll(height, -1, i)) / 2 for i in (1, 0)]
    normal = np.stack([*slopes, np.ones_like(height)], axis=-1)
    rgba = np.ones((*height.shape, 4), "f")
    rgba[:, :, :3] = 0.5 + 0.5 * normal / np.linalg.norm(normal, axis=2, keepdims=True)
    image = bpy.data.images.new(name, *height.shape, alpha=False, is_data=True)
    image.pixels.foreach_set(rgba.ravel())
    image.update()
    return image


def vinyl():
    # A shallow pressed grain, roughly 1.6 mm between creases. Distort the
    # boundaries of the cells so the valleys don't form straight polygons.
    from scipy.ndimage import gaussian_filter
    from scipy.spatial import cKDTree

    rng = np.random.default_rng(1998)
    size = 512
    seeds = cKDTree(rng.uniform(0, size, (3400, 2)), boxsize=size)
    grid = np.indices((size, size)).transpose(1, 2, 0)
    warp = gaussian_filter(rng.normal(size=grid.shape), (2, 2, 0), mode="wrap")
    distances, _ = seeds.query((grid + 5 * warp) % size, k=2)
    edge = distances[:, :, 1] - distances[:, :, 0]
    height = 1 - np.exp(-edge * 0.58) + rng.normal(0, 0.10, edge.shape)
    return relief("Embossed vinyl", gaussian_filter(height, 0.58, mode="wrap"))


def weave():
    # Closely spaced lengthwise ribs with a much finer cross thread.
    y, x = np.indices((256, 256)) * (2 * np.pi / 8)
    yarn = np.cos(x + 0.24 * np.sin(y)) + 0.35 * np.cos(2 * y + np.cos(x / 2))
    return relief("Headliner knit", yarn)


def stipple(grip=False):
    # Stagger adjacent rows. Recessed holes on the tweeter mesh,
    # raised knurling on the small vent controls.
    y, x = np.indices((64, 64))
    x = (x + 4 * (y // 8)) % 8
    r = np.hypot(x - 3.5, y % 8 - 3.5)
    return relief("Thumb grips" if grip else "Speaker mesh",
                  np.clip(r - 1.8, 0, 1.6) * (-1 if grip else 1))


def texture(tree, source, y):
    image = source
    if isinstance(source, str):
        image = bpy.data.images.load(
            str(Path(__file__).with_name("textiles") / (source + ".jpg")), check_existing=True
        )
    if not image.packed_file:
        image.pack()
    tex = tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    tex.location = (-740, y)
    return tex


def grain(material, source, strength, repeat):
    # The export embeds each normal map once. Project in metres so the
    # grain follows the door returns, visors and raised transmission tunnel.
    tree = material.node_tree
    tex = texture(tree, source, -400)
    tex.image.colorspace_settings.name = "Non-Color"
    normal = tree.nodes.new("ShaderNodeNormalMap")
    normal.location = (-430, -400)
    normal.inputs["Strength"].default_value = strength
    tree.links.new(tex.outputs["Color"], normal.inputs["Color"])
    tree.links.new(normal.outputs["Normal"], tree.nodes["Principled BSDF"].inputs["Normal"])
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or material.name not in obj.data.materials:
            continue
        mesh = obj.data
        uv = mesh.uv_layers.active or mesh.uv_layers.new()
        for face in mesh.polygons:
            if mesh.materials[face.material_index] != material:
                continue
            axis = max(range(3), key=lambda i: abs(face.normal[i]))
            u, v = [(1, 2), (0, 2), (0, 1)][axis]
            for i in face.loop_indices:
                p = mesh.vertices[mesh.loops[i].vertex_index].co
                if material.name == "B5 headliner" and p.x < -0.35 and abs(p.y) > 0.54:
                    # Align the knit with the rake of the A-pillar.
                    uv.data[i].uv = ((0.58 * p.x - 0.815 * p.z) / repeat, p.x / repeat)
                else:
                    uv.data[i].uv = (p[u] / repeat, p[v] / repeat)


def pillar_fabric(interior):
    """Continue the fabric across the donor's two inset black plaques."""
    for finish in ("headliner", "plastic", "badge"):
        data = interior(finish)
        bm = bmesh.new()
        bm.from_mesh(data)
        for side in (-1, 1):
            patch = {v for v in bm.verts if -0.496 < v.co.x < -0.451
                     and 0.582 < side * v.co.y < 0.600 and 1.110 < v.co.z < 1.145}
            faces = [f for f in bm.faces if all(v in patch for v in f.verts)]
            bmesh.ops.delete(bm, geom=faces, context="FACES")
            if finish == "headliner":
                rim = [e for e in bm.edges if e.is_boundary and all(v in patch for v in e.verts)]
                filled = bmesh.ops.holes_fill(bm, edges=rim)["faces"]
                for face in filled:
                    face.smooth = True
        bm.to_mesh(data)
        bm.free()
        data.update()


def carpet(floor, panels):
    # Turn the carpet up just inside the driver's sill. Otherwise the
    # underside of the stone guard pokes through beside the mat.
    for vertex in floor.vertices:
        if vertex.co.y < -0.67 and vertex.co.z < 0.21:
            vertex.co.y = -0.665
    floor.update()
    fabric = floor.materials[0]
    # Follow the existing lip of the map pockets down to the sill. Keep
    # speaker grilles on their original material and out of the pile.
    for mesh in panels:
        mesh.materials.append(fabric)
        for face in mesh.polygons:
            if abs(face.center.y) > 0.66 and all(
                mesh.vertices[i].co.z < 0.505 for i in face.vertices
            ):
                if face.center.z < 0.37 or face.center.x > -0.55:
                    face.material_index = len(mesh.materials) - 1
    # Lifted fibres scatter more light even in the shade of the dash.
    tree = fabric.node_tree
    color = tree.nodes["Principled BSDF"].inputs["Base Color"]
    tint = tree.nodes.new("ShaderNodeMixRGB")
    tint.location = (-430, 220)
    tint.blend_type = "MULTIPLY"
    tint.inputs[0].default_value = 1
    tint.inputs[1].default_value = color.default_value
    tree.links.new(texture(tree, "pile", 220).outputs["Color"], tint.inputs[2])
    tree.links.new(tint.outputs[0], color)
    grain(fabric, "polar_fleece", 0.85, 0.31)


def fit(objects):
    def interior(name):
        return objects[f"aud_s4_00_cockpit_interior_{name}_"].data

    pillar_fabric(interior)
    blue = interior("bump_plastic").materials[0]
    interior("wood").materials[0].name = "B5 blue inlay"
    overhead = mat("B5 overhead trim", "#e7e6df", rough=0.65)
    speaker = mat("B5 tweeters", "#25282b", metal=0.28, rough=0.41)
    grip = interior("bump_plastic3").materials[0]

    # The rear bench and three door inserts already share the seat leather.
    # Give the driver's insert that same material without changing the wheel.
    seat_leather = interior("leather").materials[0]
    objects["aud_s4_00_cockpit_steering_wheel_bump_plastic_"].active_material = mat(
        "B5 wheel shroud", "#292c32", rough=0.58
    )
    interior("bump_leather").materials[0] = seat_leather
    interior("bump_stitching").materials[0] = seat_leather

    def plastic(lo, hi):
        x, y, z = (lo + hi) / 2
        length, width, height = hi - lo
        # The arm bonded to the windshield projects ahead of the roof
        # console. Keep its upper skin as dark as the rest of the mirror.
        if lo[2] > 1.2 and lo[0] > -0.40 and length > 0.08:
            return overhead
        if abs(y) > 0.69 and -0.61 < x < -0.53 and 0.82 < z < 0.84 and 0.054 < height < 0.061:
            return speaker
        if -0.68 < x < -0.62 and 0.818 < z < 0.836 and 0.016 < width < 0.025:
            return grip
        if abs(y) > 0.66 and -0.58 < lo[0] and hi[0] < 0.15 and 0.58 < lo[2] and hi[2] < 0.74:
            # Wrap the handle and switch surround in the same upholstery.
            # Leave the window rockers and mirror adjusters black.
            if length > 0.08 or width > 0.04:
                return seat_leather
        if abs(y) > 0.55 and x > -0.65 and (length > 0.2 or height > 0.25):
            return blue
        if abs(y) < 0.11 and z < 0.5 and length > 0.3:
            return blue
        return None

    panels = interior("plastic")
    layout = trim_sections(panels, plastic)
    dash_fit.outlets(panels, layout)
    grain(speaker, stipple(), 0.92, 0.012)
    grain(grip, stipple(grip=True), 0.95, 0.013)
    carpet(interior("mottled"), [interior("plastic"), interior("bump_plastic")])
    grain(blue, vinyl(), 0.59, 0.093)
    grain(interior("headliner").materials[0], weave(), 0.23, 0.031)
    floor_mats.fit(interior("mottled"))
