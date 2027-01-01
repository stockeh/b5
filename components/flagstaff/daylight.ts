import * as THREE from "three";
import { daylightBasis, daylightLadder, daylightRows, daylightScale, daylightWeights } from "./daylight-table";

// Low-sun light derived from one spectral atmosphere model
// (scripts/flagstaff/daylight_bake.py) and calibrated against the
// reference drive. The sun's colour and strength, the sky fill and the
// dome all come from the same table, so their ratios follow the physics.
// A few fitted constants map them onto the scene's exposure.

const { smoothstep, lerp, clamp, radToDeg } = THREE.MathUtils;
const luma = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;
const side = 16, cells = side * side;

export const elevationOf = (sunY: number) => radToDeg(Math.asin(clamp(sunY, -1, 1)));

// Smooth interpolation through (x, y) knots.
export function knots(table: readonly (readonly [number, number])[], x: number) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i];
    if (x < x1) {
      const [x0, y0] = table[i - 1];
      return lerp(y0, y1, smoothstep(x, x0, x1));
    }
  }
  return table[table.length - 1][1];
}

// Calibration started from a fit to pooled luminance quantiles and colour
// bands of the matched reference frames (sun 1.4-5 degrees), was tuned by
// eye, and eases into the accepted midday look, which has no footage.
export const calibration = {
  // Displayed mean sky radiance over the band a driver sees.
  sky: [[-6, .04], [-4, .07], [-2, .1], [0, .17], [1.5, .5], [3, .85], [6, .85], [11, .62], [18, .45]] as [number, number][],
  // Evening has no footage. Its levels follow the earlier dusk palette.
  evening: [[-6, .025], [-4, .04], [-2, .065], [0, .1], [2, .13], [5, .19], [9, .29], [18, .4]] as [number, number][],
  // Vertical and azimuthal range kept from the raw model.
  range: .5,
  around: .6,
  chroma: 1.1,
  // Morning exposure. The reference camera opens up near sunrise.
  exposure: [[-1.5, 1], [0, 1.3], [1.5, 1.75], [3, 1.9], [5, 1.8], [8, 1.3], [12, 1.08], [16, 1]] as [number, number][],
  // Scene-referred beam luminance per unit of model transmittance.
  beam: 22,
  beamCap: 4.2,
  beamChroma: 1.25,
  // Warmth of the fill near sunrise, from the fitted white balance.
  warmth: [[-1, 0], [1, .16], [2.5, .18], [3.5, .12], [4.5, .04], [12, .03], [16, 0]] as [number, number][],
  fill: 1.2,
  keep: .4, saturation: .12, contrast: .03,
};

export function daylightSlice(degrees: number) {
  const n = daylightLadder.length;
  if (degrees <= daylightLadder[0]) return 0;
  for (let i = 1; i < n; i++) {
    const a = daylightLadder[i - 1], b = daylightLadder[i];
    if (degrees < b) return i - 1 + (degrees - a) / (b - a);
  }
  return n - 1;
}

function row(degrees: number, i: number) {
  const s = daylightSlice(degrees), k = Math.min(Math.floor(s), daylightLadder.length - 2);
  return lerp(daylightRows[k][i], daylightRows[k + 1][i], s - k);
}

let decoded: Float32Array[] | undefined;
function domes() {
  if (decoded) return decoded;
  const text = atob(daylightBasis);
  const size = cells * 3;
  const basis = daylightScale.map((scale, k) => Float32Array.from({ length: size }, (_, i) => {
    const v = text.charCodeAt(k * size + i);
    return ((v > 127 ? v - 256 : v) / 127) * scale;
  }));
  return decoded = daylightWeights.map(w => Float32Array.from({ length: size }, (_, i) => {
    let v = basis[0][i];
    for (let k = 0; k < w.length; k++) v += w[k] * basis[k + 1][i];
    return 2 ** v;
  }));
}

// Share of the fitted low-sun model against the midday table.
export const lowSunShare = (degrees: number) => 1 - smoothstep(degrees, 7, 18);

// One calibrated dome in displayed (post-exposure) radiance.
export function calibratedDome(degrees: number, evening = false) {
  const all = domes();
  const s = daylightSlice(degrees), k = Math.min(Math.floor(s), all.length - 2), f = s - k;
  // Twilight and evening keep more of the natural gradient, including
  // the Earth's shadow and the Belt of Venus opposite the sun.
  const dusk = evening ? 1 : 1 - smoothstep(degrees, -.5, 2.5);
  const range = lerp(calibration.range, .8, dusk), around = lerp(calibration.around, 1, dusk);
  const chroma = lerp(calibration.chroma, 1.15, dusk);
  const glow = dusk * (1 - smoothstep(degrees, 4, 16));
  const out = new Float32Array(cells * 3);
  const level = knots(evening ? calibration.evening : calibration.sky, degrees);
  let total = 0, weight = 0;
  for (let j = 0; j < side; j++) {
    const up = (j / (side - 1)) ** 2 * 90;
    let mean = 0;
    for (let i = 0; i < side; i++) {
      const c = 3 * (j * side + i);
      for (let ch = 0; ch < 3; ch++) out[c + ch] = lerp(all[k][c + ch], all[k + 1][c + ch], f);
      mean += luma(out[c], out[c + 1], out[c + 2]) / side;
    }
    const lifted = mean ** range;
    for (let i = 0; i < side; i++) {
      const c = 3 * (j * side + i);
      let r = out[c], g = out[c + 1], b = out[c + 2];
      const y = Math.max(1e-6, luma(r, g, b));
      const target = lifted * (y / mean) ** around * level;
      // Long grazing paths leave a yellow-green cast that real haze and
      // the camera's white balance remove. Pull that excess out.
      const excess = Math.max(0, g - Math.max(r, b));
      const yellow = Math.max(0, Math.min(r, g) - b) * (1 - smoothstep(up, 2, 12));
      // Toward the sun at dusk the warmth is the sunset itself.
      const away = smoothstep(i / (side - 1), .25, .6);
      const clean = lerp(1, away, dusk);
      g -= .9 * excess + .25 * yellow * clean + .3 * yellow * (1 - clean);
      b += .5 * excess + .6 * yellow * clean;
      // Warm twilight arch toward the sun, standing in for aerosol the
      // clear-air model understates.
      const az = (i / (side - 1)) ** 1.5 * Math.PI;
      const arch = glow * Math.exp(-up / 11) * (.5 + .5 * Math.cos(az)) ** 3;
      const heat = arch * (evening ? 1.4 * (1 - .6 * smoothstep(degrees, 1, 6)) : .6);
      r *= 1 + .9 * heat; g *= 1 - .12 * heat; b *= 1 - .3 * heat;
      // Violet above the arch.
      const violet = glow * Math.exp(-(((up - 18) / 14) ** 2)) * (.5 + .5 * Math.cos(az));
      r *= 1 + .35 * violet; g *= 1 - .08 * violet;
      // Evening air is hazier and warmer than the clear morning.
      if (evening) { r *= 1 + .3 * glow; g *= 1 - .1 * glow; b *= 1 - .05 * glow; }
      const y2 = Math.max(1e-6, luma(r, g, b));
      r = Math.max(0, y2 + (r - y2) * chroma);
      g = Math.max(0, y2 + (g - y2) * chroma);
      b = Math.max(0, y2 + (b - y2) * chroma);
      const w = Math.exp(-(((up / 57.3 - .3) / .3) ** 2)) + .05;
      total += w * target; weight += w;
      const gain = target / y2;
      out[c] = r * gain; out[c + 1] = g * gain; out[c + 2] = b * gain;
    }
  }
  const norm = level * weight / total;
  for (let i = 0; i < out.length; i++) out[i] *= norm;
  return out;
}

export const morningExposure = (sun: THREE.Vector3) =>
  sun.x > 0 ? knots(calibration.exposure, elevationOf(sun.y)) : 1;

// Direct beam: rgb normalized to a peak of 1, and its intensity.
export function fittedBeam(degrees: number, color: THREE.Color) {
  const r = row(degrees, 0), g = row(degrees, 1), b = row(degrees, 2);
  const peak = Math.max(r, 1e-6);
  const e = calibration.beamChroma;
  // Keep a trace of blue so the reddest light stays inside a film gamut.
  color.setRGB(1, (g / peak) ** e, Math.max(.12, (b / peak) ** e + .04));
  const strength = calibration.beam * luma(r, g, b);
  // Soft saturation where the midday rig takes over.
  const cap = calibration.beamCap;
  const held = cap * (1 - Math.exp(-strength / cap * 1.25));
  return held / luma(color.r, color.g, color.b) * smoothstep(degrees, .8, 2.3);
}

// Sky fill chromaticity from the model's irradiance, partially adapted
// toward white as eyes and cameras do, normalized to a peak of 1.
export function fittedFill(degrees: number, color: THREE.Color) {
  const r = row(degrees, 3), g = row(degrees, 4), b = row(degrees, 5);
  const adapt = .45;
  const cr = (r / b) ** adapt, cg = (g / b) ** adapt, cb = 1;
  const peak = Math.max(cr, cg, cb);
  return color.setRGB(cr / peak, cg / peak, cb / peak);
}

// White balance of the ground, normalized to unit luminance.
export function fittedBalance(degrees: number, amount: number, out: THREE.Vector3) {
  const warm = knots(calibration.warmth, degrees) * amount;
  const r = Math.exp(warm), b = Math.exp(-1.2 * warm);
  return out.set(r, 1, b).divideScalar(luma(r, 1, b));
}

// Mean displayed radiance of the dome at this elevation.
export function domeLevel(degrees: number, evening: boolean) {
  const low = knots(evening ? calibration.evening : calibration.sky, degrees) * smoothstep(degrees, -10, -5);
  return lerp(.4 * (.85 + .15 * smoothstep(Math.sin(degrees / 57.3), .04, .51)), low, lowSunShare(degrees));
}

// Relative sky irradiance, 1 at 30 degrees.
export function fittedSkyLevel(degrees: number) {
  const at = (d: number) => luma(row(d, 3), row(d, 4), row(d, 5));
  return at(degrees) / at(30);
}
