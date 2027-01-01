// The environment probe and Blender use https://polyhaven.com/a/kloppenheim_05_puresky.
// Clouds from Greg Zaal and Jarod Guest (CC0)
// https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky and https://polyhaven.com/a/rocky_ridge_puresky
// curl -fsSL https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/kloofendal_48d_partly_cloudy_puresky_4k.hdr -o build/flagstaff/clouds.hdr
// curl -fsSL https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/rocky_ridge_puresky_4k.hdr -o build/flagstaff/cirrus.hdr
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { FloatType, MathUtils } from "three";

const sharp = createRequire(import.meta.resolve("next"))("sharp");
const hdr = new HDRLoader().setDataType(FloatType);
const { width, height, data } = hdr.parse(readFileSync("build/flagstaff/sky.hdr").buffer);
const rgb = Buffer.alloc(width * height * 3);
// Clip the solar disc to keep the directional light out of the probe.
for (let i = 0; i < width * height; i++) {
  for (let c = 0; c < 3; c++)
    rgb[i * 3 + c] = Math.min(255, Math.round(Math.sqrt(data[i * 4 + c]) * 144));
}
await sharp(rgb, { raw: { width, height, channels: 3 } })
  .resize(768, 384).webp({ quality: 91 }).toFile("public/flagstaff/probe.webp");

// Isolate high, wispy filaments from the Rocky Ridge sunrise by removing
// the broad gradient. Store them in the third channel of the same texture.
const clouds = hdr.parse(readFileSync("build/flagstaff/clouds.hdr").buffer);
const cirrus = hdr.parse(readFileSync("build/flagstaff/cirrus.hdr").buffer);
const w = clouds.width, h = clouds.height / 2;
if (w !== cirrus.width || 2 * h !== cirrus.height) throw new Error("Sky resolutions differ");

// Break up long straight edges in the photographed banks before extracting
// coverage and radiance. Cylindrical noise and periodic bilinear lookups keep
// both fields continuous as the sky turns through the longitude seam.
const turbulence = new ImprovedNoise();
const radius = w / (2 * Math.PI);
const east = Float64Array.from({ length: w }, (_, x) => radius * Math.cos(x / radius));
const north = Float64Array.from({ length: w }, (_, x) => radius * Math.sin(x / radius));
function gust(x, y, scale, layer) {
  return turbulence.noise(east[x] / scale, north[x] / scale, y / scale + layer);
}
function sample(image, x, y, channel) {
  const u = (Math.floor(x) + w) % w, v = Math.floor(y);
  const a = (v * w + u) * 4 + channel, b = (v * w + (u + 1) % w) * 4 + channel;
  const t = x - Math.floor(x);
  return MathUtils.lerp(MathUtils.lerp(image[a], image[b], t),
    MathUtils.lerp(image[a + 4 * w], image[b + 4 * w], t), y - v);
}

// Feather the clipped sides of two banks in the Kloofendal panorama.
// These ellipse centres and radii refer to texels in the 4K source.
function bankMask(u, v) {
  const x = u * 4096 / w, y = v * 1024 / h;
  if (y < 830 || y > 970) return 1;
  function feather(cx, cy, rx, ry) {
    return MathUtils.smoothstep(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2, .04, 1);
  }
  return feather(1053, 925, 58, 41) * feather(1139, 918, 80, 52) * feather(1203, 878, 45, 44)
    * feather(3849, 909, 29, 25) * feather(4012, 909, 34, 30);
}
function lowerBank(y) {
  return MathUtils.smoothstep(y, 610, 812) * (1 - MathUtils.smoothstep(y, 925, 998));
}

const veil = Buffer.alloc(w * h);
for (let y = 0; y < h; ++y) {
  const shear = MathUtils.smoothstep(y, 430, 760);
  for (let x = 0; x < w; ++x) {
    const drift = 8 * gust(x, y, 68, 88) + 2 * gust(x, y, 16, 9);
    const r = sample(cirrus.data, x, Math.min(h - 1, y + shear * drift), 0);
    veil[y * w + x] = Math.round(255 * r / (.65 + r));
  }
}
// Longitude wraps. Include over three standard deviations from the other
// side in each blur so the cloud light stays continuous as the veil drifts.
const pad = 192, stride = w + 2 * pad;
async function panorama(channel) {
  const wrapped = await sharp(channel, { raw: { width: w, height: h, channels: 1 } })
    .extend({ left: pad, right: pad, top: 0, bottom: 0, extendWith: "repeat" })
    .greyscale().raw().toBuffer();
  return sharp(wrapped, { raw: { width: stride, height: h, channels: 1 } }).greyscale();
}
const bank = await panorama(veil);
const fine = await bank.clone().blur(.9).raw().toBuffer();
const wisps = await bank.clone().blur(7).raw().toBuffer();
const broad = await bank.blur(58).raw().toBuffer();

// The ratio of red to blue separates neutral water droplets from clear
// sky even on the shady underside of a cloud. Compensate for the loss of
// blue near the horizon and remove the photographed sun's hot spot.
const density = Buffer.alloc(w * h);
const value = Buffer.alloc(w * h);
const pixels = Buffer.alloc(w * h * 3);
for (let y = 0; y < h; ++y) {
  const angle = (1 - (y + .5) / h) * Math.PI / 2;
  const up = Math.sin(angle);
  const across = 360 * Math.cos(angle);
  const above = angle * 180 / Math.PI - 48;
  const taper = MathUtils.smoothstep(up, .14, .27);
  const clear = .34 + .063 * up * up + .55 * Math.exp(-9 * up);
  const shear = lowerBank(y);
  for (let x = 0; x < w; ++x) {
    const i = y * w + x;
    const u = x + shear * (14 * gust(x, y, 38, 0) + 6 * gust(x, y, 13, 25) + 1.7 * gust(x, y, 5, 56));
    const v = y + shear * (9 * gust(x, y, 44, 11) + 4 * gust(x, y, 16, 63) + 1.6 * gust(x, y, 5, 38));
    const r = sample(clouds.data, u, v, 0), b = sample(clouds.data, u, v, 2);
    const longitude = Math.abs(x / w - .595);
    const distance = Math.hypot(Math.min(longitude, 1 - longitude) * across, above);
    const glare = 1 - MathUtils.smoothstep(distance, 2, 11);
    const cover = MathUtils.smoothstep(r / b - clear - .17 * glare, .006, .42);
    const intensity = MathUtils.lerp(r / (1 + 1.9 * Math.exp(-distance / 21)), .5, glare);
    const j = y * stride + pad + x;
    // Roll off bright fibres smoothly so the streaks retain internal detail.
    const excess = Math.max(0, fine[j] - broad[j] + .45 * (fine[j] - wisps[j]));
    const filament = 1 - Math.exp(-excess / 19);
    density[i] = Math.round(cover * bankMask(u, v) * 255);
    value[i] = Math.round(255 * intensity / (.58 + intensity));
    pixels[3 * i + 2] = Math.round(255 * filament * taper);
  }
}

// Estimate sky exposure at the scale of a cumulus tower. A sheltered
// underside has more water above it than below, even when the wind turns
// it away from the sun. Keep the finer structure of the HDR in that shade.
const footprint = await panorama(density);
const scattering = await panorama(value);
const body = await footprint.blur(16).raw().toBuffer();
const average = await scattering.blur(6).raw().toBuffer();
for (let y = 0; y < h; ++y) {
  const above = Math.max(0, y - 22) * stride + pad;
  const below = Math.min(h - 1, y + 22) * stride + pad;
  const low = lowerBank(y);
  for (let x = 0; x < w; ++x) {
    const i = y * w + x;
    const j = y * stride + pad + x;
    const overhead = body[above + x] / 255;
    const exposure = .28 * (body[below + x] / 255 - overhead) - .34 * body[j] / 255 * overhead;
    const tone = value[i] / 255;
    const detail = tone - average[j] / 255;
    // Let the thin outskirts disperse and soften the dark horizontal
    // bands under dense towers while retaining the sunlit detail above.
    const lift = density[i] / 255 * ((tone - .26) * exposure + (.42 - .93 * low * overhead) * detail);
    const fade = 1 - .9 * low * (1 - MathUtils.smoothstep(body[j], 22, 185));
    density[i] = Math.round(density[i] * fade);
    pixels[3 * i] = density[i];
    // WebP luma weights red about half as much as green. Subtract the
    // coverage contribution so luma retains the HDR detail and less of
    // the silhouette bleeds into blue. See cloudBank in clouds.ts.
    const packed = 255 * (tone + lift + .4) - .5 * density[i];
    pixels[3 * i + 1] = Math.round(MathUtils.clamp(packed, 0, 255));
  }
  // Feather the last eight samples of the high veil across the seam.
  // WebP encodes these edges independently despite their shared longitude.
  for (let x = 0; x < 8; x++) {
    const left = 3 * (y * w + x) + 2, right = 3 * (y * w + w - 1 - x) + 2;
    const amount = .5 * (1 - MathUtils.smoothstep(x, 0, 8));
    const correction = Math.round((pixels[right] - pixels[left]) * amount);
    pixels[left] += correction;
    pixels[right] -= correction;
  }
}
const encoded = await sharp(pixels, { raw: { width: w, height: h, channels: 3 } })
  .webp({ quality: 88, effort: 5 }).toBuffer();

// An outline copied into the cirrus becomes visible as the layers drift
// apart. Check the decoded blue at sharp cumulus edges before shipping it.
const decoded = await sharp(encoded).raw().toBuffer();
let edges = 0, ghosts = 0;
for (let y = 0; y < h - 1; ++y) {
  for (let x = 0; x < w - 1; ++x) {
    const i = y * w + x;
    const across = Math.abs(density[i] - density[i + 1]);
    const down = Math.abs(density[i] - density[i + w]);
    if (Math.max(across, down) < 90) continue;
    edges++;
    if (Math.abs(decoded[3 * i + 2] - pixels[3 * i + 2]) > 25) ghosts++;
  }
}
if (!edges || ghosts > .02 * edges) throw new Error(`Cirrus bleed at ${ghosts} of ${edges} bank edges`);
writeFileSync("public/flagstaff/sky.webp", encoded);
