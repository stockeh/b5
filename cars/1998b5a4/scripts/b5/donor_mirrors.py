"""Mirror frames, glass and the B5 interior rear-view mirror."""

from mathutils import Matrix, Vector
from parts import mat

PREFIX = "aud_s4_00_cockpit_"


def basis(axis):
    # Local +X through the glass towards the viewer, +Z up.
    n = Vector(axis).normalized()
    across = Vector((0, 0, 1)).cross(n).normalized()
    return Matrix((n, across, n.cross(across))).transposed()


def silver(obj, name):
    obj["part"] = "Mirrors"
    obj.data.materials.clear()
    obj.data.materials.append(mat(name, "#6897b9", 1, 0.04))
    obj.data.shade_smooth()


def inside(objects):
    pane = objects[PREFIX + "interior_mirrorMiddle_"]
    frame = objects[PREFIX + "interior_plastic_"]
    pivot = Vector((-0.504, 0.001, 1.158))
    turn = (
        basis((0.9207, -0.386, -0.059))
        @ basis((0.99158, 0.03693, -0.12408)).transposed()
    )
    # Housing and socket share the large cabin plastics mesh. The stem
    # itself remains bonded to the windscreen above this joint.
    for obj in (pane, frame):
        mesh = obj.data
        normals = (
            [l.vector.copy() for l in mesh.corner_normals]
            if mesh.has_custom_normals
            else []
        )
        moving = set()
        for v in mesh.vertices:
            x, y, z = v.co
            if obj == pane or (
                -0.503 < x < -0.451 and abs(y) < 0.149 and 1.109 < z < 1.19
            ):
                v.co = pivot + turn @ (v.co - pivot)
                moving.add(v.index)
        mesh.update()
        if normals:
            mesh.normals_split_custom_set(
                [
                    turn @ n if l.vertex_index in moving else n
                    for n, l in zip(normals, mesh.loops)
                ]
            )
    silver(pane, "Rear-view silver")
    pane["part"] = "Common"
