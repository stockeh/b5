import * as THREE from "three";
import type { Damage, Hit } from "../damage";
import type { Ground, VehicleState } from "../game";
import { compact } from "../assets";
import { secondRound } from "../round-switch";
import { cabinShade } from "./lead-cabin";
import { glassCommon, glassEnvSource } from "./lead-glsl";
import { hash, mapHit, type Load } from "./lead-impact";
import { splitPanes } from "./lead-panes";
import { MAX_STRIKES, paneKinds, strikeCauses, type DebrisBurst, type DebrisLight, type GlassModule, type PaneState, type Strike } from "./lead-types";
import { laminatedGlass } from "./laminated-glass";
import { temperedGlass } from "./tempered-glass";

// `?glass=0` restores the earlier line cracks.
export function glassEnabled() {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return query.get("glass") !== "0" && secondRound(query);
}

const vertexPars = /* glsl */ `
attribute vec3 glassCoord;
attribute vec3 glassRest;
varying vec3 vGlassCoord;
varying vec3 vGlassRest;
`;

const body = /* glsl */ `
{
  GlassIn g;
  g.pane = clamp(int(vGlassCoord.z + .5), 0, 7);
  vec4 info = glassPanes[g.pane * 4];
  vec4 ax = glassPanes[g.pane * 4 + 2], ay = glassPanes[g.pane * 4 + 3];
  g.size = max(info.xy, vec2(.01));
  g.kind = int(info.z + .5);
  g.side = info.w;
  g.p = vGlassCoord.xy;
  g.px = clamp(max(length(dFdx(g.p)), length(dFdy(g.p))), 1e-5, .05);
  g.edge = glassEdge(g, g.p);
  g.pos = carEye - vViewPosition * mat3(carView);
  g.rest = vGlassRest;
  vec3 facing = glassSafe(normal * mat3(carView), vec3(0, 1, 0));
  #ifdef FLIP_SIDED
    g.inside = 1.;
    g.n = -facing;
  #else
    g.inside = gl_FrontFacing ? 0. : 1.;
    g.n = gl_FrontFacing ? facing : -facing;
  #endif
  g.eye = glassSafe(carEye - g.pos, g.n);
  g.eyeLocal = vec3(dot(g.eye, ax.xyz), dot(g.eye, ay.xyz), dot(g.eye, g.n));
  g.sunLocal = vec3(dot(glassSun, ax.xyz), dot(glassSun, ay.xyz), dot(glassSun, g.n));
  g.beam = glassBeam;
  g.fill = glassFill;
  g.damage = ax.w;
  g.count = clamp(int(ay.w + .5), 0, GLASS_MAX_STRIKES);
  g.params = glassParams[g.pane];
  g.alpha = clamp(diffuseColor.a, 0., 1.);
  g.base = max(outgoingLight, vec3(0.)) * g.alpha;
#ifdef GLASS_STICKER
  // A sticker stays only where its glass does.
  g.base = vec3(0.); g.alpha = 1.;
  g.n = GLASS_STICKER_N;
  g.inside = dot(g.eye, g.n) < 0. ? 1. : 0.;
  g.eyeLocal.z = dot(g.eye, g.n); g.sunLocal.z = dot(glassSun, g.n);
  if (g.count > 0 && !(temperedGlass(g).alpha > .5)) discard;
#else
  if (g.count > 0) {
    GlassOut o;
    if (g.kind == GLASS_WINDSHIELD) o = laminatedGlass(g); else o = temperedGlass(g);
    uvec4 bits = floatBitsToUint(vec4(o.color, o.alpha)) & uvec4(0x7fffffffu);
    if (max(max(bits.x, bits.y), max(bits.z, bits.w)) < 0x7f800000u) {
      float a = clamp(o.alpha, 0., 1.);
      vec3 c = clamp(o.color, 0., 64.);
      if (a < .002 && max(c.r, max(c.g, c.b)) < 1e-4) discard;
      // The blend multiplies by alpha, so keep a floor under pure glow.
      a = max(a, .02);
      diffuseColor.a = a;
      outgoingLight = c / a;
    }
  }
#endif
}
`;

interface Tracked { hit: Hit; depth: number; strikes: (Strike | undefined)[]; }

export function glassRuntime(model: THREE.Group, window: THREE.Mesh, scene?: THREE.Object3D) {
  const geometry = window.geometry as THREE.BufferGeometry;
  const source = window.material as THREE.MeshStandardMaterial;
  const set = splitPanes(geometry);
  if (!set) return;
  const { panes, faces } = set;
  const road = source.blending === THREE.CustomBlending;
  const mobile = typeof matchMedia !== "undefined" && matchMedia(compact).matches;

  const light: DebrisLight = {
    beam: { value: new THREE.Vector3(1, 1, 1) },
    beamDir: { value: new THREE.Vector3(0, 1, 0) },
    fill: { value: new THREE.Vector3(.8, .8, .8) },
    car: { value: model.matrixWorld },
  };
  const modules: GlassModule[] = [
    laminatedGlass({ panes: panes.slice(0, 1), mobile, road, light }),
    temperedGlass({ panes: panes.slice(1), mobile, road, light }),
  ];
  const owner = (i: number) => modules[i ? 1 : 0];

  const states: PaneState[] = panes.map(pane => ({ pane, strikes: [], damage: 0, params: new THREE.Vector4() }));
  const paneData = new Float32Array(32 * 4), strikeData = new Float32Array(96 * 4), paramData = new Float32Array(8 * 4);
  panes.forEach((p, i) => {
    paneData.set([p.width, p.height, paneKinds.indexOf(p.kind), p.side], i * 16);
    set.rects[i].toArray(paneData, i * 16 + 4);
    p.axisX.toArray(paneData, i * 16 + 8);
    p.axisY.toArray(paneData, i * 16 + 12);
  });
  const uniforms: Record<string, THREE.IUniform> = {
    ...modules[0].uniforms, ...modules[1].uniforms,
    glassEdgeMap: { value: set.atlas },
    glassPanes: { value: paneData }, glassStrikes: { value: strikeData }, glassParams: { value: paramData },
    glassSun: { value: new THREE.Vector3(0, 1, 0) }, glassBeam: light.beam, glassFill: light.fill,
  };

  // Intact panes stay on the original program. Damaged ones move to a
  // second index list over the same bent vertices.
  const material = source.clone();
  const key = source.customProgramCacheKey();
  material.customProgramCacheKey = () => key + "/glass-damage";
  let probe: Record<string, THREE.IUniform> | undefined;
  const shared = (mobile ? "#define GLASS_MOBILE\n" : "") + "uniform vec3 glassSun, glassBeam, glassFill;\nvarying vec3 vGlassCoord;\nvarying vec3 vGlassRest;\n"
    + glassCommon + glassEnvSource;
  const header = shared + modules[0].glsl + "\n" + modules[1].glsl + "\n";
  material.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    probe = shader.uniforms;
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = vertexPars + shader.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\nvGlassCoord = glassCoord; vGlassRest = glassRest;");
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", () => header + "void main() {")
      .replace("#include <opaque_fragment>", () => body + "#include <opaque_fragment>");
  };

  const total = geometry.index!.count;
  const make = () => new THREE.BufferAttribute(new Uint16Array(total), 1).setUsage(THREE.DynamicDrawUsage);
  const whole = make(), broken = make();
  whole.array.set(geometry.index!.array);
  broken.array.set(faces[0]);
  geometry.setIndex(whole);
  const shell = new THREE.BufferGeometry();
  shell.setAttribute("position", geometry.attributes.position);
  shell.setAttribute("normal", geometry.attributes.normal);
  shell.setAttribute("glassCoord", new THREE.BufferAttribute(set.coords, 3));
  shell.setAttribute("glassRest", new THREE.BufferAttribute(Float32Array.from(geometry.attributes.position.array), 3));
  shell.setIndex(broken);
  shell.setDrawRange(0, 3);
  const overlay = new THREE.Mesh(shell, material);
  overlay.name = "Glass damage";
  overlay.renderOrder = window.renderOrder;
  overlay.frustumCulled = false;
  overlay.visible = false;
  overlay.onBeforeRender = () => { material.blendDstAlpha = source.blendDstAlpha; };
  window.add(overlay);

  // Heater wires leave with the rear glass. The sticker is replaced by a
  // copy clipped to the glass that survives.
  const attached: THREE.Object3D[] = [];
  const stickers: THREE.Mesh[] = [];
  model.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    const name = (o.material as THREE.Material).name;
    if (name === "B5 defrost_lines" || name === "Window vinyl") attached.push(o);
  });
  model.updateWorldMatrix(true, true);
  for (const o of attached as THREE.Mesh[]) {
    const m = o.material as THREE.MeshStandardMaterial, g = o.geometry as THREE.BufferGeometry, rear = panes[1];
    if (m.name !== "Window vinyl" || !g.index || !m.isMeshStandardMaterial) continue;
    const toCar = model.matrixWorld.clone().invert().multiply(o.matrixWorld);
    const pos = g.attributes.position, c = new Float32Array(pos.count * 3), rest = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toCar).toArray(rest, 3 * i);
      v.sub(rear.origin);
      c.set([v.dot(rear.axisX), v.dot(rear.axisY), 1], 3 * i);
    }
    const copy = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(g.attributes)) copy.setAttribute(name, a);
    copy.setAttribute("glassCoord", new THREE.BufferAttribute(c, 3));
    copy.setAttribute("glassRest", new THREE.BufferAttribute(rest, 3));
    copy.setIndex(g.index);
    const clipped = m.clone(), base = m.customProgramCacheKey();
    clipped.customProgramCacheKey = () => base + "/glass-sticker";
    clipped.onBeforeCompile = (shader, renderer) => {
      m.onBeforeCompile(shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.uniforms.bodyFrame ??= { value: model.matrixWorld };
      shader.vertexShader = vertexPars + shader.vertexShader.replace("#include <begin_vertex>",
        "#include <begin_vertex>\nvGlassCoord = glassCoord; vGlassRest = glassRest;");
      let f = shader.fragmentShader;
      if (!f.includes("vec3 carEye")) f = (f.includes("bodyFrame") ? "" : "uniform mat4 bodyFrame;\n") + f.replace("void main() {",
        "void main() {\nmat4 carView=viewMatrix*bodyFrame;\nvec3 carEye=(cameraPosition-bodyFrame[3].xyz)*mat3(bodyFrame);");
      shader.fragmentShader = f
        .replace("void main() {", () => `#define GLASS_STICKER\n#define GLASS_STICKER_N vec3(${rear.normal.toArray().map(x => x.toFixed(5)).join(",")})\n` + shared + modules[1].glsl + "\nvoid main() {")
        .replace("#include <opaque_fragment>", () => body + "#include <opaque_fragment>");
    };
    const twin = new THREE.Mesh(copy, clipped);
    twin.name = "Glass sticker";
    twin.receiveShadow = o.receiveShadow;
    twin.frustumCulled = false;
    twin.visible = false;
    twin.position.copy(o.position); twin.quaternion.copy(o.quaternion); twin.scale.copy(o.scale);
    o.parent!.add(twin);
    stickers.push(twin);
  }
  const cabin = cabinShade(model);
  let exposed = 0;

  const debris = modules.flatMap(m => m.debris ? [m.debris] : []);
  const stage = new THREE.Group();
  stage.name = "Glass debris";
  for (const d of debris) {
    d.object.traverse(o => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (!m || Array.isArray(m)) return;
      o.castShadow = false;
      if (!o.name.startsWith("Glass debris")) o.name = "Glass debris " + o.name;
      if (!road) return;
      if (m.transparent) {
        if (m.blending !== THREE.CustomBlending) {
          if (m.blending === THREE.AdditiveBlending) { m.blendSrc = THREE.SrcAlphaFactor; m.blendDst = THREE.OneFactor; }
          m.blending = THREE.CustomBlending;
        }
        m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor;
      } else { m.blending = THREE.NoBlending; m.opacity = 0; }
    });
    stage.add(d.object);
  }
  stage.visible = false;
  if (debris.length) scene?.add(stage);

  let sun: THREE.DirectionalLight | undefined, sky: THREE.HemisphereLight | undefined, sought = false;
  const inverse = new THREE.Matrix3(), spot = new THREE.Vector3();
  function relight() {
    if (!sought && scene) {
      sought = true;
      for (const o of scene.children) {
        if (!sun && o instanceof THREE.DirectionalLight) sun = o;
        if (!sky && o instanceof THREE.HemisphereLight) sky = o;
      }
    }
    if (sun) {
      const open = (probe?.carSun?.value as THREE.Vector2 | undefined)?.x ?? 1;
      light.beam.value.set(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity * open);
      light.beamDir.value.subVectors(sun.position, sun.target.position);
      if (light.beamDir.value.lengthSq() < 1e-8) light.beamDir.value.set(0, 1, 0);
      light.beamDir.value.normalize();
    }
    const env = (scene as THREE.Scene | undefined)?.environmentIntensity ?? 1;
    const fill = probe?.carFill?.value as THREE.Vector3 | undefined;
    if (fill) light.fill.value.copy(fill);
    else {
      light.fill.value.setScalar(.9 * env);
      if (sky) light.fill.value.add(spot.set(sky.color.r, sky.color.g, sky.color.b).multiplyScalar(sky.intensity));
    }
    inverse.setFromMatrix4(model.matrixWorld).transpose();
    (uniforms.glassSun.value as THREE.Vector3).copy(light.beamDir.value).applyMatrix3(inverse).normalize();
  }

  let shown = 0;
  function partition() {
    let mask = 0;
    for (let i = 0; i < 8; i++) if (states[i].strikes.length) mask |= 1 << i;
    if (mask === shown) return;
    shown = mask;
    let a = 0, b = 0;
    for (let i = 0; i < 8; i++) {
      if (mask & (1 << i)) { broken.array.set(faces[i], b); b += faces[i].length; }
      else { whole.array.set(faces[i], a); a += faces[i].length; }
    }
    whole.needsUpdate = broken.needsUpdate = true;
    geometry.setDrawRange(0, a);
    shell.setDrawRange(0, Math.max(b, 3));
    overlay.visible = b > 0;
    for (const o of attached) o.visible = !(mask & 2);
    for (const o of stickers) o.visible = !!(mask & 2);
    exposed = mask & ~1;
    if (!exposed) cabin.amount.value = 0;
  }

  function write(i: number, clock: number) {
    const s = states[i];
    paneData[i * 16 + 11] = s.damage;
    paneData[i * 16 + 15] = s.strikes.length;
    s.params.toArray(paramData, i * 4);
    for (let j = 0; j < s.strikes.length; j++) {
      const k = s.strikes[j], o = (i * MAX_STRIKES + j) * 12;
      strikeData[o] = k.x; strikeData[o + 1] = k.y; strikeData[o + 2] = k.severity;
      strikeData[o + 3] = strikeCauses.indexOf(k.cause);
      strikeData[o + 4] = k.seed; strikeData[o + 5] = Math.max(0, clock - k.time);
      strikeData[o + 6] = k.dirX; strikeData[o + 7] = k.dirY;
      strikeData[o + 8] = k.push; strikeData[o + 9] = k.speed;
    }
  }

  let current: Damage | undefined;
  const tracked: Tracked[] = [];
  const loads: Load[] = [];
  const pending: { pane: number; hit: Hit }[] = [];
  let hidden = false;

  function clear() {
    for (const s of states) { s.strikes.length = 0; s.damage = 0; s.params.set(0, 0, 0, 0); }
    for (let i = 0; i < 8; i++) write(i, 0);
    tracked.length = pending.length = 0;
    for (const m of modules) { m.reset?.(); m.debris?.reset(); }
    stage.visible = false;
    current = undefined;
    hidden = false;
    partition();
  }

  function apply(t: Tracked, l: Load, clock: number) {
    const s = states[l.pane], id = l.pane * 8 + l.slot;
    let strike = t.strikes[id];
    if (!strike) {
      if (l.pane && s.strikes.length) return;
      if (!l.pane) {
        // A second blow on an existing break deepens it.
        strike = s.strikes.find(k => Math.hypot(k.x - l.x, k.y - l.y) < .12);
        if (!strike && s.strikes.length >= MAX_STRIKES)
          strike = s.strikes.reduce((a, b) => Math.hypot(a.x - l.x, a.y - l.y) < Math.hypot(b.x - l.x, b.y - l.y) ? a : b);
      }
      if (!strike) {
        strike = { x: l.x, y: l.y, severity: l.severity, cause: l.cause, seed: hash(t.hit.x + t.hit.z * 1.7, id + s.strikes.length),
          time: clock, dirX: l.dirX, dirY: l.dirY, push: l.push, speed: t.hit.speed };
        s.strikes.push(strike);
        if (owner(l.pane).debris) pending.push({ pane: l.pane, hit: t.hit });
      } else strike.severity = Math.min(1, Math.max(strike.severity, l.severity) + .1 * l.severity);
      t.strikes[id] = strike;
    } else if (l.severity > strike.severity) strike.severity = l.severity;
    else return;
    let left = 1;
    for (const k of s.strikes) left *= 1 - .8 * k.severity;
    s.damage = l.pane ? 1 : 1 - left;
    owner(l.pane).onStrike?.(s, strike);
    write(l.pane, clock);
  }

  function update(hits: Hit[], damage?: Damage) {
    if (damage && current && damage !== current) clear();
    current = damage ?? current;
    hidden = false;
    const clock = damage?.clock ?? 0;
    for (const hit of hits) {
      const depth = Math.max(hit.depth, (hit as Hit & { target?: number }).target ?? 0);
      let t = tracked.find(e => e.hit === hit);
      if (t && depth <= t.depth) continue;
      if (!t) tracked.push(t = { hit, depth, strikes: [] });
      t.depth = depth;
      mapHit(hit, depth, panes, loads);
      // Late joins date the break to the impact itself.
      const at = damage && hit.depth >= depth ? Math.min(clock, hit.time + .03) : clock;
      for (const l of loads) apply(t, l, at);
    }
    partition();
    for (let i = 0; i < 8; i++) if (states[i].strikes.length) write(i, clock);
  }

  // The home screen borrows the car. Keep the damage for resuming.
  function hide() {
    if (!tracked.length || hidden) return;
    hidden = true;
    overlay.visible = stage.visible = false;
    let a = 0;
    for (const f of faces) { whole.array.set(f, a); a += f.length; }
    whole.needsUpdate = true;
    geometry.setDrawRange(0, a);
    for (const o of attached) o.visible = true;
    for (const o of stickers) o.visible = false;
    cabin.amount.value = 0;
    shown = -1;
  }

  const burst: DebrisBurst = {
    pane: panes[0], strike: undefined as unknown as Strike, toWorld: new THREE.Matrix4(),
    velocity: new THREE.Vector3(), after: new THREE.Vector3(), inward: new THREE.Vector3(),
    groundY: 0, groundNormal: new THREE.Vector3(0, 1, 0),
  };
  function release(pane: number, hit: Hit, state: { vx: number; vy: number; vz: number }, ground: Ground) {
    const s = states[pane];
    burst.pane = s.pane; burst.strike = s.strikes[0];
    burst.toWorld.copy(model.matrixWorld);
    burst.velocity.set(hit.vx, hit.vy, hit.vz);
    burst.after.set(state.vx, state.vy, state.vz);
    burst.inward.set(hit.nx, 0, hit.nz).transformDirection(model.matrixWorld);
    s.pane.surface(s.pane.width / 2, s.pane.height / 2, spot).applyMatrix4(model.matrixWorld);
    const bed = ground(spot.x, spot.z);
    burst.groundY = bed.height;
    burst.groundNormal.set(-(bed.slopeX ?? 0), 1, -(bed.slopeZ ?? 0)).normalize();
    owner(pane).debris!.burst(burst);
  }

  function frame(state: VehicleState, ground: Ground) {
    const damage = state.damage;
    if (!damage?.hits.length || damage !== current) return hide();
    if (hidden) { hidden = false; partition(); }
    if (!shown) return;
    model.updateWorldMatrix(true, false);
    relight();
    for (let i = 0; i < 8; i++) {
      const s = states[i];
      if (!s.strikes.length) continue;
      owner(i).onFrame?.(s, damage.clock);
      write(i, damage.clock);
    }
    if (exposed) {
      let age = 0;
      for (let i = 1; i < 8; i++) if (exposed & (1 << i)) age = Math.max(age, damage.clock - states[i].strikes[0].time);
      cabin.amount.value = probe?.drivingSeat?.value ? 0 : THREE.MathUtils.smoothstep(age, .05, .6);
    }
    if (!debris.length) return;
    // One release per frame keeps several panes failing together cheap.
    const next = pending.shift();
    if (next) release(next.pane, next.hit, state, ground);
    let any = false;
    for (const d of debris) { d.object.visible = d.update(damage.clock); any ||= d.object.visible; }
    stage.visible = any;
  }

  // Run the impact path once so the first crash finds it compiled.
  for (const side of ["front", "rear", "left"] as const) {
    const end = side !== "left";
    const hit = { side, x: end ? (side === "front" ? -2.2 : 2.2) : -.3, y: .43, z: end ? .4 : .86, nx: end ? 1 : 0, nz: end ? 0 : -1,
      width: .8, speed: 20, energy: 1, depth: .9, time: 0, vx: 0, vy: 0, vz: 0 };
    update([hit]);
  }
  const floor: Ground = () => ({ height: model.matrixWorld.elements[13], surface: "asphalt", wetness: 0 });
  for (let i = 0; i < 3; i++) for (const { pane, hit } of pending) release(pane, hit, { vx: 0, vy: 0, vz: 0 }, floor);
  clear();

  return {
    states, overlay, update, frame,
    reset: hide,
    dispose() {
      clear();
      overlay.removeFromParent();
      stage.removeFromParent();
      for (const m of modules) { m.debris?.dispose(); m.dispose?.(); }
      shell.dispose();
      cabin.dispose();
      for (const o of stickers) { o.removeFromParent(); o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
      material.dispose();
      set.atlas.dispose();
    },
  };
}
