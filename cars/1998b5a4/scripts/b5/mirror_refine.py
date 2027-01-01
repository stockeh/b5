"""Fit the two exterior S4 assemblies to the pre-facelift A4 door mirrors.

The walkaround at 04.03 and 16.00 shows the common height and differing width.
Glass dimensions (mm) from the B5 catalog and side by side comparison:
https://www.mecatechnic.com/en-GB/p/replacement-mirror-for-right-hand-wing-mirror_AA14958
https://www.audisport-iberica.com/foro/topic/283882-el-megapost-de-los-espejos-retrovisores/
"""

import bmesh
import bpy
import numpy as np
from donor_mirrors import PREFIX, basis, inside, silver
from mathutils import Vector
from parts import mat
from sidemirrors import warning


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def mounts(objects):
    """Move the paired S4 mounting pads from the shell into its switch group."""
    sides = {1: [], -1: []}
    for name in ("matte_colors", "black"):
        source = objects["aud_s4_00_lod0_body_" + name + "_"]
        bm = bmesh.new()
        bm.from_mesh(source.data)
        pending = set(bm.verts)
        moved = []
        while pending:
            seed = pending.pop()
            island, stack = [seed], [seed]
            while stack:
                vert = stack.pop()
                for edge in vert.link_edges:
                    other = edge.other_vert(vert)
                    if other in pending:
                        island.append(other)
                        stack.append(other)
                        pending.remove(other)
            if len(island) < 20 or not all(
                -0.84 < v.co.x < -0.639
                and 0.69 < abs(v.co.y) < 0.84
                and 0.87 < v.co.z < 0.99
                for v in island
            ):
                continue
            side = 1 if seed.co.y > 0 else -1
            moved.extend(island)
            data = source.data.copy()
            piece = bmesh.new()
            piece.from_mesh(data)
            indices = {v.index for v in island}
            bmesh.ops.delete(
                piece,
                geom=[v for v in piece.verts if v.index not in indices],
                context="VERTS",
            )
            piece.to_mesh(data)
            piece.free()
            data.update()
            original = bpy.data.objects.new("S4 mounting pad " + name, data)
            original["part"] = "S4Mirrors"
            bpy.context.scene.collection.objects.link(original)
            pad = bpy.data.objects.new("A4 mounting pad " + name, data.copy())
            pad["part"] = "Mirrors"
            bpy.context.scene.collection.objects.link(pad)
            sides[side].append(pad)
        bmesh.ops.delete(bm, geom=moved, context="VERTS")
        bm.to_mesh(source.data)
        bm.free()
        source.data.update()
    return sides


def move_pad(mesh, deform, other):
    # Constrain the inner boundary at the window and move the swivel with
    # the donor mirror. Spread the displacement through the foot surface.
    p = np.array([v.co for v in mesh.vertices]) * 1000
    q = deform(p)
    if other is not None:
        collar = np.array([v.co for v in other.data.vertices]) * 1000
        fixed = (
            np.min(np.linalg.norm(p[:, None] - collar[None, :], axis=-1), axis=1) < 0.02
        )
        count = np.zeros((len(p), len(p)))
        for face in mesh.polygons:
            for a, b in face.edge_keys:
                count[a, b] += 1
                count[b, a] += 1
        stay = (count == 1).any(0) & ~fixed
        lap = -(count > 0).astype(float)
        np.fill_diagonal(lap, -lap.sum(1))
        delta = q - p
        delta[stay] = 0
        free = ~fixed & ~stay
        delta[free] = np.linalg.solve(
            lap[free][:, free], -lap[free][:, fixed] @ delta[fixed]
        )
        q = p + delta
        # The narrow web follows the door above the window reveal. Pull
        # its underside inboard just beneath the pivot, preserving both
        # the collar and the mating edge on the door trim.
        lower = smooth(((910 if p[0, 1] < 0 else 905) - q[:, 2]) / 16)
        inset = np.maximum(np.abs(q[:, 1]) - 739, 0)
        q[free, 1] -= np.sign(p[0, 1]) * (lower * inset * 0.84)[free]
    mesh.vertices.foreach_set("co", np.array(q / 1000, dtype="f").ravel())
    mesh.update()


def round_shell(mesh):
    """Round the painted shell between donor samples and keep its seams fixed."""
    p = np.array([v.co for v in mesh.vertices])
    n = np.array([loop.vector for loop in mesh.corner_normals])
    triangles = np.array([f.loop_indices for f in mesh.polygons])
    verts = np.array([loop.vertex_index for loop in mesh.loops])[triangles]
    faces = np.array([loop.edge_index for loop in mesh.loops])[triangles]
    a, b = np.array([e.vertices[:] for e in mesh.edges]).T
    mid = (p[a] + p[b]) / 2
    # Interpolate the tangent arc on shared edges. A vertex duplicated
    # at the bezel, glass or pivot boundary stays exactly on its chord.
    normal = n[triangles]
    avg = normal + np.roll(normal, -1, axis=1)
    avg /= np.maximum(1e-7, np.linalg.norm(avg, axis=2, keepdims=True))
    off = np.roll(normal, -1, axis=1) - normal
    chord = p[np.roll(verts, -1, axis=1)] - p[verts]
    sag = np.sum(chord * off, axis=2) / 8
    bend = np.zeros_like(mid)
    np.add.at(bend, faces, np.clip(sag, -0.00085, 0.00085)[..., None] * avg)
    shared = np.bincount(faces.ravel(), minlength=len(mid)) == 2
    mid[shared] += 0.5 * bend[shared]
    split = np.array([[0, 3, 5], [1, 4, 3], [2, 5, 4], [3, 4, 5]])
    tris = np.concatenate((verts, faces + len(p)), axis=1)[:, split].reshape(-1, 3)
    normals = np.concatenate((normal, avg), axis=1)[:, split].reshape(-1, 3)
    # The paint uses the body texture atlas. Split each UV island
    # independently so the new edge samples stay on the painted panel.
    maps = {}
    for layer in mesh.uv_layers:
        uv = np.array([item.uv for item in layer.data])[triangles]
        half = (uv + np.roll(uv, -1, axis=1)) / 2
        maps[layer.name] = np.concatenate((uv, half), axis=1)[:, split]
    mesh.clear_geometry()
    mesh.from_pydata(np.concatenate((p, mid)).tolist(), [], tris.tolist())
    for name, values in maps.items():
        layer = mesh.uv_layers.get(name) or mesh.uv_layers.new(name=name)
        layer.data.foreach_set("uv", values.astype("f").ravel())
    mesh.shade_smooth()
    mesh.normals_split_custom_set(normals)
    mesh.update()


def outside(objects, driver, pads):
    side = -1 if driver else 1
    key = PREFIX + ("mirrorL_" if driver else "mirrorR_")
    pane = objects[key + ("mirrorLeft_" if driver else "mirrorRight_")]
    src = np.array(basis((0.81962, -side * 0.56356, -0.10304)))
    frame = np.array(basis((0.935, 0.345, 0.077) if driver else (0.865, -0.495, 0.076)))
    # Work in mm, with the transverse coordinate positive toward the door.
    src[:, 1] *= -side
    frame[:, 1] *= -side
    base = np.array([-609, side * 850, 941.0])
    base += src[:, 0] * (np.array(pane.data.vertices[0].co) * 1000 - base).dot(
        src[:, 0]
    )
    # The head-on photograph constrains the reach of the two tips. The
    # profile and rear views constrain the glass seats and swivel heights.
    target = np.array([-586, -855, 969] if driver else [-551, 824, 959])
    radius = 3900 if driver else 1380
    width = 175 if driver else 125

    def outline(local):
        # The 1998 mirror has a more upright inner edge and a level sill.
        x, y, z = local.T
        edge = smooth((y + 60) / 115)
        inner = np.maximum(0, (y - 58) / 54) ** 2
        upper = smooth((z - 15) / 34)
        lower = smooth((-z - 16) / 32)
        outer = smooth((-y - 27) / 61)
        # Round the corner above the swivel and let the lower inboard
        # corner start its turn earlier, as seen through the rear glass.
        u = y - z * (0.10 + 0.087 * edge) - 5 * edge * smooth((-24 - z) / 24)
        heel = lower * smooth((x + 60) / 45)
        u -= inner * (1.5 * upper + 7 * heel)
        v = z + 0.096 * y - (4.6 * inner + 3.5 * outer) * upper
        v += 10 * heel * smooth((y - 47) / 72)
        return np.column_stack((u, v))

    original = np.array([v.co for v in pane.data.vertices]) * 1000
    reference = outline((original - base) @ src)
    center = (reference.max(0) + reference.min(0)) / 2
    scale = np.array([width, 100]) / np.ptp(reference, axis=0)
    reference = (reference - center) * scale
    # Use support lines of the glass outline to thin the donor's deep seal.
    angle = np.arange(64) * (2 * np.pi / 64)
    axes = np.array([np.cos(angle), np.sin(angle)])
    support = np.max(reference @ axes, axis=0)

    def deform(positions):
        local = (positions - base) @ src
        x, y, z = local.T
        yz = (outline(local) - center) * scale
        distance = (yz @ axes - support).max(1).clip(0, 18)
        nose = smooth(-x / 60)
        pad = smooth((y - 108) / 27) * smooth((6 - z) / 20)
        # Contract the bezel toward the donor pane. Ease out toward the
        # leading surface to preserve the ridge in the painted shell.
        rim = distance * (0.60 - 0.42 * smooth((-x + 3) / 49)) * (1 - pad)
        yz -= yz * (rim / np.maximum(1, np.linalg.norm(yz, axis=1)))[:, None]
        u, v = yz.T
        depth = np.where(x > 0, 0.79 * x, 1.13 * x)
        depth -= (u**2 + v**2) / (2 * radius) * (1 - nose)
        # Preserve the hinge depth on the short mirror. Its fixed foot is
        # almost the same width as on the driver's part.
        point = target + np.column_stack((depth, u, v)) @ frame.T
        foot = positions + ([48, 13, 15] if driver else [71, -3, 9])
        point += pad[:, None] * (foot - point)

        # The rear lip holds the glass. Only the leading edge wraps down
        # around the tray, with a longer radius towards the outboard end.
        depth, u, v = ((point - target) @ frame).T
        front = smooth((-depth - 5) / 31)
        tip = smooth((-u / width - 0.04) / 0.30)
        return_edge = front * tip * smooth((-v - 20) / 26)
        point[:, 1] -= side * 9.5 * return_edge
        point[:, 2] -= (1.8 if driver else 2.2) * return_edge
        # Keep the front paint-to-tray join flat through to the swivel.
        # The front lip runs lower than the glass rim.
        join = smooth((y - 18) / 76) * smooth((-x - 12) / 37)
        if not driver:
            point[:, 2] -= 3.1 * join * smooth((24 - z) / 34)
        point[:, 1] -= side * join * smooth((y - 84) / 38) * (7.0 if driver else 5.5)
        point[:, 2] -= front * (1.0 if driver else 1.9) * smooth((-z - 11) / 20)
        point[:, 2] += front * smooth((y - 68) / 45) * smooth((-z - 35) / 22) * 2.5
        # Bring the upper inboard surface around the return of the rear
        # bezel without disturbing the glass or changing its curvature.
        wall = smooth((y - 53) / 52) * smooth((z + 16) / 58)
        point[:, 1] -= side * wall * smooth(-x / 12) * (9 if driver else 1.5)
        return point

    flange, collar, edge = sorted(pads, key=lambda obj: -len(obj.data.vertices))
    move_pad(flange.data, deform, collar)
    move_pad(collar.data, deform, None)
    move_pad(edge.data, deform, None)
    for pad in pads:
        pad.data.materials.clear()
        pad.data.materials.append(mat("Mirror pivot graphite", "#22252a", 0.04, 0.53))

    for name, obj in objects.items():
        if not name.startswith(key):
            continue
        obj["part"] = "Mirrors"
        mesh = obj.data
        p = np.array([v.co for v in mesh.vertices]) * 1000
        q = deform(p)
        # Preserve the FBX's split normals on the parting lines. Transform
        # them by the inverse transpose of the local deformation.
        if obj != pane and mesh.has_custom_normals:
            derivative = np.stack(
                [deform(p + ax) - deform(p - ax) for ax in np.eye(3) * 0.15], 1
            )
            normal = np.array([loop.vector for loop in mesh.corner_normals])
            index = np.array([loop.vertex_index for loop in mesh.loops])
            normal = np.linalg.solve(derivative[index], normal[:, :, None])[:, :, 0]
            normal /= np.linalg.norm(normal, axis=1, keepdims=True).clip(1e-7)
        else:
            normal = None
        mesh.vertices.foreach_set("co", np.array(q / 1000, dtype="f").ravel())
        mesh.update()
        if obj == pane:
            silver(obj, "Driver mirror silver" if driver else "Passenger mirror silver")
            tangent = (q - target) @ frame
            tangent[:, 0] = radius
            tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
            mesh.normals_split_custom_set_from_vertices(tangent @ frame.T)
            obj["Glass width (mm)"] = width
            obj["Glass height (mm)"] = 100
        elif normal is not None:
            mesh.normals_split_custom_set(normal)
        if name.endswith("_body_"):
            round_shell(mesh)
        if name.endswith(("_black_", "_matte_colors_")):
            mesh.materials.clear()
            mesh.materials.append(mat("Mirror pivot graphite", "#22252a", 0.04, 0.53))

    if not driver:
        # Fit the two lines to the narrower lower edge seen in the rear view.
        def face(u, v, d):
            y, z = -0.735 * u, 0.87 * v - 6
            x = 0.35 + d - (y * y + z * z) / (2 * radius)
            return Vector((target + frame @ [x, y, z]) / 1000)

        warning(face)
        bpy.data.objects["Passenger mirror inscription"]["part"] = "Mirrors"


def fit(objects):
    pads = mounts(objects)
    outside(objects, True, pads[-1])
    outside(objects, False, pads[1])
    inside(objects)
