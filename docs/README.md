# Developer guide

[PROJECT B5](../README.md) · [Driving guide](drive.md) · [Project map](#project-map) · [Checks](#checks) · [Assets and deployment](#assets-and-deployment)

## Local setup

Run commands from the repository root. The game and showroom share a Next.js app, so one install covers both. The web build uses the checked-in models, audio and landscape. You can work on the game without Blender or the original survey files.

Use Node.js 26 and pnpm 12.31.0 as specified in [`.nvmrc`](../.nvmrc) and [`package.json`](../package.json). With nvm, run `nvm install` once and `nvm use` in subsequent shells. If needed, install pnpm with `npm install -g pnpm@12.31.0`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [the drive](http://localhost:3000/), [the showroom](http://localhost:3000/showroom) or [the development crash room](http://localhost:3000/crash) in a WebGL 2 browser. The first build needs access to Google Fonts.

## Project map

| To change | Start here |
| --- | --- |
| Home, settings and input | [Drive](../app/drive.tsx) connects [Home](../app/home.tsx), [pointer handling](../app/pointers.ts) and [touch controls](../app/touch-controls.tsx) to the game. |
| Scene and camera | [Viewer](../components/flagstaff/viewer.ts) loads the world and runs the Three.js render loop. [Chase](../components/flagstaff/chase.ts) handles the three driving cameras. |
| Road and landscape | [Survey](../components/flagstaff/survey.ts) reads [route and elevation data](../public/flagstaff). [Road](../components/flagstaff/road.ts) builds the visible surface. [Ground](../components/flagstaff/ground.ts) samples the surface at each tire. |
| Handling and power | [Session](../components/flagstaff/session.ts) advances the [vehicle](../components/flagstaff/dynamics.ts) and [drivetrain](../components/flagstaff/powertrain.ts). See [Casual mode](../scripts/flagstaff/casual.md), [chassis calibration](../scripts/flagstaff/dynamics.md) and [Stage III gearing](../scripts/flagstaff/powertrain.md). |
| Bodywork and wheels | The [assembly](../cars/1998b5a4/app/b5/assembly.ts) and [finishes](../cars/1998b5a4/app/b5/finishes.ts) are shared. The [driving rig](../components/flagstaff/car.ts) adds suspension travel, wheel pivots and brake lights. |
| Showroom | [Showroom page](../app/showroom/page.tsx) mounts the [car viewer](../cars/1998b5a4/app/b5/showroom.tsx) and [dyno](../app/showroom/performance.tsx). The [studio](../cars/1998b5a4/app/b5/studio.ts) creates the floor and lights. |
| Collisions and glass | Start with [collisions](../components/flagstaff/collisions.ts), [deformation](../components/flagstaff/crumple.ts) and [glass](../components/flagstaff/glass). Reproduce a hit in the [crash room](drive.md#crash-room). |
| Sun, weather and sound | [Astronomy](../components/flagstaff/astronomy.ts) sets the sun and moon. [Lighting](../components/flagstaff/lighting.ts) and [atmosphere](../components/flagstaff/atmosphere.ts) shade the scene. The [mixer](../components/flagstaff/audio.ts) uses [local clips](../public/audio). |

### How a frame works

[Drive](../app/drive.tsx) creates the viewer and passes in controls and settings. The viewer loads the survey and B5, creates a session, then asks it for a pose to draw. The session runs physics at **240 Hz** and interpolates the displayed pose between steps. Keep tire forces and collisions in the fixed step so handling stays consistent across display refresh rates.

[Game types](../components/flagstaff/game.ts) use SI units and radians. Y points up. At zero yaw the car faces negative Z. Wheels are ordered front left, front right, rear left, rear right.

[Course](../components/flagstaff/course.ts) converts between slider percentages and survey stations. The survey extends past both ends of the playable road, so use `meters(percent)` and `percentage(meters)` for conversions. The URL parameter `m` takes a station in metres. Try [a wet bend](http://localhost:3000/?m=2499&wet=0.74) or [higher sun](http://localhost:3000/?m=8170&azimuth=128&altitude=25).

The game replays a recorded drive as a wireframe ghost car with no collisions. The ghost button beside Play cycles through Easy, Hard and Off. Every page load starts on Easy. A dot on the minimap marks the ghost, blue for Easy and red for Hard. Replace `public/flagstaff/ghosts/easy.json` and `hard.json` to change the drives. `?ghost=<url>` loads another file for both levels and `?ghost=0` leaves the ghost out. The [ghost](../components/flagstaff/ghost.ts) reads `{ "version": 1, "fields": ["t", "x", "y", "z", "yaw", "pitch", "roll"], "frames": [[...], ...] }` in `VehicleState` units, with `t` in seconds. `y`, `pitch` and `roll` are optional. The ghost starts on the first driving input and follows the same clock as the player.

`?ghost=live` replaces the recordings with the trained policies driving in real time. The [live ghost](../components/flagstaff/live-ghost.ts), `public/flagstaff/ghosts/live.bin`, which holds the WebAssembly simulation and the Hard checkpoint, and `live-easy.bin`, which holds the Easy checkpoint and seeds known to finish, download only with that flag. Each drive samples new actions; add `&seed=N` to repeat one. `rl/live/build.py` rebuilds the bundle.

`?ghost=race` starts a [racing rival](../components/flagstaff/race-ghost.ts) in the left lane. An Easy rival waits half a second at the start line and eases onto the throttle over the next four seconds. It sees your car and collides with it, using the same response for both cars as in training. Contact causes no damage. A rival that crashes or gets stuck rejoins the road clear of you. To swap in another checkpoint, run `python3 rl/live/build.py path/to/checkpoint.bin`, which rewrites `public/flagstaff/ghosts/race.bin`.

### Mobile loading and recovery

The [scene loader](../components/flagstaff/loading.ts) retries a transient download failure once. A request times out after 25 seconds without data. If no loading step or transfer advances for 60 seconds, the drive offers Retry. Both timers pause while the tab is hidden. The optional relief image can arrive after the road is ready.

Phones download textures in parallel and decode up to three at once. Route indexing overlaps elevation decompression. The viewer tests shadow sampling while assets load.

On mobile browsers with `KHR_parallel_shader_compile`, the [shader queue](../components/flagstaff/shader-queue.ts) tracks individual GPU programs. The car, mirrors and shadow variants compile during snow and landscape preparation. The local scenery follows once the scene has selected its visible tiles. Hidden damage parts, alternate wheels and inactive tiles can keep compiling during warmup and after Play. They remain drawable on demand. Mobile browsers without the extension use bounded batches before Play.

A lost WebGL context requires a fresh viewer because the drive releases texture sources after upload. Recovery keeps the trip clock and mileage, parks the car at its last route station and starts mobile rendering at 75% scale. Stable driving restores resolution. A second loss within a minute offers a manual retry.

## Checks

Use `pnpm lint`, `pnpm type-check` and `pnpm test` for the standard checks. For a production preview, stop the dev server, run `pnpm build`, then `pnpm start`.

| Change | Focused check |
| --- | --- |
| Drive or rendering | With Chrome installed and the server running, use `pnpm test:drive` in another terminal. For screenshots at specific course percentages, run `node scripts/flagstaff/check.mjs 4.50 68.14 94.25`. |
| Mobile startup | Run `pnpm test:startup` against a production preview in Chrome. It interrupts downloads and forces a WebGL context loss during Play, then checks that the car returns parked at the same station. |
| Mobile shaders | Run `node scripts/flagstaff/shader-check.mjs` with Chrome and the server running. It compares five rendered frames with and without parallel compilation and checks that all deferred programs eventually link. |
| Damage | With Chrome and `pnpm dev` running, use `pnpm test:crash`. The crash room returns 404 in production. |
| Landscape detail | `pnpm test` includes the checks in [scripts/flagstaff/r5](../scripts/flagstaff/r5). `?r5=0` restores the [earlier landscape and loader](../scripts/flagstaff/rendering.md#landscape-detail-and-faster-startup). |
| Glass | Run `node scripts/flagstaff/glass/laminated-check.mjs` and `node scripts/flagstaff/glass/tempered-check.mjs`. |
| Audio | With Chrome installed, run `pnpm test:audio`. Add `--render` for the [listening checks](../scripts/flagstaff/audio.md#listening-checks). |
| B5 model | Compare [left](http://localhost:3000/showroom?detail=FenderLeft) and [right](http://localhost:3000/showroom?detail=FenderRight) profiles. The [fender](../scripts/flagstaff/fender-check.mjs) and [mirror](../scripts/flagstaff/mirror-check.mjs) checks measure the exported geometry. |

Browser checks default to port 3000. Set `FLAGSTAFF_URL` to target another server. Screenshots and audio renders go under `build/flagstaff/check/`. Use [the frame meter](http://localhost:3000/?fps=1) to see frame rate, 95th percentile frame time and mobile resolution scaling. See [rendering and performance](../scripts/flagstaff/rendering.md) for repeatable comparisons.

## Assets and deployment

- **Shared car.** `public/b5` links to [the car assets](../cars/1998b5a4/public/b5). One export updates the drive and showroom. [Car notes](../cars/1998b5a4/README.md) cover the standalone viewer and model rebuild.
- **Landscape.** [Production notes](../scripts/flagstaff/README.md) cover survey processing and terrain generation. The optional [Blender workflow](../scripts/flagstaff/blender.md) uses `uv run scripts/flagstaff/blender.py` followed by `uv run scripts/flagstaff/blender_verify.py`. Back up manual edits before rebuilding the scene or exported rocks.
- **Local files.** Keep original photos, videos, source archives, Blender masters and comparison galleries out of Git and public assets. Store working files in the ignored `build/` and `cars/1998b5a4/references/` directories. Check the [material inventory](../scripts/flagstaff/materials.md) and [car credits](../cars/1998b5a4/public/b5/credits.txt) before sharing assets. The processed Megascans maps ship as part of the game.
- **Images.** The [README](../README.md) uses [in-game renders](images/) from the *Last Light* trailer cameras. The cover uses shot 451 at 5:39 PM. The collage uses frames 275, 326, 230, 422 and 614 in reading order, with the snowy finish set to 5:16 PM. For the separate [social preview](../public/og/b5.jpg), run `node scripts/flagstaff/og.mjs` with Chrome installed to render the 55 mm roadside view at 28.23% of the route, 7:29 AM.
- **Hosting.** Use the repository root for Next.js. On Vercel CI, [stage-car.mjs](../scripts/stage-car.mjs) copies the car assets in place of the symlink. [Social metadata](../app/social.ts) uses `VERCEL_PROJECT_PRODUCTION_URL` by default on Vercel. Set `SITE_URL` to the full public URL before building elsewhere.
