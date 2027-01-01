# Matching the drive to the road

[Nick Sangetta’s Flagstaff Road drive](https://www.youtube.com/watch?v=tR_hP69zfBI)
runs from Gregory Canyon to the Walker Ranch Loop entrance. The description
dates it to March 13, 2023. The 75 primary observations in [video.csv](video.csv)
and 75 additional observations in [observations-2.json](observations-2.json)
come from paused views of the public player. Times use the player’s whole-second
clock. The viewer merges the two files in time order, preserving each pass’s
row numbers for review.

## Where the camera was

I sampled the moving footage about every 10 seconds and revisited clusters
of turns at 5-second intervals. I matched the order and direction of bends
to the [road alignment](route.md), using the side of the uphill cut, skyline,
pullouts, crossings, guardrail ends, signs and side streets as checks. I
estimated the road position **before** the next visible sign or inside the
curve. I used the speed between nearby matches to narrow the search when
a stretch had few distinctive landmarks.

For the second pass I inspected one new view between every two original
observations, choosing the closest whole second to the midpoint when possible.
I replaced the midpoint of the sunrise insert with the first clear road view
after the cut. I added one last view after the original end point, when the
vehicle has nearly stopped. The resulting 150 matches span 19 minutes and
14 seconds. Their implied speeds range from 3.4 to 14.2 m/s between observations.
These speeds help spot discontinuities and include the effects of editing,
camera panning and uncertainty in distance.

| Video | What fixes the location |
| --- | --- |
| [0:14](https://www.youtube.com/watch?v=tR_hP69zfBI&t=14s) | Westbound approach from Baseline. The speed limit and right-turn advisory are both ahead on the right. |
| [0:30](https://www.youtube.com/watch?v=tR_hP69zfBI&t=30s) | Gregory Canyon stone parapet follows the outside of the right turn. |
| [1:57](https://www.youtube.com/watch?v=tR_hP69zfBI&t=117s) | Crosswalk on approach to the Panorama Point kiosk. |
| [4:17](https://www.youtube.com/watch?v=tR_hP69zfBI&t=257s) | Left switchback in front of granite boulders. The outside rail is backlit. |
| [8:27](https://www.youtube.com/watch?v=tR_hP69zfBI&t=507s) | Summit Road branches right. The driver stays on Flagstaff Road. |
| [10:27](https://www.youtube.com/watch?v=tR_hP69zfBI&t=627s) | The steel barrier gives way to concrete blocks with yellow reflectors. |
| [12:37](https://www.youtube.com/watch?v=tR_hP69zfBI&t=757s) | Another concrete barrier faces the camera on the upper snowy hairpin. |
| [15:27](https://www.youtube.com/watch?v=tR_hP69zfBI&t=927s) | 20 mph sign on the right just before the high point. |
| [19:21](https://www.youtube.com/watch?v=tR_hP69zfBI&t=1161s) | The double yellow line remains visible while the camera turns left toward the entrance. |
| [19:23](https://www.youtube.com/watch?v=tR_hP69zfBI&t=1163s) | The edge line gives way to gravel near the entrance. |
| [19:28](https://www.youtube.com/watch?v=tR_hP69zfBI&t=1168s) | The Walker Ranch Loop sign is right of center with a small notice and a utility pole to the left. |

The opening title is a stationary view from the opposite shoulder. A
[Halfway House sunrise insert](https://www.youtube.com/watch?v=tR_hP69zfBI&t=152s)
interrupts the drive between the 2:27 and 2:43 observations. The viewer
moves continuously between those road positions. The credits are outside
the sampled drive. The DEM places the road high
point about 15:35 into the film by interpolation.

I revised estimates from the first pass when nearby views revealed abrupt
speed changes. At 10:12 the approaching warning sign constrains the location
of the previous 10:07 view. At Walker Ranch, fitting the fence, utility pole
and entrance board alone left the camera too far along the unpaved road at
19:21. The final estimate favors the visible pavement markings for that frame.
The camera turns independently of the car here. Treat the entrance positions
as estimates within the recorded search radii.

The dawn sky starts a muted gray-blue with peach light low in the east.
After the sunrise insert, light catches the exposed rock while the forest
floor stays shaded. On the upper stretch, snow on both verges and thin
white tracks within the lanes give way to frosty grass near Walker Ranch.

For a morning comparison, set the simulation to 07:28 MDT plus the elapsed
video time. This assumes an approximate start time. The eastern sky lights
the shaded canyon before the sun clears the ridge, so the renderer raises
the exposure near sunrise and eases it back as the sun climbs. The normal
afternoon start and the western sunset keep their previous exposure.
Compare the shade under the speed sign at 0:17, the lit cut at 6:47 and
the snow near 12:12. Check colour separately from the geometry since the
camera's automatic exposure and white balance are unknown.

## Read the data

The CSV records the inferred road center beneath each viewpoint in local
UTM metres, plus a landmark and an estimated search radius. The positions
are visual estimates. There is no GPS track or lens calibration. The
`uncertaintyM` numbers indicate how far along the road to look when
refining the match. They are heuristic, with larger values for long
straights and repeated vegetation. A small offset on a switchback can
change the heading considerably.

[video.py](video.py) snaps those coordinates to the closest route sample.
It rejects reversed matches and any match over 3 m from the current road,
which can flag a changed alignment. The generated [stations.json](../../public/flagstaff/stations.json)
adds WGS84 latitude and longitude, road elevation in metres, cumulative
3D distance `s` from the start of the geometry and approximate true bearing
in degrees clockwise from north. Bearing follows the road tangent. The game
spawns the car in the right lane. The chase camera follows the vehicle.
The slider measures percentage from the first observation at `s = 120.152`.
The second pass records the same fields plus `direction` describing the
visible perspective and `method` identifying the cue used to place the camera.
The public player remains the source of the reference frames.

## Increase temporal resolution

Run from the repository root with Python 3.10 or later. The first command
checks metadata, distance order and timestamps across both passes. The second
writes a list of **candidate** times at five-second intervals inside each
remaining gap. Each row gives an initial location and links to the video and the
corresponding 3D view. The planner uses the same monotone cubic interpolation
as the [viewer timeline](../../components/flagstaff/timeline.ts), including
the slowdown at the end. It skips the sunrise interval. Use
`--plan 1` for a one-second pass. This leaves 89 candidates at five-second
spacing or 990 at one-second spacing in the current data.

```sh
python3 scripts/flagstaff/video.py --verify
python3 scripts/flagstaff/video.py --plan 5 > /tmp/flagstaff-candidates.csv
```

1. Inspect the linked frame and the views just before and after it. Check
   both the direction of travel and the roadside feature that moves past
   the car. Start with hairpin entries, apexes and exits.
2. Open the candidate path on the local development server. Vary `?m=`
   in metres along the model until the bend and fixed landmarks line up.
   To read the nearest road sample’s `x,z` at 208.26 m, for example, run
   `python3 scripts/flagstaff/video.py --locate 208.26`.
3. Insert the corrected time, local coordinates, search radius and visual
   cue in order in `video.csv`. Exclude inserts or other shots away from
   the driving perspective. Keep observations on either side of each cut.
4. Run `python3 scripts/flagstaff/video.py`. Recheck the new matches in
   the map or rerender with [review.mjs](review.mjs). Rebuild the Blender
   camera keyframes after changing the observation count.

Increasing the number of interpolated frames smooths motion. Additional
verified landmarks improve timing and location accuracy.
