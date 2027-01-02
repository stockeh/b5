# Flagstaff Road rendering and performance review

The priority is a stable view down the road. A tree that appears 150 m ahead can distract the driver even if every frame met its budget. Check both the frame intervals and what changed between consecutive images.

## From survey to screen

| Stage | Techniques in use |
| --- | --- |
| Survey and reference | The [route](route.md) fits the county centreline to the USGS bare-earth elevation model. Local UTM coordinates are in metres. One-metre samples cover the driving corridor, with coarser relief and orthoimagery beyond. Laser returns estimate canopy height and crown locations. Two sets of video observations supply 150 reference stations. |
| Authoring and baking | The [Blender master](blender.md) uses a reference camera, displaced pavement and Cycles for offline comparisons. Four exported rock meshes carry occlusion baked from 128 rays per vertex. The browser rasterizes the scene in Three.js and WebGL 2. |
| Materials and memory | [Poly Haven and Quixel scans](materials.md) supply colour, normals, occlusion, roughness and height. Offline processing packs channels and prepares WebPs including mobile sizes. The renderer uses texture arrays, mipmaps, anisotropic filtering and separate colour and data handling. The game and showroom reuse the decoded car assets. |
| Road and landscape | [Road grading](road.md) handles crossfall and junctions. Markings, chips, repairs, gravel, wetness, parallax and tire marks add local detail. [Nested terrain grids](terrain.md) start at half-metre spacing, reuse overlapping samples and morph into coarser rings. Rock projection follows three axes. Slope, elevation, aspect and shelter govern snow. |
| Vegetation | [Seeded instancing](forest.md) varies nine pine forms. Shared branch geometry gives way to 72 directional profiles with complementary coverage masks. Cutout sprays, ground contact, tree wells, projected crowns and distance fades preserve the shape of the forest. Grass and litter follow ground triangles. |
| Light and reflections | The [sky and lighting](README.md#rendering) use local solar and lunar positions, stars, layered clouds, skylight, bounce and a prefiltered environment probe. A snapped filtered shadow map blends into canopy shade. The headlamps share one depth projection. Paint reflections, cockpit mirrors and desktop wet-road reflections use different view budgets. |
| Frame composition | The viewer limits the draw buffer to 1.2 megapixels on mobile and 3.35 on desktop, with a maximum pixel ratio of two. Mobile prefers 2× MSAA when colour and depth support it. High dynamic range depends on floating-point render target support. A shared [atmosphere pass](../../components/flagstaff/atmosphere.ts) uses depth for contact shading, terrain shadows, scattering, haze, snow mist and camera motion blur, then maps the result to display colour with ACES. Wheel blur uses wheel speed. |
| Car and controls | The GLB assembly uses shared finishes, Meshopt simplification with locked borders, opaque geometry batching within rigid parts, animated gauges, suspension, wheel options and detachable parts. [Vehicle dynamics](dynamics.md) and the [powertrain](powertrain.md) run at a fixed 240 Hz with pose interpolation. Input timing, collision-aware chase camera, hood and cockpit views, touch controls, and the minimap follow the drive. A spatial mixer positions exhaust, intake and road noise with gain fades and a shared limiter. Parked scenes can stop redrawing. |

## What changed

**First use.** The viewer already preloaded the selected assets, decoded images concurrently and invoked [Three.js asynchronous compilation](https://threejs.org/docs/pages/WebGLRenderer.html#compileAsync). Some desktop draws still had zero triangles and some visibility callbacks emptied the instance list. [Startup](../../components/flagstaff/lighting.ts) now exercises real geometry in a tiny scissor region, including initially empty effects, distant plants and depth variants. It restores callbacks, draw ranges and counts before showing the scene. This trades some startup work for fewer first-use stalls. See [WebGL upload and shader guidance](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices).

**Per frame.** Reject terrain patches outside the main camera while retaining coverage for other passes. Draw the road early so covered ground can fail the depth test. Reuse the contact map while its texel grid and view stay stable. Recheck when the camera, lens or mirror needs it. Stagger distant forest updates, reuse grass slots, upload changed ranges, skip covered atmospheric samples and cache minimap paths. These changes target work that otherwise repeats at every refresh.

### Four 200% reviews

For each pass, lock station, lens, camera, weather, time and device profile. Double the captured pixels with nearest-neighbour sampling after rendering so the comparison keeps the same field of view and detail thresholds. Check silhouettes, gaps, floating geometry, repeating patterns, sparkling edges and moving transitions. Keep the survey, palette and existing material sources. Prefer stable world coordinates, filtered detail, matching shadow coverage and shared buffers. Repeat with a nearby view, then check the moving camera and profile again.

| Area | Finding and revision |
| --- | --- |
| [Forest](../../components/flagstaff/forest.ts) | At 7,970 m a line of bare aspens vanished past 175 m. A lighter model preserves the branching silhouette and fades from 260 to 335 m. Padded, staggered atlas updates retain coverage while moving. |
| [Verge](../../components/flagstaff/verge.ts) | The 8.55% shoulder exposed gaps around the bases of tufts. The main clump now has 19 blades on mobile and 32 on desktop, up from 15 and 26. Simpler strips, a staggered fade and fixed roots keep the bank grounded. The tallest tips move about a centimetre during active frames. Reduced motion disables the breeze. |
| [Soil and snow](../../components/flagstaff/terrain-material.ts) | Review at 5,000 m and the upper snow line showed flat dirt and small, unstable patches. Existing height and occlusion detail breaks up the surface. Filtering softens detail as it becomes smaller than a pixel. |
| [Rails](../../components/flagstaff/rails.ts) and [stone](../../components/flagstaff/rocks.ts) | Checks at 570, 2,184 and 2,427 m exposed smooth zinc, repeated weathering and soft rock grain. Shared rail geometry, surface pitting, joint detail and finer granite relief use the existing colours. Welding duplicate rock vertices kept the original triangles. |

## Local measurements

Against revision `f9ea135`, using production builds and GPU-enabled headless Chrome on the same Mac. The accelerator replay runs from 573 to 638 m. Desktop uses 1440 × 850. Touch emulation uses 390 × 844 CSS pixels at DPR 2 with a 744 × 1611 draw buffer. These are individual runs. Uncapped throughput measures browser headroom on this Mac and cannot predict iPhone FPS.

| Measurement, before → after | Desktop | Touch emulation |
| --- | ---: | ---: |
| Normal cadence on bend, FPS | 60 → 60 | 60 → 60 |
| Normal p99 interval, ms | 16.8 → 16.8 | 16.8 → 16.8 |
| Programs first drawn on bend + route sweep | 10 → 0 | 1 → 0 |
| Uncapped bend, frames/s | 182 → 201 | 283 → 320 |
| Uncapped bend p95 interval, ms | 6.6 → 6.4 | 4.2 → 3.9 |
| Buffer updates across 240 fixed steps, MB | 231.4 → 211.4 | 59.8 → 53.6 |
| Submitted vertex/index count across those steps, billions | 3.04 → 2.77 | 1.15 → 1.09 |
| Uncapped median jump between reference stations, ms | 23.2 → 24.4 | 9.8 → 10.5 |

Large jumps still rebuild local scenery. The added coverage costs time on those jumps. Startup varied between runs, with one uncapped touch run rising from 2.40 to 3.01 s. Neither figure is a network load forecast. In separate macOS WKWebView runs the optimized bend averaged 60 FPS at 2382 × 1406 and at phone size, both with 19 ms p95. Both used the Mac GPU.

### Reproduce

Run `pnpm build` and `pnpm start`, then in a second terminal run the following. Use `FLAGSTAFF_URL` to point at a different local server. Captures and reports go to `build/flagstaff/opt/`.

```sh
node scripts/flagstaff/profile.mjs desktop --bend
node scripts/flagstaff/profile.mjs touch --mobile --bend
node scripts/flagstaff/profile.mjs night --mobile --bend --night
node scripts/flagstaff/profile.mjs headroom --bend --uncapped
node scripts/flagstaff/detail.mjs shoulder 593 675 1100 5000 --crop=780,150,560,420
node scripts/flagstaff/detail.mjs snow 7970 8170 --mobile --crop=0,440,620,480
```

The profiler checks late asset downloads, shader first draws, graphics allocations and image uploads. Its sweep visits the remaining 149 reference points. The short steps cover four stretches at 21 cm intervals. The [broader checks](README.md#validate-and-render) exercise collision, terrain, mobile texture fallback, shadow continuity and camera changes.

## Mobile pacing at 7.50%

The [7.50% bend](http://localhost:3000/?m=1007.25155&fps=1) is 1,007.25 m into the survey. The portrait chase view at 402 × 874 CSS pixels and DPR 3 submitted 1,106,080 triangles in 415 calls before the sign and car changes. After that first optimization it submitted 983,644 triangles in 380 calls. The nine matched camera and lighting views at this bend showed no pixel changes from those geometry optimizations.

The [mobile controller](../../components/flagstaff/render-scale.ts) watches consecutive active draws. It ignores pauses, seeks and the worst interval in each measurement window. Persistent missed refreshes reduce the linear resolution of the 3D canvas to 87.5%, 75% or 62.5% of its starting budget, with a floor of one pixel per CSS pixel on phones. The lowest step shades about 61% fewer pixels. Text, input handling, simulation and draw distance stay unchanged. Stable pacing allows a recovery attempt after six seconds. A failed attempt increases the delay. The renderer also reuses the directional shadow texture while the stopped car and light move less than a fraction of a shadow texel.

Run `node scripts/flagstaff/mobile-pacing.mjs --stress` to force slow callbacks in Chrome, check the scale and viewport, then release the delay and verify recovery. Omit `--stress` to measure an ordinary hold and launch. This test exercises the controller on the host GPU. A phone can also be limited by browser scheduling, CPU time or heat.

## Six material reviews at 200%

For each view, lock the scene time, station, camera position, lens and aim. Capture the earlier renderer and the revised renderer at 1600 × 900 on the same GPU. Compare a 640 × 360 crop at double size with nearest-neighbour sampling. Repeat from a nearby angle, check motion at half-pixel steps and return to the original station. Keep inspection images outside the game build.

| Area | Inspection and changes |
| --- | --- |
| Bark | Repeated checks on the same ponderosa and aspen from 7.2 m made both trunks visible in the original frame. Close the pine texture wrap on whole repeats, carry normals across the seam and use the existing packed surface scan to catch light along bark plates. Aspen scars and horizontal lenticels follow the trunk. |
| Branches | Restrict clearance fading to the chase camera. Narrow the transparent area around needle clusters, connect forks and shade transmitted light with the incident shadow. Only the tips move. Nearby sprays collapse onto their parents at a distance and reduced motion keeps tips still. |
| Road | Check the dipped beam, worn centreline and a repaired patch. Blend the fine normal towards the road profile under grazing headlights, retain daylight relief, vary the worn seal edges with the scan and shorten parallax traces as relief diminishes. |
| Rock and snow | Check steep faces, horizontal undersides and snow shelves. Project the scan across the overhang, vary the fractures, match thin placements to a suitable existing mesh and check contact against the same triangles used by the ground. |
| Body | Inspect the pearl finish at sunset, in shade, at both rear quarters and across the wheel arch. Separate the broad mica reflection from the sharp clearcoat. Filter flakes and surface texture before they become subpixel. Carry the same enamel across the bumper and door pulls, with curved shading normals on the lever faces. |
| Lamps and wheels | Check front projector rims, rear prisms, rubber, machined braking surfaces and all three wheel sets. A 0.125 mm error bound preserves the rolled projector ring. Rear chase culling still skips those parts. Local hub coordinates keep wear concentric through steering, spin and suspension travel. |

The glass and clearcoat use the moving lower cloud bank in the same sky projection as the driver. A 512 × 128 filtered copy of the decoded sky occupies about 341 KiB with mip levels. It replaces a fixed environment reflection for the sharp lobe. A 4 KiB CPU mask samples the sun direction once per frame. It transfers some direct light into diffuse fill, with up to 34% less direct light under the densest banks. This approximates cloud shade around the vehicle. It does not compute separate cloud shadows for every point on distant hills. There is no extra sky download, camera, volume march on the car or scene pass.

### Cost of the material pass

Compare the revised renderer with `c1d73f8` on the same Mac. At 7.50% in the daytime chase view, the portrait profile submitted 985,000 triangles in 380 calls, up 0.14% in triangles with the same calls. Desktop submitted 3,504,958 triangles in 460 calls, down from 3,509,620 with the same calls. The physical iPhone is still an open test.

| Production check | Desktop | Touch emulation |
| --- | ---: | ---: |
| macOS WebKit mean FPS at 7.50%, holding, moving, holding again | 60 / 59.97 / 60 | 60 / 60 / 60 |
| macOS WebKit p95 interval in each phase | 18 ms | 18 ms |
| Chrome uncapped 4% bend, frames/s before → after | 191 → 200 | 330 → 319 |
| Chrome uncapped 4% bend, p95 interval before → after | 6.9 → 6.5 ms | 3.8 → 4.0 ms |
| Chrome first shader draws after warmup on bend and sweep | 0 | 0 |
| Chrome scene responses before → after | 49 → 49 | 49 → 49 |

WebKit used the host display cadence, a 2382 × 1406 desktop drawing buffer and a 742 × 1615 phone-sized buffer. Both held full render scale. Chrome used the profiler configurations above. Uncapped values measure throughput on the host GPU and can vary between runs. Neither profile transferred additional scenery bytes. Both viewport sizes reproduced identical frames at 12 stations approached in opposite directions.

A separate Chrome hold at 7.50% used the reported 402 × 874 CSS viewport with DPR 3. Across nine five-second windows after startup, each window averaged 60 FPS with p95 between 16.7 and 16.8 ms at full render scale. An artificial delay then forced the controller down to 62.5% scale. The original buffer and 60 FPS returned after the delay was removed. The acceleration check also ran at full scale.

## Quixel environment review

The first pass used nine of the [licensed sources](materials.md#quixel-megascans)
in the existing maps. Snow 02 adds one local file. The rock, ground, bark,
steel, fracture masks and pine sprays occupy existing texture slots. The
wet desktop road and the terrain each use 16 fragment samplers with both
sun and headlamp shadows active. Roadside contacts use the same map on
both sides of the pavement edge. The night exposure knee affects bright
scenery in the beam and leaves the car's lamps and dashboard alone.

The far terrain ring clips in the vertex shader once atmospheric
transmission has fallen to zero. At short distances, light shafts use
three or six shadow comparisons on desktop, keeping all twelve while
looking toward the sun. The snow material uses the projected footprint
to change scale so the snow line stays put through the transition.

For comparisons, run `detail.mjs` on the two production builds with
`--fixed`. This freezes time and wind before entering Play. Inspect at
200% and repeat with `--retina`. The latter captures a 2880 × 1700 page
with a 2382 × 1406 drawing buffer at the existing desktop pixel budget.

| Station in metres | What to check |
| --- | --- |
| 160, 308 | Oxidized pavement, exposed aggregate, stripe wear, dormant grass and the first flowers |
| 675, 2184 | Exposed rock, rusty lower beams, galvanized panels and post contact. Repeat 2184 with `--night` for dipped beams. |
| 2499, 2500 | Wet reflections with `--wet`, then dry evergreen silhouettes and transmitted light |
| 5000, 7370 | Thawing ground, pine bark, cloud edges and sun on melting snow |
| 8170, 8800 | Pale aspen trunks, crown coverage and granular road snow |
| 11925 | Dirt wheel tracks, pasture and distant snow patches behind the call box |

### Measurements against a0ba51c

Both versions ran locally on the same Mac. Seven separate acceleration
samples began at 308, 675, 2184, 5000, 7370, 8170 and 11925 m. Each ran
for 2.8 seconds at 1440 × 850 CSS pixels and DPR 2. These short checks
measure frame delivery and first shader use. They do not establish
sustained thermals, physical phone performance or Safari performance.

| Production check | Original | Updated |
| --- | ---: | ---: |
| Chrome at 2382 × 1406, average FPS in each sample | 60 | 60 |
| Chrome p95 frame interval across the seven samples | 16.7–16.8 ms | 16.7–16.8 ms |
| Headless WebKit 2123 at 2382 × 1406, range of average FPS | 9.0–10.9 | 10.4–18.2 |
| New shader programs during these samples | 0 | 0 |
| Chrome at 1440 × 850, 4% bend, average FPS | 60 | 60 |
| Chrome at 1440 × 850, 4% bend, p95 and p99 frame interval | 16.8 ms each | 16.8 ms each |
| Chrome uncapped through the same bend, mean of six runs | 178.4 FPS | 174.1 FPS |
| Uncapped mean p95 / p99 frame interval | 7.87 / 12.10 ms | 8.00 / 12.47 ms |
| Uncapped mean vertices submitted per frame | 10,760,409 | 10,620,046 |
| Local cold load to ready, one run | 2.46 s | 2.52 s |
| Cumulative WebGL buffer allocation through ready | 101,556,222 bytes | 99,570,700 bytes |
| Desktop scene files before HTTP compression | 44,420,879 bytes | 45,126,165 bytes |
| Compact scene files before HTTP compression | 31,931,978 bytes | 32,180,374 bytes |

The bend measurements use `node scripts/flagstaff/profile.mjs run --bend`
against each local production server, with `--baseline` for the earlier
asset inventory. Add `--uncapped` to measure spare throughput. Six pairs
with alternating run order measured 169.2–188.8 FPS originally and
165.1–185.2 FPS after the update. The mean fell by 2.4%. The buffer
figure counts `bufferData` calls in bytes. It excludes texture storage
and does not measure total GPU memory. In separate updated
runs, `--retina` averaged 59.5 FPS, `--wet --night` averaged 59.3 FPS and
`--mobile` averaged 60 FPS. All three kept p99 at 16.8 ms.

Headless WebKit ran unusually slowly in both builds. Treat this as a
comparison within that run. The earlier WebKit measurements above used a
different test. The [repeat-visit check](cache-check.mjs) recorded zero
transfer for all 50 scene files on both desktop and touch emulation.
The compact profile runs on the same host GPU.

Both the hardware and raw-depth [shadow checks](shadow-check.mjs)
passed 352 shifts per viewport. Neither path produced a change over 30
levels in the measured region. Desktop had no changes above 10 levels.
The compact profile had at most one such pixel per shift.

The [opposite-direction test](materials-seek.mjs) returned identical
desktop PNGs at all 12 stops. At 390 × 844, 11 stops matched exactly.
At 8,170 m Chrome on the M3 Max changed 44 of 987,480 RGB channel values
by one level in the translucent aspen branches. The original build also
showed this variation (36 channels by one level). At twice the pixel
density the maximum difference reached two levels in two repeat checks.
The lower half of the frame and ground cover matched. The strict test
still fails on those branch pixels. Disabling depth writes on the stems
hid the discrepancy but caused incorrect branch occlusion.

## March vegetation review

This pass keeps the surveyed trees, signs, rails and rocks in place.
Thickets and low evergreen runners follow shelter, snow cover and slope.
Stubble grows through the gravel margin in pockets, leaving the pavement,
turnouts and Walker Ranch trail clear. The ten additional
[Quixel inputs](materials.md#quixel-megascans) supply eight landscape
scans and two upholstery scans. The landscape uses the same texture
slots as the first pass.

To compare two builds, follow the [capture instructions](README.md#validate-and-render)
with `--march`. The gallery includes the opening thickets, a roadside pine
at 401 m, the meadow at 1,100 m, the gravel lip at 2,810 m, boughs at
4,750 m, scree at 5,620 m, bark and aspens at 6,980 and 8,080 m and
two thawing shoulders. It finishes with wet pavement at 11,240 m and low beams
at 11,840 m. Press **R** for Retina, **Z** for 200% and **L** to loop.

Across 150 sampled chase views, we counted grass instances within 17 m
of the camera and 4.4–6.3 m from the centreline. The counts below include
repeat sightings across views. The triangle and draw counts cover the
whole verge layer, including the new bushes and runners.

| Change from the preceding Quixel build | Desktop | Touch profile |
| --- | ---: | ---: |
| Nearby grass instances | 16,692 → 25,219 | 3,639 → 4,818 |
| Change in grass count | +51.1% | +32.4% |
| Change in verge triangles | −5.18% | −0.06% |
| Additional verge draws per view, mean | 3.51 | 1.11 |
| Stone transforms, tints and fades matched | 24,370 | 801 |
| Landscape file growth | 130,502 bytes | 18,008 bytes |

### Interior and startup

Use `--cabin` to inspect the [A4 upholstery](../../cars/1998b5a4/README.md#cabin-materials)
under the same studio lights at seven fixed angles. Leather pores, creases
and the pile around the rubber mats share a single 512 × 512 WebP. The
model and this 122,274-byte texture preload in parallel. The shared
material code also gives the three pedal faces a ribbed rubber surface.
The showroom retained 440 draws and 619,745 triangles in the cabin check.
At 1440 × 850, the biggest change in a whole-frame colour channel mean
was 1.1 levels out of 255 across six upholstery views. The pedal view
changed by up to four levels as the bright faces became rubber.
The two production cache checks measured zero bytes transferred on a
second drive for all 51 files, including the model and upholstery.

### Production checks on the M3 Max

The reference for this comparison is the preceding Quixel build, including
its first nine scans. The final build includes both the March vegetation
and the cabin. Each run of [the profiler](profile.mjs) uses a fresh instance
of Chrome. The short acceleration test uses `--bend` from 573 to 638 m.

| Chrome profile | Previous FPS | Final FPS | Final p95 | Final p99 |
| --- | ---: | ---: | ---: | ---: |
| 1440 × 850 | 60 | 60 | 16.8 ms | 16.8 ms |
| 2382 × 1406 drawing buffer with `--retina` | 60 | 60 | 16.7 ms | 16.8 ms |
| Driver and live mirrors with `--driver` | 60 | 60 | 16.7 ms | 16.8 ms |
| Wet road at night with `--wet --night` | 60 | 60 | 16.8 ms | 16.8 ms |
| 390 × 844 touch emulation with `--mobile` | 60 | 60 | 16.7 ms | 16.8 ms |

On the standard desktop run, local time to ready was 2.49 s before and
2.53 s after. The scene grew from 45,126,165 to 45,378,941 bytes on desktop
and from 32,180,374 to 32,320,656 bytes on the compact tier before HTTP
compression. Desktop buffer allocation through startup rose from
99,570,700 to 99,695,830 bytes, excluding textures.

The camera changes and bend produced no first shader draws. After the
drive, 149 jumps along the route and 240 short steps in four sections
produced no new programs, buffer allocations or image uploads. The
median desktop jump took 25.3 ms, and the median short step took 16.6 ms.
The jumps move the camera much farther than the car travels in a frame.
These runs measure short local workloads. The touch profile uses the Mac GPU.

For a longer comparison, `--tour` began at 350, 1,050, 2,760, 4,700,
6,930, 8,120, 10,470 and 11,830 m. Each stretch used one large jump
and 319 consecutive moves of 32 cm. This measures the time from a slider
input to the next observed draw at the requested location.

| Eight-section tour, 1440 × 850 | Previous | Final |
| --- | ---: | ---: |
| Median of 2,552 short moves | 16.6 ms | 16.6 ms |
| p95 / p99 | 17.8 / 18.3 ms | 17.6 / 18.0 ms |
| Slowest short move | 19.0 ms | 18.6 ms |
| Initial jump into each section, range | 51.1–58.7 ms | 51.8–59.8 ms |
| New programs and image uploads during movement | 0 | 0 |

Four pairs of `--uncapped` runs on the bend alternated the run order.
The earlier build averaged 139.7 FPS (98.3–195.0) and the final build
averaged 146.6 FPS (95.3–187.4). The run-to-run spread was much larger
than the difference between means. Mean p95 / p99 frame intervals were
12.0 / 20.0 ms before and 11.6 / 20.3 ms after. Mean submitted vertices
per frame fell from 10,617,721 to 10,473,730. The stable result here
is the 60 Hz cadence in the capped runs.

The opposite-direction replay matched at all 12 desktop stops. On the
390 × 844 emulation the strict PNG test still detects differences in the
upper aspen branches at 8,170 m. The final build changed 23 RGB values
by one level of 255 in one run. An earlier vegetation run reached three
levels. The ground and the other 11 stops matched exactly.

## Foliage at 50 mph

The comparison build is `1c32ea0`. Branches appeared to grow as the
camera approached, and whole groups of shrubs came into view together
on the snow. Both builds already had the assets in memory. See
[forest appearance](forest.md#appearance) for the changes to silhouettes,
coverage and ground contact.

Start the local server and set `FLAGSTAFF_URL` if it uses a port other
than 3000. The [uphill replay](uphill.mjs) loads local viewer code with
the server's assets. It checks for new programs, buffer allocations,
late asset requests and full vegetation batches. The default chase camera
travels at 22.352 m/s along the right lane at a fixed 60 Hz simulation
step, including through the hairpins. Each short run lasts four seconds.
Use `--steer` for ten gentler stretches with the vehicle simulation active.
Use `--driver`, `--retina` or `--mobile` to change the camera or display.

```sh
node scripts/flagstaff/uphill.mjs 1144 7254
node scripts/flagstaff/uphill.mjs --capture 351 11512
node scripts/flagstaff/uphill.mjs --steer
node scripts/flagstaff/uphill.mjs --full
```

Captures go to `build/flagstaff/opt/uphill/`. Compare the same frames at
200% and watch the gaps between needles against sky at 1,144 m, small
stems against snow at 7,254 m and the shoulder through the upper pasture.
Capture mode skips frame timing because reading back each frame stalls the GPU.

### Visual checks

At 150 matched desktop camera poses we froze the projection, wind and
contact map, then changed the distance used for the forest or verge alone.
One frame of travel at 50 mph covers 37.25 cm. We counted pixels changing
by at least 24 brightness levels out of 255. For a longer 9 m move we
measured the largest net brightness change in a 64 × 64 pixel tile in
each view. Differences smaller than five levels were ignored. Each entry
is the mean across views. Repeating with zero movement produced zero change.

| Isolated change at 1440 × 850 | Before | After |
| --- | ---: | ---: |
| Forest pixels per frame | 867 | 206 |
| Verge pixels per frame | 106 | 121 |
| Forest tile brightness change over 9 m | 7.58 | 4.43 |
| Verge tile brightness change over 9 m | 3.90 | 2.84 |

More distant blades survive, so individual grass pixels can still shimmer.
The average peak tile change for one frame of verge travel fell from
0.150 to 0.116. A pine in the top left at 3,927 m still darkens against
the sky over several frames. On Chrome touch emulation, across 160 frames
at four canopy transitions, the largest tile mean absolute change fell
from 14.68 to 3.70. The strict opposite-direction screenshot check matched
at 12 desktop and 11 compact stops. At 8,170 m, 32 RGB channel values
differed by one level on the emulated phone, in the same aspen area as before.

### Production workload

A separate instrumented production run covered all 31,761 steps uphill
in Chrome. It used the same chase path for both versions. No vegetation
batch hit capacity. After startup both versions had zero new scene
requests, first uses of shader programs, image uploads or buffer
allocations. The renderer still updates instance data and the contact map.
Repeat visits transferred zero bytes for all 51 cached scene files on
both graphics tiers.

We also ran the full chase path at display speed with a 2382 × 1406
drawing buffer. The 31,760 intervals between frames averaged 60 FPS
with a 16.7 ms p95 and a 16.8 ms maximum. The driver view with live
mirrors held 60 FPS on the 1,144 m and 7,254 m replays. Sampling the
cockpit's visibility every four metres at both 60° and 75° field of
view found no full batches on desktop or the two emulated phone
orientations.

| Full climb at 1440 × 850 | Before | After |
| --- | ---: | ---: |
| Buffer bytes allocated through startup | 99,695,830 | 100,960,096 |
| Shader programs used at startup | 103 | 103 |
| Mean submitted vertices per frame | 7,617,995 | 7,627,116 |
| Mean draw calls per frame | 478.2 | 482.8 |
| Mean buffer update bytes per frame | 1,019,757 | 1,041,119 |

For frame timing, a steering controller used the game's Realism controls
through ten sections starting at 350, 570, 1,340, 3,900, 4,750, 6,340,
8,060, 8,950, 9,740 and 11,500 m. Each run used 430 frames per section,
excluding the first ten from timing. Speeds ranged from 49.57 to 50.21 mph.
At both 1440 × 850 and 2382 × 1406, the two production builds held
60 FPS with a 16.8 ms p99 and no interval above 25 ms in the 4,200
measured frames per run. These are Chrome animation frame intervals on
this Mac. They include the display cadence.

With the frame cap removed and WebGL calls counted, we ran each build
twice at 1440 × 850, reversing the order for the second pair. We measured
170 frames on each of the same ten stretches per run. Across 3,400
intervals per build, throughput went from 164.9 to 160.7 FPS. The p95
and p99 stayed at 10.4 and 11.6 ms respectively.

We repeated the uncapped comparison with the WebGL counters disabled.
Three runs per version measured 210 intervals per stretch, for 6,300
intervals per version. The original averaged 147.7 FPS and the updated
build averaged 148.9 FPS. Individual runs ranged from 136.6 to 166.7 FPS
before and 137.4 to 159.0 FPS after. Both had two intervals above 25 ms.
That spread makes the small difference in average throughput inconclusive.

## Remaining release work

1. **Physical iPhone and Mac display tests.** Drive with [the optional meter](http://localhost:3000/?m=573&fps=1) in Safari and from the Home Screen. The meter counts consecutive game draws using [animation frame timestamps](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame) and resets when drawing stops. GPU completion requires separate profiling. A 120 Hz panel has 8.33 ms per refresh, 60 Hz has 16.67 ms. [WebKit scheduling can limit cadence](https://bugs.webkit.org/show_bug.cgi?id=272165). Verify the actual device, OS and power mode before setting a target.
2. **Sustained budgets.** Repeat a 10–15 minute drive through the forest, wet bends and nighttime cockpit. Record cold startup, p95 and p99 intervals, render scale, memory pressure and thermal behaviour. Capture CPU and GPU timelines before tuning the mobile thresholds.
3. **Regression coverage.** Keep matched captures, slow moving sequences and frame-time distributions for each device tier in CI. Review motion and image changes alongside the existing geometry and upload assertions. Profile offline baking of more distant proxies if route jumps remain costly.

## Display density

[display-quality.ts](../../components/flagstaff/display-quality.ts) follows the display under the window through a `resolution` media query, resize events and a once-a-second check. Retina panels (1.75x and up) and phones keep the sizing above. Below that, the scene renders at up to 1.5x per axis within the same 3.35 megapixel budget, and [display-filter.ts](../../components/flagstaff/display-filter.ts) averages it down to the canvas. Where the budget leaves no room, that pass applies a light contrast-gated filter, and a 1x window up to 3.7 megapixels is shown 1:1. Sustained frames slower than about 50 fps give the extra samples back. Shaders that depend on pixel density should read `renderDensity` from [render-density.ts](../../components/flagstaff/render-density.ts). `?display=0` restores the earlier behaviour and `?ssaa=N` pins the supersampling limit.

On capable GPUs, recognised by adapter name, large 1x windows may go past that budget up to 5.8 megapixels, enough for 1.25x at 2560 x 1440 and 1.5x at 1920 x 1080. Adapters with a masked name try it after five seconds of smooth driving. [display-shading.ts](../../components/flagstaff/display-shading.ts) moves distant crown cutouts and fading outcrops to multisample coverage on standard-density displays.

## Invalid HDR pixels

A single NaN or infinite value in the half-float frame spreads through its mip chain, and the veiling glare in the final pass shows it as a flat, hard-edged pale square. [finite-guard.ts](../../components/flagstaff/finite-guard.ts) therefore builds that chain in a separate half-resolution target and drops such values first. Glare and portrait defocus read this chain. The final pass fills a bad pixel from its neighbours, and motion blur and the sun visibility probe skip bad samples. Bad values are recognised by their exponent bits, because shader compilers may discard `isnan()` and drivers disagree on `min()` with NaN.

Several likely sources are guarded where they arise. Bush shaders clamp per-vertex light that multisampling can extrapolate, and zero invalid output. `cliffWeights` falls back to equal weights when all three cancel. Half vectors and summed normals in the foliage and tail lamps avoid normalizing a zero vector.

## Landscape detail and faster startup

[components/flagstaff/r5](../../components/flagstaff/r5) holds a desktop-only pass over the landscape and its cost. `?r5=0` restores the earlier version, and each prefix below has its own switch, such as `?ground=0`. Phones keep the earlier path.

- `ground-*`: dormant meadow grass, fallen limbs, cones and stones, needle duff and large-scale soil variation. The new soil layers join the terrain scan array and are baked into the terrain cache.
- `scenery-*`: jointed rock cuts, dappled canopy shade and ground bounce, regrown pine forms and reshaped clouds.
- `surface`: anti-tiling, parallax, self-shadowing and micro-shadowing in GLSL.
- `popping*` and `handoff`: smoother rock and shadow transitions. A second, wider tree shadow map keeps distant shadows in place before trees join the live map. It shares a texture with the canopy survey.
- `loading-*`: bakes in up to six workers, cached mesh simplification and early shader linking. Bakes that run in a worker must stay free of DOM access and of state set on the page.
- `optimize-*` and `profile-*`: block compression for the new scans, a leaner daylight airlight, paced cloud rebakes, trimmed mirror draws and cheaper CPU culling.

`pnpm test` runs the checks in `scripts/flagstaff/r5/`. `node scripts/flagstaff/r5/optimize-trace.mjs --out build/flagstaff/trace` records a per-pass frame trace, and `node scripts/flagstaff/r5/loading-bench.mjs --url http://127.0.0.1:3000/` times startup against a production preview.
