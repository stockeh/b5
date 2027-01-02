import * as THREE from "three";
import { pacedSky } from "./r5/profile-sky";
import { fittedDaylight, spectralAtmosphere } from "./lighting-switch";
import { atmosphereLookup, atmosphereTable } from "./atmosphere-model";
import { calibratedDome, lowSunShare } from "./daylight";

// Physically based clear sky after Hillaire (2020), in kilometres.
// Rayleigh and Mie scattering with ozone absorption, marched once at
// startup for a ladder of solar elevations. The table never changes
// afterwards, so a moving sun costs no texture uploads.
const ground = 6360, top = 6460, eye = 2.0;
// Effective RGB coefficients, widened from single wavelengths so the
// horizon stays neutral instead of turning cyan.
const rayleigh = [6.4e-3, 13.3e-3, 30.0e-3];
const ozone = [0.9e-3, 2.2e-3, 0.12e-3];
const mieScatter = 5.0e-3, mieExtinct = 5.5e-3;
const rayleighHeight = 8, mieHeight = 1.2;

const columns = 16, rows = 16;
// Solar elevations in degrees. Below this range the tuned sunrise and
// sunset palette takes over.
const ladder = [8, 11, 14, 18, 23, 30, 40, 55];
// The fitted model carries the table down through sunrise.
const slices = fittedDaylight ? [-6, -4, -2, -1, 0, 1, 2, 3, 4, 5.5, 7, 9, 12, 16, 22, 30, 40, 55] : ladder;

function ozoneAt(h: number) { return Math.max(0, 1 - Math.abs(h - 25) / 15); }

function toTop(r: number, mu: number) {
  return -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + top * top));
}

// Optical depth to space on a small grid over altitude and zenith cosine.
function transmittanceTable() {
  const w = 64, h = 24;
  const table = new Float32Array(w * h * 3);
  for (let j = 0; j < h; j++) {
    const alt = 60 * (j / (h - 1)) ** 2;
    const r = ground + alt;
    for (let i = 0; i < w; i++) {
      const mu = -0.25 + 1.25 * (i / (w - 1)) ** 2;
      const horizonMu = -Math.sqrt(Math.max(0, 1 - (ground / r) ** 2));
      const k = 3 * (j * w + i);
      if (mu < horizonMu) continue;
      const length = toTop(r, mu), n = 24, dt = length / n;
      let a = 0, b = 0, c = 0;
      for (let s = 0; s < n; s++) {
        const t = (s + .5) * dt;
        const z = Math.sqrt(r * r + t * t + 2 * r * mu * t) - ground;
        a += Math.exp(-z / rayleighHeight); b += Math.exp(-z / mieHeight); c += ozoneAt(z);
      }
      for (let ch = 0; ch < 3; ch++)
        table[k + ch] = Math.exp(-(rayleigh[ch] * a + mieExtinct * b + ozone[ch] * c) * dt);
    }
  }
  return (alt: number, mu: number, out: number[]) => {
    const x = Math.sqrt(THREE.MathUtils.clamp((mu + .25) / 1.25, 0, 1)) * (w - 1);
    const y = Math.sqrt(THREE.MathUtils.clamp(alt / 60, 0, 1)) * (h - 1);
    const i = Math.min(w - 2, Math.floor(x)), j = Math.min(h - 2, Math.floor(y));
    const fx = x - i, fy = y - j, k = 3 * (j * w + i);
    for (let ch = 0; ch < 3; ch++) {
      const p = table[k + ch] + (table[k + 3 + ch] - table[k + ch]) * fx;
      const q = table[k + 3 * w + ch] + (table[k + 3 * w + 3 + ch] - table[k + 3 * w + ch]) * fx;
      out[ch] = p + (q - p) * fy;
    }
    return out;
  };
}

const luminance = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b;

// Mean sky radiance the scene's exposure and materials were tuned for.
function reference(sunY: number) {
  return .40 * (.85 + .15 * THREE.MathUtils.smoothstep(sunY, .04, .51));
}

function bakeSky() {
  const transmit = transmittanceTable();
  const data = new Float32Array(columns * rows * ladder.length * 3);
  const lit = [0, 0, 0], high = [0, 0, 0], acc = [0, 0, 0], through = [1, 1, 1];
  const steps = 14;
  ladder.forEach((degrees, slice) => {
    const elevation = THREE.MathUtils.degToRad(degrees);
    const sx = Math.cos(elevation), sy = Math.sin(elevation);
    // Isotropic stand-in for multiple scattering, lit from mid-column.
    transmit(10, sy, high);
    const ambient = .05;
    let mean = 0, weight = 0;
    for (let j = 0; j < rows; j++) {
      const up = (j / (rows - 1)) ** 2 * Math.PI / 2;
      const dy = Math.max(.004, Math.sin(up)), flat = Math.sqrt(1 - dy * dy);
      const length = Math.min(toTop(ground + eye, dy), 600);
      for (let i = 0; i < columns; i++) {
        const az = (i / (columns - 1)) ** 1.5 * Math.PI;
        const dx = flat * Math.cos(az), dz = flat * Math.sin(az);
        const mu = dx * sx + dy * sy;
        const phaseR = 3 / (16 * Math.PI) * (1 + mu * mu);
        // A broad aerosol lobe only. The narrow aureole is analytic.
        const g = .7;
        const phaseM = (1 - g * g) / (4 * Math.PI * (1 + g * g - 2 * g * mu) ** 1.5);
        acc[0] = acc[1] = acc[2] = 0;
        through[0] = through[1] = through[2] = 1;
        let previous = 0;
        for (let s = 0; s < steps; s++) {
          const next = length * ((s + 1) / steps) ** 2;
          const dt = next - previous, t = previous + .5 * dt;
          previous = next;
          const px = dx * t, py = ground + eye + dy * t, pz = dz * t;
          const r = Math.sqrt(px * px + py * py + pz * pz), alt = r - ground;
          const a = Math.exp(-alt / rayleighHeight), b = Math.exp(-alt / mieHeight), c = ozoneAt(alt);
          transmit(alt, (px * sx + py * sy) / r, lit);
          for (let ch = 0; ch < 3; ch++) {
            const sr = rayleigh[ch] * a, sm = mieScatter * b;
            const ext = sr + mieExtinct * b + ozone[ch] * c;
            const step = Math.exp(-ext * dt);
            const source = lit[ch] * (sr * phaseR + sm * phaseM) + (sr + sm) * ambient * high[ch] * (.6 + .4 * mu);
            acc[ch] += through[ch] * source * (1 - step) / ext;
            through[ch] *= step;
          }
        }
        const k = 3 * ((slice * rows + j) * columns + i);
        data[k] = acc[0]; data[k + 1] = acc[1]; data[k + 2] = acc[2];
        // Weight the band a driver actually sees.
        const w = Math.exp(-(((up - .3) / .3) ** 2)) + .05;
        mean += w * luminance(acc[0], acc[1], acc[2]);
        weight += w;
      }
    }
    const gain = reference(sy) / Math.max(1e-9, mean / weight);
    for (let n = 0; n < rows * columns; n++) {
      const k = 3 * (slice * rows * columns + n);
      // Nudge the horizon off cyan.
      let r = data[k] * gain * .95, g = data[k + 1] * gain * .97, b = data[k + 2] * gain * 1.12;
      // Three-wavelength integration understates the depth of a clear
      // high-altitude sky. Restore chroma and soften the horizon peak.
      const y = Math.max(1e-7, luminance(r, g, b));
      const chroma = 1.2;
      // Compress the vertical range about the mean, as a camera's
      // local adaptation and the eye both do.
      const rolled = (y / reference(sy)) ** -.1;
      // Lift the haze band toward the brightness the car reflections and
      // distant terrain were tuned for.
      const up = (Math.floor(n / columns) / (rows - 1)) ** 2 * Math.PI / 2;
      const scale = rolled * (1 + .35 * Math.exp(-12 * up));
      r = Math.max(0, y + (r - y) * chroma) * scale;
      g = Math.max(0, y + (g - y) * chroma) * scale;
      b = Math.max(0, y + (b - y) * chroma) * scale;
      data[k] = r; data[k + 1] = g; data[k + 2] = b;
    }
  });
  return data;
}

// Low elevations come from the fitted spectral model in displayed
// radiance. Higher ones keep the midday table. The left half serves the
// morning and the right half the evening.
const halves = fittedDaylight ? 2 : 1;
function extendedSky() {
  const day = bakeSky(), size = columns * rows * 3;
  const data = new Float32Array(size * slices.length * 2);
  slices.forEach((degrees, n) => {
    let i = 1;
    while (i < ladder.length - 1 && ladder[i] < degrees) i++;
    const f = THREE.MathUtils.clamp((degrees - ladder[i - 1]) / (ladder[i] - ladder[i - 1]), 0, 1);
    const share = lowSunShare(degrees);
    const low = share > 0 ? calibratedDome(degrees) : undefined;
    const late = share > 0 ? calibratedDome(degrees, true) : undefined;
    for (let k = 0; k < size; k++) {
      const high = THREE.MathUtils.lerp(day[(i - 1) * size + k], day[i * size + k], f);
      const line = n * rows + Math.floor(k / (columns * 3)), at = line * columns * 6 + k % (columns * 3);
      data[at] = low ? THREE.MathUtils.lerp(high, low[k], share) : high;
      data[at + columns * 3] = late ? THREE.MathUtils.lerp(high, late[k], share) : high;
    }
  });
  return data;
}

// Fractional slice for a solar elevation.
function skySlice(sunY: number) {
  const ladder = slices;
  const degrees = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(sunY, -1, 1)));
  if (degrees <= ladder[0]) return 0;
  for (let i = 1; i < ladder.length; i++)
    if (degrees < ladder[i]) return i - 1 + (degrees - ladder[i - 1]) / (ladder[i] - ladder[i - 1]);
  return ladder.length - 1;
}

// Shared by the sky dome, the aerial perspective pass and car reflections.
let shared: ReturnType<typeof createTable> | undefined;

type SkyUniforms = { skyTable: { value: THREE.DataTexture }; skySlice: { value: number }; skyGain?: { value: THREE.Vector4 } }
  & Partial<ReturnType<typeof atmosphereTable>["uniforms"]>;

// The spectral atmosphere owns one live view of the sky and resamples
// the midday table into it above 10 degrees.
function spectralTable() {
  const day = bakeSky(), size = columns * rows * 3;
  const live = atmosphereTable((degrees, up, azimuth, out) => {
    let i = 1;
    while (i < ladder.length - 1 && ladder[i] < degrees) i++;
    const f = THREE.MathUtils.clamp((degrees - ladder[i - 1]) / (ladder[i] - ladder[i - 1]), 0, 1);
    const x = (azimuth / Math.PI) ** (1 / 1.5) * (columns - 1), y = Math.sqrt(up / (Math.PI / 2)) * (rows - 1);
    const a = Math.min(columns - 2, Math.floor(x)), b = Math.min(rows - 2, Math.floor(y));
    const fx = x - a, fy = y - b;
    for (let ch = 0; ch < 3; ch++) {
      let sum = 0;
      for (let s = 0; s < 2; s++) {
        const k = (i - 1 + s) * size + 3 * (b * columns + a) + ch, n = k + 3 * columns;
        const v = (day[k] * (1 - fx) + day[k + 3] * fx) * (1 - fy) + (day[n] * (1 - fx) + day[n + 3] * fx) * fy;
        sum += v * (s ? f : 1 - f);
      }
      out[ch] = sum;
    }
  });
  const uniforms: SkyUniforms = { skyTable: { value: live.texture }, skySlice: { value: 0 }, skyGain: { value: new THREE.Vector4(1, 1, 0, 1) }, ...live.uniforms };
  return { uniforms, update: pacedSky(live.update), dispose() { live.texture.dispose(); } };
}

function createTable() {
  if (spectralAtmosphere) return spectralTable();
  const data = fittedDaylight ? extendedSky() : bakeSky();
  const count = columns * rows * slices.length * halves;
  const half = new Uint16Array(count * 4);
  for (let i = 0; i < count; i++) {
    for (let ch = 0; ch < 3; ch++) half[4 * i + ch] = THREE.DataUtils.toHalfFloat(data[3 * i + ch]);
    half[4 * i + 3] = THREE.DataUtils.toHalfFloat(1);
  }
  const texture = new THREE.DataTexture(half, columns * halves, rows * slices.length, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const slice = { value: 0 };
  // x: gain from displayed to scene radiance. y: share of the table.
  // z: share of the fitted low-sun model on the dome.
  // w: share of the table on the dome itself.
  const skyGain = { value: new THREE.Vector4(1, 1, 0, 1) };
  return {
    uniforms: (fittedDaylight
      ? { skyTable: { value: texture }, skySlice: slice, skyGain }
      : { skyTable: { value: texture }, skySlice: slice }) as SkyUniforms,
    update(sun: THREE.Vector3) { slice.value = skySlice(sun.y); },
    dispose() { texture.dispose(); },
  };
}

export function skyModel() {
  return shared ??= createTable();
}

export const skyLookup = spectralAtmosphere ? atmosphereLookup : /* glsl */ `
  uniform sampler2D skyTable;
  uniform float skySlice;
${fittedDaylight ? "  uniform vec4 skyGain;\n" : ""}  vec3 clearSky(vec3 ray) {
    vec2 flatRay = ray.xz / max(length(ray.xz), 1e-4);
    vec2 flatSun = sun.xz / max(length(sun.xz), 1e-4);
    float az = acos(clamp(dot(flatRay, flatSun), -1., 1.)) / 3.14159265;
    float up = asin(clamp(ray.y, 0., 1.)) / 1.5707963;
    vec2 cell = vec2(pow(az, ${(1 / 1.5).toFixed(5)}) * ${columns - 1}., sqrt(up) * ${rows - 1}.) + .5;
    float s0 = min(floor(skySlice), ${slices.length - 2}.);
    vec2 uv = (cell + vec2(${fittedDaylight ? `sun.x > 0. ? 0. : ${columns}.` : "0."}, s0 * ${rows}.)) / vec2(${columns * halves}., ${rows * slices.length}.);
    vec3 col = mix(textureLod(skyTable, uv, 0.).rgb,
      textureLod(skyTable, uv + vec2(0., ${(1 / slices.length).toFixed(6)}), 0.).rgb, skySlice - s0);
    return col${fittedDaylight ? " * skyGain.x" : ""};
  }
  // Share of the scattering table against the tuned low-sun palette.
  float physicalSky() { return ${fittedDaylight ? "skyGain.y" : "smoothstep(.14, .30, sun.y)"}; }
`;
