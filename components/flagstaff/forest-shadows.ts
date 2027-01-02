import * as THREE from "three";
import { stampCache } from "./r5/profile-stamps";
import { foundations } from "./houses";
import { onSideRoad } from "./road-junctions";
import { fetchData } from "./survey";
import { useUndergrowth } from "./undergrowth-switch";
import { bedsActive } from "./bush/grounding-terrain";
import type { RearView, World } from "./world";
import { prepared } from "./r5/loading-ready";

// Midpoint of the 28 m transition from mesh pines to the distant atlas.
export const pineMeshRange = (mobile: boolean) => mobile ? 65 : 108;

const source = new WeakMap<World, Promise<DataView>>();

export function canopyData(world: World) {
  const loading = source.get(world);
  if (loading) return loading;
  const task = fetchData("forest/trees.bin", world.signal, world.request).then(async response => {
    const bytes = await response.arrayBuffer();
    world.signal?.throwIfAborted();
    if (!bytes.byteLength || bytes.byteLength % 6) throw new Error("Invalid canopy inventory");
    return new DataView(bytes);
  });
  source.set(world, task);
  return task;
}

// The sloping wall below Panorama Point produces false lidar peaks.
// Follow the exposed band along the cliff, leaving the crest and toe.
export function onLowerCliff(x: number, z: number) {
  if (z <= 1801 || z >= 1910) return false;
  const across = x - .19*(z - 1816);
  const edge = z < 1816 ? 32 : z < 1887 ? 34 : 41;
  return across > 12.5 && across < edge;
}

// Packed quarter-metre X/Z and decimetre crown height/diameter.
export function eachCrown(data: DataView, visit: (x: number, z: number, height: number, diameter: number) => void) {
  for (let i = 0; i < data.byteLength; i += 6) {
    const x = data.getInt16(i,true)*.25, z = data.getInt16(i+2,true)*.25;
    if (onLowerCliff(x,z)) continue;
    // The two final Walker Ranch utility spans produce a row of false
    // crown peaks following the sag of the wires between surveyed poles.
    if (z>=7330 && z<=7499.61) {
      const line = z<=7411.68 ? -3828.76-(z-7333.83)*.04907 : -3832.58-(z-7411.68)*.06630;
      if (Math.abs(x-line)<1.25) continue;
    }
    // A malformed zero height would give the shadow march a zero step.
    const height = data.getUint8(i+4), diameter = data.getUint8(i+5);
    if (height && diameter && !onSideRoad(x,z,.8)) visit(x,z,height*.1,diameter*.1);
  }
  // A small tree resolved in the higher-density returns at the lot entrance.
  visit(-3836.7,7357.6,8.7,4.8);
}

const canopies = new WeakMap<World, Promise<THREE.DataTexture>>();

function aspenArea(x: number, z: number) {
  return x > -3160 && x < -2740 && z > 4120 && z < 4420;
}

// Species are inferred from the winter video. Geometry uses each tree's
// variant; the low-resolution transmission map treats creek groves as bare.
export function winterStand(x: number, z: number, h: number, w: number,
                            s: number | undefined, variant = 2) {
  const local = aspenArea(x,z) && s !== undefined;
  const grove = local && s > 8100 && s < 8290;
  // Sparse winter crowns below the pedestrian crossing. Closely spaced
  // returns in this drainage otherwise form a solid wall of evergreen foliage.
  const hollow = x > -82 && x < -25 && Math.abs(z - (1885 - .24*(x+35))) < 14;
  const pale = hollow || local && (grove || (w < 5.9 && h > 7));
  const creek = x > 211 && x < 331 && z > 2180 && z < 2386 - .47*x
    && (h < 14 || variant > 1);
  return { creek, pale, grove };
}

export function canopyShadow(world: World) {
  const cached = canopies.get(world);
  if (cached) return cached;
  const early = prepared<Uint8Array>(world.signal, "canopy");
  const map = early ? Promise.all([canopyData(world), early]).then(([trees, baked]) => projectCanopy(world, trees, baked))
    : canopyData(world).then(trees => projectCanopy(world, trees));
  canopies.set(world, map);
  return map;
}

// Red is transmission along the sun direction. Green is the fraction of
// diffuse skylight reaching the understory. A long sunrise shadow across
// a clearing should not make the ground there look like a forest floor.
export function projectCanopy(world: World, trees: DataView, baked?: Uint8Array | null) {
  const west = -5248, north = 256, spacing = world.mobile ? 4 : 2;
  const width = 6784/spacing, height = 7936/spacing;
  if (baked && baked.length !== width*height*2) baked = null;
  const aerial = baked ?? new Uint8Array(width*height*2).fill(255);
  const sun = world.sunDirection;
  const horizontal = Math.max(.001, Math.hypot(sun.x,sun.z));
  const dx = -sun.x/horizontal, dz = -sun.z/horizontal;
  const slope = sun.y/horizontal;
  // The soft penumbra is a physical width. A little extra filtering keeps
  // the narrowest silhouettes continuous on the coarser mobile grid.
  const feather = world.mobile ? 1.2 : 1;

  function stamp(x: number, z: number, radius: number, opacity: number, skylight: boolean) {
    const u = (x-west)/spacing - .5, v = (z-north)/spacing - .5;
    const r = (radius + (skylight ? 0 : feather))/spacing;
    const inv = 1/(r*r);
    const endX = Math.min(width-1, Math.floor(u+r));
    const endZ = Math.min(height-1, Math.floor(v+r));
    const beginX = Math.max(0, Math.ceil(u-r));
    for (let j=Math.max(0, Math.ceil(v-r)); j<=endZ; j++) {
      const dy = (j-v)**2;
      for (let i=beginX; i<=endX; i++) {
        const d2 = ((i-u)**2+dy)*inv;
        if (d2>=1) continue;
        const p = 2*(i+j*width);
        if (skylight) {
          // The solid angle subtended by a crown falls rapidly with
          // distance. Accumulate overlapping crowns as porous layers.
          const blocked = opacity * (1-d2)**2 / (1+2*d2);
          aerial[p+1] = Math.max(42, Math.round(aerial[p+1]*(1-blocked)));
        } else {
          // Successive foliage layers attenuate the remaining light.
          // The smooth chord profile also softens isolated sun flecks.
          const through = 1-opacity*(1-d2);
          aerial[p] = Math.max(14, Math.round(aerial[p]*through));
        }
      }
    }
  }

  if (!baked) eachCrown(trees, (x,z,h,w) => {
    const s = aspenArea(x,z) ? world.nearest(x,z)?.s : undefined;
    const { creek, pale, grove } = winterStand(x,z,h,w,s);
    const foliage = grove ? .46 : creek || pale ? .23 : 1;
    // Approximate each LiDAR crown as a porous ellipsoid centred at
    // 0.55h, with vertical radius 0.37h. Looking up from its base, the
    // projected fraction of the sky disk is R² / (R² + (0.55²-0.37²)h²).
    // The effective opacity and height of the first whorl are estimates.
    const radius2 = .25*w*w;
    stamp(x,z,.66*h+.8*w, foliage*.76*radius2/(radius2+.1656*h*h), true);
    const base = world.height(x,z);
    // Sample the actual receiving slope instead of extending the tangent
    // at the trunk across a hairpin. For each terrain sample, backtrack
    // its ray to find which part of the crown, if any, obscures the sun.
    const step = Math.min(spacing, .25*h/(slope+.12));
    // Keep receiver samples 6–8 m apart and interpolate to individual
    // texels. This also avoids touching every DEM sample below the bole.
    const taps = world.mobile ? 2 : 3;
    const interval = step*taps, range = step*(world.mobile ? 20 : 36);
    let low = 0;
    for (let end=interval; end<=range+.001; end+=interval) {
      const high = (world.height(x+dx*end,z+dz*end) - base + slope*end)/h;
      if (high>.22 || low>.22) {
        const vertical = (high-low)/(.39*taps);
        for (let i=0; i<taps; i++) {
          const t = low + (high-low)*((i+.5)/taps);
          if (t<=.22 || t>=1) continue;
          const d = end-interval+step*(i+.5);
          const profile = Math.sin((t-.22)*Math.PI/.78);
          const r = w*(.17 + .34*profile);
          const fade = Math.min(1, (range-d)/(range*.22));
          // Integrate optical depth in units of crown radius. This keeps
          // shade comparable on steep banks, flat ground and mobile, even
          // though the number of ray samples through the crown differs.
          const lateral = step/(r+feather);
          const length = Math.sqrt(lateral*lateral + vertical*vertical);
          const depth = length*(.36+.78*profile)*fade*foliage;
          stamp(x+dx*d,z+dz*d,r, 1-Math.exp(-depth), false);
        }
      }
      if (high>=1) break;
      low = high;
    }
  });
  // The same sky term grounds distant rooflines. Distance to actual
  // wall rectangles keeps this shade tight against the building and lets
  // the outer shoulders of the drive stay lit.
  if (!baked) for (const house of foundations) {
    const extent = Math.hypot(house.w,house.d)+5;
    const u = (house.x-west)/spacing-.5, v = (house.z-north)/spacing-.5;
    const range = extent/spacing;
    for (let j=Math.ceil(v-range); j<=v+range; j++) {
      for (let i=Math.ceil(u-range); i<=u+range; i++) {
        const x = (i-u)*spacing, z = (j-v)*spacing;
        const a = Math.max(0, Math.abs(x*house.c+z*house.s)-house.w);
        const b = Math.max(0, Math.abs(z*house.c-x*house.s)-house.d);
        const t = (a*a+b*b)/25;
        if (t >= 1) continue;
        const p = 2*(i+j*width)+1;
        aerial[p] = Math.min(aerial[p], 255-151*(1-t)**2/(1+9*t));
      }
    }
  }
  const map = new THREE.DataTexture(aerial, width,height,THREE.RGFormat);
  map.userData.bounds = new THREE.Vector4(west,north,width*spacing,height*spacing);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

const roots = new WeakMap<World, ReturnType<typeof makeOcclusion>>();

export function rootOcclusion(world: World) {
  const cached = roots.get(world);
  if (cached) return cached;
  const map = makeOcclusion(world);
  roots.set(world, map);
  return map;
}

// A world-aligned single-channel clip map gives trunks and bushes a soft
// footprint and breaks up the snow around each tree well. Edges stay black
// so samples clamped beyond the square have no effect on far terrain.
function makeOcclusion({ mobile, height, camera, renderer }: World) {
  const litter = bedsActive({ mobile, renderer });
  const size = mobile ? 256 : 512;
  const span = mobile ? 108 : 128;
  const step = size/span;
  // Where grown undergrowth stands, a second channel holds the broader
  // bed of shade and gathered snow around each shrub.
  const beds = useUndergrowth && !mobile && !!renderer;
  const stride = litter ? 4 : beds ? 2 : 1;
  const data = new Uint8Array(size*size*stride);
  const bounds = new THREE.Vector4(0,0,span,span);
  const replay = stampCache(mobile, data, size, step, stride, height);
  const texture = new THREE.DataTexture(data,size,size,litter ? THREE.RGBAFormat : beds ? THREE.RGFormat : THREE.RedFormat);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  // Posts, trees, stones and grass stamp the map in that order. Its version is
  // their shared invalidation signal. A stationary texel grid can span
  // several display frames, especially on a high refresh rate screen.
  const rotation = new THREE.Quaternion();
  const lens = new THREE.Matrix4();
  // Store the actual support centres during roadside construction. A
  // reset covers a small fraction of the route. Cull entire 64 m cells
  // before touching the height grid or the texels around individual feet.
  const supports = new Map<number, number[]>();
  function post(x: number, z: number, radius: number) {
    const key = Math.floor(z / 64) * 1024 + Math.floor(x / 64);
    let cell = supports.get(key);
    if (!cell) {
      cell = [];
      supports.set(key, cell);
    }
    cell.push(x, z, radius);
  }
  let eyeY = Infinity;
  let firstTexel = 0;
  function reset(x: number, z: number, rear?: RearView) {
    const left = Math.round(x*step)/step-span/2;
    const top = Math.round(z*step)/step-span/2;
    // The stampers pad the camera frustum. Limit drift from the last
    // rebuild to 0.3 degrees. Mirrors have independent moving frusta.
    if (!rear && bounds.x === left && bounds.y === top &&
        Math.abs(camera.position.y - eyeY) < .2 &&
        Math.abs(rotation.dot(camera.quaternion)) > .9999966) {
      let same = true;
      for (let i = 0; i < 16; i++)
        if (Math.abs(lens.elements[i] - camera.projectionMatrix.elements[i]) > .002) same = false;
      if (same) return false;
    }
    eyeY = rear ? Infinity : camera.position.y;
    rotation.copy(camera.quaternion);
    lens.copy(camera.projectionMatrix);
    data.fill(0);
    // Texel snapping prevents subpixel drift when scrubbing on mobile,
    // where a metre does not span an integer number of texels.
    bounds.set(left, top, span, span);
    firstTexel = Math.round(left*step) + size*Math.round(top*step);
    replay?.move(left, top, texture);
    for (let j = Math.floor(top / 64); j <= Math.floor((top + span) / 64); j++) {
      for (let i = Math.floor(left / 64); i <= Math.floor((left + span) / 64); i++) {
        const cell = supports.get(j * 1024 + i);
        if (!cell) continue;
        for (let k = 0; k < cell.length; k += 3) stamp(cell[k], cell[k+1], cell[k+2], .95, true);
      }
    }
    texture.needsUpdate = true;
    return true;
  }
  function stamp(x: number, z: number, radius: number, strength: number, graded = false, imprint?: number[]) {
    const u = (imprint ? x : x-bounds.x)*step-.5;
    const v = (imprint ? z : z-bounds.y)*step-.5;
    // Sub-texel clumps on the shoulder need less occlusion than trunks.
    // Approximate a filtered footprint instead of a fixed minimum disc.
    const r = Math.hypot(radius*1.21*step, 1.52), inv = 1/(r*r);
    // A radial taper preserves the same horizon on curves and straight
    // sections. This reaches zero before forest cell culling at 72 m.
    const fade = imprint ? 1 : 1-THREE.MathUtils.smoothstep(Math.hypot(u-size*.5,v-size*.5),size*.27,size*.495);
    const value = 236*strength*fade*Math.min(1, radius*step*1.8);
    if (value <= 0) return;
    if (replay && !imprint) return replay.stamp(x, z, radius, graded, r, value);
    // Distance along the ground matters on the cut banks. A circular
    // footprint in map space would stretch up steep rock faces. Posts
    // on the graded shoulder sit on a flatter bench than the raw DEM.
    const gx = graded ? 0 : (height(x+1.5,z)-height(x-1.5,z))/3;
    const gz = graded ? 0 : (height(x,z+1.5)-height(x,z-1.5))/3;
    const first = imprint ? -Infinity : 1, last = imprint ? Infinity : size-2;
    const endX = Math.min(last, Math.floor(u+r));
    const endZ = Math.min(last, Math.floor(v+r));
    for (let j = Math.max(first, Math.ceil(v-r)); j <= endZ; j++) {
      const dz = j-v;
      for (let i = Math.max(first, Math.ceil(u-r)); i <= endX; i++) {
        const dx = i-u, dy = dx*gx + dz*gz;
        const d2 = (dx*dx+dz*dz+dy*dy)*inv;
        if (d2 < 1) {
          // Tight bole contact falls off into the much softer canopy
          // illumination. Keep a small core even on quarter-metre texels.
          const ao = value*(1-d2)**2/(1+6*d2);
          const index = i+j*size;
          if (imprint) {
            if (ao >= 1) imprint.push(index, ao);
          } else data[index*stride] = Math.max(data[index*stride], ao);
        }
      }
    }
  }
  // The map always moves by whole texels. Rasterize a small plant once
  // in world texels and slide its exact slope-corrected footprint with
  // the map. Its tile owns the cache, so a long drive cannot grow it.
  function footprint(x: number, z: number, radius: number, strength: number) {
    const cells: number[] = [];
    stamp(x,z,radius,strength,false,cells);
    return cells;
  }
  function plant(cells: number[], distance: number, strength: number) {
    // Verge roots stay within 56 m on desktop and 35 m on phones. The
    // entire footprint fits inside the resulting 8 m or larger margin.
    const fade = strength*(1-THREE.MathUtils.smoothstep(distance,span*.27,span*.495));
    for (let i = 0; i < cells.length; i += 2) {
      const index = (cells[i] - firstTexel)*stride;
      data[index] = Math.max(data[index], cells[i+1]*fade);
    }
  }
  // A soft, slightly lobed dome around a shrub's root collar, cached in
  // world texels like `footprint`. Overlapping beds merge smoothly.
  function bed(x: number, z: number, radius: number, gx: number, gz: number, seed: number) {
    const cells: number[] = [];
    const u = x*step-.5, v = z*step-.5, r = radius*step, reach = r*1.2;
    const a = seed*6.283, ca = Math.cos(a), sa = Math.sin(a);
    for (let j = Math.ceil(v-reach); j <= v+reach; j++) for (let i = Math.ceil(u-reach); i <= u+reach; i++) {
      const dx = i-u, dz = j-v, dy = dx*gx + dz*gz;
      const len = Math.sqrt(dx*dx+dz*dz+dy*dy);
      if (len >= reach) continue;
      const flat = Math.sqrt(dx*dx+dz*dz) || 1;
      const p = (dx*ca+dz*sa)/flat, q = (dz*ca-dx*sa)/flat;
      // One- and three-lobed wobble of the outline.
      const lobe = 1 + .08*p + .1*(4*q*q*q-3*q);
      const t = len/(r*lobe);
      if (t >= 1) continue;
      const value = 255*(1-t*t)**2;
      if (value >= 1) cells.push(i+j*size, value);
    }
    return cells;
  }
  function lay(cells: number[], strength: number) {
    if (!beds || litter) return;
    for (let i = 0; i < cells.length; i += 2) {
      const index = (cells[i] - firstTexel)*2 + 1, old = data[index];
      data[index] = old + cells[i+1]*strength*(1-old/255);
    }
  }
  // Raw RGBA texels for the bush grounding layer.
  const bedMap = litter ? { data, size, step } : null;
  return { texture, bounds, reset, stamp, post, footprint, plant, beds, bed, lay, bedMap };
}
