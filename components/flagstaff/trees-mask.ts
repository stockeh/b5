import * as THREE from "three";
import { seeded } from "./forest-model";

// Coverage masks for the crowns beyond the roadside forest. Four
// branching silhouettes, each a stem with side shoots ending in
// ragged needle tufts, are drawn into the alpha of a small 2x2 atlas.
// They stand in for the downloaded bough atlas when trees are grown.

const cell = 128, size = 2 * cell;

export function crownMaskData() {
  const data = new Uint8Array(size * size * 4);
  for (let tile = 0; tile < 4; tile++) {
    const ox = (tile % 2) * cell, oy = Math.floor(tile / 2) * cell;
    const rand = seeded(4099 + 613 * tile);
    const put = (x: number, y: number, a: number) => {
      const i = Math.floor(x * cell), j = Math.floor(y * cell);
      if (i < 2 || j < 2 || i >= cell - 2 || j >= cell - 2) return;
      const k = 4 * ((oy + j) * size + ox + i) + 3;
      data[k] = Math.min(255, data[k] + a * 255);
    };
    const line = (x0: number, y0: number, x1: number, y1: number, a: number) => {
      const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * cell * 1.5);
      for (let s = 0; s <= n; s++) put(x0 + (x1 - x0) * s / n, y0 + (y1 - y0) * s / n, a);
    };
    const tuft = (x: number, y: number, heading: number, r: number) => {
      const needles = Math.round(r * 450);
      for (let n = 0; n < needles; n++) {
        const a = heading + (rand() - .5) * 4.4, len = r * (.55 + .7 * rand());
        const along = (rand() - .5) * r;
        const bx = x + Math.cos(heading) * along, by = y + Math.sin(heading) * along;
        line(bx, by, bx + Math.cos(a) * len, by + Math.sin(a) * len, .75);
      }
    };
    const lean = (rand() - .5) * .06;
    const stem = (y: number) => .5 + lean * y;
    const top = .8 + .04 * rand();
    line(stem(.04), .04, stem(top), top, 1);
    line(stem(.04) + .008, .04, stem(.6) + .006, .6, .8);
    const nodes = 4;
    for (let n = 0; n < nodes; n++) for (const side of [-1, 1]) {
      const f = n / nodes;
      const y = .16 + .56 * (f + .08 * rand());
      const env = Math.sin(Math.PI * (.3 + .62 * f));
      const reach = (.2 + .12 * rand()) * env;
      const x1 = stem(y) + side * reach, y1 = Math.min(.84, y + .1 + .1 * rand());
      const heading = Math.atan2(y1 - y, x1 - stem(y));
      line(stem(y), y, x1, y1, .8);
      tuft(x1, y1, heading, .08 + .03 * rand());
      const mx = stem(y) + side * reach * .55, my = y + (y1 - y) * .55 + .07;
      line(mx, my - .07, mx, my, .7);
      tuft(mx, my, Math.PI / 2 - side * .5, .06 + .025 * rand());
    }
    tuft(stem(top), top, Math.PI / 2, .09);
    tuft(stem(top) - .06, top - .06, 2.1, .06);
    tuft(stem(top) + .06, top - .05, 1.0, .06);
  }
  return data;
}

export function crownMask() {
  const texture = new THREE.DataTexture(crownMaskData(), size, size, THREE.RGBAFormat);
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 2;
  texture.needsUpdate = true;
  return texture;
}
