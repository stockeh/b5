// From the repo root, run node scripts/flagstaff/materials.mjs --megascans
// for the licensed game bake or --cc0 for the Poly Haven version.
// See materials.md for source paths, licences and channel conventions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { straw } from "./grass.mjs";
import { checkSources, evergreenSprays, pineLitter, weather } from "./megascans.mjs";

const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve("next/package.json"))("sharp");
const checksums = require("./materials.sha256.json");
const cache = "build/flagstaff/materials";
const output = "public/flagstaff/materials";
const checkOnly = process.argv.includes("--check");
const requireScans = process.argv.includes("--megascans");
const cc0 = process.argv.includes("--cc0");
assert(!(cc0 && requireScans), "Choose one of --cc0 and --megascans");
const megascans = !checkOnly && !cc0 && checkSources(checksums, requireScans);
const assets = [
  // Web name, scan ID, base colour size, surface data size
  ["asphalt", "asphalt_01", 4096, 2048],
  ["gravel", "gravel_ground_01", 1024, 1024],
  ["ground", "grass_ground", 2048, 1024],
  ["rock", "tiger_rock", 2048, 1024],
  ["bark", "pine_bark", 1024, 1024],
  ["rust", "rust_coarse_01", 1024, 512],
  ["timber", "wood_planks_grey", 1024, 512],
];

async function source(id, map, type = "Textures") {
  const name = `${id}_${map}_4k.jpg`;
  const path = `${cache}/${name}`;
  const cached = existsSync(path);
  let data;
  if (cached) {
    data = readFileSync(path);
  } else {
    const url = `https://dl.polyhaven.org/file/ph-assets/${type}/jpg/4k/${id}/${name}`;
    const res = await fetch(url, { headers: { "User-Agent": "FlagstaffRoadAssetBuilder/1.0" } });
    if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
    data = Buffer.from(await res.arrayBuffer());
  }
  assert.equal(createHash("sha256").update(data).digest("hex"), checksums[name], name);
  if (!cached) writeFileSync(path, data);
  return sharp(data);
}

const srgbToLinear = Array.from({ length: 256 }, (_, b) => {
  const v = b / 255;
  return Math.round(255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
});

function texture(data, size) {
  return sharp(data, { raw: { width: size, height: size, channels: 3 } });
}

async function normals(id, size) {
  let sourceMap = await source(id, "nor_gl");
  // This older scan encodes a flat normal at (188,188,255). Convert before
  // averaging vectors. The other scans already encode it at (128,128,255).
  if (id === "gravel_ground_01") {
    const rgb = await sourceMap.raw().toBuffer();
    for (let i = 0; i < rgb.length; i++) rgb[i] = srgbToLinear[rgb[i]];
    sourceMap = texture(rgb, 4096);
  }
  const data = await sourceMap.resize({ width: size, fastShrinkOnLoad: false }).raw().toBuffer();
  for (let i = 0; i < data.length; i += 3) {
    const x = data[i] - 127.5;
    const y = data[i + 1] - 127.5;
    const z = data[i + 2] - 127.5;
    const scale = 127.5 / Math.sqrt(x * x + y * y + z * z);
    data[i] = Math.round(127.5 + scale * x);
    data[i + 1] = Math.round(127.5 + scale * y);
    data[i + 2] = Math.round(127.5 + scale * z);
  }
  const map = texture(data, size);
  if (id !== "grass_ground") return map;
  // A separate vegetation sampler would exceed WebGL's 16-sampler limit.
  // Store the brightness of the Walker meadow in the unused alpha channel.
  const grass = await (await source("withered_grass", "diff")).resize(size).raw().toBuffer();
  const ao = await (await source("withered_grass", "arm")).resize(size).extractChannel(0).raw().toBuffer();
  const alpha = Buffer.alloc(ao.length);
  for (let i = 0; i < ao.length; i++) {
    const luma = 0.3 * grass[3*i] + 0.59 * grass[3*i+1] + 0.11 * grass[3*i+2];
    alpha[i] = Math.max(32, Math.min(255, Math.round(luma * (0.65 + 0.35 * ao[i] / 255))));
  }
  return map.joinChannel(alpha, { raw: { width: size, height: size, channels: 1 } });
}

async function surface(id, size) {
  const arm = await (await source(id, "arm")).resize(size).raw().toBuffer();
  const height = await (await source(id, "disp")).resize(size).extractChannel(0).raw().toBuffer();
  const offset = 127.5 - height.reduce((a, b) => a + b, 0) / height.length;
  // Every scan is dielectric. Repurpose the otherwise unused metalness channel.
  for (let i = 0; i < height.length; i++) {
    arm[i * 3 + 2] = Math.round(Math.max(0, Math.min(255, height[i] + offset)));
  }
  return texture(arm, size);
}

// Remove the measured tilt of Snow 02 before generating the mip chain.
// Blue combines the broad drifts and their fine, rougher crevices.
async function snowDetail(size) {
  const normal = await (await source("snow_02", "nor_gl"))
    .resize({ width: size, fastShrinkOnLoad: false }).raw().toBuffer();
  const arm = await (await source("snow_02", "arm")).resize(size).raw().toBuffer();
  const height = await (await source("snow_02", "disp")).resize(size).extractChannel(0).raw().toBuffer();
  const mean = { nx: 146.86, ny: 147.12, height: 142.57, ao: 140.14, roughness: 204.38 };
  const byte = v => Math.max(0, Math.min(255, Math.round(v)));
  for (let i = 0; i < height.length; i++) {
    const j = i * 3;
    normal[j] = byte(127.5 + normal[j] - mean.nx);
    normal[j+1] = byte(127.5 + normal[j+1] - mean.ny);
    normal[j+2] = byte(127.5 + .7*(height[i]-mean.height) + 1.8*(arm[j]-mean.ao) - (arm[j+1]-mean.roughness));
  }
  return texture(normal, size);
}

// Lift eight small drifts from an actual two-metre forest floor scan.
// The depth and crevices determine where individual leaves break away
// from the edges. Keep the centre opaque even between overlapping leaves.
async function litter() {
  const patches = [
    [1730, 2780], [2160, 1610], [2380, 2850], [1235, 765],
    [3250, 2240], [1385, 3460], [685, 2430], [3465, 820],
  ];
  async function atlas(map) {
    const pixels = await (await source("winter_leaves", map)).raw().toBuffer();
    const rgb = Buffer.alloc(4 * 640 * 2 * 640 * 3);
    patches.forEach(([cx, cy], i) => {
      for (let row = 0; row < 640; row++) {
        const start = ((cy + row - 320) * 4096 + cx - 320) * 3;
        const offset = ((row + (i >> 2) * 640) * 4 + (i % 4)) * 640 * 3;
        pixels.copy(rgb, offset, start, start + 640 * 3);
      }
    });
    return sharp(rgb, { raw: { width: 2560, height: 1280, channels: 3 } });
  }
  const albedo = await (await atlas("diff")).resize(1024).raw().toBuffer();
  const ao = await (await atlas("arm")).resize(1024).extractChannel(0).raw().toBuffer();
  const depth = await (await atlas("disp")).resize(1024).extractChannel(0).raw().toBuffer();
  const rgba = Buffer.alloc(depth.length * 4);
  for (let i = 0; i < depth.length; i++) {
    const x = ((i % 256) - 127.5) / 125;
    const y = ((i >> 10) % 256 - 127.5) / 125;
    const shade = 0.63 + 0.37 * ao[i] / 255;
    const height = depth[i] * 1.55 + ao[i] * 0.42;
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = albedo[i * 3 + c] * shade;
    rgba[i * 4 + 3] = Math.min(255, Math.max(0, height + 22 - 355 * (x * x + y * y)));
  }
  const pixels = await (await atlas("nor_gl")).resize(1024).raw().toBuffer();
  if (megascans) await pineLitter(rgba, pixels);
  await evergreenSprays(rgba, pixels, megascans);
  const normal = sharp(pixels, { raw: { width: 1024, height: 512, channels: 3 } });
  await sharp(rgba, { raw: { width: 1024, height: 512, channels: 4 } })
    .webp({ quality: 85, alphaQuality: 76 }).toFile(`${output}/litter-color.webp`);
  await normal.resize(512).webp({ quality: 89 }).toFile(`${output}/litter-normal.webp`);
}

async function verify(path, width, height = width) {
  const image = sharp(path);
  const info = await image.metadata();
  assert.deepEqual([info.format, info.width, info.height], ["webp", width, height], path);
  const [r, g, b, alpha] = await image.resize(1, 1, { fit: "fill" }).raw().toBuffer();
  if (path.endsWith("snow-detail.webp")) {
    const { channels } = await sharp(path).stats();
    assert([r, g, b].every(mean => Math.abs(mean - 128) < 5), `Biased snow channels in ${path}`);
    assert(channels.every(c => c.stdev > 8 && c.stdev < 40), `Invalid snow relief in ${path}`);
  } else if (path.endsWith("-normal.webp")) {
    assert(Math.abs(r - 128) < 5 && Math.abs(g - 128) < 5 && b > 220, `Biased normals in ${path}`);
    if (path.endsWith("ground-normal.webp")) {
      assert(alpha > 90 && alpha < 195, `Missing meadow texture in ${path}`);
    }
  } else if (path.endsWith("-arm.webp")) {
    assert(r > 128 && g > 128 && Math.abs(b - 128) < 4, `Invalid surface channels in ${path}`);
    if (path.endsWith("gravel-arm.webp") && (info.hasAlpha || megascans || requireScans)) {
      assert(info.hasAlpha && alpha > 245, "Missing or overfilled road damage mask");
      const damage = await sharp(path).extractChannel(3).raw().toBuffer();
      for (const x of [0, width/2]) {
        let count = 0;
        for (let y = 0; y < height; y++) {
          for (let i = 0; i < width/2; i++) {
            const value = damage[y*width+x+i];
            if (value < 205) count++;
            if (i < 6 || i >= width/2-6 || y < height/4 || y >= height*3/4)
              assert(value > 250, "Fracture crossed its atlas boundary");
          }
        }
        assert(count > 800, "Missing pavement fracture");
      }
    }
  } else if (path.endsWith("litter-color.webp")) {
    assert(alpha > 20 && alpha < 140, `Invalid leaf mask in ${path}`);
    // The evergreen geometry selects individual sprays from the lower
    // row. Check each mask separately, including the slender bare fork.
    const mask = await sharp(path).extractChannel(3).raw().toBuffer();
    for (const [left, top, rows] of [
      [256, 256, 256], [384, 256, 256], [768, 256, 128],
      [896, 256, 128], [768, 384, 128], [896, 384, 128],
    ]) {
      let covered = 0;
      for (let y = 0; y < rows; y++) for (let x = 0; x < 128; x++) {
        const value = mask[(top+y)*width + left+x];
        if (value > 127) covered++;
        if (x === 0 || x === 127 || y === 0 || y === rows-1)
          assert(value < 16, "Evergreen mask crossed its atlas boundary");
      }
      assert(covered > 120 && covered < 80*rows, "Invalid evergreen spray coverage");
    }
  } else {
    assert(r + g + b > 0, `Empty albedo in ${path}`);
  }
}

async function prepare(base, id, colorSize, size) {
  if (!checkOnly) {
    const color = (await source(id, "diff")).resize(colorSize);
    // Carry one shoulder colour across the road ribbon, junctions and terrain.
    // The scan's beige cast is more yellow than the gravel in the drive.
    if (id === "gravel_ground_01") color.linear([1.03, 0.94, 1.03], [-13, -11, -10]);
    const normal = await normals(id, size), arm = await surface(id, size);
    const maps = megascans ? await weather(id, color, normal, arm, colorSize, size) : { color, normal, arm };
    await maps.color.webp({ quality: 82 }).toFile(`${base}-color.webp`);
    await maps.normal.webp({ quality: 89, alphaQuality: 58 }).toFile(`${base}-normal.webp`);
    await maps.arm.webp({ quality: 89, alphaQuality: 85 }).toFile(`${base}-arm.webp`);
  }
  await verify(`${base}-color.webp`, colorSize);
  await verify(`${base}-normal.webp`, size);
  await verify(`${base}-arm.webp`, size);
}

if (!checkOnly) {
  mkdirSync(cache, { recursive: true });
  mkdirSync(`${output}/mobile`, { recursive: true });
  await (await straw(source, megascans)).webp({ quality: 91 }).toFile(`${output}/straw-color.webp`);
  await litter();
}
await verify(`${output}/straw-color.webp`, 256, 512);
await verify(`${output}/litter-color.webp`, 1024, 512);
await verify(`${output}/litter-normal.webp`, 512, 256);
for (const [dir, size] of [[output, 1024], [`${output}/mobile`, 512]]) {
  const path = `${dir}/snow-detail.webp`;
  if (!checkOnly) await (await snowDetail(size)).webp({ quality: 83 }).toFile(path);
  await verify(path, size);
}
for (const [name, id, colorSize, size] of assets) {
  await prepare(`${output}/${name}`, id, colorSize, size);
  if (colorSize > 1024) {
    await prepare(`${output}/mobile/${name}`, id, colorSize / 2, size / 2);
  }
  console.log(`Verified ${name} from ${id}.`);
}
