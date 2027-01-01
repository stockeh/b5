# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "laspy[lazrs]", "requests", "scipy", "pyproj", "pillow"]
# ///
"""Check decoded terrain crops and optionally compare against same-survey returns."""

import argparse
import json
from itertools import pairwise

import numpy as np
from scipy.ndimage import map_coordinates

from elevation_codec import PUBLIC, read_grid


def check_overlap(a, b):
    left, top = max(a["x"], b["x"]), max(a["z"], b["z"])
    width = int(min(g["x"] + g["width"] for g in (a, b)) - left)
    height = int(min(g["z"] + g["height"] for g in (a, b)) - top)
    assert width > 0 and height > 0

    def overlap(g):
        i, j = int(top - g["z"]), int(left - g["x"])
        raw = read_grid(g)[i:i+height, j:j+width]
        assert g["scale"] == 0.01
        return raw.astype(np.int32) + g["offset"] * 100

    np.testing.assert_array_equal(overlap(a), overlap(b))
    return width * height


def check_returns(grid):
    import forest

    forest.WEST, forest.NORTH, forest.EAST, forest.SOUTH = 10, 1540, 510, 2340
    forest.LEVEL = 9
    points = forest.cloud(forest.cover(np.array([[250, 2100]])))
    x, z, measured, _ = points[points[:, 3] == 2].T  # LAS ground class.
    codes = map_coordinates(read_grid(grid), [z - grid["z"], x - grid["x"]],
                            order=1, output=np.float64)
    predicted = grid["offset"] + grid["scale"] * codes
    error = abs(predicted - measured)
    print(f"Opening area, {len(x):,} same-survey ground returns")
    print(f"Median absolute difference {np.median(error):.3f} m, p95 {np.percentile(error, 95):.3f} m")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--returns", action="store_true", help="Fetch USGS LAZ tiles around Gregory Canyon")
    args = parser.parse_args()
    grids = json.loads((PUBLIC / "elevation.json").read_text())["grids"]
    near = [g for g in grids if g["step"] == 1]
    shared = sum(check_overlap(a, b) for a, b in pairwise(near))
    print(f"{shared:,} identical overlapping samples")
    regional = [g for g in grids if g["step"] == 8]
    middle, south, west = regional
    assert middle["x"] == south["x"] == west["x"] + (west["width"]-1)*8
    assert south["z"] == middle["z"]+(middle["height"]-1)*8 == west["z"]+(west["height"]-1)*8
    mid, lower, left = [np.rint(100*(g["offset"]+g["scale"]*read_grid(g))) for g in regional]
    np.testing.assert_array_equal(mid[-1,:south["width"]], lower[0])
    np.testing.assert_array_equal(mid[-west["height"]:,0], left[:,-1])
    print(f'{south["width"]+west["height"]:,} matching boundary samples on the 8 m grids')

    x, _, z, _, _ = np.array(json.loads((PUBLIC / "route.json").read_text())).T
    margin = np.full(len(x), -np.inf)
    for g in near:
        col, row = x - g["x"], z - g["z"]
        inside = np.minimum.reduce([col, row, g["width"] - 1 - col, g["height"] - 1 - row])
        margin = np.maximum(margin, inside)
    assert margin.min() >= 0, "Route leaves the 1 m DEM"
    print(f"{len(x):,} route samples, minimum 1 m coverage margin {margin.min():.1f} m")
    if args.returns:
        check_returns(near[0])
