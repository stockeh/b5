// Exercise actual WebGL loss and the recovery UI against a production build.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
try {
  const page = await browser.newPage({
    viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    // Simulate an older browser, a missing optional map, a broken download
    // and an unrelated request that will only settle on cancellation.
    Object.defineProperty(AbortSignal, "any", { value: undefined });
    const request = window.fetch;
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      if (this.src.includes("relief.webp")) return new Promise(() => {});
      return decode.call(this);
    };
    const state = window.check = { webgl: false, failed: false, cancelled: false, retries: 0 };
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type === "webgl2" && !state.webgl) return null;
      return getContext.call(this, type, ...args);
    };
    window.fetch = async (path, options) => {
      if (String(path).includes("/forest/trees.bin") && !state.failed) {
        return new Promise((_, reject) => options.signal.addEventListener("abort", () => {
          state.cancelled = true;
          reject(options.signal.reason);
        }));
      }
      if (String(path).includes("/signs.json") && !state.failed) {
        state.failed = true;
        return new Response(null, { status: 404 });
      }
      if (String(path).includes("/route.json") && state.failed && ++state.retries === 1)
        return new Response(null, { status: 503 });
      return request(path, options);
    };
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  const failure = page.locator("main [role=alert]");
  await failure.waitFor();
  assert.match(await failure.innerText(), /WebGL 2/);
  await page.evaluate(() => { window.check.webgl = true; });
  await page.getByRole("button", { name: "Retry" }).tap();
  await page.getByText(/couldn’t download/i).waitFor({ timeout: 20_000 });
  assert.match(await failure.innerText(), /download/i);
  assert(await page.evaluate(() => window.check.cancelled), "Failed layer cancels a stalled peer");
  await page.getByRole("button", { name: "Retry" }).tap();
  const ready = page.locator("main[data-ready=true]");
  await ready.waitFor({ timeout: 60_000 });
  assert.equal(await page.evaluate(() => window.check.retries), 2, "A 503 triggers one retry");
  await page.getByRole("button", { name: "Play", exact: true }).tap();
  const slider = page.getByRole("slider", { name: "Course position" });
  await slider.evaluate(element => {
    element.value = "7.5";
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const canvas = page.locator("canvas[data-position]");
  await page.waitForFunction(() => Number(document.querySelector("canvas[data-position]")?.dataset.position) > 1000);
  const station = await canvas.getAttribute("data-position");
  const lose = () => canvas.evaluate(el => el.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
  await lose();
  await page.locator("[data-scene-loader]").waitFor();
  await ready.waitFor({ timeout: 60_000 });
  await canvas.waitFor();
  assert.equal(await canvas.getAttribute("data-position"), station);
  assert.equal(await canvas.getAttribute("data-speed"), "0.000");
  assert.equal(await canvas.getAttribute("data-display"), "mobile");
  assert.equal(await canvas.getAttribute("data-render-scale"), "75");
  assert.equal(await canvas.evaluate(el => el.getContext("webgl2").getError()), 0);
  await lose();
  await failure.waitFor();
  assert.match(await failure.innerText(), /graphics/i, "Repeated loss must not create a retry loop");
  assert.deepEqual(errors, []);
  console.log("Mobile retry, cancellation and WebGL recovery passed at", station, "m");
} finally {
  await browser.close();
}
