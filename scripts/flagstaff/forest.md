# Flagstaff forest

Run these commands from the repository root after building the [terrain](elevation.md)
and [road alignment](route.md). The first two generate the inventory and the
needle atlas. The last one checks the local inventory and compares broad
forest cover against the aerial tile when available.

```sh
uv run scripts/flagstaff/forest.py
uv run scripts/flagstaff/asset_bough.py
uv run scripts/flagstaff/forest.py --check
```

[asset_bough.py](asset_bough.py) grows four ponderosa boughs from geometric
needles and bakes `bough-atlas.webp` in Cycles under a soft dome. It needs no
scans and keeps the layout, mean colour and coverage of the earlier atlas.

The earlier atlas remains in `public/flagstaff/legacy/bough-atlas.webp` and
appears with `?assets=0`. `uv run scripts/flagstaff/forest-bough.py` writes a
CC0 version there. To reproduce the licensed version, place both licensed 4K
[Quixel Pine Branches archives](materials.md#quixel-megascans) in
`build/flagstaff/megascans/` as `pine_branches_rfeit2_4k.zip` and
`pine_branches_rfeiz2_4k.zip`. The offline bake used the original 4K Pine
Tree 01 twig maps cached as `diff.jpg` and `alpha.png` under
`/tmp/flagstaff-forest`. Substitute your own cache path or omit `--inputs`
and its path to fetch the two CC0 maps from Poly Haven.

```sh
uv run scripts/flagstaff/forest-bough.py --inputs /tmp/flagstaff-forest --megascans build/flagstaff/megascans
```

The builder verifies both local archives against [their SHA-256 hashes](materials.sha256.json)
before writing that atlas. The original scans stay outside the site.

## Canopy estimates

The [2020 DRCOG survey](https://usgs-lidar-public.s3.amazonaws.com/CO_DRCOG_1_2020/ept.json)
supplies both the bare earth and the returns above ground. The builder fetches
USGS 3DEP Entwine nodes through level eight within a buffer around Flagstaff Road.
The current selection contains 825 point tiles and about 43 million returns before
filtering. A cache under `build/flagstaff/forest-ept` avoids repeating downloads.

1. Convert horizontal coordinates from Web Mercator to UTM zone 13N.
2. Subtract the best available local DEM from unclassified returns, using the
   common NAVD88 datum. Find the highest remaining return per square metre.
3. Find local maxima on the smoothed canopy. Weight nearby high returns to
   estimate the crown centre and use half-height coverage to estimate diameter.
4. Remove isolated points, known roofs, road encroachments and duplicate peaks.
   Thin small trees in the distance. The viewer also clears modelled turnouts.

The six-byte records in [trees.bin](../../public/flagstaff/forest/trees.bin)
are headerless. Little-endian signed 16-bit X and Z store quarter metres in the
same local frame as the road. Two unsigned bytes store tree height and crown
diameter in decimetres. The ground height comes from the terrain at load time.

The current inventory contains 110,737 crown estimates, including 4,329 within
30 m of the road. The Spearman correlation between crown count and mean
[USGS orthoimage](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer)
brightness was −0.781 across 549 lower mountain cells measuring 64 m on a
side. This is a check that darker woodland and lighter meadows broadly line up.
Overlapping crowns, shadows, steep rock and structures introduce uncertainty.
A crown centre can differ substantially from the trunk. Neither the stem count
nor the plant species have been verified tree by tree.

On the lower mountain distant views also use [boulder.py](boulder.py).
The builder finds likely crowns in the USGS imagery, tests the slope and
rejects cliff edges, the three traced sandstone faces and their summit
areas. The buffer includes space for the width of the branches. Across
the canyon, the viewer reuses tall returns from `trees.bin` beyond the
local forest draw distance. This keeps the intervening slope wooded
from both directions of travel. These simple distant crowns use the same
needle atlas as the nearby pines.

## Appearance

Both Blender and Three.js use this inventory and the same source needle maps.
[Poly Haven Pine Tree 01](https://polyhaven.com/a/pine_tree_01) by Rico Cilliers
and Rob Tuytel supplies the CC0 4K needle colour and coverage maps. The texture
builder assembles branched sprays from the twig UV island. The 1024-pixel
Blender cutout stays CC0. Trunks use the scanned [pine bark maps](materials.md).

The 2048-pixel game atlas contains four sprays. The mixed bake grafts long,
fine fans cut from both Quixel colour and opacity maps onto the Poly Haven
shoots. It varies exposure by shoot so the clusters stay distinct through mip
filtering. The same seed keeps every shoot axis and root attachment fixed.
Reducing coverage to 128 levels saves transfer bytes while keeping the error
within one 8-bit step. The viewer loads one atlas in either case.

The WebGL viewer instances nine pine forms with position-seeded changes to
lean, bark and tint. Each form has its own sweep and branch collars. The
longest low arms are trimmed to clear the driving line while the upper
crown can overhang the road. The surveyed stems and collision posts stay fixed.

The pines group successive arms in loose whorls. Mature crowns have
drooping lower branches, crooked deadwood and occasional forked tops.
Needle fans start at staggered points along each limb. Where low sun
passes through them, the thinner sprays pick up more light. The bare
trees use bent leaders and small side shoots at the ends of their forks.
The upper aspen stand keeps its main forks in the distant model.

At load time the builder spreads the area of each permanent needle spray
through a 16 × 16 × 16 grid of one-metre cells around the prototype.
It samples this grid at the bark and needle vertices to shade the core of
the crown and lighten exposed tips. The grid is discarded after baking.
The renderer stores colours and normals at half precision when the browser
supports `Float16Array`. Texture coordinates, positions and twig offsets
keep full precision.

The near and middle meshes share their primary geometry and baked shading.
Fine wood tapers onto its centreline. Needle sprays stay on the branch and
lose coverage at slightly different rates along the tree. The broadest
outer fans stay visible through the middle distance and in the distant
profiles. This preserves the gaps against the sky as the car approaches.
The shadow pass uses a fixed subset of branches and sprays on both meshes.
Far slopes use 72 profiles rendered from the same nine models at eight
angles. The camera direction blends adjacent
profiles. Each billboard fits the widest view of its tree with a margin
for mip filtering. The atlas bake thickens horizontal branches by up to
half a texel per side to hold the connection to their needle sprays.
The renderer draws these profiles after the opaque terrain and rejects
empty pixels before calculating the light on the crown.
The mesh and atlas overlap for 28 m. On phones without multisampling,
slightly different thresholds on the atlas texels keep opaque patches
from switching together. The filtered shadows blend into projected crown
footprints as the trees approach the atlas transition.
A separate texture tracks ground contact and snowmelt around stems.

On desktop, the tallest bare shrubs appear at 61 m, with shorter ones
appearing progressively closer down to 52 m. On the compact tier these
distances are 43 and 34 m. The same curves control their ground contact.
Grass clumps keep a subset of their original blades out to 56 m on desktop.
The remaining blades narrow in place before the renderer drops their
triangles. Each tile caches the slope and shape of each ground contact
footprint. As the camera moves, the renderer reuses the same texels and
adjusts their strength with the plant's visibility.

For a close review, compare the low branches at 2,427 m and 2,623 m, the
uphill brush at 7,900 m, the aspen roots at 8,170 m and backlit pines on
the hill at 11,880 m. The [graphics checks](graphics-check.mjs) compare
the shared geometry and its shadows across both device tiers.

The leafless opening tree, creek stand, roadside brush and pale upper aspens
are inferred from the [winter footage](video.md). The viewer estimates groups
of thin trunks below merged crowns near 8.2 km. It adds saplings on the
upper snowy banks and varies frost with elevation, exposure and crown
height. The model also clears power lines and adjusts a few stems at
the crossing and Walker Ranch entrance. These edits use the observed
silhouettes and roadside landmarks in frames 3, 5, 12, 14, 48–61 and 75.
Tree shapes, branch positions, tree
species and undergrowth are artistic estimates. Blender uses its own detailed
prototypes, so individual branches and lighting differ between renderers.

## Grown trees

By default the viewer grows its pines and aspens in code at load time.
`?trees=0` or `?gfx=0` restores the earlier models and the downloaded
bough atlas.

- `trees-tufts.ts` grows eight needle-cluster modules as 3D needles and
  bakes them once into a 2048×1024 atlas (1024×512 on phones). Each
  module gets a tight trapezoid to limit overdraw.
- `trees-grow.ts` grows nine ponderosa pines from annual whorls. Limbs
  sag and turn up toward the light, and needle tufts sit near the tips.
  The middle tier keeps 55% of the clusters, favouring limb tips, and
  enlarges them.
- `trees-shading.ts` turns each cluster about its shoot axis to face the
  camera and rounds its normals. Side shoots share the foliage draw.
- `trees-aspen.ts` grows dormant aspens with ascending limbs and
  alternate side shoots.
- `trees-mask.ts` draws the coverage masks for the distant basin crowns.

## Layered canopy

By default the pines use a two-level foliage hierarchy. `?canopy=0`
restores the first generation of grown trees described above.

- `trees-aggregate.ts` assembles eight limb-scale aggregates from the
  needle modules and bakes both scales into one 2048×2048 atlas
  (1024×1024 on phones). Its mip chain is built explicitly to preserve
  each tile's coverage and most of its contrast.
- `trees-canopy.ts` groups each limb's tufts with k-means stretched
  along the limb and fits one aggregate to each group. Limbs hand over
  one by one between about 11 m and 35 m. The middle tier draws only
  aggregates, and the same aggregates cast shadows in both tiers.
- `trees-transfer.ts` traces sun visibility through a half-metre grid
  of each crown and fits first-order spherical harmonics per card.
- `trees-canopy-shading.ts` evaluates that fit in the vertex shader and
  eases from rounded tuft shading up close to crown-scale shading.
- `trees-impostor.ts` bakes the directional part of the fit into a
  second, low-resolution impostor atlas so distant crowns relight.
