// Compare matched game frames at 200% without changing the game's LOD or FOV.
// node scripts/flagstaff/detail.mjs rail-before 652 660 --crop=870,180,520,440
// node scripts/flagstaff/detail.mjs rail-phone 652 --mobile --crop=320,390,460,500
// node scripts/flagstaff/detail.mjs zinc 2184 --retina --night --fixed
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { source } from "./test-source.mjs";

const { percentage, start, end } = await source("course");
const sharp = createRequire(import.meta.resolve("next"))("sharp");
const args = process.argv.slice(2);
const mobile = args.includes("--mobile");
const retina = !mobile && args.includes("--retina");
const fixed = args.includes("--fixed");
const night = args.includes("--night");
const [name, ...meters] = args.filter(arg => !arg.startsWith("--"));
assert.match(name, /^[a-zA-Z0-9_-]+$/);
assert.ok(meters.length && meters.every(m => +m >= start && +m <= end));
const crop = args.find(arg => arg.startsWith("--crop="))?.slice(7).split(",").map(Number);
const dir = "build/flagstaff/opt/" + name;
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
try {
  const page = await browser.newPage(mobile
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 850 }, deviceScaleFactor: retina ? 2 : 1 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text().slice(0, 1000));
  });
  await page.route("**/_vercel/**/script.js", route =>
    route.fulfill({ contentType: "text/javascript", body: "" }));
  if (fixed) await page.emulateMedia({ reducedMotion: "reduce" });
  if (night) await page.addInitScript(() => {
    localStorage.setItem("flagstaff.settings", JSON.stringify({ minutes: 1210 }));
  });
  const url = new URL(process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/");
  if (args.includes("--wet")) url.searchParams.set("wet", "0.74");
  await page.goto(url.href);
  await page.waitForSelector("main[data-ready=true]", { timeout: 90000 });
  // A long series of captures should see the same wind, sun and cloud
  // phase as a single capture, regardless of screenshot encoding time.
  if (fixed) await page.evaluate(() => {
    const time = performance.now();
    const frame = requestAnimationFrame.bind(window);
    performance.now = () => time;
    window.requestAnimationFrame = callback => frame(() => callback(time));
  });
  await page.getByRole("button", { name: "Play", exact: true }).click();
  if (args.includes("--driver")) {
    for (const camera of ["hood", "driver"]) {
      await page.getByRole("button", { name: "Camera", exact: true }).click();
      await page.waitForSelector('canvas[data-camera="' + camera + '"]');
    }
  }
  await page.addStyleTag({ content: "nextjs-portal,main>:not(canvas){visibility:hidden!important}" });
  for (const m of meters) {
    await page.locator("input[type=range]").evaluate((el, value) => {
      el.step = "any";
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, percentage(+m));
    await page.waitForFunction(s =>
      Math.abs(Number(document.querySelector("main canvas").dataset.position) - s) < .01, +m);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const path = dir + "/" + (mobile ? "phone-" : "mac-") + m;
    const frame = await page.screenshot({ path: path + ".png" });
    const [left, top, width, height] = crop || (mobile ? [90, 540, 600, 500] :
      retina ? [1120, 560, 640, 420] : [400, 200, 640, 420]);
    await sharp(frame).extract({ left, top, width, height })
      .resize(width * 2, height * 2, { kernel: "nearest" }).toFile(path + "-2x.png");
    console.log(path + "-2x.png");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
