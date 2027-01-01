// With the local server running, exercise the actual B5, controls and GPU.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const dir = "build/flagstaff/check/crash";
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const issues = [];
page.on("pageerror", e => issues.push(e.message));
page.on("console", m => {
  if (m.type() === "error" || /GL_INVALID|WebGL warning/.test(m.text())) issues.push(m.text().slice(0, 1000));
});
const button = name => page.getByRole("button", { name, exact: true });
const snap = name => page.screenshot({ path: dir + "/" + name + ".jpg", quality: 94 });
const phase = value => page.locator('main[data-phase="' + value + '"]').waitFor({ timeout: 45000 });

try {
  // Time the real first impact, including cold shader/buffer setup. Report
  // frame spacing for comparison across machines, assert only deterministic
  // GPU work so the test doesn't depend on monitor refresh rate or CI load.
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const stats = window.impactStats = { shaders: 0, buffers: 0, grids: 0, frames: [] };
    for (const [method, counter] of [["compileShader", "shaders"], ["createBuffer", "buffers"],
      ["texSubImage3D", "grids"]]) {
      const original = gl[method];
      gl[method] = function (...args) {
        if (document.querySelector("main")?.dataset.phase === "running") stats[counter]++;
        return original.apply(this, args);
      };
    }
    let previous = 0;
    function measure(time) {
      if (document.querySelector("main")?.dataset.phase === "running") {
        if (previous) stats.frames.push(time - previous);
        previous = time;
      } else previous = 0;
      requestAnimationFrame(measure);
    }
    requestAnimationFrame(measure);
  });
  await page.goto(new URL("crash", base).href);
  await phase("ready");
  await snap("start");
  await page.keyboard.press("Space");
  await page.locator("header strong").first().waitFor();
  await page.keyboard.press("Space");
  await phase("paused");
  await button("Slow motion").click();
  await button("Resume").click();
  await phase("done");
  await snap("offset");
  const summary = () => page.locator("header strong").allTextContents();
  const offset = await summary();
  console.log("offset", offset);
  const first = await page.evaluate(() => window.impactStats);
  const frames = first.frames.slice().sort((a, b) => a - b);
  console.log("First run frame intervals (ms)", {
    median: frames[Math.floor(frames.length * .5)]?.toFixed(1),
    p95: frames[Math.floor(frames.length * .95)]?.toFixed(1),
    max: frames.at(-1)?.toFixed(1),
  });
  assert(first.grids > 0 && first.grids <= 10, "Upload the crush grid only while the shape changes");
  await page.keyboard.press("r");
  await phase("ready");
  assert.deepEqual(await summary(), []);
  for (const scenario of ["wheel", "side", "rear", "rearStrike", "pole", "front", "offsetRight"]) {
    await page.getByRole("combobox").selectOption(scenario);
    await button("Run").click();
    await phase("done");
    const result = await summary();
    console.log(scenario, result);
    if (scenario === "offsetRight") assert.deepEqual(result, offset);
    assert.ok(result.length === 2 && result.every(label => parseInt(label) > 0));
    await snap(scenario);
  }
  await button("Replay").click();
  await phase("running");
  await page.getByRole("slider").press("End");
  await phase("ready");
  await button("Run").click();
  await phase("done");
  await snap("severe");
  const severeRight = await summary();
  await page.getByRole("combobox").selectOption("offset");
  await button("Run").click();
  await phase("done");
  assert.deepEqual(await summary(), severeRight);
  await snap("severe-left");
  const { shaders, buffers } = await page.evaluate(() => window.impactStats);
  assert.equal(shaders, 0, "Shader compilation during impact");
  assert.equal(buffers, 0, "New GPU buffers during impact");
  await button("Reset").click();
  await phase("ready");
  await page.getByRole("combobox").selectOption("rearStrike");
  await page.getByRole("slider").press("Home");
  await button("Run").click();
  await phase("done");
  assert.equal((await summary())[0], "0 mm", "Gentle rear contact should leave no permanent set");
  await page.setViewportSize({ width: 390, height: 844 });
  await snap("portrait");
  await page.setViewportSize({ width: 844, height: 390 });
  await snap("landscape");
  assert.deepEqual(issues, []);
} finally {
  if (issues.length) console.error(issues);
  await browser.close();
}
