# Flagstaff materials

The game loads the finished WebPs locally. A normal build needs no scan
downloads or credentials. Run `node scripts/flagstaff/materials.mjs --check --megascans`
to check the shipped sizes, normal directions, height centering and both
road masks offline. The locations come from the survey. Individual cracks,
bark plates and plants are interpretations of field detail.

## Quixel Megascans

These 19 inputs are licensed under the [Fab Standard License](https://www.fab.com/eula).
Keep the original archives private. Use the processed maps within the game
and do not redistribute them as a standalone texture library.

| Fab listing | Archive | Use in the game |
| --- | --- | --- |
| [Pine Bark](https://www.fab.com/listings/c4a8438d-57d9-45bc-8df4-9cea3d40eaea) | `pine_bark_tfdmafdu_2k.zip` | Narrow fissures, occlusion and roughness in the two-metre trunk tile |
| [Forest Floor](https://www.fab.com/listings/341a95cf-c1d3-4bd4-98a2-3cbf285918a3) | `forest_floor_vl4led3lw_2k.zip` | Exposed needles, twigs and soil normals under the grass mat |
| [Gravel Dirt Road](https://www.fab.com/listings/9eddda7c-e0cc-4275-beca-e0e7d82c1a0e) | `gravel_dirt_road_ukgjeadew_2k.zip` | Grit and larger stones in the shoulder and dirt turnouts |
| [Granite Rock Face](https://www.fab.com/listings/6896fe23-db5a-427b-acd1-c826b38d43d3) | `granite_rock_face_vissbgb_2k.zip` | Weathering and granular fracture on the cut banks and outcrops |
| [Old Galvanized Metal](https://www.fab.com/listings/69f056e1-db68-4d90-95df-ffd5bb3d38e6) | `old_galvanized_metal_sbikorp0_2k.zip` | Surface relief of the galvanized and oxidized rail panels |
| [Asphalt Crack](https://www.fab.com/listings/347dea75-7c73-47d4-a00a-748e4648e2a4) | `asphalt_crack_rmopqjp2_2k.zip` | Single split |
| [Asphalt Crack](https://www.fab.com/listings/faf4ac0f-c456-44e1-9d72-895c67d3a860) | `asphalt_crack_rmopu2p2_2k.zip` | Forked split |
| [Pine Branches](https://www.fab.com/listings/2b855382-6ab3-4039-9015-992d6af161bf) | `pine_branches_rfeit2_4k.zip` | Pine shoots in the [bough atlas](forest.md) |
| [Pine Branches](https://www.fab.com/listings/a81cbed3-c3da-48c1-976f-2c29c675994e) | `pine_branches_rfeiz2_4k.zip` | Smaller needle sprays |
| [Dry Grass](https://www.fab.com/listings/4c1efa5e-c162-4fda-b252-472d5bebb38b) | `dry_grass_odfaecrh2_4k.zip` | Bleached stalks |
| [Grass](https://www.fab.com/listings/426a5dba-0015-46a6-826b-7cbdb097e349) | `grass_omimg2_4k.zip` | New sheaths and a spent seed head |
| [Grass Dried](https://www.fab.com/listings/02b03213-bba4-4441-ab57-72722c4a1817) | `grass_dried_olrhw0_2k.zip` | Flattened straw, its relief and the verge mask |
| [Pine Debris](https://www.fab.com/listings/d49a582b-40bb-44c4-9162-b6bbf283b6c3) | `pine_debris_sl2qdhh_2k.zip` | Loose woody fragments under the trees |
| [Pine Needles](https://www.fab.com/listings/93be92bf-9364-4ca9-873f-17e6073e10eb) | `pine_needles_rfwdsga2_2k.zip` | Broken sprigs in five litter patches |
| [Bearberry](https://www.fab.com/listings/8b0db70b-103c-4165-b04c-f084df77ad24) | `bearberry_shnjce3i2_2k.zip` | Tufts of low, bronze winter foliage |
| [Bearberry Branch](https://www.fab.com/listings/28d4d40e-1291-499f-b3d2-60508c6cf833) | `bearberry_branch_shnmfiki2_2k.zip` | Bare fork among the runners |
| [Juniper](https://www.fab.com/listings/1240cb1b-4987-4475-94b2-7232e172c3d1) | `juniper_qieux2_2k.zip` | Three small evergreen sprays |
| [Top Grain Smooth Black](https://www.fab.com/listings/b6eb212b-7364-41c2-9121-d9cc301cbea2) | `fabric_generic_leather_top_grain_smooth_black_xjekdep_4k.zip` | Grain relief on the Audi leather |
| [Plush Carpet](https://www.fab.com/listings/aea27a63-30ce-43fe-b7ec-cb9070f0ef31) | `plush_carpet_umonbbqdy_4k.zip` | Pile detail around the mats and in the lower door panels |

Put the licensed ZIPs in `build/flagstaff/megascans/`. The last two are
used by the [Audi interior](../../cars/1998b5a4/README.md) and share one
small game texture. To rebuild the landscape and cabin from the repository
root after `pnpm install`, with `unzip` available, run

```sh
node scripts/flagstaff/materials.mjs --megascans
uv run scripts/flagstaff/forest-bough.py --megascans build/flagstaff/megascans
node cars/1998b5a4/scripts/upholstery.mjs
```

The builders verify [source hashes](materials.sha256.json). Missing Poly
Haven material JPEGs are fetched into `build/flagstaff/materials`. Without
the licensed inputs, use `node scripts/flagstaff/materials.mjs --cc0` and
the [original bough bake](forest.md). This replaces the local output with
the Poly Haven landscape. Use plain `--check` for that edition.
The cabin bake is independent of the landscape.

The [compositor](megascans.mjs) blends the colour variation and surface
slopes with weights derived from scan height and cavities. The ground
height map stays byte-identical to preserve root and stone elevations.
Two tapered 512 px masks share the alpha channel of `gravel-arm`. White
represents intact pavement. The road shader mirrors and skews the splits
around transverse joints before applying paint, repairs and snow.

## Poly Haven

The following base scans are [CC0 assets from Poly Haven](https://polyhaven.com/license).

| Surface | Scan | Artist | Tile width | Browser colour / data |
| --- | --- | --- | --- | --- |
| Asphalt | [Asphalt 01](https://polyhaven.com/a/asphalt_01) | Charlotte Baglioni and Dario Barresi | 2.08 m | 4096 / 2048 |
| Shoulder | [Gravel Ground 01](https://polyhaven.com/a/gravel_ground_01) | Rob Tuytel | 3.00 m | 1024 / 1024 |
| Earth | [Grass Ground](https://polyhaven.com/a/grass_ground) | Charlotte Baglioni | 2.51 m | 2048 / 1024 |
| Granite | [Tiger Rock](https://polyhaven.com/a/tiger_rock) | Dario Barresi | 2.55 m | 2048 / 1024 |
| Trunks | [Pine Bark](https://polyhaven.com/a/pine_bark) | Dimitrios Savva | 2.00 m | 1024 / 1024 |
| Guardrails | [Rust Coarse 01](https://polyhaven.com/a/rust_coarse_01) | Dimitrios Savva and Rico Cilliers | 2.20 m | 1024 / 512 |
| Fences | [Wood Planks Grey](https://polyhaven.com/a/wood_planks_grey) | Rob Tuytel | 1.50 m | 1024 / 512 |
| Verge | [Grass Medium 02](https://polyhaven.com/a/grass_medium_02) | Rico Cilliers and Rob Tuytel | 8 blade strips | 256 × 512 |
| Leaf litter | [Winter Leaves](https://polyhaven.com/a/winter_leaves) | Dimitrios Savva | 2.00 m | 1024 × 512 / 512 × 256 |
| Winter pasture | [Withered Grass](https://polyhaven.com/a/withered_grass) | Charlotte Baglioni | 2.00 m | 1024 brightness |
| Snow | [Snow 02](https://polyhaven.com/a/snow_02) | Rob Tuytel | 2.00 m on road | 1024 relief |

Tile widths come from Poly Haven’s asset metadata. Mobile devices use the
`mobile/` maps for asphalt, earth, snow and granite at half the listed width and
height. These are generated directly from the original 4K files. The gravel
albedo is graded towards the darker brown of the reference drive, with a
single correction shared between the terrain, turnouts and the main road.

For each square tile, `-color` contains sRGB albedo and `-normal` holds linear, OpenGL tangent-space
normals. The gravel source encodes normals in sRGB. The conversion decodes
that set before filtering and normalizes the normal maps after resizing.
Use the `-arm` map as linear data. R contains occlusion and G contains roughness.
These materials are dielectric, so B stores displacement recentered at 0.5.
For the original JPEGs only, displacement is in the separate `disp` file.

The [dry grass bake](grass.mjs) follows the opaque parts of eight individual
blades, then transfers detail from both Quixel atlases relative to each
stalk's mean colour. Each fills one vertical strip with its root at V = 0.
The [road verge](../../components/flagstaff/verge.ts) maps these strips onto
individual curved leaves and seed heads. The same atlas supplies the colour
variation in the flattened winter grass, low rosettes and fallen needles.

Six cells of the leaf atlas hold 31 cm patches of Winter Leaves, five
overlaid with fallen needles, broken shoots and woody debris. The other
two cells carry evergreen sprays for the curved ground cover meshes. Each
has matching colour, alpha and normal data. The CC0 bake uses simpler
leaflets cut from the original leaf scan. At Walker Ranch, the soil shader
samples the brightness of Withered Grass and Grass Dried from the
alpha channel of `ground-normal` at a separate UV scale. This keeps the
terrain shader within the WebGL 2 minimum of 16 fragment samplers. The
builder weights the base brightness by 65% ambient light and 35% scanned
occlusion, then adds the laid stems from the second scan. Mobile stores
this data at 512 × 512.

`snow-detail` packs the two slopes in RG and combines height, occlusion
and roughness in B. Its linear texture array also holds the ground normal,
rock normal and rock surface data. The loader generates mipmaps once after
the last copy, then frees the two staging textures used only by the array.
The road and terrain share this scan at the snow line.

## Surface depth

The [road shader](../../components/flagstaff/road-material.ts) traces the
view through the blue channel of Asphalt 01 and Gravel Ground 01. It uses
[interpolation at the first crossing](https://learnopengl.com/Advanced-Lighting/Parallax-Mapping)
and [adaptive sampling](https://www.realtimerendering.com/advances/s2006/Tatarchuk-POM.pdf#page=43).
A ray shorter than one filtered texel uses a single height estimate. Longer
rays use up to six intervals on desktop and three on mobile. Each probe
can read two asphalt orientations or one gravel orientation. The trace
fades out by 15 m and earlier when the grains become too small to resolve.
The estimated limits are ±3 mm for asphalt and ±6 mm for gravel.

The [terrain shader](../../components/flagstaff/terrain-material.ts) uses
one bounded offset from the Grass Ground height for the dirt and grass mat.
The cut banks and [outcrops](../../components/flagstaff/rocks.ts) share
the Tiger Rock projection. Both use heights already sampled for material
blending. Colour and normals move together while the original texture
gradients select the mip level. Snow boundaries, plant roots, road paint
and wheel contact stay anchored to the surveyed surface.

At 5.32%, compare the [morning ascent at 1:17](https://www.youtube.com/watch?v=tR_hP69zfBI&t=77s)
with the [afternoon descent at 10:22](https://www.youtube.com/watch?v=sPYfECgVtFg&t=622s).
The cliff is on the left going up and the right coming down. The morning
footage has a warm cast even on the pavement. The afternoon footage loses
detail in the brightest faces. Use the inclined seams and the contrast
between worn surfaces and exposed cuts as references. The lower rocks
retain the scan's warm grain in exposed bands and fade toward grey-brown
on weathered beds. Sun angle and exposure determine the highlights.

The smallest stones on the gravel side of the shoulder come from the scan.
Larger stones and chips spilled onto asphalt retain their geometry. Each
chip shares 15 vertices across 21 flat-shaded triangles. The same placement
seed keeps the retained stones in place when the car changes direction.

## Detail from the driving cameras

The road uses two scales of scanned occlusion for paint wear and aggregate.
Broader tyre paths vary along the lane, with fine streaks filtered by their
projected width. A higher dry roughness keeps these paths visible in low
sun. Where one asphalt orientation has full coverage the shader skips the
other orientation. On banks the shader fades out grazing rock projections
and skips their colour, normal and height reads at zero weight.

The [road grade](../../components/flagstaff/terrain-grade.ts) eases uphill
from the outer shoulder into the survey over 5 m on the near terrain rings.
Downhill ditches keep their short drainage profile. The wheel sampler,
plants and rocks follow the same graded ground. Gravel on both meshes uses
the same world coordinates. The terrain fades to the mean gravel roughness
and occlusion at the join, and both materials fade their fine normals there.
Soil patches and the relief in the grass scan break up the outer boundary.

The [gravel projection](../../components/flagstaff/gravel-shader.ts) varies
the phase of the 3 m scan across a smooth grid anchored to the ground. The
same deformation drives colour, surface normals, displacement, and the
texture footprint used for filtering. Where a stone's projected relief
falls below one texel, the shader reuses the height from the shoulder mask.
The two soil projections shift independently using the existing broad
terrain fields. Their fine normals fade between 46 and 108 m.

Run `node scripts/flagstaff/terrain-check.mjs` to check clearance and the
change in slope across the left shoulder over the 30 m starting at 0.24%.
Inspect this bank in low sun and midday light. For driving detail, compare
the uphill curve at 4%, the pines at 20% and the gravel approach at 99.97%.

## Fresh rubber

[Tire marks](../../components/flagstaff/tire-marks.ts) use a single-channel
strip in road coordinates, allocated on the first significant slide. Loaded
tires on asphalt leave a feathered trail based on slip, speed and normal
force. Rain reduces the deposit. A pause, seek or loss of contact breaks the
trail. Overlapping samples keep their maximum strength so a higher frame
rate does not darken the rubber.

The strip covers 96 m on desktop and 64 m on mobile, with 288 KiB and
128 KiB per copy in CPU and GPU memory respectively. It shifts in whole
rows as new marks approach either end. Between shifts, one partial upload
covers all tires marking the road that frame. The road shader samples it
only within the affected stretch and fades it at distance. No extra meshes
or render passes are needed. Marks outside the strip are discarded.

## Ground cover

The generator seeds each 5 m square in map coordinates. It uses the local
slope, estimated snow cover and road margins to place the plants. Sheltered
areas beneath the [mapped tree crowns](forest.md) collect more leaf litter
and fallen twigs. These small objects are estimates. Their positions stay
fixed when the camera returns to the same location. Nearby roots sit on the
interpolated terrain triangles, including the soil displacement applied by
the terrain shader. The footpath at Walker Ranch cuts through the low grass.
The shared contact map shades the ground beneath plants, stones and posts.
The road samples the same map on its gravel shoulder. Guardrails and signs
register their actual support positions once and only nearby cells contribute.
Grass, stones and branches shrink out of view at different distances to
limit geometry in the browser. Neighbouring tiles share corner values
that vary the height of dry shoulder grass. The densest pockets rely on
the gravel scan for small stones between tufts.

For March, a narrow band of short stubble and flattened straw starts
about 4.6 m from the road centre. It breaks up along exposed gravel,
rock and snow. Sheltered patches carry taller bunches with the first
green shoots. Fallen pine sprigs and woody fragments collect in the
leaf litter. Separate random sequences for grass, shrub stems and
evergreen runners keep the underlying stone placements stable.

The [shrub models](../../components/flagstaff/shrub.ts) use open fans on
exposed slopes and denser, more upright canes in sheltered ground.
Low bearberry and juniper use six curved sprays in two cells of the
litter atlas. Their texture coordinates select those cells directly.
This keeps the existing texture and material count. The plant forms
draw on [Boulder's foothill vegetation survey](https://bouldercolorado.gov/media/2491/download?inline=#page=57)
and [CSU Extension's winter guide](https://sam.extension.colostate.edu/wp-content/uploads/sites/2/2025/02/WINTER-25-NEWSLETTER-1.pdf#page=4).
Their species and precise locations are artistic estimates.

## Landscape detail scans

The textures in `public/flagstaff/r5/` derive only from CC0 scans from
[Poly Haven](https://polyhaven.com/license) and [ambientCG](https://docs.ambientcg.com/license/).
They load on desktop only.

| Use | File | Sources |
| --- | --- | --- |
| Rock cuts and cliffs | `assets/cliff-blocky-*` | [marble_cliff_03](https://polyhaven.com/a/marble_cliff_03) |
| Small stones | `assets/stone-surface-*` | [rock_boulder_cracked](https://polyhaven.com/a/rock_boulder_cracked) |
| Fallen limbs | `assets/bark-deadwood-*` | [bark_brown_01](https://polyhaven.com/a/bark_brown_01) |
| Meadow grass atlas | `ground-sward` | [Foliage001](https://ambientcg.com/a/Foliage001), [Foliage002](https://ambientcg.com/a/Foliage002), [Foliage003](https://ambientcg.com/a/Foliage003), [Foliage006](https://ambientcg.com/a/Foliage006), [grass_medium_01](https://polyhaven.com/a/grass_medium_01) |
| Straw mat | `ground-thatch-*` | [withered_grass](https://polyhaven.com/a/withered_grass), [grass_medium_01](https://polyhaven.com/a/grass_medium_01), [Ground073](https://ambientcg.com/a/Ground073) |
| Dry soil | `ground-grit-*` | [dry_ground_rocks](https://polyhaven.com/a/dry_ground_rocks) |
| Rubble | `ground-rubble-*` | [rocks_ground_08](https://polyhaven.com/a/rocks_ground_08) |
| Large-scale variation | `ground-macro` | [aerial_ground_rock](https://polyhaven.com/a/aerial_ground_rock), [aerial_grass_rock](https://polyhaven.com/a/aerial_grass_rock), [aerial_rocks_01](https://polyhaven.com/a/aerial_rocks_01) |
| Needle duff | `ground-duff-*` | [Ground076](https://ambientcg.com/a/Ground076), [Ground072](https://ambientcg.com/a/Ground072) |

`uv run scripts/flagstaff/r5/assets.py` prepares the sets listed in
[assets-catalog.json](r5/assets-catalog.json) as colour, normal and packed
occlusion, roughness and height maps. `uv run scripts/flagstaff/r5/ground-bake.py`
composes the `ground-*` textures from them. The
[texture loader](../../components/flagstaff/r5/optimize-textures.ts) block-compresses
opaque sets on the GPU, so shaders read only X and Y from their normal maps.

## Repeatability

With the viewer running locally, run `node scripts/flagstaff/materials-seek.mjs`
in the same [Chrome and Playwright environment](README.md) as the other review
tools. Set `FLAGSTAFF_URL` if the page is outside `http://127.0.0.1:3000/`.
The script approaches thirteen stops from both directions on a desktop and a
phone viewport, including the [Walker Ranch pasture](terrain.md#distant-lush-grass).
It compares the resulting PNGs within each session and reports all mismatches. This
catches changes in vegetation placement, snow boundaries or shadow textures
caused by the order in which a viewer loads terrain tiles.
