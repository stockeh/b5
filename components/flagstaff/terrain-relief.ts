import * as THREE from "three";
import type { Grid, World } from "./world";
import { bakeRidgeLight } from "./ridge-light";
import { preparedNow, type EarlyRelief } from "./r5/loading-ready";

// Retain the one-metre exposures and the eight-metre distant ridges when
// geometry switches to coarser grids. RG store the horizontal normal,
// B stores shelter, A picks out broken ledges. The crops share one sampler.
export function reliefMap(east: Grid, region: Grid, walker: Grid, world: World, exposure: Uint8Array) {
  const width = 4096, height = 1536 + 576;
  const early = preparedNow<EarlyRelief>(world.signal, "relief");
  const baked = early && early.grids[0] === east && early.grids[1] === region && early.grids[2] === walker &&
    early.exposure === exposure && early.bytes.length === width * height * 4 ? early.bytes : undefined;
  const bytes = baked ?? new Uint8Array(width * height * 4);

  function bake(grid: Grid, col: number, row: number, x0: number, z0: number, w: number, h: number,
                stone?: Uint8Array) {
    const { data, width: stride, step } = grid;
    // Convert metres of elevation into cell-relative rise for both grids.
    const scale = grid.scale / step;
    for (let j = baked ? z0 + h : z0; j < z0 + h; j++) {
      let k = 4 * ((j - z0 + row) * width + col);
      for (let i = j * stride + x0; i < j * stride + x0 + w; i++) {
        const gx = (data[i-1] - data[i+1]) * scale * .5;
        const gz = (data[i-stride] - data[i+stride]) * scale * .5;
        const ny = 1 / Math.sqrt(1 + gx*gx + gz*gz);
        const center = data[i];
        const bendX = (data[i-1] + data[i+1] - 2*center) * scale;
        const bendZ = (data[i-stride] + data[i+stride] - 2*center) * scale;
        const local = (data[i-5] + data[i+5] + data[i-5*stride] + data[i+5*stride] - 4*center) * scale;
        const broad = (data[i-25] + data[i+25] + data[i-25*stride] + data[i+25*stride] - 4*center) * scale;
        const occlusion = Math.max(0, bendX + bendZ) * .32 + Math.max(0, local) * .055
          + Math.max(0, broad) * .008;
        const broken = Math.abs(bendX) + Math.abs(bendZ) + .09 * Math.abs(local);
        bytes[k++] = Math.round(127.5 * (1 + gx * ny));
        bytes[k++] = Math.round(127.5 * (1 + gz * ny));
        bytes[k++] = Math.round(255 * Math.max(.2, 1 - occlusion));
        bytes[k++] = stone ? stone[i] : Math.round(255 * Math.min(1, broken));
      }
    }
    return new THREE.Vector4(
      grid.x + (x0 - .5) * step, grid.z + (z0 - .5) * step, w * step, h * step,
    );
  }
  const bounds = bake(east, 0, 0, 192, 256, 2048, 1536);
  const regionalBounds = bake(region, 2048, 0, 25, 25, region.width - 50, region.height - 50);
  // Pack Walker Ranch into unused space under the regional crop. Both
  // halves include 16 m across the join for filtering the lower mips.
  const walkerBounds = bake(walker, 2048, 1216, 248, 2200, 576, 320);
  bake(walker, 2624, 1216, 248, 2488, 576, 320);
  walkerBounds.w = 608;
  // The final strip holds the two-metre Flatirons DEM. Its alpha is
  // measured aerial brightness instead of a second estimate of roughness.
  const slabs = world.grids.find(grid => grid.step === 2)!;
  const slabBounds = bake(slabs, 3328, 0, 25, 25, slabs.width - 50, slabs.height - 50, exposure);
  // Water surfaces are level in the far DEM. Restrict the test to the
  // mapped reservoirs east and northeast of Boulder to exclude flat fields.
  const far = world.grids.find(grid => grid.step === 32)!;
  for (const [left,right,top,bottom,level] of [
    [5000,6960,-7280,-5600,1577.45], [5240,6420,-5610,-4800,1585.55],
    [7200,9630,-1310,440,1591.3], [6840,8090,1880,3360,1618.65],
  ]) {
    for (let z = Math.ceil(top/32); z <= bottom/32; ++z) {
      for (let x = Math.ceil(left/32); x <= right/32; ++x) {
        const i = (z - far.z/32) * far.width + x - far.x/32;
        if (Math.abs(far.offset + far.data[i]*far.scale - level) < .11)
          bytes[4*((1088 + z)*width + 3328 + x)] = 255;
      }
    }
  }
  const detailedPeaks = bakeRidgeLight(world, bytes, width, !!baked);
  const texture = new THREE.DataTexture(bytes, width, height);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  // The shaders only sample this atlas. Upload before assembling the rest
  // of the route so the 33 MiB staging array can be collected on phones.
  if (world.mobile && world.renderer) {
    world.renderer.initTexture(texture);
    texture.image.data = null;
  }
  return { texture, bounds, regionalBounds, walkerBounds, slabBounds, detailedPeaks };
}
