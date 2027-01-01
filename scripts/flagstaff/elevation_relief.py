# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy", "Pillow"]
# ///
"""Build an unlabelled, north-up shaded relief from the delivered USGS grids."""

import json

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

from elevation_codec import PUBLIC, read_grid

# Projected metres at the outer edge of the image, x eastward and z southward.
BOUNDS = dict(x=-4960, z=750, width=6500, height=7500)
RESOLUTION = 5


def sample_grid():
    meta = json.loads((PUBLIC / "elevation.json").read_text())
    # A common resolution avoids a visible seam along the 1 m survey patches.
    grid = next(g for g in meta["grids"] if g["step"] == 8)
    heights = read_grid(grid).astype("f") * grid["scale"] + grid["offset"]
    x = np.arange(BOUNDS["width"] // RESOLUTION) + .5
    z = np.arange(BOUNDS["height"] // RESOLUTION) + .5
    cols = (BOUNDS["x"] + x * RESOLUTION - grid["x"]) / grid["step"]
    rows = (BOUNDS["z"] + z * RESOLUTION - grid["z"]) / grid["step"]
    assert 0 <= cols.min() < cols.max() < grid["width"] - 1
    assert 0 <= rows.min() < rows.max() < grid["height"] - 1
    return map_coordinates(heights, np.meshgrid(rows, cols, indexing="ij"), order=3)


def shade(elevation):
    # Northwest directional light with broad ridge highlights and cool shadow fill.
    z, x = np.gradient(elevation, RESOLUTION)
    return (.58 * x + .49 * z + .45) / np.sqrt(.42 + x*x + z*z)


def contours(elevation, interval, line_width):
    # One subpixel line per interval, compensated for slope in metres per pixel.
    z, x = np.gradient(elevation)
    phase = abs(elevation - np.rint(elevation / interval) * interval)
    distance = phase / np.maximum(.1, np.hypot(z, x))
    return np.clip(line_width + .5 - distance, 0, 1)


def render():
    elevation = sample_grid()
    low = gaussian_filter(elevation, 12)
    relief = .68 * shade(elevation) + .32 * shade(low)
    contrast = np.tanh((elevation - low) / 9)
    ink = 8 * contours(elevation, 30.48, .42) + 10 * contours(elevation, 152.4, .65)
    tone = 33 + 44 * relief + 10 * contrast + .013 * (elevation - 2000) - ink
    tone = np.clip(tone, 8, 119)
    colors = np.stack((.84 * tone, tone + 8, .96 * tone + 8), axis=-1)
    Image.fromarray(np.rint(colors).astype("u1")).save(PUBLIC / "relief.webp", quality=90, method=6)
    (PUBLIC / "relief.json").write_text(json.dumps(BOUNDS, indent=2) + "\n")


if __name__ == "__main__":
    render()
