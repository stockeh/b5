// Hold the eye, geometry and sun angle fixed while sweeping the shadow
// volume across them in multiples of a texel. A hard map edge causes a
// narrow strip of pixels to jump from shade to direct sun in one step.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { openTestViewer } from "./test-viewer.mjs";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--enable-gpu"],
});
try {
  const mobile = process.argv.includes("--mobile");
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, hasTouch: mobile });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 600));
  });
  await openTestViewer(page);
  const metrics = await page.evaluate(async ({ rawDepth, mobile }) => {
    const { DEFAULT_MINUTES } = await import("/test/astronomy");
    const { createViewer } = await import("/test/viewer");
    const { spectralAtmosphere } = await import("/test/lighting-switch");
    const canvas = document.querySelector("canvas");
    // Reproduce Safari returning zero for a known-lit probe, including on
    // development machines with working hardware comparison samplers.
    if (rawDepth) {
      const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
      const read = gl.readPixels.bind(gl);
      gl.readPixels = (...args) => {
        read(...args);
        if (args[2] === 1 && args[3] === 1) args[6][0] = 0;
      };
    }
    const viewer = await createViewer(
      canvas,
      new AbortController().signal,
    );
    viewer.resize();
    const {
      frame,
      world,
      sun: { direct },
    } = window.test;
    const { renderer, sunDirection } = world;
    if (world.mobile !== mobile) throw Error("Unexpected render profile");
    if (mobile) {
      if (frame.samples > 2 || direct.shadow.mapSize.y !== 1152) throw Error("Mobile shadow or sample budget");
      let reduced = 0;
      world.scene.traverse(part => {
        if (!part.castShadow || part.material?.name !== "B5 body") return;
        const g = part.geometry;
        if (g.drawRange.start !== 0) throw Error("Car did not restore colour range after shadow warmup");
        const full = g.drawRange.count;
        if (full >= g.index.count) return;
        part.onBeforeShadow();
        if (g.drawRange.start !== full || g.drawRange.count >= full) throw Error("Missing mobile car shadow range");
        part.onAfterShadow();
        if (g.drawRange.start !== 0 || g.drawRange.count !== full) throw Error("Car shadow range leaked");
        reduced++;
      });
      if (!reduced) throw Error("Mobile car shadow test did not exercise the body");
    }
    if (rawDepth && renderer.shadowMap.type !== (await import("three")).BasicShadowMap)
      throw Error("Failed depth comparison did not select manual sampling");
    const gl = renderer.getContext(),
      { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
    const right = direct.up.clone().cross(sunDirection).normalize();
    const metrics = [];
    // Skip the directional pass only while neither sun nor moon lights
    // the scene. Return to identical lighting after a seek in darkness.
    function capture(s, minutes, expectShadows, headlights, azimuth = 0) {
      viewer.drive.place(s);
      viewer.draw("play", { minutes, fov: 60, headlights }, 0, azimuth);
      if (direct.shadow.autoUpdate !== expectShadows) throw Error("Shadow state at " + minutes);
      const rgba = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      return rgba;
    }
    // The map must pass light to the road even with the sun and moon
    // below the horizon. Exclude the car and rear light spill.
    const off = capture(593, 1210, false, false);
    const on = capture(593, 1210, false, true);
    let bright = 0;
    for (let y = Math.floor(.5 * h); y < .7 * h; y++) {
      for (let x = Math.floor(.3 * w); x < .7 * w; x++) {
        const i = 4 * (y * w + x) + 1;
        if (on[i] > off[i] + 60) bright++;
      }
    }
    if (bright < .001 * w * h) throw Error("Missing headlamp beam at 4%");
    const daylight = capture(593, 720, true);
    // The shaded uphill bend just after sunrise needs extra exposure.
    // A seek must restore the camera even at a similar western sun angle.
    capture(593, 455, true, false);
    if (!(renderer.toneMappingExposure > 1.5 && renderer.toneMappingExposure < 2.1))
      throw Error("Unexpected dawn exposure");
    capture(593, 1125, true, false);
    // The spectral atmosphere opens up a little at dusk as well.
    const evening = renderer.toneMappingExposure;
    if (spectralAtmosphere ? !(evening >= 1 && evening < 1.5) : evening !== 1)
      throw Error("Morning exposure carried into the evening");
    const night = capture(4682, 1260, false);
    capture(8170, 180, true);
    capture(2499, 1260, false);
    const returned = capture(4682, 1260, false);
    if (night.some((n, i) => n !== returned[i])) throw Error("Stale shadow after dark");
    const noon = capture(593, 720, true);
    if (daylight.some((n, i) => n !== noon[i])) throw Error("Sunlight did not recover after a night drive");

    // Keep the sun, camera and road fixed. Setting the sky clock first
    // bypasses the viewer's ephemeris update and isolates the cloud motion.
    world.sky.minutes = 721;
    const wind = capture(593, 721, true);
    let moving = 0;
    for (let i = 4 * w * Math.floor(.75 * h); i < noon.length; i += 4)
      if (Math.abs(noon[i] - wind[i]) > 8) moving++;
    if (moving < .001 * w * h) throw Error("Clouds did not follow the clock");
    world.sky.minutes = 720;
    const rewind = capture(593, 720, true);
    if (rewind.some((n, i) => n !== noon[i])) throw Error("Clouds drifted after restoring the time");

    // At 07:42 the Flatiron cuts into the windshield's shade band. If
    // aerial light bypasses the pane, its crest nearly matches the sky
    // and a bright line runs along the plains through the side window.
    const { meters } = await import("/test/course");
    function green(x, y) {
      const pixels = new Uint8Array(6 * 4 * 4);
      gl.readPixels(Math.round(w*x)-3, Math.round(h*(1-y))-2, 6, 4, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let sum = 0;
      for (let i = 1; i < pixels.length; i += 4) sum += pixels[i];
      return sum / 24;
    }
    viewer.drive.place(meters(15.15));
    viewer.draw("play", { minutes: 462, fov: 60 }, 0, 0, 0, "driver");
    if (green(.496, .282) - green(.52, .282) < 25) throw Error("Washed-out peak through windshield");
    // Sample the letters inside the dark plaque, clear of its chrome ends.
    viewer.draw("play", { minutes: 462, fov: 35 }, 0, 41*Math.PI/180, .22, "driver");
    if (green(.45, .511) - green(.45, .48) < 24) throw Error("Blank quattro plaque above glove box");
    viewer.drive.place(meters(6.375));
    viewer.draw("play", { minutes: 462, fov: 60 }, 0, 77*Math.PI/180, 0, "driver");
    if (green(.5, .377) - green(.5, .45) < 50) throw Error("Untinted haze through side window");

    // Brake on the grass at 29.55%. A moving sun must rotate the grid
    // locally, without dragging shadows by a fraction of a texel per frame.
    viewer.drive.place(3615.32);
    const parked = viewer.drive.state;
    parked.x -= 6.4 * Math.cos(parked.yaw);
    parked.z -= 6.4 * Math.sin(parked.yaw);
    parked.y = viewer.drive.contact(parked.x, parked.z).height;
    parked.yaw += .14;
    const brake = { brake: 1, handbrake: true, steer: 0, throttle: 0 };
    for (let i = 0; i < 250; i++) viewer.drive.advance(brake, 1 / 60);
    viewer.draw("play", { minutes: 810, fov: 45 });
    const eye = world.camera.position.clone();
    const projected = () => eye.clone().applyMatrix4(direct.shadow.matrix);
    let previous = projected(), refreshes = 0;
    for (let i = 1; i <= 36; i++) {
      viewer.drive.advance(brake, 1 / 60);
      viewer.draw("play", { minutes: 810 + i / 1800, fov: 45 }, 1 / 60);
      const next = projected();
      const dx = (next.x - previous.x) * direct.shadow.mapSize.x;
      const dy = (next.y - previous.y) * direct.shadow.mapSize.y;
      if (Math.hypot(dx - Math.round(dx), dy - Math.round(dy)) > .06)
        throw Error("Stationary shadow grid slipped");
      if (!next.equals(previous)) refreshes++;
      previous = next;
    }
    if (!refreshes || refreshes > 10) throw Error("Parked shadow refresh count " + refreshes);
    viewer.draw("play", { minutes: 810.02, fov: 45 }, 1 / 60, 1.2);
    if (projected().equals(previous)) throw Error("Stale depth on camera orbit");

    // Keep the same pixels on the snowy bank just beyond the 39% turn.
    // Vary only the material's viewing distance, leaving the projected
    // footprint, actual camera, lighting and geometry unchanged.
    const bank = world.scene.getObjectByName("Flagstaff terrain · 0.5m").material;
    const compile = bank.onBeforeCompile, retreat = { value: 0 };
    bank.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer);
      shader.uniforms.retreat = retreat;
      const marker = "float viewDistance = length(vViewPosition);";
      if (!shader.fragmentShader.includes(marker)) throw Error("Missing terrain distance probe");
      shader.fragmentShader = "uniform float retreat;\n" +
        shader.fragmentShader.replace(marker, marker + " viewDistance += retreat;");
    };
    bank.customProgramCacheKey = () => "test-bank-distance";
    bank.needsUpdate = true;
    const close = capture(5000, DEFAULT_MINUTES, true);
    retreat.value = 38;
    const far = capture(5000, DEFAULT_MINUTES, true);
    retreat.value = 0;
    let changed = 0, snowy = 0;
    for (let y = Math.floor(.15*h); y < .66*h; y++) for (let x = Math.floor(.64*w); x < w; x++) {
      const i = 4 * (y * w + x);
      if (close[i+2] > 145 && close[i+2] > close[i]) snowy++;
      if (Math.abs(close[i+2] - far[i+2]) > 20) changed++;
    }
    if (snowy < .005*w*h || changed > .002*w*h)
      throw Error("Unstable snow coverage: " + JSON.stringify({ snowy, changed }));

    // Look across the open bank at the crosswalk. A small change in
    // distance used to switch the dry grass on in a strip at 8 metres.
    const grass = capture(meters(8.55), 755, true, false, -.55);
    retreat.value = .2;
    const shifted = capture(meters(8.55), 755, true, false, -.55);
    retreat.value = 0;
    let jumps = 0;
    for (let i = 1; i < grass.length; i += 4) {
      if (Math.abs(grass[i] - shifted[i]) > 10) jumps++;
    }
    if (jumps > .0003*w*h) throw Error("Abrupt grass transition: " + jumps);

    for (const point of [2085, 2300, 2499, 3602, 3950, 4690, 4810, 5000, 7300, 8170, 11150]) {
      viewer.drive.place(point);
      viewer.draw("play", { minutes: DEFAULT_MINUTES, fov: 45 });
      const base = direct.position.clone(),
        focus = direct.target.position.clone();
      const a = new Uint8Array(w * h * 4),
        b = new Uint8Array(a.length);
      const counts = [];
      for (let k = -16; k <= 16; k++) {
        direct.target.position.copy(focus).addScaledVector(right, k);
        direct.position.copy(base).addScaledVector(right, k);
        renderer.shadowMap.needsUpdate = true;
        frame.render(viewer.drive.state);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
        let n = 0,
          energy = 0,
          high = 0;
        if (k !== -16) {
          for (let i = 0; i < a.length; i += 4) {
            const delta =
              Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
            energy += delta;
            n += delta > 30;
            high += delta > 90;
          }
          counts.push({ n, high, energy });
        }
        a.set(b);
      }
      metrics.push({ point, counts });
    }
    // No nearest station beyond the survey corridor. A turn back toward
    // the start must still keep the car inside the local shadow volume.
    const car = viewer.drive.state;
    car.x += 100;
    car.z += 100;
    car.yaw += Math.PI;
    viewer.draw("play", { minutes: DEFAULT_MINUTES, fov: 45 });
    const focus = direct.target.position;
    if (Math.hypot(focus.x - car.x, focus.z - car.z) > 32)
      throw new Error("Off-road shadow volume left the car");
    viewer.dispose();
    return metrics;
  }, { rawDepth: process.argv.includes("--raw-depth"), mobile });
  assert.deepEqual(errors, []);
  const shifts = metrics.flatMap((m) => m.counts);
  const total = shifts.reduce((a, b) => a + b.n, 0);
  const large = shifts.reduce((a, b) => a + b.high, 0);
  const peak = Math.max(...shifts.map((row) => row.n));
  console.log({ shifts: shifts.length, total, large, peak });
  // RGB8 average absolute change above 10 and above 30, respectively.
  // Allow rasterizer differences but reject a one-frame, road-wide seam.
  assert(peak < 400 && large < 800, "Abrupt shadow transition");
  assert(
    shifts.some((row) => row.energy > 0),
    "Test did not exercise the shadow map",
  );
} finally {
  await browser.close();
}
