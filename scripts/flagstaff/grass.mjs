// Offline blade atlas for verge.ts. Each opaque ribbon grows from v=0
// towards v=1, with its bend and taper supplied by the instanced mesh.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { channel } from "./megascans.mjs";

const sharp = createRequire(import.meta.resolve("next"))("sharp");
const strip = 32, height = 512;
const head = Math.floor(height * .2);
const blades = [
  [114, 805, 280, 3770], [530, 965, 935, 3230], [1408, 1130, 1702, 2880],
  [1820, 845, 2260, 2510], [2720, 980, 2900, 3550], [3220, 1110, 3520, 2420],
  [3700, 1210, 3950, 3760], [3300, 3270, 3520, 4000],
];
const width = strip * blades.length;
const byte = x => Math.round(Math.min(255, Math.max(0, x)));
const saturate = x => Math.min(1, Math.max(0, x));

// Follow the photographed curvature, rejecting the fringe of the matte.
// Flatten before filtering so the thin tips retain their original colour.
async function unroll(rgb, mask, [left, top, right, bottom], rows = height) {
  const w = 2*strip, h = bottom-top;
  const sample = Buffer.alloc(w*h*3);
  for (let row = 0; row < h; row++) {
    const y = (top+row)*4096;
    const opaque = [];
    for (let i = y+left; i < y+right; i++) if (mask[i] > 180) opaque.push(i);
    assert(opaque.length, `Missing blade at ${left}, ${top+row}`);
    for (let x = 0; x < w; x++) {
      const src = 3*opaque[Math.floor(opaque.length*(.05 + .90*x/(w-1)))];
      rgb.copy(sample, 3*(row*w+x), src, src+3);
    }
  }
  return sharp(sample, { raw: { width: w, height: h, channels: 3 } })
    .resize(strip, rows, { fit: "fill" }).raw().toBuffer();
}

// The blade can be just one pixel across from the chase camera. Keep
// colour changes long enough to survive averaging across the entire width.
function season(blade, i) {
  const bleached = i === 1 || i === 6;
  const fresh = i === 2 || i === 4;
  for (let y = 0; y < height; y++) {
    const v = 1 - y/(height-1);
    const vein = .5 + .09*Math.sin(7*v+i);
    const base = fresh ? saturate(1.33 - v*(i === 2 ? 2.95 : 3.8)) : 0;
    const copper = i === 0 || i === 3 ? 1-v*v : 0;
    const tip = saturate((v-.43)*2.2);
    const wear = bleached ? 12*tip : -3;
    for (let x = 0; x < strip; x++) {
      const p = 3*(y*strip+x);
      const u = (x+.5)/strip;
      // Folded midrib, bleached margins and a cool sheath where new
      // growth pushes through old straw. Keep the flower stem pale.
      const rib = saturate(1-Math.abs(u-vein)*12);
      const edge = saturate((Math.abs(u-.5)-.31)*6);
      const light = 18*rib + 10*edge - 2 + wear;
      blade[p] = byte(blade[p] + light + 7*copper - 25*base);
      blade[p+1] = byte(blade[p+1] + light - 5*copper + 5*base);
      blade[p+2] = byte(blade[p+2] + light - 10*copper - 19*base + 6*tip);
    }
  }
}

// The final fifth of the pale stem widens into a spike. Stagger the
// overlapping husks on opposite sides, leaving the centre vein exposed.
function spike(blade) {
  for (let y = 0; y < head; y++) {
    for (let x = 0; x < strip; x++) {
      const p = 3*(y*strip+x);
      const axis = (x+.5)/strip - .5 - .04*Math.sin(.14*y);
      const radial = Math.abs(axis)*2;
      const depth = (y + 14*radial + (axis < 0 ? 7 : 0) + 1.8*Math.sin(y*.24+axis)) / 15;
      const flank = depth - Math.floor(depth);
      const husk = 23 - 72*flank**3 - 19*radial + 7*Math.sin(11*radial+flank);
      const light = saturate((head-y)/9) * (.5*saturate(8*radial)*husk - 25);
      for (let c = 0; c < 3; c++) blade[p+c] = byte(blade[p+c] + light);
    }
  }
}

// Keep the dormant straw palette. Transfer each photographed feature
// relative to its own mean, feathering the join inside the blade.
async function detail(ribbons, id, pieces) {
  const rgb = await channel(id, "BaseColor", 4096);
  const mask = await channel(id, "Opacity", 4096);
  for (const [i, start, end, gain, bounds] of pieces) {
    const rows = end - start;
    const scan = await unroll(rgb, mask, bounds, rows);
    const mean = [0, 0, 0];
    for (let p = 0; p < scan.length; p++) mean[p%3] += scan[p] / (strip*rows);
    const blade = ribbons[i];
    for (let y = 0; y < rows; y++) {
      const blend = start ? saturate(y/30) : end < height ? saturate((rows-y)/12) : 1;
      for (let j = 0; j < 3*strip; j++) {
        const p = y*3*strip + j;
        const q = p + start*3*strip;
        blade[q] = byte(blade[q] + blend*gain*(scan[p] - mean[j%3]));
      }
    }
  }
}

export async function straw(source, megascans) {
  const dry = await (await source("grass_medium_02", "dry_diff", "Models")).raw().toBuffer();
  const mask = await (await source("grass_medium_02", "alpha", "Models")).extractChannel(0).raw().toBuffer();
  const ribbons = [];
  for (const [i, bounds] of blades.entries()) {
    const blade = await unroll(dry, mask, bounds);
    if (i === 5) spike(blade);
    else season(blade, i);
    ribbons.push(blade);
  }
  if (megascans) {
    // Bleached whole stalks, then two live sheaths and one spent seed head.
    await detail(ribbons, "dry_grass", [
      [1, 0, height, .95, [2856, 848, 3000, 1436]],
      [6, 0, height, .82, [2344, 1704, 2488, 2188]],
      [7, 0, height, .86, [980, 900, 1276, 1428]],
    ]);
    await detail(ribbons, "grass", [
      [2, 280, height, .62, [1484, 1828, 1600, 2872]],
      [4, 310, height, .64, [1492, 2980, 1560, 3936]],
      [5, 0, head, 1.22, [1188, 836, 1356, 1520]],
    ]);
  }
  const data = Buffer.alloc(width*height*3);
  for (const [i, blade] of ribbons.entries()) {
    for (let y = 0; y < height; y++) {
      const offset = y*strip*3;
      blade.copy(data, (y*width+i*strip)*3, offset, offset+strip*3);
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}
