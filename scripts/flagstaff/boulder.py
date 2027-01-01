# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy", "pillow"]
# ///
"""Bake the views across Boulder and the Flatirons. Raw GIS files stay local."""
import gzip
import json
import struct
import subprocess
import urllib.parse
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import cKDTree

from elevation_codec import read_grid

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "build/flagstaff/horizon"
OUT = ROOT / "public/flagstaff"
GIS = "https://gis.bouldercolorado.gov/ags_svr3/rest/services/pw/BuildingFootprints/MapServer/0/query"
USGS = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export"


def cached(url, name):
    path = CACHE / name
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(".part")
        subprocess.run(["curl", "-fsSL", "--retry", "3", "--max-time", "120", url, "-o", part], check=True)
        part.replace(path)
    return path


def buildings():
    offset = 0
    while True:
        query = dict(f="json", where="LIFECYCLE='Active'", geometryType="esriGeometryEnvelope",
                     geometry="474500,4424400,481200,4433500", inSR=32613, outSR=32613,
                     geometryPrecision=1, outFields="OBJECTID,BLDGHEIGHT,GROUNDELEV,FLOORCOUNT",
                     orderByFields="OBJECTID", resultOffset=offset, resultRecordCount=2000)
        page = json.loads(cached(GIS + "?" + urllib.parse.urlencode(query), f"{offset}.json").read_text())
        yield from page["features"]
        if not page.get("exceededTransferLimit"):
            break
        offset += len(page["features"])


def roofs(city):
    blocks = []
    for feature in buildings():
        # Orient a simple roof along the dominant wall. Contract its box
        # toward the actual polygon area for courtyards and irregular wings.
        points = np.array(feature["geometry"]["rings"][0]) * [1, -1] + [-475000, 4430000]
        walls = np.diff(points, axis=0)
        area = .5 * abs(points[:-1, 0] @ walls[:, 1] - points[:-1, 1] @ walls[:, 0])
        if area < 32:
            continue
        dx, dz = walls[np.argmax((walls**2).sum(1))]
        angle = np.arctan2(dz, dx)
        c, s = np.cos(angle), np.sin(angle)
        axes = np.array([[c, -s], [s, c]])
        uv = points @ axes
        lo, hi = uv.min(0), uv.max(0)
        x, z = axes @ ((hi + lo) / 2)
        # Leave the hand-modelled homes on Gregory Lane intact.
        if x < 115 or (x < 540 and 1620 < z < 2330):
            continue
        w, d = hi - lo
        if d > w:
            w, d, angle = d, w, angle + np.pi/2
        scale = np.clip(np.sqrt(area / (w*d)), .56, 1)
        w, d = w * scale, d * scale
        h = (feature["attributes"]["BLDGHEIGHT"] or 0) * .3048
        if h < 1.8:
            h = 5.5 if area < 500 else 9
        # Projected size from the lower switchbacks. Retain the thin towers
        # but lose sheds and progressively more small homes into the aerial.
        distance = np.hypot(x, z - 1850)
        score = max(np.sqrt(area), h*1.65) / max(450, distance)
        if score < .005:
            continue
        # The stadium's footprint surrounds an open bowl. Preserve the
        # taller surveyed press box, east stands and north block separately.
        if 2190 < x < 2250 and 1170 < z < 1220 and w > 130:
            continue
        # Read the roof finish from the north-up inset, avoiding canopy
        # pixels. The broad clay roofs around Norlin Quad stand out here.
        u, v = round((x+128)*1792/5120), round((z+1536)*2304/5120)
        tone = 2
        if 1 <= u < 1791 and 1 <= v < 2303:
            r, g, b = np.percentile(city[v-1:v+2,u-1:u+2], 72, axis=(0, 1))
            tone = 4 if r > 1.23*g and r > 1.35*b else int(np.clip((g-45)/38, 0, 3))
        if 1450 < x < 2370 and 990 < z < 1510 and tone < 3 and area > 350:
            tone = 4
        if 1060 < x < 1110 and 2440 < z < 2480 and h > 15:
            tone = 5  # Chautauqua Auditorium, broad east-west gable.
        blocks.append((score, struct.pack("<hhBBBBB", round(x*4), round(z*4),
                       min(255, round(w*2)), min(255, round(d*2)), round(h*4),
                       round(angle*256/np.pi) % 256, tone)))
    return sorted(blocks, reverse=True)


def sandstone(cliffs):
    # Traced on the north-up 1 m USGS tile. Include the shaded backs of
    # the fins, which are as dark as pine needles in the photograph.
    faces = Image.new("L", cliffs.size)
    draw = ImageDraw.Draw(faces)
    for outline in (
        [(833,476),(861,417),(903,365),(937,290),(977,253),(1045,222),
         (1098,312),(1064,355),(1012,420),(895,507),(851,501)],
        [(915,533),(965,472),(1090,413),(1159,533),(1078,564),(1087,648),
         (1000,646),(969,567)],
        [(939,788),(985,734),(1118,707),(1187,771),(1208,829),(1136,862),
         (995,847),(941,811)],
    ):
        draw.polygon(outline, fill=1)
    # Preserve the aerial's variation but keep dark sandstone from
    # turning into woodland in the terrain shader, even in deep shadow.
    mask = np.asarray(faces, dtype="f4").reshape(768, 2, 768, 2).mean((1, 3))
    gray = np.asarray(cliffs.convert("L").resize((768, 768)), dtype="f4")
    exposure = np.maximum(gray, (136 + .32*gray)*ndimage.gaussian_filter(mask, 2.5))
    grids = json.loads((OUT/"elevation.json").read_text())["grids"]
    grid = next(g for g in grids if g["packed"] == "elevation-flatirons.dem")
    elevation = read_grid(grid)*grid["scale"] + grid["offset"]
    grade = np.hypot(*np.gradient(elevation, 2))
    # Allow clearance for the whole crown at cliff edges and tips, even
    # where the DEM has a nearly flat sample spanning a narrow ridge.
    clear = ndimage.distance_transform_edt(mask == 0, sampling=2) > 16
    clear &= ndimage.maximum_filter(grade, size=9) < .93
    clear &= ndimage.maximum_filter(gray, size=9) < 150
    v, u = np.ogrid[1:1536:2, 1:1536:2]
    for x, z in [(869.5,474.5), (958.5,534.5), (982.5,793.5)]:
        clear &= (u-x)**2 + (v-z)**2 > 58**2
    return exposure.astype("u1") & 0xf8, clear


def canopy(city, cliffs, clear):
    # Pick canopy maxima outside the lidar corridor. The bright meadow,
    # rock faces, water, roofs and streets should stay open. Positions and
    # species inferred from these orthoimages are only for distant views.
    road = cKDTree(np.array(json.loads((OUT / "route.json").read_text()))[:, [0, 2]])
    rng = np.random.default_rng(731)
    groups = []
    for image, pine in [(city, False), (cliffs, True)]:
        r, g, b = image.astype("f4").transpose(2, 0, 1)
        cover = np.minimum(g-r*.91, g-b*.9) * np.clip((130-g)/55, 0, 1)
        signal = ndimage.gaussian_filter(cover, 1) + rng.random(g.shape)*3
        peaks = ndimage.maximum_filter(signal, 5 if pine else 4)
        row, col = np.nonzero((peaks == signal) & (signal > (5 if pine else 11)))
        if pine:
            x, z = col - 1023.5, row + 2816.5
        else:
            x, z = (col+.5)*5120/1792-128, (row+.5)*5120/2304-1536
        dist = road.query(np.column_stack((x,z)))[0]
        keep = (dist > 605) & (dist < (2180 if pine else 4100))
        if pine:
            keep &= clear[row//2, col//2]
        else:
            # The main inventory thins out near the eastern edge. Keep
            # smaller ornamental trees among the lower residential roofs.
            keep = (dist < 4100) & ((x > 470) | (z < 890))
            keep &= (x > 555) | (z < 2800)
        x, z, dist = x[keep], z[keep], dist[keep]
        height = rng.uniform(5, 13, len(x)) if pine else rng.uniform(7, 17, len(x))
        width = height * rng.uniform(.34 if pine else .55, .61 if pine else .91, len(x))
        conifer = np.full(len(x), pine)
        if not pine:
            conifer |= (z > 2820) & (x < 1980)
            conifer |= rng.random(len(x)) < .17
        score = height / dist
        for a, b, h, w, size, fir in zip(x, z, height, width, score, conifer):
            if size > .004:
                groups.append((size, struct.pack("<hhBB", round(a*4), round(b*4), round(h*4),
                                                  round(w*4) + (128 if fir else 0))))
    return sorted(groups, reverse=True)


if __name__ == "__main__":
    url = USGS + "?f=image&bbox=473976,4425648,475512,4427184&bboxSR=32613&imageSR=32613&format=jpg&size=1536,1536&compressionQuality=94"
    cliffs = Image.open(cached(url, "flatirons.jpg")).convert("RGB")
    assert cliffs.size == (1536, 1536)
    city = np.asarray(Image.open(OUT/"terrain-regional.webp").convert("RGB"))[:, 2304:]
    blocks = roofs(city)
    rock, clear = sandstone(cliffs)
    crowns = canopy(city, np.asarray(cliffs), clear)
    print(len(blocks), "roofs", len(crowns), "crowns")
    # Store a compact rock exposure map in the relief texture's alpha
    # channel. The 2 m sample centres match elevation-flatirons.dem.
    data = struct.pack("<II", len(blocks), len(crowns)) + rock.tobytes()
    data += b"".join(payload for _, payload in blocks + crowns)
    (OUT / "boulder.bin").write_bytes(gzip.compress(data, compresslevel=9, mtime=0))
