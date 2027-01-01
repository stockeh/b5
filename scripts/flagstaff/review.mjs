// Render all the registered camera points and compile a local comparison sheet.
// node scripts/flagstaff/review.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { source } from "./test-source.mjs";
const { end, percentage } = await source("course");
const { chromium } = createRequire(import.meta.url)("playwright-core");
const sharp = createRequire(import.meta.resolve("next"))("sharp");
const originals = JSON.parse(readFileSync("public/flagstaff/stations.json"));
const additions = JSON.parse(readFileSync("scripts/flagstaff/observations-2.json"));
const pass = ["before", "after", "mobile"].find((name) => process.argv.includes("--" + name));
const mobile = pass === "mobile";
const [width, height, columns] = mobile ? [160, 346, 15] : [320, 180, 5];
const labelHeight = mobile ? 26 : 0;
const stations = pass
  ? additions
  : [...originals, ...additions].sort((a, b) => a.seconds - b.seconds);
const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const root = "build/flagstaff";
const dir = pass ? root + "/pairs/" + pass : root + "/viewpoints";
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--enable-gpu"],
});
const issues = [];
const entries = [];
try {
  const page = await browser.newPage(
    mobile
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
      : { viewport: { width: 1280, height: 720 } },
  );
  page.on("pageerror", (e) => {
    console.error(e.message);
    issues.push(e.message);
  });
  page.on("console", (m) => {
    if (m.type() === "error") {
      console.error(m.text());
      issues.push(m.text());
    }
  });
  await page.goto(base);
  await page.waitForSelector("main[data-ready=true]", { timeout: 60000 });
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.locator("input[type=range]").evaluate(el => el.step = "any");
  const samples = [];
  await page.addStyleTag({
    content: "nextjs-portal,main>:not(canvas){visibility:hidden!important}",
  });
  const thumbs = [];
  const seen = new Set();
  for (const [i, r] of stations.entries()) {
    const position = Math.min(end, r.s);
    samples.push({ seconds: r.seconds, s: position });
    await page.locator("input[type=range]").evaluate((el, n) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, n);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, percentage(position));
    // Wait for the renderer and the parked car at this station.
    await page.waitForFunction(
      (s) => Math.abs(Number(document.querySelector("main canvas").dataset.position) - s) < 0.01,
      position,
    );
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const file = String(i + 1).padStart(pass ? 3 : 2, "0") + ".jpg";
    const pixels = await page.screenshot({ path: dir + "/" + file, quality: 93 });
    const thumbnail = await sharp(pixels).resize(width, height).png().toBuffer();
    const unique = thumbnail.toString("base64");
    if (seen.has(unique)) issues.push("Duplicate at " + r.s);
    seen.add(unique);
    const { channels } = await sharp(thumbnail).stats();
    if (Math.max(...channels.slice(0, 3).map((c) => c.stdev)) < 5)
      issues.push("Empty view at " + r.s);
    const top = (height + labelHeight) * Math.floor(i / columns);
    const left = width * (i % columns);
    thumbs.push({ input: thumbnail, top, left });
    if ((i + 1) % 25 === 0) console.log("Rendered", i + 1, "views");
    const stamp = Math.floor(r.seconds / 60) + ":" + String(r.seconds % 60).padStart(2, "0");
    if (mobile) {
      const input = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${labelHeight}">
          <g font-family="Helvetica,sans-serif" font-size="13" fill="#f6f4ee">
            <text x="6" y="17">${i + 1}</text>
            <text x="${width - 6}" y="17" text-anchor="end">${stamp}</text>
          </g></svg>`,
      );
      thumbs.push({ input, top: top + height, left });
    }
    if (pass) continue;
    const scene = new URL(base);
    scene.searchParams.set("m", r.s);
    const suffix = String(i + 1).padStart(3, "0") + ".png";
    const offline = (name, label) =>
      existsSync(root + "/cycles/" + name + suffix)
        ? `<a href="cycles/${name}${suffix}">${label}</a>`
        : "";
    entries.push(`<article><a href="viewpoints/${file}"><img src="viewpoints/${file}" loading="lazy" alt="${r.landmark}" width="1280" height="720"></a>
      <h2>${i + 1} · ${stamp}</h2><p>${r.landmark}</p>
      <small>${r.lat.toFixed(6)}° N &nbsp; ${(-r.lon).toFixed(6)}° W<br>${r.elevation.toFixed(1)} m · ${r.bearing}° · search radius ${r.uncertaintyM} m</small>
      <nav><a href="https://www.youtube.com/watch?v=tR_hP69zfBI&amp;t=${r.seconds}s">Video</a>
      <a href="https://www.google.com/maps/search/?api=1&amp;query=${r.lat},${r.lon}">Map</a>
      <a href="${scene.href}">3D view</a>${offline("station-", "Cycles")}${offline("wet-", "Wet")}</nav></article>`);
  }
  await sharp({
    create: {
      width: width * columns,
      height: (height + labelHeight) * Math.ceil(stations.length / columns),
      channels: 3,
      background: "#161a18",
    },
  })
    .composite(thumbs)
    .jpeg({ quality: 90 })
    .toFile((pass ? dir : root) + "/contact.jpg");
  if (pass) writeFileSync(dir + "/samples.json", JSON.stringify(samples, null, 2));
  else
    writeFileSync(
      root + "/review.html",
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Flagstaff Road · Camera study</title>
    <style>body{font:16px system-ui;background:#171918;color:#f4f5ea;margin:4vw}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr));gap:36px 20px}article{background:#252825;padding:16px}img{width:100%;height:auto;border-radius:4px}h2{font-size:19px}a{color:#ffd489}nav{display:flex;gap:14px;margin-top:16px}small{color:#ccc}</style>
    <h1>Flagstaff Road</h1><p>${stations.length} reconstructed viewpoints from Boulder to Walker Ranch. The search radii describe estimated map matches. Video links open Nick Sangetta’s reference drive.</p><main>${entries.join("")}</main>`,
    );
  if (issues.length) throw new Error(issues.join("\n"));
  if (!pass && process.argv.includes("--poster")) {
    await sharp(dir + "/01.jpg")
      .webp({ quality: 89 })
      .toFile("public/flagstaff/opening.webp");
  }
  console.log(seen.size, "unique renders");
} finally {
  await browser.close();
}
