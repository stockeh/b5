# Flagstaff terrain

## Rebuilding

Run these commands at the repository root.

```sh
uv run scripts/flagstaff/elevation.py
sh scripts/flagstaff/terrain-imagery.sh
uv run scripts/flagstaff/boulder.py
```

The imagery script requires curl and ImageMagick 7 with WebP support. It requests
unlabelled aerial photographs from [USGS The National Map, Imagery Only](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer).
USGS updates this service periodically. The JPEG files in the repository preserve
the version used for this scene. The script also produces lower-resolution WebP
copies for mobile devices.

## Coordinates and resolution

The rendering origin is UTM zone 13N at E 475000, N 4430000. Subtract 475000
from easting for X and subtract northing from 4430000 for Z. One world unit
equals one metre. Y is elevation in metres relative to NAVD88.

| Aerial photograph | X limits in metres | Z limits in metres | Desktop dimensions |
| --- | --- | --- | --- |
| terrain-near.jpg | −1664 to 1280 | 896 to 2944 | 2944 × 2048 |
| terrain-west.jpg | −6144 to 0 | 1536 to 8192 | 2304 × 2496 |
| terrain-far.jpg | −16384 to 16384 | −14336 to 18432 | 2304 × 2304 |
| Boulder inset | −128 to 4992 | −1536 to 3584 | 1792 × 2304 |

The imagery script packs the far tile and the Boulder inset into a single
4096 × 2304 atlas called `terrain-regional.webp` to fit the WebGL 2 limit
of 16 texture units on the test devices. The inset comes from a two-metre
orthophoto. Blender uses the separate square far image.

### Boulder and Chautauqua

[boulder.py](boulder.py) reads active [City of Boulder building footprints](https://gis.bouldercolorado.gov/ags_svr3/rest/services/pw/BuildingFootprints/MapServer/0).
The longest wall determines orientation, the surveyed area scales the box
and `BLDGHEIGHT` supplies feet above ground. Missing heights, gables,
roof finishes, tree species and illuminated windows are estimates. Selection
by apparent size keeps 7,478 roofs including the Chautauqua Auditorium
and the large campus buildings. The viewer draws fewer small roofs on mobile.

The builder caches raw survey pages and one aerial tile under
`build/flagstaff/horizon`. The gzip payload in `boulder.bin` starts with two
little-endian 32-bit counts, a 768 × 768 exposure mask, nine bytes per roof
and six bytes per [distant crown](forest.md). The viewer reads local files
only. The 32 m DEM supplies reservoir outlines and three elevation profiles
between 10 and 16 km for the low eastern horizon.

### The Flatirons

The USGS one-metre elevation tile also supplies a two-metre grid from
X −1024 to 512 and Z 2816 to 4352. A fixed mesh holds the three silhouettes
as the camera moves. It samples every two metres near the First Flatiron
on desktop and every four on mobile. The relief atlas carries normal,
occlusion and exposed rock data. The aligned aerial and hand-traced
outlines distinguish the shaded side of each slab from pine forest.
The [city trail photo](https://bouldercolorado.gov/trail/1st2nd-flatiron)
informs the exposed edge and snow in the cracks.

The First Flatiron bears about 204° from the start. Look left from the
westbound car to see all three profiles. At 15% it bears about 182°,
almost directly ahead uphill. The other two overlap behind it.
See the [descending viewpoints](descent.md) for the opposite approach.

For the original elevation cell sizes, source tiles and coverage, see the
[elevation notes](elevation.md) and [grid metadata](../../public/flagstaff/elevation.json). The one-metre corridor
uses the USGS CO_DRCOG_2020_B20 bare-earth DEM. The wider terrain uses eight-
and 32-metre grids. Each grid's X and Z are the centre of its first sample.
The aerial bounds above refer to the outer edges of the images.

## Rendering

[terrain.ts](../../components/flagstaff/terrain.ts) builds nested grids around
the car. The finest mesh samples every half metre to accommodate the road
cross-section. The extra samples interpolate the one-metre observations. Each
ring doubles the sampling interval and blends into the next ring at its edges.
When the car moves, each ring reuses the overlapping part of its survey.
All vertices in the outer third of a ring carry their destination on the next
coarser mesh. The colour and shadow passes both interpolate position and
surface values from the same vehicle position. This keeps the
surface continuous while the underlying arrays move by whole grid cells.

[terrain-grade.ts](../../components/flagstaff/terrain-grade.ts) grades the
roadbed 18 cm below the centreline and applies the [estimated crossfall](road.md).
The shoulder meets the terrain 4.4 m from the centreline. Near the camera the
grade blends into the original DEM by 6 m. Coarser grids allow an extra uphill
clearance proportional to their sample spacing to reduce pavement clipping.
`triangulatedHeight` returns the height of a half-metre triangle near the
camera and can also supply its X and Z slopes to ground flat leaves and
stones. Callers can include the scan's displacement in each vertex height.

[terrain-relief.ts](../../components/flagstaff/terrain-relief.ts) recovers
short ledges on the east face and the Walker Ranch hillside from the one-metre
grids. It packs their normals, three scales of concavity and local roughness
alongside the eight-metre regional relief in a single texture at load time.
Changing the sun direction relights the slope. The aerial photographs retain
some of the shadows and leaf cover visible at capture. The shader uses local
contrast to recover the pattern of tree crowns in shaded parts of the canyon.

The [terrain shader](../../components/flagstaff/terrain-material.ts) blends
[scanned surface materials](materials.md) according to slope and exposed
rock, with projected canopy shadows and local occlusion around tree trunks.
The canopy inventory controls the colour of fallen needles and melting tree
wells, while mineral stains follow the scanned rock grain. Near the horizon
the terrain ends at 12.5 km, beyond the point where haze becomes opaque.
Snow patches estimate March conditions from elevation, aspect, shelter
and the [drive reference](video.md). The melt line uses the graded mesh slope
and world-space drift pattern. The pixel footprint softens its edges as
they recede. At Walker Ranch the path and snowbanks
are fitted to the final views by projecting image positions onto the DEM.
These are visual estimates. The ground normal texture stores the luminance
of a two-metre scanned mat of withered grass in its alpha channel. This gives
the frost a fine weave without consuming another texture unit.

## Distant Lush Grass

[Distant Lush Grass](../../components/flagstaff/distant-grass.ts) shades the
open foothills and Walker Ranch pasture in the existing terrain pass. The
aerial photograph locates clearings. The grass fades in from 12 to 48 m
among the roadside blades and fades back into the photograph between
1.05 and 2.25 km. Snow, tree cover, rock and the road reduce its coverage.

Two wind-aligned projections of the loaded sod and withered grass scans
give the slopes broad swaths and finer clumps. Both stay fixed in world
coordinates across terrain rings. The shader includes the bend of each
swath when filtering the scans, so a distant slope can lose fine detail
without moving the clumps. No extra texture, draw or streamed tile is needed.

Check the chase view at 11,825 m and look right from the hood at 11,880 m
at noon, 15:00 and 17:30. [The seek check](materials-seek.mjs) revisits
the bend from both directions on desktop and compact displays.

## Checking for pavement buried by terrain

Run `node scripts/flagstaff/terrain-check.mjs` under Node 26. This checks
the desktop and mobile meshes at each [mapped viewpoint](../../public/flagstaff/stations.json)
and its [added observations](observations-2.json).
At one-metre intervals up to 80 m ahead, it casts vertical rays through the
centreline and both stripe positions to verify the terrain falls below the
banked road profile. It also checks for flipped triangles in the four nearest
rings. At every fifth viewpoint the test shifts the eye 0.4 mm across grid
boundaries along both axes. A height jump of 1 mm or more on the first five
rings fails the test. The check models the shader's mesh interpolation and
excludes the final scanned displacement. Inspect the
[rendered views](check.mjs) for effects farther away and at the gravel edge.
