import * as THREE from "three";
import type { DebrisBurst, GlassContext, GlassDebris } from "./lead-types";
import { cabinHeight } from "./tempered-cabin";
import { decalHold } from "./tempered-decal";
import { holdDepth, maxHold, releaseTime, tileOffset } from "./tempered-collapse";
import { clumpCount, tile, type DiceField } from "./tempered-pattern";
import { diceGlsl } from "./tempered-shader";

// Loose tempered glass. Every trajectory is solved once at release and
// evaluated in the vertex shader, so a frame costs one uniform write.
//
// Each instance is one flat card. In flight it shows an interlocked clump
// of granules; on landing the clump bursts into a scatter of loose dice.

const stride = 20; // five vec4 per instance
const G = 9.81;

const vertex = /* glsl */ `
attribute vec4 a0; // start xyz, release time
attribute vec4 a1; // velocity xyz, flight time
attribute vec4 a2; // bounce velocity xyz, bounce time
attribute vec4 a3; // radius, seed, frame (0 world, 1 car, 2 car outside), spin
attribute vec4 a4; // initial normal xyz, heater phase (<0 none)
uniform float tmpClock;
uniform mat4 tmpCar;
uniform vec3 tmpAnchor;
uniform vec3 tmpBeam, tmpBeamDir, tmpFill;
uniform float tmpView;
varying vec2 vUv;
varying vec4 vInfo;   // seed, landed, radius, px
varying vec3 vLight;  // diffuse light on the card
varying vec3 vGlint;
varying vec3 vMisc;   // heater phase, facing, outside
varying vec3 vSheen;

vec3 tmpRot(vec3 v, vec3 k, float a) {
  float c = cos(a), s = sin(a);
  return v * c + cross(k, v) * s + k * dot(k, v) * (1. - c);
}

void main() {
  float t = tmpClock - a0.w;
  if (t < 0. || a3.x <= 0.) { gl_Position = vec4(2., 2., 2., 1.); vUv = vec2(0.); vInfo = vec4(0.); vLight = vGlint = vSheen = vec3(0.); vMisc = vec3(0.); return; }
  float seed = a3.y;
  float t1 = min(t, a1.w);
  vec3 p = a0.xyz + a1.xyz * t1;
  p.y -= 4.905 * t1 * t1;
  float t2 = clamp(t - a1.w, 0., a2.w);
  p += a2.xyz * t2;
  p.y -= 4.905 * t2 * t2;
  bool landed = t >= a1.w;
  float rest = clamp(t2 / max(a2.w, 1e-3), 0., 1.);

  vec3 n0 = a4.xyz;
  vec3 axis = normalize(vec3(sin(seed * 91.7), cos(seed * 47.3) * .6 + .1, sin(seed * 13.1 + 1.)));
  float ang = a3.w * t1;
  vec3 n = tmpRot(n0, axis, ang);
  vec3 ref = abs(n0.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.);
  vec3 tx = tmpRot(normalize(cross(ref, n0)), axis, ang);
  float radius = a3.x;
  if (landed) {
    float yaw = seed * 6.2831;
    tx = vec3(cos(yaw), 0., sin(yaw));
    n = vec3(0., 1., 0.);
    // The clump spreads as it bursts.
    float grow = 1. - (1. - rest) * (1. - rest);
    radius += (a3.z < .5 ? radius * 1.3 + .016 : radius * 1.1 + .008) * grow;
    p.y += .003 + .003 * seed;
  }
  vec3 ty = cross(n, tx);
  vec3 w = p + (tx * position.x + ty * position.y) * radius;
  bool car = a3.z > .5;
  if (car) { w = (tmpCar * vec4(w, 1.)).xyz; n = mat3(tmpCar) * n; }
  else w += tmpAnchor;

  vec4 mv = viewMatrix * vec4(w, 1.);
  gl_Position = projectionMatrix * mv;
  float px = max(-mv.z, .05) * 2. / (projectionMatrix[1][1] * tmpView);
  vUv = position.xy;
  vInfo = vec4(seed, landed ? 1. : 0., radius, px);
  vMisc.x = a4.w;
  vMisc.z = a3.z < .5 ? 1. : 0.;

  vec3 eye = normalize(cameraPosition - w);
  if (dot(n, eye) < 0.) n = -n;
  float cabin = (a3.z > .5 && a3.z < 1.5) ? .8 : 1.;
  float ndl = abs(dot(n, tmpBeamDir));
  vLight = (tmpFill * cabin + tmpBeam * (.3 + .7 * ndl) * cabin) * .3183;
  vec3 r = reflect(-eye, n);
  float facing = clamp(dot(n, eye), 0., 1.);
  vMisc.y = facing;
  float om = 1. - facing;
  float fres = .06 + .94 * om * om * om * om;
  vSheen = tmpFill * .3183 * cabin * mix(.35, 1.3, smoothstep(-.3, .5, r.y)) * (.35 + fres * 2.);
  float sd = max(0., dot(r, tmpBeamDir));
  float back = max(0., -dot(eye, tmpBeamDir));
  vGlint = tmpBeam * cabin * (pow(sd, 40.) * 1.5 + back * back * back * .15 + .02);
}
`;

const fragment = (coverage: number) => /* glsl */ `
${diceGlsl}
varying vec2 vUv;
varying vec4 vInfo;
varying vec3 vLight;
varying vec3 vGlint;
varying vec3 vMisc;
varying vec3 vSheen;

float tmpH(vec2 c) {
  vec3 q = fract(vec3(c.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  float seed = vInfo.x, landed = vInfo.y, radius = vInfo.z, px = vInfo.w;
  vec2 m = vUv * radius;
  float rr = length(vUv);
  vec3 green = vec3(.84, .96, .95);
  vec3 color; float alpha;

  if (landed < .5) {
    vec2 q = (m * .8 + seed * vec2(3.7, 9.1)) / tmpTile;
    float lod = tmpLod(px * .8);
    vec4 d = textureLod(tmpDice, q, lod);
    float resolved = 1. - smoothstep(.4, 1.4, px / tmpGrain);
    // Angular outline: an irregular polygon, nibbled along block borders.
    float a = atan(vUv.y, vUv.x + 1e-5) + seed * 6.2831;
    float sides = 5. + floor(fract(seed * 7.3) * 3.);
    float seg = 6.2831853 / sides;
    float k = floor(a / seg);
    float rk = .62 + .36 * tmpH(vec2(mod(k, sides), seed * 91.));
    float poly = rk * cos(seg * .5) / max(.5, cos(mod(a, seg) - seg * .5));
    poly = min(poly, .97) + (d.g - .5) * .12 * resolved;
    float aa = max(.03, px / radius);
    float mask = 1. - smoothstep(poly - aa, poly + aa * .5, rr);
    if (mask < .02) discard;
    float crack = tmpCrack(d.r * .5, .09, px * .8, ${coverage.toFixed(4)});
    crack = clamp(crack * (1.3 + 1.5 * (1. - vMisc.y)), 0., 1.);
    float rim = smoothstep(poly - max(.12, aa * 1.5), poly, rr);
    float vary = mix(1., .5 + 1. * d.b, resolved);
    float glint = mix(.12, step(.86, d.g) * 3., resolved);
    float small = 1. - smoothstep(.008, .016, radius);
    float cover = clamp(crack * .8 + rim * .45 + .06 + .3 * small, 0., 1.);
    vec3 body = vSheen * .5 + vec3(.004, .006, .008) * vLight;
    color = body * (1. - cover) + (vLight * .75 * vary + vGlint * .5) * green * cover + vGlint * glint * .6;
    alpha = mix(.4, .85, cover);
    if (vMisc.x >= 0.) {
      float wire = abs(fract((m.y + vMisc.x) / .0475) - .5) * .0475;
      float w = (1. - smoothstep(.0006, .0006 + px, wire)) * min(1., .0012 / px);
      color = mix(color, vLight * vec3(.16, .075, .06), w * .8);
    }
    color *= mask; alpha *= mask;
  } else {
    // Loose dice scattered around the landing point, densest at the centre.
    float outside = vMisc.z;
    float pitch = mix(.011, .013, outside);
    vec2 g = m / pitch + seed * 31.;
    vec2 id = floor(g);
    float h = tmpH(id), h2 = tmpH(id + 17.3), h3 = tmpH(id + 41.9);
    float fall = 1. - smoothstep(0., 1., rr);
    float density = .7 * fall * fall + mix(.08, .1, outside) * fall;
    vec2 o = (vec2(h2, h3) - .5) * .36;
    vec2 l = fract(g) - .5 - o;
    float ca = cos(h * 40.), sa = sin(h * 40.);
    l = mat2(ca, sa, -sa, ca) * l;
    float sz = .18 + .14 * h2;
    vec2 b = abs(l);
    float box = max(max(b.x - sz, b.y - sz * (.65 + .45 * h3)), (b.x + b.y) * .72 - sz * 1.02);
    float aa = px / pitch;
    float on = step(h, density);
    float chip = (1. - smoothstep(-aa * .5, aa * .5 + .02, box)) * on;
    float halo = (1. - smoothstep(0., .12, box)) * on * (1. - chip);
    float far = smoothstep(.2, .7, aa);
    float mean = density * mix(.34, .4, outside);
    float cov = mix(chip, mean, far);
    float shade = mix(halo * .45, mean * .45, far);
    if (cov + shade < .01) discard;
    float facet = clamp(.5 + l.x * 2.5 + l.y * 1.5, 0., 1.);
    float edgeLit = smoothstep(-.07, 0., box);
    float spark = step(mix(.92, .89, outside), fract(h3 * 13.7 + vMisc.y * 4.));
    vec3 lit = (vLight * (.3 + .7 * facet * (.5 + h2) + .5 * edgeLit) + vSheen * (.5 + 1. * h3)) * green
      + (vGlint * 8. + vLight * 2.2) * spark;
    float twinkle = step(mix(.96, .93, outside), tmpH(floor(m / max(px * 1.5, .01)) + seed * 7. + floor(vMisc.y * 40.)));
    lit = mix(lit, (vLight * .7 + vSheen * .8) * green + vGlint * .8 + (vGlint * 6. + vLight * 2.) * twinkle, far);
    alpha = min(1., cov * mix(.85, 1., outside));
    color = lit * alpha;
    alpha += shade * (1. - alpha);
  }
  alpha = clamp(alpha, .02, 1.);
  gl_FragColor = vec4(clamp(color / alpha, 0., 32.), alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb *= alpha;
}
`;

export function temperedDebris(ctx: GlassContext, field: DiceField): GlassDebris {
  const capacity = ctx.mobile ? 1200 : 3200;
  const share = ctx.mobile ? 320 : 760;
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const data = new Float32Array(capacity * stride);
  const buffer = new THREE.InstancedInterleavedBuffer(data, stride, 1);
  buffer.setUsage(THREE.DynamicDrawUsage);
  for (let i = 0; i < 5; i++) geometry.setAttribute("a" + i, new THREE.InterleavedBufferAttribute(buffer, 4, i * 4));
  geometry.instanceCount = 1;

  const anchor = new THREE.Vector3();
  const material = new THREE.ShaderMaterial({
    name: "Tempered glass debris",
    vertexShader: vertex, fragmentShader: fragment(field.coverage),
    uniforms: {
      tmpClock: { value: 0 }, tmpCar: ctx.light.car, tmpAnchor: { value: anchor },
      tmpBeam: ctx.light.beam, tmpBeamDir: ctx.light.beamDir, tmpFill: ctx.light.fill,
      tmpDice: { value: field.dice }, tmpView: { value: 900 },
    },
    side: THREE.DoubleSide, forceSinglePass: true,
    transparent: true, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "Tempered glass debris";
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.matrixAutoUpdate = false;
  const view = new THREE.Vector4();
  mesh.onBeforeRender = renderer => {
    renderer.getCurrentViewport(view);
    material.uniforms.tmpView.value = Math.max(64, view.w);
  };

  // Clumps of each pane, listed once: x, y, edge, r1, r2, car xyz, film.
  const K = 9;
  const tables: Float32Array[] = [];
  const off = [0, 0], tmp = new THREE.Vector3();
  for (const pane of ctx.panes) {
    tileOffset(pane.index, off);
    const list: number[] = [];
    for (let tj = 0; tj * tile - off[1] < pane.height; tj++) for (let ti = 0; ti * tile - off[0] < pane.width; ti++)
      for (let k = 0; k < clumpCount; k++) {
        const x = field.centers[2 * k] + ti * tile - off[0], y = field.centers[2 * k + 1] + tj * tile - off[1];
        const edge = pane.edge(x, y);
        if (edge <= .004) continue;
        pane.surface(x, y, tmp);
        list.push(x, y, edge, field.values[2 * k], field.values[2 * k + 1], tmp.x, tmp.y, tmp.z,
          pane.kind === "rear" ? decalHold(tmp.x, tmp.z) * .9 : 0);
      }
    tables[pane.index] = Float32Array.from(list);
  }

  let used = 0, cursor = 0, anchored = false, state = 1;
  const rnd = () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  const inv = new THREE.Matrix4();

  function burst(b: DebrisBurst) {
    const pane = b.pane, s = b.strike;
    const table = tables[pane.index];
    if (!table) return;
    const m = b.toWorld.elements;
    if (!anchored) { anchor.set(m[12], m[13], m[14]); anchored = true; }
    const im = inv.copy(b.toWorld).invert().elements;
    // Momentum the glass keeps through the pulse, in car space.
    let rx = b.velocity.x - b.after.x, ry = b.velocity.y - b.after.y, rz = b.velocity.z - b.after.z;
    const rs = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (rs > 30) { rx *= 30 / rs; ry *= 30 / rs; rz *= 30 / rs; }
    const lx0 = im[0] * rx + im[4] * ry + im[8] * rz, lz0 = im[2] * rx + im[6] * ry + im[10] * rz;
    const wx0 = b.after.x + rx * .05, wy0 = b.after.y + ry * .05, wz0 = b.after.z + rz * .05;

    state = (Math.imul(Math.floor(s.seed * 1e6) + pane.index * 7919, 2654435761) | 0) || 1;
    rnd(); rnd();
    const sev = Math.min(1, Math.max(0, s.severity));
    const hard = s.cause === "object" ? 1 : 0;
    const rear = pane.kind === "rear", side = pane.side;
    const nx = pane.normal.x, ny = pane.normal.y, nz = pane.normal.z;
    const axx = pane.axisX.x, axy = pane.axisX.y, axz = pane.axisX.z;
    const ayx = pane.axisY.x, ayy = pane.axisY.y, ayz = pane.axisY.z;
    const wnx = m[0] * nx + m[4] * ny + m[8] * nz, wny = m[1] * nx + m[5] * ny + m[9] * nz, wnz = m[2] * nx + m[6] * ny + m[10] * nz;
    const kick = s.push * (.3 + 1.5 * sev * (.4 + .6 * Math.max(hard, Math.abs(s.push))));
    const spreadK = .15 + .55 * sev;
    const spillK = s.push > .3 ? .2 : .36;
    const clumps = table.length / K;
    const budget = Math.min(share, Math.round(capacity * (rear ? .3 : pane.kind === "quarter" ? .06 : .2)));
    const per = Math.max(.5, budget / Math.max(1, clumps));

    // Ground plane through the point under the pane.
    pane.surface(pane.width / 2, pane.height / 2, tmp).applyMatrix4(b.toWorld);
    const gx = tmp.x, gz = tmp.z, gy0 = b.groundY;
    const gn = b.groundNormal, gny = Math.max(.5, gn.y), sx = -gn.x / gny, sz = -gn.z / gny;
    const ox = anchor.x, oy = anchor.y, oz = anchor.z;

    for (let q = 0; q < table.length; q += K) {
      const x = table[q], y = table[q + 1], edge = table[q + 2];
      const cx = table[q + 5], cy = table[q + 6], cz = table[q + 7], film = table[q + 8];
      if ((edge < maxHold || film > 0) && edge < holdDepth(pane, s, x, y) + film) continue;
      const t0 = s.time + releaseTime(pane, s, x, y, edge, table[q + 3], table[q + 4]);
      const count = (per + rnd()) | 0;
      const dx = x - s.x, dy = y - s.y, dist = Math.sqrt(dx * dx + dy * dy) + 1e-3;
      const near = 1 / (1 + dist * dist * 12);
      const push = -kick * (.35 + 1.1 * near);
      const sp = spreadK * (.4 + near) / dist;
      const ex = dx * sp, ey = dy * sp;
      const carry = .01 + .03 * rnd();
      let vx = nx * push + axx * ex + ayx * ey + lx0 * carry;
      let vy = ny * push + (axy * ex + ayy * ey) * .6 + .15 * rnd();
      let vz = nz * push + axz * ex + ayz * ey + lz0 * carry;
      vx = vx < -1.5 ? -1.5 : vx > 1.5 ? 1.5 : vx;
      vz = vz < -2.5 ? -2.5 : vz > 2.5 ? 2.5 : vz;
      if (rear) { vx = Math.min(.8, vx * .6); vz *= .6; vy = Math.min(vy, .5); }
      const heater = rear ? ((((cx - 1.04 + .09 * cz * cz) * 23) % 1 + 1) % 1) * .0475 : -1;
      const clumpOut = rnd() < spillK;
      const h0 = cabinHeight(cx, cz);

      for (let n = 0; n < count; n++) {
        const first = n === 0;
        const jit = first ? .12 : .35 + .6 * sev;
        let ux = vx + (rnd() - .5) * jit, uy = vy + (rnd() - .3) * jit, uz = vz + (rnd() - .5) * jit;
        let inside = true;
        if (!rear) {
          // The inward lean drops most glass into the cabin; some spills out.
          if (first ? clumpOut : rnd() < spillK) {
            inside = false;
            const r = rnd();
            uz = side * (.55 + .9 * r * r * (.6 + sev));
            ux *= .5;
          } else if (uz * side > -.1) uz = -side * (.1 + .5 * rnd());
        } else if (!first && rnd() < .05) { ux += .6 + .8 * rnd(); uy += .4 * rnd(); }
        const whole = first && rnd() < .5;
        const rr = rnd();
        const radius = whole ? .009 + .011 * rr : .0035 + .006 * rr * rr;
        const delay = t0 + (first ? 0 : rnd() * .05);
        const seed = rnd(), spin = (rnd() - .5) * (whole ? 14 : 40) * (.5 + sev);
        let px = cx + (rnd() - .5) * .02, py = cy + (rnd() - .5) * .015, pz = cz + (rnd() - .5) * .01;
        let t1 = 0, bx = 0, by = 0, bz = 0, frame = 0;

        if (inside) {
          let h = h0;
          let drop = py - h; if (drop < 0) drop = 0;
          t1 = (uy + Math.sqrt(uy * uy + 2 * G * drop)) / G;
          let lx = px + ux * t1, lz = pz + uz * t1;
          if (!rear || lx < 1.62) {
            // Doors, dash and seat backs stop flying glass.
            const lim = lx > 1.15 ? .55 : .66;
            if (rear) { if (lz > lim || lz < -lim) lz = (lz < 0 ? -lim : lim) * (.9 + .1 * rnd()); }
            else {
              const o = lz * side;
              if (o > .68) lz = side * (.5 + .16 * rnd());
              else if (o < -lim) lz = -side * lim * (.85 + .15 * rnd());
            }
            if (lx < -.5) lx = -.5 + .1 * rnd();
          }
          h = cabinHeight(lx, lz);
          if (h > py - .01) { lx = px + (lx - px) * .3; lz = pz + (lz - pz) * .3; h = cabinHeight(lx, lz); }
          if (h <= 0 || lx > 2.05) inside = false;
          else {
            if (h > py - .005) h = py - .005;
            drop = py - h;
            t1 = (uy + Math.sqrt(uy * uy + 2 * G * drop)) / G;
            if (t1 < .02) t1 = .02;
            ux = (lx - px) / t1; uz = (lz - pz) / t1;
            uy = (.5 * G * t1 * t1 - drop) / t1;
            frame = lx > 1.64 ? 2 : 1;
            const soft = frame === 1 && h < .9;
            by = soft ? .2 + .3 * rnd() : .45 + .6 * rnd();
            const t2 = 2 * by / G, keep = soft ? .08 : .25;
            bx = ux * keep + (rnd() - .5) * .5; bz = uz * keep + (rnd() - .5) * .5;
            const dh = cabinHeight(lx + bx * t2, lz + bz * t2) - h;
            if (dh > .03 || dh < -.03) { bx = 0; bz = 0; }
          }
        }
        let mx = nx, my = ny, mz = nz;
        if (!inside) {
          const X = m[0] * px + m[4] * py + m[8] * pz + m[12];
          const Y = m[1] * px + m[5] * py + m[9] * pz + m[13];
          const Z = m[2] * px + m[6] * py + m[10] * pz + m[14];
          const VX = m[0] * ux + m[4] * uy + m[8] * uz + wx0;
          const VY = m[1] * ux + m[5] * uy + m[9] * uz + wy0;
          const VZ = m[2] * ux + m[6] * uy + m[10] * uz + wz0;
          let drop = Y - gy0; if (drop < 0) drop = 0;
          t1 = (VY + Math.sqrt(VY * VY + 2 * G * drop)) / G;
          const gy = gy0 + sx * (X + VX * t1 - gx) + sz * (Z + VZ * t1 - gz);
          drop = Y - gy; if (drop < 0) drop = 0;
          t1 = (VY + Math.sqrt(VY * VY + 2 * G * drop)) / G;
          if (t1 < .02) t1 = .02;
          px = X - ox; py = Y - oy; pz = Z - oz;
          ux = VX; uz = VZ; uy = (.5 * G * t1 * t1 - drop) / t1;
          const impact = Math.max(0, G * t1 - uy);
          by = Math.min(1.4, impact * (.12 + .2 * rnd()));
          const sc = .2 + 1.1 * rnd();
          bx = ux * .25 + (rnd() - .5) * sc; bz = uz * .25 + (rnd() - .5) * sc;
          mx = wnx; my = wny; mz = wnz;
          frame = 0;
        }
        const o = cursor * stride;
        if (++cursor === capacity) cursor = 0;
        if (used < capacity) used++;
        data[o] = px; data[o + 1] = py; data[o + 2] = pz; data[o + 3] = delay;
        data[o + 4] = ux; data[o + 5] = uy; data[o + 6] = uz; data[o + 7] = t1;
        data[o + 8] = bx; data[o + 9] = by; data[o + 10] = bz; data[o + 11] = 2 * by / G;
        data[o + 12] = radius;
        data[o + 13] = seed; data[o + 14] = frame; data[o + 15] = spin;
        data[o + 16] = mx; data[o + 17] = my; data[o + 18] = mz; data[o + 19] = heater;
      }
    }
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, Math.max(1, used) * stride);
    buffer.needsUpdate = true;
    geometry.instanceCount = Math.max(1, used);
  }

  return {
    object: mesh,
    burst,
    update(clock: number) {
      material.uniforms.tmpClock.value = clock;
      return used > 0;
    },
    reset() {
      data.fill(0, 0, stride);
      used = cursor = 0; anchored = false;
      geometry.instanceCount = 1;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, stride);
      buffer.needsUpdate = true;
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
