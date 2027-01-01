# Flagstaff Road

Run `pnpm dev` and open [the drive](http://localhost:3000/).
The browser uses local [scene assets](../../public/flagstaff). Rebuilding the
Blender scene or downloading the survey is optional for web development.

Select **Play** to drive the B5 from Baseline Road near Gregory Canyon,
across the 7,843 ft high point to the Walker Ranch Loop entrance, 7.35 mi
from the start. See the [controls and course shortcuts](../../docs/drive.md#controls),
[chassis model](dynamics.md) and [powertrain calibration](powertrain.md).
The [original drive](https://www.youtube.com/watch?v=tR_hP69zfBI&t=507s)
continues on Flagstaff Road past the turn for Flagstaff Summit Road.
The [downhill reference](descent.md) follows Flagstaff Road from Realization
Point toward Boulder. Its course percentages decrease.

## What the model measures

One unit equals one metre. The [road alignment](route.md) follows the county
centreline fitted to the [USGS bare-earth survey](elevation.md). The digital
elevation model has one-metre spacing along the entire route. [Terrain](terrain.md)
detail decreases towards the horizon. The [canopy inventory](forest.md) estimates
crown locations and dimensions from the laser returns.

The [initial observations](../../public/flagstaff/stations.json) and
[second survey](observations-2.json) link video time
to geographic position, estimated bearing and elevation. The Blender reference
camera follows the measured route. The game's [chase camera](../../components/flagstaff/chase.ts)
follows the actual vehicle, with a boom that clears terrain and nearby
obstacles. The final reference frame is at
[19:28](https://www.youtube.com/watch?v=tR_hP69zfBI&t=1168s), near
39.953721° N, 105.337525° W.
The lens, individual trees and buildings, width and wear of the road, weather
and lighting are visual estimates. The 6–40 m search radii guide further
alignment work. The video has no GPS track for independent validation.

To increase temporal resolution, run `python3 scripts/flagstaff/video.py --plan 5`.
The output proposes intermediate frames for inspection. Follow the
[matching guide](video.md) to verify landmarks, revise [video.csv](video.csv),
regenerate the stations and rebuild the camera animation. The original film
stays on YouTube. The scene follows the road continuously through the sunrise cutaway.
The [timeline](../../components/flagstaff/timeline.ts) uses monotone cubic Hermite
interpolation and comes to rest at the sign. The timeline remains a reference
for offline comparisons. In play the wheels determine motion. The [course
slider](../../components/flagstaff/course.ts) uses distance between the
first and last surveyed viewpoints.

## Rendering

- [Blender and Cycles](blender.md) provide the editable master, path-traced
  frames, camera animation, displaced pavement and exported outcrop meshes.
  [The bake](blender_bake.py) samples 128 outward rays per vertex with Blender's
  triangle acceleration structure to capture ambient occlusion on each outcrop.
- [Three.js and WebGL 2](../../components/flagstaff/viewer.ts) build the
  interactive scene from the shared data and Blender outcrops. Near rocks
  use three-axis material projection, slope-dependent snow and darkened wet seams.
  The [pavement](road.md) includes estimated crossfall, chipped road markings,
  repair seams and a variable water film. The browser approximates local
  reflections with a second camera and uses an environment probe at distance
  and on mobile.
- [Surface scans](materials.md) combine Poly Haven and Quixel sources. The browser
  keeps the desktop asphalt colour at 4K and reduces other maps to limit
  bandwidth and GPU memory. The environment probe uses [Kloppenheim](https://polyhaven.com/a/kloppenheim_05_puresky).
  The visible sky combines [Kloofendal cumulus](https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky)
  and high wisps from [Rocky Ridge](https://polyhaven.com/a/rocky_ridge_puresky).
  Both CC0 layers move on the game clock. The low clouds scatter sunlight
  and moonlight and the star shader shares their opacity calculation.
- [Lighting](../../components/flagstaff/lighting.ts) follows the selected local
  time. Near field shadows use a filtered
  depth map snapped to the sun's image plane. The [shadow receiver](../../components/flagstaff/sunlight.ts)
  keeps contact shadows sharp and softens longer shadows. Before the local
  map ends, shade blends across all six edges into a projection of the
  surveyed crowns onto the hillsides. The wet road and the driver share the
  current frame's shadow map. Beyond that map, the original transmission
  atlas blends into samples of canopy density along the new light direction.
  Two dipped beams share a single depth projection. [The atmospheric pass](../../components/flagstaff/atmosphere.ts)
  traces parallel sun rays over the 8 m elevation grid and samples the shadow
  volume along each view ray. It combines single scattering, distance and
  elevation dependent haze, screen-space contact shading and ACES tone mapping.
  The browser uses rasterization. Foliage geometry and shading differ from Cycles.

### Local light and reflections

The [Afterlight lighting study](https://developers.openai.com/blog/building-afterlight-with-astra)
separates static surface information from light that changes with the view.
Flagstaff also has a moving sun. The distant pine atlas stores diffuse
colour and self-shading. The vertex shader samples the ridge shadow map
and projects the current light direction onto each crown.

The [ground probe](../../components/flagstaff/ground-bounce.ts) caches
material estimates, slope and canopy cover on a three-metre grid around
the car. It weights them by distance and illumination to estimate a single
diffuse bounce from nearby snow, soil and asphalt. After dark, three patches
along the dipped beam approximate spill onto road cuts and trunks. They
account for changes of grade, but can miss narrow obstructions. The
directional shadow pass pauses when both sun and moon are dark.

The [car probe](../../components/flagstaff/car-probe.ts) samples the hillside
and pine skyline in 48 directions. Paint and glass reflect that skyline,
which omits small objects and buildings. On phones, wet pavement uses
the surveyed canopy to attenuate reflected sky. Both effects reuse scene
data without another camera pass. The chipped paint mask also controls
how lane markings return light toward the headlamps.

### March 13 sky

Run `uv run scripts/flagstaff/sky.py` to regenerate the two sky data files.
The game uses the course vicinity at 39.997° N, 105.30° W, elevation 1,900 m.
[Daylight saving time began on March 12](https://www.timeanddate.com/time/change/usa/denver?year=2023).
The time slider uses MDT (UTC−6) regardless of the browser's location.
PyEphem supplies topocentric geometric directions at ten-minute intervals.
The game interpolates those unit vectors and uses the Sun's direction to
light the Moon. The previous 100° azimuth pointed east. Taking the evening
solution for its 14° elevation gives 17:47 MDT, an estimate of the light
level rather than a recorded timestamp. The unobstructed sunset is about
19:06 MDT, consistent with [NOAA's Boulder table](https://psl.noaa.gov/boulder/boulder.sunset.html).
The elevation grid determines when the surrounding mountains cut off sunlight.

The [star field](../../components/flagstaff/stars.ts) uses positions, visual
magnitudes and colour indices from the [Bright Star Catalogue, 5th revised
edition](https://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=V/50)
(Hoffleit and Warren, 1991), via VizieR, CDS, Strasbourg, France. The
3,067 stars brighter than magnitude 5.7 that rise here rotate about the
local celestial pole at the sidereal rate. Play advances the clock at twice
real time. The time slider sets it directly. Atmospheric refraction and
changes in the observer's latitude and longitude along the route are omitted.
Exposure, light intensities and beam patterns are visual estimates.

The [cloud model](../../components/flagstaff/clouds.ts) integrates a periodic
wind schedule from the selected time. The low and high layers complete eight
and eleven turns per game day. Wind peaks at 15:00 and 13:00 respectively.
The selected radii and wind speeds are artistic estimates. Each sky ray
intersects the two shells at a different distance so the layers shift
relative to each other. The original photographic coverage confines a
32 KiB, repeating 3D moisture texture. Three samples through the lower shell
estimate extinction and scattering. One sample toward the sun or moon
estimates self-shadow. The higher cirrus uses a thin veil. Clear regions
skip the volume samples. All of this shares the existing sky pass.

### Startup and movement

The [rendering pipeline and review](rendering.md) covers frame budgets, the four scenery inspections, measured costs and hardware validation.

The page and renderer use the same [asset list](../../components/flagstaff/assets.ts)
and screen criteria. The browser starts the selected maps, meshes and survey
files alongside the viewer bundle. It decodes the images concurrently and uses
[Three.js texture initialization and shader compilation](https://threejs.org/docs/pages/WebGLRenderer.html)
before opening the home menu. A preparation render binds off-camera objects,
signs and depth materials. The [WebGL upload guidance](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices)
explains why moving uploads outside the draw loop helps avoid stalls.
This costs some initial load time and increases initial GPU memory use.

The four Blender rock meshes share a resident inventory of transforms.
Each camera gets a visibility test, including the reflected view on wet
asphalt. Blocks retain their surveyed size and fade at long range. Trees
outside the driver's frame still contribute shadows and reflections.
Terrain, grass, gravel and contact shading update existing buffers and
textures around the camera as it moves. Their detail levels remain
dependent on distance.

URL parameters are applied at load. For example, open a
[wet bend](http://localhost:3000/?m=2499&wet=0.74) or the
[aspen grove in higher sun](http://localhost:3000/?m=8170&azimuth=128&altitude=25).

| Parameter | Meaning | Default |
| --- | --- | --- |
| `fps` | Set to `1` for consecutive draw cadence and p95 frame interval while driving | off |
| `m` | 3D metres from the first row of the road geometry, including the approach before the video | 120.152 |
| `model` | `s4` for donor bodywork or `scan` for the earlier car | A4 |
| `parts` | Comma-separated donor groups, e.g. `Front,Rear,Rolling` | none |
| `wet` | Surface wetness from 0 to 1 | 0 |
| `azimuth` | Degrees clockwise from grid north | 243.1 at 16:47 MDT |
| `altitude` | Solar elevation in degrees, clamped to 1–89 | 24.7 |

For a fixed-direction study, supplying either angle overrides the initial
sun. The legacy pairing of 100° and 14° fills a missing angle in these links.
Moving the time slider returns control to the March 13 sky.

## Regenerate the scene

Use Node 26, pnpm, uv, Python 3.10 or later, curl and ImageMagick 7 with
WebP support. Run these commands at the repository root. Data sources and
rebuild details are in the linked notes above. Some public aerial imagery
and county inventories change over time. The default build regenerates
`build/flagstaff/Flagstaff.blend`, so save hand edits under a separate name.
For the shipped game textures, follow the [licensed material bake](materials.md#quixel-megascans)
in place of the two texture commands below. The commands here also work
without the Fab archives.

```sh
pnpm install
uv run scripts/flagstaff/elevation.py
uv run scripts/flagstaff/elevation_relief.py
uv run scripts/flagstaff/route.py
python3 scripts/flagstaff/video.py
node scripts/flagstaff/signs.mjs
sh scripts/flagstaff/terrain-imagery.sh
uv run scripts/flagstaff/boulder.py
uv run scripts/flagstaff/forest.py
uv run scripts/flagstaff/asset_bough.py
uv run scripts/flagstaff/asset_rocks.py
node scripts/flagstaff/materials.mjs
curl -fsSL https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/kloppenheim_05_puresky_4k.hdr -o build/flagstaff/sky.hdr
curl -fsSL https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/kloofendal_48d_partly_cloudy_puresky_4k.hdr -o build/flagstaff/clouds.hdr
curl -fsSL https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/rocky_ridge_puresky_4k.hdr -o build/flagstaff/cirrus.hdr
node scripts/flagstaff/sky.mjs
uv run scripts/flagstaff/blender.py --width 1440 --samples 12 --frames 1,2,4,11,33,34,54,84,93,107,123,146,148,150
uv run scripts/flagstaff/blender_verify.py --wet 33
```

The [county sign inventory](https://amsagsprod1-bouldercounty.msappproxy.net/server/rest/services/PW/publicTransportation_Signs/FeatureServer/0)
provides the physical records for [signs.mjs](signs.mjs). Compare panels,
supplementary arrows and directions with the footage after changing the alignment.

## Validate and render

Run the following checks against the local assets.

```sh
pnpm type-check
pnpm lint
python3 scripts/flagstaff/video.py --verify
uv run scripts/flagstaff/elevation_check.py
uv run scripts/flagstaff/route.py --check
uv run scripts/flagstaff/forest.py --check
node scripts/flagstaff/materials.mjs --check
pnpm test
```

With the local server running and Chrome installed, run the browser checks
in a second terminal. Change `FLAGSTAFF_URL` if using a different port.

```sh
export FLAGSTAFF_URL=http://localhost:3000/
node scripts/flagstaff/check.mjs
node scripts/flagstaff/materials-seek.mjs
node scripts/flagstaff/mobile-materials-check.mjs
node scripts/flagstaff/mobile-pacing.mjs --stress
node scripts/flagstaff/shadow-check.mjs
node scripts/flagstaff/uphill.mjs 1144 7254
node scripts/flagstaff/profile.mjs desktop
node scripts/flagstaff/profile.mjs touch --mobile
FLAGSTAFF_URL="${FLAGSTAFF_URL}?wet=0.74" node scripts/flagstaff/profile.mjs wet
node scripts/flagstaff/review.mjs --poster
```

The checks cover placement in both directions, driving, switching parts,
keyboard controls, narrow phone layouts and repeatability. The
[50 mph uphill replay](rendering.md#foliage-at-50-mph) checks vegetation
capacity and resource use on the move. The mobile material
check simulates empty bitmap uploads and measures pine foliage, car paint and
asphalt detail at 2.38% of the drive. The final command writes one still per
observation, checks for blank or duplicated views and builds
`build/flagstaff/review.html` and `build/flagstaff/contact.jpg`. The review
links to the matching video time, map coordinates, browser scene and available
Cycles frames. Use `--poster` only with default lighting to refresh the opening
still. The large master, source caches and local review files stay in the
ignored build directory.

The viewer tests a single pixel against cleared depth at startup. If the
GPU reports a shadow there, the shader filters raw depth comparisons on a
4×4 mobile or 5×5 desktop grid. The hardware path uses a fixed disk of
bilinear comparisons. Both anchor the filter in light space. Run the shadow test
with `--raw-depth` to simulate a failed comparison. It verifies the beam at
4% with the lights on and off and checks that the same frame returns after switching
between noon, a moonlit drive and a moonless drive at different stations.
At 8.55% it holds the camera still and adds 20 cm to the terrain shader's
viewing distance to catch any sudden change in grass coverage near the car.
It then holds eleven viewpoints still and shifts the light's coverage
one metre at a time. It counts pixels whose mean absolute RGB change exceeds
10 or 30 levels out of 255. A hard cutoff appears as a strip of abrupt changes.
The profile records WebGL calls across the route and during 240 short
steps in four stretches. It rejects late downloads, image uploads, program
creation, first shader draws and new graphics buffers. Use `--tour` for
eight longer stretches from the lower pines to the gravel road. It reports
the initial jump separately from 319 consecutive 32 cm steps in each
stretch. Pass `--baseline` to record an earlier
renderer without enforcing those limits. Reports go in `build/flagstaff/opt`.
Use the same production server, viewport and device for timing comparisons.
The mobile option emulates touch and a smaller viewport on the host GPU.
Add `--retina` for the desktop pixel budget, `--wet` for the wet-road
reflections or `--night` for dipped beams. The same flags work in
`detail.mjs`. Use `--fixed` there to freeze wind and the game clock while
capturing a sequence of stations. Crop coordinates are screenshot pixels.

For a matched visual review, run the two production builds on separate
ports. Run both captures from the updated repository. The first command
records the reference, so keep that capture until you choose a new baseline.

```sh
FLAGSTAFF_URL=http://127.0.0.1:3079/ node scripts/flagstaff/detail-review.mjs before
FLAGSTAFF_URL=http://127.0.0.1:3077/ node scripts/flagstaff/detail-review.mjs final
```

Open `build/flagstaff/opt/flagstaff-comparison.html` in a browser. The
12 views cover the [route details](rendering.md#quixel-environment-review)
in daylight, on a wet bend and at night. Press **Z** for a 200% crop,
**R** for Retina and **L** to cycle through the views every five seconds.
Drag the divider or press **B**, **A** or **S** for before, after or split.
Dragging pauses the loop. To keep an intermediate set, replace `final`
with a name such as `trial` and open the file with `?set=trial`. Running
`detail-review.mjs` without a name only refreshes the viewer. The captures
stay in the ignored build folder and never enter the game bundle.

For the [March vegetation review](rendering.md#march-vegetation-review),
use `--march before` and `--march final` in the two commands above. Open
`build/flagstaff/opt/march-comparison.html` for the twelve additional
views of the shoulder, thickets, tree crowns and thawing ground. The two
galleries keep separate sets of captures.

For the cabin, run the same comparison commands with `--cabin before`
and `--cabin final` and open `build/flagstaff/opt/cabin-comparison.html`.
Both versions need the seven [inspection cameras](../../cars/1998b5a4/app/b5/inspection.ts).
Open the [driver's footwell](http://127.0.0.1:3077/showroom?detail=Sill)
or [passenger seat](http://127.0.0.1:3077/showroom?detail=Seat) in the live
showroom to change the viewing angle. The other presets are `Cushion`,
`Wheel`, `Door`, `Carpet` and `Pedals`. For an in-game check, append
`--driver` to `profile.mjs` or `detail.mjs`.

Run `node scripts/flagstaff/cache-check.mjs` against a fresh production
build (`pnpm build`, then `pnpm start`). Repeat with `--mobile` to check
the smaller maps. The test opens the showroom, returns to Home and visits
the drive again with Chrome's HTTP cache enabled. It checks that the model,
upholstery and wheel poster transfer once, that all 51 scene files transfer
zero bytes on the second drive and that the loader reaches 100%. The loader counts
decoded bytes for the driving assets. The optional showroom poster preloads
separately. Each file has its own content hash, including the landscape,
sky, star catalogue, survey and all six wheel poster variants.
Only URLs matching the current file and hash receive the immutable header.
Rebuild after changing public assets. Development URLs stay unversioned.

## Second-pass comparison

After a review run, open the local gallery at
`build/flagstaff/pairs/index.html`. Use the arrow keys to move between 75 pairs, or press End
to see the Walker Ranch Loop stop. The comparison selector switches
between the video and the earlier render on the left. Overlay mode
lets you drag the boundary across either pair.

The private working set lives in `build/flagstaff/pairs`. It includes
paused player screenshots of the [drive by Nick Sangetta](https://www.youtube.com/watch?v=tR_hP69zfBI)
for visual comparison. Keep those images out of public assets.
The first 74 earlier renders share the revised map stations. The last
earlier render ends about 5 m before the current stop. Camera direction,
framing, light and geometry can all change between revisions.

To repeat the comparison on the same working set, run these commands
with `FLAGSTAFF_URL` set as above.

```sh
node scripts/flagstaff/review.mjs --after
node scripts/flagstaff/review.mjs --mobile
node scripts/flagstaff/compare.mjs
```

For another revision, save a new baseline with `review.mjs --before`
on the earlier site before editing. This overwrites the earlier images.
Provide one reference view per observation in `reference/001.jpg`
through `reference/075.jpg` and the displayed player times in seconds
as an object keyed by those three-digit IDs in `inspection.json`.
The comparison script verifies times, positions and frame uniqueness,
then builds five contact sheets, an interactive viewer, a side-by-side
`walker.jpg` and `comparison.json`. The optional mobile run captures the
same viewpoints at 390 × 844 CSS pixels with touch emulation and DPR 2.
The viewer links to the portrait frame for each matched pair.
It measures absolute RGB differences on an 8 × 5 grid covering the top
five sixths of the image to exclude player controls. This is a coarse
overall colour check. Camera alignment, weather, shadows and moving
vehicles all affect it. Use the paired images to assess geometry.
