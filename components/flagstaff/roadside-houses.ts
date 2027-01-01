import * as THREE from "three";
import { chamferBox, finish, hash, own } from "./roadside-finish";
import type { World } from "./world";

// Surface classes shaded by the single opaque house batch.
const STUCCO = 0, CONCRETE = 1, SIDING = 2, TRIM = 3, SEAM = 4, MEMBRANE = 5,
  METAL = 6, PANEL = 7, STONE = 8, SHINGLE = 9, BATTEN = 10, PLAIN = 11;

const classes: Record<number, number> = {
  0xe0dcd0: STUCCO, 0xd6c7ad: STUCCO, 0xbcb4a3: STUCCO, 0xbfae98: SIDING,
  0x9f8d73: STONE, 0x8f8779: CONCRETE, 0x9d9180: CONCRETE, 0x918571: STONE, 0xb19d88: STONE,
  0x543930: TRIM, 0x614439: TRIM, 0x392b26: MEMBRANE, 0x59534b: SEAM, 0x433f3d: METAL,
  0x343434: SEAM, 0x3f3d3d: SEAM, 0x3a332d: SHINGLE,
  0x594035: BATTEN, 0x564033: BATTEN, 0x33271f: BATTEN, 0x503d32: BATTEN, 0x70594a: SIDING,
  0x292726: METAL, 0x342f29: METAL, 0x28231e: METAL, 0x524c42: METAL, 0xb9aa84: METAL,
  0x504b4b: METAL, 0x483f38: METAL, 0x42413d: METAL, 0x373937: METAL, 0xc33820: METAL,
  0x394042: PLAIN, 0x566367: PLAIN, 0x57524b: PLAIN, 0x403730: PLAIN,
  0xdddcd3: PANEL, 0xd6d0c4: PANEL, 0x302c2b: PLAIN, 0xaa9f8f: PLAIN,
};

type XYZ = [number, number, number];
interface Frame { x: number; y: number; z: number; rotation: number }
export interface Opening { u: number; w: number; floor: number; top: number; seed: number }

// Eave height and overhang for each building, in its own frame.
function eave(frame: Frame, u: number, v: number): [number, number] {
  switch (frame.x) {
    case 149: return v < -10.4 && Math.abs(u) > 4.7 || v < -10.6 ? [3.08, .45] : [3.56, .8];
    case 240: return u < -4.7 && v < 1 ? [3.35, .5] : [4.53 - .048 * u * u - .25, .8];
    case 169: return [2.47 - .37 * (Math.abs(u) - 1.33) - .1, .3];
    case 225: return v > 3.1 ? [3.2, .5] : [4.6 - .33 * u - .15, .75];
    default: return [-.28, .4];
  }
}

/** Prepare one opaque piece, still in its building frame. */
export function dress(piece: THREE.BufferGeometry, color: number, frame: Frame | null, size?: XYZ) {
  let kind = classes[color] ?? TRIM;
  if (!frame && kind === TRIM) kind = color === 0x3c3730 ? METAL : TRIM;
  let g = piece;
  if (size) {
    const [w, h, d] = size;
    const least = Math.min(w, h, d);
    // Soften arrises on the larger members that read at driving range.
    if (least >= .08 && Math.max(w, h, d) > .8 && (kind === TRIM || kind === CONCRETE || kind === STONE || kind === MEMBRANE || kind === PANEL) && piece.userData.centre) {
      const [c, slope] = piece.userData.centre as [XYZ, number];
      g = chamferBox(w, h, d, Math.min(.025, least * .25)).rotateZ(slope).translate(...c);
    }
  }
  g.computeBoundingBox();
  const box = g.boundingBox!;
  const ext = box.getSize(new THREE.Vector3());
  const mid = box.getCenter(new THREE.Vector3());
  const p = g.getAttribute("position"), n = g.getAttribute("normal"), uv = g.getAttribute("uv");
  const seed = hash(mid.x, mid.y, mid.z + (frame?.x ?? 0));
  const long = ext.x > ext.y && ext.x > ext.z ? 0 : ext.y > ext.z ? 1 : 2;
  const data = new Float32Array(p.count * 4);
  const q = [0, 0, 0];
  for (let i = 0; i < p.count; i++) {
    q[0] = p.getX(i); q[1] = p.getY(i); q[2] = p.getZ(i);
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    const face = ay > ax && ay > az ? 1 : ax > az ? 0 : 2;
    let s: number, t: number;
    if (face === 1) {
      // Roof seams run down the fall line.
      if (frame?.x === 240 || frame?.x === 225 || frame?.x === 169) { s = q[2]; t = q[0]; } else { s = q[0]; t = q[2]; }
    } else { s = face === 0 ? q[2] : q[0]; t = q[1]; }
    if (kind === TRIM) {
      // Grain follows the long axis of each member.
      const across = [0, 1, 2].find(a => a !== long && a !== face) ?? (long + 1) % 3;
      s = q[across] + seed * 7; t = q[long] + seed * 13;
    }
    uv.setXY(i, s, t);
    let below = 20, over = 0;
    if (frame && (kind === STUCCO || kind === SIDING || kind === BATTEN || kind === CONCRETE || kind === STONE || kind === PANEL)) {
      const [top, o] = eave(frame, q[0], q[2]);
      below = top - q[1]; over = o;
    }
    data.set([kind, below, over, seed], i * 4);
    // The barrel roof is laid in 24 strips; shade it as one smooth sheet.
    if (frame?.x === 240 && kind === SEAM && ext.z > 24.5 && n.getY(i) > .5) {
      const l = Math.hypot(.096 * q[0], 1);
      n.setXYZ(i, .096 * q[0] / l, 1 / l, 0);
    }
  }
  g.setAttribute("rsFinish", new THREE.BufferAttribute(data, 4));
  return g;
}

/** One outward quad per pane, carrying the room it opens into. */
export function pane(centre: XYZ, size: XYZ, opening?: Opening) {
  const [w, h, d] = size;
  const side = w < d;
  const width = side ? d : w;
  // Side glazing on these houses faces +x on the west house and -x elsewhere.
  const facing = side ? (centre[0] > 0 ? 1 : -1) : 1;
  const g = new THREE.PlaneGeometry(width, h);
  const along = side ? centre[2] : centre[0];
  const o = opening ?? { u: along, w: width, floor: centre[1] - h / 2 - (h < 1.2 ? 1.2 : .45), top: centre[1] + h / 2, seed: hash(along, centre[1], width) };
  const p = g.getAttribute("position");
  const room = new Float32Array(16), dims = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    // Plane +x maps to world-local +x, or to -z/+z once turned sideways.
    const x = p.getX(i), y = p.getY(i);
    const offset = side ? -facing * (along - o.u) : along - o.u;
    room.set([x + offset, centre[1] + y - o.floor, width, h], i * 4);
    dims.set([o.w, o.top - o.floor, o.seed, hash(along, centre[1], 3.1)], i * 4);
  }
  g.setAttribute("rsRoom", new THREE.BufferAttribute(room, 4));
  g.setAttribute("rsDims", new THREE.BufferAttribute(dims, 4));
  if (side) g.rotateY(facing * Math.PI / 2).translate(centre[0] + facing * w / 2, centre[1], centre[2]);
  else g.translate(centre[0], centre[1], centre[2] + d / 2);
  return g;
}

// Ground elevation around the neighbourhood for splash and contact shade.
function groundField(world: World) {
  const size = 96, x0 = 120, z0 = 1940, span = 288;
  const data = new Uint16Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const h = world.height(x0 + (i + .5) / size * span, z0 + (j + .5) / size * span);
    data[j * size + i] = THREE.DataUtils.toHalfFloat(h - 1700);
  }
  const map = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.HalfFloatType);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return { map, area: new THREE.Vector4(x0, z0, 1 / span, 1 / span) };
}

export function houseFinish(world: World) {
  const material = new THREE.MeshStandardMaterial({ name: "house finish", vertexColors: true, roughness: .85 });
  const ground = groundField(world);
  finish(world, material, {
    key: "house",
    uniforms: {
      rsGround: { value: ground.map }, rsArea: { value: ground.area },
      rsTimber: { value: world.texture("timber", "color") },
      rsRock: { value: world.texture("rock", "color") },
    },
    vertexHead: "attribute vec4 rsFinish; varying vec4 vFinish; varying vec2 vSurf; varying vec3 vPlace; varying vec3 vFace;",
    vertex: "vFinish = rsFinish; vSurf = uv; vPlace = position; vFace = normal;",
    head: `uniform sampler2D rsGround, rsTimber, rsRock; uniform vec4 rsArea;
      varying vec4 vFinish; varying vec2 vSurf; varying vec3 vPlace; varying vec3 vFace;
      vec2 rsWoodUv(vec2 m, float board) {
        // One board of the five-plank scan, grain along m.y.
        return vec2(.2 * (mod(board, 5.) + .1 + .8 * abs(fract(m.x * 1.6) * 2. - 1.)), m.y / 1.5);
      }
      float rsWood(vec2 m, float board) { return texture2D(rsTimber, rsWoodUv(m, board)).g / .059; }`,
    surface: `
      int kind = int(vFinish.x + .5);
      vec2 m = vSurf;
      vec2 fw = max(fwidth(m), vec2(1e-4));
      float px = max(fw.x, fw.y);
      vec2 dmx = dFdx(m), dmy = dFdy(m);
      vec3 N = normalize(vFace);
      float wall = 1. - smoothstep(.5, .8, abs(N.y));
      float seed = vFinish.w;
      vec4 broad = rsNoise(m / 23.);
      vec4 mid = rsNoise(m / 5.3 + .37);
      vec4 fine = rsNoise(m / .9 + .11);
      float streak = rsNoise(vec2(m.x / 3.1, m.y / 26.)).g + .6 * rsNoise(vec2(m.x / .8, m.y / 9.)).r;
      float above = vPlace.y - 1700. - texture2D(rsGround, (vPlace.xz - rsArea.xy) * rsArea.zw).r;
      float below = vFinish.y, over = vFinish.z;
      vec3 c = diffuseColor.rgb;
      float bump = 0.;
      float rough = .88, metal = 0.;
      float wood = rsWood(kind == ${SIDING} ? m.yx : m, floor(seed * 5.));
      vec3 rock = texture2D(rsRock, m / 2.4).rgb / vec3(.17, .091, .056);
      float grainW = clamp(wood, .4, 1.8);
      float grainR = clamp(rock.g, .4, 1.9);

      if (kind == ${STUCCO}) {
        // Lime stucco: trowel mottling, sand tooth, soft rain tracks.
        c *= vec3(.93, .92, .90);
        c *= 1. + .045 * broad.r + .03 * mid.g + .035 * fine.b;
        c *= 1. - .035 * smoothstep(.6, 2.2, streak) * wall;
        bump = .0012 * fine.b + .002 * mid.r;
        rough = .92;
      } else if (kind == ${CONCRETE}) {
        float lift = m.y / .61;
        float form = rsGroove(lift, .03, fw.y / .61) * wall;
        vec2 tie = vec2(m.x / .61, lift + .5);
        float hole = (1. - smoothstep(.03, .05 + px, length(fract(tie) - .5))) * rsResolve(px * 6.) * wall;
        c *= (.92 + .08 * broad.g + .06 * mid.r + .06 * fine.b) * (1. - .22 * form - .5 * hole);
        c *= 1. - .1 * smoothstep(.3, 2., streak) * wall;
        bump = -.006 * form - .01 * hole + .001 * fine.b;
        rough = .9;
      } else if (kind == ${SIDING} || kind == ${BATTEN}) {
        bool lap = kind == ${SIDING};
        float pitch = lap ? .2 : .19;
        float row = (lap ? m.y : m.x) / pitch;
        float rf = (lap ? fw.y : fw.x) / pitch;
        float id = floor(row), f = fract(row);
        float res = rsResolve(rf);
        float len = 3.6 + 2.4 * rsHash1(id);
        float run = (lap ? m.x : m.y) / len + rsHash1(id + 7.);
        float board = rsHash(vec2(id, floor(run)));
        // Explicit gradients keep board seams from dropping to a coarse mip.
        vec2 gscale = vec2(.512, 1. / 1.5);
        float g2 = clamp(textureGrad(rsTimber, rsWoodUv(vec2(f * pitch + board, (lap ? m.x : m.y) + board * 9.), floor(board * 5.)),
          (lap ? dmx.yx : dmx) * gscale, (lap ? dmy.yx : dmy) * gscale).g / .059, .5, 1.7);
        float gap = rsGroove(row, lap ? .09 : .07, rf);
        float butt = rsGroove(run, .002, (lap ? fw.x : fw.y) / len) * res;
        // Lap siding: each course tilts out at its foot and shades the next.
        float shade = lap ? mix(.95, .84 + .2 * (1. - f), res) : 1.;
        c *= shade * mix(1., .96 + .08 * board, res) * mix(1., g2, .35);
        c *= 1. - .55 * gap - .2 * butt;
        // Sun-bleached boards grey toward the exposed lower wall.
        float bleach = saturate(.25 + .2 * broad.r + .3 * smoothstep(.5, 3., below)) * wall;
        c = mix(c, vec3(dot(c, vec3(.33))) * vec3(1.1, 1., .9), bleach * .3);
        // A continuous profile: a hard step aliases into dashes at range.
        float lapH = min(f / .3, (1. - f) / .7);
        bump = (1. - smoothstep(.06, .2, rf)) * (lap ? .006 * lapH : -.005 * gap);
        rough = .82 + .08 * mid.g;
      } else if (kind == ${TRIM}) {
        c *= mix(1., grainW, .75) * (.9 + .2 * seed) * (1. + .06 * mid.r);
        float up = smoothstep(.6, .9, N.y);
        c = mix(c, vec3(dot(c, vec3(.33))) * 1.15, .35 * up);
        bump = .0008 * grainW;
        rough = .78;
        if (N.y < -.7) rsAO *= .7;
      } else if (kind == ${SEAM} || kind == ${MEMBRANE} || kind == ${SHINGLE}) {
        if (N.y > .5) {
          if (kind == ${SEAM}) {
            float row = m.x / .41, rf = fw.x / .41;
            float rib = rsGroove(row, .07, rf);
            float pan = rsHash1(floor(row));
            c = c * 1.15 + .008;
            float near = 1. - smoothstep(.08, .3, rf);
            c *= mix(1., .96 + .08 * pan, near) * (1. + .25 * rib * near);
            c *= 1. + .05 * broad.g;
            bump = .008 * rib * near;
            rough = .62 + .05 * broad.r; metal = .15;
          } else if (kind == ${MEMBRANE}) {
            float lapS = rsGroove(m.y / 1., .03, fw.y);
            c = c * 1.3 + vec3(.03, .028, .025);
            c *= 1. + .12 * broad.g + .08 * fine.b - .2 * lapS;
            rough = .8;
          } else {
            float row = m.y / .14, rf = fw.y / .14;
            float col = m.x / .33 + .5 * mod(floor(row), 2.);
            float tab = rsHash(vec2(floor(col), floor(row)));
            c *= mix(1., (.75 + .5 * tab) * (.7 + .4 * fract(row)), rsResolve(rf)) * (1. + .1 * fine.b);
            bump = .005 * min(fract(row) / .3, (1. - fract(row)) / .7) * (1. - smoothstep(.06, .2, rf));
            rough = .9;
          }
        } else if (N.y < -.5) {
          // Tongue-and-groove soffit under the overhang.
          float row = m.x / .14;
          c = vec3(.20, .12, .07) * (1. - .5 * rsGroove(row, .08, fw.x / .14)) * mix(1., grainW, .6);
          rsAO *= .75;
        } else {
          c *= 1. + .05 * mid.g + .04 * fine.b;
          rough = .5; metal = .3;
        }
      } else if (kind == ${METAL}) {
        c *= 1. + .06 * mid.g;
        rough = .42 + .1 * fine.r; metal = .5;
      } else if (kind == ${PANEL}) {
        float sect = rsGroove(m.x / 1.12, .02, fw.x / 1.12);
        c *= (.9 + .04 * mid.g) * (1. - .25 * sect);
        bump = -.004 * sect;
        rough = .55;
      } else if (kind == ${STONE}) {
        // Coursed Lyons sandstone.
        float rowH = .17;
        float row = m.y / rowH + .08 * mid.r;
        float id = floor(row);
        float len = .38 + .4 * rsHash1(id + 3.);
        float run = m.x / len + rsHash1(id) * 5.;
        float st = rsHash(vec2(id, floor(run)));
        float joint = max(rsGroove(row, .09, fw.y / rowH), rsGroove(run, .025 / len * 1.2 * .6, fw.x / len));
        float res = rsResolve(fw.y / rowH);
        vec3 tint = mix(vec3(1.12, .92, .82), vec3(.92, .98, 1.04), rsHash(vec2(st * 91., id)));
        c *= mix(vec3(1.), tint * (.72 + .5 * st), res) * mix(1., grainR, .7);
        c = mix(c, vec3(.16, .14, .12), joint * .8);
        bump = -.012 * joint * res + .003 * grainR;
        rough = .93;
      } else {
        rough = .6;
      }

      // Weather gathers where water leaves the roof and splashes off soil.
      if (over > 0. && wall > .5) {
        float under = max(below, 0.);
        float occ = exp(-under / (.35 + 1.3 * over));
        rsAO *= 1. - .55 * occ;
        c *= 1. - .18 * occ;
        float drip = smoothstep(.4, 2.2, streak) * exp(-under / 1.4);
        c *= 1. - .12 * drip;
      }
      if (kind <= ${STONE} && kind != ${SEAM} && kind != ${MEMBRANE} && kind != ${METAL}) {
        float h = above + .12 * mid.g + .05 * fine.b;
        float soil = (1. - smoothstep(0., .55, h)) * wall;
        c = mix(c, c * vec3(.62, .54, .46), soil * .8);
        rsAO *= mix(.55, 1., smoothstep(-.1, 1.6, above));
      }
      c *= 1. - .25 * rsWet;
      rough = mix(rough, .35, rsWet * .6);
      diffuseColor.rgb = max(c, vec3(0.));
      roughnessFactor = rough;
      metalnessFactor = metal;
      #ifndef RS_MOBILE
        normal = rsBump(normal, bump * (1. - smoothstep(.03, .12, px)));
      #endif
    `,
  });
  own(material, ground.map);
  return material;
}

export function glazingFinish(world: World) {
  const material = new THREE.MeshStandardMaterial({ name: "house glazing", color: 0x000000, roughness: .06, metalness: 0 });
  const sun = world.sky?.sun ?? new THREE.Vector3(0, 1, 0);
  return finish(world, material, {
    key: "glazing", sun: true,
    uniforms: { rsDay: { value: sun } },
    vertexHead: "attribute vec4 rsRoom, rsDims; varying vec4 vRoom; flat varying vec4 vDims; varying vec2 vPane; varying vec3 vPlace, vFace;",
    vertex: "vRoom = rsRoom; vDims = rsDims; vPane = uv; vPlace = position; vFace = normal;",
    head: `uniform vec3 rsDay; varying vec4 vRoom; flat varying vec4 vDims; varying vec2 vPane; varying vec3 vPlace, vFace;
      float rsBox(vec2 p, vec2 c, vec2 h, float s) { vec2 d = abs(p - c) - h; return 1. - smoothstep(-s, s, max(d.x, d.y)); }`,
    surface: `
      vec3 N = normalize(vFace);
      vec3 T = normalize(cross(vec3(0., 1., 0.), N));
      vec3 V = normalize(vPlace - cameraPosition);
      vec3 rd = vec3(dot(V, T), V.y, max(-dot(V, N), .04));
      vec2 ro = vRoom.xy;
      float seed = vDims.z * 97.;
      float px = max(fwidth(ro.x), fwidth(ro.y));
      float soft = max(px, .01);

      // Split wide glazing into rooms of roughly five metres.
      float rooms = max(1., floor(vDims.x / 4.6 + .5));
      float span = vDims.x / rooms;
      float cellI = clamp(floor((ro.x + vDims.x * .5) / span), 0., rooms - 1.);
      float cx = -vDims.x * .5 + (cellI + .5) * span;
      float r1 = rsHash1(seed + cellI * 3.1), r2 = rsHash1(seed + cellI * 5.7 + 1.), r3 = rsHash1(seed + cellI * 1.3 + 2.);
      float halfW = span * .5 + (rooms > 1. ? .05 : .5 + .6 * r1);
      float ceil = max(2.75, vDims.y + .3);
      float depth = 3.6 + 2.2 * r2;
      vec3 o = vec3(ro.x - cx, ro.y, 0.);
      o.xy = clamp(o.xy, vec2(-halfW + .01, .01), vec2(halfW - .01, ceil - .01));
      // Keep each reciprocal's sign: a flipped one sends the hit behind
      // the glass and overflows the falloff below.
      vec3 inv = mix(vec3(-1.), vec3(1.), step(0., rd)) / max(abs(rd), vec3(1e-4));
      vec3 lim = vec3(rd.x >= 0. ? halfW : -halfW, rd.y >= 0. ? ceil : 0., depth);
      vec3 tt = (lim - o) * inv;
      float t = max(min(min(tt.x, tt.y), tt.z), 0.);
      vec3 hit = o + rd * t;

      vec3 paint = mix(vec3(.62, .57, .50), vec3(.48, .50, .50), step(.6, r3));
      paint = mix(paint, vec3(.55, .45, .36), step(.85, r1));
      vec3 alb; float fall = exp(-hit.z * .42);
      float corner;
      if (t == tt.z) {
        alb = paint;
        corner = min(halfW - abs(hit.x), min(hit.y, ceil - hit.y));
        // Doorway, artwork and a low cabinet on the back wall.
        float dx = (r2 - .5) * halfW;
        alb = mix(alb, vec3(.10, .08, .07), rsBox(hit.xy, vec2(-dx * .9 + .3, 1.05), vec2(.45, 1.05), soft));
        alb = mix(alb, mix(vec3(.25, .32, .38), vec3(.5, .3, .18), r2), rsBox(hit.xy, vec2(dx * .6 - .9 * sign(dx + .01), 1.6), vec2(.5, .35), soft) * .9);
        alb = mix(alb, vec3(.20, .12, .07), rsBox(hit.xy, vec2(0., .38), vec2(halfW * .55, .38), soft));
      } else if (t == tt.x) {
        alb = paint * .82;
        corner = min(depth - hit.z, min(hit.y, ceil - hit.y));
      } else if (rd.y > 0.) {
        alb = vec3(.72, .70, .66);
        corner = min(halfW - abs(hit.x), depth - hit.z);
      } else {
        alb = vec3(.30, .19, .11) * (.85 + .3 * rsHash1(floor(hit.x / .14)));
        alb = mix(alb, vec3(.42, .38, .33), rsBox(hit.xz, vec2(0., depth * .5), vec2(halfW * .6, 1.1), soft));
        corner = min(halfW - abs(hit.x), depth - hit.z);
      }
      alb *= .55 + .45 * smoothstep(0., .7, corner);

      // A furnishing plane partway into the room adds parallax.
      float fd = depth * (.38 + .2 * r3);
      float tf = fd * inv.z;
      float lampGlow = 0.;
      if (tf < t) {
        vec2 q = o.xy + rd.xy * tf;
        float fx = (r1 - .5) * halfW * .8;
        float sofa = max(rsBox(q, vec2(fx, .42), vec2(.95, .42), soft * 2.), rsBox(q, vec2(fx, .25), vec2(1.15, .25), soft * 2.));
        float lx = fx + (fx > 0. ? -1.45 : 1.45);
        float shadeL = rsBox(q, vec2(lx, 1.45), vec2(.2, .16), soft * 2.);
        float stem = rsBox(q, vec2(lx, .7), vec2(.02, .7), soft);
        vec3 cloth = mix(vec3(.22, .24, .26), vec3(.40, .30, .22), r2);
        float cover = max(sofa, max(shadeL, stem));
        alb = mix(alb, mix(cloth, vec3(.8, .72, .6), shadeL), cover);
        fall = mix(fall, exp(-fd * .42), cover);
        lampGlow = shadeL;
        hit = mix(hit, vec3(q, fd), cover);
      }

      // Daylight entering through this opening, plus interior lamps at dusk.
      float night = 1. - smoothstep(-.08, .06, rsDay.y);
      float lit = step(.45, rsHash1(seed * 1.7 + cellI)) ;
      vec3 skyIn = rsSky() * .30 + rsSun() * .03 * saturate(dot(N, rsSunDir()) + .4);
      vec3 lampPos = vec3((r3 - .5) * halfW, 2.2, depth * .5);
      float lampD = length(hit - lampPos);
      vec3 lamp = vec3(1., .62, .32) * lit * night * (.75 / (1. + lampD * lampD * .6));
      vec3 inside = alb * (skyIn * (.25 + .75 * fall) * .55 + lamp) + vec3(1., .7, .4) * lampGlow * lit * night * .8;

      // Blinds and drapes hang just behind the glass.
      vec2 b = ro + rd.xy * .08 * inv.z;
      float style = rsHash1(seed + 9.1);
      float drop = rsHash1(seed + vDims.w * 31.) ;
      float cover = 0.; vec3 fabric = vec3(.62, .58, .50);
      float head = vDims.y;
      drop = mix(r2, drop, .35);
      if (style < .3) {
        float level = head - (.1 + .5 * drop * drop) * min(head, 2.6);
        cover = smoothstep(level - soft, level + soft, b.y);
        float slat = rsGroove(b.y / .05, .25, px / .05);
        fabric *= (1. - .25 * slat * rsResolve(px / .05));
        cover *= .93;
      } else if (style < .8) {
        float edge = halfW - abs(b.x - cx);
        float width = (rooms > 1. ? .15 : .6) + .5 * r2;
        cover = 1. - smoothstep(width - soft, width + soft, edge);
        fabric = mix(vec3(.55, .50, .43), vec3(.36, .38, .40), step(.5, r1)) * (.78 + .22 * sin(b.x * 38.) * (1. - smoothstep(.01, .03, px)));
      }
      vec3 fabricLit = fabric * (skyIn * .32 + lamp * 1.2 + vec3(1., .62, .32) * lit * night * .08);
      inside = mix(inside, fabricLit, cover);

      // Recessed reveal shades the perimeter of each pane.
      vec2 e = min(vPane, 1. - vPane) * vRoom.zw;
      float reveal = .55 + .45 * smoothstep(0., .18, min(e.x, (1. - vPane.y) * vRoom.w));
      inside *= reveal;
      vec3 fabricSun = fabric * rsSun() * .07 * saturate(dot(N, rsSunDir())) * cover * reveal;

      // Slight bow in each insulated unit breaks up the reflection.
      vec2 bow = (vPane - .5) * .012 + (vec2(vDims.w, fract(vDims.w * 7.3)) - .5) * .012;
      vec3 bent = normalize(N + T * bow.x + vec3(0., bow.y, 0.));
      normal = normalize((viewMatrix * vec4(bent, 0.)).xyz);
      roughnessFactor = .05;
    `,
    physical: `
      // Two coated panes reflect about a tenth of the light head on.
      material.specularColor = material.specularColorBlended = vec3(.11, .12, .12);
    `,
    radiance: `
      vec3 R = reflect(V, bent);
      // Canyon walls rise to the west; the plains open to the east.
      float ridge = mix(.22, .02, smoothstep(-.5, .6, R.x));
      radiance = rsSurround(radiance * 1.6, R, ridge, .05, 1.) * reveal;
    `,
    light: `
      float nv = saturate(dot(-V, bent));
      float F = .11 + .89 * pow(1. - nv, 5.);
      // Bound every term: one runaway pixel floods the glare mips.
      totalEmissiveRadiance += clamp((inside + fabricSun * rsSunVis) * (1. - F) * .8, 0., 8.);
      reflectedLight.directSpecular = clamp(reflectedLight.directSpecular, 0., 12.);
      reflectedLight.indirectSpecular = clamp(reflectedLight.indirectSpecular, 0., 12.);
    `,
  });
}

/** Split fieldstone: chamfered long edges and an uneven face, 18 triangles. */
export function fieldstone(w: number, h: number, d: number) {
  const k = hash(w, d);
  const b = .022 + .02 * k;
  // Cross-section in (z, y), open underneath.
  const ring = [[-d / 2, -h / 2], [-d / 2, h / 2 - b], [-d / 2 + b, h / 2], [d / 2 - b, h / 2], [d / 2, h / 2 - b], [d / 2, -h / 2]];
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (const end of [-1, 1]) ring.forEach(([z, y], j) => {
    const j2 = hash(k * 50, j, end) - .5;
    pos.push(end * w / 2, y + j2 * .012, z + j2 * .03);
    uv.push(end * .5 + .5, j / 5);
  });
  const n = ring.length;
  for (let j = 0; j < n - 1; j++) idx.push(j, j + 1, j + n, j + 1, j + n + 1, j + n);
  for (let j = 1; j < n - 1; j++) idx.push(0, j + 1, j, n, n + j, n + j + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Weathered utility poles and fence posts. */
export function poleFinish(world: World) {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: .9, map: world.texture("timber", "color"),
    normalMap: world.texture("timber", "normal"), normalScale: new THREE.Vector2(.7, .7),
  });
  return finish(world, material, {
    key: "pole",
    vertexHead: "varying vec3 vPlace; varying float vUp;",
    vertexUv: `
      // Keep to one plank of the scan and run the grain up the pole.
      vec2 rsUv = vec2(.22 + .16 * abs(fract(uv.x * 2.) * 2. - 1.), uv.y * 1.6 + position.x * .01);
      vMapUv = vNormalMapUv = rsUv;`,
    vertex: "vPlace = position; vUp = uv.y;",
    head: "varying vec3 vPlace; varying float vUp;",
    surface: `
      float g = diffuseColor.g / (.059 * .3);
      vec3 n = rsNoise(vec2((vPlace.x + vPlace.z) * .9, vPlace.y * .08)).rgb;
      float check = smoothstep(1.5, 2.3, rsNoise(vec2((vPlace.x - vPlace.z) * 2.2, vPlace.y * .05)).g);
      vec3 c = mix(vec3(.062, .030, .014), vec3(.085, .048, .026), saturate(.5 + .3 * n.r));
      c *= clamp(.4 + .6 * g, .4, 1.7) * (1. - .5 * check);
      // Creosote darkens the foot of each pole.
      c *= mix(.55, 1., smoothstep(0., .5, vUp));
      diffuseColor.rgb = c * (1. - .3 * rsWet);
      roughnessFactor = .9 - .3 * rsWet;
    `,
    // Rough fibres scatter most of the grazing sheen.
    physical: "material.specularColor *= .4; material.specularColorBlended *= .4; material.specularF90 = .4;",
  });
}
