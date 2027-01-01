"""Match the fixed inner wing returns to the actual rolled edges of the donor.

The A4 scan has a slightly wider, asymmetric engine aperture. Its original
returns could extend through both the outer wing and the closed bonnet.
"""

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from parts import mat


def _lip(wing, side):
    # Locate the inner free boundary from the headlamp to the A pillar,
    # after the shared body-width correction. FBX splits some edges at
    # UV islands. Keep the innermost continuous edge on this side.
    data = wing.data
    uses = np.bincount(
        [loop.edge_index for loop in data.loops], minlength=len(data.edges)
    )
    ids = np.unique(np.asarray([e.vertices[:] for e in data.edges])[uses == 1])
    points = np.asarray([wing.matrix_world @ data.vertices[i].co for i in ids])
    points[:, 1] *= side
    x, y, z = points.T
    near = points[(x < -0.943) & (x > -2.0) & (y > 0.64) & (y < 0.72) & (z > 0.69)]
    x, y, _ = near.T
    # The edge turns inwards by at most 0.20 m per metre of run at the
    # cowl. Exclude the outer skin and the edges of the lamp cutout.
    widths = y + 0.24 * np.abs(x[:, None] - x)
    rail = near[y <= widths.min(axis=1) + 0.00002]
    rail = np.unique(rail, axis=0)
    if len(rail) < 20 or np.max(np.diff(rail[:, 0])) > 0.10:
        raise ValueError("Incomplete bonnet shut line on the donor wing")
    return rail


def _return(ob, rail, side):
    # Start just below the rolled metal. Relief behind the top lip
    # lets the moving hem clear it along its full travel. Run the lower
    # step back into the A4's engine apron, behind the mounting flange.
    rows = []
    # The first 38 mm is already closed off by the headlamp housing.
    for x, y, z in rail[rail[:, 0] > -1.96]:
        apron = np.interp(
            x,
            [-1.996, -1.90, -1.84, -1.77, -1.62, -1.5, -1.26, -1.0, -0.944],
            [0.008, 0.045, 0.068, 0.090, 0.093, 0.095, 0.10, 0.080, 0.065],
        )
        profile = [
            (0.0001, -0.00045),
            (0.0003, -0.004),
            (0.0001, -0.007),
            (-0.0006, -0.009),
            (-0.002, -0.010),
            (-0.009, -0.011),
            (-0.013, -0.013),
            (-0.016, -0.017),
            (-0.018, -0.021),
            (-0.021, -0.024),
            (-0.024, -0.025),
            (-apron, -0.034),
            (-apron - 0.007, -0.043),
            (-apron - 0.010, -0.134),
        ]
        # Taper the flange into the lamp carrier at the nose.
        depth = np.interp(
            x, [-1.96, -1.93, -1.87, -1.78, -1.735], [0.12, 0.19, 0.33, 0.47, 1.0]
        )
        rows.append([(x, side * (y + d * depth), z + h * depth) for d, h in profile])
    n = len(rows[0])
    faces = []
    for i in range(len(rows) - 1):
        for j in range(n - 1):
            k = i * n + j
            f = (k, k + n, k + n + 1, k + 1)
            faces.append(f[::-1] if side > 0 else f)
    # Keep the seal in the channel, between the rolled edges rather than
    # on either exterior panel. Its short rounded lip ends at the lens split.
    section = [
        (-0.00013, -0.00032),
        (-0.00015, 0.00045),
        (-0.00046, 0.00095),
        (-0.00085, 0.00118),
        (-0.00135, 0.00118),
        (-0.00165, 0.00085),
        (-0.00182, 0.00030),
        (-0.00182, -0.00145),
        (-0.00082, -0.00240),
        (-0.00012, -0.00240),
    ]
    start = len(faces)
    base = n * len(rows)
    for i, (x, y, z) in enumerate(rail):
        if i == 0:
            x, y, z = 0.80 * rail[0] + 0.20 * rail[1]
        if i == len(rail) - 1:
            x, y, z = 0.80 * rail[-1] + 0.20 * rail[-2]
        # Let the bead follow the steeper roll above the headlamp.
        z += np.interp(
            x,
            [-1.92, -1.857, -1.797, -1.74, -1.61, -1.55],
            [0, 0.00075, 0.0013, 0.001, 0.0005, 0],
        )
        rows.append([(x, side * (y + d), z + h) for d, h in section])
        if i:
            for j in range(len(section)):
                a = base + (i - 1) * len(section) + j
                b = base + (i - 1) * len(section) + (j + 1) % len(section)
                f = (a, a + len(section), b + len(section), b)
                faces.append(f[::-1] if side > 0 else f)
    cap = tuple(range(base, base + len(section)))
    if side > 0:
        cap = cap[::-1]
    faces.extend(
        [cap, tuple(i + (len(rail) - 1) * len(section) for i in reversed(cap))]
    )
    data = ob.data
    data.clear_geometry()
    inv = ob.matrix_world.inverted()
    data.from_pydata([inv @ Vector(p) for row in rows for p in row], [], faces)
    joint = mat("A4 bonnet seal", "#534d48", 0.02, 0.68)
    if joint.name not in data.materials:
        data.materials.append(joint)
    for f in data.polygons[start:]:
        f.material_index = data.materials.find(joint.name)
    data.update()
    data.shade_smooth()


def _remove_old_apron(frame):
    # The FBX has a photo-textured flat engine. Its last few triangles
    # reach out to the rolled edge, closing off the new gutter at the cowl.
    # Remove just that leftover strip under each wing.
    bm = bmesh.new()
    bm.from_mesh(frame.data)
    faces = [
        f
        for f in bm.faces
        if all(
            -1.48 < v.co.x < -1.04
            and 0.65 < abs(v.co.y) < 0.704
            and 0.77 < v.co.z < 0.856
            for v in f.verts
        )
    ]
    bmesh.ops.delete(bm, geom=faces, context="FACES")
    bm.to_mesh(frame.data)
    bm.free()
    frame.data.update()


def _fair_bonnet(scene):
    """Fair the transition from the raised nose to the cowl.

    Residual heights from the two front comparisons, in metres.
    The nose lift runs across the full panel. Tapering the correction toward
    the centre leaves a flat spot ahead of the axle in the side view.
    Carry the same arc through both bonnets, the liner and the rolled wings.
    """
    from scipy.interpolate import CubicSpline

    offset = CubicSpline(
        [
            -1.92,
            -1.89,
            -1.843,
            -1.80,
            -1.74,
            -1.68,
            -1.61,
            -1.54,
            -1.49,
            -1.424,
            -1.375,
            -1.32,
            -1.268,
            -1.22,
        ],
        [
            0.0,
            -0.00025,
            -0.0014,
            -0.00485,
            -0.0079,
            -0.00535,
            0.00085,
            0.00545,
            0.0059,
            0.0036,
            0.0016,
            0.0005,
            0.0,
            0.0,
        ],
        bc_type="clamped",
    )

    def ease(u):
        u = np.clip(u, 0, 1)
        return u * u * (3 - 2 * u)

    bodies = [scene.objects["aud_s4_00_lod0_body_body_"]]
    for key in ("A4Bonnet", "S4Bonnet", "Hood"):
        bodies.extend(
            o for o in scene.objects[key].children_recursive if o.type == "MESH"
        )
    for obj in bodies:
        data = obj.data
        if not data.vertices:
            continue
        world = np.array(obj.matrix_world)
        points = np.empty((len(data.vertices), 3), "f")
        data.vertices.foreach_get("co", points.ravel())
        x, _, z = (points @ world[:3, :3].T + world[:3, 3]).T
        mask = (x > offset.x[0]) & (x < offset.x[-1]) & (z > 0.690)
        if not np.any(mask):
            continue
        weight = ease((z[mask] - 0.690) / 0.069)
        up = np.linalg.inv(world[:3, :3])[:, 2]
        points[mask] += (weight * offset(x[mask]))[:, None] * up
        data.vertices.foreach_set("co", points.ravel())
        data.update()


def fit():
    """Run once after final body-width adjustment and before export."""
    scene = bpy.context.scene
    wing = scene.objects["aud_s4_00_lod0_body_body_"]
    _fair_bonnet(scene)
    _remove_old_apron(scene.objects["aud_s4_00_lod0_body_frame_"])
    for ob in scene.objects:
        if ob.name.startswith("Fender return"):
            side = 1 if (ob.matrix_world @ ob.data.vertices[0].co).y > 0 else -1
            _return(ob, _lip(wing, side), side)
