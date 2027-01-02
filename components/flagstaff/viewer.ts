import { profileLayers } from "./r5/profile-main";
import { readScan } from "./scan";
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
import { fetchGhosts, loadGhosts, type GhostChoice } from "./ghost";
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
import { abortable, GraphicsError, measuredFetch, sceneURL, type AssetFetch, type SceneProgress } from "./loading";
import { shadowSampling } from "./shadow-sampling";
import { mobileRenderScale } from "./render-scale";
import { prepareSunlight } from "./sunlight";
import { rearView } from "@/cars/1998b5a4/app/b5/rear-view";
import { blockCompressor } from "./render-budget-bc7";
import { compactShadowMaps, frameEnabled, renderBudget, renderBudgetEnabled } from "./render-budget";
import { mirrorTrim } from "./r5/optimize-mirrors";
import { smooth } from "./smooth-switch";
import { frameState } from "./smooth-state";
import { loadTracker, nextPaint } from "./smooth-loading";
import { gpuIdle, warmDrive } from "./smooth-warmup";
import { surveySnow } from "./smooth-snow";
import { landform } from "./landform-switch";
import { startLoading } from "./r5/loading-start";

// Only the array uses these two scans. The rock layers also serve the
// standalone outcrops and scattered stones as ordinary 2D textures.
const terrainOnly = ["ground-normal", "snow-detail"];
const arrayLayers = [...terrainOnly, "rock-normal", "rock-arm"];

function materials(
  mobile: boolean,
  signal: AbortSignal,
  request: AssetFetch,
  scanReady: (file: string, texture: THREE.Texture) => void,
) {
  // Fetch all the compressed scans concurrently. Limit the number of
  // expanded images waiting for WebGL on devices with shared GPU memory.
  const slots = mobile ? Math.min(3, navigator.hardwareConcurrency || 2) : Infinity;
  const waiting: (() => void)[] = [];
  let decoding = 0;
  async function upload({ file, repeat, full, small }: (typeof landscapeScans)[number], priority: RequestPriority) {
    // A decoded WebP bitmap can still upload as blank on mobile. Use
    // the image-element path there and for the verge's canvas readback.
    const url = mobile && small ? small : full;
    const decode = await readScan(bakedAsset(url), signal, !mobile && file !== "ground-arm", request, priority);
    if (decoding >= slots) await new Promise<void>(resolve => waiting.push(resolve));
    else decoding++;
    try {
      const texture = await decode();
      if (!repeat || file.endsWith("color")) texture.colorSpace = THREE.SRGBColorSpace;
      if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      if (terrainOnly.includes(file)) {
        texture.generateMipmaps = false;
        texture.minFilter = THREE.LinearFilter;
      }
      texture.anisotropy = mobile ? 2 : file.startsWith("asphalt") || file === "regional" ? 8 : 4;
      signal.throwIfAborted();
      scanReady(file, texture);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else decoding--;
    }
  }
  return {
    // Grown trees bake their own needles at load.
    landscape: Promise.all(landscapeScans.filter(scan => !(useGrownTrees && scan.file === "bough")).map(scan => upload(scan, "auto"))),
    pavement: Promise.all(roadScans.map(scan => upload(scan, "low"))),
  };
}

type ViewSettings = { fov: number; driverFov?: number; minutes: number; headlights?: boolean; ghost?: GhostChoice };

export type DriveRecovery = Partial<Pick<ReturnType<typeof session>, "trip" | "station">>;

export async function createViewer(
  canvas: HTMLCanvasElement,
  parent: AbortSignal,
  progress?: SceneProgress,
  initialSettings: ViewSettings = { fov: DEFAULT_FOV, minutes: DEFAULT_MINUTES },
  previousMeters = 0,
  recovery?: DriveRecovery,
) {
  const mobile = progress?.mobile ?? matchMedia(compact).matches;
  parent.throwIfAborted();
  // Only the final full-screen pass draws into the canvas. Depth and
  // multisampling belong to the offscreen scene targets.
  const attributes = { alpha: false, antialias: false, depth: false };
  const gl = canvas.getContext("webgl2", { ...attributes, powerPreference: mobile ? "default" : "high-performance" })
    ?? canvas.getContext("webgl2");
  if (!gl) throw new GraphicsError("WebGL 2 unavailable");
  const loading = new AbortController();
  const { signal } = loading;
  const cancel = () => loading.abort(parent.reason);
  const loader = startLoading(signal, progress ? measuredFetch(progress) : fetch, mobile, progress);
  const request = loader?.request ?? (progress ? measuredFetch(progress) : fetch);
  const assetURL = progress ? sceneURL : (path: string) => path;
  // A Promise continuation alone cannot let the browser paint. Yield at
  // actual handoffs between expensive jobs, never to pace the byte meter.
  const track = loadTracker(loader?.progress ?? progress, mobile, landscapeScans.length + roadScans.length - Number(useGrownTrees), signal);
  async function stage(label: string, id?: string) {
    signal.throwIfAborted();
    if (!progress) return;
    if (track.active) return id ? track.enter(id) : track.landscape();
    progress.stage(label);
    await nextPaint();
    signal.throwIfAborted();
  }
  const relief = new Image();
  // The route line works without relief. Never gate the road on this image.
  const reliefPath = "/flagstaff/relief.webp";
  relief.onload = () => progress?.bytes(reliefPath);
  relief.src = assetURL(reliefPath);
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl, ...attributes });
  const maps = new Map<string, THREE.Texture>();
  const scene = new THREE.Scene();
  const layers: Layer[] = [];
  const cleanup: (() => void)[] = [];
  function dispose() {
    parent.removeEventListener("abort", cancel);
    loading.abort();
    relief.onload = null;
    for (const layer of layers) layer.dispose?.();
    for (const releaseResource of cleanup) releaseResource();
    release(scene, maps);
    renderer.dispose();
  }

  parent.addEventListener("abort", cancel, { once: true });
  try {
    let resolution = 0;
    const packer = !mobile && frameEnabled() ? blockCompressor(renderer) : undefined;
    const scans = materials(mobile, signal, request, (file, texture) => {
      // Upload as each decode lands. Save the size before releasing the bitmap.
      if (file === "ground-normal") resolution = texture.width;
      if (packer && !roadScans.some(scan => scan.file === file)) texture = packer.compress(file, texture);
      maps.set(file, texture);
      renderer.initTexture(texture);
      // After upload phones only need source images for the array copy
      // below and for the verge's ground-arm readback.
      if (mobile && file !== "ground-arm" && !arrayLayers.includes(file)) texture.image = null;
      track.decoded();
    });
    // Pavement can finish during landscape assembly. Fail immediately if it
    // cannot be loaded, even if another asset is still in flight.
    const pavement = scans.pavement.catch(error => loading.abort(error));
    // Only the game passes `ghost`, so capture harnesses draw without one.
    const ghostFiles = initialSettings.ghost === undefined ? [] : fetchGhosts(new URLSearchParams(location.search), signal);
    const surveyed = survey(signal, request), surveyedBasin = readBoulder(signal, request);
    loader?.land(surveyed, surveyedBasin);
    const [data, model, basin, sampling] = await abortable(Promise.all([
      surveyed,
      loadCarModel(signal, request),
      surveyedBasin,
      shadowSampling(renderer, signal),
      scans.landscape,
    ]), signal).finally(() => packer?.dispose());
    relief.onload = null;
    if (!relief.naturalWidth) progress?.omit(reliefPath);
    if (track.active) { track.end("decode"); await track.enter("materials"); }
    else progress?.stage("Preparing materials");
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = sampling;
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
      request, signal,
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
    cleanup.push(screenFit.dispose);
    const frame = film(world, sun);
    cleanup.unshift(frame.dispose);
    loader?.attach(world, frame);

    const optimize = renderBudgetEnabled();
    const budget = mobile ? mobileRenderScale(!!recovery) : null;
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
    track.end("car");
    await stage("Building landscape");
    const boom = { value: true };
    const scenery = [
      lighting(world, sun, frame.plains),
      terrain(world, car.model, basin.exposure),
      forest(world, frame.samples, frame.ridge, sun.direct, car.lamp, boom),
      outcrops(world, car.lamp, sun.direct),
      signs(world, signal, request),
    ];
    let built = 0;
    // Preserve update order while registering each layer for disposal as
    // soon as it lands. A rejected peer must never wait for a stalled one.
    const lead = layers.length;
    layers.push(...scenery.map(() => ({})));
    await abortable(Promise.all([pavement, ...scenery.map(async (task, i) => {
      const result = await task;
      if (signal.aborted) return result.dispose?.();
      layers[lead + i] = result;
      if (track.active) track.built(i);
      else progress?.stage(`Landscape · ${++built}/${scenery.length}`);
    })]), signal);
    const jobs = new Map<Layer, string>([[layers[lead], "bake"], [layers[lead + 1], "ground"], [layers[lead + 2], "stand"]]);
    await stage("Placing buildings", "rails");
    layers.push(rails(world));
    track.end("rails");
    await track.enter("town");
    layers.push(houses(world), await boulder(world, basin, sun, frame.ridge));
    track.end("town");
    await stage("Building roadside", "verge");
    layers.push(await abortable(verge(world, frame.samples), signal));
    if (mobile) world.texture("ground", "arm").image = null;
    track.end("verge");
    await stage("Building road", "road");
    const roadway = road(world, frame.samples);
    layers.push(roadway);
    let carried = false;
    layers.push({ update: (_s, _rear, cut) => { car.bake(cut); carried = roadway.reflect(); } });
    track.end("road");
    await stage("Preparing shadows", "shadows");
    const drive = session(world, initialSettings.minutes, recovery?.trip ?? previousMeters);
    const preview = roadPreview(world, drive.contact);
    const audio = driveAudio(world);
    layers.push({ dispose: audio.dispose });
    const particles = spray(world, drive.contact);
    layers.push({ dispose: particles.dispose });
    layers.unshift(await prepareSunlight(world, frame.ridge, car.model, car.wheelPose, drive.contact, car.lamp));
    foliageShadows(scene);
    const view = chase(world, drive.contact, car.model);
    const initial = recovery?.station ?? param("m", start, start, end);
    drive.place(initial);
    const ghost = await loadGhosts(ghostFiles, world, drive);
    preview.begin(drive.station);
    resize();
    track.end("shadows");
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
      mode: "home" | "play", { fov, driverFov, minutes, headlights, ghost: choice }: ViewSettings, dt: number,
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
      ghost?.show(mode === "play", cameraView !== "chase", choice);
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
    loader?.prewarm(car.model);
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
    const settled = Promise.resolve().then(async () => {
      // Populate the independent snow cache while the driver links.
      // Finish it before the first terrain update uses those cells.
      if (smooth && landform) {
        await track.enter("snow");
        await surveySnow(world, part => track.pause("snow", part));
        track.end("snow");
      }
      if (!track.active) { position("play", initialSettings, 0); return; }
      position("play", initialSettings, 0, 0, 0, "chase", true);
      await track.settle(layers, drive.station, jobs);
    });
    const [, background] = await abortable(Promise.all([
      screenFit.prepare(scene),
      frame.prepare(signal, mirror?.prepare(), car.model, (done, total) =>
        track.pause("shaders", done / total, `Preparing surfaces · ${Math.floor(100 * done / total)}%`),
        settled,
      ).then(remaining => { track.end("shaders"); return remaining; }),
      settled,
    ]), signal);
    await stage("Uploading geometry", "upload");
    renderer.shadowMap.autoUpdate = false;
    // Overlap hidden parts and distant tiles with the real camera warmup.
    // Three can still draw them on demand if the driver jumps ahead.
    void background?.().catch(error => {
      if (!signal.aborted && !gl.isContextLost()) console.warn("Shader prefetch failed", error);
    });
    frame.prime(true);
    // Only the driver sees live mirrors and the road behind the car.
    // Prime those passes once before the player can change views.
    track.end("upload");
    if (mirror) await stage("Preparing mirrors", "mirrors");
    else track.begin("mirrors");
    position("play", initialSettings, 0, 0, 0, "driver");
    frame.prime();
    const trimmed = mirror && mirrorTrim(world, car.model);
    if (trimmed) layers.push(trimmed);
    track.end("mirrors");
    if (optimize && !mobile && world.wetness.value > 0) layers.unshift(renderBudget(world));
    layers.push(...profileLayers(world));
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
    loader?.finish();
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
    return { canvas, drive, ghostLevels: ghost?.levels ?? [], ghostPosition: ghost?.position, audio, equip: car.equip, preview, draw, redraw, resize, dispose, route: data.route, relief };
  } catch (error) {
    dispose();
    throw error;
  }
}
