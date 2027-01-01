// Exercise the shipping samples, drivetrain and Web Audio graph without
// waiting for a real-time drive, an audio device or a Next server.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  await page.route("**/*", route => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    if (/^\/audio\/[\w-]+\.(wav|mp3)$/.test(name)) return route.fulfill({ path: "public" + name });
    if (!/^\/[\w-]+$/.test(name)) return route.abort();
    return route.fulfill({
      contentType: "text/javascript",
      body: stripTypeScriptTypes(readFileSync("components/flagstaff" + name + ".ts", "utf8")),
    });
  });
  await page.goto("http://audio.test/");
  // Isolate the tailpipe at the same crank speed under boost and on
  // overrun. Measure whole cycles so the 117.5 Hz bank and 235 Hz firing
  // lines don't leak into their neighbours. Keep intake disconnected.
  const exhaust = await page.evaluate(async () => {
    const { createEngineAudio } = await import("/engine-audio");
    const { createVehicle } = await import("/dynamics");
    const rate = 48000, rpm = 4700;
    const ctx = new OfflineAudioContext(1, rate * 3.2, rate);
    const { state } = createVehicle(() => ({ height: 1850, surface: "asphalt", wetness: 0 }));
    const requests = [];
    const engine = createEngineAudio(ctx, ctx.destination, ctx.createGain(), url => {
      const job = fetch(url).then(r => r.arrayBuffer()).then(bytes => ctx.decodeAudioData(bytes));
      requests.push(job);
      return job;
    });
    engine.start();
    engine.update({ ...state, rpm, y: 1850, effectiveThrottle: 1, clutchTorque: 520, boost: 1.45 });
    await Promise.all(requests);
    const lift = ctx.suspend(1.6).then(() => {
      engine.update({ ...state, rpm, y: 1850, effectiveThrottle: 0, clutchTorque: -70, boost: 0 });
      return ctx.resume();
    });
    const [out] = await Promise.all([ctx.startRendering(), lift]);
    engine.dispose();
    function measure(start) {
      const samples = out.getChannelData(0).subarray(start * rate, (start + 1.2) * rate);
      const energy = samples.reduce((sum, x) => sum + x * x, 0);
      function fraction(hz) {
        let real = 0, imag = 0;
        for (let i = 0; i < samples.length; i++) {
          const angle = i * 2 * Math.PI * hz / rate;
          real += samples[i] * Math.cos(angle);
          imag += samples[i] * Math.sin(angle);
        }
        return 2 * (real * real + imag * imag) / (samples.length * energy);
      }
      return { energy, bank: fraction(rpm / 40), firing: fraction(rpm / 20), second: fraction(rpm / 10) };
    }
    return { loaded: measure(.4), coast: measure(2) };
  });
  const { loaded, coast } = exhaust;
  assert.ok(loaded.firing > .2 && loaded.firing < .55, "V6 firing line should retain audible harmonics");
  assert.ok(loaded.second > .02 && loaded.bank > .05, "Exhaust harmonics and alternating banks");
  assert.ok(coast.energy < loaded.energy && coast.bank > loaded.bank, "Lower bank note on overrun");

  const render = process.argv.includes("--render");
  const run = async stages => page.evaluate(async ({ render, stages }) => {
    // Keep clip entry points and synthesized textures repeatable between listens.
    let seed = 0xb5;
    Math.random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const { createMix } = await import("/audio");
    const { createVehicle } = await import("/dynamics");
    const { crashTest } = await import("/crash-test");
    const rate = stages ? 48000 : 44100, seconds = stages ? 33 : 23, fps = 40;
    const ctx = new OfflineAudioContext(2, rate * seconds, rate);
    const road = { height: 1820, surface: "asphalt", wetness: 0 };
    const car = createVehicle(() => road);
    car.reset(0, 0, 0);
    const s = car.state;
    const camera = { position: {}, matrixWorld: { elements: [] } };
    const world = {
      camera, wetness: { value: 0 }, sky: { minutes: 1007, sun: { y: .45 } },
      height: x => road.height + Math.max(0, (x - 4) * .6), collisions: { crowns() {} },
    };
    const requests = [];
    const urls = new Set();
    const mix = createMix(ctx, world, url => {
      if (urls.has(url)) throw new Error("Duplicate audio request for " + url);
      urls.add(url);
      const job = fetch(url).then(r => r.arrayBuffer()).then(bytes => ctx.decodeAudioData(bytes));
      requests.push(job);
      return job;
    });
    await Promise.all(requests);
    const gears = [];
    mix.configure(stages ? 100 : 85, false);
    function drive(i) {
      const t = i / fps;
      const view = t < 2 || t >= 21 ? "home" : t < 8 ? "chase" : t < 10 ? "hood" : t < 14 ? "driver" : "chase";
      if (t === 2 || t === 8 || t === 10 || t === 14 || t === 21) void mix.click();
      if (t === 22.5) mix.configure(0, false);
      if (t >= 5 && t < 21) {
        const reverse = t >= 16;
        const throttle = +(t < 11 || (reverse && t < 18));
        const brake = +((t > 12 && !reverse) || (t >= 18 && t < 19.5));
        for (let j = 0; j < 240 / fps; j++)
          car.step({ throttle, brake, steer: 0, handbrake: false }, 1 / 240, reverse);
      }
      // Look toward the passenger door, then orbit the car under braking.
      const turn = t >= 10 && t < 14 ? Math.sin(Math.PI * (t - 10) / 4) * 1.25
        : t >= 14 && t < 20 ? Math.sin(Math.PI * (t - 14) / 6) ** 2 * 2.8 : 0;
      const c = Math.cos(turn), a = Math.sin(turn);
      camera.matrixWorld.elements = [c,0,a,0, 0,1,0,0, -a,0,c,0];
      camera.position = view === "driver" ? { x: -.35, y: s.y + 1.12, z: s.z + .32 }
        : view === "hood" ? { x: 0, y: s.y + 1.085, z: s.z - .91 }
        : { x: -a * 8.45, y: s.y + 2, z: s.z + c * 8.45 };
      if (gears.at(-1) !== s.gear) gears.push(s.gear);
      mix.frame(s, view, 1 / fps);
    }

    // Keep speed, RPM and camera fixed through each change of substrate.
    // Then compare strikes at matched speed and the solver's full frontal hit.
    let crash;
    function soundStages(i) {
      const t = i / fps;
      if (t === 0) {
        world.collisions.crowns = (_, __, visit) => {
          for (let j = 0; j < 5; j++) visit(-4, 5, j * 2, 3);
        };
      }
      if (t === 3) {
        world.sky.minutes = 1320;
        world.sky.sun.y = -.4;
      }
      if (t === 6) {
        world.collisions.crowns = () => {};
        s.x = 30;
        s.y = 2340;
      }
      if (t === 8) car.reset(0, 0, 0, 14);
      if (t >= 8 && t < 23) {
        world.wetness.value = +(t >= 10 && t < 12);
        road.surface = t < 12 || t >= 18 ? "asphalt" : t < 14 ? "gravel" : t < 16 ? "dirt" : "snow";
        for (const [n, w] of s.wheels.entries()) {
          w.surface = road.surface;
          w.travel = n === 1 && t === 12 ? .055 : 0;
          w.slipAngle = t >= 18 && t < 20 ? .35 : 0;
          if (t >= 20) {
            w.omega = 0;
            w.slipRatio = -1;
          }
        }
      }
      if (t === 23 || t === 29) mix.resetContacts();
      if (t === 23) car.reset(0, 0, 0);
      let impact;
      if (t === 24 || t === 25.5 || t === 27) {
        const material = t === 24 ? "post" : t === 25.5 ? "wood" : "metal";
        impact = { material, strength: 5, side: t === 25.5 ? -1 : 1, slide: 0 };
      }
      if (t > 27 && t < 28.5)
        impact = { material: "metal", strength: .12, side: 1, slide: (28.5 - t) * 10 };
      if (t === 29) crash = crashTest("front", 75);
      if (crash) {
        crash.advance(1 / fps);
        // In the game, the mesh update reports parts released after crush.
        if (t === 29.25) crash.collisions.partReleased();
        impact = crash.collisions.takeImpact();
      }
      if (t === 31) mix.configure(100, true);
      if (t === 32.5) mix.configure(0, true);
      const state = crash?.state ?? s;
      camera.position = { x: state.x, y: state.y + 2, z: state.z + 8.45 };
      camera.matrixWorld.elements = [1,0,0,0, 0,1,0,0, 0,0,1,0];
      // A resize just after the crash restarts the frame clock, but the
      // hardware rattle and crumple should still be audible afterward.
      const restart = t === 23 || t === 29 || t === 29.2;
      mix.frame(state, t < 8 ? "home" : "chase", restart ? 0 : 1 / fps, impact);
    }
    const frame = stages ? soundStages : drive;
    frame(0);
    const steps = Array.from({ length: fps * seconds - 1 }, (_, n) =>
      ctx.suspend((n + 1) / fps).then(() => { frame(n + 1); return ctx.resume(); }));
    const [out] = await Promise.all([ctx.startRendering(), ...steps]);
    mix.dispose();
    const channels = [out.getChannelData(0), out.getChannelData(1)];
    const levels = {}, detail = {}, balance = {};
    for (const [label, start, end] of stages ? [
      ["woods", 1.5, 3], ["night", 5, 6], ["ridge", 7, 8], ["dry", 9, 10], ["wet", 11, 12],
      ["gravel", 12.4, 14], ["dirt", 14.4, 16], ["snow", 16.4, 18], ["slide", 18.4, 20],
      ["locked", 20.5, 23],
      ["quiet", 23.6, 24], ["post", 24, 24.3], ["wood", 25.5, 25.8], ["metal", 27, 27.3],
      ["scrape", 27.5, 28], ["crash", 29.1, 29.5], ["tail", 29.35, 29.5],
      ["settings", 32, 32.5], ["mute", 32.9, 33],
    ] : [
      ["home", 1, 1.9], ["idle", 2.5, 4], ["chase", 6, 7.9], ["hood", 8.3, 9.9],
      ["loaded", 10.18, 10.28], ["cut", 10.39, 10.49], ["engaged", 10.7, 10.8],
      ["brake", 12.79, 12.89], ["blip", 13.005, 13.105],
      ["driver", 10.2, 11], ["overrun", 11.5, 12], ["reverse", 17, 18], ["rest", 19.6, 20.9], ["mute", 22.9, 23],
    ]) {
      let treble = 0;
      const [left, right] = channels.map(channel => {
        let sum = 0;
        for (let i = Math.round(start * rate); i < end * rate; i++) {
          sum += channel[i] ** 2;
          // First difference emphasizes stones and spray over engine bass.
          treble += (channel[i] - channel[i - 1]) ** 2;
        }
        return sum;
      });
      const db = energy => Math.round(100 * Math.log10(energy / (2 * (end - start) * rate))) / 10;
      levels[label] = db(left + right);
      balance[label] = right - left;
      detail[label] = db(treble);
    }
    let peak = 0;
    const samples = new Int16Array(render ? out.length * 2 : 0);
    for (let i = 0; i < out.length * 2; i++) {
      const sample = channels[i % 2][i >> 1];
      peak = Math.max(peak, Math.abs(sample));
      if (render) samples[i] = sample * 32767;
    }
    const bytes = new Uint8Array(samples.buffer);
    let data = "";
    for (let i = 0; i < bytes.length; i += 16384) data += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return { levels, detail, balance, peak, gears, wav: btoa(data), rate, count: requests.length };
  }, { stages, render });

  const drive = await run(false);
  const { levels, gears } = drive;
  console.log("Drive RMS (dBFS)", levels, { peak: drive.peak, gears, count: drive.count });
  assert.ok(drive.peak < 1 && drive.peak > .1);
  assert.deepEqual(gears, [1, 2, 3, 2, 1, -1]);
  assert.ok(levels.cut < Math.min(levels.loaded, levels.engaged), "Lift between second and third");
  assert.ok(levels.blip > levels.brake, "Rev match on braking downshift");
  assert.ok(levels.reverse > levels.rest, "Backing up from rest");
  assert.ok(levels.home > -55 && levels.home < levels.idle);
  assert.ok(levels.rest > -45 && levels.mute < -90);
  for (const name of ["chase", "hood", "driver"]) assert.ok(levels[name] > levels.idle);
  assert.ok(levels.overrun < levels.hood);
  const stages = await run(true);
  const fx = stages.levels;
  const detail = stages.detail;
  console.log("Sound stages RMS (dBFS)", fx, { peak: stages.peak, detail });
  if (render) {
    save("drive", drive);
    save("stages", stages);
  }
  assert.ok(stages.peak < 1 && stages.peak > .1);
  assert.ok(fx.woods > -55 && fx.night > -60 && fx.ridge > -60);
  assert.ok(detail.woods > detail.night, "Bird calls recede overnight");
  assert.ok(detail.wet > detail.dry && detail.slide > detail.dry, "Spray and slip add detail");
  assert.ok(detail.locked > detail.dry, "Locked tires still scrub the road");
  assert.ok(detail.gravel > detail.snow && detail.gravel > detail.dirt, "Stones have sharper attacks");
  assert.ok(stages.balance.post > 0 && stages.balance.wood < 0, "Strike follows contact side");
  assert.ok(fx.crash > fx.post && fx.crash > fx.wood, "Severe impact carries more energy");
  for (const name of ["post", "wood", "metal", "scrape", "crash", "tail"])
    assert.ok(fx[name] > fx.quiet, name + " should rise above idle");
  assert.ok(fx.settings > -60 && fx.settings < fx.quiet && fx.mute < -90);
} finally {
  await browser.close();
}

function save(name, { wav, rate }) {
  const samples = Buffer.from(wav, "base64");
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(samples.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length, 40);
  mkdirSync("build/flagstaff/check", { recursive: true });
  writeFileSync(`build/flagstaff/check/${name}-audio.wav`, Buffer.concat([header, samples]));
}
