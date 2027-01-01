# 1998 Audi A4 1.8T · B5

Open the [front bumper slider](build/B5-Front-Fit.html) to compare the grille, headlights, bumper and plate mount from 22 views. In the first ten, choose **Real car / After** to put the reference photo or video frame on the left. Camera alignment is approximate. The model keeps its CO-MTNS registration.

Inspect the [front bumper](http://127.0.0.1:3105/b5?detail=FrontBumper), [grille](http://127.0.0.1:3105/b5?detail=Grille), [driver's lamp](http://127.0.0.1:3105/b5?detail=LampLeft), [passenger's lamp](http://127.0.0.1:3105/b5?detail=LampRight) and [plate mount](http://127.0.0.1:3105/b5?detail=FrontPlate) in the showroom.

The earlier [bodywork slider](build/B5-Coachwork.html) covers 23 views of the doors, fenders, roof, trim and wheels. The comparison galleries and their source images are local only.

Open [the editable Blender scene](assets/B5-Rebuilt.blend), [the front and side comparison](build/B5-Body.html), [the fit comparison](build/B5-Fit.html) or [the full reference gallery](build/B5-Optics.html). The HTML galleries work offline. Their 3D links use the local showroom.

The front and side comparison includes 40 photo crops and eight extra angles. Choose **Previous A4** to compare the two builds. Use **Slider** to check alignment, click to zoom and drag to pan. The [front camera](http://127.0.0.1:3105/b5?photo=front) uses an estimated pose from the straight-on photo.

Inspect the front bumper and wheel openings from the [driver side](http://127.0.0.1:3105/b5?detail=FenderLeft) and [passenger side](http://127.0.0.1:3105/b5?detail=FenderRight). Both cameras use the same height and framing. The local [front fender comparison](build/B5-Fenders.html) includes the original side photograph, the previous model and the revised car. The gallery and reference photographs stay local.

## Showroom

Run these commands from this folder (`cars/1998b5a4`) with Node 26 and pnpm 12.31.0. This folder has its own package, lockfile and Next.js build.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Visit [the showroom](http://127.0.0.1:3105/b5). For live editing use `pnpm dev` with the production server stopped. The first production build needs network access for Red Hat Text. Run `pnpm type-check` and `pnpm lint` to check the source.

The showroom displays the A4 from `rebuilt.glb` under a studio ring light. Tap the camera to expand the four views. Use **Exterior** for the turntable, **Cockpit** for the driver's seat, **Engine** to raise the hood and **Brakes** to remove the front left wheel. Previous comparison models remain available in the offline galleries. The parent game's `/showroom` adds the Stage III performance panel for its simulated drivetrain.

Select **Wheels** in the exterior view or open a specific set with `?wheels=b7`, `?wheels=avus` or `?wheels=v710`. The [shared wheel assembly](app/b5/wheel-fit.ts) fits the same three sets to the driving model. Run `pnpm check:viewer` against the running showroom to check camera and wheel changes. Add `--posters` after a model, lighting or framing change to refresh both landscape and portrait opening images for each set. Use `SHOWROOM_URL` to point the check at the parent app’s `/showroom` route.

## Files to keep together

- `assets/B5-Rebuilt.blend` holds the fitted A4, switchable S4 parts and 37 cameras. The Blender text block **B5 fit** explains the camera markers, hood and registration variants.
- `assets/B5.blend` and `assets/B5-Scan.blend` are earlier masters. The rebuilt scene stores relative references to the scan.
- `app/b5/` contains the viewer, paint, lighting, component toggles and camera data. `public/b5/` holds four GLBs, the lighting environments, pavement and [credits](public/b5/credits.txt).
- `scripts/b5/` contains the Blender generation and fitting code. `build/donor/` includes the imported S4 and its textures. `build/optics/` includes calibration, camera solves, video frames, comparison scripts and renders. Earlier studies and Blender snapshots also live under `build/`.
- `references/` contains the original A4 and S4 archives, photographs and both walkaround movies. The early comparison inputs and helper scripts are in `build/b5-tools/`.

**Back up the entire folder, including ignored files.** Git ignores Blender files, references and the build directory. A Git checkout alone omits those working files. The parent Flagstaff app imports the shared assembly, materials and showroom from this folder. Its `public/b5` symlink serves this same asset directory. The reference files and Blender working set stay local.

## Rebuild the model

The generation scripts write over their corresponding outputs. Save manual Blender edits separately before regenerating. The wrapper uses uv with Python 3.11 and Blender 4.5.4. Run `pnpm install --frozen-lockfile` first for gltfpack.

```sh
# Use the fitted scan and cached S4 import to regenerate the GLB and Blender scene.
./scripts/blender scripts/b5/donor.py

# To export just public/b5/rebuilt.glb, use the preview option.
./scripts/blender scripts/b5/donor.py --preview
```

To regenerate all preceding stages from the local source archives, run the following in order.

```sh
mkdir -p assets build
./scripts/blender scripts/b5/build.py
./scripts/blender scripts/b5/scan_parts.py
./scripts/blender scripts/b5/quattro.py references/1998-audi-a4-quattro.zip
./scripts/blender scripts/b5/scan.py
./scripts/blender scripts/b5/donor.py references/2000-audi-s4.zip
```

## Cabin materials

The road car and showroom preload `public/b5/upholstery.webp` beside the GLB. The [trim shader](app/b5/upholstery.ts) projects the same quarter-metre grain sample onto the smooth ivory upholstery, satin steering rim and textured horn surround. A smaller, shallower impression follows the existing embossed navy vinyl on the dash and doors. The short carpet pile follows the original UVs around the floor, transmission tunnel, parcel shelf and door pockets. The pedal grooves follow the original pedal faces as they move.

A [period 1998 A4 review](https://www.theautochannel.com/vehicles/new/reviews/1998/lhill_a4.html) documents the Ecru and Navy combination. Keep the existing plain ivory seats and trim for this car.

The [1998 A4 Quattro instrument panel catalog](https://www.audipartsgiant.com/parts-list/1998-audi-a4_quattro/body-hardware/instrument-panel) lists Maritime Blue under suffix 1VE. A [contemporary visit to Peguform](https://www.plasticstoday.com/plastics-processing/the-nearly-all-plastic-dashboard) describes the molded PVC skin over polyurethane foam. The highlights and grain follow that construction. In daylight the dials have pale print on graphite, with red secondary markings and a dark LCD behind the digits.

The [badge geometry](app/b5/badges.ts) is fitted once before batching. All three quattro plaques share a raised black wordmark and the same chrome as the rear rings, A4 and 1.8T. The T has a tapered red insert on the right. The geometry checks in `scripts/flagstaff/cockpit-check.mjs` in the parent project test the exposed chrome and insert separately.

The [sport wheel](app/b5/steering.ts) uses the original wheel and badge proportions. The existing 384 mm outside diameter sets the scale. The polished wrap has a finer grain than the airbag cover, with dark stitching on the inside and two joints beside the lower spoke. The insert uses the separate close-up's four rings on red enamel and two plain silver bars. The ring of shallow dimples, chrome rings, embossed horns and AIRBAG lettering follow the full wheel photo.

Inspect the [whole wheel](http://localhost:3000/showroom?detail=Steering), [inside stitching](http://localhost:3000/showroom?detail=Stitching), [horn pad](http://localhost:3000/showroom?detail=Horn) or [lower badge](http://localhost:3000/showroom?detail=Badge). The car template retains the fitted geometry for both the showroom and the rotating column on the road.

The checked-in texture is ready to use. To rebake it, keep the licensed 4K archives [Top Grain Smooth Black](https://www.fab.com/listings/b6eb212b-7364-41c2-9121-d9cc301cbea2) and [Plush Carpet](https://www.fab.com/listings/aea27a63-30ce-43fe-b7ec-cb9070f0ef31) in the parent project's `build/flagstaff/megascans/` directory. Run the following command from the car folder. An optional directory argument selects another local archive directory.

```sh
node scripts/upholstery.mjs
```

The [baker](scripts/upholstery.mjs) checks both archives against their SHA-256 hashes. It packs the leather bump, displacement and occlusion into the luminance of a 1024 px tile, broader creases into red minus luminance, and carpet height, occlusion and fuzz into blue minus luminance. The renderer reads this texture as linear data, preserving the upholstery colours from the fitted A4.

## Render and verify

From the parent project, run `node scripts/flagstaff/fender-check.mjs` and `node scripts/flagstaff/trim-check.mjs` after exporting. These measure the compressed model, including rear arch curvature, door normals, roof inset, washer seats, lower apron and the S4 exhaust tips. The front cooler opening and rear fuel door remain asymmetric.

The closed glass sits about 0.75 mm below the roof, estimated from the photos. The rolled exhaust rims follow the supplied S4 model's 65 mm outside diameter and 73.34 mm spacing. The shoulder cuts and raised tire lettering use the existing wheel geometry. The [rubber finish](app/b5/machining.ts) adds wear and small cuts between the grooves, with the fine pattern estimated from the visible shoulders.

Install Google Chrome for the Playwright checks. Run these from the car folder. The render commands refresh the A4 captures and galleries while keeping the previous model captures for comparison.

```sh
# Regenerate the A4 renders and offline comparisons
node build/optics/panelshots.cjs after
node build/optics/lines2/gallery.cjs
node build/optics/test.cjs a4
node build/optics/extended.cjs return/new
node build/optics/comparison.cjs
node build/optics/revisit/fit.cjs

# Check the saved galleries
node build/optics/revisit/verify.cjs
node build/optics/verify.cjs
# With the showroom running on port 3105 in a second terminal
node build/optics/lines2/verify.cjs
pnpm check:viewer
```

`build/migration-original.sha256` records the source files at move time. `build/migration-current.sha256` covers those same files after updating paths. Run `shasum -a 256 -c build/migration-current.sha256` before making further edits to check the migrated snapshot. Later edits and regenerated output will change those hashes.
