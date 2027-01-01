# /// script
# requires-python = ">=3.10"
# dependencies = ["ephem==4.2.1"]
# ///
"""uv run scripts/flagstaff/sky.py — bake one local day's apparent sky.

Catalogue V/50, Bright Star Catalogue, 5th revised edition (Hoffleit &
Warren 1991), accessed through VizieR, CDS, Strasbourg, France.
https://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=V/50
"""
from pathlib import Path
import json
import math
import struct
from urllib.request import urlretrieve

import ephem

root = Path(__file__).resolve().parents[2]
target = root / "public/flagstaff"
catalog = root / "build/flagstaff/sky/catalog.tsv"
if not catalog.exists():
    catalog.parent.mkdir(parents=True, exist_ok=True)
    urlretrieve("https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=V/50/catalog"
                "&-out=RAJ2000,DEJ2000,Vmag,B-V&Vmag=%3C5.7&-out.max=10000", catalog)

# Flagstaff Rd near Panorama Point, UTC-6 after the March 12 DST change.
observer = ephem.Observer()
observer.lat, observer.lon = "39.997", "-105.30"
observer.elevation = 1900
observer.pressure = 0  # geometric directions, no atmospheric refraction
midnight = ephem.Date("2023/3/13 06:00:00")
# True north to grid north, UTM zone 13.
convergence = math.atan(math.tan(observer.lon + math.radians(105)) * math.sin(observer.lat))


def direction(body):
    body.compute(observer)
    a, h = body.az - convergence, body.alt
    return [math.sin(a)*math.cos(h), math.sin(h), -math.cos(a)*math.cos(h)]


# Sample the actual topocentric Moon, including diurnal parallax. No
# interpolation across an azimuth discontinuity or a local date boundary.
rows = []
for minute in range(0, 1441, 10):
    observer.date = midnight + minute / 1440
    values = direction(ephem.Sun()) + direction(ephem.Moon())
    rows.append([round(v, 7) for v in values])
(target / "sky-path.json").write_text("[\n" + ",\n".join(json.dumps(row) for row in rows) + "\n]\n")

observer.date = midnight
with (target / "stars.bin").open("wb") as out:
    for row in catalog.read_text().splitlines():
        if not row[:1].isdigit():
            continue
        ra, dec, mag, bv = row.split("\t")
        star = ephem.FixedBody()
        star._epoch = ephem.J2000
        star._ra = ephem.hours(ra.replace(" ", ":"))
        star._dec = ephem.degrees(dec.replace(" ", ":"))
        x, y, z = direction(star)
        if star.dec < observer.lat - math.pi / 2:
            continue  # never above the local horizon
        magnitude = round(float(mag) * 20)
        color = min(255, max(0, round(float(bv.strip() or ".3") * 100 + 40)))
        out.write(struct.pack("<hhhbB", round(x*32767), round(y*32767), round(z*32767),
                              magnitude, color))
