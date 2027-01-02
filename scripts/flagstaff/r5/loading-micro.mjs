#!/usr/bin/env node
// Isolated timing of road geometry with and without the fused kernels.
import { readFileSync } from "node:fs";
import { root, source } from "../test-source.mjs";

globalThis.fetch = async path => new Response(readFileSync(new URL(path.slice(1), root)));
const { survey } = await source("survey");
const { roadGeometry } = await source("road");
const { fuseGeometry } = await source("r5/loading-kernels");
const data = await survey(new AbortController().signal);
const median = a => [...a].sort((x, y) => x - y)[(a.length - 1) >> 1];
const road = { before: [], after: [] };
for (let i = 0; i < 7; i++) for (const side of i % 2 ? ["after", "before"] : ["before", "after"]) {
  const off = side === "after" ? fuseGeometry() : () => {};
  const t = performance.now();
  roadGeometry({ ...data, mobile: false });
  road[side].push(performance.now() - t);
  off();
}

console.log(JSON.stringify({ roadGeometry: { beforeMs: Math.round(median(road.before)), afterMs: Math.round(median(road.after)) } }));
