# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1", "pyproj==3.8.0"]
# ///
"""Rebuild the road and roadside barriers with uv run scripts/flagstaff/route.py.

Run elevation.py first. One row in route.json is [east, elevation, south,
latitude, longitude]. Lengths are metres in local UTM 13N, heights NAVD88.
"""

import argparse
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

import numpy as np
from pyproj import Transformer
from scipy.interpolate import CubicSpline
from scipy.ndimage import gaussian_filter1d, map_coordinates
from scipy.spatial import cKDTree

from elevation_codec import PUBLIC, read_grid

ROADS = ("https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services/"
         "Road_Map_Roads/FeatureServer/0")
RAILS = ("https://amsagsprod1-bouldercounty.msappproxy.net/server/rest/services/"
         "PW/publicGuardrails/FeatureServer/0")
CACHE = Path(__file__).resolve().parents[2] / "build/flagstaff/route"


def survey(service, filename):
    path = CACHE / filename
    if not path.exists():
        params = urlencode(dict(where="UPPER(STREET_NAME) LIKE '%FLAGSTAFF%'",
                                outFields="*", outSR=32613, f="json"))
        with urlopen(f"{service}/query?{params}", timeout=60) as response:
            data = response.read()
        if not json.loads(data).get("features"):
            raise ValueError(f"No features from {service}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    obj = json.loads(path.read_text())
    assert not obj.get("exceededTransferLimit")
    for feature in obj["features"]:
        for points in feature["geometry"]["paths"]:
            xz = (np.asarray(points) - [475000, 4430000]) * [1, -1]
            yield feature["attributes"], xz


def read_terrain():
    grids = json.loads((PUBLIC / "elevation.json").read_text())["grids"]
    tiles = [(g, read_grid(g)) for g in grids if g["step"] == 1]

    def height(points):
        elevation = np.full(points.shape[:-1], np.nan)
        for g, grid in tiles:
            c, r = points[..., 0] - g["x"], points[..., 1] - g["z"]
            mask = (c >= 0) & (r >= 0) & (c <= g["width"] - 1) & (r <= g["height"] - 1)
            values = map_coordinates(grid, [r[mask], c[mask]], order=1, output=np.float64)
            elevation[mask] = g["offset"] + g["scale"] * values
        if np.isnan(elevation).any():
            raise ValueError("The 1 m LiDAR grids must cover the full carriageway")
        return elevation

    return height


def stations(points):
    return np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]


def sample(points, step):
    s = stations(points)
    return CubicSpline(s, points)(np.linspace(0, s[-1], round(s[-1] / step) + 1))


def smooth(values, sigma):
    # Extrapolate linearly at both ends to retain the approach direction.
    pad = int(sigma * 4) + 1
    widths = [(pad, pad)] + [(0, 0)] * (values.ndim - 1)
    extended = np.pad(values, widths, "reflect", reflect_type="odd")
    return gaussian_filter1d(extended, sigma, axis=0)[pad:-pad]


def right(points):
    tangent = np.gradient(points, axis=0)
    return tangent[:, ::-1] * [-1, 1] / np.linalg.norm(tangent, axis=1, keepdims=True)


def centerline():
    # The two county segments meet at Realization Point. Remain on the main
    # road as it passes the turn onto Flagstaff Summit Road.
    lower, upper = sorted(
        (points for info, points in survey(ROADS, "roads.json")
         if info["STREET_NAME"] == "FLAGSTAFF RD"),
        key=lambda points: -points[0, 0],
    )
    assert np.linalg.norm(lower[-1] - upper[0]) < 0.1
    junction = np.argmin(np.linalg.norm(upper - [-3852.75, 7293.29], axis=1))
    # The county shape continues west of the filmed left. Trace the remaining
    # gravel access and a runout through the lot from the 1 m DEM slope breaks.
    access = [
        [-3848, 7315], [-3837, 7321], [-3828, 7327], [-3821, 7334], [-3817, 7345],
        [-3814, 7359], [-3813, 7384], [-3814, 7422], [-3815, 7472], [-3817, 7496],
        [-3819, 7511], [-3824, 7530], [-3830, 7547], [-3834, 7566], [-3837, 7585],
        [-3838, 7595], [-3837, 7601], [-3834, 7605], [-3829, 7608],
    ]
    path = np.vstack((lower, upper[1:junction + 1], access))
    keep = np.r_[True, np.diff(stations(path)) > 1.5]
    return smooth(sample(path[keep], 0.5), 4)


def fit_road(path, height):
    # The cartographic line drifts onto a steep embankment near Panorama.
    # Search +/-8 m across each profile for a continuous 7 m road bench.
    # Penalize transverse slope above 6.5% and departure from the county
    # line. Smooth the cost and resulting offsets longitudinally so a single
    # ditch, turnout or culvert cannot introduce a kink.
    normal = right(path)
    offsets = np.arange(-12, 12.25, 0.25)
    profile = height(path[:, None] + normal[:, None] * offsets[None, :, None])
    grade = np.abs(np.gradient(profile, 0.25, axis=1))
    penalty = np.clip((grade - 0.065) / 0.12, 0, 1)
    weights = np.clip(3.75 - np.abs(np.arange(-4, 4.25, 0.25)), 0, 1)
    windows = np.lib.stride_tricks.sliding_window_view(penalty, len(weights), axis=1)
    shifts = np.arange(-8, 8.25, 0.25)
    score = smooth(windows @ weights * 0.25, 7) + (shifts * 0.25) ** 2
    delta = smooth(shifts[np.argmin(score, axis=1)], 18)
    xz = sample(smooth(path + delta[:, None] * normal, 5), 1)

    # Preserve real dips and crests while rejecting isolated LiDAR noise.
    crown = xz[:, None] + right(xz)[:, None] * np.arange(-0.5, 0.51, 0.25)[None, :, None]
    y = smooth(np.median(height(crown), axis=1), 4)
    lon, lat = Transformer.from_crs(32613, 4326, always_xy=True).transform(
        xz[:, 0] + 475000, 4430000 - xz[:, 1])
    xyz = np.column_stack((xz[:, 0], y, xz[:, 1]))
    return np.column_stack((xyz.round(3), lat.round(7), lon.round(7)))


def barriers(route):
    # Retain the surveyed side and endpoint chainages. Where a barrier
    # follows a turnout, also keep its varying distance from the centre.
    xz = route[:, [0, 2]]
    s = stations(route[:, :3])
    normal = right(xz)
    tree = cKDTree(xz)
    spans = []
    for info, points in survey(RAILS, "rails.json"):
        distance, i = tree.query(points)
        if distance.min() > 20:
            continue
        side = int(np.sign(np.median(((points - xz[i]) * normal[i]).sum(axis=1))))
        start, end = sorted([i[0], i[-1]])
        assert side and s[end] - s[start] > 1
        span = dict(start=round(s[start], 2), end=round(s[end], 2),
                    side=side, type=info["BARRIER_TYPE"])
        if info["OBJECTID"] in (2243, 2238, 2656, 2236):
            span["offsets"] = sorted([round(station, 2), round(d, 2)]
                                     for station, d in zip(s[i], distance))
        spans.append(span)
    return sorted(spans, key=lambda span: span["start"])


def write(name, data):
    (PUBLIC / name).write_text(json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n")


def verify(route, rails, height):
    # Diagnose alignment errors before the renderer levels the road bench.
    xz = route[:, [0, 2]]
    e, n = Transformer.from_crs(4326, 32613, always_xy=True).transform(route[:, 4], route[:, 3])
    np.testing.assert_allclose(xz, np.column_stack((e - 475000, 4430000 - n)), atol=0.01)
    s = stations(route[:, :3])
    turn = np.linalg.norm(np.diff(right(xz), axis=0), axis=1)
    assert 12000 < s[-1] < 12500 and np.max(turn) < 1 / 7
    assert np.min(np.diff(s)) > .98 and np.max(np.diff(s)) < 1.04
    assert np.max(np.abs(np.diff(route[:, 1]))) < .2
    assert rails and all(0 <= b["start"] < b["end"] <= s[-1] and abs(b["side"]) == 1
                         for b in rails)
    cross = right(xz)[:, None] * np.linspace(-3.2, 3.2, 25)[None, :, None]
    profiles = height(xz[:, None] + cross)
    low_relief = np.mean(np.ptp(profiles, axis=1) < .65)
    residual = np.max(np.abs(route[:, 1] - profiles[:, 12]))
    print(f"Road bench coverage {low_relief:.2%}, maximum smoothing residual {residual:.3f} m")
    assert low_relief > .99 and residual < .1
    high = np.argmax(route[:, 1])
    print(f"{len(route)} stations over {s[-1]:.1f} m, {len(rails)} barriers")
    print(f"Crest at {s[high]:.1f} m, elevation {route[high, 1]:.2f} m")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check local assets without rebuilding")
    args = parser.parse_args()
    terrain = read_terrain()
    if args.check:
        alignment = np.asarray(json.loads((PUBLIC / "route.json").read_text()))
        spans = json.loads((PUBLIC / "rails.json").read_text())
    else:
        alignment = fit_road(centerline(), terrain)
        spans = barriers(alignment)
    verify(alignment, spans, terrain)
    if not args.check:
        write("route.json", alignment.tolist())
        write("rails.json", spans)
