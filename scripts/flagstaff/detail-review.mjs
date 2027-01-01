// Build an offline before/after inspection page. All images stay in the ignored build tree.
// Run with --march before, then --march final to compare shoulders and trees separately.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: { march, cabin }, positionals } = parseArgs({
  options: { march: { type: "boolean" }, cabin: { type: "boolean" } }, allowPositionals: true,
});
assert(!(march && cabin), "Choose one gallery at a time");
const [set] = positionals;
assert(positionals.length <= 1 && (!set || /^(?!-)[a-z0-9_-]+$/i.test(set)), "Expected a capture name, e.g. before or final");
const series = cabin ? "cabin" : march ? "march" : "scans";
const template = readFileSync(new URL("./detail.html", import.meta.url), "utf8");
const output = "build/flagstaff/opt/" + (series === "scans" ? "flagstaff" : series) + "-comparison.html";
// The viewer and capture command use the same station order, modes and directory prefix.
const data = template.match(/<script id="stations" type="application\/json">([^<]+)<\/script>/);
assert(data, "Missing comparison stations");
const stops = JSON.parse(data[1])[series];
assert(stops?.length === (cabin ? 7 : 12), "Unexpected station count for " + series);
mkdirSync("build/flagstaff/opt", { recursive: true });

if (set && cabin) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
  const errors = [];
  try {
    for (const scale of [1, 2]) {
      const dir = "build/flagstaff/opt/cabin-studio-" + set + (scale === 2 ? "-retina" : "");
      mkdirSync(dir, { recursive: true });
      const page = await browser.newPage({
        viewport: { width: 1440, height: 850 }, deviceScaleFactor: scale, reducedMotion: "reduce",
      });
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "error") errors.push(message.text().slice(0, 1000));
      });
      for (const [, id] of stops) {
        const url = new URL("/showroom", process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/");
        url.searchParams.set("detail", id);
        await page.goto(url.href);
        await page.waitForSelector('main[data-ready=true][data-view="Cockpit"]', { timeout: 45000 });
        await page.addStyleTag({ content: "nextjs-portal,main>:not(canvas){visibility:hidden!important}" });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const path = dir + "/mac-" + id + ".png";
        await page.screenshot({ path });
        console.log(path);
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
} else if (set) {
  const groups = Object.groupBy(stops, ([mode]) => mode);
  const capture = fileURLToPath(new URL("./detail.mjs", import.meta.url));
  for (const [mode, stations] of Object.entries(groups)) {
    const name = series + "-" + (mode === "day" ? "" : mode + "-") + set;
    const options = mode === "day" ? [] : ["--" + mode];
    for (const density of ["", "-retina"]) {
      const args = [capture, name + density, ...stations.map(([, m]) => String(m)), "--fixed", ...options];
      if (density) args.push("--retina");
      execFileSync(process.execPath, args, { stdio: "inherit" });
    }
  }
}
let report = template.replace('data-series="scans"', 'data-series="' + series + '"')
  .replace(data[1], JSON.stringify({ [series]: stops }));
if (march) report = report.replace("Before and after</title>", "Trees and shoulders</title>");
if (cabin) report = report.replaceAll("Flagstaff Road", "1998 Audi A4 · Interior")
  .replaceAll(/(Previous|Next|Loop|Comparison) station/g, "$1 view");
writeFileSync(output, report);
console.log(output);
