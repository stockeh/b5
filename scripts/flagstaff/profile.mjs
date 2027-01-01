// Measure WebGL work in the real viewer. No profiling hooks in production.
// Use a fresh browser for each configuration. Keep the window size fixed.
// --mobile --bend drives through 4% before scrubbing. Add --night for dipped beams.
// --uncapped measures throughput in Chrome, independent of display cadence.
// --retina exercises the desktop pixel budget. --wet enables road reflections.
// --driver checks the steering wheel, upholstery and rear-view mirrors.
// --tour extends the short steps to eight 102 m sections of the road.
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { source } from "./test-source.mjs";
const { start, end } = await source("course");
const { surfaces, photographs } = await source("assets");
const { chromium } = createRequire(import.meta.url)("playwright-core");
const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const mobile = process.argv.includes("--mobile");
const bend = process.argv.includes("--bend");
const driver = process.argv.includes("--driver");
const tour = process.argv.includes("--tour");
const night = process.argv.includes("--night");
const retina = !mobile && process.argv.includes("--retina");
const wet = process.argv.includes("--wet");
const uncapped = process.argv.includes("--uncapped");
const dir = "build/flagstaff/opt/";
const name =
  (process.argv.slice(2).find((arg) => !arg.startsWith("--")) || "profile") +
  (mobile ? "-mobile" : retina ? "-retina" : "") + (bend ? "-bend" : "") +
  (wet ? "-wet" : "") + (night ? "-night" : "") + (driver ? "-driver" : "") +
  (uncapped ? "-uncapped" : "") + (tour ? "-tour" : "");
assert.match(name, /^[a-zA-Z0-9_-]+$/);
mkdirSync(dir, { recursive: true });
const points = ["public/flagstaff/stations.json", "scripts/flagstaff/observations-2.json"]
  .flatMap((path) => JSON.parse(readFileSync(path)))
  .sort((a, b) => a.s - b.s)
  .map((p) => p.s);
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--enable-gpu", ...(uncapped ? ["--disable-frame-rate-limit", "--disable-gpu-vsync"] : [])],
});
try {
  const page = await browser.newPage(
    mobile
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
        }
      : { viewport: { width: 1440, height: 850 }, deviceScaleFactor: retina ? 2 : 1 },
  );
  // Local next start does not serve Vercel's analytics endpoints.
  await page.route("**/_vercel/**/script.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  const issues = [];
  page.on("pageerror", (e) => issues.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") issues.push(m.text().slice(0, 500));
  });
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const stats = (window.stats = {});
    // Shader compilation and empty draws don't exercise the first actual
    // pipeline draw on iOS. Count programs that submit vertices separately.
    const drawn = new Set();
    let program;
    const useProgram = gl.useProgram;
    gl.useProgram = function (next) {
      program = next;
      return useProgram.call(this, next);
    };
    for (const key of [
      "createProgram",
      "createTexture",
      "createBuffer",
      "createVertexArray",
      "bufferData",
      "bufferSubData",
      "texSubImage2D",
      "texImage2D",
      "drawElements",
      "drawElementsInstanced",
      "drawArrays",
      "drawArraysInstanced",
    ]) {
      stats[key] = 0;
      const fun = gl[key];
      gl[key] = function (...args) {
        stats[key]++;
        if (key === "bufferData") stats.allocated += args[1]?.byteLength ?? args[1] ?? 0;
        if (key === "bufferSubData")
          stats.streamed += (args[4] || args[2].length) * args[2].BYTES_PER_ELEMENT;
        if (key === "texSubImage2D" || key === "texImage2D") {
          const image = args.at(-1);
          if (
            image instanceof HTMLImageElement ||
            image instanceof HTMLCanvasElement ||
            image instanceof ImageBitmap
          )
            stats.images++;
        }
        if (key.startsWith("draw")) {
          const n = key.startsWith("drawElements") ? args[1] : args[2];
          const vertices = n * (key.endsWith("Instanced") ? args.at(-1) : 1);
          stats.vertices += vertices;
          if (vertices > 0 && program) stats.drawnPrograms = drawn.add(program).size;
        }
        return fun.apply(this, args);
      };
    }
    Object.assign(stats, { allocated: 0, streamed: 0, images: 0, vertices: 0, drawnPrograms: 0 });
    new MutationObserver((_, o) => {
      if (document.querySelector("main[data-ready=true]")) {
        window.readyAt = performance.now();
        o.disconnect();
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-ready"] });
  });
  if (night) await page.addInitScript(() => {
    localStorage.setItem("flagstaff.settings", JSON.stringify({ minutes: 1210 }));
  });
  const url = new URL(base);
  if (bend) url.searchParams.set("m", "573");
  if (wet) url.searchParams.set("wet", "0.74");
  await page.goto(url.href);
  await page.waitForSelector("main[data-ready=true]", { timeout: 60000 });
  await page.getByRole("button", { name: "Play", exact: true }).click();
  if (driver) {
    const initial = await page.evaluate(() => window.stats.drawnPrograms);
    for (const camera of ["hood", "driver"]) {
      await page.getByRole("button", { name: "Camera", exact: true }).click();
      await page.waitForSelector('canvas[data-camera="' + camera + '"]');
    }
    if (!process.argv.includes("--baseline"))
      assert.equal(await page.evaluate(() => window.stats.drawnPrograms), initial, "First use on camera change");
  }
  const report = await page.evaluate(async ({ points, origin, end, bend, tour }) => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    await frame();
    await frame();
    await frame();
    const readyAt = window.readyAt;
    const first = { ...window.stats };
    const slider = document.querySelector("input[type=range]");
    slider.step = "any"; // Include sub-metre samples in the frame timing pass.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    async function run(positions) {
      const steps = [];
      const start = { ...window.stats };
      const delta = (before) =>
        Object.fromEntries(Object.keys(window.stats).map((k) => [k, window.stats[k] - before[k]]));
      await frame();
      for (const s of positions) {
        const begin = performance.now(),
          prev = { ...window.stats };
        setter.call(slider, (100 * (s - origin)) / (end - origin));
        slider.dispatchEvent(new Event("input", { bubbles: true }));
        let limit = 60;
        do {
          await frame();
        } while (
          (window.stats.drawElements === prev.drawElements ||
            Math.abs(Number(document.querySelector("main canvas").dataset.position) - s) > 0.01) &&
          --limit
        );
        if (!limit) throw Error("No render at " + s);
        steps.push({ s, ms: performance.now() - begin, ...delta(prev) });
      }
      const times = steps.map((e) => e.ms).sort((a, b) => a - b);
      const p = (q) => Number(times[Math.floor((times.length - 1) * q)].toFixed(1));
      return {
        count: steps.length,
        total: delta(start),
        median: p(0.5),
        p95: p(0.95),
        max: p(1),
        steps,
      };
    }
    // Hold the accelerator straight across the shoulder. Scrubbing alone
    // never triggers the tire spray or ejected gravel pipelines.
    const canvas = document.querySelector("main canvas");
    let drive;
    if (bend) {
      const times = [];
      const pedal = type => window.dispatchEvent(new KeyboardEvent(type, { code: "KeyW" }));
      let last = await frame();
      pedal("keydown");
      try {
        while (Number(canvas.dataset.position) < 638 && times.length < 3600) {
          const now = await frame();
          times.push(now - last);
          last = now;
        }
      } finally {
        pedal("keyup");
      }
      times.sort((a, b) => a - b);
      drive = {
        frames: times.length, position: Number(canvas.dataset.position),
        fps: times.length * 1000 / times.reduce((sum, t) => sum + t, 0),
        median: times[Math.floor(times.length * .5)], p95: times[Math.floor(times.length * .95)],
        p99: times[Math.floor(times.length * .99)], max: times.at(-1),
        verticesPerFrame: Math.round((window.stats.vertices - first.vertices) / times.length),
        bytesPerFrame: Math.round((window.stats.streamed - first.streamed) / times.length),
        uploads: window.stats.texSubImage2D - first.texSubImage2D,
        firstDraws: window.stats.drawnPrograms - first.drawnPrograms,
      };
    }
    const sweep = await run(points.slice(1));
    // Pass through each feature with the same camera path on both builds.
    // Report the initial jump separately when comparing steady movement.
    const sections = tour
      ? [350, 1050, 2760, 4700, 6930, 8120, 10470, 11830]
      : [675, 2420, 7320, 11880];
    const length = tour ? 320 : 60;
    const glide = await run(sections.flatMap(s =>
      Array.from({ length }, (_, i) => s + (tour ? .32 : .21) * i)));
    if (tour) glide.sections = sections.map((from, i) => {
      const [jump, ...samples] = glide.steps.slice(i * length, (i + 1) * length);
      const times = samples.map(step => step.ms).sort((a, b) => a - b);
      const p = q => Number(times[Math.floor(q * (times.length - 1))].toFixed(1));
      return { from, jump: +jump.ms.toFixed(1), median: p(.5), p95: p(.95), p99: p(.99),
        over25ms: times.filter(ms => ms > 25).length };
    });
    const resources = performance
      .getEntriesByType("resource")
      .filter((r) => /^\/(?:flagstaff|b5)\//.test(new URL(r.name).pathname))
      .map((r) => ({
        path: new URL(r.name).pathname,
        ms: r.startTime,
        end: r.responseEnd,
        bytes: r.transferSize,
      }));
    return { size: [canvas.width, canvas.height], readyAt, first, drive, sweep, glide, resources };
  }, { points, origin: start, end, bend, tour });
  if (bend) console.log("4% drive", report.drive);
  if (tour) console.table(report.glide.sections);
  for (const { count, total, median, p95, max } of [report.sweep, report.glide])
    console.log({ count, total, median, p95, max });
  console.log({
    name,
    ready: Math.round(report.readyAt),
    size: report.size,
    initial: report.first,
    late: report.resources.filter((r) => r.ms > report.readyAt),
  });
  writeFileSync(dir + name + ".json", JSON.stringify({ ...report, issues }, null, 2));
  assert.deepEqual(issues, []);
  if (!process.argv.includes("--baseline")) {
    if (bend) {
      assert.ok(report.drive.position >= 638, "Drive did not reach the far side of the bend");
      assert.equal(report.drive.firstDraws, 0, "First use of a shader during the bend");
    }
    const files = report.resources.map((r) => r.path);
    assert.ok(files.includes("/flagstaff/rocks.glb"));
    assert.ok(files.includes("/b5/rebuilt.glb"));
    assert.ok(files.includes("/b5/upholstery.webp"));
    for (const { full, small } of [...surfaces, ...photographs].filter(({ file }) => file !== "bough")) {
      assert.ok(files.includes(mobile && small ? small : full), "Missing " + full);
      if (small) assert.ok(!files.includes(mobile ? full : small), "Wrong tier for " + full);
    }
    assert.equal(new Set(files).size, files.length, "Duplicate scene downloads");
    assert.deepEqual(
      report.resources.filter((r) => r.end > report.readyAt),
      [],
      "Late scene download",
    );
    for (const { total } of [report.sweep, report.glide]) {
      for (const counter of [
        "drawnPrograms",
        "createProgram",
        "createBuffer",
        "createTexture",
        "createVertexArray",
        "bufferData",
        "images",
      ]) {
        assert.equal(total[counter], 0, "Unexpected " + counter + " after startup");
      }
    }
  }
} finally {
  await browser.close();
}
