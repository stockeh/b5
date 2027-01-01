// Bake both quarter-metre swatches into one linear texture. No raw Fab files
// are copied to the public tree. See README.md for the two licensed archives.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const sharp = createRequire(import.meta.resolve("next"))("sharp");
const directory = process.argv[2] ?? fileURLToPath(new URL("../../../build/flagstaff/megascans", import.meta.url));
const output = new URL("../public/b5/upholstery.webp", import.meta.url);
const size = 1024;

function swatch(name, digest) {
  const path = resolve(directory, name + "_4k.zip");
  assert.equal(hash("sha256", readFileSync(path)), digest, name);
  return async (channel) => {
    const bytes = execFileSync("unzip", ["-p", path, "*_" + channel + ".jpg"], { maxBuffer: 32 << 20 });
    return sharp(bytes).resize({ width: size, fastShrinkOnLoad: false })
      .extractChannel(0).raw().toBuffer();
  };
}
const leather = swatch("fabric_generic_leather_top_grain_smooth_black_xjekdep",
  "81048c6cd93b48ecfb95fbfc70a962c47a33daf958c4b3b4c226bd24ab82a572");
const carpet = swatch("plush_carpet_umonbbqdy",
  "1844a98dd962c1be00a575a9ea381b9fb669e6425ac3678dcfbe6a079d7c4a24");
const hide = await leather("Displacement");
const pores = await leather("AO");
const grain = await leather("Bump");
const tuft = await carpet("Displacement");
const knots = await carpet("AO");
const fuzz = await carpet("Fuzz");

// The codec preserves luminance at twice the linear resolution of chroma.
// Give the fine pores the full resolution, using R-Y and B-Y for broader
// creases and tufts. Remove the source dye and centre each field on zero.
const byte = v => Math.round(Math.min(255, Math.max(0, v)));
const rgb = Buffer.alloc(size*size*3);
for (let i = 0; i < size*size; ++i) {
  const y = 127.5 + .58*(hide[i]-170.64) + .87*(pores[i]-216.18) + .52*(grain[i]-127.5);
  const crease = 1.38*(hide[i]-170.64) - .66*(pores[i]-216.18);
  const pile = .47*(tuft[i]-152.02) + .31*(knots[i]-141.23) + .78*(fuzz[i]-116.68);
  rgb[3*i] = byte(y + crease);
  rgb[3*i+1] = byte(y - (.299*crease + .114*pile)/.587);
  rgb[3*i+2] = byte(y + pile);
}
const packed = await sharp(rgb, { raw: { width: size, height: size, channels: 3 } })
  .webp({ quality: 78, effort: 6 }).toBuffer();
writeFileSync(output, packed);
console.log("Saved", output.pathname, packed.length, "bytes");
