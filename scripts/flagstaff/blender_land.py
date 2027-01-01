"""Triangulate the actual DEM with finer spacing around the Flagstaff alignment."""

import json
from pathlib import Path

import bpy
import numpy as np
from elevation_codec import read_grid
from scipy.ndimage import map_coordinates
from scipy.spatial import Delaunay, cKDTree

PUBLIC = Path(__file__).resolve().parents[2] / "public" / "flagstaff"


def mesh(group, name, vertices, faces, uv, materials, slots=None):
    """Fill a smooth, triangulated mesh without per-face Python API calls."""
    faces = np.asarray(faces, dtype="i")
    vertices = np.asarray(vertices, dtype="f")
    data = bpy.data.meshes.new(name)
    data.vertices.add(len(vertices))
    data.vertices.foreach_set("co", vertices.ravel())
    data.loops.add(faces.size)
    data.loops.foreach_set("vertex_index", faces.ravel())
    data.polygons.add(len(faces))
    data.polygons.foreach_set("loop_start", np.arange(0, faces.size, 3, dtype="i"))
    data.polygons.foreach_set("use_smooth", np.ones(len(faces), dtype=bool))
    for material in materials:
        data.materials.append(material)
    if slots is not None:
        data.polygons.foreach_set("material_index", np.asarray(slots, dtype="i"))
    data.update(calc_edges=True)
    if uv is not None:
        uv = np.asarray(uv, dtype="f")
        data.uv_layers.new(name="Metres").data.foreach_set(
            "uv", (uv[faces] if uv.ndim == 2 else uv).ravel()
        )
    item = bpy.data.objects.new(name, data)
    group.objects.link(item)
    return item


def normalize(a):
    return a / np.linalg.norm(a, axis=-1, keepdims=True)


def right(tangent):
    return np.column_stack((tangent[:, 1], -tangent[:, 0]))


def runs(xyz):
    return np.r_[0, np.cumsum(np.linalg.norm(np.diff(xyz, axis=0), axis=1))]


class World:
    def __init__(self):
        meta = json.loads((PUBLIC / "elevation.json").read_text())
        self.grids = [(config, read_grid(config)) for config in meta["grids"]]
        route = np.array(json.loads((PUBLIC / "route.json").read_text()))
        self.xyz = route[:, [0, 2, 1]] * (1, -1, 1)
        self.s = runs(self.xyz)
        self.axis = normalize(np.gradient(self.xyz[:, :2], axis=0))
        self.across = right(self.axis)
        self.tree = cKDTree(self.xyz[:, :2])
        # Survey the same 4 m baseline and 9-sample filter as road-bank.ts.
        right_height = self.dem(self.xyz[:, :2] + self.across * 2)
        left_height = self.dem(self.xyz[:, :2] - self.across * 2)
        crossfall = np.clip((right_height - left_height) / 4, -0.085, 0.085)
        kernel = np.array([1, 2, 3, 4, 5, 4, 3, 2, 1]) / 25
        self.bank = np.convolve(np.pad(crossfall, 4, mode="edge"), kernel, mode="valid")

    def at(self, s):
        return np.stack([np.interp(s, self.s, col) for col in self.xyz.T], axis=-1)

    def dem(self, xy):
        elevation = np.full(len(xy), np.nan)
        for meta, grid in self.grids:
            row = (-xy[:, 1] - meta["z"]) / meta["step"]
            col = (xy[:, 0] - meta["x"]) / meta["step"]
            available = (
                np.isnan(elevation)
                & (row >= 0)
                & (row <= meta["height"] - 1)
                & (col >= 0)
                & (col <= meta["width"] - 1)
            )
            if available.any():
                values = map_coordinates(
                    grid, (row[available], col[available]), order=1, output="f"
                )
                elevation[available] = values * meta["scale"] + meta["offset"]
        return elevation

    def ground(self, xy):
        # Project each point onto a local tangent. Cut below the cambered
        # pavement and taper the graded shoulder into the original terrain.
        dem = self.dem(xy)
        distance, closest = self.tree.query(xy, distance_upper_bound=8, workers=4)
        near = np.isfinite(distance)
        i = closest[near]
        delta = xy[near] - self.xyz[i, :2]
        projection = np.sum(delta * self.axis[i], axis=1)
        lateral = np.sum(delta * self.across[i], axis=1)
        d = np.abs(lateral)
        level = np.interp(self.s[i] + projection, self.s, self.xyz[:, 2])
        level += self.bank[i] * lateral
        blend = np.clip((d - 4.4) / 1.6, 0, 1)
        blend = blend * blend * (3 - 2 * blend)
        dem[near] = (level - 0.18) * (1 - blend) + dem[near] * blend
        return dem

    @staticmethod
    def pasture(xy):
        """Frost, worn path and March drifts estimated from the final view."""
        x, z = xy[:, 0], -xy[:, 1]

        def ramp(t):
            u = np.clip(t, 0, 1)
            return u * u * (3 - 2 * u)

        u = -3832.13 - x
        path = 7330 + 0.95 * ramp(u / 3) + u * 0.10
        tread = ramp((0.28 - abs(z - path)) / 0.12) * ramp((u + 1.1) / 0.7) * ramp((7 - u) / 2)
        frost = ramp((z - 6030) / 670)
        deposits = np.zeros_like(x)
        for a, b, w, h in [
            (-3827.5, 7335.5, 3.7, 2.26),
            (-3829.4, 7332.1, 1.10, 0.73),
            (-3824.5, 7342, 4.1, 6.2),
            (-3828, 7344, 3.2, 8.7),
            (-3833.4, 7341, 3.8, 1.8),
            (-3848, 7360, 8, 3),
            (-3858, 7363, 3, 4),
            (-3820, 7359, 5, 4),
            (223, 2256, 22, 4),
            (197, 2269, 21, 3),
            (266, 2251, 13, 4),
        ]:
            d = np.hypot((x - a) / w, (z - b) / h)
            deposits = np.maximum(deposits, ramp((1.21 - d) / 0.63))
        return frost, tread, deposits

    def snow_cover(self, xyz):
        # Match terrain-grade.ts on a ten metre baseline. A small triangle's
        # normal should not decide whether an entire bank holds snow.
        xy = xyz[:, :2]
        rise = self.dem(xy - [0, 5]) - self.dem(xy + [0, 5])
        east = self.dem(xy - [5, 0]) - self.dem(xy + [5, 0])
        exposure = np.nan_to_num((rise - 0.33 * east) / np.sqrt(100 + rise * rise + east * east))
        altitude = np.clip((xyz[:, 2] - 1730) / 520, 0, 1)
        z = -xy[:, 1]
        crest = np.clip((z - 3260) / 360, 0, 1) * altitude
        descent = np.clip((z - 5140) / 320, 0, 1)
        pasture = np.clip((z - 6030) / 980, 0, 1)
        lower = 0.095 + 0.47 * altitude + exposure * 1.34 - np.maximum(0, 1 - altitude * 7) * 0.14
        upper = lower + crest * (0.72 + 0.91 * exposure - lower)
        return np.clip(
            upper + descent * (0.385 - 0.09 * pasture + 0.64 * exposure - upper), 0, 0.93
        )

    def through(self, xy):
        """Carry road paint past the Walker turn on the county alignment."""
        distance, index = self.through_tree.query(xy, distance_upper_bound=65)
        use = np.isfinite(distance)
        result = np.full(len(xy), 8.0)
        i = index[use]
        delta = xy[use] - self.through_tree.data[i]
        lateral = np.sum(delta * self.through_normal[i], axis=1)
        # Endcaps have no extension along the tangent.
        end = (i == 0) | (i == len(self.through_normal) - 1)
        result[use] = np.where(end, np.copysign(distance[use], lateral), lateral)
        return result

    def road(self, group, materials):
        self.paths = json.loads(
            (PUBLIC.parents[1] / "build/flagstaff/blender-junctions.json").read_text()
        )
        line = np.array(self.paths["through"]) * [1, -1]
        self.through_tree = cKDTree(line)
        self.through_normal = right(normalize(np.gradient(line, axis=0)))
        section = np.array(
            [-4.65, -4.10, -3.55, -2.6, -1.6, -0.65, 0, 0.65, 1.6, 2.6, 3.55, 4.10, 4.65]
        )
        m = len(section)
        xy = self.xyz[:, None, :2] + self.across[:, None, :] * section[None, :, None]
        heights = self.xyz[:, 2, None] - 0.018 * abs(section)
        heights += self.bank[:, None] * section
        heights[:, [1, -2]] -= 0.037
        heights[:, [0, -1]] = self.ground(xy[:, [0, -1]].reshape(-1, 2)).reshape(-1, 2) - 0.19
        vertices = np.column_stack((xy.reshape(-1, 2), heights.ravel()))
        lane = np.tile(section, len(xy))
        uv = np.column_stack((lane, np.repeat(self.s, m)))
        i = np.arange(len(xy) * m).reshape(-1, m)[:-1, :-1].ravel()
        faces = np.column_stack((i, i + 1, i + m, i + m, i + 1, i + 1 + m)).reshape(-1, 3)
        slots = np.repeat((i % m < 2) | (i % m >= m - 3) | (self.s[i // m] >= 11916), 2)
        turn = (uv[:, 1] >= 11889) & (uv[:, 1] < 11941)
        d = uv[turn, 1]
        # Project both pavements onto the through road before the
        # camera diverges into the lot. Avoid interpolating a positive
        # default with a negative distance on the far side of the turn.
        mix = np.clip((d - 11889) / 6, 0, 1)
        lane[turn] += mix * (self.through(vertices[turn, :2]) - lane[turn])
        apron = (uv[faces[:, 0], 1] >= 11891) & (uv[faces[:, 0], 1] < 11941)
        slots[apron] = np.abs(lane[faces[apron]]).min(axis=1) > 3.58
        item = mesh(
            group,
            "Flagstaff Road",
            vertices,
            faces,
            uv,
            [materials["asphalt"], materials["gravel"]],
            slots,
        )
        item.data.attributes.new("Across road (m)", "FLOAT", "POINT").data.foreach_set(
            "value", lane.astype("f")
        )
        frost = np.interp(
            uv[:, 1], [6660, 6770, 7620, 7740, 8040, 8140, 9330, 9450], [0, 1, 1, 0, 0, 1, 1, 0]
        )
        item.data.attributes.new("High road frost", "FLOAT", "POINT").data.foreach_set(
            "value", frost.astype("f")
        )
        # Adaptive dicing limits actual microdisplacement to camera-relevant patches.
        modifier = item.modifiers.new("Camera-dependent subdivision", "SUBSURF")
        modifier.subdivision_type = "SIMPLE"
        modifier.levels = 0
        modifier.render_levels = 1
        item.cycles.use_adaptive_subdivision = True
        return item

    def contact(self, xy):
        """Barycentric surface height to seat plants on the rendered DEM."""
        # Query contiguous strips to keep the simplex walk local.
        order = np.lexsort((xy[:, 1], np.floor(xy[:, 0] / 12)))
        faces = self.surface.find_simplex(xy[order])
        transform = self.surface.transform[faces]
        bary = np.einsum("nij,nj->ni", transform[:, :2], xy[order] - transform[:, 2])
        weights = np.column_stack((bary, 1 - bary.sum(axis=1)))
        z = self.levels[self.surface.simplices[faces]]
        heights = np.empty(len(xy))
        heights[order] = np.einsum("ni,ni->n", weights, z)
        if (faces < 0).any() or not np.isfinite(heights).all():
            raise ValueError("Instancer outside terrain")
        return heights

    def terrain(self, group, materials):
        # Nested lattices around the road, one Delaunay mesh to avoid LOD cracks.
        points = []
        for spacing, radius in [(1, 15), (4, 84), (16, 500), (48, 2000), (128, 12000)]:
            offsets = np.arange(-radius, radius + 1, spacing)
            lattice = np.stack(np.meshgrid(offsets, offsets), axis=-1).reshape(-1, 2)
            centers = self.at(np.arange(0, self.s[-1] + radius, radius))[:, :2]
            centers = np.rint(centers / spacing) * spacing
            points.append((centers[:, None, :] + lattice[None, :, :]).reshape(-1, 2))
        # Unpack integer grid coordinates sorted by row.
        all_xy = np.vstack(points).astype(np.int64)
        keys = np.unique((all_xy[:, 1] << 16) + all_xy[:, 0] + 32768)
        xy = np.column_stack(((keys % 65536) - 32768, keys >> 16)).astype(float)
        elevation = self.ground(xy)
        vertices = np.column_stack((xy, elevation))[np.isfinite(elevation)]
        # Drape the same county road centerlines and digitized turnout edges
        # used by the live viewer. Refine the shared ground at the join.
        paths = self.paths
        controls = []
        for slot, surface in enumerate(["asphalt", "gravel"], 1):
            for path in paths[surface]:
                line = np.array(path) * [1, -1, 1]
                d = runs(line[:, :2])
                s = np.linspace(0, d[-1], int(1 + 5 * d[-1]))
                controls.append(
                    np.column_stack([np.interp(s, d, col) for col in line.T] + [s * 0 + slot])
                )
        sides = np.vstack(controls)
        self.side_tree = cKDTree(sides[:, :2])
        self.widths = sides[:, 2]
        extra = np.unique(np.rint(sides[:, :2]).astype(int), axis=0)
        grid = np.stack(np.meshgrid(*[np.arange(-7, 7, 0.5)] * 2), axis=-1).reshape(-1, 2)
        samples = (extra[::3, None, :] + grid).reshape(-1, 2)
        # Deduplicate half-metre infill and exclude existing whole-metre
        # vertices so the Delaunay hull remains watertight.
        samples = np.unique(samples, axis=0)
        samples = samples[np.any(samples % 1 != 0, axis=1)]
        vertices = np.vstack([vertices, np.column_stack([samples, self.ground(samples)])])
        # The trailhead has a narrow, worn footpath crossing the pasture.
        # Refine the DEM locally only where that material boundary needs it.
        local = np.stack(
            np.meshgrid(np.arange(-3843, -3821, 0.125), np.arange(-7342, -7324, 0.125)), axis=-1
        ).reshape(-1, 2)
        local = local[np.any(local % 0.5 != 0, axis=1)]
        vertices = np.vstack([vertices, np.column_stack((local, self.ground(local)))])
        self.surface = Delaunay(vertices[:, :2])
        self.levels = vertices[:, 2]
        faces = self.surface.simplices
        centers = vertices[faces, :2].mean(axis=1)
        dist, index = self.side_tree.query(centers, distance_upper_bound=10, workers=4)
        index = index.clip(max=len(sides) - 1)
        slots = np.where(dist <= self.widths[index], sides[index, 3], 0)
        item = mesh(
            group,
            "Flagstaff Mountain · USGS 3DEP",
            vertices,
            faces,
            vertices[:, :2],
            [materials["ground"], materials["asphalt"], materials["gravel"]],
            slots,
        )
        frost, tread, drift = self.pasture(vertices[:, :2])
        cover = np.maximum(self.snow_cover(vertices) * (1 - 0.78 * frost), drift * 0.95)
        for name, values in [
            ("Across road (m)", self.through(vertices[:, :2])),
            ("Snow retention", cover),
            ("Pasture frost", frost),
            ("Pasture trail", tread),
        ]:
            item.data.attributes.new(name, "FLOAT", "POINT").data.foreach_set(
                "value", values.astype("f")
            )
        return item
