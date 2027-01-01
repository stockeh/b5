import * as THREE from "three";
import { CanopyVolume } from "./forest-canopy";

const { Vector3 } = THREE;
const tau = 2 * Math.PI;
const up = new Vector3(0, 1, 0);
const zero = new Vector3();

function ringRadius(angle: number, y: number) {
  return 1 + .061*Math.sin(angle*3+y*.36) + .04*Math.sin(angle*5);
}

// A 16 m cube around one reference pine. Accumulate the projected area
// of its permanent sprays and spread it into a widening cone below them.
// Both mesh tiers and all eight profiles see exactly the same canopy.
class Crown {
  private readonly density = new Float32Array(16*16*16);

  add(a: THREE.Vector3, b: THREE.Vector3, area: number) {
    for (const t of [.3,.75]) {
      const x = Math.floor(8+a.x+(b.x-a.x)*t);
      const z = Math.floor(8+a.z+(b.z-a.z)*t);
      const y = Math.floor(2+a.y+(b.y-a.y)*t);
      if (x<0 || x>=16 || y<0 || y>=16 || z<0 || z>=16) continue;
      this.density[x+16*z+256*y] += .25*area;
    }
  }

  bake() {
    const d = this.density;
    for (let y=14; y>=0; y--) for (let z=1; z<15; z++) for (let x=1; x<15; x++) {
      const i = x+16*z+256*(y+1);
      d[i-256] += .42*d[i] + .11*(d[i-1]+d[i+1]+d[i-16]+d[i+16]);
    }
  }

  // Filter across cell boundaries at each vertex, including the trunk.
  // Cell 15 can be the upper neighbour only. Clamp each axis separately
  // so even a tip at the volume edge cannot wrap into another row.
  cover(x: number, y: number, z: number) {
    x = THREE.MathUtils.clamp(x+7.5,0,15);
    y = THREE.MathUtils.clamp(y+2,0,15);
    z = THREE.MathUtils.clamp(z+7.5,0,15);
    const ix = Math.min(14,Math.floor(x)), iy = Math.min(14,Math.floor(y)), iz = Math.min(14,Math.floor(z));
    const i = ix + 16*iz + 256*iy;
    x -= ix;
    y -= iy;
    z -= iz;
    const d = this.density;
    const lower = (1-z)*((1-x)*d[i]+x*d[i+1]) + z*((1-x)*d[i+16]+x*d[i+17]);
    const upper = (1-z)*((1-x)*d[i+256]+x*d[i+257]) + z*((1-x)*d[i+272]+x*d[i+273]);
    return lower+y*(upper-lower);
  }
}

// Left, terminal bud and right U coordinates of each bough-atlas cutout.
// Leave a margin around the outer needles for mip filtering.
const boughBounds = [
  [.09, .524, .997], [.13, .56, .94], [.08, .454, .88], [.11, .515, .91],
];
// The outer edges stop short of the stem ends. A seventh vertex bends
// the midrib of a larger spray without splitting both outer edges.
const sprayPoints = [[0,.17], [1,0], [2,.17], [0,.79], [1,1], [2,.79], [1,.5]];
const shootPoints = [[0,0], [2,0], [0,1], [2,1]];

function onSpray(base: THREE.Vector3, tip: THREE.Vector3, sag: number, t: number) {
  const p = base.clone().lerp(tip,t);
  p.y -= sag*(1-Math.abs(2*t-1));
  return p;
}

export function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// Compact indexed vertex streams. Bark UVs use the 2 m capture scale.
// Vertex tint accumulates occlusion near roots and the interior of a crown.
export class Surface {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private uv: number[] = [];
  private indices: number[] = [];
  private twigIndices: number[] = [];
  private detail: number[] = [];
  // Fine twigs taper around their axes before changing mesh. The
  // remaining shared stems and sprays are identical in both versions.
  anchor: THREE.Vector3 | null = null;
  atlas = false;
  mobile = false;
  taper = false;
  private readonly crown?: Crown;
  readonly volume?: CanopyVolume;
  // Revised pines only: per-vertex sky visibility for the needle shader.
  private exposure: number[] = [];
  cheap = false;
  unshadowed = false;

  constructor(crown?: Crown, volume?: CanopyVolume) {
    this.crown = crown;
    this.volume = volume;
  }

  get length() { return this.positions.length / 3; }

  // Bend each needle normal toward the open sky around its own cluster
  // and keep visibility apart from albedo, so the shader can occlude
  // skylight more than direct sun and let light through thin rims.
  private occlude(volume: CanopyVolume) {
    const p = this.positions, c = this.colors, n = this.normals;
    const open = new Vector3(), bent = new Vector3();
    for (let i=0; i<p.length; i+=3) {
      const v = THREE.MathUtils.clamp((volume.sample(p[i],p[i+1],p[i+2],open)-.22)/.56,0,1);
      if (this.atlas) {
        bent.fromArray(n,i);
        const lean = Math.min(1, open.length()*2.2);
        open.y *= .55;
        if (open.lengthSq() > 1e-6) bent.addScaledVector(open.normalize(), .95*lean).normalize();
        bent.toArray(n,i);
        this.exposure.push(v);
        // Older, shaded needles are duller. Sunlit tips run yellow-green.
        c[i] *= .86+.30*v;
        c[i+1] *= .92+.14*v;
        c[i+2] *= 1.02-.16*v;
      } else {
        const ao = .62+.62*v;
        c[i] *= ao; c[i+1] *= ao; c[i+2] *= ao*1.04;
      }
    }
  }

  private shade(crown: Crown) {
    const p = this.positions, c = this.colors;
    for (let i=0; i<p.length; i+=3) {
      const cover = crown.cover(p[i],p[i+1],p[i+2]);
      // Exposed tips carry fresh yellow-green growth. Keep a cooler,
      // dimmer core even when the whole tree is in mountain shade.
      const exposure = 1/(1+.59*cover);
      c[i] *= .59+.81*exposure;
      c[i+1] *= .68+.59*exposure;
      c[i+2] *= .81+.36*exposure;
    }
  }

  vertex(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, tint: number, twig?: THREE.Vector3) {
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.colors.push(tint, tint, tint);
    const a = this.anchor;
    if (twig) this.detail.push(twig.x, twig.y, twig.z);
    else if (a) this.detail.push(a.x-p.x, a.y-p.y, a.z-p.z);
    else this.detail.push(0,0,0);
  }

  quad(i: number, stride: number, colourOnly = false) {
    // Both pine meshes start with exactly the same shadow silhouette.
    // Keep camera-dependent twigs in a suffix for the colour pass only.
    const indices = this.anchor || colourOnly || this.unshadowed ? this.twigIndices : this.indices;
    indices.push(i, i+1, i+stride, i+stride, i+1, i+stride+1);
  }

  // Parallel transport around a tapered curved limb. A buried skirt keeps
  // roots anchored on steep slopes and across terrain LOD transitions.
  limb(points: THREE.Vector3[], radii: number[], sides: number, tint: number, bole = false) {
    let distance = 0;
    const radial = new Vector3(0,0,1), axis = new Vector3(), side = new Vector3();
    const point = new Vector3(), n = new Vector3();
    // Close the main trunk on a full repeat. Let narrow limbs use just
    // their own share of the 2 m scan, starting at their branch junction.
    const span = bole ? 1 : radii[0] * Math.PI;
    const u = bole ? 0 : points[0].x*.53 + points[0].z*.38;
    const v = bole ? 0 : points[0].y*.5;
    const step = tau/sides;
    const inverseChord = bole ? .5/Math.sin(step) : 0;
    // Close the fine deadwood and bud tips with a point. Keep complete
    // rings on the knees where the side branches attach.
    const pointed = sides === 3 && (this.mobile || this.anchor !== null ||
      ((this.crown || this.volume) && radii[radii.length-1] < .014));
    const radius = this.taper || this.anchor ? new Vector3() : undefined;
    for (let j = 0; j < points.length; j++) {
      const p = points[j];
      const a = Math.max(0,j-1), b = Math.min(j+1,points.length-1);
      const prev = points[a], next = points[b];
      axis.subVectors(next,prev).normalize();
      if (Math.abs(radial.dot(axis)) > .98) radial.set(1, 0, 0);
      side.crossVectors(axis,radial).normalize();
      radial.crossVectors(side,axis);
      distance += p.distanceTo(prev);
      // Use the slope between neighbouring rings for the light caught
      // by flared roots. The same taper continues up the slender leader.
      const taper = bole ? (radii[a]-radii[b])/prev.distanceTo(next) : 0;
      const collar = !bole && j === 0 && radii[0] > .026 ? .69 : 1;
      const ao = collar*(.37 + .63*THREE.MathUtils.smoothstep(p.y, -.08, 1));
      if (pointed && j === points.length-1) {
        const tip = this.length, indices = this.anchor || this.unshadowed ? this.twigIndices : this.indices;
        for (let i=tip-sides-1; i<tip-1; i++) indices.push(i,i+1,tip);
        this.vertex(p,axis,u+span*.5,v+distance*.5,tint*ao,radius?.setScalar(0));
        break;
      }
      for (let i = 0; i <= sides; i++) {
        const angle = tau * i / sides;
        const sine = Math.sin(angle), cosine = Math.cos(angle);
        n.copy(radial).multiplyScalar(cosine).addScaledVector(side,sine);
        point.copy(p).addScaledVector(n, radii[j]*ringRadius(angle,p.y));
        if (i < sides && j+1 < points.length-(pointed ? 1 : 0)) this.quad(this.length, sides+1);
        if (bole) {
          // Follow the flutes around the stem using the two adjacent
          // radii. Both copies of the UV seam have the same normal.
          const slope = (ringRadius(angle+step,p.y)-ringRadius(angle-step,p.y))*inverseChord;
          n.addScaledVector(radial,slope*sine).addScaledVector(side,-slope*cosine)
            .addScaledVector(axis,taper).normalize();
        }
        this.vertex(point, n, u+span*i/sides, v+distance*.5, tint*ao, radius?.subVectors(p,point));
        if (bole && (this.crown || this.volume)) {
          // Broad weathering follows the flutes. The orange inner plates
          // show through high on the bole, above the dark root skirt.
          const fluting = Math.sin(4*angle+.38*p.y) + .61*Math.sin(2*angle-.86*p.y);
          const age = THREE.MathUtils.smoothstep(p.y,.2,3.6);
          const k = this.colors.length-3;
          this.colors[k] *= .88+.20*age+.17*fluting;
          this.colors[k+1] *= .95+.07*age+.12*fluting;
          this.colors[k+2] *= 1.02-.07*age+.08*fluting;
        }
      }
    }
  }

  // The two tapering tips share the final triangular ring of a twig.
  // This keeps the silhouette closed at the crotch for the same twelve
  // faces as a single two-segment limb.
  fork(base: THREE.Vector3, joint: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3,
       radius: number, tint: number) {
    this.limb([base,joint],[radius,radius*.62],3,tint);
    const ring = this.length-4;
    const uv = 2*(ring+1);
    const indices = this.anchor ? this.twigIndices : this.indices;
    for (const end of [a,b]) {
      const tip = this.length;
      const axis = end.clone().sub(joint);
      const v = this.uv[uv+1] + .5*axis.length();
      this.vertex(end,axis.normalize(),this.uv[uv],v,tint);
      for (let i=ring; i<ring+3; i++) indices.push(i,i+1,tip);
    }
  }

  // These bare terminal shoots are only 1–14 mm in radius. A tapered
  // strip follows the same centreline with two vertices per joint. Keep
  // the strips after the shadow prefix, below even a desktop shadow texel.
  twig(points: THREE.Vector3[], radii: number[], tint: number) {
    let distance = 0;
    const offset = new Vector3();
    for (let i=0; i<points.length; i++) {
      const point = points[i], prev = points[Math.max(0,i-1)];
      const next = points[Math.min(i+1,points.length-1)];
      const axis = next.clone().sub(prev).normalize();
      const n = up.clone().cross(axis).normalize();
      distance += point.distanceTo(prev);
      const start = this.length;
      for (const side of [-1,1]) {
        offset.copy(axis).multiplyScalar(side*radii[i]);
        this.vertex(point,n,side*radii[0],distance*.5,tint,offset);
      }
      if (i) this.twigIndices.push(start-2,start-1,start, start,start-1,start+1);
    }
  }

  // The triangular ring thins around the joint. Keep all three ends
  // fixed, including the stem leading back inwards.
  pineTwig(origin: THREE.Vector3, joint: THREE.Vector3, terminal: THREE.Vector3,
           spur: THREE.Vector3, radius: number) {
    const ring = this.length;
    this.limb([joint,terminal], [radius,.002], 3, 1.14);
    const uv = 2*(ring+1);
    for (const end of [origin,spur]) {
      const tip = this.length;
      const axis = end.clone().sub(joint);
      const inward = end === origin;
      const v = this.uv[uv+1] + (inward ? -.5 : .5)*axis.length();
      this.vertex(end,axis.normalize(),this.uv[uv],v,inward ? .88 : 1.06,zero);
      for (let j=ring; j<ring+3; j++) {
        if (inward) this.twigIndices.push(j+1,j,tip);
        else this.twigIndices.push(j,j+1,tip);
      }
    }
  }

  // Each spray bends toward the sky. Normals describe a convex tuft of
  // needles even at the intermediate LOD where the silhouette is alpha-tested.
  spray(base: THREE.Vector3, tip: THREE.Vector3, roll: number, width: number,
        value: number, curved: boolean, colourOnly = false) {
    const axis = tip.clone().sub(base).normalize();
    const side = axis.clone().cross(up).normalize().applyAxisAngle(axis, roll);
    const normal = side.clone().cross(axis);
    // Different shoots expose different needle ages and amounts of bare
    // twig. Derive the texture from the endpoint, never from draw order.
    const pattern = Math.sin(tip.x*16.93+tip.z*57.93+tip.y*22.57)*493.23;
    const sample = pattern - Math.floor(pattern);
    const tile = !this.atlas || sample < .30 ? 0 : sample < .60 ? 1 : sample < .82 ? 2 : 3;
    // Russet patches of previous years' needles survive on older arms.
    // Tie each patch to the shoot so it vanishes with the same geometry.
    const dry = Math.max(0,1-8*sample)*(1-THREE.MathUtils.smoothstep(tip.y,4,11));
    const bounds = boughBounds[tile];
    // A short shoot carries a narrow spray. Preserve the proportions of
    // the photographed needles on the small spurs around the terminal bud.
    const reach = base.distanceTo(tip);
    width = Math.min(width,(this.volume ? 1.55 : 1.42)*reach+.055);
    if (!this.anchor && !colourOnly) {
      this.crown?.add(base,tip,width*reach);
      this.volume?.add(base,tip,width*reach);
    }
    const skew = .18*Math.cos(pattern);
    // Fold the wings about the woody midrib and let the outer ends droop.
    // Limit the fore-aft displacement relative to the shoot's length so
    // a twisted tip cannot double back past its own root.
    const curl = .16 + .19*sample;
    const twist = .58*Math.sin(pattern);
    // Average the spray's normals toward the sun-exposed outside of the
    // crown. Adjacent needles then catch light as one branching cluster.
    const outside = new Vector3(tip.x, 1.3, tip.z).normalize();
    const sag = curved ? Math.min(width,reach)*(.089+.103*sample) : 0;
    const a = this.length;
    // Keep the bent midribs on the primary boughs. Shorter side shoots
    // only need the two outer edges to carry the same scanned needles.
    const simple = this.mobile ? (!curved || this.anchor !== null || colourOnly) : this.cheap;
    for (let k=0; k<(simple ? 4 : curved ? 7 : 6); k++) {
      // Trim the transparent corners in both colour and depth passes.
      // The centre vertices follow the photographed stem to its bud.
      const [i,t] = (simple ? shootPoints : sprayPoints)[k];
      const centre = .5+(bounds[1]-.5)*t;
      const s = i === 1 ? 0 : bounds[i]-centre;
      const edge = 2*s;
      const fold = simple ? 0 : curl*(.36+.79*t+skew*edge);
      const p = onSpray(base,tip,sag,t);
      if (simple) {
        // With only one diagonal, a twisted strip would carry its stem
        // off the centreline where the smaller side shoots attach.
        p.addScaledVector(side,.96*width*s);
      } else {
        p.addScaledVector(side, width*s*(.86+.22*t+skew*edge))
          .addScaledVector(normal, width*(twist*s*(t-.5)-fold*edge*edge))
          .addScaledVector(axis,Math.min(width,reach)*s*(.24*twist+skew*(t-.5)));
        p.y -= .11*t*edge*edge*width;
      }
      const n = normal.clone().multiplyScalar(.34).addScaledVector(side, (1.28+fold)*s)
        .addScaledVector(axis, .12 + t*.41).addScaledVector(outside,.47).normalize();
      const u = this.atlas ? (tile%2+centre+s)*.5 : centre+s;
      const v = this.atlas ? (Math.floor(tile*.5)+.003+t*.994)*.5 : t;
      this.vertex(p,n,u,v,this.volume ? value*(.62 + .46*t + .05*edge*edge) : value*(.35 + .71*t + .061*edge*edge));
      const rgb = this.colors.length-3;
      this.colors[rgb] *= .92 + .11*sample + .77*dry;
      this.colors[rgb+1] *= 1.01 - .10*dry;
      this.colors[rgb+2] *= .85 + .32*sample - .20*dry;
    }
    if (simple) this.quad(a,2,colourOnly || (this.mobile && width < (this.volume ? .95 : .77)));
    else if (curved) {
      const indices = this.anchor || colourOnly ? this.twigIndices : this.indices;
      indices.push(a,a+1,a+6, a,a+6,a+3, a+3,a+6,a+4,
                   a+1,a+2,a+6, a+6,a+2,a+5, a+6,a+5,a+4);
    } else {
      this.quad(a,3,colourOnly);
      this.quad(a+1,3,colourOnly);
    }
    return sag;
  }

  geometry() {
    if (this.crown) this.shade(this.crown);
    if (this.volume) this.occlude(this.volume);
    const mesh = new THREE.BufferGeometry();
    mesh.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    // The scan and twig junctions keep full-precision positions and UVs.
    // Half floats hold HDR tints and unit normals without clamping.
    const Packed = "Float16Array" in globalThis ? THREE.Float16BufferAttribute : THREE.Float32BufferAttribute;
    mesh.setAttribute("normal", new Packed(this.normals, 3));
    if (this.exposure.length) {
      const rgba = new Float32Array(4*this.exposure.length);
      for (let i=0; i<this.exposure.length; i++) {
        rgba[4*i] = this.colors[3*i]; rgba[4*i+1] = this.colors[3*i+1];
        rgba[4*i+2] = this.colors[3*i+2]; rgba[4*i+3] = this.exposure[i];
      }
      mesh.setAttribute("color", new Packed(rgba, 4));
    } else mesh.setAttribute("color", new Packed(this.colors, 3));
    mesh.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.detail.some(value => value !== 0)) {
      mesh.setAttribute("branchOffset", new THREE.Float32BufferAttribute(this.detail, 3));
    }
    if (this.twigIndices.length) mesh.userData.shadowCount = this.indices.length;
    mesh.setIndex(this.indices.concat(this.twigIndices));
    return mesh;
  }
}

function polar(angle: number, radius: number, y: number) {
  return new Vector3(radius*Math.cos(angle), y, radius*Math.sin(angle));
}

export function pine(variant: number, detail: boolean, atlas = false, mobile = false, revised = false) {
  const rand = seeded(4839 + 241*variant);
  const crown = new Crown();
  const volume = revised && atlas ? CanopyVolume.shared(2*variant+(mobile ? 1 : 0)) : undefined;
  const bark = volume ? new Surface(undefined,volume) : new Surface(crown);
  const sprays = volume ? new Surface(undefined,volume) : new Surface(crown);
  // A separate stream fills out the crown without moving any limb.
  const fill = seeded(variant*3571+211);
  sprays.atlas = atlas;
  sprays.mobile = bark.mobile = mobile;
  // The middle mesh has no growing twigs. Reuse their offset channel
  // to taper the wood in place during the change to an atlas profile.
  bark.taper = mobile && !detail;
  // 12 m × 6 m reference specimens, rescaled to individual LiDAR measurements.
  const lean = polar(rand()*tau, .18+1.16*rand(), 0);
  const form = seeded(1098+variant*1663);
  const bend = polar(form()*tau, .09+form()*.31, 0);
  const pitch = form()*2.22;
  function leader(t: number) {
    const p = new Vector3(.085*Math.sin(9*t), 12*t, .093*Math.sin(11*t));
    return p.addScaledVector(lean,t*t).addScaledVector(bend,t*Math.sin(pitch+8*t));
  }
  const girth = .161+.094*rand();
  const sections = mobile ? 13 : 18;
  const path = [-.072, 0, .021, ...Array.from({length: sections}, (_, i) => (i+1)/sections)];
  bark.limb(path.map(leader), path.map(t => girth*(.05+Math.pow(1-t,.8) +
    .41*Math.exp(-Math.max(t,0)*68))), mobile ? 8 : 11, .98, true);
  {
    const roots = seeded(37119+variant*913);
    for (let i=0; i<6; i++) {
      const angle = i*2.4+roots()*.56;
      const axis = polar(angle,1,0);
      const shoulder = axis.clone().multiplyScalar(girth*1.30);
      shoulder.y = .038;
      const tip = polar(angle+.23, .39+.22*roots(), -.51);
      const base = leader(.028+roots()*.044);
      // Buried root flares add nothing to the shadow map.
      bark.unshadowed = !!volume;
      bark.limb([base,shoulder,tip],[girth*.46,girth*.62,.031],4,1.09);
      bark.unshadowed = false;
    }
  }

  // Branch tiers grow in whorls with missing limbs, stubs and a variable
  // live-crown ratio. Keep the same random sequence at both resolutions.
  const start = [.14,.42,.22,.19,.32,.37,.19,.39,.24][variant];
  const branchCount = 57 + Math.floor(rand()*21);
  const mature = variant % 3 !== 2;
  // Some crowns sweep up like candelabra, others hang under old snow
  // loads. Vary the angle together across neighbouring branch whorls.
  const sweep = [-.08,.14,.19,-.14,.04,.10,-.05,-.12,.15][variant];
  const dry = seeded(variant+15);
  const growth = seeded(variant*793+459);
  const clusters = seeded(variant*1213+58);
  const timber = seeded(variant*2909+934);
  const habit = seeded(variant*4483+197);
  const buds = seeded(variant*1667+870);
  const wind = tau*rand();
  const rings = (mature ? 14 : 18) + variant%4;
  const whorls = seeded(4189*variant+831);
  // A short season leaves a thin tier of branches all around the stem.
  // The next tier can reach past it on the sheltered side of the crown.
  const seasons = Array.from({ length: rings+2 }, () => whorls()*2-1);
  const second = [0,3,4,6,8].includes(variant);
  const split = .38+form()*.29;
  const splitAxis = polar(wind,1.13+form()*.89,0);
  function sideLeader(t: number) {
    const u = (t-split)/(1-split);
    return leader(t).addScaledVector(splitAxis,Math.sin(u*1.52));
  }
  if (second) {
    const path = Array.from({length:9},(_,i) => i/8);
    const centre = path.map(u => sideLeader(split+u*(.918-split)));
    bark.limb(centre,path.map(u=>girth*(.45-.407*u)),5,.92);
  }
  for (let k = 0; k < branchCount; k++) {
    // Limbs of one year's growth cluster at the same height. Older
    // ponderosas carry long, sagging arms below a rounder upper crown.
    const age = (.90*k + rand()*.42)/branchCount;
    const level = .08 + Math.min(.90, age + .009*Math.sin(79*age+pitch));
    const crownHeight = THREE.MathUtils.smoothstep(level,.27,.48);
    const year = level*rings;
    const collar = Math.round(year);
    const season = seasons[collar];
    const t = level + (collar-year)*(.55+.19*season)*crownHeight/rings;
    const angle = k*2.40 + rand()*.92;
    const live = level > start && rand() > .07;
    const fraction = (level-start)/(1-start);
    const lee = Math.cos(angle-wind);
    const forked = second && t > split && t < .91 && lee > .21;
    const scallop = Math.sin(fraction*15+pitch)+lee*.51;
    const spread = Math.pow(Math.max(0, 1-fraction), mature ? .26 : .49)
      * (1 + .18*lee) * (.90 + .22*Math.sin(fraction*4.21)+.13*scallop);
    // Keep the low arms inside the surveyed envelope. Their needle
    // sprays add nearly another metre past the wood. Only the higher
    // whorls are free to overhang the lane.
    const reachLimit = 1.98 + 2.54*THREE.MathUtils.smoothstep(level,.28,.64);
    const vigour = .97 + crownHeight*(.142*season + .062*lee + (mature ? 0 : .083));
    const length = live ? Math.min(reachLimit,(.37 + 2.39*spread)*(.61+.69*rand())*(forked ? .74 : 1)*vigour)
      : .08+1.19*rand()**3;
    const aspect = Math.sin(angle*2+pitch+level*3.4);
    const lift = live ? -.27 + .39*fraction + rand()*.40
      + (sweep+.11*aspect)*(1-fraction) + .095*season*crownHeight : -.31+.59*rand();
    const bend = rand()*.73-.365 + .23*Math.sin(wind-angle);
    const base = forked ? sideLeader(t) : leader(t);
    const sag = live ? (.062+.134*habit())*(1-fraction) : .086+.08*aspect;
    // Older arms bend under their own weight, then turn up into the
    // current crown. Vary the bend point and the exposed length of wood.
    const fork = polar(angle-.08*aspect, length*(.41+.077*aspect), length*(lift*.42-sag)).add(base);
    const tip = polar(angle+bend*.54, length*(.71+.036*lee), length*(lift*.70-.31*sag)).add(base);
    const r = ((1.02-level)*.062 + .011) * (live ? 1+.19*aspect : .8-.26*aspect);
    const longArm = !mobile && live && level > .71 && length > 2.28;
    if (!mobile && !live && length > .45 && level < .46) {
      // Thicker branch collars where broken limbs have healed over.
      const collar = base.clone().lerp(fork,.53);
      collar.y += .04*aspect;
      bark.limb([base,collar,fork,tip],[r*1.57,r*1.17,r*.63,r*.23],4,.86);
    } else if (!longArm) {
      // The last few centimetres of a tapered arm can fall below one
      // sample against the sky. Carry the wood into the central spray
      // so the joint stays visible behind the thin scanned stem.
      const support = live ? crownHeight*THREE.MathUtils.smoothstep(length,.74,1.83) : 0;
      const outer = support ? tip.clone().lerp(fork,-.36*support) : tip;
      // Limbs hidden inside their own needles, and stubs near one shadow
      // texel, are covered by the sprays that cast around them.
      bark.unshadowed = !!volume && (live ? level > .45 || r < .034 : r < .04 || length < .5);
      bark.limb([base,fork,outer], [r*1.24,r*.75 + .007*support,r*.27],3,.86);
      bark.unshadowed = false;
    }
    if (detail && level > .165 && level < .61 && timber() > .74) {
      // The lower deadwood retains crooked secondary forks and a few fine,
      // hanging twigs beneath the live needles. Keep old stems near the
      // clear-bole specimens short enough to preserve road clearance.
      const span = (.52+timber()*1.14)*(level<.25 && start>.28 ? .54 : 1);
      const a = angle+timber()*.69-.34;
      const elbow = base.clone().add(polar(a,span*.47,span*(timber()*.25-.21)));
      const end = elbow.clone().add(polar(a+.19,span*.45,span*(timber()*.37-.25)));
      bark.anchor = base;
      bark.limb([base,elbow,end],[r*.67,r*.48,.008],4,1.22);
      for (const j of [-1,1]) {
        const start = j>0 ? elbow : end;
        const shoot = polar(a+j*(.63+.62*timber()),span*.29,span*(timber()*.47-.39)).add(start);
        const last = shoot.clone().add(polar(a+j*.94,span*.24,span*(timber()-.61)*.31));
        bark.limb([start,shoot,last],[.015,.008,.003],3,1.42);
        const droop = polar(a-j*.56,span*.15,span*(timber()-.75)*.27).add(shoot);
        bark.limb([shoot,droop],[.008,.001],3,1.68);
      }
      bark.anchor = null;
    }
    if (!live) {
      // Both levels must advance the same tip generator past deadwood.
      if (length > .35) {
        bark.anchor = fork;
        for (const j of [-1,1]) {
          const end = fork.clone().add(polar(angle+j*(.55+dry()), length*(.29+dry()*.28), -.15+dry()*.33));
          const twig = end.clone().add(polar(angle+j*.51, length*.22, dry()*.19));
          if (detail) {
            bark.limb([fork,end], [r*.40,.004], 3, 1.42);
            bark.limb([end,twig], [.008,.001], 3, 1.73);
          }
        }
        bark.anchor = null;
      }
      continue;
    }
    if (detail && !mobile && level > .30 && level < .79 && length > 1.8 && aspect < -.47) {
      // A few bare spurs survive under the main arms after losing their
      // needles. Keep them on the same elbow throughout the near fade.
      const joint = fork.clone().add(polar(angle+1.21,.135*length,-.068*length));
      const end = joint.clone().add(polar(angle+.85,.17*length,-.046*length));
      const stub = joint.clone().add(polar(angle+1.91,.11*length,-.092*length));
      bark.anchor = fork;
      bark.limb([fork,joint,end],[r*.42,r*.26,.003],3,.96);
      bark.limb([joint,stub],[r*.19,.002],3,1.23);
      bark.anchor = null;
    }
    const shade = (.63 + .33*t + rand()*.45);
    const roll = rand()*1.50-.75;
    const extent = .37 + .32*length;
    // Fill a few of the exposed upper forks with vigorous side shoots.
    // Keep the canopy open around the older wood lower down.
    if (level > .65 && buds() < (mature ? .66 : .37)) {
      const heading = angle + (buds()-.5)*1.54;
      const end = polar(heading,extent*(.38+.35*buds()),extent*(.43+.50*buds())).add(fork);
      sprays.spray(fork,end,roll+.87,extent,.89*shade,false);
    }
    // Stagger the alternate lateral shoots along the two sections of
    // wood. Leave a short length of bare limb between successive fans.
    const stagger = Math.sin(2.73*angle + pitch + year);
    for (let i = -1; i <= 1; i++) {
      const offset = i*stagger;
      const turn = angle+bend + i*(.55+.53*rand()) - .17*stagger;
      const origin = i === 0 ? tip.clone().lerp(fork,.18) :
        offset > 0 ? fork.clone().lerp(tip,.41*offset) : fork.clone().lerp(base,-.31*offset);
      const reach = length*(i ? .617-.098*offset : .51);
      const end = polar(turn, reach*(.72+.43*rand()), (.15+lift*.45)*extent*(.25+1.26*rand())
        + extent*(.085*offset+.064*season*crownHeight))
        .add(origin);
      const width = (.73+.47*rand()) * (extent + .157*length) * (.97-.066*offset);
      const tilt = roll+i*(.51+.18*aspect);
      // Bend the centre shoot and the more steeply tilted side fan.
      const curved = i === 0 || i === Math.sign(roll) || (!mobile && width > 1.46);
      const light = shade*(1+.11*offset+.061*season);
      // Ponderosa tufts stand around the shoot. Steeper side fans show
      // their full face from the road, closing the gaps between whorls.
      const fuller = volume ? 1.1 : 1;
      const lean = volume && i ? tilt + i*.3 : tilt;
      const drop = sprays.spray(origin, end, lean, width*fuller, light, curved);
      if (i === 0 && longArm) {
        // The longest upper arms need one last bend to follow the
        // drooping midrib, particularly when silhouetted against the sky.
        const outer = onSpray(origin,end,drop,.52);
        bark.unshadowed = !!volume;
        bark.limb([base,fork,origin,outer],[r*1.24,r*.87+.009,r*.59+.006,.003],3,.86);
        bark.unshadowed = false;
      }
      // Branch from the bent midrib, including on the underside where
      // detached shoots would otherwise show against a bright sky.
      const stem = onSpray(origin,end,drop,.20+growth()*.30);
      const side = growth()>.5 ? 1 : -1;
      const spur = stem.clone().add(polar(turn+side*(.60+.75*growth()),
        reach*(.38+.43*growth()),width*(-.33+.63*growth())));
      // Deliberately break up the projected edges. A second spray leaves
      // the first at a different inclination rather than staying coplanar.
      const supported = i === 0 || growth()>.27;
      sprays.cheap = !!volume;
      if (supported) {
        sprays.spray(stem, spur, tilt+side*1.22, width*.59*(volume ? 1.2 : 1), light*.91, false);
      }
      if (i === 0 || clusters()>.54) {
        // Terminal tufts turn upward and fan apart. The outer ends are
        // rounded and slightly brighter than the shaded interior needles.
        const apex = onSpray(origin,end,drop,.43+.32*clusters());
        const spray = polar(turn-side*(.49+.47*clusters()),width*(.33+.36*clusters()),
          width*(.12+.45*clusters())).add(apex);
        sprays.spray(apex,spray,-tilt+.84,width*(.46+.19*clusters())*(volume ? 1.2 : 1),light*1.04,false);
      }
      if (volume && (i === 0 || (!mobile && fill() < .35))) {
        // Cross the main fan with an upright tuft at the same node.
        // Seen edge-on from below, one flat card reads as a thin stroke.
        const node = onSpray(origin,end,drop,.30+.25*fill());
        const tuft = polar(turn+(fill()-.5)*.7, reach*(.42+.2*fill()), width*(.10+.28*fill())).add(node);
        sprays.spray(node,tuft,lean+(lean > 0 ? -1.35 : 1.35),width*.7,light*.97,false,mobile);
      }
      const pinch = stem.clone().lerp(spur,.54);
      const terminal = onSpray(origin,end,drop,.73);
      if (detail) {
        bark.anchor = stem;
        if (!mobile) bark.pineTwig(origin,stem,terminal,spur,r*.42);
        else bark.limb([stem,pinch],[r*.34,.002],3,1.04);
      }
      for (const j of [-1,1]) {
        const bud = j === side ? pinch : terminal;
        const heading = turn + j*(.59+dry()*.82);
        const size = width*(.22+.27*dry());
        const shoot = bud.clone().add(polar(heading,size*(.89+.42*dry()),size*(dry()-.33)));
        const cant = tilt+j*(.31+dry()), span = size*(.75+.39*dry()), tint = light*(.81+.31*dry());
        // Preserve broad outer fans all the way to the distant atlas.
        // An outward reach carries more silhouette than an equally long
        // shoot pointing into the crown. These share their parent shadow.
        const extent = Math.hypot(shoot.x,shoot.z);
        const reach = extent - Math.hypot(bud.x,bud.z);
        // Only keep a fan on the side spur if a shared spray connects
        // it to the parent. The fine wooden twig tapers away up close.
        const retain = (j !== side || supported) && size + .11*Math.min(3.5,extent) + .15*reach > (volume ? (mobile ? 1.1 : .95) : .87);
        if (!retain && !detail) continue;
        // Keep the folded, larger close-up tips on desktop. Phones drop
        // the smallest of them, which the fuller fans now cover.
        if (volume && !retain && mobile && size < .36) continue;
        if (volume && !mobile) sprays.cheap = retain || size < .4;
        sprays.anchor = retain ? null : stem;
        sprays.spray(bud,shoot,cant,span,tint,size>.31,retain);
      }
      sprays.cheap = false;
      bark.anchor = sprays.anchor = null;
    }
  }

  // A single upright leader with an uneven last whorl of shorter tips.
  for (let i = 0; i < 5; i++) {
    const root = leader(.915 + .024*Math.sin(i*2.4+pitch));
    const top = leader(1).add(polar(pitch+2.4*i,i ? .33+.31*rand() : .05,i ? -.36*rand() : .14));
    sprays.spray(root, top, i*.8, .64, 1, true);
  }
  if (second) for (let i=0;i<8;i++) {
    const at = .79+form()*.12;
    const size = (.25+form()*.99)*(1-(at-.79)*3);
    const upper = sideLeader(at).add(polar(i*2.4,size,.31+form()*.64));
    sprays.spray(sideLeader(at), upper, form()*1.97-.9, size+.49,1.11,false);
  }
  if (volume) volume.bake();
  else crown.bake();
  return { bark: bark.geometry(), sprays: sprays.geometry() };
}

type WinterFork = Parameters<Surface["fork"]>;

// Split the longest whips once more at a lateral bud. Keep the surveyed
// crown outline and the seed of the parent tree independent of these tips.
function winterCrown(tree: Surface, forks: WinterFork[], budSpacing = Infinity) {
  const buds = seeded(831);
  const first = tree.length;
  for (const [base,joint,end,spur,r,tint] of forks) {
    const axis = end.clone().sub(joint);
    const length = axis.length();
    if (length < budSpacing*(.64+.77*buds())) {
      tree.fork(base,joint,end,spur,r,tint);
      continue;
    }
    const angle = Math.atan2(axis.z,axis.x) + (buds()<.5 ? -1 : 1)*1.4;
    const elbow = joint.clone().lerp(end,.38+.22*buds()).add(polar(angle,length*.097,-.122*length));
    const bud = elbow.clone().lerp(end,.46+buds()*.43);
    bud.add(polar(angle,length*(.18+.22*buds()),length*.137));
    // Bury the new stem in the taper of its parent.
    tree.fork(base,joint,elbow,spur,r,tint);
    tree.fork(joint.clone().lerp(elbow,.64),elbow,end,bud,r*.72,tint*1.18);
  }
  const mesh = tree.geometry();
  // The smallest shoots are below the light's texel size. The parent
  // limbs cast the winter silhouette, including in headlamp shadows.
  if (forks.length) mesh.userData.shadowCount = mesh.index!.array.findIndex(i => i >= first);
  // A warm cast to the dormant buds, shading into the older grey wood.
  const tint = mesh.getAttribute("color");
  for (let i=first; i<tint.count; i++) {
    const v = tint.getX(i);
    tint.setXYZ(i,v*1.28,v*1.04,v*.85);
  }
  return mesh;
}

// Dormant Gambel oak and mountain-mahogany-like thickets along road cuts.
export function brush(variant: number, mobile = false) {
  const rand = seeded(7919 + variant*107);
  const buds = seeded(495 + variant*83);
  const stem = new Surface();
  const forks: WinterFork[] = [];
  function fork(start: THREE.Vector3, angle: number, reach: number, rise: number, r: number, depth: number) {
    // Rise together out of the root collar before spreading. Long,
    // shallow stems otherwise disappear into a bank and resurface as
    // apparently detached forks several decimetres uphill.
    const opening = depth === 2 ? .19+rand()*.15 : .31+rand()*.45;
    const knee = polar(angle+.41*(buds()-.5), reach*opening, rise*(depth === 2 ? .55 : .34+buds()*.23)).add(start);
    const tip = polar(angle+rand()*.63-.315, reach, rise).add(start);
    const tint = 1.05+.53*buds() + (depth === 1 ? .29 : 0);
    if (!mobile) stem.limb([start,knee,tip], [r,r*.72,r*.47], 3, tint);
    else if (depth === 2) stem.twig([start,knee,tip], [r,r*.72,r*.47], tint);
    const tips: THREE.Vector3[] = [];
    for (let j=-1; j<=1; j++) {
      const from = j ? knee : tip;
      const heading = angle + j*(.7 + rand()*1.8), spread = (.1 + .28*rand())*rise;
      const height = rise*(.22+.68*rand());
      if (depth > 1) fork(from,heading,spread,height,r*.59,depth-1);
      else {
        const fan = .79+.42*rand();
        tips.push(polar(heading+.63*(rand()-.5),spread*fan,height).add(from));
      }
    }
    if (depth === 1) {
      // A single upright extension with two smaller shoots breaking from
      // a node lower down. The phone strips preserve the three endpoints.
      const [left,leader,right] = tips;
      const node = knee.clone().lerp(left,.28+.13*buds()).lerp(right,.14);
      if (mobile) {
        stem.twig([start,knee,tip,leader],[r,r*.72,r*.54,r*.19],tint);
        stem.twig([knee,left],[r*.58,r*.16],tint);
        stem.twig([knee,right],[r*.53,r*.15],tint);
      } else {
        stem.limb([tip,leader],[r*.66,r*.19],3,tint);
        forks.push([knee,node,left,right,r*.87,tint]);
      }
    }
  }
  for (let i = 0; i < 15; i++) {
    const a = i*2.4;
    fork(polar(a, rand()*.105, -.19), a, rand()*1.12, .49+.78*rand(), .006+.014*rand(), 2);
  }
  return mobile ? stem.geometry() : winterCrown(stem,forks);
}

// The upper residential clearing contains a stand of leafless aspens.
// Build an open, irregular crown with an ascending leader and fine twigs.
// Pale bark gives way to dark scars and smaller branches by vertex tint.
export function aspen(variant: number, distant = false, mobile = false) {
  const stem = new Surface();
  const rand = seeded(197*variant+7349);
  const buds = seeded(416*variant+6251);
  const lean = polar(tau*rand(), .37+rand()*.65, 0);
  function trunk(t: number) {
    return new Vector3(.088*Math.sin(t*11), 12*t, .109*Math.sin(t*16)).addScaledVector(lean,t);
  }
  const sections = distant || mobile ? 13 : 26;
  // Give the pale stems a root flare. Reuse the first above-ground
  // ring and register it across both LODs to keep the grove anchored.
  const steps = [-.067, 0, .025, ...Array.from({ length: sections-1 }, (_,i) => (i+2)/sections)];
  stem.limb(steps.map(trunk), steps.map(t => .108*(1-t**2)+.014+.051*Math.exp(-Math.max(0,t)*68)),
    distant ? 6 : mobile ? 8 : 11, 1, true);
  for (let i=0; i<38; i++) {
    const t = .27 + .70*(i+rand())/38;
    const angle = 2.43*i+rand()*.8;
    const size = Math.min(1.3, (1-t)*6) * (.58+.68*rand());
    const reach = size*(.84+.72*rand());
    const rise = Math.min((1-t)*12, size*(.74+1.26*rand()));
    const a = trunk(t);
    // Vary the elbows while retaining each main bud at both resolutions.
    const bend = Math.sin(angle*3.31);
    const b = a.clone().add(polar(angle+.15*bend,reach*(.59+.09*bend),rise*(.33+.13*Math.cos(angle))));
    const c = a.clone().add(polar(angle+.36*rand()-.18, reach,rise));
    const limb = distant ? [a,b,c] : new THREE.CatmullRomCurve3([a,b,c]).getPoints(4);
    if (!distant) {
      // Let each year's growth change direction a little either side of
      // the main elbow. Its position still matches the distant stand.
      limb[1].add(polar(angle+Math.PI/2,.024*reach*bend,.021*rise*Math.sin(angle)));
      limb[3].add(polar(angle-Math.PI/2,.039*reach*bend,.035*rise*Math.cos(3*angle)));
    }
    const thick = (.024+.015*rand()) * Math.min(1,(1-t)*4);
    const frost = THREE.MathUtils.smoothstep(t,.35,.91);
    // Preserve every main fork on the far stand. A little extra width
    // accounts for the unresolved secondary shoots. Consume the same
    // random draws at both resolutions to keep the endpoints registered.
    if (distant) stem.twig(limb,[1.2*thick,.74*thick,.28*thick],.38+.36*frost);
    // Use the same camera-facing strips on thin mobile branches, keeping
    // every bend and junction with the finer shoots in the foreground.
    else if (mobile) stem.twig(limb, limb.map((_,i) => thick*(1.25-.24*i)), .38+.36*frost);
    else stem.limb(limb, limb.map((_,i) => thick*(1-.21*i)), 4, .38+.36*frost);
    if (!distant && t < .7) {
      // Dark branch collar where the old growth has scarred the white bark.
      const scar = a.clone().add(polar(angle, .16*(1-t*t), .045));
      stem.limb([a, scar], [thick*1.88,.012], mobile ? 3 : 6, .08);
    }
    for (const side of [-1,1]) {
      const at = 1+rand()*3;
      const heading = angle + side*(.47+rand());
      if (distant) continue;
      // Alternating buds along the actual centreline of each curved limb.
      // The older wood bends outwards, the new growth reaches upwards.
      const segment = Math.floor(at);
      const start = limb[segment].clone().lerp(limb[segment+1],at-segment);
      const spread = reach*(.57+.69*buds()), extension = rise*(.53+.73*buds());
      const mid = start.clone().add(polar(heading, spread*.29, extension*(.09+.13*buds())));
      const tip = mid.clone().add(polar(heading-side*(.24+.54*buds()), spread*.16, extension*.34));
      const spur = mid.clone().add(polar(heading+side*(.61+buds()),spread*.19,extension*(.11+.23*buds())));
      const end = c.clone().add(polar(heading,reach*(.13+.18*buds()),rise*(.12+.19*buds())));
      const tint = .14+.38*frost+.12*buds();
      const radius = THREE.MathUtils.clamp(thick*(1-.21*at)*.89,.007,.015);
      stem.twig([start,mid,tip], [radius,.66*radius,.003], tint);
      stem.twig([mid,spur], [.6*radius,.0024],tint*.87);
      stem.twig([c,end], [.006+.07*thick,.0027],tint*1.1);
    }
  }
  return stem.geometry();
}

// The bare tree on the opening bank has a heavier leader than the brush
// along the creek. Sweep its crooked scaffold limbs before growing the
// fine terminal shoots. Each main fork has a different aspect and reach.
export function bankTree() {
  const tree = new Surface();
  const forks: WinterFork[] = [];
  const rand = seeded(2834);
  const buds = seeded(61656);
  const main = [
    [0,-.6,0], [0,0,0], [.08,.56,-.03], [.15,1.27,.09], [.11,2.3,.19],
    [.28,3.43,.11], [.52,4.1,.19], [.54,4.86,.28], [.84,5.94,.22],
    [.9,6.77,.38], [.82,7.54,.57], [1.1,8.4,.76], [1.21,9.1,.74],
  ].map(([x,y,z])=>new Vector3(x,y,z));
  tree.limb(main,[.42,.39,.31,.27,.238,.217,.167,.148,.124,.099,.075,.053,.031],14,.49,true);

  function grow(start: THREE.Vector3, heading: number, width: number, rise: number,
                baseRadius: number, order: number) {
    const size = Math.hypot(width,rise);
    const curve = rand()-.5;
    const mid = polar(heading+.59*curve,width*.53,rise*.42+size*(rand()-.53)*.18).add(start);
    const end = polar(heading,width,rise).add(start);
    // Embed the collar slightly in its parent. Even subdivisions place
    // the side shoots exactly on the curved limb's middle joint.
    const base = start.clone().lerp(mid,-Math.min(.22,2*baseRadius/size));
    if (!order) {
      const bud = mid.clone().lerp(end,.51+.37*curve);
      bud.add(polar(heading+Math.PI/2,size*(curve<0 ? -.19 : .19),size*curve*.23));
      forks.push([base,mid,end,bud,baseRadius*1.21,.83]);
      return;
    }
    const sides = order>2 ? 6 : 3;
    const tipRadius = baseRadius*(.51+.23*rand());
    if (order>=2) {
      const arc = new THREE.CatmullRomCurve3([base,mid,end]).getPoints(4);
      tree.limb(arc,arc.map((_,i)=>THREE.MathUtils.lerp(baseRadius,tipRadius,i/4)),sides,.59);
      if (order===2 && size>.31 && buds()>.16) {
        // Short, upright spurs emerge between the larger scaffold forks.
        const from = arc[buds()<.5 ? 1 : 3];
        const side = buds()<.5 ? 1 : -1;
        const angle = heading+side*(.57+.97*buds());
        const reach = size*(.33+.42*buds());
        const node = polar(angle,.34*reach,.27*reach).add(from);
        const shoot = polar(angle-.38*side,.23*reach,.53*reach).add(node);
        const spur = polar(angle+1.07*side,.29*reach,.31*reach).add(node);
        forks.push([from,node,shoot,spur,Math.min(.014,baseRadius*.37),.95]);
      }
    } else tree.limb([base,mid,end],[baseRadius,baseRadius*.77,tipRadius],sides,.68);
    const n = order > 1 ? 3+Math.floor(2*rand()) : 3;
    for (let i=0; i<n; i++) {
      const axis = i ? heading+(i%2 ? 1 : -1)*(.36+1.77*rand()) : heading+.5*curve;
      const ratio = i ? .30+.46*rand() : .58+.20*rand();
      const reach = size*ratio;
      const pitch = THREE.MathUtils.lerp(Math.atan2(rise,width),
        i ? -.04+rand()*1.56 : .65+rand()*.83, i ? .82 : .48);
      grow(i%2 ? mid : end, axis, reach*Math.cos(pitch), reach*Math.sin(pitch),
        Math.max(.003,tipRadius*(i ? .57+.38*rand() : 1.04)), order-1);
    }
  }
  for (const [i,angle,reach,rise,radius] of [
    [4,2.78,1.53,2.35,.157],[5,.34,1.41,1.25,.122],[5,-1.4,1.55,1.83,.135],
    [6,1.42,.96,1.75,.109],[7,3.85,1.1,1.82,.102],[8,-.57,1.39,.81,.094],
    [9,2.26,.92,1.38,.084],[10,3.68,1.22,1.1,.062],[12,.19,.38,.65,.041],
  ]) grow(main[i],angle,reach,rise,radius,i>8 ? 3 : 4);
  return winterCrown(tree,forks,.21);
}

// Bare, multi-stemmed growth follows the creek at the base. Branches spend
// most of their length upright, with thin lateral shoots near the crown.
export function creekTree(variant: number) {
  const rand = seeded(71302+variant*8159);
  const buds = seeded(6519+variant*317);
  const tree = new Surface();
  const forks: WinterFork[] = [];
  type Shoot = { end: THREE.Vector3; r: number; tint: number };
  function grow(a: THREE.Vector3, azimuth: number, reach: number, height: number, r: number,
                depth: number, attachment = a): Shoot | undefined {
    const mid = polar(azimuth+rand()*.64-.32, reach*(.38+buds()*.31),height*(.36+.27*buds())).add(a);
    const end = polar(azimuth, reach,height).add(a);
    const tint = .83+rand()*.62;
    if (depth === 0) return {end,r,tint};
    // Ease the new attachment into the old centreline. Descendants use
    // their original extension lengths so crown height cannot accumulate.
    if (attachment !== a) mid.addScaledVector(attachment,.57).addScaledVector(a,-.57);
    const base = attachment.clone().lerp(mid,-Math.min(.13,1.22*r/height));
    // Stagger the scaffold limbs up the swept stems. Keep the small
    // three-sided shoots on the original two segments.
    const small = depth === 1;
    const limb = small ? [base,mid,end] : new THREE.CatmullRomCurve3([base,mid,end]).getPoints(4);
    const foot = depth === 3 ? Math.min(.14,1.19*r) : r;
    tree.limb(limb, small ? [r,r*.71,r*.49] : [foot,r*.86,r*.71,r*.62,r*.49],
      small ? 3 : depth === 3 ? 6 : 4, tint);
    const shoots: Shoot[] = [];
    for (let i=0; i<4; i++) {
      const turn = azimuth + i*2.38 + rand()*.66;
      const direction = i ? turn : azimuth + rand()-.5;
      const extension = height*(.46 + rand()*.36);
      const origin = i%2 ? mid : end;
      const start = small || i < 2 ? origin : limb[i%2 ? 1 : 3];
      const shoot = grow(origin, direction, (.24+rand()*.82)*extension,
        extension, r*(.33+.29*rand()), depth-1, start);
      if (shoot) shoots.push(shoot);
    }
    // Each pair shares a short stem before turning out to the light.
    // Preserve the original endpoints and the seeded shape of the stand.
    if (depth !== 1) return;
    for (let j=0; j<2; j++) {
      const left = shoots[j], right = shoots[j+2];
      const origin = j ? mid : end;
      const joint = left.end.clone().lerp(right.end,.29+.35*buds()).lerp(origin,.49+.21*buds());
      joint.add(polar(azimuth+Math.PI/2,height*(buds()-.5)*.15,0));
      const start = j ? mid : end.clone().lerp(mid,2*r/height);
      const radius = Math.min(r*(j ? .69 : .52),(left.r+right.r)*.68);
      const ends = left.end.distanceToSquared(joint) > right.end.distanceToSquared(joint)
        ? [left.end,right.end] : [right.end,left.end];
      forks.push([start,joint,ends[0],ends[1],radius*1.15,(left.tint+right.tint)*.5]);
    }
  }
  for (let i=0; i<5; i++) {
    const angle = 2.41*i;
    grow(polar(angle, .16, -.33), angle, .46+rand()*1.18, 2.49+rand()*2.56, .086+.054*rand(), 3);
  }
  return winterCrown(tree,forks,.96);
}
