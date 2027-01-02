import * as THREE from "three";
import { landform } from "../landform-switch";
import type { World } from "../world";
import type { R5Set } from "./optimize-textures";
import { surfaceGlsl, surfaceSun, useSurface } from "./surface";
import { edit, glf, scenerySet, splice } from "./scenery-common";

// Jointed granite for the outcrops. One world-aligned projection runs
// across neighbouring blocks, so joints continue from one to the next.
// Large outcrops take the jointed cliff scan. Smaller boulders keep the
// finer granite scan already bound to the material, which also supplies
// the close grain on the cliffs.
const TILE = 9;      // metres per repeat of the jointed scan
const GRAIN = 2.55;  // metres per repeat of the granite scan
const CLIFF = 5;     // blocks larger than this (metres) read as cliff
const DEPTH = .042;  // full height range in tiles
const MEAN_AO = .812;

export function loadSceneryRock(world: World): Promise<R5Set | null> {
  return landform ? scenerySet(world, "cliff-blocky", 4) : Promise.resolve(null);
}

const relief = surfaceGlsl({ steps: useSurface ? 8 : 0, shadowSteps: useSurface ? 4 : 0, span: .5, cells: 1, arrays: false });

const shared = /* glsl */ `
uniform sampler2D scnColor, scnNrm, scnArm;
varying vec2 vBlock;
// Tilted so the scan's joints follow the dip of the cuts.
const mat3 scnFrame = mat3(.94,.26,-.22, -.2,.95,.24, .27,-.18,.945);
// Mean albedo of the earlier outcrop shading and of the two scans.
const vec3 scnMean = vec3(.165,.117,.090);
const vec3 scnJointMean = vec3(.2304,.1467,.0862);
const vec3 scnGrainMean = vec3(.182,.100,.063);

vec2 scnUV(vec3 p, int axis) { return axis == 0 ? p.zy : axis == 1 ? p.xz : p.xy; }
vec3 scnRelief(vec2 t, int axis) {
  return axis == 0 ? vec3(0.,t.y,t.x) : axis == 1 ? vec3(t.x,0.,t.y) : vec3(t,0.);
}
// Direction along the surface, expressed in the projection plane.
vec3 scnRay(vec3 d, vec3 n, int axis) {
  float f = dot(d, n);
  return vec3(scnUV(d - n*f, axis), f);
}

// Each cell of the anti-tiling lattice takes its own scale, so large
// slabs sit beside finer fracture. The scale rides in the cell's turn
// and assumes the one-cell-per-tile lattice configured above.
vec4 scnCell(vec2 uv, vec2 id, vec2 r) {
  r *= mix(.62, 1.55, r5Hash(id+vec2(311.,97.)).x);
  vec2 centre = vec2(id.x + .5*id.y, id.y*.8660254);
  return vec4(r5Turn(uv-centre, r) + r5Hash(id).xy, r);
}
R5Surface scnTiles(vec2 uv, vec2 dx, vec2 dy) {
  R5Surface s = r5Tiles(uv, dx, dy, .08);
  vec2 k = vec2(uv.x - .57735027*uv.y, 1.15470054*uv.y);
  vec2 base = floor(k), f = k-base;
  float z = 1.-f.x-f.y;
  vec3 w; vec2 i0, i1, i2;
  if (z > 0.) { w = vec3(z, f.y, f.x); i0 = base; i1 = base+vec2(0.,1.); i2 = base+vec2(1.,0.); }
  else { w = vec3(-z, 1.-f.y, 1.-f.x); i0 = base+1.; i1 = base+vec2(1.,0.); i2 = base+vec2(0.,1.); }
  vec2 it; float wt;
  if (w.y > w.x) { wt = w.x; w.x = w.y; w.y = wt; it = i0; i0 = i1; i1 = it; }
  if (w.z > w.y) { wt = w.y; w.y = w.z; w.z = wt; it = i1; i1 = i2; i2 = it; }
  if (w.y > w.x) { wt = w.x; w.x = w.y; w.y = wt; it = i0; i0 = i1; i1 = it; }
  s.ta = scnCell(uv, i0, s.ta.zw);
  if (s.w.y > 0.) s.tb = scnCell(uv, i1, s.tb.zw);
  if (s.w.z > 0.) s.tc = scnCell(uv, i2, s.tc.zw);
  return s;
}
// r5Normal with the cell scale taken back out.
vec2 scnTap(vec4 t, vec2 gx, vec2 gy) {
  vec2 n = textureGrad(scnNrm, t.xy, r5Turn(gx,t.zw), r5Turn(gy,t.zw)).xy*2.-1.;
  return r5Unturn(n, t.zw)/max(dot(t.zw,t.zw), 1e-4);
}
vec2 scnNormal(R5Surface s) {
  vec2 n = scnTap(s.ta, s.gx, s.gy);
  if (s.w.y > 0. || s.w.z > 0.) {
    n *= s.w.x;
    if (s.w.y > 0.) n += s.w.y*scnTap(s.tb, s.gx, s.gy);
    if (s.w.z > 0.) n += s.w.z*scnTap(s.tc, s.gx, s.gy);
  }
  return n*min(1., .98/max(length(n), 1e-4));
}
vec3 scnRatio(R5Surface s) {
  vec3 r = max(r5Sample(scnColor, s).rgb, vec3(.004))/scnJointMean;
  return max(mix(vec3(dot(r, vec3(.3,.6,.1))), r, .6), vec3(.03));
}
float scnGrain(R5Surface s) {
  return clamp(dot(r5Sample(map, s).rgb/scnGrainMean, vec3(.3,.6,.1)), .4, 2.2);
}

// The two strongest projections and the share of the second.
float scnPlanes(vec3 n, out int a0, out int a1) {
  vec3 w = n*n; w *= w;
  a0 = w.x >= w.y && w.x >= w.z ? 0 : w.y >= w.z ? 1 : 2;
  vec3 rest = w; rest[a0] = -1.;
  a1 = rest.x >= rest.y && rest.x >= rest.z ? 0 : rest.y >= rest.z ? 1 : 2;
  float w0 = w[a0], w1 = max(w[a1], 0.), w2 = max(w.x+w.y+w.z-w0-w1, 0.);
  w0 = max(w0-w2, 1e-5); w1 = max(w1-w2, 0.);
  return max(w1/(w0+w1)-.14, 0.)/.72;
}
// 0 on broad intact faces, 1 where the stone is shattered. Zones
// stretch along the bedding.
float scnBroken(vec3 p) {
  float bed = dot(p, vec3(-.24,.61,-.39)), joint = dot(p, vec3(.74,-.18,.65)), side = dot(p, vec3(.5,.3,-.8));
  float n = field(vec2(bed*.32, joint*.2) + side*.13)*.68 + field(vec2(joint*.9, bed*1.1) + side*.5)*.32;
  return smoothstep(.33,.61,n);
}
vec3 scnTint(vec3 scan, vec3 p, float h) {
  // Iron-stained and cooler weathered stone in broad patches.
  float oxide = field(p.xz*.21 + p.y*.44);
  float streak = field(p.xz*1.14 + vec2(.087,-.06)*p.y);
  float weathering = smoothstep(.25,.75, oxide + .5*(h-.5) + .2*(streak-.5));
  vec3 c = scan*mix(vec3(.93,1.01,1.12), vec3(1.07,.99,.88), weathering);
  float lower = 1.-smoothstep(1820.,1910.,p.y);
  c *= mix(vec3(1.04,1.03,1.02), vec3(.97,.91,.87), lower);
  return c*geologyGain(p.y)*mix(.9,1.1,streak);
}
`;

const shade = /* glsl */ `
        vec3 surface = normalize(vStoneNormal);
        const float k0 = ${glf(1 / TILE)};
        vec3 q = scnFrame*vStonePosition*k0;
        vec3 qx = dFdx(q), qy = dFdy(q);
        vec3 face = cross(dFdx(vViewPosition),dFdy(vViewPosition));
        vec3 plane = dot(face,face) > 0. ? normalize(face)*mat3(viewMatrix) : surface;
        float alignment = smoothstep(.2,.87,dot(plane,surface));
        vec3 facing = normalize(mix(plane,surface,alignment));
        vec3 ss = scnFrame*surface;
        float range = length(vViewPosition);
        vec3 eyeW = normalize(vViewPosition)*mat3(viewMatrix);
        vec3 eye = scnFrame*eyeW;
        int a0, a1;
        float share = scnPlanes(scnFrame*facing, a0, a1), scnSeam = share;
        vec2 uv0 = scnUV(q,a0), dx0 = scnUV(qx,a0), dy0 = scnUV(qy,a0);
        float broken = scnBroken(vStonePosition);
        vec3 c = cliffCoords(vStonePosition);
        vec3 cx = dFdx(c), cy = dFdy(c);

        R5Surface s0 = r5Plain(uv0, dx0, dy0);
        vec3 arm, relief, granite;
        float depth, grit, grain = 0.;
        bool cliff = vBlock.x > ${glf(CLIFF)};
        // Frame of the traced projection, for self-shadowing.
        vec3 sunN = ss; int sunA = a0;
        float shade0 = .85;

        if (cliff) {
          // Joints taper out across the intact faces.
          float joints = mix(.3, 1., broken);
          depth = ${glf(DEPTH)}*joints;
          float reach = r5Fade(range, vec2(10., 24.))*smoothstep(.05,.4,broken);
          s0 = scnTiles(uv0, dx0, dy0);
          arm = r5Trace(scnArm, s0, scnRay(eye, ss, a0), depth, reach).rgb;
          vec3 ratio = scnRatio(s0);
          relief = scnRelief(scnNormal(s0), a0);
          if (share > 0.) {
            // Only the dominant projection is traced.
            R5Surface s1 = scnTiles(scnUV(q,a1), scnUV(qx,a1), scnUV(qy,a1));
            vec3 arm1 = r5Trace(scnArm, s1, vec3(0.,0.,1.), 0., 0.).rgb;
            share = clamp(share + 1.6*(arm1.b-arm.b)*share*(1.-share), 0., 1.);
            if (share > 0.) {
              arm = mix(arm, arm1, share);
              ratio = mix(ratio, scnRatio(s1), share);
              relief = mix(relief, scnRelief(scnNormal(s1), a1), share);
            }
          }
          arm.g = max(arm.g, .9);
          arm.r = clamp(.9 + .8*(arm.r-${glf(MEAN_AO)})*mix(.35,1.,broken), .3, 1.);
          vec3 scan = scnMean*pow(ratio, vec3(mix(.7,1.,broken)));
          relief *= joints;
          // Close granite grain keeps the intact faces crisp.
          float near = r5Fade(range, vec2(10., 28.));
          if (near > 0.) {
            const float g = ${glf(TILE / GRAIN)};
            R5Surface sg = r5Plain(uv0*g, dx0*g, dy0*g);
            float wgt = near*mix(1.1,.6,broken);
            float v = scnGrain(sg);
            vec3 grainN = scnRelief(r5Normal(normalMap, sg).xy, a0);
            // Grain is too fine to need a second projection. Ease it
            // across the seam so the switch of plane stays hidden.
            wgt *= 1.-1.6*share;
            scan *= mix(1., v, .55*wgt);
            relief += 1.3*grainN*wgt;
          }
          relief = relief*scnFrame;
          grit = clamp(.5 + 1.2*(arm.b-.5) + 1.2*(arm.r-.9), 0., 1.);
          granite = scnTint(scan, vStonePosition, arm.b)*1.06;
        } else {
          // Boulders: fine granite grain with a few crisp, closer joints.
          vec3 weights = cliffWeights(facing);
          sunN = surface;
          sunA = weights.x >= weights.y && weights.x >= weights.z ? 0 : weights.y >= weights.z ? 1 : 2;
          share = 1.-weights[sunA];
          depth = min(.03, .02*vBlock.x/2.55);
          shade0 = .7;
          s0 = r5Plain(scnUV(c,sunA), scnUV(cx,sunA), scnUV(cy,sunA));
          r5Trace(roughnessMap, s0, scnRay(eyeW, surface, sunA), depth, r5Fade(range, vec2(5., 12.)), .4);
          c += scnRelief(s0.offset, sunA);
          arm = triSample(roughnessMap,c,weights,cx,cy);
          grain = clamp((arm.r-.887)*2.35 + (arm.b-.5)*.48, -.42, .24);
          grit = clamp(.5 + 1.5*grain,0.,1.);
          granite = cliffColor(map,vStonePosition,c,weights,cx,cy,relief)*(1.+grain);
          if (weights.x > 0.) relief.zy += (textureGrad(normalMap,c.zy,cx.zy,cy.zy).rg*2.-1.) * weights.x;
          if (weights.y > 0.) relief.xz += (textureGrad(normalMap,c.xz,cx.xz,cy.xz).rg*2.-1.) * weights.y;
          if (weights.z > 0.) relief.xy += (textureGrad(normalMap,c.xy,cx.xy,cy.xy).rg*2.-1.) * weights.z;
          // Each boulder weathers its own way: some stay whole, others split.
          float own = mix(broken, vBlock.y, .5);
          float split = mix(.15,1.,smoothstep(.2,.85,own))*smoothstep(.6,1.6,vBlock.x)*r5Fade(range, vec2(25., 45.));
          if (split > 0.) {
            // Each boulder takes its own scale and patch of the scan, so
            // one plain lookup per map is enough.
            float g = mix(1.8, 3., fract(vBlock.y*7.31));
            vec2 juv = fract(uv0*g) + vBlock.y*vec2(3.7, 5.3), jx = dx0*g, jy = dy0*g;
            vec2 jam = textureGrad(scnArm, juv, jx, jy).rb;
            vec3 jn = scnRelief(textureGrad(scnNrm, juv, jx, jy).rg*2.-1., a0);
            split *= 1.-1.5*scnSeam;
            // Mostly the narrow crevices carry over, so faces stay crisp.
            float crack = (1.-smoothstep(.35,.85,jam.x))*split;
            float tone = clamp(1. + 1.6*(jam.x-${glf(MEAN_AO)}) + .8*(jam.y-.5), .4, 1.6);
            granite *= (1.-.55*crack)*mix(1.,tone,.55*split);
            arm.r *= 1.-.35*crack;
            relief += (jn*scnFrame)*(.85*split);
          }
          relief *= 1.25;
        }

        float exposed = surface.y - .28*(grit-.5) - .31*(arm.b-.5);
        float snow = smoothstep(.41,.84,vExposure.x) * smoothstep(.47,.86,exposed);
        const vec3 dip = vec3(-.24,.61,-.39);
        float bed = dot(vStonePosition,dip);
        float joint = dot(vStonePosition,vec3(.74,-.18,.65));
        float band = cliff ? field(vec2(1.6*bed,.36*joint)) + .2*(arm.b-.5) : field(vec2(2.3*bed,.48*joint)) + .12*(arm.b-.5);
        float wash = smoothstep(.39,.92,band + .19*(grit-.5));
        // Loose soil climbs into the recesses above the ground line.
        float seamHeight = vExposure.y + .2*(arm.b-.5) + .1*(wash-.5);
        float foot = vExposure.w*(1.-smoothstep(-.04,.18,seamHeight));
        snow *= 1.-smoothstep(.025,.32,foot);
        float damp = max(wetness,vExposure.w*(1.-smoothstep(-.09,.27,seamHeight))*(.31+.45*wash));

        granite *= (1.-.32*damp) * (1.-.13*wash);
        vec3 soil = vec3(.13,.092,.064)*geologyGain(vStonePosition.y)*(.7+.6*grit);
        granite = mix(granite, soil, .6*foot);
        diffuseColor.rgb *= mix(granite,vec3(.76,.79,.84)*(.89+.17*grit),snow);
      `;

function outcropVertex(src: string) {
  return edit(src, [
    ["varying vec4 vExposure;", "varying vec4 vExposure;\nvarying vec2 vBlock;"],
    ["vExposure = vec4(retention.x, gap, retention.y, contact);",
     "vExposure = vec4(retention.x, gap, retention.y, contact);\nvBlock = vec2(max(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz)), fract(sin(dot(floor(instanceMatrix[3].xz*8.), vec2(12.9898,78.233)))*4375.8545));"],
  ]);
}

function outcropShader(src: string) {
  src = splice(src, "vec3 surface = normalize(vStoneNormal);", "diffuseColor.rgb *= mix(granite", "");
  src = edit(src, [
    ["diffuseColor.rgb *= mix(granite,vec3(.76,.79,.84)*(.89+.17*grit),snow);", shade],
    ["varying vec4 vExposure;", "varying vec4 vExposure;\n" + relief],
    ["void main() {", shared + "\nvoid main() {"],
    ["float roughnessFactor = mix(clamp(arm.g-.27*damp-.45*grain+.07*foot,.36,.96),.88,snow);",
     "float roughnessFactor = mix(clamp(arm.g-.27*damp-.45*grain+.07*foot,cliff ? .5 : .36,.97),.88,snow);"],
    ["reflectedLight.indirectDiffuse *= mix((.27+.73*arm.r)*(1.-.21*foot),1.,snow);",
     "reflectedLight.indirectDiffuse *= mix((.2+.82*arm.r)*(1.-.15*foot),1.,snow);"],
    ["reflectedLight.indirectSpecular *= mix((.48+.52*arm.r)*(1.-.40*foot),1.,snow);",
     "reflectedLight.indirectSpecular *= mix((.3+.7*arm.r)*(1.-.40*foot),1.,snow);"],
  ]);
  src = splice(src, "vec3 relief = fracture", "normal = normalize(mat3(viewMatrix)*(facet + relief*(.96-.68*snow)));", `
        relief -= surface * dot(surface,relief);
        vec3 facet = mix(surface,plane,(cliff ? .5 : .6)*(1.-snow)*(1.-.62*foot));
        relief *= 1.-.5*foot;
        `);
  if (useSurface) src = surfaceSun(src, `
        if (directLight.color != vec3(0.)) {
          vec3 L = directLight.direction*mat3(viewMatrix);
          vec3 ray = scnRay(cliff ? scnFrame*L : L, sunN, sunA);
          float lit = cliff ? r5Shadow(scnArm, s0, ray, depth) : r5Shadow(roughnessMap, s0, ray, depth);
          float sh = mix(1., lit, shade0*(1.-share));
          float mi = r5MicroShadow(arm.r, dot(geometryNormal, directLight.direction), .6, cliff ? .9 : .885);
          directLight.color *= mix(r5SunVisibility(sh, mi), 1., snow);
        }`);
  return src;
}

export async function sceneryRock(world: World, material: THREE.MeshStandardMaterial, pending: Promise<R5Set | null>) {
  const set = await pending;
  if (!set) return;
  const prior = material.onBeforeCompile;
  // Check the anchors before swapping textures.
  try {
    const probe = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
    prior.call(material, probe, world.renderer);
    outcropVertex(probe.vertexShader);
    outcropShader(probe.fragmentShader);
  } catch (error) { console.warn(error); return; }
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + "/scenery-rock";
  material.onBeforeCompile = function (shader, renderer) {
    prior.call(this, shader, renderer);
    Object.assign(shader.uniforms, { scnColor: { value: set.color }, scnNrm: { value: set.normal }, scnArm: { value: set.arm } });
    shader.vertexShader = outcropVertex(shader.vertexShader);
    shader.fragmentShader = outcropShader(shader.fragmentShader);
  };
}
