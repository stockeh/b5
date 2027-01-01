# /// script
# dependencies = ["numpy", "laspy[lazrs]", "requests", "scipy", "pyproj", "pillow"]
# ///
"""Estimate canopy locations for Flagstaff from USGS 3DEP 2020 DRCOG point clouds.

Run uv run scripts/flagstaff/forest.py after generating the terrain and route.
Public Entwine LAZ data is cached in the local build directory.
"""
import argparse
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import laspy
import numpy as np
import requests
from pyproj import Transformer
from scipy import ndimage as nd
from scipy.spatial import cKDTree

from elevation_codec import read_grid

OUT = Path(__file__).resolve().parents[2] / "public/flagstaff"
CACHE = OUT.parents[1] / "build/flagstaff/forest-ept"
CACHE.mkdir(parents=True, exist_ok=True)
BASE = "https://usgs-lidar-public.s3.amazonaws.com/CO_DRCOG_1_2020"
# EPSG:32613 local coords, z increases southwards.
WEST, NORTH, EAST, SOUTH = -6440, 500, 1456, 8080
LEVEL = 8
RECORD = np.dtype([("x","<i2"),("z","<i2"),("h","u1"),("d","u1")])
INVENTORY = OUT / "forest/trees.bin"


def fetch(name):
    path = CACHE / name
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(5):
            try:
                response = requests.get(f"{BASE}/{name}", timeout=25)
                response.raise_for_status()
                path.write_bytes(response.content)
                break
            except requests.RequestException:
                if attempt == 4:
                    raise
                time.sleep(1 + attempt)
    return path


def cover(path):
    ept = json.loads(fetch("ept.json").read_text())
    origin = np.array(ept["bounds"][:3])
    size = np.array(ept["bounds"][3:]) - origin
    mercator = Transformer.from_crs(32613, 3857, always_xy=True)
    lo = np.array([*mercator.transform(WEST+475000, 4430000-SOUTH), 1550])
    hi = np.array([*mercator.transform(EAST+475000, 4430000-NORTH), 2500])
    # Cover convergence at meridian edges.
    lo -= 30
    hi += 30

    anchors = cKDTree(np.column_stack(mercator.transform(path[:,0]+475000, 4430000-path[:,1])))

    def children(node="0-0-0-0"):
        data = json.loads(fetch(f"ept-hierarchy/{node}.json").read_text())
        for key, count in data.items():
            level, *cell = map(int, key.split("-"))
            if level > LEVEL:
                continue
            width = size / (2**level)
            start = origin + width * cell
            if np.any(start > hi) or np.any(start + width < lo):
                continue
            distance = anchors.query(start[:2] + width[:2]/2)[0]
            if distance > 1090 + width[0]*.72:
                continue
            if count < 0:
                yield from children(key)
            elif count:
                yield key, count

    return dict(children())


def cloud(tiles):
    utm = Transformer.from_crs(3857, 32613, always_xy=True)
    def read(key):
        path = fetch(f"ept-data/{key}.laz")
        las = laspy.read(path, laz_backend=laspy.LazBackend.Lazrs)
        assert len(las) == tiles[key]
        east, north = utm.transform(las.x, las.y)
        x = east - 475000
        z = 4430000 - north
        mask = (x >= WEST) & (x < EAST) & (z >= NORTH) & (z < SOUTH)
        return np.stack([x, z, las.z, las.classification], axis=1)[mask].astype('f4')

    with ThreadPoolExecutor(10) as pool:
        sections = []
        for i, section in enumerate(pool.map(read, sorted(tiles))):
            if i % 50 == 0:
                print(i, "/", len(tiles), flush=True)
            sections.append(section)
    return np.concatenate(sections)


def above_ground(points):
    # Only class 1 (unclassified) can include trees. Ignore classified noise,
    # bridge decks and withheld returns. EPT heights and DEM are both NAVD88.
    top = np.zeros((SOUTH-NORTH, EAST-WEST), "f4")
    metadata = json.loads((OUT / "elevation.json").read_text())
    grids = [
        (g, read_grid(g))
        for g in metadata["grids"]
    ]
    for start in range(0, len(points), 500_000):
        batch = points[start:start+500_000]
        x, z, h, _ = batch[batch[:, 3] == 1].T
        ground = np.zeros_like(h)
        for grid, data in grids:
            gx = (x - grid["x"]) / grid["step"]
            gz = (z - grid["z"]) / grid["step"]
            used = (ground == 0) & (gx >= 0) & (gz >= 0) & (gx < grid["width"]-1) & (gz < grid["height"]-1)
            if np.any(used):
                v = nd.map_coordinates(data, [gz[used], gx[used]], order=1)
                ground[used] = grid["offset"] + grid["scale"] * v
        height = h - ground
        valid = (height >= 1.1) & (height <= 30)
        i = np.floor(z[valid]-NORTH).astype(int)
        j = np.floor(x[valid]-WEST).astype(int)
        np.maximum.at(top, (i,j), height[valid])
    return top


def crowns(path, top):
    # Find local maxima in a smoothed canopy surface. Suppress isolated points
    # and nearly planar roof returns by testing the neighbouring height spread.
    route = cKDTree(path)
    outputs = []
    for offset in range(0, len(top), 768):
        start = max(0, offset-10)
        patch = top[start:offset+778]
        profile = nd.maximum_filter(patch, size=2)
        smooth = nd.gaussian_filter(profile, 1.08)
        rows, cols = np.nonzero((nd.maximum_filter(smooth, 5) == smooth) & (smooth > 2.8))
        support = (rows + start >= offset) & (rows + start < offset+768)
        rows, cols = rows[support], cols[support]
        if not len(rows):
            continue
        u, v = np.mgrid[-3:4, -3:4].reshape(2, -1)
        local = patch[np.clip(rows[:, None]+u, 0, len(patch)-1),
                      np.clip(cols[:, None]+v, 0, patch.shape[1]-1)]
        h = local[:,u**2+v**2<=4].max(axis=1)
        # Estimate stem position using a weighted centroid of the highest returns.
        weights = np.maximum(0, local - h[:,None]*.66)**2
        weights[:, u**2+v**2>5] = 0
        weights /= np.maximum(weights.sum(axis=1, keepdims=True), .01)
        x = cols + WEST + .5 + weights @ v
        z = rows + NORTH + start + .5 + weights @ u
        d = route.query(np.column_stack((x,z)))[0]
        spread = (local > h[:,None]*.5).sum(axis=1)
        diameter = np.sqrt(spread * 4/np.pi)
        valid = ((h > 3.0) & (spread >= 4) & (d > 4.75) & (d < 735)
                 & (local.std(axis=1) > h*.09) & (h < 26))
        diameter = np.clip(diameter, .23*h, .68*h)
        outputs.append(np.column_stack((x,z,h,diameter,d))[valid])
    trees = np.vstack(outputs)
    # De-duplicate maxima near the same dominant crown. Keep the most detail
    # by the road and thin the understory under distant canopies.
    pairs = cKDTree(trees[:,:2]).query_pairs(3.3, output_type="ndarray")
    lo, hi = pairs.T
    too_close = np.linalg.norm(trees[lo,:2] - trees[hi,:2], axis=1) < np.minimum(
        3.3, 1.0+.20*(trees[lo,3]+trees[hi,3]))
    lower = np.where(trees[lo,2] < trees[hi,2], lo, hi)
    keep = np.ones(len(trees), bool)
    keep[lower[too_close]] = False
    keep &= trees[:,2] > 2.8 + np.clip((trees[:,4]-160)/105, 0, 4.3)
    # Known roof returns on the lower east side can look like crown maxima.
    # These oriented rectangles correspond to the lower hillside homes.
    for x, z, a, b, angle in [
        (149,2106,5.5,20,13), (154,2092,13,4.5,13), (240,2130,6.5,13,31),
        (233,2124,7,5,31), (165,1998,10,8,-12), (204,2054,11,8,40), (198,1968,9,14,3),
    ]:
        c, s = np.cos(np.radians(angle)), np.sin(np.radians(angle))
        dx, dz = trees[:,0]-x, trees[:,1]-z
        keep &= (np.abs(dx*c+dz*s) > a+.75) | (np.abs(dz*c-dx*s) > b+.75)
    return trees[keep, :4]


def export(trees):
    records = np.empty(len(trees), dtype=RECORD)
    records["x"] = np.rint(trees[:,0]*4)
    records["z"] = np.rint(trees[:,1]*4)
    records["h"] = np.minimum(255, np.rint(trees[:,2]*10))
    records["d"] = np.rint(trees[:,3]*10)
    print(len(records), "trees", np.percentile(trees, [1,25,50,75,99], axis=0))
    (OUT / "forest").mkdir(exist_ok=True)
    records.tofile(INVENTORY)


def check(path):
    if INVENTORY.stat().st_size % RECORD.itemsize:
        raise ValueError("Truncated crown inventory")
    trees = np.fromfile(INVENTORY, dtype=RECORD)
    centers = np.column_stack((trees["x"],trees["z"]))*.25
    road = cKDTree(path)
    distance = road.query(centers)[0]
    print(f"{len(trees):,} crowns, {(distance < 30).sum():,} within 30 m of the road")
    print(f"Nearest {distance.min():.2f} m, furthest {distance.max():.2f} m")
    # Allow half a 25 cm cell on each axis when checking packed coordinates.
    if distance.min() < 4.75-.18 or distance.max() > 735+.18:
        raise ValueError("Road corridor mismatch")
    if (trees["h"] < 30).any() or not trees["d"].all():
        raise ValueError("Invalid tree dimensions")
    aerial = OUT / "terrain-near.jpg"
    if not aerial.exists():
        return
    from PIL import Image
    from scipy.stats import spearmanr

    # Compare regional forest density with aerial brightness. Restrict to
    # tiles well inside the coverage margin and west of the residential grid.
    luma = np.asarray(Image.open(aerial).convert("L"))
    rows, cols = np.indices((32,46))
    sites = np.column_stack((cols.ravel(), rows.ravel()))*64 + [-1632, 928]
    valid = (road.query(sites)[0] < 440) & (sites[:,0] < 150)
    counts = np.histogram2d(centers[:,1], centers[:,0], bins=(32,46),
                            range=((896,2944),(-1664,1280)))[0].ravel()
    brightness = luma.reshape(32,64,46,64).mean(axis=(1,3)).ravel()
    rho = spearmanr(brightness[valid],counts[valid]).statistic
    print(f"{valid.sum()} aerial cells checked, brightness vs. crown count rank correlation {rho:.3f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check published data offline")
    args = parser.parse_args()
    path = np.array(json.loads((OUT / "route.json").read_text()))[:,[0,2]]
    if not args.check:
        tiles = cover(path)
        print(len(tiles), sum(tiles.values()), flush=True)
        points = cloud(tiles)
        export(crowns(path, above_ground(points)))
    check(path)
