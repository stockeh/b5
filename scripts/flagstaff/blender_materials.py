"""Editable Cycles materials from the original Poly Haven 4K sets or web exports."""

from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "public" / "flagstaff"
RAW = ROOT / "build" / "flagstaff" / "materials"
# Source basename, tile width (m), albedo multiplier, displacement depth (m).
SETS = {
    "asphalt": ("asphalt_01", 2.08, (0.67, 0.74, 0.79), 0.006),
    "rock": ("tiger_rock", 2.55, (0.85, 1.15, 1.40), 0.028),
    "ground": ("grass_ground", 2.51, (1.00, 1.00, 1.00), 0.033),
    "gravel": ("gravel_ground_01", 3.00, (0.98, 0.97, 0.93), 0.021),
    "rust": ("rust_coarse_01", 2.20, (0.84, 0.98, 1.1), 0.008),
    "timber": ("wood_planks_grey", 1.50, (2.15, 1.67, 1.23), 0.006),
    "bark": ("pine_bark", 2.00, (0.72, 0.89, 0.97), 0.030),
}


class Graph:
    def __init__(self, name):
        self.mat = bpy.data.materials.new(name)
        self.mat.use_nodes = True
        self.tree = self.mat.node_tree
        self.tree.nodes.clear()

    def node(self, kind, inputs=None, **options):
        node = self.tree.nodes.new("ShaderNode" + kind)
        for key, value in options.items():
            setattr(node, key, value)
        for socket, value in (inputs or {}).items():
            if isinstance(value, bpy.types.NodeSocket):
                self.tree.links.new(value, node.inputs[socket])
            else:
                node.inputs[socket].default_value = value
        return node.outputs

    def op(self, operation, a, b, *, clamp=False):
        return self.node("Math", {0: a, 1: b}, operation=operation, use_clamp=clamp)[0]

    def mix(self, weight, a, b, mode="MIX"):
        return self.node("MixRGB", {0: weight, 1: a, 2: b}, blend_type=mode)[0]

    def image(self, path, uv, srgb=False):
        img = bpy.data.images.load(str(path), check_existing=True)
        img.colorspace_settings.name = "sRGB" if srgb else "Non-Color"
        return self.node("TexImage", {"Vector": uv}, image=img, label=path.stem)

    def finish(self, shader, displacement=None):
        pins = {"Surface": shader}
        if displacement is not None:
            pins["Displacement"] = displacement
        self.node("OutputMaterial", pins)
        # Position the editable graph by its dependency depth, avoiding overlaps.
        layers = {}
        for n in reversed(list(self.tree.nodes)):
            downstream = [layers[link.to_node] for port in n.outputs for link in port.links]
            layers[n] = 1 + max(downstream, default=-1)
        y = {}
        for node, layer in layers.items():
            node.location = (440 - layer * 290, y.get(layer, 0))
            y[layer] = node.location.y - {
                "TEX_IMAGE": 375,
                "TEX_NOISE": 410,
                "BSDF_PRINCIPLED": 600,
            }.get(node.type, 265)
        return self.mat


def road_surface(g, color, roughness, height, wetness):
    lane = g.node("Attribute", attribute_name="Across road (m)")["Fac"]
    absolute = g.op("ABSOLUTE", lane, 0)
    center = g.op("ABSOLUTE", g.op("SUBTRACT", absolute, 0.0889), 0)
    edge = g.op("ABSOLUTE", g.op("SUBTRACT", absolute, 3.22), 0)
    # Chips, gravel and wear reveal asphalt within the painted strips.
    pigment = g.op("MULTIPLY", g.op("SUBTRACT", height, 0.435), 10.4, clamp=True)
    pores = g.node(
        "TexNoise", {"Vector": g.node("NewGeometry")["Position"], "Scale": 63, "Detail": 2.1}
    )[0]
    pits = g.op("MULTIPLY", g.op("SUBTRACT", 0.435, pores), 6.4, clamp=True)
    color = g.mix(pits, color, (0.37, 0.38, 0.40, 1), "MULTIPLY")
    uv = g.node("TexCoord")["UV"]
    # Oxidation in the fine aggregate and filled transverse cracks in a
    # handful of expansion zones. Their edges meander with the aggregate.
    aggregate = g.node("TexNoise", {"Vector": uv, "Scale": 23, "Detail": 3.2, "Roughness": 0.72})[0]
    mineral = g.op("MULTIPLY", g.op("SUBTRACT", aggregate, 0.24), 1.94, clamp=True)
    color = g.mix(
        0.64, color, g.mix(mineral, (0.26, 0.26, 0.29, 1), (1.70, 1.62, 1.51, 1)), "MULTIPLY"
    )
    warp = g.node("TexNoise", {"Vector": uv, "Scale": 0.98, "Detail": 5.8})[0]
    station = g.node("SeparateXYZ", {0: uv})[1]
    crack = g.op("ADD", station, g.op("MULTIPLY", warp, 0.32))
    turbulence = g.node("TexNoise", {"Vector": uv, "Scale": 0.11, "Detail": 2})[0]
    crack = g.op("ADD", crack, g.op("MULTIPLY", turbulence, 1.49))
    crack = g.op("ABSOLUTE", g.op("SUBTRACT", g.op("FLOORED_MODULO", crack, 8.7), 4.35), 0)
    filled = g.op("LESS_THAN", crack, g.op("MULTIPLY", aggregate, 0.034))
    seal = g.op("MULTIPLY", g.op("SUBTRACT", turbulence, 0.35), 4, clamp=True)
    seam = g.op("MULTIPLY", filled, seal)
    color = g.mix(seam, color, (0.29, 0.29, 0.29, 1), "MULTIPLY")
    roughness = g.op("SUBTRACT", roughness, g.op("MULTIPLY", seam, 0.29))
    pigment = g.op("MULTIPLY", pigment, g.op("SUBTRACT", 1, g.op("MULTIPLY", pits, 0.63)))
    # Continental crossing bars between the paired pedestrian boards.
    cross = g.op("ADD", station, g.op("MULTIPLY", lane, 0.11))
    nearest = 2.0
    for location in [1110, 1707, 1939.6, 2309, 2657, 3632, 4234]:
        delta = g.op("ABSOLUTE", g.op("SUBTRACT", cross, location), 0)
        nearest = g.op("MINIMUM", nearest, delta)
    # Match the web road's four-inch stripes and three-inch gap. Only
    # the yellow pair breaks at the crossings, Gregory Lane and 19:02.
    half_width = g.op("ADD", 0.0478, g.op("MULTIPLY", height, 0.006))
    yellow = g.op("MULTIPLY", g.op("LESS_THAN", center, half_width), g.op("GREATER_THAN", nearest, 1.15))
    for location, extent in [(321.5, 5.5), (11709, 1)]:
        delta = g.op("ABSOLUTE", g.op("SUBTRACT", station, location), 0)
        yellow = g.op("MULTIPLY", yellow, g.op("GREATER_THAN", delta, extent))
    white = g.op("LESS_THAN", edge, half_width)
    color = g.mix(g.op("MULTIPLY", yellow, pigment), color, (0.51, 0.265, 0.041, 1))
    color = g.mix(g.op("MULTIPLY", white, pigment), color, (0.56, 0.56, 0.52, 1))
    offset = g.op("SUBTRACT", g.op("FLOORED_MODULO", g.op("ADD", lane, 0.71), 1.42), 0.71)
    bar = g.op("LESS_THAN", g.op("ABSOLUTE", offset, 0), 0.262)
    bars = g.op("MULTIPLY", bar, g.op("LESS_THAN", nearest, 0.915))
    color = g.mix(g.op("MULTIPLY", bars, pigment), color, (0.69, 0.66, 0.591, 1))
    track = g.op("ABSOLUTE", g.op("SUBTRACT", absolute, 1.65), 0)
    wear = g.op("SUBTRACT", track, 0.74)
    wear = g.op("POWER", wear, 2)
    polished = g.op("SUBTRACT", 1, g.op("MULTIPLY", 5, wear), clamp=True)
    color = g.mix(polished, color, (0.82, 0.82, 0.82, 1), "MULTIPLY")
    roughness = g.op("SUBTRACT", roughness, g.op("MULTIPLY", polished, 0.08))
    # Drift a little of the shoulder dust over the broken pavement edge.
    threshold = g.op("SUBTRACT", 3.64, g.op("MULTIPLY", aggregate, 0.37))
    border = g.op("MULTIPLY", g.op("SUBTRACT", absolute, threshold), 9, clamp=True)
    gravel = RAW / "gravel_ground_01_diff_4k.jpg"
    if not gravel.exists():
        gravel = PUBLIC / "materials/gravel-color.webp"
    uv3 = g.node("VectorMath", {0: uv, "Scale": 1 / 3}, operation="SCALE")[0]
    margin = g.mix(1, g.image(gravel, uv3, True)[0], (0.29, 0.235, 0.26, 1), "MULTIPLY")
    color = g.mix(border, color, margin)
    # Remnant snow streaks in the two upper shaded stretches of the drive.
    zone = g.node("Attribute", attribute_name="High road frost")["Fac"]
    grain = g.node(
        "VectorMath", {0: g.node("TexCoord")["UV"], 1: (5, 0.27, 1)}, operation="MULTIPLY"
    )[0]
    patches = g.node("TexNoise", {"Vector": grain, "Scale": 1.4, "Detail": 4.6})[0]
    between = g.op("SUBTRACT", 1, g.op("MULTIPLY", 2.5, track), clamp=True)
    flanks = g.op("MULTIPLY", g.op("SUBTRACT", absolute, 3.07), 2, clamp=True)
    traces = g.op("ADD", patches, g.op("MULTIPLY", g.op("MAXIMUM", between, flanks), 0.34))
    snow = g.op("MULTIPLY", g.op("SUBTRACT", traces, 0.73), 4.1, clamp=True)
    color = g.mix(g.op("MULTIPLY", zone, snow), color, (0.47, 0.48, 0.49, 1))
    # Water film sits above the aggregate. Tune its coverage from one value.
    rain = g.node("Value", label="Wetness 0–1")[0]
    rain.default_value = wetness
    depressions = g.op("SUBTRACT", 1.3, height)
    coat = g.op("MULTIPLY", rain, depressions, clamp=True)
    color = g.mix(coat, color, (0.50, 0.54, 0.58, 1), "MULTIPLY")
    return {
        "Base Color": color,
        "Roughness": roughness,
        "Coat Weight": coat,
        "Coat IOR": 1.333,
        "Coat Roughness": 0.11,
    }


def material(key, wetness=0):
    g = Graph(key.title())
    name, size, tint, relief = SETS[key]
    # All geometry uses UVs expressed in metres. The source maps contain
    # separate height JPEGs. The browser equivalents pack height in B.
    uv = g.node("TexCoord")["UV"]
    uv = g.node("VectorMath", {0: uv, "Scale": 1 / size}, operation="SCALE")[0]
    use_raw = all(
        (RAW / f"{name}_{suffix}_4k.jpg").is_file() for suffix in ["diff", "arm", "nor_gl", "disp"]
    )

    def texture(raw, web, srgb=False):
        path = (
            RAW / f"{name}_{raw}_4k.jpg" if use_raw else PUBLIC / "materials" / f"{key}-{web}.webp"
        )
        return g.image(path, uv, srgb)[0]

    if key == "gravel" and use_raw:
        tint = (0.46, 0.38, 0.43)
    color = texture("diff", "color", True)
    color = g.mix(1, color, (*tint, 1), "MULTIPLY")
    normal = texture("nor_gl", "normal", use_raw and key == "gravel")
    channels = g.node("SeparateColor", {0: texture("arm", "arm")})
    height = texture("disp", None) if use_raw else channels[2]
    color = g.mix(0.40, color, channels[0], "MULTIPLY")
    variation = g.node(
        "TexNoise",
        {
            "Vector": g.node("NewGeometry")["Position"],
            "Scale": 0.19,
            "Detail": 4.5,
            "Roughness": 0.67,
        },
    )[0]
    palette = g.mix(variation, (0.49, 0.46, 0.43, 1), (1.55, 1.59, 1.58, 1))
    color = g.mix(0.85, color, palette, "MULTIPLY")
    if key == "timber":
        # The measured posts retain the web modeller's per-vertex stain.
        paint = g.node("Attribute", attribute_name="Paint")["Color"]
        color = g.mix(0.58, color, paint, "MULTIPLY")
    if key == "rock":
        exposed = g.node("SeparateXYZ", {0: g.node("NewGeometry")["Normal"]})[2]
        wet = g.op("MULTIPLY", g.op("SUBTRACT", 0.63, exposed), 0.65, clamp=True)
        color = g.mix(wet, color, (0.51, 0.48, 0.47, 1), "MULTIPLY")
        elevation = g.node("SeparateXYZ", {0: g.node("NewGeometry")["Position"]})[2]
        high = g.op("DIVIDE", g.op("SUBTRACT", elevation, 2110), 210, clamp=True)
        snow = g.op("MULTIPLY", g.op("SUBTRACT", exposed, 0.68), 4.1, clamp=True)
        deposits = g.op("MULTIPLY", g.op("SUBTRACT", variation, 0.46), 6.3, clamp=True)
        color = g.mix(
            g.op("MULTIPLY", high, g.op("MULTIPLY", snow, deposits)), color, (0.62, 0.68, 0.77, 1)
        )
    if key == "ground":
        color, height = landcover(g, color, height, variation)
    if key in ("ground", "bark", "gravel", "rock"):
        # Multi-scale fine occlusion in the cracks where cut, stone,
        # roots and the shoulder meet. Keep the tint out of direct highlights.
        ao = g.node("AmbientOcclusion", {"Distance": 1.24 if key == "ground" else 0.54}, samples=3)[
            "AO"
        ]
        color = g.mix(0.77, color, ao, "MULTIPLY")
        if key == "bark":
            offset = g.node("ObjectInfo")["Random"]
            tint = g.mix(offset, (0.48, 0.51, 0.56, 1), (1.44, 1.18, 0.95, 1))
            color = g.mix(0.82, color, tint, "MULTIPLY")
    inputs = (
        road_surface(g, color, channels[1], height, wetness)
        if key == "asphalt"
        else {"Base Color": color, "Roughness": channels[1]}
    )
    if key == "gravel":
        lane = g.op("ABSOLUTE", g.node("Attribute", attribute_name="Across road (m)")["Fac"], 0)
        rim = g.op("MULTIPLY", g.op("SUBTRACT", lane, 3.5), 2.3, clamp=True)
        color = g.mix(0.51, color, (0.11, 0.078, 0.064, 1), "MULTIPLY")
        inputs["Base Color"] = g.mix(rim, inputs["Base Color"], color)
    if key == "rust":
        inputs["Metallic"] = 0.36
    inputs["Normal"] = g.node("NormalMap", {"Color": normal, "Strength": 0.93})[0]
    if key == "ground":
        inputs["Normal"] = g.node(
            "Bump",
            {"Height": height, "Distance": 0.106, "Strength": 0.81, "Normal": inputs["Normal"]},
        )[0]
    shader = g.node("BsdfPrincipled", inputs)[0]
    displacement = g.node("Displacement", {"Height": height, "Scale": relief})[0]
    if key in ("asphalt", "gravel"):
        g.mat.displacement_method = "BOTH"
    return g.finish(shader, displacement)


def leaves():
    g = Graph("Ponderosa sprays")
    image = g.image(PUBLIC / "forest/bough.webp", g.node("TexCoord")["UV"], True)
    # Blend a little transmitted light into each cluster of needles.
    varied = g.mix(g.node("ObjectInfo")["Random"], (0.47, 0.64, 0.76, 1), (0.89, 0.84, 0.78, 1))
    needles = g.mix(1, image[0], varied, "MULTIPLY")
    v = g.node("SeparateXYZ", {0: g.node("TexCoord")["UV"]})[1]
    tip = g.mix(v, (0.69, 0.76, 0.79, 1), (1.68, 1.67, 1.46, 1))
    needles = g.mix(1, needles, tip, "MULTIPLY")
    diffuse = g.node("BsdfDiffuse", {"Color": needles})[0]
    through = g.node("BsdfTranslucent", {"Color": needles})[0]
    leaf = g.node("MixShader", {0: 0.29, 1: diffuse, 2: through})[0]
    transparent = g.node("BsdfTransparent")[0]
    alpha = g.op("MULTIPLY", g.op("SUBTRACT", image[1], 0.12), 3.25, clamp=True)
    return g.finish(g.node("MixShader", {0: alpha, 1: transparent, 2: leaf})[0])


def aspen_material():
    g = Graph("Quaking aspen · white bark")
    uv = g.node("TexCoord")["UV"]
    field = g.node("VectorMath", {0: uv, 1: (2, 9, 1)}, operation="MULTIPLY")[0]
    pores = g.node("TexNoise", {"Vector": field, "Scale": 1.1, "Roughness": 0.6, "Detail": 4})[0]
    scars = g.op("MULTIPLY", g.op("SUBTRACT", pores, 0.56), 10, clamp=True)
    tone = g.mix(pores, (0.20, 0.19, 0.15, 1), (0.78, 0.77, 0.69, 1))
    color = g.mix(scars, tone, (0.049, 0.039, 0.031, 1))
    normal = g.node("Bump", {"Height": pores, "Distance": 0.012, "Strength": 0.55})[0]
    return g.finish(
        g.node("BsdfPrincipled", {"Base Color": color, "Roughness": 0.82, "Normal": normal})[0]
    )


def landcover(g, soil, height, variation):
    """Near-field scans, local orthoimagery and wind-sheltered snow on north aspects."""
    geometry = g.node("NewGeometry")
    position = geometry["Position"]
    normal = g.node("SeparateXYZ", {0: geometry["Normal"]})
    # Triplanar stone avoids hard UV seams in the cut faces.
    rock_uv = g.node("VectorMath", {0: position, "Scale": 1 / SETS["rock"][1]}, operation="SCALE")[
        0
    ]
    rock_path = RAW / "tiger_rock_diff_4k.jpg"
    if not rock_path.exists():
        rock_path = PUBLIC / "materials/rock-color.webp"
    stone = g.image(rock_path, rock_uv, True)[0]
    stone.node.projection = "BOX"
    stone.node.projection_blend = 0.46
    stone = g.mix(1, stone, (0.83, 1.09, 1.29, 1), "MULTIPLY")
    steep = g.op("SUBTRACT", 0.69, normal["Z"])
    layer = g.op("ADD", steep, g.op("MULTIPLY", variation, 0.31))
    # Broken rock projected along the dominant surface normal. The scan
    # supplies lichen, fractures and the relief across the exposed face.
    large = g.node(
        "TexNoise", {"Vector": position, "Scale": 1.56, "Detail": 6.5, "Roughness": 0.68}
    )[0]
    grit = g.node("TexNoise", {"Vector": position, "Scale": 8.7, "Detail": 3.5, "Roughness": 0.68})[
        0
    ]
    layer = g.op("ADD", layer, g.op("MULTIPLY", g.op("SUBTRACT", large, 0.49), 0.57))
    mask = g.op("MULTIPLY", layer, 7, clamp=True)
    rock_height_path = RAW / "tiger_rock_disp_4k.jpg"
    if rock_height_path.exists():
        rock_height = g.image(rock_height_path, rock_uv)[0]
        rock_height.node.projection = "BOX"
        rock_height.node.projection_blend = 0.46
    else:
        pack = g.image(PUBLIC / "materials/rock-arm.webp", rock_uv)[0]
        pack.node.projection = "BOX"
        pack.node.projection_blend = 0.46
        rock_height = g.node("SeparateColor", {0: pack})[2]
    height = g.mix(mask, height, rock_height)
    height = g.mix(0.38, height, large)
    stone = g.mix(
        0.74, stone, g.mix(rock_height, (0.25, 0.19, 0.16, 1), (1.36, 1.28, 1.27, 1)), "MULTIPLY"
    )
    soil = g.mix(0.90, soil, g.mix(grit, (0.23, 0.20, 0.17, 1), (1.43, 1.32, 1.20, 1)), "MULTIPLY")
    color = g.mix(mask, soil, stone)
    flecks = g.op("MULTIPLY", g.op("SUBTRACT", large, 0.34), 3.31, clamp=True)
    color = g.mix(
        0.89, color, g.mix(flecks, (0.32, 0.27, 0.26, 1), (1.30, 1.29, 1.24, 1)), "MULTIPLY"
    )

    def ortho(tile, west, south, width, height):
        local = g.node("VectorMath", {0: position, 1: (west, south, 0)}, operation="SUBTRACT")[0]
        uv = g.node("VectorMath", {0: local, 1: (width, height, 1)}, operation="DIVIDE")[0]
        image = g.image(PUBLIC / f"terrain-{tile}.jpg", uv, True)
        image[0].node.extension = "CLIP"
        return image[0], image[1]

    far, _ = ortho("far", -16384, -18432, 32768, 32768)
    west, west_mask = ortho("west", -6144, -8192, 6144, 6656)
    local, near_mask = ortho("near", -1664, -2944, 2944, 2048)
    aerial = g.mix(near_mask, g.mix(west_mask, far, west), local)
    distance = g.node("CameraData")["View Distance"]
    far_mix = g.op("MULTIPLY", distance, 0.0028, clamp=True)
    gain = g.op("ADD", 0.09, g.op("MULTIPLY", far_mix, 0.44))
    color = g.mix(gain, color, aerial)
    color = g.mix(1, color, (0.83, 0.72, 0.62, 1), "MULTIPLY")

    # Match the browser's empirical March snow mask. Blender +Y points north.
    flakes = g.node("TexNoise", {"Vector": position, "Scale": 0.77, "Detail": 5.1})[0]
    drift = g.node("Attribute", attribute_name="Snow retention")["Fac"]
    snowline = g.op("ADD", g.op("SUBTRACT", drift, variation), g.op("SUBTRACT", 0.39, flakes))
    ledges = g.op("MULTIPLY", g.op("SUBTRACT", normal["Z"], 0.58), 3, clamp=True)
    snow = g.op("MULTIPLY", g.op("MULTIPLY", snowline, 5, clamp=True), ledges)
    snow = g.op("MULTIPLY", snow, g.op("SUBTRACT", 1, g.op("MULTIPLY", far_mix, 0.84)))
    frost = g.node("Attribute", attribute_name="Pasture frost")["Fac"]
    tread = g.node("Attribute", attribute_name="Pasture trail")["Fac"]
    floes = g.op("MULTIPLY", g.op("SUBTRACT", grit, 0.27), 2.08, clamp=True)
    cooled = g.mix(floes, (0.035, 0.023, 0.014, 1), (0.34, 0.255, 0.196, 1))
    cooled = g.mix(flecks, cooled, g.mix(1, cooled, (1.39, 1.30, 1.25, 1), "MULTIPLY"))
    color = g.mix(g.op("MULTIPLY", frost, 0.54), color, cooled)
    color = g.mix(snow, color, (0.68, 0.72, 0.77, 1))
    trail = g.mix(large, (0.010, 0.004, 0.003, 1), (0.084, 0.043, 0.023, 1))
    color = g.mix(tread, color, trail)
    return color, height


def grass():
    g = Graph("Winter grass")
    uv = g.node("TexCoord")["UV"]
    blade = g.image(PUBLIC / "materials/straw-color.webp", uv, True)[0]
    base = g.node("SeparateXYZ", {0: uv})["Y"]
    tint = g.mix(base, (0.24, 0.21, 0.18, 1), (1.1, 1.0, 0.94, 1))
    color = g.mix(1, blade, tint, "MULTIPLY")
    position = g.node("NewGeometry")["Position"]
    south = g.node("SeparateXYZ", {0: position})[1]
    frost = g.op("DIVIDE", g.op("SUBTRACT", -6260, south), 650, clamp=True)
    tuft = g.mix(g.node("ObjectInfo")["Random"], (0.46, 0.41, 0.31, 1), (1.28, 1.28, 1.25, 1))
    color = g.mix(0.83, color, tuft, "MULTIPLY")
    rime = g.mix(base, (0.028, 0.024, 0.019, 1), (0.52, 0.49, 0.42, 1))
    color = g.mix(g.op("MULTIPLY", frost, 0.71), color, rime)
    diffuse = g.node("BsdfDiffuse", {"Color": color})[0]
    transmission = g.node("BsdfTranslucent", {"Color": color})[0]
    return g.finish(g.node("MixShader", {0: 0.31, 1: diffuse, 2: transmission})[0])
