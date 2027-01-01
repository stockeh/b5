import * as THREE from "three";
import type { carLod, Range } from "./car-lod";

type Lod = NonNullable<ReturnType<typeof carLod>>;
type Finish = THREE.MeshStandardMaterial;

// Parts that move against the body while the car is intact. Each is its
// own rigid frame. The shift boot bends, and spare wheel sets swap.
const joints = /^(Hub[FR][LR]|Damper[FR][LR]|Steering wheel|Tachometer|Speedometer|Accelerator|Brake pedal|Gear lever)$/;
const excluded = /^(Shift boot|Powertrain|Hood|Spring enamel)$/;
const swapped = /mirror silver|Rear-view silver|B5 mirror(Left|Right)/;
const shared = /^finish\/false\/(true|false)\/false\/car-env\/solar(\/crush)?(\/cabin)?$/;
const hooks = ["onBeforeRender", "onAfterRender", "onBeforeShadow", "onAfterShadow"] as const;

type Part = {
  mesh: THREE.Mesh; finish: Finish; frame: THREE.Matrix4; slot: number;
  source: THREE.BufferGeometry; levels: Range[]; shadow: Range;
  chain: THREE.Object3D[]; shown: boolean; bounds: THREE.Sphere;
};

const isMesh = (object: THREE.Object3D) => (object as THREE.Mesh).isMesh;

function probe(material: THREE.Material, renderer: THREE.WebGLRenderer) {
  const lib = THREE.ShaderLib.standard;
  const shader = {
    uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader,
    fragmentShader: lib.fragmentShader, defines: {},
  } as unknown as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, renderer);
  return shader;
}

const declarations = ["uniform vec3 diffuse;", "uniform vec3 emissive;", "uniform float roughness;",
  "uniform float metalness;", "uniform int finishId;", "void main() {"];

// Read each part's finish from a small table, so that one program and one
// draw cover every trim piece that shares the finish shader.
function mergedFinish(source: Finish, table: THREE.DataTexture) {
  const material = source.clone();
  material.name = "Merged trim";
  material.vertexColors = true;
  const key = source.customProgramCacheKey();
  material.customProgramCacheKey = () => key + "/merged";
  material.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    shader.uniforms.finishTable = { value: table };
    shader.vertexShader = "attribute float finishSlot;\nflat varying float vFinishSlot;\n" +
      shader.vertexShader.replace("void main() {", "void main() {\nvFinishSlot = finishSlot;");
    let body = shader.fragmentShader;
    for (const line of declarations.slice(0, 5)) body = body.replace(line, "");
    shader.fragmentShader = `uniform highp sampler2D finishTable;
      flat varying float vFinishSlot;
      vec3 diffuse, emissive;
      float roughness, metalness;
      int finishId;
      ` + body.replace("void main() {", `void main() {
        int slot = int(vFinishSlot + .5);
        vec4 finishA = texelFetch(finishTable, ivec2(0, slot), 0);
        vec4 finishB = texelFetch(finishTable, ivec2(1, slot), 0);
        diffuse = finishA.rgb; roughness = finishA.a;
        emissive = finishB.rgb; metalness = finishB.a;
        finishId = int(texelFetch(finishTable, ivec2(2, slot), 0).r);`);
  };
  return material;
}

function signature(m: Finish) {
  return [m.customProgramCacheKey(), m.side, m.shadowSide, m.flatShading, m.dithering, m.fog, m.toneMapped,
    m.envMap?.id, m.envMapIntensity, m.blending, m.opacity, m.depthTest, m.depthWrite, m.depthFunc,
    m.colorWrite, m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits,
    (m as Finish & { diffuseRoughness?: number }).diffuseRoughness].join("|");
}

function eligible(m: Finish) {
  if (!m.isMeshStandardMaterial || (m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) return false;
  if (m.transparent || m.alphaTest || m.alphaToCoverage || m.wireframe || !m.visible || swapped.test(m.name)) return false;
  if (Object.values(m).some(v => v?.isTexture && v !== m.envMap)) return false;
  return shared.test(m.customProgramCacheKey());
}

// While the car is intact, draw its untextured trim as a few merged
// meshes. The original meshes stay in place, off every camera layer, and
// take over again as soon as the body is damaged.
export function carMerge(model: THREE.Group, renderer: THREE.WebGLRenderer, lod?: Lod) {
  try {
    return install(model, renderer, lod);
  } catch (error) {
    console.warn("Car merging disabled:", error);
    return undefined;
  }
}

function install(model: THREE.Group, renderer: THREE.WebGLRenderer, lod?: Lod) {
  model.updateWorldMatrix(true, true);
  const bins = new Map<string, { root: THREE.Object3D; parts: Part[] }>();
  const ids = new Map<Finish, number | undefined>();
  const identify = (m: Finish) => {
    if (ids.has(m)) return ids.get(m);
    let id: number | undefined;
    if (eligible(m)) {
      const shader = probe(m, renderer);
      const value = shader.uniforms.finishId?.value;
      if (typeof value === "number" && declarations.every(line => shader.fragmentShader.includes(line)) &&
          shader.vertexShader.includes("void main() {") &&
          !/paintPosition|scanPoint|leatherPoint/.test(shader.vertexShader)) id = value;
    }
    ids.set(m, id);
    return id;
  };

  const visit = (object: THREE.Object3D, root: THREE.Object3D, toRoot: THREE.Matrix4, chain: THREE.Object3D[]) => {
    if (excluded.test(object.name) || !object.visible) return;
    if (joints.test(object.name)) {
      root = object; toRoot = object.matrixWorld.clone().invert(); chain = [];
    } else if (!isMesh(object) && object.parent?.name.startsWith("Hub")) {
      // The rim spins inside its hub.
      root = object; toRoot = object.matrixWorld.clone().invert(); chain = [];
    }
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) consider(mesh, root, toRoot, chain);
    const below = object === root ? chain : [...chain, object];
    for (const child of object.children) visit(child, root, toRoot, below);
  };

  function consider(mesh: THREE.Mesh, root: THREE.Object3D, toRoot: THREE.Matrix4, chain: THREE.Object3D[]) {
    const finish = mesh.material as Finish, g = mesh.geometry;
    if (Array.isArray(finish) || !finish || finish.name === "Spring enamel" || mesh.layers.mask !== 1) return;
    if ((mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
    if (!g.index || g.groups.length || Object.keys(g.morphAttributes).length) return;
    const { position, normal, color } = g.attributes;
    if (!position || !normal || (finish.vertexColors && !color)) return;
    if ((position as THREE.BufferAttribute).usage === THREE.DynamicDrawUsage) return;
    const driven = lod?.ranges(mesh);
    if (!driven && hooks.some(h => mesh[h] !== THREE.Object3D.prototype[h])) return;
    const levels = driven?.();
    if (!levels && (g.drawRange.start !== 0 || g.drawRange.count !== Infinity)) return;
    const frame = new THREE.Matrix4().multiplyMatrices(toRoot, mesh.matrixWorld);
    if (frame.determinant() <= 0) return;
    const id = identify(finish);
    if (id === undefined) return;
    const full = { start: 0, count: levels?.full ?? g.index.count };
    if (!g.boundingSphere) g.computeBoundingSphere();
    const bounds = g.boundingSphere!.clone().applyMatrix4(frame);
    const key = [root.id, signature(finish), finish.vertexColors ? color.itemSize : 3, mesh.receiveShadow,
      mesh.castShadow, mesh.castShadow ? (mesh.customDepthMaterial?.side ?? "") + (mesh.customDepthMaterial?.type ?? "") : "",
      mesh.renderOrder].join("|");
    let bin = bins.get(key);
    if (!bin) bins.set(key, bin = { root, parts: [] });
    bin.parts.push({
      mesh, finish, frame, slot: id, source: g, chain, shown: true, bounds,
      levels: [full, levels?.view[0] ?? full, levels?.view[1] ?? full], shadow: levels?.shadow ?? full,
    });
  }
  const toModel = model.matrixWorld.clone().invert();
  for (const child of model.children) visit(child, model, toModel, []);

  const batches: ReturnType<typeof build>[] = [];
  let warmed = false, cull = false;
  const frustum = new THREE.Frustum(), clip = new THREE.Matrix4();
  for (const { root, parts } of bins.values()) if (parts.length > 1) batches.push(build(root, parts));

  function build(root: THREE.Object3D, parts: Part[]) {
    const first = parts[0], width = first.finish.vertexColors ? first.source.attributes.color.itemSize : 3;
    let rows = 0;
    const table: number[] = [];
    const slotOf = parts.map(part => {
      const { color, emissive, emissiveIntensity, roughness, metalness } = part.finish;
      const row = [color.r, color.g, color.b, roughness, emissive.r * emissiveIntensity,
        emissive.g * emissiveIntensity, emissive.b * emissiveIntensity, metalness, part.slot, 0, 0, 0];
      for (let i = 0; i < rows; i++) if (row.every((v, k) => table[i * 12 + k] === v)) return i;
      table.push(...row);
      return rows++;
    });
    const data = new THREE.DataTexture(new Float32Array(table), 3, rows, THREE.RGBAFormat, THREE.FloatType);
    data.needsUpdate = true;

    // Copy only the vertices each part references.
    const maps = parts.map(part => {
      const index = part.source.index!, remap = new Int32Array(part.source.attributes.position.count).fill(-1);
      const used: number[] = [];
      for (const range of [...part.levels, part.shadow])
        for (let i = range.start; i < range.start + range.count; i++) {
          const v = index.getX(i);
          if (remap[v] < 0) { remap[v] = used.length; used.push(v); }
        }
      return { remap, used };
    });
    const total = maps.reduce((n, m) => n + m.used.length, 0);
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3);
    const col = new Float32Array(total * width).fill(1), slot = new Float32Array(total);
    const v = new THREE.Vector3(), normalMatrix = new THREE.Matrix3();
    const offsets: number[] = [];
    let at = 0;
    parts.forEach((part, p) => {
      offsets.push(at);
      const { position, normal, color } = part.source.attributes;
      normalMatrix.getNormalMatrix(part.frame);
      for (const i of maps[p].used) {
        v.fromBufferAttribute(position, i).applyMatrix4(part.frame).toArray(pos, at * 3);
        v.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize().toArray(nor, at * 3);
        if (part.finish.vertexColors) for (let c = 0; c < width; c++) col[at * width + c] = color.getComponent(i, c);
        slot[at++] = slotOf[p];
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(col, width));
    geometry.setAttribute("finishSlot", new THREE.BufferAttribute(slot, 1));

    const pick = (part: Part, l: number) => l < 3 ? part.levels[l] : part.shadow;
    const count = first.mesh.castShadow ? 4 : 3;
    const capacity = Array.from({ length: count }, (_, l) => parts.reduce((n, part) => n + pick(part, l).count, 0));
    const size = capacity.reduce((a, b) => a + b, 0);
    const faces = total < 65536 ? new Uint16Array(size) : new Uint32Array(size);
    const index = new THREE.BufferAttribute(faces, 1);
    geometry.setIndex(index);
    const ranges: Range[] = capacity.map(() => ({ start: 0, count: 0 }));
    const filled = capacity.map(() => false);
    let base = 0;
    capacity.forEach((n, l) => { ranges[l].start = base; base += n; });
    // Order parts by region of the body, so that the parts one view
    // sees form a few long runs.
    const cell = (p: number) => {
      const { center, radius } = parts[p].bounds;
      return radius > .9 ? -1 : Math.floor((center.x + 3) / .8) * 8 + Math.floor((center.z + 1.2) / .6) * 2 + (center.y > .7 ? 1 : 0);
    };
    const order = parts.map((_, p) => p).sort((a, b) => cell(a) - cell(b) || parts[a].bounds.center.x - parts[b].bounds.center.x);
    const spans = capacity.map(() => new Int32Array(parts.length + 1));
    const fill = (l: number) => {
      const span = spans[l];
      let o = ranges[l].start;
      for (let k = 0; k < order.length; k++) {
        span[k] = o;
        const p = order[k], part = parts[p];
        if (!part.shown) continue;
        const { start, count: n } = pick(part, l), src = part.source.index!.array, { remap } = maps[p], shift = offsets[p];
        for (let i = start; i < start + n; i++) faces[o++] = shift + remap[src[i]];
      }
      span[order.length] = o;
      ranges[l].count = o - ranges[l].start;
      filled[l] = true;
      return ranges[l];
    };
    const level = (l: number) => filled[l] ? ranges[l] : fill(l);
    fill(0);
    geometry.setDrawRange(0, ranges[0].count);
    geometry.computeBoundingSphere();

    const upload = (range: Range) => {
      index.addUpdateRange(range.start, Math.max(range.count, 1));
      index.needsUpdate = true;
    };
    const mesh = new THREE.Mesh(geometry, mergedFinish(first.finish, data));
    mesh.name = "Merged trim";
    mesh.castShadow = first.mesh.castShadow;
    mesh.receiveShadow = first.mesh.receiveShadow;
    mesh.renderOrder = first.mesh.renderOrder;
    mesh.customDepthMaterial = first.mesh.customDepthMaterial;
    mesh.matrixAutoUpdate = false;
    let moved = false;
    const select = (start: number, n: number) => {
      geometry.setDrawRange(start, n);
      moved = true;
    };
    // Respect the three-index warmup.
    const warming = () => {
      if (geometry.drawRange.start === 0 && geometry.drawRange.count === ranges[0].count) return false;
      warmed = true;
      return true;
    };
    const reset = () => {
      if (!moved) return;
      moved = false;
      geometry.setDrawRange(0, ranges[0].count);
    };
    mesh.onBeforeRender = (r, scene, view, _g, material, group) => {
      if (warming()) return;
      const l = (lod?.level ?? -1) + 1, fresh = !filled[l], range = level(l);
      if (fresh) upload(range);
      // From the seat or a mirror, much of the body lies outside the view.
      if (!cull || order.length <= 8) { select(range.start, range.count); return; }
      frustum.setFromProjectionMatrix(clip.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse).multiply(mesh.matrixWorld));
      const span = spans[l];
      let from = -1, to = -1;
      for (let k = 0; k < order.length; k++) {
        if (span[k] === span[k + 1] || !frustum.intersectsSphere(parts[order[k]].bounds)) continue;
        if (from < 0) from = span[k];
        else if (span[k] - to > 9000) {
          // Draw this run now and leave the last one to Three.
          mesh.modelViewMatrix.multiplyMatrices(view.matrixWorldInverse, mesh.matrixWorld);
          mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
          select(from, to - from);
          r.renderBufferDirect(view, scene, geometry, material, mesh, group as unknown as THREE.GeometryGroup);
          from = span[k];
        }
        to = span[k + 1];
      }
      if (from < 0) select(range.start, 0);
      else select(from, to - from);
    };
    mesh.onAfterRender = reset;
    if (mesh.castShadow) {
      mesh.onBeforeShadow = () => {
        if (warming()) return;
        const fresh = !filled[3], range = level(3);
        if (fresh) upload(range);
        select(range.start, range.count);
      };
      mesh.onAfterShadow = reset;
    }
    root.add(mesh);

    return {
      mesh, parts, data,
      sync() {
        let changed = false;
        for (const part of parts) {
          let shown = part.mesh.visible;
          for (let i = 0; shown && i < part.chain.length; i++) shown = part.chain[i].visible;
          if (shown !== part.shown) { part.shown = shown; changed = true; }
        }
        if (!changed) return;
        filled.fill(false);
        upload(fill(0));
        geometry.setDrawRange(0, ranges[0].count);
      },
    };
  }

  // Until warmup has uploaded the originals, draw both.
  let active: boolean | undefined;
  function set(on: boolean) {
    if (on === active) return;
    active = on;
    for (const { mesh, parts } of batches) {
      mesh.visible = on;
      for (const part of parts) part.mesh.layers.mask = on ? 0 : 1;
    }
  }
  return {
    merged: batches.reduce((n, b) => n + b.parts.length, 0),
    draws: batches.length,
    set,
    update(on: boolean, seated = false) {
      cull = seated;
      if (!warmed && active === undefined) {
        // Keep the originals alone in case warmup never comes.
        for (const { mesh } of batches) mesh.visible = false;
        return;
      }
      set(on);
      if (on) for (const batch of batches) batch.sync();
    },
    dispose() {
      set(false);
      for (const { mesh, data } of batches) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        mesh.material.dispose();
        data.dispose();
      }
    },
  };
}
