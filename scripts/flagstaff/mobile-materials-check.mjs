// Exercise the uphill curve where missing bitmap uploads leave the pines bare
// and turn asphalt into a smooth gray reflection, even on a dry road.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { source } from "./test-source.mjs";

const { meters } = await source("course");
const url = new URL(process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/");
url.searchParams.set("m", meters(2.38));
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu"] });
try {
  const page = await browser.newPage({
    viewport: { width: 440, height: 796 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  });
  await page.addInitScript(() => {
    // Decoding succeeds but the WebGL call leaves the allocated texture
    // empty. Cover both the scenery WebPs and the car's embedded PNGs.
    const gl = WebGL2RenderingContext.prototype;
    const upload = gl.texSubImage2D;
    gl.texSubImage2D = function (...args) {
      if (!(args.at(-1) instanceof ImageBitmap)) return upload.apply(this, args);
    };
  });
  await page.goto(url.href);
  await page.waitForSelector("main[data-ready=true]", { timeout: 60000 });
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.locator(`canvas[data-position="${meters(2.38).toFixed(2)}"]`).waitFor();
  await page.addStyleTag({ content: "main > :not(canvas),nextjs-portal{display:none!important}" });
  const screenshot = await page.screenshot({ scale: "css" });
  const stats = await page.evaluate(async png => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    // Sample the pines against the sky, the white trunk above the plate
    // and the pavement between the paint stripes below the rear bumper.
    const canopy = ctx.getImageData(0, 200, 90, 110).data;
    const trunk = ctx.getImageData(198, 434, 44, 9).data;
    const road = ctx.getImageData(175, 555, 125, 130);
    let needles = 0, grain = 0, paint = 0;
    for (let i = 1; i < trunk.length; i += 4) paint += trunk[i];
    for (let i = 0; i < canopy.length; i += 4) {
      if (canopy[i + 1] > canopy[i + 2] + 5 && canopy[i + 1] < 155) needles++;
    }
    for (let i = 4; i < road.data.length; i += 4) {
      if (i % (road.width * 4)) grain += Math.abs(road.data[i] - road.data[i - 4]);
    }
    return { needles, paint: paint / (trunk.length / 4), grain: grain / ((road.width - 1) * road.height) };
  }, screenshot.toString("base64"));
  console.log("Mobile pine coverage, paint and asphalt detail at 2.38%", stats);
  assert(stats.needles > 1000, "Missing pine foliage");
  assert(stats.paint > 120, "Missing body paint");
  assert(stats.grain > 2, "Missing asphalt texture");
} finally {
  await browser.close();
}
