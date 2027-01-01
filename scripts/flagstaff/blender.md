# Flagstaff Road in Blender

The editable scene is `build/flagstaff/Flagstaff.blend`. It contains the
camera animation, surveyed terrain, road and materials, instanced vegetation,
guardrails, common traffic signs and Gregory Canyon houses. The master and
Cycles frames stay in the ignored build directory because the packed 4K
scans make the file large. The website loads the Blender rock library from
`public/flagstaff/rocks.glb` and builds the surrounding landscape in Three.js
using the same geospatial inputs.

## Rebuild

Use `uv` and the repository's Node dependencies. Run the following commands
from the repository root to rebuild the packed master and test frames
with the original [4K scans](materials.md) and
[Poly Haven sky](https://polyhaven.com/a/kloppenheim_05_puresky).

```sh
pnpm install
node scripts/flagstaff/materials.mjs
curl -fL https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/kloppenheim_05_puresky_4k.hdr -o build/flagstaff/sky.hdr
uv run scripts/flagstaff/blender.py --width 1280 --samples 12 --frames 1,2,4,5,11,30,33,34,54,84,93,100,107,123,146,147,148,149,150
```

The script uses Blender 4.5.4 through its Python module. If the original
scans are absent, it reads the local WebP maps. If the HDR is absent,
ambient illumination uses a constant sky colour. The builder imports
the site's house and deciduous tree models, canopy inventory, utility lines,
junctions, rock transforms and camera controls through
[blender-houses.mjs](blender-houses.mjs). The scene packs the image files
and trailhead lettering font. You can edit the file without the source
directory. Previews and the combined observations are written to
`build/flagstaff/cycles/`. Use `--render-dir` to select a different folder.

The shipped outcrops come from `uv run scripts/flagstaff/asset_rocks.py`.
It sculpts the same four blocks on an 80k-triangle surface with irregular
bedding and slipped fractures, reduces each to 700 triangles and transfers
normals and occlusion from the dense surface. A 180-triangle index-only LOD
rides in each node's glTF extras and replaces small silhouettes on every
device. Bounds match the earlier library, so collision capsules stay put.
`uv run scripts/flagstaff/asset_rock_review.py` renders and scores the result.

Use `--rocks-only` for a quick rebuild of the four earlier 760-triangle
outcrop variants in `public/flagstaff/legacy/rocks.glb`, shown with `?assets=0`. Each mesh is a metre wide with the lower 31 percent below its
placement origin. The UV axes follow the dominant face projection. Scale,
placement and texture offsets vary per instance in the web renderer.
Each outcrop vertex carries ambient visibility sampled with 128 rays.
The Cycles material also casts short occlusion rays for contact shading.

## Forest and terrain

Nine ponderosa specimens have fluted root collars, curved leaders, dead
snags and branching crowns. Translucent sprays use a cutout texture. The
Geometry Nodes collections instance those specimens at estimated canopy
locations from the [lidar tree inventory](forest.md). Individual trees,
shrub placement and exposed bedrock remain approximations. The same
point records drive the web and Cycles forest. The two renderers share
species, heading and lean controls, with separate native pine specimens.
The final pasture has a denser patch of wind-swept grass. Estimated
snow drifts flank the footpath through the split rail fence. The builder
interpolates the heights of the underlying terrain triangles at each
placement so the trees and clumps of dry grass sit on the rendered slope.

The terrain uses the finest elevation lattice in the road corridor.
Intersecting roads use the same path and width estimates as the web page.
Half-metre samples around these paths refine the join. The side roads
are surface materials on the terrain mesh and simplify curb and apron
geometry. Steep faces use triplanar stone and a slope-dependent
blend into windblown soil. Orthophotography supplies broad variation in
the distant landscape.

## Camera and timing

Blender uses metres with X east, Y north and Z up, relative to UTM 13N
E 475000, N 4430000. The vertical datum is NAVD88. A web coordinate
`(x, y, z)` becomes `(x, -z, y)` in Blender. The road includes measured
crossfall, a modelled crown and a graded shoulder.

The master opens at frame 1. Frames 1–150 are the sorted merge of
[the first 75 matches](../../public/flagstaff/stations.json) and
[the next 75](observations-2.json). Each marker shows video time and
landmark. Blender's text editor contains the full source observations
and gaze controls. These matches are visual estimates. The optional
`--observations PATH` substitutes another second set. See [video.md](video.md)
for the location uncertainty and how to make finer matches.

Motion uses the web viewer's monotone cubic distance-versus-time curve
with a final velocity of zero. Distances are sampled at survey vertices,
every 0.12 seconds and at every marker. This dense subframe path preserves
the hairpins. The independent camera uses timed pans as well as road
tangents. At the gate its final bearing is 184.53° grid and its pitch
is a rise of 0.0814 per metre. The stopped position is 11,948.146 m along
the model alignment, 11,827.994 m past the opening match.

For the source timing, add `--fps 24`. Blender frame 1 then represents
the first match at 14 seconds. The next match at 17 seconds falls on
frame 73. The stop at 19:28 falls on frame 27,697. Motion continues
between observed positions during the sunrise cutaway. The frame list
passed to `--frames` always uses the selected Blender timeline. To test a
timed drive or different lighting without overwriting the master, include
`--draft`.

```sh
uv run scripts/flagstaff/blender.py --draft --fps 24 --frames 1,73 --width 960 --samples 8
uv run scripts/flagstaff/blender.py --draft --azimuth 128 --altitude 25 --wetness 0.75 --frames 6
```

## Rendering and review

The default sun is 5 degrees above the horizon at azimuth 100 degrees.
The sun power and horizon tint are keyframed between 1,140 and 2,380 m
along the alignment to match the transition out of the sunrise cutaway.
The final approach fades to cooler light over the frosted pasture.
The asphalt uses Cycles adaptive subdivision, displacement, occlusion,
normal and roughness maps. The Wetness value controls the strength of a
water coat with a refractive index of 1.333. The glassy reflections come
from path tracing in Cycles. The interactive browser uses separate
real-time shaders. Results differ in shadow reach, foliage, pavement
weathering, turnouts and road furniture.

To verify a packed default-timeline build and render the wet comparison
without changing the saved scene, run the following from the project root.

```sh
uv run scripts/flagstaff/blender_verify.py --wet 33
```

This checks that images and the font are embedded, all station markers are
present and every camera position matches its offset from the derived
route within 5 mm. Gaze must also match the fitted controls to within
0.001°. These tolerances check animation interpolation only. The
survey coordinates and visual video matches have independent uncertainty.

### Frame review

| Station | Observation and change |
| --- | --- |
| 001 | The creek approach needed more winter undergrowth and softer light. Added dormant shrubs, varied tree silhouettes and reduced the early sun intensity. |
| 005 | The Gregory Canyon sign pointed into a smooth hillside. Added the draped gravel entrance and removed vegetation from the branch road. |
| 011 | The uphill bank looked bare. Grouped rocks into shelves with smaller broken fragments, blended scans across steep cuts and added shoulder debris. |
| 030 | Aligned a worn pedestrian crossing to the road slope and projected the bars onto the asphalt. |
| 033 | Straight trunks and identical crown profiles made the canopy look planted. Rebuilt the trunks and leader branches, added bark and needle variation and checked the road edge in dry and wet conditions. |
| 084 | Checked the off-axis pan against the projected alignment. |
| 093 | The upper pavement was uniformly dry. Added remnant snow between wheel paths and frosted edges in the observed stretches. |
| 100 | The 12:22 pan showed bare soil above three saplings. Reduced the scale of exposed slabs on this bank without moving the rock placements elsewhere. |
| 123 | Checked the transition off the snowy crest and the falloff of distant ridges. |
| 148 | The asphalt ran through the parking approach. Carried the painted through alignment across both meshes as the camera leaves the pavement. |
| 150 | Used the estimated fence and mapped utility line, the park notice and the trailhead panel to check the final camera. Broke up the frost with loose snow patches, a worn footpath and denser grass. |

The scene uses [USGS grids](elevation.md). Individual branches, snow,
loose stones, sign faces and building finishes are reconstructed details.
Needle sprays can reveal their planes in close-up, and the 12-sample
denoised previews soften fine textures, especially at a distance.
