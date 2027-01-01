import * as THREE from "three";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { frameEnabled } from "./render-budget-switch";

export type Range = { start: number; count: number };
export type Levels = { index: THREE.BufferAttribute; full: number; view: (Range | undefined)[]; shadow?: Range };

// Geometric error in metres for each reduced level. A level is used only
// while that error stays below about half a pixel.
export const errors = [.004, .012];

// Cabin fittings hidden behind the doors and tinted glass from outside.
const cabinGroups = new Set(["Tachometer", "Speedometer", "Fuel gauge", "Accelerator", "Brake pedal", "Gear lever", "Shift boot"]);
const cabinParts = /^(B5 FIS |B5 display filter|B5 gauge_|A4 mat lettering|A4 raised ribs|A4 all-weather rubber|B5 tweeters|B5 horn embossing|Embossed horn|B5 bump_stitching|B5 steering chrome|Mirror inscription)/;
// Suspension hardware sits inboard of the discs in deep shade.
const hiddenGear = /^(Spring enamel|Damper paint|A4 strut mount|Bay enamel|A4 bonnet seal)$/;

function floats(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, size: number, out: Float32Array, stride: number, offset: number) {
  for (let i = 0; i < attr.count; i++)
    for (let c = 0; c < size; c++) out[i * stride + offset + c] = c < attr.itemSize ? attr.getComponent(i, c) : 0;
}

const hooks = ["onBeforeRender", "onAfterRender", "onBeforeShadow", "onAfterShadow"] as const;

// Keep a simplifier target a whole number of triangles within its input.
const target = (wanted: number, input: Uint32Array) => 3 * Math.max(0, Math.floor(Math.min(wanted, input.length) / 3));

function build(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, scale: number, caster: boolean, shadowError: number): Levels | undefined {
  const { index, attributes: { position, normal, uv, color } } = geometry;
  if (!index || !position || !normal || index.count < 900 || index.count % 3 || geometry.groups.length ||
      geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return;
  if (!(scale > 0) || !Number.isFinite(scale) || position.itemSize < 3 || normal.count !== position.count ||
      (position as THREE.BufferAttribute).usage === THREE.DynamicDrawUsage) return;
  const full = index.count;
  const source = new Uint32Array(full);
  for (let i = 0; i < full; i++) {
    source[i] = index.getX(i);
    if (source[i] >= position.count) return;
  }
  const points = new Float32Array(position.count * 3);
  floats(position, 3, points, 3, 0);
  for (let i = 0; i < points.length; i++) if (!Number.isFinite(points[i])) return;
  const textured = !!(material.map && uv && uv.count === position.count);
  const stride = textured ? 6 : 4;
  const attrs = new Float32Array(position.count * stride);
  floats(normal, 3, attrs, stride, 0);
  if (color?.count === position.count) floats(color, 1, attrs, stride, 3);
  for (let i = 0; i < attrs.length; i++) if (!Number.isFinite(attrs[i])) attrs[i] = 0;
  if (textured) floats(uv, 2, attrs, stride, 4);
  const glossy = material instanceof THREE.MeshPhysicalMaterial || material.metalness > .5;
  const w = glossy ? 1.2 : .4;
  const weights = [w, w, w, .5, ...(textured ? [2, 2] : [])];
  const chunks: Uint32Array[] = [source];
  let total = full;
  const add = (indices: Uint32Array) => {
    const range = { start: total, count: indices.length };
    chunks.push(indices);
    total += indices.length;
    return range;
  };
  const view: (Range | undefined)[] = [];
  let previous: Range | undefined;
  let input: Uint32Array = source;
  for (const error of errors) {
    const [indices] = MeshoptSimplifier.simplifyWithAttributes(
      input, points, 3, attrs, stride, weights, null,
      target(Math.min(full / 20, input.length / 2), input), error * (glossy ? .6 : 1) / scale,
      ["ErrorAbsolute", "Sparse", ...(glossy ? [] : ["Permissive"])],
    );
    if (indices.length >= 3 && indices.length < (previous?.count ?? full) * .85) { previous = add(indices); input = indices; }
    view.push(previous);
  }
  let shadow: Range | undefined;
  if (caster) {
    const [indices] = MeshoptSimplifier.simplify(input, points, 3, target(input.length / 20 + 3, input),
      shadowError / scale, ["Permissive", "ErrorAbsolute", "Sparse"]);
    if (indices.length >= 3 && indices.length < full * .85) shadow = add(indices);
  }
  if (total === full) return;
  const both = position.count < 65536 ? new Uint16Array(total) : new Uint32Array(total);
  let at = 0;
  for (const chunk of chunks) { both.set(chunk, at); at += chunk.length; }
  const combined = new THREE.BufferAttribute(both, 1);
  geometry.setIndex(combined);
  geometry.setDrawRange(0, full);
  return { index: combined, full, view, shadow };
}

// Distance-driven detail for the intact car. Reduced index ranges follow
// the full range in the same buffer and are drawn only while the car is
// intact. Damage copies are taken before this runs.
// Detail reduction is optional: a mesh that cannot be simplified keeps
// its full geometry, and a failure here leaves the whole car untouched.
export function carLod(model: THREE.Group, camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer, mobile: boolean) {
  const undo: (() => void)[] = [];
  try {
    return install(model, camera, renderer, mobile, undo);
  } catch (error) {
    console.warn("Car LOD disabled:", error);
    for (const step of undo.reverse()) step();
    return undefined;
  }
}

function install(model: THREE.Group, camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer, mobile: boolean,
                 undo: (() => void)[]) {
  const cache = new Map<THREE.BufferGeometry, Levels | undefined>();
  const culled: { mesh: THREE.Mesh; limit: number }[] = [];
  const pending = new Set<() => boolean>();
  let level = -1, intact = true, warned = false;
  const driven = new Map<THREE.Object3D, () => Levels | undefined>();
  const displayed = frameEnabled();
  const attempt = (geometry: THREE.BufferGeometry, ...args: [THREE.MeshStandardMaterial, number, boolean, number]) => {
    const index = geometry.index;
    try {
      const levels = build(geometry, ...args);
      if (levels) undo.push(() => { geometry.setIndex(index); geometry.setDrawRange(0, Infinity); });
      return levels;
    } catch (error) {
      geometry.setIndex(index);
      geometry.setDrawRange(0, Infinity);
      if (!warned) console.warn(`Car LOD skipped for ${args[0].name}:`, error);
      warned = true;
      return undefined;
    }
  };
  model.updateWorldMatrix(true, true);
  const toCar = model.matrixWorld.clone().invert();
  const frame = new THREE.Matrix4(), box = new THREE.Box3(), size = new THREE.Vector3(), v = new THREE.Vector3();

  model.traverse(part => {
    if (!(part instanceof THREE.Mesh) || Array.isArray(part.material) ||
        (part as THREE.InstancedMesh).isInstancedMesh || (part as THREE.SkinnedMesh).isSkinnedMesh) return;
    for (let p: THREE.Object3D | null = part; p && p !== model; p = p.parent)
      if (p.name === "Powertrain" || p.name === "Hood") return;
    const material = part.material as THREE.MeshStandardMaterial;
    const geometry = part.geometry as THREE.BufferGeometry;
    if (!geometry?.index || !geometry.attributes.position || !material ||
        !material.isMeshStandardMaterial && !cabinParts.test(material.name)) return;
    frame.multiplyMatrices(toCar, part.matrixWorld);

    if (!part.castShadow && part.visible && !part.children.length) {
      let cabin = cabinParts.test(material.name);
      let gear = hiddenGear.test(material.name);
      for (let p = part.parent; p && p !== model; p = p.parent) {
        if (cabinGroups.has(p.name)) cabin = true;
        if (p.name.startsWith("Damper")) gear = true;
      }
      if (cabin || gear) culled.push({ mesh: part, limit: gear ? .0025 : .004 });
      else if (!material.transparent && !/B5 |Chrome|tail|lens|lamp|reflector/i.test(material.name)) {
        box.makeEmpty();
        const pos = geometry.attributes.position;
        for (let i = 0; i < geometry.index.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, geometry.index.getX(i)));
        box.applyMatrix4(frame).getSize(size);
        const extent = Math.max(size.x, size.y, size.z);
        if (extent < .04) culled.push({ mesh: part, limit: extent / 2.5 });
      }
    }

    if (!MeshoptSimplifier.supported || material.transparent || !material.isMeshStandardMaterial ||
        geometry.index.count < 900) return;
    // Another system already drives this mesh's draws.
    if (hooks.some(hook => part[hook] !== THREE.Object3D.prototype[hook])) return;
    const scale = frame.getMaxScaleOnAxis() || 1;
    let levels: Levels | undefined;
    const prepare = () => {
      for (let p: THREE.Object3D | null = part; p && p !== model; p = p.parent) if (!p.visible) return false;
      if (part.geometry !== geometry) return true;
      if (!cache.has(geometry)) {
        if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return true;
        cache.set(geometry, attempt(geometry, material, scale, part.castShadow, mobile ? .012 : .008));
      }
      levels = cache.get(geometry);
      return true;
    };
    // Spare wheel sets are simplified only once they are fitted.
    if (!prepare()) pending.add(prepare);
    else if (!levels) return;
    const select = (range: Range | undefined) => {
      // Respect the three-index warmup and any replacement damage mesh.
      if (range && levels && part.geometry === geometry && geometry.index === levels.index &&
          geometry.drawRange.start === 0 && geometry.drawRange.count === levels.full)
        geometry.setDrawRange(range.start, range.count);
    };
    const reset = () => {
      if (levels && geometry.index === levels.index && geometry.drawRange.start >= levels.full)
        geometry.setDrawRange(0, levels.full);
    };
    driven.set(part, () => part.geometry === geometry && geometry.index === levels?.index ? levels : undefined);
    undo.push(() => { for (const hook of hooks) Reflect.deleteProperty(part, hook); });
    part.onBeforeRender = () => {
      if (levels && level >= 0) select(levels.view[level]);
    };
    part.onAfterRender = reset;
    if (part.castShadow) {
      part.onBeforeShadow = () => {
        if (levels && intact) select(levels.shadow);
      };
      part.onAfterShadow = reset;
    }
  });

  const eye = new THREE.Vector3();
  const buffer = new THREE.Vector2();
  const hidden = new Set<THREE.Mesh>();
  return {
    get level() { return level; },
    // Undefined when another system may drive this mesh.
    ranges(mesh: THREE.Object3D) { return driven.get(mesh); },
    refresh() {
      for (const prepare of pending) if (prepare()) pending.delete(prepare);
    },
    // Call before other visibility rules read or write `visible`.
    restore() {
      for (const mesh of hidden) mesh.visible = true;
      hidden.clear();
    },
    update(damaged: boolean, seated: boolean) {
      intact = !damaged;
      level = -1;
      if (damaged || seated) return;
      model.worldToLocal(eye.copy(camera.position));
      // Distance to the nearest point of the body.
      v.set(THREE.MathUtils.clamp(eye.x, -2.2, 2.2), THREE.MathUtils.clamp(eye.y, .2, 1.4), THREE.MathUtils.clamp(eye.z, -.85, .85));
      const distance = eye.distanceTo(v);
      if (distance < .5) return;
      renderer.getDrawingBufferSize(buffer);
      // The drawing buffer may be supersampled beyond the canvas. Those
      // extra samples are filtered back into canvas pixels, so judge
      // geometric error against the pixels actually shown.
      const canvas = displayed ? renderer.domElement?.height ?? 0 : 0;
      const shown = canvas > 0 ? Math.min(buffer.y, canvas) : buffer.y;
      const pixel = 2 * distance / (camera.projectionMatrix.elements[5] * Math.max(1, shown));
      if (!(pixel > 0) || !Number.isFinite(pixel)) return;
      for (let i = 0; i < errors.length; i++) if (pixel > errors[i] * 1.6) level = i;
      for (const { mesh, limit } of culled) {
        if (pixel > limit && mesh.visible) { mesh.visible = false; hidden.add(mesh); }
      }
    },
  };
}
