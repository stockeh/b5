"""Blender primitives. Dimensions are in metres. Child coordinates are local to the parent."""

from math import cos, pi, sin

import bpy
from mathutils import Vector


def mat(name, color, metal=0, rough=0.4, alpha=1, emission=0):
    """Base color is given as an sRGB hex triplet."""
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    rgb = [c / 255 for c in bytes.fromhex(color.lstrip("#"))]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    material.diffuse_color = (*linear, alpha)
    shader.inputs["Base Color"].default_value = (*linear, 1)
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Alpha"].default_value = alpha
    if alpha < 1:
        material.surface_render_method = "BLENDED"
    if emission:
        shader.inputs["Emission Color"].default_value = (*linear, 1)
        shader.inputs["Emission Strength"].default_value = emission
    return material


def link(name, data, parent):
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = group(parent) if isinstance(parent, str) else parent
    return obj


def group(name, parent=None):
    if name in bpy.data.objects:
        return bpy.data.objects[name]
    obj = link(name, None, parent)
    obj.empty_display_size = 0.06
    return obj


def mesh(name, verts, faces, material, parent=None, smooth=True, bevel=0):
    data = bpy.data.meshes.new(name)
    data.from_pydata(list(verts), [], list(faces))
    data.materials.append(material)
    data.update()
    obj = link(name, data, parent)
    if smooth:
        data.shade_smooth()
    if bevel:
        edge = obj.modifiers.new("Edge radius", "BEVEL")
        edge.segments = 4
        edge.width = bevel
        edge.harden_normals = True
        obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")
    return obj


def box(name, center, size, material, bevel=0, parent=None, rot=(0, 0, 0)):
    x, y, z = size
    corners = [
        (i * x / 2, j * y / 2, k * z / 2)
        for k in (-1, 1)
        for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))
    ]
    faces = [(3, 2, 1, 0), (4, 5, 6, 7)] + [
        (i, (i + 1) % 4, (i + 1) % 4 + 4, i + 4) for i in range(4)
    ]
    obj = mesh(name, corners, faces, material, parent, bool(bevel), bevel)
    obj.location = center
    obj.rotation_euler = rot
    return obj


def cyl(name, center, radius, depth, material, axis="Z", segments=48, bevel=0, parent=None):
    angles = [i * 2 * pi / segments for i in range(segments)]
    verts = [(radius * cos(a), radius * sin(a), z) for z in (-depth / 2, depth / 2) for a in angles]
    faces = [
        (i, (i + 1) % segments, (i + 1) % segments + segments, i + segments)
        for i in range(segments)
    ]
    faces.extend([tuple(reversed(range(segments))), tuple(range(segments, segments * 2))])
    obj = mesh(name, verts, faces, material, parent, True, bevel)
    obj.data.polygons[-1].use_smooth = obj.data.polygons[-2].use_smooth = False
    obj.location = center
    direction = (
        Vector(axis)
        if not isinstance(axis, str)
        else Vector(tuple(int(axis.upper() == a) for a in "XYZ"))
    )
    obj.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
    return obj


def sphere(name, center, radii, material, parent=None, segments=32):
    rings = segments // 2
    x, y, z = radii
    verts = [
        (x * cos(a) * sin(b), y * sin(a) * sin(b), z * cos(b))
        for b in (pi * j / rings for j in range(1, rings))
        for a in (2 * pi * i / segments for i in range(segments))
    ]
    top = len(verts)
    verts.extend([(0, 0, z), (0, 0, -z)])
    faces = []
    for i in range(segments):
        k = (i + 1) % segments
        faces.extend([(top, i, k), (top + 1, top - segments + k, top - segments + i)])
        for start in range(0, top - segments, segments):
            faces.append((start + i, start + i + segments, start + k + segments, start + k))
    obj = mesh(name, verts, faces, material, parent)
    obj.location = center
    return obj


def tube(name, points, radius, material, parent=None, cyclic=False, segments=8):
    """Sweep a circular section using parallel transport along a polyline."""
    path = [Vector(p) for p in points]
    if cyclic and (path[0] - path[-1]).length < 1e-6:
        path.pop()
    vertices, faces = [], []
    normal = None
    last_tangent = None
    for i, p in enumerate(path):
        prev = path[i - 1] if cyclic or i else p
        following = path[(i + 1) % len(path)] if cyclic or i + 1 < len(path) else p
        tangent = (following - prev).normalized()
        if last_tangent is None:
            normal = tangent.orthogonal().normalized()
        else:
            normal = last_tangent.rotation_difference(tangent) @ normal
        last_tangent = tangent
        side = tangent.cross(normal)
        for j in range(segments):
            a = j * 2 * pi / segments
            vertices.append(p + radius * (normal * cos(a) + side * sin(a)))
            if i or cyclic:
                start = ((i - 1) % len(path)) * segments
                end = i * segments
                k = (j + 1) % segments
                faces.append((start + j, start + k, end + k, end + j))
    if not cyclic:
        faces.extend(
            [
                tuple(reversed(range(segments))),
                tuple(range(len(vertices) - segments, len(vertices))),
            ]
        )
    return mesh(name, vertices, faces, material, parent)


paint = mat("Pearl white", "#f4f1e6", 0.26, 0.24)
paint.node_tree.nodes["Principled BSDF"].inputs["Coat Weight"].default_value = 0.55
black = mat("Satin black", "#17181a", 0.05, 0.39)
chrome = mat("Chrome", "#e6e8eb", 1, 0.14)
