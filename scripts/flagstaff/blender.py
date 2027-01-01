# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.4", "numpy==1.26.4", "scipy==1.17.1"]
# ///
"""Build the Flagstaff Road master scene, asset library and Cycles previews.

    uv run scripts/flagstaff/blender.py --rocks-only
    uv run scripts/flagstaff/blender.py --frames 1,35,75

In the saved .blend, X points east, Y north and Z up (metres).
By default each frame represents a route station. Use --fps for a timed drive.
"""

import argparse
import json
from math import cos, pi, radians, sin
from pathlib import Path

import bpy
import numpy as np
from blender_land import World
from blender_materials import SETS, material
from blender_plants import vegetation
from blender_roadside import houses, rails, signs, trailheads
from blender_timeline import observations, path_keys, view_directions
from mathutils import Vector, noise

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "public" / "flagstaff"
OUTPUT = ROOT / "build" / "flagstaff"


def collection(name):
    group = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(group)
    return group


def obj(group, name, data):
    item = bpy.data.objects.new(name, data)
    group.objects.link(item)
    return item


def rock(group, index):
    """Erode intersecting joint planes, then decimate and split at harder edges."""
    import bmesh  # bpy registers the bmesh module when imported.
    from blender_bake import bake_stone

    rng = np.random.default_rng(5831 + index)
    base = bmesh.new()
    bmesh.ops.create_icosphere(base, subdivisions=6, radius=1)
    vertices = np.array([v.co[:] for v in base.verts])
    angles = np.arange(9) * 2 * pi / 9 + rng.uniform(-0.26, 0.26, 9)
    # Intersect broad faces with smaller fractures and tilted bedding planes.
    normal = np.column_stack((np.cos(angles), np.sin(angles), rng.uniform(-0.48, 0.48, 9)))
    normal = np.vstack((normal, ((0.15, -0.09, 1), (0.08, 0.2, -1)), rng.normal(size=(13, 3))))
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    widths = rng.uniform(0.79, 1.1, len(normal))
    widths[9:11] = (0.69, 0.77)
    widths[11:] *= 1.10
    facets = vertices @ (normal / widths[:, None]).T
    rounded = np.log(np.exp(facets * 16).sum(axis=1)) / 16
    vertices /= rounded[:, None]
    # Two octaves of soft erosion, interrupted by pronounced stratification.
    pattern = np.array([index * 11, 0.33, -2.1])
    ridges = [7, 4, 9, 5][index]
    for v, xyz in zip(base.verts, vertices):
        coordinate = Vector(xyz + pattern)
        rough = noise.noise(coordinate * 1.7) * 0.103
        rough += noise.noise(coordinate * 5.3) * 0.044
        layer = (xyz[2] + xyz[0] * 0.24 + xyz[1] * 0.15 + 0.51 * rough) * ridges
        wear = 0.046 * abs(cos(layer)) ** 24 + 0.04 * abs(sin(layer * 0.6)) ** 14
        v.co = Vector(xyz) * (1 + rough - wear)
    data = bpy.data.meshes.new(f"Rock{index}")
    base.to_mesh(data)
    base.free()
    item = obj(group, data.name, data)
    bpy.context.view_layer.objects.active = item
    modifier = item.modifiers.new("Retain fracture silhouette", "DECIMATE")
    modifier.ratio = 760 / len(data.polygons)
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    data = item.data
    xyz = np.array([v.co[:] for v in data.vertices])
    xyz -= xyz.min(axis=0)
    xyz /= xyz.max(axis=0)
    xyz -= (0.5, 0.5, 0.31)
    xyz *= (1.0, [0.92, 0.7, 1.10, 0.84][index], [0.83, 1.10, 0.61, 0.92][index])
    data.vertices.foreach_set("co", xyz.astype("f").ravel())
    base = bmesh.new()
    base.from_mesh(data)
    base.normal_update()
    for edge in base.edges:
        edge.smooth = edge.calc_face_angle() < radians(48)
    uv = base.loops.layers.uv.new("Stone")
    for face in base.faces:
        face.smooth = True
        axis = max(range(3), key=lambda k: abs(face.normal[k]))
        for loop in face.loops:
            p = loop.vert.co
            loop[uv].uv = (p[(axis + 1) % 3] + 0.5, p[(axis + 2) % 3] + 0.5)
    base.to_mesh(data)
    base.free()
    data.update()
    bake_stone(data)
    return item


def export_rocks(write_glb=True):
    group = collection("Outcrops")
    library = [rock(group, i) for i in range(4)]
    if not write_glb:
        return group, library
    for item in library:
        item.select_set(True)
    # asset_rocks.py writes the shipped library. Keep this one for `?assets=0`.
    (PUBLIC / "legacy").mkdir(exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(PUBLIC / "legacy/rocks.glb"),
        use_selection=True,
        export_format="GLB",
        export_materials="NONE",
        export_vertex_color="ACTIVE",
        export_texcoords=True,
        export_normals=True,
        export_animations=False,
    )
    bpy.ops.object.select_all(action="DESELECT")
    return group, library


def setup(args):
    scene = bpy.context.scene
    scene.name = "Flagstaff Road · Boulder County"
    scene["CRS"] = "EPSG:32613 relative to E 475000, N 4430000. Z is m NAVD88."
    scene.unit_settings.system = "METRIC"
    scene.render.engine = "CYCLES"
    scene.render.resolution_x = args.width
    scene.render.resolution_y = round(args.width * 9 / 16)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.threads_mode = "FIXED"
    scene.render.threads = args.threads
    scene.cycles.samples = args.samples
    scene.cycles.use_denoising = True
    scene.render.use_persistent_data = True
    scene.cycles.feature_set = "EXPERIMENTAL"
    scene.cycles.dicing_rate = 3
    scene.cycles.offscreen_dicing_scale = 8
    scene.cycles.max_bounces = 4
    scene.cycles.transparent_max_bounces = 48
    scene.cycles.sample_clamp_indirect = 5
    if args.metal:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        for device in prefs.get_devices_for_type("METAL"):
            device.use = device.type == "METAL"
        scene.cycles.device = "GPU"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.world = bpy.data.worlds.new("Front Range daylight")
    scene.world.use_nodes = True
    nodes = scene.world.node_tree
    background = nodes.nodes.get("Background")
    az, alt = radians(args.azimuth), radians(args.altitude)
    vector = Vector((sin(az) * cos(alt), cos(az) * cos(alt), sin(alt)))
    hdr = OUTPUT / "sky.hdr"
    if hdr.exists():
        env = nodes.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(str(hdr))
        env.location = (-400, 300)
        # Keep the cloud detail in the HDR while tinting the dawn horizon.
        coordinate = nodes.nodes.new("ShaderNodeTexCoord")
        coordinate.location = (-1100, -100)
        axis = nodes.nodes.new("ShaderNodeSeparateXYZ")
        axis.location = (-850, -100)
        falloff = nodes.nodes.new("ShaderNodeMapRange")
        falloff.location = (-650, -100)
        falloff.interpolation_type = "SMOOTHSTEP"
        falloff.inputs["From Max"].default_value = 0.45
        falloff.inputs["To Min"].default_value = 0.87
        falloff.inputs["To Max"].default_value = 0.0
        nodes.links.new(coordinate.outputs["Generated"], axis.inputs[0])
        nodes.links.new(axis.outputs["Z"], falloff.inputs[0])
        tint = nodes.nodes.new("ShaderNodeMixRGB")
        tint.location = (-310, 30)
        tint.inputs[2].default_value = (1.14, 0.92, 0.78, 1)
        nodes.links.new(falloff.outputs[0], tint.inputs[0])
        zenith = nodes.nodes.new("ShaderNodeMixRGB")
        zenith.location = (-360, 405)
        zenith.name = "Sky colour"
        zenith.blend_type = "MULTIPLY"
        zenith.inputs[0].default_value = 1
        zenith.inputs[2].default_value = (0.65, 0.84, 1.20, 1)
        nodes.links.new(env.outputs["Color"], zenith.inputs[1])
        nodes.links.new(zenith.outputs[0], tint.inputs[1])
        tint.name = "Horizon"
        # Forward scattering around the low sun. The broad lobe warms
        # reflected highlights as well as the sky. Leave the narrow solar
        # disk to the directional lamp to avoid double-counting irradiance.
        sunDot = nodes.nodes.new("ShaderNodeVectorMath")
        sunDot.operation = "DOT_PRODUCT"
        sunDot.location = (-840, -430)
        nodes.links.new(coordinate.outputs["Generated"], sunDot.inputs[0])
        sunDot.inputs[1].default_value = vector
        cosine = nodes.nodes.new("ShaderNodeMath")
        cosine.operation = "MAXIMUM"
        cosine.location = (-600, -430)
        cosine.inputs[1].default_value = 0
        nodes.links.new(sunDot.outputs["Value"], cosine.inputs[0])
        sky = tint.outputs[0]
        for i, (exponent, intensity) in enumerate([(8, 1.03), (470, 3.5)]):
            lobe = nodes.nodes.new("ShaderNodeMath")
            lobe.location = (-340 + i * 220, -430)
            lobe.operation = "POWER"
            nodes.links.new(cosine.outputs[0], lobe.inputs[0])
            lobe.inputs[1].default_value = exponent
            glow = nodes.nodes.new("ShaderNodeMixRGB")
            glow.location = (-40 + i * 220, 30)
            glow.blend_type = "ADD"
            glow.inputs[2].default_value = (intensity, intensity * 0.55, intensity * 0.28, 1)
            nodes.links.new(lobe.outputs[0], glow.inputs[0])
            nodes.links.new(sky, glow.inputs[1])
            sky = glow.outputs[0]
        background.location = (460, 200)
        nodes.nodes.get("World Output").location = (690, 200)
        nodes.links.new(sky, background.inputs[0])
        background.inputs["Strength"].default_value = 0.70
    else:
        background.inputs[0].default_value = (0.37, 0.51, 0.68, 1)
    sun = obj(scene.collection, "Morning sun", bpy.data.lights.new("Morning", "SUN"))
    sun.data.color = (1.0, 0.64, 0.40)
    sun.data.energy = 3.2
    sun.data.angle = radians(0.79)
    sun.rotation_euler = (-vector).to_track_quat("-Z", "Y").to_euler()
    # Mist pass keeps the sky beyond the horizon intact without marching rays
    # through kilometres of air for each pixel.
    scene.world.mist_settings.start = 48
    scene.world.mist_settings.depth = 2300
    scene.world.mist_settings.falloff = "LINEAR"
    scene.view_layers[0].use_pass_mist = True
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    passes = tree.nodes.new("CompositorNodeRLayers")
    passes.location = (-580, 280)
    haze = tree.nodes.new("CompositorNodeMath")
    haze.location = (-320, 220)
    haze.operation = "MULTIPLY"
    tree.links.new(passes.outputs["Mist"], haze.inputs[0])
    mix = tree.nodes.new("CompositorNodeMixRGB")
    mix.location = (-50, 320)
    # Use the multisampled mist pass rather than single-sample Z to
    # avoid a bright fringe through fine cutout needles against the sky.
    haze.inputs[1].default_value = 0.25
    tree.links.new(haze.outputs[0], mix.inputs[0])
    tree.links.new(passes.outputs["Image"], mix.inputs[1])
    mix.inputs[2].default_value = (0.44, 0.53, 0.63, 1)
    final = tree.nodes.new("CompositorNodeComposite")
    final.location = (250, 300)
    tree.links.new(mix.outputs[0], final.inputs[0])
    return scene


def cameras(scene, world, fps, stations):
    camera = obj(
        scene.collection, f"Flagstaff · {len(stations)} stations", bpy.data.cameras.new("Road view")
    )
    camera.data.sensor_fit = "VERTICAL"
    camera.data.angle = radians(48.98)
    camera.data.clip_start = 0.04
    camera.data.clip_end = 21000
    camera.rotation_mode = "QUATERNION"
    scene.camera = camera
    scene.frame_start = 1
    bpy.data.texts.new("Gaze controls.json").write((OUTPUT / "blender-gaze.json").read_text())
    bpy.data.texts.new("Matched video observations.json").write(json.dumps(stations, indent=2))
    distances = np.array([p["s"] for p in stations])
    seconds = np.array([p["seconds"] for p in stations])
    if fps:
        scene.render.fps = fps
    keyframes, frames, s = path_keys(seconds, distances, world.s, fps)
    scene.frame_end = int(keyframes[-1])
    # Same onset of direct light at Panorama Point as the web scene.
    sun = bpy.data.objects["Morning sun"].data
    sky = scene.world.node_tree.nodes.get("Horizon")
    zenith = scene.world.node_tree.nodes.get("Sky colour")
    for chainage, energy, rgb, air in [
        (1140, 0.83, (1.09, 0.94, 0.76, 1), (0.94, 0.77, 0.62, 1)),
        (2380, 5.18, (1.20, 1.11, 0.98, 1), (0.52, 0.86, 1.22, 1)),
        (10320, 5.18, (1.20, 1.11, 0.98, 1), (0.52, 0.86, 1.22, 1)),
        (11830, 0.84, (1.61, 1.44, 1.13, 1), (0.76, 1.02, 1.23, 1)),
    ]:
        f = float(np.interp(chainage, s, frames))
        sun.energy = energy
        sun.keyframe_insert(data_path="energy", frame=f)
        for node, value in [(sky, rgb), (zenith, air)]:
            if node:
                node.inputs[2].default_value = value
                node.inputs[2].keyframe_insert(data_path="default_value", frame=f)
    for i, (frame, station) in enumerate(zip(keyframes, stations), 1):
        minute, second = divmod(int(station["seconds"]), 60)
        scene.timeline_markers.new(
            f"{i:03d} · {minute}:{second:02d} · {station['landmark']}", frame=int(frame)
        )

    fade = np.clip((197 - s) / 77, 0, 1)
    intro = fade * fade * (3 - 2 * fade)
    lane = 1.52 - intro * 0.51
    tangent = (world.at(s + 1) - world.at(s - 1))[:, :2]
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    xyz = world.at(s)
    xyz[:, 0] += tangent[:, 1] * lane
    xyz[:, 1] -= tangent[:, 0] * lane
    xyz[:, 2] += 1.52 + lane * np.interp(s, world.s, world.bank)
    rotations = []
    direction = view_directions(world, s, np.interp(frames, keyframes, seconds))
    for forward in direction:
        q = Vector(forward).to_track_quat("-Z", "Y")
        if rotations and rotations[-1].dot(q) < 0:
            q.negate()
        rotations.append(q)
    action = bpy.data.actions.new("Drive · sampled at one metre")
    camera.animation_data_create().action = action
    for path, values in [("location", xyz), ("rotation_quaternion", np.array(rotations))]:
        for index, channel in enumerate(values.T):
            curve = action.fcurves.new(path, index=index)
            points = curve.keyframe_points
            points.add(len(frames))
            points.foreach_set("co", np.column_stack((frames, channel)).astype("f").ravel())
            for key in points:
                key.interpolation = "LINEAR"
            # Already sorted. FCurve.update removes points spaced below 0.01
            # frames, which would shift these dense keys through switchbacks.
    camera.animation_data.action_slot = action.slots[0]
    for index, curve in enumerate(action.fcurves[:3]):
        actual = np.array([curve.evaluate(frame) for frame in keyframes])
        expected = np.interp(keyframes, frames, xyz[:, index])
        if np.max(abs(actual - expected)) > 0.005:
            raise RuntimeError("Camera interpolation shifted a reference frame")
    scene.frame_set(1)
    if (camera.location - Vector(xyz[0])).length > 0.01:
        raise RuntimeError("Camera action failed to bind")
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                area.spaces.active.clip_end = camera.data.clip_end
                area.spaces.active.region_3d.view_perspective = "CAMERA"


def build(args, rocks):
    scene = setup(args)
    world = World()
    materials = {key: material(key, args.wetness) for key in SETS}
    scene.collection.children.unlink(rocks[0])
    for item in rocks[1]:
        item.data.materials.append(materials["rock"])
    land = collection("Flagstaff · land and pavement")
    fixtures = collection("Guardrails and signs")
    rails(world, fixtures, materials)
    signs(world, fixtures)
    houses(fixtures, materials)
    world.road(land, materials)
    trailheads(world, fixtures, materials)
    world.terrain(land, materials)
    if not args.land_only:
        vegetation(world, collection("Road corridor"), materials["bark"], rocks[0])
    stations = observations(args.observations)
    cameras(scene, world, args.fps, stations)
    output = args.render_dir or OUTPUT / "cycles"
    output.mkdir(parents=True, exist_ok=True)
    (output / "stations.json").write_text(json.dumps(stations, indent=2))
    bpy.context.preferences.filepaths.save_version = 0
    if not args.draft:
        bpy.ops.file.pack_all()
        bpy.ops.wm.save_as_mainfile(filepath=str(OUTPUT / "Flagstaff.blend"), compress=True)
    for number in args.frames.split(",") if args.frames else []:
        frame = int(number)
        if not scene.frame_start <= frame <= scene.frame_end:
            raise ValueError(f"Frame {frame} outside 1–{scene.frame_end}")
        scene.frame_set(frame)
        prefix = "frame" if args.fps else "station"
        scene.render.filepath = str(output / f"{prefix}-{frame:03d}.png")
        bpy.ops.render.render(write_still=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rocks-only", action="store_true")
    parser.add_argument("--frames", default="", help="Comma-separated Blender frame numbers")
    parser.add_argument("--fps", type=int, help="Expand the station timeline to source timing")
    parser.add_argument("--samples", type=int, default=16)
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument(
        "--observations", type=Path, help="Override the second set of matched locations"
    )
    parser.add_argument("--render-dir", type=Path, help="Alternative preview output directory")
    parser.add_argument("--metal", action="store_true")
    parser.add_argument("--land-only", action="store_true")
    parser.add_argument("--draft", action="store_true", help="Skip saving the packed master")
    parser.add_argument("--wetness", type=float, default=0.0)
    parser.add_argument("--azimuth", type=float, default=100)
    parser.add_argument("--altitude", type=float, default=5)
    args = parser.parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    PUBLIC.mkdir(exist_ok=True, parents=True)
    OUTPUT.mkdir(exist_ok=True, parents=True)
    rocks = export_rocks(args.rocks_only or not args.draft)
    if args.rocks_only:
        return
    build(args, rocks)


if __name__ == "__main__":
    main()
