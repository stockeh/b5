# Flagstaff pavement and shoulders

The browser builds the road when the scene loads. Rebuild the [route](route.md),
[elevation grids](elevation.md) and [surface scans](materials.md) to change the
source data. Distances below are 3D metres from the beginning of `route.json`.
The first video viewpoint starts about 120 m along this alignment.

## Banking and profile

At each metre, [road-bank.ts](../../components/flagstaff/road-bank.ts) samples
the one-metre bare-earth DEM 2 m either side of the centreline. The right
height minus the left, divided by 4 m, estimates the transverse slope. Positive
values raise the right lane. The symmetric samples cancel a symmetric crown.
We clamp the result to ±8.5% to reject outlying ditch and rock measurements,
then apply a nine-sample triangular filter with weights `1 2 3 4 5 4 3 2 1`.
The road mesh, camera height, guardrails and graded terrain share that profile.
This estimates the bank from terrain observations. A road engineering survey
would be needed to verify the superelevation of each bend independently.

[road.ts](../../components/flagstaff/road.ts) adds a modelled 1.8% crown to
the bank. The following distances apply on both sides of the alignment.

| Offset from centre | Feature |
| --- | --- |
| 0.0889 m | Centre of each yellow stripe, leaving a nominal 3-inch gap |
| 3.22 m | Centre of the white edge line |
| 3.55 m | Average asphalt edge, with irregular dirt and a 4 cm lip |
| 4.4 m | Graded bed starts blending back into the DEM at close range |
| 4.6 m | End of the buried gravel skirt |

The white lines are 4 inches wide per the [Boulder County 2025 striping
schedule, Exhibit B, row 7](https://pub-bouldercounty.escribemeetings.com/filestream.ashx?DocumentId=38649#page=24).
The yellow stripes use the same nominal width. The 7.1 m asphalt width, stripe
spacing, crown and shoulder details are estimates. The real width varies,
particularly at the narrow rock cuts.

In the [17:52 view](https://www.youtube.com/watch?v=tR_hP69zfBI&t=1072s),
the gap is visibly narrower than either yellow stripe. Comparing the
foreground stripe spacing to the distance from the crown to the white
edge in the [second set of video observations](observations-2.json)
suggests approximately 18 cm between stripe centres. This estimate assumes
the modelled 3.22 m lane and varies with perspective and paint wear.
At [0:35](https://www.youtube.com/watch?v=tR_hP69zfBI&t=35s) the double
yellow breaks at Gregory Lane, modelled at 316–327 m. Another short gap
ends in the foreground at [19:02](https://www.youtube.com/watch?v=tR_hP69zfBI&t=1142s).
Only its end is visible, so the model leaves two metres unpainted up to
station 11,710 m. These breaks leave the white edge lines independent.

For a consistency check, sample the modelled height `y + bank × offset −
0.018 × abs(offset)` every 0.5 m from station 120.15 to 11,910.65. Compare
with the unmodified DEM at offsets 0, ±1.60 and ±3.27 m. This compares the
nominal cross section against its source, excluding rutting and aggregate.
Absolute height differences at the 95th percentile were 1.6 cm at the
crown, up to 3.7 cm at the two lane centres and up to 7.8 cm at the edges
of the painted lines. Near the steep drop at 724 m, the nominal right
stripe projects 1.57 m above the raw terrain. The graded bench extends
beyond the narrow original ledge here. The model is unsuitable for
engineering measurements.

The mesh includes shallow 4 mm depressions along the nominal tyre paths.
The asphalt lip varies independently on either side by up to 7.5 cm.
Only the narrow band between the painted lane and the outer gravel moves
with that variation. This keeps the white lines and terrain joins stable.

[road-gravel.ts](../../components/flagstaff/road-gravel.ts) adds small
fractured stones near the shoulder. It samples the actual triangles in the
road mesh, interpolates their heights and aligns each stone with the local
slope. A fixed random seed per metre keeps the stones in place when the
viewer moves backwards. An independent hash varies the colour from rusty
chips to cooler grey fragments. Coverage fades from 13 to 22 m away on
desktop and from 7 to 11 m away on mobile. At 1,710–1,774 m the mesh rises
along both verges to represent the ploughed snowbanks visible at 3:07.

## Tyre contact

[ground.ts](../../components/flagstaff/ground.ts) projects each wheel onto
the nearest full-detail road triangles. At a junction or verge it compares
the road, side road and graded terrain, then reports the height and slope
of the highest surface. The four contact points can sit on different
sections of a bank, rut or snow ridge. The same vertices carry simulated
millimetre-scale bumps in both the mesh and suspension model. Fine texture
displacement and pebbles remain visual details.

The tyre model blends loose gravel across an estimated 22 cm tread width.
Snow coverage approximates the visible bands of compacted tracks, remaining
drifts and exposed stretches. Off-road it follows the same survey-based
snow retention field as the terrain. These coverage estimates average out
individual streaks and grains in the material. [spray.ts](../../components/flagstaff/spray.ts)
emits particles from loaded wheels according to tread speed and slip.
Particles settle visually without changing the road surface.

During a handbrake drift, a brief haze follows each loaded rear tire on
dry asphalt. Cable tension and estimated sliding speed build a small heat
value per tire. Side slip controls the visible release. Rain suppresses it
and each wisp disperses within 0.44 s. These are visual estimates and have
no effect on tire grip. Smoke shares the existing dust instances and texture.
Both particle pools skip idle updates and upload only their live instances.

## Intersections and continuity

[road-junctions.ts](../../components/flagstaff/road-junctions.ts) stores
branch centrelines and turnouts as local `[east, south, halfWidth]` points
in metres. County mapping locates the principal branches. The smaller
driveways, turnout footprints and surface transitions are approximated from
[aerial imagery and the local grade](terrain.md). The shared spatial index
masks vegetation and blends away the road lip at each opening. A slope
mask limits gravel on adjacent rock faces.

The route continues straight past the Summit Road junction. Near 11,912 m
it turns onto Walker Ranch access while the paint follows the through road.
The grey entry apron gives way to gravel by 11,933 m. A second lateral
coordinate keeps the compacted wheel paths aligned with the gate when
the white edge line curves away. Check these junctions
after changing the route. Geometry sections share the same end profiles,
normals and texture coordinates, including across changes of detail level.

At [3:25](https://www.youtube.com/watch?v=tR_hP69zfBI&t=205s), the
crosswalk interrupts the double yellow line. The model uses five white
bars approximately 0.52 × 1.83 m near station 1,940 m. Pairs of opposing
W16-7P plaques from the county inventory locate additional likely crossings
near 1,110, 1,707, 2,309, 2,657, 3,632 and 4,234 m. The paint, dimensions
and exact positions at these inferred crossings remain unverified.

## Dry, wet and winter surfaces

Open `/` for the dry reference or `/?wet=0.74` for a damp
road. The viewer reads `wet` at load time and clamps it to the range 0–1.
[road-material.ts](../../components/flagstaff/road-material.ts) rotates and
blends asphalt scans together with their normals and packed surface data.
The displacement channel offsets vertices at the mesh resolution. Tangent
normals represent most of the fine aggregate. A coarser, rotated sample of
the scan adds relief to stones that would merge at a grazing angle. Fine
paint wear fades when it falls below the size of a pixel.

The shader varies the colour and roughness of the binder with age, exposing
more pale aggregate in weathered areas. The same wear field dulls the yellow
pigment. A shallow raised edge on intact paint catches light from the side.
The occlusion channel of the gravel scan separates individual chips where
loose stone spills over the lip.

Occasional single-lane repairs have a sealed perimeter and darker binder.
The shader evaluates the curved edge only near each patch. Projecting the
pixel onto the cut keeps the seal narrow even when the camera looks along it.
Transverse cracks branch near the joints. Loops of
sealant are most evident at 2.5 km. A screen-to-road gradient gives the
beads an approximately constant physical width. Paint chips, repairs,
tyre paths and residual icy streaks around 6.7–9.4 km are
visual approximations guided by the [video](video.md). Individual repair
locations and rut depths are modelled.

By default the game uses the revised shader in
[road-surface.ts](../../components/flagstaff/road-surface.ts). Add `?road=0`
or `?gfx=0` to load the previous one. The revised shader lowers grazing
reflectance on dry aggregate and replaces the noise contours with analytic
fractures from [road-fracture.ts](../../components/flagstaff/road-fracture.ts):
transverse cracks with forks, wheel-path cracks, sealed block cracking and
small alligator patches. Each stretch of about 300 m is either sealed or left
open. Repairs come as dig-outs, wheel-path strips and full-lane trenches.
Paint flakes in runs, and the mat ends in a sharper broken edge. The asphalt
relief trace uses up to four intervals and fades out by 7.5 m. Phones skip
the cell-based cracking.

The lower approach mixes ochre road dust with polished strips of exposed
asphalt. Yellow paint fades around the Gregory Canyon junction. Higher up,
thin ice partly covers the stripes and the worn tracks. The road clears
near Bison Drive, then picks up heavier deposits on the approach to the
aspen grove and again before the crest. The shader varies snow, grime and
roughness along the route. These are estimates for the filmed drive and
are independent of the optional rain setting.

The road shares the terrain's [Snow 02 scan](materials.md). In the winter
sections the shader samples snow relief in the travel lanes and saves the
gravel projection for the shoulders. Tyres compress a darker strip and leave
thin ridges of displaced snow beside it. The road and terrain use separate
projections because the ploughed snow follows the lane. Both fade before the
mesh join. These fine ridges affect lighting only. The wheel model still
samples the broad snow bands.

Wetness darkens the substrate and drives a dielectric clearcoat using a
water index of 1.333. A thin wet film follows the aggregate normals. Water
collected in the wheel tracks has less surface roughness and smoother normals.
The model varies coverage by relief and slope. Bright glints soften as small
pools become unresolved. On desktop with floating-point render targets, an extra reflected
camera follows the right lane's tangent plane. Its contribution fades from
10 m to 39 m because the surface can curve away from that plane. Distant
reflections, mobile devices and renderers without float targets use filtered
environment lighting. This WebGL 2 approximation cannot follow every change
of grade or reproduce reflections in individually measured puddles.

## Checking an edit

Run `node scripts/flagstaff/ground-check.mjs` to compare wheel heights with
vertical rays through both mesh resolutions. The check also launches the car
on pavement, a snowbank and Walker gravel.

With Chrome and `playwright-core` available, run the [scene check](check.mjs)
against the local app. Its arguments are course percentages. Substitute your
dev server port if needed. Each invocation writes into `build/flagstaff/check`,
so compare the first set before reusing the same percentages.

```sh
FLAGSTAFF_URL=http://localhost:3000/ node scripts/flagstaff/check.mjs 2.70 3.61 5.20 13.68 16.49 20.11 22.49 40.67 61.55 68.14 99.68 99.96
FLAGSTAFF_URL='http://localhost:3000/?wet=0.74' node scripts/flagstaff/check.mjs 5.20 22.49 61.55
```

Check the driveway lip at 440 m, the narrow cliff cut at 735 m, the
switchback shoulders at 2,070 m and 2,780 m and the junction at 4,930 m.
At 7,400 m, the snow should thin in both wheel tracks. The final views
should show the yellow lines curving away as the camera turns onto gravel.

## Visual review

The local [comparison viewer](../../build/flagstaff/road/index.html) uses
1920 × 1080 WebGL captures from three iterations. It is a build artifact
and does not ship to the browser. The lighting and trees also evolved
between the first and second captures. Select the first revision in the
viewer to isolate the last, subtler road adjustments.

| View | Observation | Revision |
| --- | --- | --- |
| 120 m, dry | The shoulder had a straight silhouette behind the gravel texture | Shift the mesh lip and blend individual grains across the transition |
| 547 m, dry | Large areas lacked local wear | Include occasional patches with a slightly shinier perimeter |
| 2,499 m, dry | Crack fill initially vanished, then widened into blotches | Increase contrast and control width using the road gradient |
| 120 m and 735 m, wet | The first reflection was nearly continuous and the revised distant tracks were too bright | Separate thin film and pools, then filter unresolved highlights |

The later [surface comparison](../../build/flagstaff/road/studies/index.html)
includes the marked crossings, frozen tracks and Walker Ranch turn.
The final check recorded 42 dry views and four damp views at 1,632 × 936,
plus four 390 × 844 phone layouts in Chrome. Playback and pause were checked
around 168, 733, 8,168 and 11,908 m. These are browser viewport checks.
Performance on physical phones can vary.

Across both mesh resolutions the route had no reversed triangles or gaps
in shared vertex attributes. Sampling every four metres gave peak counts
of 901 desktop and 258 mobile shoulder stones. Seeking backwards and
returning to each of six sample locations reproduced the same instance
transforms.
