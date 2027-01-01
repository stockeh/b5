// Produce a local-only, offline inspection board from screen captures.
// The app never serves these screenshots. Keep them in the ignored build tree.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const sharp = createRequire(import.meta.resolve("next"))("sharp");
const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const rows = JSON.parse(readFileSync("scripts/flagstaff/observations-2.json"));
const original = JSON.parse(readFileSync("public/flagstaff/stations.json"));
const root = "build/flagstaff/pairs/";
const load = (file) => JSON.parse(readFileSync(root + file));
const times = load("inspection.json");
const before = load("before/samples.json");
const after = load("after/samples.json");
const mobile = existsSync(root + "mobile/samples.json") ? load("mobile/samples.json") : null;
const groups = ["reference", "before", "after"];
const seen = groups.map(() => new Set());
const boards = [];
const span = 15;
const changes = [];
for (const [i, row] of rows.entries()) {
  const id = String(i + 1).padStart(3, "0");
  assert(!original.some((p) => p.seconds === row.seconds));
  assert(Math.abs(times[id] - row.seconds) < 0.1, "Check player frame " + id);
  assert.equal(after[i].s, row.s);
  assert.equal(after[i].seconds, row.seconds);
  assert.equal(before[i].seconds, row.seconds);
  if (i < rows.length - 1) assert.equal(before[i].s, row.s);
  // Track colour error on a coarse grid. Exclude the playback bar and
  // titles at the bottom. This diagnoses exposure shifts, not survey error.
  const measured = [];
  for (const [k, group] of groups.entries()) {
    const input = root + group + "/" + id + ".jpg";
    const thumb = await sharp(input).resize(320, 180).png().toBuffer();
    const identity = thumb.toString("base64");
    assert(!seen[k].has(identity), "Repeated " + group + " " + id);
    seen[k].add(identity);
    const p = await sharp(thumb)
      .extract({ left: 0, top: 0, width: 320, height: 150 })
      .resize(8, 5, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer();
    measured.push(p);
    if (k !== 1)
      boards.push({
        input,
        top: 185 * Math.floor((i % span) / 3),
        left: 656 * (i % 3) + (k === 0 ? 0 : 322),
      });
  }
  const difference = measured
    .slice(1)
    .map(
      (buf) =>
        buf.reduce((acc, n, index) => acc + Math.abs(n - measured[0][index]), 0) / buf.length,
    );
  changes.push(difference);
  Object.assign(row, { id, t: times[id], old: before[i].s });
  if (mobile && existsSync(root + "mobile/" + id + ".jpg")) {
    assert.deepEqual(mobile[i], after[i]);
    row.mobile = true;
  }
  if (i % span === span - 1 || i + 1 === rows.length) {
    await Promise.all(
      boards.map(async (entry) => {
        entry.input = await sharp(entry.input).resize(320, 180).png().toBuffer();
      }),
    );
    await sharp({ create: { width: 1956, height: 920, channels: 3, background: "#101311" } })
      .composite(boards)
      .jpeg({ quality: 94 })
      .toFile(root + "sheet-" + (1 + Math.floor(i / span)) + ".jpg");
    boards.length = 0;
  }
}
const stats = {
  count: rows.length,
  maxClockDifferenceSeconds: Math.max(...rows.map((r) => Math.abs(r.seconds - r.t))),
  improved: changes.filter(([a, b]) => b < a).length,
  meanAbsoluteRgb: [0, 1].map((k) => changes.reduce((sum, r) => sum + r[k], 0) / changes.length),
  rows: changes.map(([a, b], i) => ({ seconds: rows[i].seconds, before: a, after: b })),
};
writeFileSync(root + "comparison.json", JSON.stringify(stats, null, 2));
const stop = rows.at(-1).id;
const arrival = await Promise.all(
  ["reference", "after"].map(async (dir, i) => ({
    left: i * 964,
    top: 0,
    input: await sharp(root + dir + "/" + stop + ".jpg").resize(960, 540).png().toBuffer(),
  })),
);
await sharp({ create: { width: 1924, height: 540, channels: 3, background: "#111514" } })
  .composite(arrival)
  .jpeg({ quality: 95 })
  .toFile(root + "walker.jpg");
const board = readFileSync("scripts/flagstaff/comparison.html", "utf8");
writeFileSync(
  root + "index.html",
  board
    .replace("/*capturedFrames*/[]", () => JSON.stringify(rows).replace(/</g, "\\u003c"))
    .replace("/*driveURL*/''", () => JSON.stringify(base)),
);
console.log(
  rows.length,
  "verified frame pairs.",
  stats.improved,
  "lower coarse RGB error.",
  stats.meanAbsoluteRgb,
);
