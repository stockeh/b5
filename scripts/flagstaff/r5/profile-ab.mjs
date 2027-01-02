#!/usr/bin/env node
// Interleaved A/B timing of CPU frame cost. Two pages drive the same
// stretches in alternating short batches.
//   node scripts/flagstaff/r5/profile-ab.mjs [--a profile=0] [--b ""] [--rounds 6] [--out ab.json]
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { serve, launch, open } from "./profile-harness.mjs";

const VIEWS = { "gregory-houses": [395, 600], "cliff-guardrail": [664, 780], "plains-overlook": [873, 1007], "pine-climb": [6274, 1007],
  "aspen-snow": [8180, 1007], "meadow-straight": [11268, 1007], cockpit: [6274, 1007, "driver"] };
const { values: o } = parseArgs({ options: { a: { type: "string", default: "profile=0" }, b: { type: "string", default: "" },
  rounds: { type: "string", default: "6" }, frames: { type: "string", default: "40" }, views: { type: "string" }, out: { type: "string" } } });
const ids = o.views ? o.views.split(",") : Object.keys(VIEWS);
const browser = await launch(), srv = await serve();
const q = (x) => ["display=0", x].filter(Boolean).join("&");
const sides = [await open(browser, srv, { query: q(o.a) }), await open(browser, srv, { query: q(o.b) })];
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const res = { a: o.a, b: o.b, views: {} };
for (const s of sides) await s.page.evaluate(() => { window.__prof.place({ m: 3000 }); window.__prof.run(150); });
const all = [];
for (const id of ids) {
  const [m, minutes, camera] = VIEWS[id];
  const t = [[], []], ratios = [];
  for (let r = 0; r < +o.rounds; r++) {
    const got = [];
    for (const i of r % 2 ? [1, 0] : [0, 1]) {
      got[i] = await sides[i].page.evaluate(([v, n]) => {
        const P = window.__prof; P.place(v); P.run(15);
        const a = P.run(n).sort((x, y) => x - y);
        // Trimmed mean resists stray pauses.
        const k = a.slice(0, Math.ceil(n * .9));
        return k.reduce((x, y) => x + y, 0) / k.length;
      }, [{ m, minutes, camera }, +o.frames]);
      t[i].push(got[i]);
    }
    ratios.push(got[1] / got[0]);
  }
  const a = med(t[0]), b = med(t[1]);
  res.views[id] = { beforeMs: +a.toFixed(3), afterMs: +b.toFixed(3), ratio: +med(ratios).toFixed(3) };
  all.push(med(ratios));
  console.log(`${id.padEnd(16)} ${a.toFixed(2)} -> ${b.toFixed(2)} ms  x${med(ratios).toFixed(3)}`);
}
const mean = (k) => ids.reduce((s, id) => s + res.views[id][k], 0) / ids.length;
res.mean = { beforeMs: +mean("beforeMs").toFixed(3), afterMs: +mean("afterMs").toFixed(3), ratio: +(all.reduce((x, y) => x + y, 0) / all.length).toFixed(3) };
console.log("mean", res.mean);
if (o.out) writeFileSync(o.out, JSON.stringify(res, null, 1));
await browser.close(); srv.close();
