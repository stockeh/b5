// Drive the chase camera along the right lane, including hairpins that the
// car could not take at a steady 50 mph. Every step after the first uses the
// moving renderer (wind, motion blur, normal visibility and shadow updates).
// Start the local game server first. See rendering.md for examples.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { openTestViewer } from "./test-viewer.mjs";
import { source } from "./test-source.mjs";

const { start, end } = await source("course");
const args = process.argv.slice(2);
const full = args.includes("--full"), mobile = args.includes("--mobile");
const capture = args.includes("--capture"), steer = args.includes("--steer");
const view = args.includes("--driver") ? "driver" : "chase";
const starts = args.filter(a => !a.startsWith("--")).map(Number);
// On these stretches the car can sustain 50 mph using only the game's
// controls. Use the fixed track to inspect the tighter bends.
const stretches = [350, 570, 1340, 3900, 4750, 6340, 8060, 8950, 9740, 11500];
if (!starts.length) starts.push(...(full ? [start] : steer ? stretches : [351, 1144, 2382, 7254, 7304, 8960, 10472, 11512]));
assert.ok(starts.every(s => s >= start && s < end), "Expected starting positions in survey metres");
assert.ok(!steer || (!full && starts.every(s => stretches.includes(s))), "Use --steer on the ten measured stretches");
assert.ok(!full || (starts.length === 1 && !capture), "Use short sections for frame captures");
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
try {
  const page = await browser.newPage(mobile
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 850 }, deviceScaleFactor: args.includes("--retina") ? 2 : 1 });
  const issues = [];
  page.on("pageerror", e => issues.push(e.message));
  page.on("console", m => { if (m.type() === "error") issues.push(m.text().slice(0, 600)); });
  await openTestViewer(page);
  await page.evaluate(async ({ mobile, view, steer }) => {
    const { createViewer } = await import("/test/viewer");
    const { DEFAULT_MINUTES } = await import("/test/astronomy");
    const { DEFAULT_FOV, DEFAULT_DRIVER_FOV } = await import("/test/chase");
    const { chassis } = await import("/test/dynamics");
    const canvas = document.querySelector("canvas");
    const viewer = await createViewer(canvas, new AbortController().signal);
    const { drive, draw } = viewer;
    const { world } = window.test;
    if (world.mobile !== mobile) throw Error("Unexpected graphics profile");
    const plants = world.scene.children.filter(m => m.isInstancedMesh &&
      (m.geometry.attributes.treeModel || m.geometry.attributes.vergeCover));
    if (!plants.length) throw Error("Missing vegetation");
    const step = 1 / 60, speed = 50 * .44704;
    const settings = { fov: DEFAULT_FOV, driverFov: DEFAULT_DRIVER_FOV, minutes: DEFAULT_MINUTES, headlights: false };
    const spin = [0, 0, 0, 0];
    const programs = world.renderer.info.programs.length;
    // All buffers and assets should be resident by the time the viewer
    // returns. The per-frame contact texture and instance updates reuse
    // existing storage, so neither should need a new allocation.
    const gl = world.renderer.getContext();
    let late;
    for (const key of ["createBuffer", "bufferData", "createProgram", "createTexture", "texImage2D"]) {
      const original = gl[key].bind(gl);
      gl[key] = (...args) => {
        late ??= key;
        return original(...args);
      };
    }
    // Pure pursuit with a 15 m lookahead. The controller compensates for
    // the steering stop at 50 mph and integrates speed error on grades.
    const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
    let gas;
    function followLane() {
      const { x, z, vx, vz, yaw } = drive.state;
      const aim = world.sample(drive.station + 15);
      const dx = aim.x - 1.47 * aim.dz - x, dz = aim.z + 1.47 * aim.dx - z;
      const across = dx * Math.cos(yaw) + dz * Math.sin(yaw);
      const angle = Math.atan(2 * chassis.wheelbase * across / (dx * dx + dz * dz));
      const error = speed - Math.hypot(vx, vz);
      gas = clamp(gas + step * error * 3, -.1, 1);
      const effort = gas + error * 1.1;
      drive.advance({
        throttle: clamp(effort, 0, 1), brake: clamp(-effort * .25, 0, .6),
        steer: clamp(1.26 * angle / .131, -1, 1), analogSteer: true, handbrake: false,
      }, step, "realism");
      if (Math.abs(error) > 1 || (world.nearest(x, z)?.distance ?? Infinity) > 3.2 || drive.state.damage?.hits.length)
        throw Error("Car left its test path at " + drive.station + " m");
      return drive.station;
    }
    function followTrack(s) {
      // Match the preview's lane-length correction and turn rate.
      const a = world.sample(s - 4), b = world.sample(s + 4);
      const bend = (a.dx * b.dz - a.dz * b.dx) / 8;
      const scale = 1 - 1.61 * bend;
      drive.place(s, speed);
      drive.state.yawRate = speed * bend / scale;
      drive.state.wheels.forEach((wheel, i) => {
        wheel.spin = spin[i] += step * wheel.omega;
        if (i < 2) wheel.steer = Math.atan(chassis.wheelbase * bend / scale);
      });
      return s + speed * step / scale;
    }
    window.run = async (from, end, full, capture) => {
      world.windTime.value = 0;
      spin.fill(0);
      gas = .25;
      if (steer) drive.place(from, speed);
      let s = from, last, frames = 0;
      const times = [];
      while (s < end && (full || frames < (steer ? 430 : 240))) {
        const now = await new Promise(resolve => requestAnimationFrame(resolve));
        if (frames >= 10) times.push(now - last);
        last = now;
        const next = steer ? followLane() : followTrack(s);
        draw("play", settings, frames ? step : 0, 0, 0, view);
        for (const mesh of plants) {
          if (mesh.count >= mesh.instanceMatrix.count)
            throw Error("Full foliage batch at " + s + " m: " + (mesh.name || mesh.id));
        }
        if (late) throw Error("Unexpected " + late + " at " + s + " m");
        if (world.renderer.info.programs.length !== programs) throw Error("New program at " + s);
        if (capture) await window.save(from, frames, canvas.toDataURL("image/jpeg", .98));
        frames++;
        s = next;
      }
      const result = { from, to: +drive.station.toFixed(2), frames, size: [canvas.width, canvas.height] };
      if (!capture && times.length) {
        times.sort((a, b) => a - b);
        result.fps = +(1000 * times.length / times.reduce((a, b) => a + b)).toFixed(2);
        result.p95 = +times[Math.floor(times.length * .95)].toFixed(2);
        result.p99 = +times[Math.floor(times.length * .99)].toFixed(2);
        result.over25ms = times.filter(t => t > 25).length;
      }
      return result;
    };
  }, { mobile, view, steer });
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (/^\/(?:b5|flagstaff)\//.test(path)) issues.push("Late asset request for " + path);
  });
  if (capture) {
    const out = "build/flagstaff/opt/uphill/" + view + (steer ? "-steer" : "") +
      (mobile ? "-mobile" : args.includes("--retina") ? "-retina" : "");
    for (const from of starts) mkdirSync(out + "/" + from, { recursive: true });
    await page.exposeFunction("save", (from, index, url) => {
      assert.ok(starts.includes(from) && Number.isInteger(index));
      writeFileSync(out + "/" + from + "/" + String(index).padStart(4, "0") + ".jpg",
        Buffer.from(url.split(",")[1], "base64"));
    });
    console.log("Saving 60 Hz sequences to", out);
  }
  for (const from of starts) {
    const result = await page.evaluate(params => window.run(...params), [from, end, full, capture]);
    console.log(result);
  }
  assert.deepEqual(issues, []);
} finally {
  await browser.close();
}
