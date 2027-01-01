// Exercise the reported phone view in an actual drive. The optional stress
// phase delays display callbacks in the test page only. Its rate is not a
// measurement of phone hardware or the GPU on the host.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { source } from "./test-source.mjs";

const { meters } = await source("course");
const dir = "build/flagstaff/opt/pacing";
mkdirSync(dir, { recursive: true });
const url = new URL(process.env.FLAGSTAFF_URL || "http://localhost:3000/");
url.searchParams.set("fps", "1");
url.searchParams.set("m", String(meters(7.5)));
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
try {
  const page = await browser.newPage({
    viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text().slice(0, 1000));
  });
  await page.route("**/_vercel/**/script.js", route =>
    route.fulfill({ contentType: "text/javascript", body: "" }));
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => {
      if (!window.slow) return request(callback);
      const start = performance.now();
      return request(function wait(time) {
        if (time - start < 45) request(wait);
        else callback(time);
      });
    };
  });
  await page.goto(url.href);
  await page.waitForSelector("main[data-ready=true]", { timeout: 90000 });
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const canvas = page.locator("canvas[data-speed]");
  const meter = page.getByText(/FPS · .*ms p95/);
  await canvas.waitFor();
  assert.ok(Math.abs(Number(await canvas.getAttribute("data-position")) - meters(7.5)) < .01);
  await page.keyboard.down("Space");
  async function record(name) {
    const info = await canvas.evaluate(c => {
      const gl = c.getContext("webgl2");
      return {
        buffer: [c.width, c.height], viewport: [...gl.getParameter(gl.VIEWPORT)],
        scale: +c.dataset.renderScale, station: +c.dataset.position, error: gl.getError(),
      };
    });
    assert.equal(info.error, 0);
    assert.deepEqual(info.viewport, [0, 0, ...info.buffer]);
    console.log(name, await meter.textContent(), info);
    await page.screenshot({ path: dir + "/" + name + ".png", scale: "css" });
    return info;
  }
  await meter.waitFor();
  const first = await record("held");
  if (process.argv.includes("--stress")) {
    await page.evaluate(() => { window.slow = true; });
    await page.getByText(/63% res/).waitFor();
    const limited = await record("limited");
    assert.ok(limited.buffer[0] < first.buffer[0]);
    assert.ok(limited.buffer[0] >= 402);
    await page.evaluate(() => { window.slow = false; });
    await page.waitForFunction(() => document.querySelector("canvas[data-speed]").dataset.renderScale === "100",
      null, { timeout: 60000 });
    await page.getByText(/% res/).waitFor({ state: "hidden" });
    assert.deepEqual((await record("restored")).buffer, first.buffer);
  }
  await page.keyboard.up("Space");
  await page.keyboard.down("w");
  await page.waitForFunction(start => +document.querySelector("canvas[data-speed]").dataset.position > start + 6,
    first.station);
  await record("moving");
  await page.keyboard.up("w");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
