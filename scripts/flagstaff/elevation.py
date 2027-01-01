# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "rasterio==1.5.2"]
# ///
"""Rebuild the Flagstaff terrain with `uv run scripts/flagstaff/elevation.py`."""

import json
import subprocess
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject
from rasterio.windows import Window
from elevation_codec import write_grid, read_grid

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "build/flagstaff/elevation"
OUT = ROOT / "public/flagstaff"
USGS = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation"
LIDAR = f"{USGS}/1m/Projects/CO_DRCOG_2020_B20/TIFF/USGS_1M_13_x47y443_CO_DRCOG_2020_B20.tif"
REGIONAL = [
    f"{USGS}/1/TIFF/historical/{tile}/USGS_1_{tile}_{date}.tif"
    for tile, date in [("n40w106", "20261110"), ("n41w106", "20260708")]
]
EAST, NORTH = 475000, 4430000


def source(url):
    path = CACHE / Path(url).name
    if not path.exists():
        partial = path.with_suffix(".part")
        subprocess.run(["curl", "-fL", "--retry", "3", url, "-o", partial], check=True)
        partial.replace(path)
    return rasterio.open(path)


def encode(name, heights, x, z, step, scale, offset, sources):
    """Unsigned, little-endian, row-major. Metadata x,z name the first sample center."""
    codes = np.rint((heights.astype(np.float64) - offset) / scale)
    if not (codes.min() >= 0 and codes.max() <= 65535):
        raise ValueError(f"{name} contains missing or out-of-range elevations")
    raw = codes.astype("<u2")
    write_grid(OUT / name, raw)
    print(f"{name} {heights.shape} {heights.min():.2f}–{heights.max():.2f} m")
    grid = dict(packed=name, x=x, z=z, width=heights.shape[1], height=heights.shape[0],
                step=step, scale=scale, offset=offset, sources=sources)
    np.testing.assert_array_equal(read_grid(grid), raw)
    return grid


def local_grids():
    with source(LIDAR) as tile:
        # Local UTM 13N. The NAD83 -> WGS84 PROJ default here changes N by < 1 mm.
        assert tile.crs.to_epsg() == 26913 and tile.res == (1, 1)
        west = round(tile.bounds.left) - EAST
        north = NORTH - round(tile.bounds.top)
        # Keep the original lidar DEM samples at their pixel centers. Avoid smoothing cuts.
        # Overlapping patches keep native resolution even on the winding upper road.
        for suffix, x, z, width, height, offset in [
            ("", -1665, 895, 2946, 2050, 1600),
            ("-saddle", -2816, 2304, 1664, 2048, 1850),
            ("-crest", -4096, 3712, 1792, 1664, 1950),
            ("-walker", -4480, 4864, 1152, 2944, 1950),
        ]:
            crop = tile.read(1, window=Window(x - west, z - north, width, height))
            yield encode(f"elevation{suffix}.dem", crop, x + .5, z + .5, 1, .01, offset, [LIDAR])

        # The Flatirons subtend only a few degrees. Retain the sharp north
        # edges that disappear when averaging 64 ground cells at a time.
        window = Window(-1024 - west, 2816 - north, 1536, 1536)
        rock = tile.read(1, window=window, out_shape=(768, 768), resampling=Resampling.average)
        yield encode("elevation-flatirons.dem", rock, -1023, 2817, 2, .05, 1600, [LIDAR])

        # Eight by eight cells per sample across the surrounding region.
        window = Window(-5004 - west, -4 - north, 10000, 10008)
        middle = tile.read(1, window=window, out_shape=(1251, 1250), resampling=Resampling.average)
        yield encode("elevation-mid.dem", middle, -5000, 0, 8, .02, 1500, [LIDAR])


def walker_ridges(middle):
    # The low sun reveals folds on the far side of Walker Ranch. Preserve
    # the eight-metre spacing of the middle grid across both tile edges.
    reference = middle["offset"] + read_grid(middle) * middle["scale"]
    for direction, key, x, z in [
        ("south", "x47y442", -5000, 10000),
        ("west", "x46y443", -13184, 5400),
    ]:
        url = LIDAR.replace("x47y443", key)
        with source(url) as tile:
            assert tile.crs.to_epsg() == 26913 and tile.res == (1, 1)
            west = round(tile.bounds.left) - EAST
            north = NORTH - round(tile.bounds.top)
            window = Window(x-4-west, z-4-north, 8192, 4608)
            patch = tile.read(1, window=window, out_shape=(576, 1024), resampling=Resampling.average)
            # Both GeoTIFFs include a six-metre border. Keep one copy of
            # the shared cell centres to avoid tiny differences in hillshade.
            if direction == "west":
                patch[:, -1] = reference[z//8:, 0]
            else:
                patch[0, :] = reference[-1, :patch.shape[1]]
            yield encode(f"elevation-{direction}.dem", patch, x, z, 8, .02, 1600, [url, LIDAR])


def horizon():
    x, z, step = -16384, -14336, 32
    transform = from_origin(EAST + x - step / 2, NORTH - z + step / 2, step, step)
    heights = np.full((1025, 1025), np.nan, dtype=np.float32)
    for url in REGIONAL:
        with source(url) as tile:
            reproject(rasterio.band(tile, 1), heights, dst_crs="EPSG:32613",
                      dst_transform=transform, dst_nodata=np.nan, init_dest_nodata=False,
                      resampling=Resampling.bilinear)
    return encode("elevation-far.dem", heights, x, z, step, .05, 1000, REGIONAL)


if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    grids = list(local_grids())
    metadata = dict(horizontal="EPSG:32613", vertical="NAVD88", easting=EAST, northing=NORTH,
                    grids=[*grids, *walker_ridges(grids[-1]), horizon()])
    (OUT / "elevation.json").write_text(json.dumps(metadata, indent=2) + "\n")
