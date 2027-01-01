# Flagstaff Road alignment

The drive follows the two main [Boulder County road map segments](https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services/Road_Map_Roads/FeatureServer/0)
named `FLAGSTAFF RD`. It stays on Flagstaff Road past the Summit Road
junction at Realization Point, reaches the high point above the city, then
descends to the [Walker Ranch Loop entrance](https://bouldercounty.gov/open-space/parks-and-trails/walker-ranch/).
The last left turn and gravel lane follow breaks in the slope of the USGS
elevation model. Beyond the camera stop, the mesh continues to the parking lot.

## Rebuild and check

Run from the repository root with uv. The first two commands regenerate the
assets. The last command independently checks the shipped route and barriers
against the shipped terrain, without contacting the county.

```sh
uv run scripts/flagstaff/elevation.py
uv run scripts/flagstaff/route.py
uv run scripts/flagstaff/route.py --check
```

The two ArcGIS queries are cached in `build/flagstaff/route`. To obtain
newer county data, move the cache directory aside and rerun the builder.
Refresh the camera stations and check the measured landmarks after any
alignment change. The [county guardrail inventory](https://amsagsprod1-bouldercounty.msappproxy.net/server/rest/services/PW/publicGuardrails/FeatureServer/0)
defines the side and extent of 25 barriers in `rails.json`. The renderer
follows the shoulder except around surveyed pullouts. At the two spans
classified as “Other” by Gregory Canyon, the drive footage supplies the
masonry parapet and the short steel rail. The heights, finishes, post
spacing and individual fasteners are visual estimates.

The [drive footage](https://www.youtube.com/watch?v=tR_hP69zfBI) also
informs the Gregory Canyon split rail, Panorama Point kiosk, low fence by
the granite outcrop, overhead lines through the aspens, four-rail pasture
fence on the approach to the crest and the Walker Ranch entrance. These details in
`components/flagstaff/trailheads.ts` use estimated dimensions and positions.
The parking letter and door plaque stand in for signs whose details were
too small to read.

The final approach uses the DRCOG point cloud to locate pasture fences
and the long power spans. The last eight seconds of the footage constrain
the two short timber rails, signs and lower utility pole. Their apparent
positions in the stopped view take priority over uncertain individual
returns. The intermediate camera angles and distances are estimates.
At 19:23 the model shows the trailhead sign farther away than in the
footage. The fit prioritises the painted bend at 19:21 and stop at 19:28.
The sign text and mounting hardware are reconstructed from the frames.
The last camera station comes from `scripts/flagstaff/observations-2.json`.
`components/flagstaff/timeline.ts` merges these observations with the
first pass in `public/flagstaff/stations.json` before interpolation.

Run `node scripts/flagstaff/signs.mjs` after building the route to refresh
the [county traffic signs](https://amsagsprod1-bouldercounty.msappproxy.net/server/rest/services/PW/publicTransportation_Signs/FeatureServer/0).
The source query is cached in `build/flagstaff/signs.json`. The current
extract includes 322 individual plates. Four on the through road at
Walker Ranch retain their survey positions after the camera turns left.
These are the paired crossing signs and arrows visible from the approach.
The blue telephone marker comes from the same survey. The brown turn
arrow and the two entrance signs are separate visual estimates.

The [traffic sign renderer](../../components/flagstaff/signs.ts) exposes
`signLayout(world, inventory)` for inspecting the placements before batching.
The 322 county plates, a second face on the folded chevron at 6:42 and the
pedestrian sign at 12:27 give 324 traffic faces on 240 posts. The three
timber boards, visitor rules and two Panorama Point signs bring the total
to 330 faces. This includes the survey extension before the playable start.

Site corrections use the original survey coordinates as keys. Shifts follow
the route, then the unsigned offset places the post on its original side.
Heights are visual estimates measured against panels of known dimensions.
The higher of the banked road edge and the ground at the post sets the
baseline. Compare the short advisory at 4:48 with the taller one at 5:47.
At 1:42 the three chevrons serve the return trip. At 3:41 opposing arrows
share one upright. Matching legends share a canvas and draw batch.
Run `node scripts/flagstaff/collisions-check.mjs` to check plate coverage,
approach angles, side-road clearance, terrain heights and the pine sightline.

The upper concrete panels in `components/flagstaff/rails.ts` use paired
amber reflectors from the [10:27](https://www.youtube.com/watch?v=tR_hP69zfBI&t=627s)
and [12:37](https://www.youtube.com/watch?v=tR_hP69zfBI&t=757s) views.
The shader combines a neutralised asphalt scan and a rust scan to simulate
aggregate and runoff. The rail posts and fences sample the [wood plank
scan](https://polyhaven.com/a/wood_planks_grey) with grain along the timber.

## Coordinates and accuracy

Each row of `public/flagstaff/route.json` stores
`[x, y, z, latitude, longitude]`. Local metres are
`x = easting − 475000`, `z = 4430000 − northing` in UTM zone 13N
(EPSG:32613), with `y` in NAVD88 metres. Latitude and longitude are WGS84
degrees. The code uses the local PROJ default for the USGS NAD83 grid and
WGS84. Neither that datum approximation nor the precision printed in the file
implies survey-grade positioning.

The 12,205 rows are spaced about one horizontal metre apart. All camera and
rail distances use cumulative **3D** distance in metres from the first row.
The route includes extra geometry before and after the film.

The 150 [video observations](video.md) use road centreline coordinates.
The camera is offset into the right lane and can turn independently of
the road. No GPS track or calibrated lens was available. The 6–40 m
search radii in `uncertaintyM` indicate how far along the road to look
when refining a match. They provide no guarantee of absolute accuracy.

| Location | Approximate distance from row zero | Elevation | Latitude | Longitude |
| --- | ---: | ---: | ---: | ---: |
| Approach from Baseline Road | 120 m | 1,741 m | 39.999655 | −105.289148 |
| High point on Flagstaff Road | 9,409 m | 2,391 m | 39.973175 | −105.336000 |
| Walker Ranch entrance | 11,948 m | 2,192 m | 39.953721 | −105.337525 |

The cartographic line drifts into the hillside in places. To fit it to
the [2020 DRCOG LiDAR DEM](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/CO_DRCOG_2020_B20/TIFF/USGS_1M_13_x47y443_CO_DRCOG_2020_B20.tif),
the builder samples cross sections every half metre, chooses the gentlest
continuous bench near the county line, and smooths the lateral corrections.
It takes a median across the central metre and filters the resulting elevation
profile over a four-metre standard deviation. This retains short dips between
climbs. The roadway width, shoulders and drainage details are modelled.

As a consistency check, 99.75% of the rebuilt stations have less than 65 cm
of total relief within 3.2 m either side of the centre. The largest difference
between the smoothed crown and the DEM at the same location is 0.055 m.
These values measure agreement with the source DEM. Independent observations
would be needed to establish absolute ground accuracy.
