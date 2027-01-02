import type { Grid, World } from "./world";

// The lower strip of the existing terrain atlas has room for three 1024x576
// tiles. Reuse its sampler, so the WebGL 2 material still fits 16 units.
// The wide survey covers all southern sightlines. The two eight-metre
// crops restore the finer slope breaks around Walker Ranch.
export function bakeRidgeLight(world: World, pixels: Uint8Array, stride: number, baked = false) {
  const sun = world.sunDirection;
  const alongX = Math.abs(sun.x) >= Math.abs(sun.z);
  const major = alongX ? sun.x : sun.z;
  const minor = alongX ? sun.z : sun.x;
  const invMajor = 1/Math.max(.0001,Math.abs(major));

  function bake(grid: Grid, col: number, firstRow: number) {
    if (baked) return;
    const { width, height, step, scale, data } = grid;
    const count = alongX ? width : height;
    const cross = alongX ? height : width;
    const horizon = new Float32Array(cross + 2*count);
    const distance = new Float32Array(horizon.length);
    const drop = step*sun.y*invMajor/scale;
    const run = step*Math.hypot(sun.x,sun.z)*invMajor;
    const rise = scale/(2*step);
    const near = Math.round(64/step), far = Math.round(288/step);
    const edge = far;
    // Trace parallel rays from the sunward edge. Keep distance to the
    // actual blocking ridge for the penumbra of the half-degree solar disk.
    for (let j=0; j<count; j++) {
      const row = major > 0 ? count-j-1 : j;
      const base = count + Math.round(j*minor*invMajor);
      for (let i=0; i<cross; i++) {
        const x = alongX ? row : i, z = alongX ? i : row;
        const k = x+z*width, ray = base+i;
        const h = data[k], incoming = horizon[ray]-drop;
        const travel = distance[ray]+run;
        horizon[ray] = Math.max(h,incoming);
        distance[ray] = h >= incoming ? 0 : travel;
        if (x<edge || z<firstRow+edge || x>=width-edge || z>=height-edge) continue;
        const p = 4*(col+x+(1536+z-firstRow)*stride);
        const nx = (data[k-1]-data[k+1])*rise;
        const nz = (data[k-width]-data[k+width])*rise;
        const norm = 127.5/Math.sqrt(1+nx*nx+nz*nz);
        const spread = .055*step+.00465*travel;
        const visible = Math.max(0,Math.min(1,.5+.5*(h-incoming)*scale/spread));
        const close = 4*h-data[k-near]-data[k+near]-data[k-near*width]-data[k+near*width];
        const broad = 4*h-data[k-far]-data[k+far]-data[k-far*width]-data[k+far*width];
        const prominence = scale*(close/64+broad/280);
        pixels[p] = Math.round(127.5+nx*norm);
        pixels[p+1] = Math.round(127.5+nz*norm);
        pixels[p+2] = Math.round(255*visible);
        pixels[p+3] = Math.round(255*Math.max(0,Math.min(1,.29+prominence)));
      }
    }
  }
  bake(world.grids.find(g=>g.step===32)!, 0, 449);
  const south = world.grids.find(g=>g.step===8 && g.z===10000);
  const west = world.grids.find(g=>g.step===8 && g.z===5400);
  if (south && west) {
    bake(south,1024,0);
    bake(west,2048,0);
  }
  return !!(south && west);
}

export const distantRidges = /* glsl */ `
  // Restore slope and sun visibility on the distant, coarsely tessellated
  // mountains in the approach to Walker Ranch. The road, meadow, near trees
  // and the lower half of the ascent retain their original lighting.
  float overlook = smoothstep(4550.,6400.,cameraPosition.z)
      * smoothstep(1050.,2050.,viewDistance) * smoothstep(2210.,2430.,vTerrain.y);
  vec3 ridgeSunlight = vec3(0.);
  if (overlook > 0.) {
    vec2 coarseCell = (vTerrain.xz-vec2(-16384.,32.))/32.+.5;
    vec2 margin = min(coarseCell,vec2(1024.,576.)-coarseCell);
    overlook *= smoothstep(12.,24.,min(margin.x,margin.y));
    vec4 peak = textureLod(eastRelief,(vec2(0.,1536.)+coarseCell)/atlas,0.);
    vec2 local = (vTerrain.xz-vec2(-5000.,10000.))/8.+.5;
    bool west = local.y < 0.;
    if (west) local += vec2(1023.,575.);
    vec2 edge = min(local,vec2(1024.,576.)-local);
    float finer = detailedPeaks*smoothstep(38.,62.,min(edge.x,edge.y));
    if (finer>0.) {
      vec2 uv = (vec2(west ? 2048. : 1024.,1536.) + local)/atlas;
      vec4 ridge = textureLod(eastRelief,uv,.34);
      // Large ridges can hide the sun from beyond the edge of the local tile.
      ridge.b *= mix(.25,1.,smoothstep(.0,.22,peak.b));
      peak = mix(peak,ridge,finer);
    }
    vec2 tilt = peak.rg*2.-1.;
    vec3 ridgeNormal = normalize(vec3(tilt.x,sqrt(max(.001,1.-dot(tilt,tilt))),tilt.y));
    slope = normalize(mix(slope,ridgeNormal,overlook));
    // Only use precomputed shelter at its original light angle.
    peak.b = mix(1.,peak.b,originalLight);
    sunlight *= mix(1.,peak.b,overlook);
    float projected = max(0.,dot(ridgeNormal,summitSun));
    float exposure = peak.b*projected*overlook*vMountain*min(1.,directionalLights[0].color.r*.19);
    float grazing = 1.-smoothstep(.12,.57,summitSun.y);
    vec3 light = mix(vec3(.98,.94,.87),vec3(1.,.49,.2),grazing);
    // Keep the real dark canopy patches in the frost-lit terrain.
    float albedo = smoothstep(.024,.215,dot(photo,vec3(.26,.62,.12)));
    ridgeSunlight = light * exposure * (.17+1.31*peak.a)*(.78+.44*albedo);
  }
`;
