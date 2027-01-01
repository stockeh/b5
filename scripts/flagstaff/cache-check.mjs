// With a production server running, check normal navigations through the
// showroom and drive. Playwright routing would disable the browser cache.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { source } from "./test-source.mjs";

const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const mobile = process.argv.includes("--mobile");
const model = "/b5/rebuilt.glb";
const poster = "/b5/showroom-v710" + (mobile ? "-portrait" : "") + ".webp";
const upholstery = "/b5/upholstery.webp";
const showroom = [model, upholstery, poster];
const { surfaces, photographs } = await source("assets");
const { grids } = JSON.parse(readFileSync("public/flagstaff/elevation.json"));
const files = [
  ...showroom,
  ...[...surfaces, ...photographs].filter(({ file }) => file !== "bough").map(({ full, small }) => mobile && small ? small : full),
  ...["boulder.bin", "route.json", "elevation.json", "relief.webp", "sky.webp", "probe.webp",
    "forest/trees.bin", "rocks.glb", "stars.bin", "signs.json", ...grids.map(g => g.packed)]
    .map(name => "/flagstaff/" + name),
];
function revision(path) {
  return path + "?v=" + hash("sha256", readFileSync("public" + path)).slice(0, 24);
}
const urls = new Map(files.map(path => [path, revision(path)]));

// A version from a previous deployment must never pin new bytes to it.
const variants = ["", "-avus", "-v710"].flatMap(wheels =>
  ["", "-portrait"].map(fit => revision("/b5/showroom" + wheels + fit + ".webp")));
const carVersions = [model, upholstery].flatMap(file => [file, file + "?v=" + "0".repeat(24), urls.get(file)]);
for (const path of [...carVersions, ...variants]) {
  const response = await fetch(new URL(path, base), { method: "HEAD" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control")?.includes("immutable") ?? false,
    path === urls.get(model) || path === urls.get(upholstery) || variants.includes(path),
    "Check production cache headers for " + path);
}

const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
try {
  const page = await browser.newPage(mobile
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 850 } });
  await page.addInitScript(() => {
    window.sceneProgress = [];
    const observer = new MutationObserver(() => {
      const meter = document.querySelector("[data-scene-loader]");
      if (meter) window.sceneProgress.push(Number(meter.getAttribute("aria-valuenow")));
    });
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["aria-valuenow"] });
  });
  async function check(paths, cached) {
    await page.waitForSelector("main[data-ready=true]", { timeout: 60000 });
    const resources = await page.evaluate(() => performance.getEntriesByType("resource").map(r => {
      const url = new URL(r.name);
      return { path: url.pathname, url: url.pathname + url.search, bytes: r.transferSize };
    }).filter(r => /^\/(?:flagstaff|b5)\//.test(r.path)));
    assert.deepEqual(resources.map(r => r.path).sort(), [...paths].sort(), "Exact scene inventory");
    if (paths === files) {
      const progress = await page.evaluate(() => window.sceneProgress);
      assert.equal(progress.at(-1), 100, "Count decoded bytes including cache hits");
      assert(progress.every((n, i) => n >= (progress[i-1] ?? 0) && n <= 100), "Monotonic scene meter");
    }
    let transfer = 0;
    for (const path of paths) {
      const entries = resources.filter(r => r.path === path);
      assert.equal(entries.length, 1, "One request for " + path);
      assert.equal(entries[0].url, urls.get(path), "Expected content revision for " + path);
      assert.equal(entries[0].bytes === 0, cached(path), "Unexpected cache status for " + path);
      transfer += entries[0].bytes;
    }
    return transfer;
  }
  await page.goto(new URL("/showroom", base).href);
  const car = await check(showroom, () => false);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/");
  const landscape = await check(files, path => showroom.includes(path));
  await page.goto(new URL("/?m=573", base).href);
  const repeat = await check(files, () => true);
  console.log("Versioned scene transfer in bytes", { mobile, files: files.length, car, landscape, repeat });
} finally {
  await browser.close();
}
