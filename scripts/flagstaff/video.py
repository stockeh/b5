"""Project timestamped observations onto the current Flagstaff route."""

import argparse
import csv
import json
import math
import sys
from bisect import bisect_left
from itertools import accumulate
from pathlib import Path

PUBLIC = Path(__file__).resolve().parents[2] / "public" / "flagstaff"


def stations(route, lengths, observations):
    last = -1
    time = -1
    for row in observations:
        seconds = int(row["seconds"])
        x, z = float(row["x"]), float(row["z"])
        distance, index = min(
            (math.hypot(x - p[0], z - p[2]), i) for i, p in enumerate(route)
        )
        if distance > 3 or index <= last or seconds <= time or not row["landmark"].strip():
            raise ValueError(f"Recheck the video match at {seconds} seconds")
        time, last = seconds, index
        _, elevation, _, lat, lon = route[index]
        a, b = route[max(index - 2, 0)], route[min(index + 2, len(route) - 1)]
        # Geographic heading along the road, clockwise from true north.
        east = (b[4] - a[4]) * math.cos(math.radians(lat))
        bearing = math.degrees(math.atan2(east, b[3] - a[3]))
        yield {
            "s": round(lengths[index], 3),
            "seconds": seconds,
            "lat": lat,
            "lon": lon,
            "elevation": elevation,
            "bearing": round(bearing, 1) % 360,
            "uncertaintyM": int(row["uncertaintyM"]),
            "landmark": row["landmark"],
        }


def nearest_index(lengths, s):
    if not 0 <= s <= lengths[-1]:
        raise ValueError(f"Distance must be between 0 and {lengths[-1]:.2f} metres")
    index = bisect_left(lengths, s)
    if index and s - lengths[index - 1] < lengths[index] - s:
        index -= 1
    return index


def locate(route, lengths, s):
    index = nearest_index(lengths, s)
    return route[index][0], route[index][2]


def combined(route, lengths, original):
    additions = json.loads(Path(__file__).with_name("observations-2.json").read_text())
    # Reproject each supplemental station through the same code as the
    # primary pass so edits to the route cannot silently stale the metadata.
    observations = []
    for row in additions:
        x, z = locate(route, lengths, row["s"])
        if not row["method"].strip() or not row["direction"].strip():
            raise ValueError(f"Missing comparison notes at {row['seconds']} seconds")
        observations.append(dict(row, x=x, z=z))
    for row, projected in zip(additions, stations(route, lengths, observations)):
        for key, value in projected.items():
            if value != row[key]:
                raise ValueError(f"Recheck {key} at {row['seconds']} seconds")

    matches = sorted(original + additions, key=lambda row: row["seconds"])
    for i, row in enumerate(matches):
        if row["uncertaintyM"] <= 0:
            raise ValueError("Search radius must be positive")
        if i and (row["seconds"] <= matches[i - 1]["seconds"]
                  or row["s"] <= matches[i - 1]["s"]):
            raise ValueError(f"Duplicate or reversed position at {row['seconds']} seconds")
    return matches


def tangent_speeds(matches):
    # Same monotone cubic as components/flagstaff/timeline.ts. Smoothly
    # decelerate into the last observation at the trailhead.
    pairs = list(zip(matches, matches[1:]))
    dt = [b["seconds"] - a["seconds"] for a, b in pairs]
    speeds = [(b["s"] - a["s"]) / t for (a, b), t in zip(pairs, dt)]
    tangents = [speeds[0]]
    for i in range(1, len(speeds)):
        w, v = 2 * dt[i] + dt[i - 1], dt[i] + 2 * dt[i - 1]
        tangents.append((w + v) / (w / speeds[i - 1] + v / speeds[i]))
    return tangents + [0]


def plan(route, lengths, matches, interval):
    # Propose frames to inspect. Never promote interpolated points to matches.
    out = csv.writer(sys.stdout)
    out.writerow(["seconds", "candidateX", "candidateZ", "scene", "video"])
    speeds = tangent_speeds(matches)
    for i, (a, b) in enumerate(zip(matches, matches[1:])):
        dt = b["seconds"] - a["seconds"]
        for delta in range(interval, dt, interval):
            seconds = a["seconds"] + delta
            # The sunrise insert interrupts the drive. Re-register both cuts manually.
            if 147 < seconds < 163:
                continue
            t = delta / dt
            s = (a["s"] + (b["s"] - a["s"]) * t * t * (3 - 2 * t)
                 + dt * t * (1 - t) * ((1 - t) * speeds[i] - t * speeds[i + 1]))
            x, z = locate(route, lengths, s)
            out.writerow([
                seconds, x, z, f"/?m={s:.2f}",
                f"https://www.youtube.com/watch?v=tR_hP69zfBI&t={seconds}s",
            ])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_mutually_exclusive_group()
    commands.add_argument("--plan", type=int, metavar="SECONDS",
                          help="list candidate frames in CSV without changing the map")
    commands.add_argument("--locate", type=float, metavar="METRES",
                          help="print local x,z at the nearest road sample")
    commands.add_argument("--verify", action="store_true",
                          help="check both passes against the route and saved stations")
    args = parser.parse_args()
    route = json.loads((PUBLIC / "route.json").read_text())
    # Match survey.ts's cumulative three-dimensional distance.
    steps = (math.dist(a[:3], b[:3]) for a, b in zip(route, route[1:]))
    lengths = list(accumulate(steps, initial=0.0))
    if args.locate is not None:
        print(*locate(route, lengths, args.locate), sep=",")
        sys.exit()
    with Path(__file__).with_suffix(".csv").open(newline="") as source:
        result = list(stations(route, lengths, csv.DictReader(source)))
    matches = combined(route, lengths, result)
    if args.verify:
        if json.loads((PUBLIC / "stations.json").read_text()) != result:
            parser.error("Regenerate stations.json after editing video.csv")
        if len(result) < 75 or len(matches) - len(result) < 75:
            parser.error("Expected at least 75 observed frames in each pass")
        speeds = [(b["s"] - a["s"]) / (b["seconds"] - a["seconds"])
                  for a, b in zip(matches, matches[1:])]
        print(f"Verified {len(matches)} ordered matches. "
              f"Interval speeds {min(speeds):.1f} to {max(speeds):.1f} m/s.")
        sys.exit()
    if args.plan is not None:
        if args.plan < 1:
            parser.error("--plan needs a positive interval in whole seconds")
        plan(route, lengths, matches, args.plan)
        sys.exit()
    (PUBLIC / "stations.json").write_text(json.dumps(result, indent=2) + "\n")
    print(f"Saved {len(result)} primary stations. Verified {len(matches)} total observations.")
