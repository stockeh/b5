import * as THREE from "three";
import { spectralAtmosphere } from "./lighting-switch";
import { ambientAt, sunTransmittance as spectralTransmittance } from "./atmosphere-model";

// Sunlight reaching cloud altitude, from a small physical atmosphere.
//
// Integration seam: `sunTransmittance` is the only place the clouds
// derive the colour and strength of the beam aloft. An atmosphere model
// that owns this quantity can replace its body without touching the
// cloud renderer. Both the lookup table and the exposure follow it.
//
// Units are kilometres. Elevations are measured at the sample point, so
// the Earth's curvature shifts the terminator across the sky for free.

export const earthRadius = 6371;
const top = 80;

// Effective RGB extinction per km at sea level. The channels stand for
// broad bands, which keeps a little blue in the reddest grazing light.
const rayleigh = [5.8e-3, 13.0e-3, 29.0e-3];
const ozone = [0.75e-3, 2.0e-3, 0.1e-3];
// Clear, dry Front Range air with a weak wavelength dependence.
const aerosol = [3.2e-3, 3.6e-3, 4.2e-3];
const rayleighHeight = 8, aerosolHeight = 1.4;
// The plains sit 1.6 km up. Grazing light is cut by terrain near there.
const floor = 1.2;
// Atmospheric refraction lifts the apparent sun near the horizon.
const refraction = THREE.MathUtils.degToRad(.57);

export type Transmittance = (altitude: number, elevation: number, out: number[]) => number[];

/** Fraction of sunlight per channel arriving at `altitude` km from a
 * sun at local `elevation` radians. */
const simpleTransmittance: Transmittance = (altitude, elevation, out) => {
  const r = earthRadius + altitude;
  // Refraction fades within a few degrees of the horizon.
  const lift = refraction * Math.exp(-Math.max(0, elevation) / .12);
  const mu = Math.sin(elevation + lift);
  const tangent = mu < 0 ? r * Math.sqrt(1 - mu * mu) - earthRadius : altitude;
  // The solar disc is half a degree wide, so the terminator is soft.
  const open = THREE.MathUtils.smoothstep(tangent, floor - 1.2, floor + 1.4);
  if (open <= 0) { out[0] = out[1] = out[2] = 0; return out; }
  const R = earthRadius + top;
  const length = -r * mu + Math.sqrt(r * r * (mu * mu - 1) + R * R);
  let a = 0, b = 0, c = 0, previous = 0;
  const steps = 48;
  for (let i = 0; i < steps; i++) {
    const next = length * ((i + 1) / steps) ** 1.5;
    const dt = next - previous, t = previous + dt / 2;
    previous = next;
    const h = Math.max(floor, Math.sqrt(r * r + t * t + 2 * r * mu * t) - earthRadius);
    a += Math.exp(-h / rayleighHeight) * dt;
    b += Math.exp(-Math.max(0, h - 1.5) / aerosolHeight) * dt;
    c += Math.max(0, 1 - Math.abs(h - 25) / 15) * dt;
  }
  for (let ch = 0; ch < 3; ch++) out[ch] = open * Math.exp(-(rayleigh[ch] * a + aerosol[ch] * b + ozone[ch] * c));
  return out;
};

const luma = (c: number[]) => .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
const white = [0, 0, 0];
// The spectral beam, balanced to high sun at the same height. Its range
// is compressed to what the cloud exposure was fitted for, and a little
// of the surrounding skylight fills in the blue that grazing light lacks.
const fittedTransmittance: Transmittance = (altitude, elevation, out) => {
  spectralTransmittance(altitude, 1.2, white);
  spectralTransmittance(altitude, elevation, out);
  for (let ch = 0; ch < 3; ch++) out[ch] = Math.max(0, out[ch] / white[ch]);
  const y = luma(out);
  if (y <= 1e-7) { out[0] = out[1] = out[2] = 0; return out; }
  const peak = Math.max(out[0], out[1], out[2]);
  for (let ch = 0; ch < 3; ch++) out[ch] = .04 + .96 * out[ch] / peak;
  // Ease the last light out so the terminator crosses a cloud gently.
  const shown = .95 * Math.min(1, y) ** .55 * THREE.MathUtils.smoothstep(y, 0, .006) / luma(out);
  for (let ch = 0; ch < 3; ch++) out[ch] *= shown;
  return out;
};

/** Fraction of sunlight per channel arriving at `altitude` km from a
 * sun at local `elevation` radians. */
export const sunTransmittance: Transmittance = spectralAtmosphere ? fittedTransmittance : simpleTransmittance;

const glowRef = new THREE.Vector3(), glowNow = new THREE.Vector3();
const glowLuma = (altitude: number, degrees: number, v: THREE.Vector3) => { ambientAt(altitude, degrees, v); return .2126 * v.x + .7152 * v.y + .0722 * v.z; };

/** Diffuse twilight: sunlight scattered down onto shaded cloud by the
 * still-lit air above it. Fades slowly through civil twilight. */
export function twilightGlow(elevation: number, altitude = 4.6) {
  const degrees = THREE.MathUtils.radToDeg(elevation);
  const { smoothstep } = THREE.MathUtils;
  const late = 1 - smoothstep(degrees, 1, 8);
  if (!spectralAtmosphere) return smoothstep(degrees, -9, -1.5) * late;
  // Follow the multiply scattered light of the spectral atmosphere.
  const share = Math.min(1, glowLuma(altitude, degrees, glowNow) / glowLuma(altitude, -1, glowRef));
  return share ** .5 * smoothstep(degrees, -9, -5) * late;
}

// Table layout shared with the GLSL below: x is elevation from -10 to
// 70 degrees, concentrated near the horizon; y is altitude 2 to 14 km.
const width = 128, height = 16, low = -10, span = 80, base = 2, range = 12;

export function transmittanceTable(model: Transmittance = sunTransmittance) {
  const data = new Uint16Array(width * height * 4);
  const direct = [0, 0, 0];
  const half = THREE.DataUtils.toHalfFloat;
  for (let j = 0; j < height; j++) {
    const altitude = base + range * j / (height - 1);
    for (let i = 0; i < width; i++) {
      const elevation = THREE.MathUtils.degToRad(low + span * (i / (width - 1)) ** 2);
      model(altitude, elevation, direct);
      const k = 4 * (j * width + i);
      for (let ch = 0; ch < 3; ch++) data[k + ch] = half(direct[ch]);
      data[k + 3] = half(twilightGlow(elevation, altitude));
    }
  }
  const table = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  table.minFilter = table.magFilter = THREE.LinearFilter;
  table.needsUpdate = true;
  return table;
}

export const transmittanceLookup = /* glsl */ `
  uniform sampler2D airTable;
  // rgb: direct beam. a: diffuse twilight.
  vec4 beamAloft(float altitude, float mu) {
    float e = degrees(asin(clamp(mu, -1., 1.)));
    vec2 cell = vec2(sqrt(clamp((e - ${low}.)/${span}., 0., 1.)), clamp((altitude - ${base}.)/${range}., 0., 1.));
    return textureLod(airTable, (cell*vec2(${width - 1}., ${height - 1}.) + .5)/vec2(${width}., ${height}.), 0.);
  }
`;
