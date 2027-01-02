import type * as THREE from "three";
import { r5Active } from "./optimize-switch";
import { useCanopy } from "../trees-switch";

// Round 5: smoother handoffs between levels of detail.
// `?popping=0`, `?r5=0`, `?gfx=0` or `?gfx=1` restores the earlier ones.
export const poppingActive = (world: { mobile?: boolean; renderer?: unknown }) => r5Active("popping", world);

type Edit = [string, string];
// Apply every edit or none, so a shader changed elsewhere keeps working.
export function editAll(source: string, edits: Edit[]) {
  if (!edits.every(([from]) => source.includes(from))) return null;
  return edits.reduce((code, [from, to]) => code.replace(from, () => to), source);
}

// ---- Canopy shadows -------------------------------------------------
// The surveyed canopy map takes over from the live shadow map between
// 60 and 108 m. Its pattern agrees with the live tree shadows, but its
// level does not: the map baked for the opening sun passes about 0.61
// of the light where the live crowns pass 0.48, so the ground darkened
// as the car approached. The three-tap estimate used at other times
// ignores the sun's height and errs both ways.
// Scaling optical depth by a gain fitted against the live shadows along
// the whole route brings the two levels together. The dappled casters
// of r5/scenery-light.ts shift the live level past 45 m by about 0.01.
// The 2 m map is also softer than live shadows, so the baked one gets
// a contrast stretch. The estimate for other times correlates too
// weakly with live shadows for that to help.
export const BAKED_GAIN = 1.5, BAKED_CONTRAST = 1.4, PIVOT = .55;
export const canopyGain = (sunY: number) => Math.min(1.8, Math.max(.7, .5 / Math.max(sunY, .1)));
export const bakedMatch = (t: number) =>
  Math.min(1, Math.max(0, (Math.min(1, Math.max(.001, t)) ** BAKED_GAIN - PIVOT) * BAKED_CONTRAST + PIVOT));

const g = (v: number) => v.toFixed(3);
// Far hillsides already carry shade in the aerial photographs, so the
// correction eases off beyond the drawn treeline.
const matched = `float r5Gain = mix(clamp(.5 / max(crownRay.y, .1), .7, 1.8), ${g(BAKED_GAIN)}, originalLight);
    float r5Held = 1. - smoothstep(500., 1400., range);
    float r5Fit = pow(clamp(broad, .001, 1.), r5Gain);
    r5Fit = clamp((r5Fit - ${g(PIVOT)}) * mix(1., ${g(BAKED_CONTRAST)}, originalLight) + ${g(PIVOT)}, 0., 1.);
    broad = mix(broad, r5Fit, r5Held);
    `;
const handoff = "return mix(1.-cover*(1.-broad),nearShade,local)*vMountain;";

export function matchCanopyShadow(source: string, world: { mobile?: boolean; renderer?: unknown }) {
  if (!useCanopy || !poppingActive(world)) return source;
  return editAll(source, [[handoff, matched + handoff]]) ?? source;
}

// ---- Shade under bushes ---------------------------------------------
// Beds are copied into the contact map inside a 53 m disc. The shader
// that reads them expected a fade that was never installed, so each bed
// appeared whole at the rim.
export function fadeBeds(source: string, far: number) {
  const read = "float bed = textureLod(nearOcclusion,bedUV,0.).g * smoothstep(4.5,5.3,vClimate.z);";
  return editAll(source, [[read, `float bed = textureLod(nearOcclusion,bedUV,0.).g * smoothstep(4.5,5.3,vClimate.z)
      * (1. - smoothstep(${g(far - 16)}, ${g(far)}, length((bedUV - .5) * nearBounds.zw)));`]]) ?? source;
}

// Installs that fade on the terrain material. Call before compilation.
export function fadeTerrainBeds(world: { mobile?: boolean; renderer?: unknown; scene: THREE.Object3D }, far: number) {
  if (!poppingActive(world)) return;
  const mesh = world.scene.children.find(o => (o as THREE.Mesh).geometry?.attributes.parentCell) as THREE.Mesh | undefined;
  const material = mesh?.material as THREE.Material | undefined;
  if (!material) return;
  const prior = material.onBeforeCompile, key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + "/r5beds";
  material.onBeforeCompile = function (shader, renderer) {
    prior.call(this, shader, renderer);
    shader.fragmentShader = fadeBeds(shader.fragmentShader, far);
  };
}

// ---- Sun reaching the car -------------------------------------------
// Share of a crown that stands between the car and the sun. The test
// used to switch at a quarter of the height and at the tip, which
// flipped the glints on the glass in one step.
export function crownBlocks(along: number, y: number, off: number, d: number, r: number, h: number, range: number) {
  const s = (x: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  if (along <= 0 || d > range || y <= h * .15 || y >= h * 1.1) return 0;
  return (1 - s(off, r * .4, r * 1.1)) * s(y, h * .15, h * .35) * (1 - s(y, h * .9, h * 1.1)) * (1 - s(d, range * .8, range));
}
