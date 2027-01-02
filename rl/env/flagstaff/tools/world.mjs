// Headless copy of the game world: survey, road mesh and static obstacles.
// Mirrors scripts/flagstaff/collisions-check.mjs. Needs Node 26 and `pnpm install`.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { root, source } from "../../../../scripts/flagstaff/test-source.mjs";

export { root, source, THREE };

export async function loadWorld({ obstacles = true } = {}) {
  const { survey } = await source("survey");
  const { createCollisions } = await source("collisions");
  globalThis.fetch = async (path) => new Response(readFileSync(new URL(path.slice(1), root)));
  const signal = new AbortController().signal;
  const collisions = createCollisions();
  const list = [];
  const wall = collisions.wall;
  collisions.wall = (a, b, radius, height, friction = 0.46) => {
    list.push([a.x, a.y, a.z, b.x - a.x, b.y - a.y, b.z - a.z, radius, height, friction]);
    wall(a, b, radius, height, friction);
  };
  collisions.post = (x, y, z, radius, height) => {
    const p = { x, y, z };
    collisions.wall(p, p, radius, height);
  };
  const world = {
    ...await survey(signal), collisions, scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(), texture: () => new THREE.Texture(),
    wetness: { value: 0 }, sunDirection: new THREE.Vector3(1, 1, 0).normalize(),
  };
  if (obstacles) {
    globalThis.Path2D = class { constructor(d) { this.d = d; } };
    globalThis.document = {
      createElement() {
        const context = new Proxy({}, { get: (obj, key) => obj[key] ?? (() => context) });
        return { getContext: () => context };
      },
    };
    const { surveyForest } = await source("forest");
    const { canopyData } = await source("forest-shadows");
    const { rails } = await source("rails");
    const { houses } = await source("houses");
    const { outcrops } = await source("rocks");
    const { signs } = await source("signs");
    surveyForest(world, await canopyData(world));
    await outcrops(world);
    await signs(world, signal);
    rails(world);
    houses(world);
  }
  return { world, obstacles: list };
}
