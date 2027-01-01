"""Merge the source observations and reproduce the increasing video-time curve."""

import json
from itertools import pairwise
from pathlib import Path

import numpy as np
from scipy.interpolate import CubicHermiteSpline, PchipInterpolator

SOURCE = Path(__file__).resolve().parent
FIRST = SOURCE.parents[1] / "public/flagstaff/stations.json"
SECOND = SOURCE / "observations-2.json"


def observations(extra=None):
    stations = json.loads(FIRST.read_text())
    if extra or SECOND.exists():
        stations.extend(json.loads((extra or SECOND).read_text()))
    stations.sort(key=lambda row: row["seconds"])
    for a, b in pairwise(stations):
        if b["seconds"] <= a["seconds"] or b["s"] <= a["s"]:
            raise ValueError(f"Non-increasing station sequence {a!r} to {b!r}")
    return stations


def path_keys(seconds, distances, route, fps):
    """Densify meter samples where the camera slows down, especially the stop."""
    slopes = PchipInterpolator(seconds, distances).derivative()(seconds)
    slopes[0] = (distances[1] - distances[0]) / (seconds[1] - seconds[0])
    slopes[-1] = 0
    travel = CubicHermiteSpline(seconds, distances, slopes)
    # Invert the monotone time curve for the exact geometric survey samples.
    inside = route[(route > distances[0]) & (route < distances[-1])]
    i = np.searchsorted(distances, inside)
    a, b = seconds[i - 1], seconds[i]
    for _ in range(28):
        mid = (a + b) * 0.5
        left = travel(mid) < inside
        a = np.where(left, mid, a)
        b = np.where(left, b, mid)
    # Uniform temporal samples keep the easing near the stop where one
    # metre of travel otherwise covers several seconds of screen time.
    times = np.unique(np.r_[0.5 * (a + b), np.arange(seconds[0], seconds[-1], 0.12), seconds])
    keys = 1 + (seconds - seconds[0]) * fps if fps else np.arange(1, len(seconds) + 1)
    frames = np.interp(times, seconds, keys)
    # Eliminate near-coincident float32 animation keys, preserving observed
    # timestamps irrespective of their closeness to a survey vertex.
    keep = np.r_[True, np.diff(frames.astype("f")) > 0.004]
    stations = np.searchsorted(times, seconds)
    keep[stations] = True
    previous = np.maximum(0, stations - 1)
    keep[previous[(frames[stations] - frames[previous]) < 0.004]] = False
    keep[stations] = True
    return keys, frames[keep], travel(times[keep])


def view_directions(world, s, times):
    """Transfer the horizon and deliberate camera pans from viewer.ts."""
    controls = json.loads((SOURCE.parents[1] / "build/flagstaff/blender-gaze.json").read_text())
    chainage, bearing, slope = np.array(controls["view"]).T

    def ease(x):
        u = np.clip(x, 0, 1)
        return u * u * (3 - 2 * u)

    direction = world.at(s + 10) - world.at(s - 2)
    direction /= np.linalg.norm(direction[:, :2], axis=1, keepdims=True)
    intro = ease((197 - s) / 77)
    start, end = controls["fade"]
    arrive = ease((s - start) / (end - start))
    offset = 0.212 * intro
    for t, degrees, width in controls["pans"]:
        offset += np.radians(degrees) * (1 - ease(np.abs(times - t) / width))
    yaw = np.arctan2(direction[:, 0], direction[:, 1])
    turn = np.radians(np.interp(s, chainage, bearing)) - yaw
    heading = yaw + np.arctan2(np.sin(turn), np.cos(turn)) * arrive + offset
    direction[:, 0] = np.sin(heading)
    direction[:, 1] = np.cos(heading)
    pitch = direction[:, 2] * 0.8 + 0.065 + intro * 0.055
    direction[:, 2] = pitch * (1 - arrive) + np.interp(s, chainage, slope) * arrive
    return direction
