import * as THREE from "three";
import {
  atmosphereBeam, atmosphereBeams, atmosphereDomes, atmosphereGrid, atmosphereLadder, atmosphereMedium, atmospherePhase,
  atmosphereProfile, atmosphereProfiles, atmosphereRows,
} from "./atmosphere-table";

// Sky, sunlight and adaptation from one spectral atmosphere, baked by
// scripts/flagstaff/atmosphere_bake.py. Every colour here comes out of
// that transport. What remains is the observer: how far eyes or a camera
// open up as the light falls, how much of the range they hold, and how
// far they adapt to the colour of the illuminant.

const { smoothstep, lerp, clamp } = THREE.MathUtils;
const luma = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;
const { columns: W, rows: H, low: LOW, spread: SPREAD } = atmosphereGrid;
const cells = W * H;
const count = atmosphereLadder.length;
const rad = Math.PI / 180;

export const sunElevation = (sunY: number) => Math.asin(clamp(sunY, -1, 1)) / rad;

// Share of this model against the accepted midday look.
export const atmosphereShare = (degrees: number) => 1 - smoothstep(degrees, 10, 22);

export const observer = {
  // Displayed mean sky radiance at 20 degrees and the fraction of the
  // physical falloff that survives adaptation, and the rise toward midday.
  sky: .28, skyAdapt: .42, high: 1.4,
  // Range held inside one view, vertically and around the compass, and
  // chroma. The dusk values apply once the sun is down. `meter` sets how
  // the level is metered: 1 is an arithmetic mean, 0 a geometric one.
  range: .85, dusk: 1, around: .65, duskAround: .8, chroma: 1.5, duskChroma: 1.3, meter: .5,
  // How far the twilight arch gathers around the sun's bearing, and how
  // far its flanks take on the blue of the sky overhead.
  focus: .7, flank: .5,
  // Opposite the sun in twilight an observer adapts to that dimmer sky:
  // extra exposure, depth of the Earth's shadow and strength of the belt.
  antiLift: .9, antiShade: .45, antiRose: .6,
  // Warmth and breadth of the low sky around an evening sun.
  warm: .55, halo: .6,
  // The reference drive was filmed by a camera that opens up at sunrise.
  morning: 5.2, morningRange: .62, morningAround: .4, morningChroma: 1.2, morningKnee: 1,
  // Direct beam and sky fill on the land, in displayed units.
  beam: 7.5, beamAdapt: .55, morningBeam: .75,
  // Golden hour: exponent on transmittance (a longer path for low sun),
  // scale on fill and warmth left in the white balance.
  beamPath: 1.3, eveningFill: .93, eveningWarm: .06,
  fill: 1.1, fillAdapt: .6, morningFill: 2.2,
  // Adaptation of the eye to the light on the land, how much of that
  // adapting light is skylight, and how far fill leans to the upper sky.
  landWhite: .75, landSky: .85, overhead: .6,
  exposure: 1.35, morningExposure: 1.9,
  // Gains on the aureole and the disc, and the share of haze left after dark.
  glow: 1.3, disc: 1, haze: .5,
  // How far haze takes the colour of the upper sky, its level by day and
  // how much of the older haze is cleared.
  cool: .4, hazeDay: .85, clear: .6,
  // Display response: hue retention, added saturation and contrast.
  keep: .75, morningKeep: .6, saturation: .08, contrast: .04,
  // Light handed to the photographed cloud layers.
  cloud: 1.3, cloudHue: .15, cloudShare: .5,
};

function slice(degrees: number) {
  if (degrees <= atmosphereLadder[0]) return 0;
  for (let i = 1; i < count; i++) {
    const a = atmosphereLadder[i - 1], b = atmosphereLadder[i];
    if (degrees < b) return i - 1 + (degrees - a) / (b - a);
  }
  return count - 1;
}
function at(degrees: number) {
  const s = slice(degrees), k = Math.min(Math.floor(s), count - 2);
  return [k, s - k] as const;
}
// Twilight falls off exponentially, so interpolate in log space.
const geometric = (a: number, b: number, f: number) =>
  a > 1e-12 && b > 1e-12 ? a * (b / a) ** f : lerp(a, b, f);
function row(degrees: number, i: number) {
  const [k, f] = at(degrees);
  return geometric(atmosphereRows[k][i], atmosphereRows[k + 1][i], f);
}

/** Direct solar irradiance at 2 km, relative to sunlight above the atmosphere. */
export function solarBeam(degrees: number, out = new THREE.Vector3()) {
  return out.set(row(degrees, 0), row(degrees, 1), row(degrees, 2));
}
/** Sky irradiance on open ground, in the same units as solarBeam. */
export function skyIrradiance(degrees: number, out = new THREE.Vector3()) {
  return out.set(row(degrees, 3), row(degrees, 4), row(degrees, 5));
}
const meanSky = (degrees: number) => row(degrees, 6);
const lum = (v: THREE.Vector3) => luma(v.x, v.y, v.z);

let decoded: { domes: Float32Array; profiles: Float32Array; beams: Float32Array } | undefined;
function tables() {
  if (decoded) return decoded;
  const text = atob(atmosphereDomes);
  const domes = new Float32Array(count * cells * 4);
  const decode = atmosphereGrid.ranges.map(([lo, hi]) => Float32Array.from({ length: 256 }, (_, i) => 2 ** (lo + (hi - lo) * i / 255)));
  let n = 0;
  for (let s = 0; s < count; s++) for (let ch = 0; ch < 4; ch++) for (let j = 0; j < H; j++) {
    let v = 0;
    for (let i = 0; i < W; i++) {
      v = (v + text.charCodeAt(n++)) & 255;
      domes[4 * (s * cells + j * W + i) + ch] = ch === 3 && v === 0 ? 0 : decode[ch][v];
    }
  }
  for (let p = 0; p < domes.length; p += 4) {
    const y = domes[p], r = y * domes[p + 1], b = y * domes[p + 2];
    domes[p] = r; domes[p + 1] = Math.max(0, (y - .2126 * r - .0722 * b) / .7152); domes[p + 2] = b;
  }
  const raw = atob(atmosphereProfiles);
  const profiles = Float32Array.from({ length: raw.length }, (_, i) => {
    const v = raw.charCodeAt(i);
    return v === 0 ? 0 : 2 ** (atmosphereProfile.floor + atmosphereProfile.span * v / 255);
  });
  const fine = atob(atmosphereBeams);
  const beams = Float32Array.from({ length: fine.length / 2 }, (_, i) => {
    const v = fine.charCodeAt(2 * i) | fine.charCodeAt(2 * i + 1) << 8;
    return v === 0 ? 0 : 2 ** (2 + (v - 65535) / atmosphereBeam.step);
  });
  return decoded = { domes, profiles, beams };
}

function profile(degrees: number, which: number, altitude: number, out: THREE.Vector3) {
  const { profiles } = tables();
  const [k, f] = at(degrees);
  const x = Math.sqrt(clamp((altitude - atmosphereGrid.ground) / atmosphereProfile.top, 0, 1)) * (W - 1);
  const i = Math.min(Math.floor(x), W - 2), g = x - i;
  const read = (s: number, ch: number) => {
    const p = 3 * ((2 * s + which) * W + i) + ch;
    return lerp(profiles[p], profiles[p + 3], g);
  };
  return out.set(geometric(read(k, 0), read(k + 1, 0), f), geometric(read(k, 1), read(k + 1, 1), f),
    geometric(read(k, 2), read(k + 1, 2), f));
}
/** Sunlight reaching a point `altitude` km above sea level (1.4 to 31.4),
 * with the sun at a local geometric elevation of `degrees` (-8 to 90). */
export function transmittanceAt(altitude: number, degrees: number, out = new THREE.Vector3()) {
  const { beams } = tables(), { count: n, low, power } = atmosphereBeam;
  const x = Math.sqrt(clamp((altitude - atmosphereGrid.ground) / atmosphereProfile.top, 0, 1)) * (W - 1);
  const y = clamp((degrees - low) / (90 - low), 0, 1) ** (1 / power) * (n - 1);
  const i = Math.min(Math.floor(x), W - 2), j = Math.min(Math.floor(y), n - 2), g = x - i, f = y - j;
  const read = (ch: number) => {
    const p = 3 * (j * W + i) + ch, q = p + 3 * W;
    return geometric(lerp(beams[p], beams[p + 3], g), lerp(beams[q], beams[q + 3], g), f);
  };
  return out.set(read(0), read(1), read(2));
}
const seam = new THREE.Vector3();
/** The same transmittance for a local elevation in radians, written to an array. */
export function sunTransmittance(altitude: number, elevation: number, out: number[]) {
  transmittanceAt(altitude, elevation / rad, seam);
  out[0] = seam.x; out[1] = seam.y; out[2] = seam.z;
  return out;
}
/** Mean radiance of multiply scattered light at that point, in the same units. */
export const ambientAt = (altitude: number, degrees: number, out = new THREE.Vector3()) => profile(degrees, 1, altitude, out);

// Chromaticity of the sky above about 30 degrees. Ridges and trees hide
// the low horizon from most of the ground, so its fill leans overhead.
let overhead: Float32Array | undefined;
function fillColour(degrees: number, out: THREE.Vector3) {
  if (!overhead) {
    const { domes } = tables();
    overhead = new Float32Array(count * 3);
    for (let s = 0; s < count; s++) for (let j = 18; j < H; j++) for (let i = 0; i < W; i++) {
      // Width of this column in azimuth.
      const w = ((i + .5) / W) ** (SPREAD - 1);
      for (let ch = 0; ch < 3; ch++) overhead[3 * s + ch] += w * domes[4 * (s * cells + j * W + i) + ch];
    }
    for (let s = 0; s < count; s++) {
      const y = luma(overhead[3 * s], overhead[3 * s + 1], overhead[3 * s + 2]);
      for (let ch = 0; ch < 3; ch++) overhead[3 * s + ch] /= y;
    }
  }
  const [k, f] = at(degrees), o = overhead;
  adapt(skyIrradiance(degrees, out), 0);
  const m = observer.overhead;
  return out.set(lerp(out.x, lerp(o[3 * k], o[3 * k + 3], f), m), lerp(out.y, lerp(o[3 * k + 1], o[3 * k + 4], f), m),
    lerp(out.z, lerp(o[3 * k + 2], o[3 * k + 5], f), m));
}

// Apparent lift of a body at geometric elevation `degrees` (Saemundsson),
// scaled to the pressure at 2 km.
export function refraction(degrees: number) {
  const h = Math.max(degrees, -1.9);
  return .8 * 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * rad) / 60;
}

const refSky = meanSky(20), refIrr = lum(skyIrradiance(20)), refBeam = lum(solarBeam(20));
export const morningLift = (degrees: number, east: number) =>
  east * smoothstep(degrees, -2, 2.5) * (1 - smoothstep(degrees, 4, 14));

/** Displayed mean radiance of the dome. */
export function skyLevel(degrees: number, east = 0) {
  // Rise toward the level of the midday table before handing over to it.
  const level = observer.sky * Math.min(1.1, (meanSky(degrees) / refSky) ** observer.skyAdapt)
    * lerp(1, observer.high, smoothstep(degrees, 6, 18));
  return level * (1 + observer.morning * morningLift(degrees, east));
}

/** Camera exposure. A fixed function of the sun, so it cannot pump. */
export function atmosphereExposure(degrees: number, east: number) {
  const open = smoothstep(degrees, -9, -1) * (1 - smoothstep(degrees, 5, 16));
  // The reference camera opens further once the sun is near.
  const extra = (observer.morningExposure - observer.exposure) * east * smoothstep(degrees, -2.5, 1.5);
  return 1 + (observer.exposure - 1 + extra) * open;
}

/** Scene radiance per unit of physical radiance at this elevation. */
export const sceneGain = (degrees: number, east: number) =>
  skyLevel(degrees, east) / meanSky(degrees) / atmosphereExposure(degrees, east);

// Partial von Kries adaptation: pull chromaticity toward white.
function adapt(v: THREE.Vector3, amount: number) {
  const y = Math.max(lum(v), 1e-30);
  v.set(Math.max(v.x / y, 1e-3) ** (1 - amount), Math.max(v.y / y, 1e-3) ** (1 - amount), Math.max(v.z / y, 1e-3) ** (1 - amount));
  return v.divideScalar(lum(v));
}

const tmp = new THREE.Vector3(), illum = new THREE.Vector3(), other = new THREE.Vector3();
// Gains that partly neutralize the mixed light falling on the land. In
// shade and at grazing sun most of that light is blue skylight, so the
// direct beam reads warmer against it.
function landGains(degrees: number) {
  adapt(fillColour(degrees, illum), 0);
  const y = lum(solarBeam(degrees, other));
  const direct = (1 - observer.landSky) * smoothstep(y / refBeam, 0, .5);
  if (direct > 0) illum.lerp(adapt(other, 0), direct);
  // Chromatic adaptation weakens as the light dims.
  adapt(illum, 1 - observer.landWhite * lerp(.15, 1, smoothstep(degrees, -4, 2)));
  return illum.set(1 / illum.x, 1 / illum.y, 1 / illum.z);
}
/** White balance of the land: the same adaptation, applied to all light
 * on the ground at once. Unit luminance. */
export function landBalance(degrees: number, out: THREE.Vector3) {
  out.copy(landGains(degrees));
  // A camera held at daylight balance keeps some warmth at golden hour.
  const w = observer.eveningWarm * golden(degrees);
  out.set(out.x * (1 + w), out.y, out.z * (1 - 1.4 * w));
  return out.divideScalar(lum(out));
}
const golden = (degrees: number) => smoothstep(degrees, -1, 3) * (1 - smoothstep(degrees, 9, 16));
// The reference drive keeps its fitted white balance, so there the
// adaptation is folded into the lights themselves.
const one = new THREE.Vector3(1, 1, 1);
const folded = (degrees: number, east: number) => landGains(degrees).lerp(one, 1 - morningLift(degrees, east));
function peakColor(v: THREE.Vector3, color: THREE.Color) {
  const peak = Math.max(v.x, v.y, v.z);
  color.setRGB(v.x / peak, v.y / peak, v.z / peak);
  return peak / lum(v);
}

/** Direct light on the land: colour with a peak of 1, returns intensity. */
export function landBeam(degrees: number, east: number, color: THREE.Color) {
  const v = solarBeam(Math.max(degrees, .5), tmp), y = lum(v);
  const shown = observer.beam * Math.min(1.1, (y / refBeam) ** observer.beamAdapt) * smoothstep(degrees, 0, 1.2)
    * (1 + observer.morningBeam * morningLift(degrees, east));
  const stretch = lerp(observer.beamPath, 1, Math.max(east, smoothstep(degrees, 10, 20), 1 - smoothstep(degrees, 1, 5)));
  const peak = Math.max(v.x, 1e-9);
  v.set(v.x / peak, Math.max(v.y / peak, 1e-4) ** stretch, Math.max(v.z / peak, 1e-4) ** stretch);
  const scale = peakColor(v.multiply(folded(Math.max(degrees, .5), east)), color);
  return shown * scale / atmosphereExposure(degrees, east);
}

/** Sky fill on the land: colour with a peak of 1, returns the level (1 at midday). */
export function landFill(degrees: number, east: number, color: THREE.Color) {
  const v = skyIrradiance(degrees, tmp), y = lum(v);
  fillColour(degrees, v);
  const shown = observer.fill * Math.min(1.1, (y / refIrr) ** observer.fillAdapt)
    * (1 + observer.morningFill * morningLift(degrees, east))
    * lerp(1, observer.eveningFill, (1 - east) * golden(degrees));
  const scale = peakColor(v.multiply(folded(degrees, east)), color);
  // Partly compensate for the dimmer luminance of a saturated fill.
  return shown * lerp(1, scale / 1.4, .5) / atmosphereExposure(degrees, east) * smoothstep(degrees, -14, -6);
}

/** Recolour the sunlight on a cloud layer at `altitude` km with the beam
 * that reaches it, keeping its luminance. */
export function tintAloft(light: THREE.Vector3, altitude: number, degrees: number, share: number, east = 0) {
  const y = lum(light);
  if (y <= 0 || share <= 0) return;
  transmittanceAt(altitude, Math.max(degrees, -1.5), tmp);
  if (lum(tmp) <= 1e-6) return;
  // Keep the reddest light inside the gamut a display can show.
  adapt(tmp, observer.cloudHue).multiplyScalar(y);
  light.lerp(tmp, share * lerp(observer.cloudShare, .8, golden(degrees) * (1 - east)));
}

// Night background of the earlier dome, added beneath twilight.
function nightFloor(up: number, out: number[]) {
  const u = Math.max(0, up), z = 1 - .36 * u, m = Math.exp(-8.6 * u);
  out[0] = lerp(.0018 * z, .009, m); out[1] = lerp(.0042 * z, .017, m); out[2] = lerp(.014 * z, .038, m);
}

const rowUp = Float32Array.from({ length: H }, (_, j) => Math.sin((LOW + (90 - LOW) * (j / (H - 1)) ** 2) * rad));
const band = rowUp.map(u => Math.exp(-(((Math.asin(Math.max(0, u)) - .3) / .3) ** 2)) + .05);
const colAz = Float32Array.from({ length: W }, (_, i) => Math.PI * (i / (W - 1)) ** SPREAD);
const colWidth = colAz.map((_, i) => (colAz[Math.min(i + 1, W - 1)] - colAz[Math.max(i - 1, 0)]) / (2 * Math.PI));

export type MiddaySky = (degrees: number, up: number, azimuth: number, out: number[]) => void;

// One view of the sky for the current sun, followed by rows for
// sunlight, ambient light and haze.
const EXTRA = 3;
export function atmosphereTable(midday: MiddaySky) {
  const data = new Uint16Array(W * (H + EXTRA) * 4);
  const texture = new THREE.DataTexture(data, W, H + EXTRA, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const uniforms = {
    // rgb: colour of the narrow aerosol lobe, w: share of this model.
    atmoGlow: { value: new THREE.Vector4() },
    // xyz: apparent sun direction, w: vertical squash of the disc.
    atmoSun: { value: new THREE.Vector4(1, 0, 0, 1) },
    // Scene radiance of the disc at its upper and lower limb; w: visible.
    atmoDiscTop: { value: new THREE.Vector4() },
    atmoDiscLow: { value: new THREE.Vector4() },
    // Direct beam (w: scene gain) and sky fill (w: exposure) in scene units.
    atmoBeam: { value: new THREE.Vector4() },
    atmoFill: { value: new THREE.Vector4() },
  };
  const half = THREE.DataUtils.toHalfFloat;
  const c = [0, 0, 0], n = [0, 0, 0], v = new THREE.Vector3();
  const buf = new Float32Array(cells * 4), sector = new Float32Array(W), gold = new THREE.Vector3();
  let last = NaN, lastEast = NaN;

  function disc(degrees: number, gain: number, out: THREE.Vector4) {
    solarBeam(degrees, v);
    const y = lum(v);
    if (y <= 1e-7) return out.set(0, 0, 0, 0);
    // The true disc is thousands of times brighter than the sky. Keep its
    // hue and a compressed share of its falloff.
    // Near the horizon it is dim enough to show its colour.
    const shown = 30 * observer.disc * Math.max(.14, (y / refBeam) ** .7);
    adapt(v, .1).multiplyScalar(shown * gain);
    return out.set(v.x, v.y, v.z, 1);
  }

  function update(sun: THREE.Vector3) {
    const degrees = sunElevation(sun.y), east = smoothstep(sun.x, -.2, .2);
    const key = clamp(degrees, -16, 55);
    if (key === last && east === lastEast) return;
    last = key; lastEast = east;
    const { domes } = tables();
    const share = atmosphereShare(degrees);
    const exposure = atmosphereExposure(degrees, east);
    const fade = smoothstep(degrees, -14, -7);
    const level = skyLevel(degrees, east) / exposure * fade;
    const lift = morningLift(degrees, east);
    const day = smoothstep(degrees, -1, 4);
    const range = lerp(lerp(observer.dusk, observer.range, day), observer.morningRange, lift);
    const chroma = lerp(lerp(observer.duskChroma, observer.chroma, day), observer.morningChroma, lift);
    const [k, f] = at(degrees);
    let total = 0, weight = 0;
    const around = lerp(lerp(observer.duskAround, observer.around, day), observer.morningAround, lift);
    // Metering between a geometric and an arithmetic mean.
    const meter = lerp(observer.meter, 1, lift);
    if (share > 0) {
      // Adaptation across the compass acts per bearing, so the vertical
      // structure of the Earth's shadow and the twilight arch survives.
      sector.fill(0);
      let sw = 0, mean = 0;
      for (let j = 0; j < H; j++) {
        const bw = band[j]; sw += bw;
        for (let i = 0; i < W; i++) {
          const p = 4 * (j * W + i), a = 4 * k * cells + p, b = a + 4 * cells;
          buf[p] = lerp(domes[a], domes[b], f); buf[p + 1] = lerp(domes[a + 1], domes[b + 1], f);
          buf[p + 2] = lerp(domes[a + 2], domes[b + 2], f); buf[p + 3] = lerp(domes[a + 3], domes[b + 3], f);
          sector[i] += bw * Math.log(Math.max(luma(buf[p], buf[p + 1], buf[p + 2]), 1e-4));
        }
      }
      for (let i = 0; i < W; i++) { sector[i] /= sw; mean += sector[i] * lerp(colWidth[i], 1 / W, lift); }
      for (let i = 0; i < W; i++) sector[i] = Math.exp((sector[i] - mean) * (around - 1));
      // Find the Belt of Venus opposite the sun: the centroid of the
      // excess red against the sky overhead, and how strong it is.
      const anti = smoothstep(degrees, -6.5, -2.5) * (1 - smoothstep(degrees, 0, 3));
      let mid = 0, strength = 0;
      if (anti > 0) {
        const at1 = (j: number) => 4 * (j * W + W - 1);
        let red = 0, sum = 0, mass = 0;
        for (let j = 18; j < 28; j++) { const p = at1(j); red += buf[p]; sum += luma(buf[p], buf[p + 1], buf[p + 2]); }
        red /= Math.max(sum, 1e-6);
        for (let j = 3; j < 18; j++) {
          const p = at1(j), y = Math.max(luma(buf[p], buf[p + 1], buf[p + 2]), 1e-4);
          const excess = Math.max(0, buf[p] / y - red);
          strength = Math.max(strength, excess);
          mass += excess * excess; mid += excess * excess * rowUp[j];
        }
        mid = mid / Math.max(mass, 1e-6) + .01;
        strength = Math.min(1, strength / .4);
      }
      const dusk = 1 - day, focus = observer.focus * dusk;
      fillColour(degrees, v);
      const evening = (1 - east) * golden(degrees);
      adapt(solarBeam(Math.max(degrees, 3), gold), .1);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const p = 4 * (j * W + i);
        const y = Math.max(luma(buf[p], buf[p + 1], buf[p + 2]), 1e-4);
        let squeeze = sector[i] * (y * sector[i]) ** (range - 1);
        const up = Math.max(rowUp[j], 0), az = colAz[i];
        const flank = dusk > 0 ? (1 - Math.exp(-((az / .6) ** 2))) * Math.exp(-up / .15) : 0;
        squeeze *= Math.exp(-focus * flank);
        total += band[j] * (y * squeeze) ** meter; weight += band[j];
        let r = buf[p] / y, g = buf[p + 1] / y, b = buf[p + 2] / y;
        // Away from the arch the low sky takes on the blue overhead.
        const c1 = observer.flank * dusk * flank;
        if (c1 > 0) { r = lerp(r, v.x, c1); g = lerp(g, v.y, c1); b = lerp(b, v.z, c1); }
        const a = anti * smoothstep(az, 1.2, 2.6);
        if (a > 0) {
          // The arch is highest opposite the sun.
          const h = up - mid * (.5 + .5 * smoothstep(az, 1.4, 3.1));
          const k1 = Math.min(1, observer.antiRose * a * strength * Math.exp(-((h / (h < 0 ? .065 : .14)) ** 2)));
          // The shadow below the belt.
          const shadow = a * (1 - smoothstep(h, -.14, .01));
          squeeze *= (1 + observer.antiLift * a) * (1 + .8 * k1) / (1 + observer.antiShade * shadow);
          r = lerp(r, v.x, .5 * shadow); g = lerp(g, v.y, .5 * shadow); b = lerp(b, v.z, .5 * shadow);
          r = lerp(r, 1.6, k1); g = lerp(g, .82, k1); b = lerp(b, 1.02, k1);
        }
        if (evening > 0) {
          const near = Math.exp(-((az / 1.1) ** 2));
          const w = observer.warm * evening * Math.min(1, near * Math.exp(-up / .3) + .45 * Math.exp(-up / .1));
          r = lerp(r, gold.x, w); g = lerp(g, gold.y, w); b = lerp(b, gold.z, w);
          squeeze *= 1 + observer.halo * evening * Math.exp(-((az / .7) ** 2) - up / .4);
        }
        const n1 = luma(r, g, b); r /= n1; g /= n1; b /= n1;
        // Extra chroma stops at the gamut boundary.
        const least = Math.min(r, g, b);
        const boost = chroma > 1 ? Math.min(chroma, Math.max(1, .9 / Math.max(1 - least, 1e-6))) : chroma;
        const s1 = y * squeeze;
        buf[p] = Math.max(0, 1 + (r - 1) * boost) * s1;
        buf[p + 1] = Math.max(0, 1 + (g - 1) * boost) * s1;
        buf[p + 2] = Math.max(0, 1 + (b - 1) * boost) * s1;
        buf[p + 3] *= squeeze;
      }
    }
    const norm = share > 0 ? level / (total / weight) ** (1 / meter) : 0;
    // Hold back the brightest sky around the risen morning sun.
    const knee = observer.morningKnee * lift;
    if (knee > 0 && norm > 0) for (let p = 0; p < cells * 4; p += 4) {
      const over = Math.max(0, luma(buf[p], buf[p + 1], buf[p + 2]) * norm * exposure - .45);
      const k3 = (.45 + over / (1 + knee * over)) / (.45 + over);
      for (let ch = 0; ch < 4; ch++) buf[p + ch] *= k3;
    }
    // The night background only matters once twilight has faded.
    const dark = 1 - smoothstep(degrees, -13, -7);
    for (let j = 0; j < H; j++) {
      nightFloor(rowUp[j], n);
      for (let ch = 0; ch < 3; ch++) n[ch] *= dark;
      for (let i = 0; i < W; i++) {
        const p = 4 * (j * W + i);
        if (share < 1) midday(degrees, Math.asin(Math.max(0, rowUp[j])), colAz[i], c);
        for (let ch = 0; ch < 3; ch++) {
          const low = buf[p + ch] * norm + n[ch];
          data[p + ch] = half(share >= 1 ? low : share <= 0 ? c[ch] : lerp(c[ch], low, share));
        }
        data[p + 3] = half(share > 0 ? buf[p + 3] * norm * share * lerp(observer.glow, 1, lift) : 0);
      }
    }
    // Source radiance for the few kilometres of air in front of terrain.
    // That air sees the whole dome, and after sunset it lies in shadow,
    // so the forward peak of the full path through the atmosphere is absent.
    const shaded = lerp(observer.haze, observer.hazeDay, smoothstep(degrees, -1, 10));
    // Short paths through that air scatter the blue of the sky overhead.
    const cool = lerp(1, observer.cool * lerp(1, .4, (1 - east) * golden(degrees)), smoothstep(degrees, -1, 3));
    fillColour(degrees, v);
    const src = 12;
    let avg = 0;
    for (let i = 0; i < W; i++) { const p = 4 * (src * W + i); avg += luma(buf[p], buf[p + 1], buf[p + 2]) / W; }
    for (let i = 0; i < W; i++) {
      const p = 4 * (src * W + i), q = 4 * ((H + 2) * W + i);
      const y = Math.max(luma(buf[p], buf[p + 1], buf[p + 2]), 1e-6);
      const k2 = (y / Math.max(avg, 1e-6)) ** -.6 * shaded * norm;
      for (let ch = 0; ch < 3; ch++) data[q + ch] = half(share > 0 ? lerp(buf[p + ch], y * v.getComponent(ch), cool) * k2 + n[ch] : 0);
      // Alpha carries how far that air lies in the Earth's shadow.
      data[q + 3] = half(share * (1 - smoothstep(degrees, -2, 1.5)));
    }
    const clarity = observer.clear * share * lerp(.4, 1, lift);
    const gain = sceneGain(degrees, east) * fade;
    for (let i = 0; i < W; i++) {
      const altitude = atmosphereGrid.ground + atmosphereProfile.top * (i / (W - 1)) ** 2;
      for (let e = 0; e < 2; e++) {
        (e ? ambientAt(altitude, degrees, v) : transmittanceAt(altitude, degrees, v)).multiplyScalar(gain);
        const p = 4 * ((H + e) * W + i);
        data[p] = half(Math.min(v.x, 6e4)); data[p + 1] = half(Math.min(v.y, 6e4)); data[p + 2] = half(Math.min(v.z, 6e4));
        data[p + 3] = half(clarity);
      }
    }
    texture.needsUpdate = true;

    v.set(row(degrees, 7), row(degrees, 8), row(degrees, 9));
    v.divideScalar(Math.max(lum(v), 1e-9));
    uniforms.atmoGlow.value.set(v.x, v.y, v.z, share);

    const top = degrees + .266 + refraction(degrees + .266), bottom = degrees - .266 + refraction(degrees - .266);
    const centre = .5 * (top + bottom) * rad, flat = Math.hypot(sun.x, sun.z) || 1;
    uniforms.atmoSun.value.set(sun.x / flat * Math.cos(centre), Math.sin(centre), sun.z / flat * Math.cos(centre), (top - bottom) / .532);
    disc(degrees + .266, 1 / exposure, uniforms.atmoDiscTop.value);
    if (!disc(degrees - .266, 1 / exposure, uniforms.atmoDiscLow.value).w) uniforms.atmoDiscLow.value.copy(uniforms.atmoDiscTop.value);
    solarBeam(degrees, v).multiplyScalar(gain);
    uniforms.atmoBeam.value.set(v.x, v.y, v.z, gain);
    skyIrradiance(degrees, v).multiplyScalar(gain);
    uniforms.atmoFill.value.set(v.x, v.y, v.z, exposure);
  }
  return { texture, uniforms, update };
}

const f5 = (x: number) => x.toFixed(5);
const v3 = (a: number[]) => `vec3(${a.map(x => x.toFixed(6)).join(",")})`;
const [g1, w1, g2, w2, g3, w3] = atmospherePhase;
const M = atmosphereMedium;
const horizonDip = -Math.acos((6371 + atmosphereGrid.ground) / (6371 + atmosphereGrid.eye));

export const atmosphereLookup = /* glsl */ `
  #define ATMOSPHERE_MODEL
  uniform sampler2D skyTable;
  uniform float skySlice;
  uniform vec4 skyGain;
  uniform vec4 atmoGlow, atmoSun, atmoDiscTop, atmoDiscLow, atmoBeam, atmoFill;
  const float atmoHeight = ${H + EXTRA}.;
  float atmoHG(float mu, float g) {
    float d = 1. + g*g - 2.*g*mu;
    return (1. - g*g) / (12.566371 * d * sqrt(d));
  }
  // Phase functions per steradian.
  float atmoRayleighPhase(float mu) { return .0596831 * (1. + mu*mu); }
  float atmoAerosolPhase(float mu) {
    return ${f5(w1)}*atmoHG(mu, ${f5(g1)}) + ${f5(w2)}*atmoHG(mu, ${f5(g2)}) + ${f5(w3)}*atmoHG(mu, ${f5(g3)});
  }
  vec4 atmoFetch(vec3 ray) {
    vec2 flatRay = ray.xz / max(length(ray.xz), 1e-4);
    vec2 flatSun = sun.xz / max(length(sun.xz), 1e-4);
    float az = acos(clamp(dot(flatRay, flatSun), -1., 1.)) / 3.14159265;
    float up = (degrees(asin(clamp(ray.y, -1., 1.))) - (${LOW.toFixed(1)})) / ${(90 - LOW).toFixed(1)};
    vec2 cell = vec2(pow(az, ${f5(1 / SPREAD)}) * ${W - 1}., sqrt(clamp(up, 0., 1.)) * ${H - 1}.) + .5;
    return textureLod(skyTable, cell / vec2(${W}., atmoHeight), 0.);
  }
  // Narrow forward lobe of the aerosol, resolved per pixel.
  vec3 atmoAureole(vec3 ray, float amount) {
    if (amount <= 0.) return vec3(0.);
    float mu = min(dot(ray, atmoSun.xyz), 1.);
    float l = amount * atmoHG(mu, ${f5(g3)});
    // Shoulder in displayed units keeps the core from flooding the frame.
    float shown = l * atmoFill.w;
    return atmoGlow.rgb * (l / (1. + .5*shown));
  }
  vec3 clearSky(vec3 ray) {
    vec4 s = atmoFetch(ray);
    return (s.rgb + atmoAureole(ray, s.a)) * skyGain.x;
  }
  float physicalSky() { return skyGain.y; }
  // Radiance that the low air over the terrain scatters toward the eye.
  // Alpha: how far that air lies in the Earth's shadow.
  vec4 atmoLowAir(vec3 ray) {
    vec2 flatRay = ray.xz / max(length(ray.xz), 1e-4);
    vec2 flatSun = sun.xz / max(length(sun.xz), 1e-4);
    float az = acos(clamp(dot(flatRay, flatSun), -1., 1.)) / 3.14159265;
    float u = (pow(az, ${f5(1 / SPREAD)}) * ${W - 1}. + .5) / ${W}.;
    return textureLod(skyTable, vec2(u, ${f5((H + 2.5) / (H + EXTRA))}), 0.);
  }
  vec3 atmoHaze(vec3 ray) {
    vec3 full = clearSky(ray);
    if (atmoGlow.w <= 0.) return full;
    return mix(full, atmoLowAir(ray).rgb * skyGain.x, atmoGlow.w);
  }
  // x: share of shaded low air. y: clarity of the low air.
  vec2 atmoAir() {
    return vec2(texelFetch(skyTable, ivec2(0, ${H + 2}), 0).a, texelFetch(skyTable, ivec2(0, ${H}), 0).a);
  }

  // ---- Interface for clouds and aerial perspective. Scene units. ----
  // Extinction per km at an altitude in km above sea level.
  vec3 atmoRayleigh(float km) { return ${v3(M.rayleigh)} * exp((${atmosphereGrid.eye.toFixed(1)} - km) / ${M.rayleighHeight.toFixed(2)}); }
  vec3 atmoAerosol(float km) { return ${v3(M.aerosol)} * exp((${atmosphereGrid.eye.toFixed(1)} - max(km, ${atmosphereGrid.ground.toFixed(1)})) / ${M.aerosolHeight.toFixed(2)}); }
  vec3 atmoExtinction(float km) { return atmoRayleigh(km) + atmoAerosol(km); }
  float atmoProfileU(float km) {
    return (sqrt(clamp((km - ${atmosphereGrid.ground.toFixed(1)}) / ${atmosphereProfile.top.toFixed(1)}, 0., 1.)) * ${W - 1}. + .5) / ${W}.;
  }
  // Direct sunlight (irradiance) arriving at that altitude now.
  vec3 atmoSunlight(float km) { return textureLod(skyTable, vec2(atmoProfileU(km), ${f5((H + .5) / (H + EXTRA))}), 0.).rgb; }
  // Mean radiance of multiply scattered light at that altitude now.
  vec3 atmoAmbient(float km) { return textureLod(skyTable, vec2(atmoProfileU(km), ${f5((H + 1.5) / (H + EXTRA))}), 0.).rgb; }
  // Transmittance of a straight segment of length km between two altitudes.
  vec3 atmoTransmittance(float km0, float km1, float len) {
    return exp(-atmoExtinction(.5*(km0 + km1)) * len);
  }
  // Light scattered toward the eye per km at altitude km, for a view ray
  // whose cosine to the sun is mu. visibility shadows the direct part.
  vec3 atmoInscatter(float km, float mu, float visibility) {
    vec3 r = atmoRayleigh(km), a = atmoAerosol(km) * ${M.albedo.toFixed(3)};
    return atmoSunlight(km) * visibility * (r*atmoRayleighPhase(mu) + a*atmoAerosolPhase(mu)) + (r + a) * atmoAmbient(km);
  }
`;

// Solar disc with refraction, limb darkening and extinction across it.
export const atmosphereDisc = /* glsl */ `
  vec3 atmoSolarDisc(vec3 d, float pixel) {
    vec3 s = atmoSun.xyz;
    float mu = dot(d, s);
    if (mu < .9 || atmoDiscTop.w <= 0.) return vec3(0.);
    const float R = .00465;
    vec3 side = normalize(cross(s, vec3(0., 1., 0.)));
    vec3 upward = cross(side, s);
    vec3 o = d - s;
    vec2 p = vec2(dot(o, side), dot(o, upward) / atmoSun.w) / R;
    float r = length(p);
    float aa = max(pixel / R, .03);
    float cover = 1. - smoothstep(1. - aa, 1. + aa, r);
    // Cut off at the depressed horizon.
    float edge = ${horizonDip.toFixed(5)};
    cover *= smoothstep(edge - pixel, edge + pixel, asin(clamp(d.y, -1., 1.)));
    float m = sqrt(max(0., 1. - min(r*r, 1.)));
    // Limb darkening (Neckel and Labs), stronger in blue.
    vec3 limb = pow(vec3(max(m, .05)), vec3(.397, .503, .652));
    vec3 tint = mix(atmoDiscLow.rgb, atmoDiscTop.rgb, clamp(.5 + .5*p.y, 0., 1.));
    // Veiling glare of the eye (CIE general disability glare, 1/theta^2).
    float th = degrees(acos(min(mu, 1.)));
    float glare = .012 / (th*th + .08) * (1. - smoothstep(12., 25., th));
    return tint * limb * cover * 1.25 + atmoDiscTop.rgb * glare;
  }
`;
