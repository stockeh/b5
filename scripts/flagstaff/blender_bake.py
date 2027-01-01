"""Bake occlusion into the four cliff meshes shared by all WebGL instances."""

from math import cos, sin, sqrt

from mathutils.bvhtree import BVHTree


def bake_stone(mesh, samples=128):
    # Low-discrepancy cosine-weighted hemisphere in tangent space.
    directions = []
    for i in range(samples):
        r = sqrt((i + 0.5) / samples)
        phi = i * 2.3999632297
        directions.append((r * cos(phi), r * sin(phi), sqrt(1 - r * r)))

    bvh = BVHTree.FromPolygons(
        [v.co for v in mesh.vertices], [list(p.vertices) for p in mesh.polygons], all_triangles=True
    )
    ao = mesh.color_attributes.new(name="Occlusion", type="FLOAT_COLOR", domain="POINT")
    for index, vertex in enumerate(mesh.vertices):
        n = vertex.normal.normalized()
        a = n.orthogonal().normalized()
        b = n.cross(a)
        origin = vertex.co + 0.002 * n
        occlusion = 0.0
        for x, y, z in directions:
            direction = a * x + b * y + n * z
            hit, _, _, distance = bvh.ray_cast(origin, direction, 0.6)
            if hit is not None:
                occlusion += (1.0 - distance / 0.6) ** 2
        # Keep the low frequency effect subtle on exposed corners, with extra
        # occlusion underneath. In object coordinates Z is vertical.
        visibility = max(0.28, 1.0 - 2.6 * occlusion / samples)
        visibility *= 1.0 - 0.31 * max(0.0, -n.z) - 0.13 * max(0.0, 0.26 - vertex.co.z)
        ao.data[index].color = (visibility, visibility, visibility, 1)
