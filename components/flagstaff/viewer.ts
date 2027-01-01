import { release } from "./release";
import { displayQuality } from "./display-quality";
import { spray } from "./spray";
import { driveAudio } from "./audio";
import { DEFAULT_MINUTES, skyAt } from "./astronomy";
import { chase, DEFAULT_FOV, type CameraView } from "./chase";
import { createCollisions } from "./collisions";
import { loadCarModel, mountCar } from "./car";
import { start, end } from "./course";
import { roadPreview } from "./preview";
import { session } from "./session";
import { houses } from "./houses";
import { boulder, readBoulder } from "./boulder";
import { rails } from "./rails";
import { forest } from "./forest";
import { foliageShadows } from "./forest-shading";
import * as THREE from "three";
import { survey } from "./survey";
import type { Layer, World } from "./world";
import { film, lighting, solarVector, sunshine } from "./lighting";
import { terrain } from "./terrain";
import { outcrops } from "./rocks";
import { road } from "./road";
import { signs } from "./signs";
import { verge } from "./verge";
import { compact, landscapeScans, roadScans } from "./assets";
import { bakedAsset } from "./baked-assets";
import { useGrownTrees } from "./trees-switch";
import { measuredFetch, sceneURL, type AssetFetch, type SceneProgress } from "./loading";
import { shadowSampling } from "./shadow-sampling";
import { mobileRenderScale } from "./render-scale";
import { prepareSunlight } from "./sunlight";
import { rearView } from "@/cars/1998b5a4/app/b5/rear-view";
import { blockCompressor } from "./render-budget-bc7";
import { compactShadowMaps, frameEnabled, renderBudget, renderBudgetEnabled } from "./render-budget";
import { smooth } from "./smooth-switch";
import { frameState } from "./smooth-state";
import { loadTracker } from "./smooth-loading";
import { gpuIdle, warmDrive } from "./smooth-warmup";
import { surveySnow } from "./smooth-snow";
import { landform } from "./landform-switch";

// Only the array uses these two scans. The rock layers also serve the
// standalone outcrops and scattered stones as ordinary 2D textures.
const terrainOnly = ["ground-normal", "snow-detail"];
const arrayLayers = [...terrainOnly, "rock-normal", "rock-arm"];

async function decodeScan(
  url: string, signal: AbortSignal, useBitmap: boolean, request: AssetFetch, priority: RequestPriority,
) {
  const response = await request(url, { signal, priority });
  if (!response.ok) throw new Error("Could not load " + url);
  // Chrome can reject blob() on several concurrent, large preloads even
  // after a successful response. Finish reading each body before decoding.
  const bytes = new Blob([await response.arrayBuffer()], {
    type: response.headers.get("content-type") ?? "",
  });
  // WebGL skips UNPACK_FLIP_Y for bitmaps, so orient them during decode.
  if (useBitmap && typeof createImageBitmap === "function") {
    try {
      const image = await createImageBitmap(bytes, {
        imageOrientation: "flipY",
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      });
      const texture = new THREE.Texture(image);
      texture.needsUpdate = true;
      texture.onUpdate = () => {
        image.close();
        texture.onUpdate = null;
      };
      return texture;
    } catch {
      signal.throwIfAborted();
    }
  }
  const source = URL.createObjectURL(bytes);
  try {
    return await new THREE.TextureLoader().loadAsync(source);
  } finally {
    URL.revokeObjectURL(source);
  }
}

function materials(
  mobile: boolean,
  signal: AbortSignal,
  request: AssetFetch,
  scanReady: (file: string, texture: THREE.Texture) => void,
) {
  async function upload({ file, repeat, full, small }: (typeof landscapeScans)[number], priority: RequestPriority) {
    // A decoded WebP bitmap can still upload as blank on mobile. Use
    // the image-element path there and for the verge's canvas readback.
    const url = mobile && small ? small : full;
    const texture = await decodeScan(bakedAsset(url), signal, !mobile && file !== "ground-arm", request, priority);
    if (!repeat || file.endsWith("color")) texture.colorSpace = THREE.SRGBColorSpace;
    if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    if (terrainOnly.includes(file)) {
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
    }
    texture.anisotropy = mobile ? 2 : file.startsWith("asphalt") || file === "regional" ? 8 : 4;
    signal.throwIfAborted();
    scanReady(file, texture);
  }
  return {
    // Grown trees bake their own needles at load.
    landscape: Promise.all(landscapeScans.filter(scan => !(useGrownTrees && scan.file === "bough")).map(scan => upload(scan, "auto"))),
    // Start both groups immediately. Observe any errors now, even if the
    // road maps finish before the car and terrain are ready.
    pavement: Promise.allSettled(roadScans.map(scan => upload(scan, "low"))),
  };
}

type ViewSettings = { fov: number; driverFov?: number; minutes: number; headlights?: boolean };

export async function createViewer(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  progress?: SceneProgress,
  initialSettings: ViewSettings = { fov: DEFAULT_FOV, minutes: DEFAULT_MINUTES },
  previousMeters = 0,
) {
  const mobile = progress?.mobile ?? matchMedia(compact).matches;
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    powerPreference: "high-performance",
  });
  if (!gl) throw new Error("WebGL 2 unavailable");
  const request = progress ? measuredFetch(progress) : fetch;
  const assetURL = progress ? sceneURL : (path: string) => path;
  // A Promise continuation alone cannot let the browser paint. Yield at
  // actual handoffs between expensive jobs, never to pace the byte meter.
  const track = loadTracker(progress, mobile, landscapeScans.length + roadScans.length - Number(useGrownTrees), signal);
  async function stage(label: string, id?: string) {
    signal.throwIfAborted();
    if (!progress) return;
    if (track.active) return id ? track.enter(id) : track.landscape();
    progress.stage(label);
    if (!document.hidden) {
      await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
      signal.throwIfAborted();
    }
  }
  const relief = new Image();
  relief.src = assetURL("/flagstaff/relief.webp");
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl, alpha: false });
  const maps = new Map<string, THREE.Texture>();
  let resolution = 0;
  const loading = new AbortController();
  const pending = AbortSignal.any([signal, loading.signal]);
  const packer = !mobile && frameEnabled() ? blockCompressor(renderer) : undefined;
  const scans = materials(mobile, pending, request, (file, texture) => {
    // Upload as each decode lands. Save the size before releasing the bitmap.
    if (file === "ground-normal") resolution = texture.width;
    if (packer) texture = packer.compress(file, texture);
    maps.set(file, texture);
    renderer.initTexture(texture);
    // After upload phones only need source images for the array copy
    // below and for the verge's ground-arm readback.
    if (mobile && file !== "ground-arm" && !arrayLayers.includes(file)) texture.image = null;
    track.decoded();
  });
  const [data, model, basin] = await Promise.all([
    survey(pending, request),
    loadCarModel(pending, request),
    readBoulder(pending, request),
    scans.landscape,
    // Keep the route line usable if the optional relief image is absent.
    relief.decode().then(
      () => progress?.bytes("/flagstaff/relief.webp"),
      () => {
        pending.throwIfAborted();
        progress?.omit("/flagstaff/relief.webp");
      },
    ),
  ]).finally(() => packer?.dispose()).catch(error => {
    loading.abort();
    for (const texture of maps.values()) texture.dispose();
    renderer.dispose();
    throw error;
  });
  if (track.active) { track.end("decode"); await track.enter("materials"); }
  else progress?.stage("Preparing materials");
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = shadowSampling(renderer);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.24, 14500);
  const query = new URLSearchParams(location.search);
  function param(name: string, fallback: number, min: number, max: number) {
    const n = Number(query.get(name) ?? fallback);
    return Number.isFinite(n) ? THREE.MathUtils.clamp(n, min, max) : fallback;
  }
  const sky = skyAt(DEFAULT_MINUTES);
  // Keep the numerical study links working until the driver chooses a time.
  if (query.has("azimuth") || query.has("altitude")) {
    sky.minutes = initialSettings.minutes;
    sky.sun.copy(solarVector(param("azimuth", 100, 0, 360), param("altitude", 14, 1, 89)));
  }
  const detail = arrayLayers.map(key => maps.get(key)!);
  const terrainScans = new THREE.DataArrayTexture(null, resolution, resolution, detail.length);
  // Allocate storage only. The layers are copied from GPU textures below.
  terrainScans.source.dataReady = false;
  terrainScans.wrapS = terrainScans.wrapT = THREE.RepeatWrapping;
  terrainScans.magFilter = THREE.LinearFilter;
  terrainScans.minFilter = THREE.LinearMipmapLinearFilter;
  terrainScans.generateMipmaps = true;
  terrainScans.anisotropy = detail[0].anisotropy;
  terrainScans.needsUpdate = true;
  const world: World = {
    assetURL,
    terrainScans,
    ...data,
    collisions: createCollisions(),
    camera,
    scene,
    renderer,
    mobile,
    windTime: { value: 0 },
    wetness: { value: param("wet", 0, 0, 1) },
    sky,
    sunDirection: sky.sun.clone(),
    shadowPhase: new THREE.Vector2(),
    photo(name) {
      return maps.get(name)!;
    },
    texture(name, map) {
      return maps.get(name + "-" + map)!;
    },
  };
  const sun = sunshine();
  const screenFit = displayQuality(renderer, mobile);
  const frame = film(world, sun);
  const layers: Layer[] = [];
  function dispose() {
    loading.abort();
    for (const layer of layers) layer.dispose?.();
    frame.dispose();
    screenFit.dispose();
    release(scene, maps);
    renderer.dispose();
  }

  const optimize = renderBudgetEnabled();
  const budget = mobile ? mobileRenderScale() : null;
  let width = 0, height = 0, viewHeight = 0, top = 0;
  function resize() {
    const w = Math.max(canvas.clientWidth, 1),
      h = Math.max(canvas.clientHeight, 1);
    // Frame the car in the playable area, even when Safari displays
    // additional rows of the scene through its translucent toolbars.
    const visible = Math.max(canvas.parentElement!.clientHeight, 1);
    const native = screenFit.fit(w, h, Math.min(
      window.devicePixelRatio,
      2,
      Math.sqrt((mobile ? 1200000 : 3350000) / (w * h)),
    ));
    const ratio = budget ? Math.min(native, Math.max(1, native * budget.scale)) : native;
    screenFit.publish(ratio);
    const bufferChanged = width !== w || height !== h || renderer.getPixelRatio() !== ratio;
    if (!bufferChanged && viewHeight === visible && top === -canvas.offsetTop) return;
    viewHeight = visible;
    top = -canvas.offsetTop;
    camera.aspect = w / viewHeight;
    camera.updateProjectionMatrix();
    // Safari can reveal more of the existing canvas without reallocating it.
    if (!bufferChanged) return;
    width = w;
    height = h;
    // Change canvas size and ratio together. Calling setPixelRatio then
    // setSize reallocates the drawing buffer twice on a quality change.
    renderer.setDrawingBufferSize(w, h, ratio);
    canvas.dataset.renderScale = String(Math.round(100 * ratio / native));
    // Three floors the drawing buffer but rounds the viewport. At a fractional
    // pixel ratio that can repeat a centre depth row and darken it in the
    // contact shading pass. Match the final viewport to the resolved textures.
    renderer.setViewport(0, 0, canvas.width / ratio, canvas.height / ratio);
  }

  try {
    signal.throwIfAborted();
    // One sampler for four linear scans leaves two slots for the ridge
    // and headlamp shadows, including on 16-unit WebGL 2 implementations.
    maps.set("terrain-scans", terrainScans);
    renderer.initTexture(terrainScans);
    const area = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(resolution, resolution));
    detail.forEach((texture, layer) => {
      // Generate the array mip chain once, after the last layer arrives.
      terrainScans.mipmapsAutoUpdate = layer === detail.length - 1;
      renderer.copyTextureToTexture(texture, terrainScans, area, new THREE.Vector3(0, 0, layer));
      if (layer < terrainOnly.length) {
        texture.dispose();
        maps.delete(terrainOnly[layer]);
      }
      if (mobile || layer < terrainOnly.length) texture.image = null;
    });
    track.end("materials");
    await stage("Assembling car", "car");
    const car = mountCar(world, model, sun);
    layers.push({ dispose: car.dispose });
    const mirror = rearView(model, renderer, mobile, frameEnabled());
    if (mirror) layers.push({ dispose: mirror.dispose });
    // Keep network-dependent layers in flight together. The smaller native
    // image and Three loaders don't expose a response stream. Confirm them
    // at decode if the browser omitted a preload from Resource Timing.
    async function layer(task: Promise<Layer>, ...files: string[]) {
      const result = await task;
      for (const file of files) progress?.bytes("/flagstaff/" + file);
      return result;
    }
    track.end("car");
    await stage("Building landscape");
    const boom = { value: true };
    const scenery = [
      layer(lighting(world, sun, frame.plains), "stars.bin", "sky.webp", "probe.webp"),
      layer(terrain(world, car.model, basin.exposure), "forest/trees.bin"),
      forest(world, frame.samples, frame.ridge, sun.direct, car.lamp, boom),
      layer(outcrops(world, car.lamp, sun.direct), "rocks.glb"),
      signs(world, signal, request),
    ];
    let built = 0;
    const settled = await Promise.allSettled(scenery.map(async (task, i) => {
      const result = await task;
      if (track.active) track.built(i);
      else progress?.stage(`Landscape · ${++built}/${scenery.length}`);
      return result;
    }));
    const lead = layers.length;
    for (const result of settled) if (result.status === "fulfilled") layers.push(result.value);
    const failure = settled.find(result => result.status === "rejected");
    if (failure) throw failure.reason;

    // Build the landscape during transfer and decode of the asphalt and
    // gravel normal and ARM maps. Rails are the first to need the asphalt.
    const scanFailure = (await scans.pavement).find(result => result.status === "rejected");
    if (scanFailure) throw scanFailure.reason;
    const jobs = new Map<Layer, string>([[layers[lead], "bake"], [layers[lead + 1], "ground"], [layers[lead + 2], "stand"]]);
    await stage("Placing buildings", "rails");
    layers.push(rails(world));
    track.end("rails");
    await track.enter("town");
    layers.push(houses(world), await boulder(world, basin, sun, frame.ridge));
    track.end("town");
    await stage("Building roadside", "verge");
    layers.push(await verge(world, frame.samples));
    track.end("verge");
    await stage("Building road", "road");
    const roadway = road(world, frame.samples);
    layers.push(roadway);
    let carried = false;
    layers.push({ update: (_s, _rear, cut) => { car.bake(cut); carried = roadway.reflect(); } });
    track.end("road");
    await stage("Preparing shadows", "shadows");
    const drive = session(world, initialSettings.minutes, previousMeters);
    const preview = roadPreview(world, drive.contact);
    const audio = driveAudio(world);
    layers.push({ dispose: audio.dispose });
    const particles = spray(world, drive.contact);
    layers.push({ dispose: particles.dispose });
    layers.unshift(await prepareSunlight(world, frame.ridge, car.model, car.wheelPose, drive.contact, car.lamp));
    foliageShadows(scene);
    const view = chase(world, drive.contact, car.model);
    const initial = param("m", start, start, end);
    drive.place(initial);
    preview.begin(drive.station);
    resize();
    track.end("shadows");
    if (smooth && landform) {
      await track.enter("snow");
      await surveySnow(world, part => track.pause("snow", part));
      track.end("snow");
    }
    // A stopped car still advances the sky and instruments. On mobile,
    // 1 cm of drift at 100 m is less than an eighth of a shadow texel.
    // Compare with the last depth pass so movement can't accumulate.
    const rayToleranceSq = mobile ? 1e-8 : 4e-10;
    const shadowRay = new THREE.Vector3();
    const shadowEye = new THREE.Matrix4(), shadowLens = new THREE.Matrix4();
    const shadowBody = new THREE.Matrix4();
    const shadowHubs = car.wheelPose.map(() => new THREE.Vector4());
    let reusable = false;
    // Let the suspension settle on a slope without repeatedly drawing
    // the same casters. On mobile 3 mm is 0.027 of a shadow texel.
    const positionTolerance = mobile ? .003 : .0005;
    const rotationTolerance = mobile ? .00005 : .00001;
    function samePose(a: THREE.Matrix4, b: THREE.Matrix4) {
      for (let i = 0; i < 16; i++) {
        if (Math.abs(a.elements[i] - b.elements[i]) > (i < 12 ? rotationTolerance : positionTolerance)) return false;
      }
      return true;
    }
    function updateShadowMap(stopped: boolean) {
      const still = stopped && !car.lamp.intensity && !world.wetness.value;
      if (still) car.model.updateWorldMatrix(true, false);
      if (still && reusable && shadowRay.distanceToSquared(world.sunDirection) < rayToleranceSq &&
          shadowLens.equals(camera.projectionMatrix) && samePose(shadowEye, camera.matrixWorld) &&
          samePose(shadowBody, car.model.matrixWorld) && shadowHubs.every((hub, i) => {
            const current = car.wheelPose[i];
            return Math.abs(hub.y - current.y) < positionTolerance && Math.abs(hub.w - current.w) < .0005;
          })) {
        return false;
      }
      reusable = still;
      if (still) {
        shadowRay.copy(world.sunDirection);
        shadowEye.copy(camera.matrixWorld);
        shadowLens.copy(camera.projectionMatrix);
        shadowBody.copy(car.model.matrixWorld);
        shadowHubs.forEach((hub, i) => hub.copy(car.wheelPose[i]));
      }
      return true;
    }

    function position(
      mode: "home" | "play", { fov, driverFov, minutes, headlights }: ViewSettings, dt: number,
      azimuth = 0, elevation = 0, cameraView: CameraView = "chase", defer = false,
    ) {
      if (minutes !== sky.minutes) {
        const next = skyAt(minutes);
        sky.minutes = minutes;
        sky.sun.copy(next.sun);
        sky.moon.copy(next.moon);
        world.sunDirection.copy(sky.sun.y > 0 ? sky.sun : sky.moon);
        // Avoid projecting upward through the valley when both are down.
        if (world.sunDirection.y <= 0) world.sunDirection.set(0, 1, .1).normalize();
      }
      frame.updateShadows();
      if (mode === "home") {
        preview.advance(dt);
        azimuth = preview.azimuth;
        elevation = preview.elevation;
      }
      const state = mode === "home" ? preview.state : drive.renderState;
      const station = mode === "home" ? preview.station : drive.station;
      const seated = mode === "play" && cameraView === "driver";
      boom.value = mode === "home" || cameraView === "chase";
      frame.seated.value = seated;
      car.update(state, drive.contact, seated, {
        minutes, tripMiles: drive.trip.tripMiles, odometer: drive.trip.odometer,
      }, headlights);
      const angle = seated ? driverFov ?? fov : fov;
      const settling = view.update(state, mode, dt, azimuth, elevation, angle, viewHeight, cameraView,
        top, height - viewHeight, reducedMotion.matches);
      car.updateVisibility();
      particles.update(state, mode === "home" ? 0 : dt);
      roadway.mark(state, mode === "home" ? 0 : dt);
      // The wet-road reflection may render first and suppress Three's
      // automatic shadow update. Always include this frame's moving car.
      renderer.shadowMap.needsUpdate = updateShadowMap(mode === "play" && dt > 0 &&
        cameraView === "chase" && !state.damage?.hits.length && !settling && Math.hypot(state.vx, state.vz) < .01);
      const rear = mirror?.aim(camera, seated);
      if (defer) return false;
      for (const layer of layers) layer.update?.(station, rear, dt === 0);
      return rear?.render(scene, dt) || settling;
    }

    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    function draw(
      mode: "home" | "play", settings: ViewSettings, dt = 0,
      azimuth = 0, elevation = 0, cameraView: CameraView = "chase",
    ) {
      if (budget?.update(mode === "play" ? dt : 0) || screenFit.due(mode === "play" ? dt : 0)) resize();
      if (reducedMotion.matches) world.windTime.value = 0;
      else world.windTime.value += dt;
      const settling = position(mode, settings, dt, azimuth, elevation, cameraView) || carried;
      const state = mode === "home" ? preview.state : drive.renderState;
      audio.frame(state, mode === "home" ? "home" : cameraView, dt, drive.takeImpact());
      frame.render(state, dt, car.model.position.y, mode === "play" && cameraView === "chase", car.rolling);
      return settling;
    }

    if (optimize) compactShadowMaps(renderer, sun.direct, car.lamp);
    if (track.active) {
      await track.enter("batch");
      car.assemble();
      track.end("batch");
      await track.enter("lod");
      car.detail();
      track.end("lod");
    }
    await stage("Compiling shaders", "shaders");
    // Include the batched car and its breakaway variants in the shader queue.
    if (!track.active) car.batch();
    await Promise.all([
      screenFit.prepare(scene),
      frame.prepare(signal, mirror?.prepare(), car.model).then(() => track.end("shaders")),
      Promise.resolve().then(async () => {
        if (!track.active) { position("play", initialSettings, 0); return; }
        position("play", initialSettings, 0, 0, 0, "chase", true);
        await track.settle(layers, drive.station, jobs);
      }),
    ]);
    await stage("Uploading geometry", "upload");
    renderer.shadowMap.autoUpdate = false;
    frame.prime(true);
    // Only the driver sees live mirrors and the road behind the car.
    // Prime those passes once before the player can change views.
    track.end("upload");
    if (mirror) await stage("Preparing mirrors", "mirrors");
    else track.begin("mirrors");
    position("play", initialSettings, 0, 0, 0, "driver");
    frame.prime();
    track.end("mirrors");
    if (optimize && !mobile && world.wetness.value > 0) layers.unshift(renderBudget(world));
    if (smooth) {
      track.begin("warm");
      await warmDrive({
        world, minutes: initialSettings.minutes,
        fixedSun: query.has("azimuth") || query.has("altitude"),
        frame(mode, shot, dt, minutes, headlights) {
          position(mode, { ...initialSettings, minutes, headlights: headlights ?? initialSettings.headlights }, dt, 0, 0, shot);
          frame.render(mode === "home" ? preview.state : drive.renderState, dt, car.model.position.y, mode === "play" && shot === "chase", car.rolling);
        },
        restart: () => preview.begin(drive.station),
      }, track);
      track.end("warm");
    }
    await stage("Rendering first frame", "first");
    draw("home", initialSettings);
    if (smooth) {
      await gpuIdle(gl);
      signal.throwIfAborted();
      track.finish();
    }
    // Where the last frame was drawn. A redraw near it keeps cached work.
    let drawnAt = preview.station, drawnTime = initialSettings.minutes;
    function redraw(...args: Parameters<typeof draw>) {
      const at = args[0] === "home" ? preview.station : drive.station;
      frameState.held = smooth && !args[2] && Math.abs(at - drawnAt) < 30 && Math.abs(args[1].minutes - drawnTime) < .1;
      drawnAt = at;
      drawnTime = args[1].minutes;
      try { return draw(...args); } finally { frameState.held = false; }
    }
    return { canvas, drive, audio, equip: car.equip, preview, draw, redraw, resize, dispose, route: data.route, relief };
  } catch (error) {
    dispose();
    throw error;
  }
}
