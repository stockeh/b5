// Terrain and outcrop refinements. ?terrain=0 or ?gfx=0 restores the
// original shaders for side-by-side review.
function terrainGfx() {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return query.get("terrain") !== "0" && query.get("gfx") !== "0";
}

type Edit = [string, string];
function edit(source: string, edits: Edit[]) {
  for (const [from, to] of edits) {
    if (!source.includes(from)) throw new Error("Terrain shader anchor missing: " + from);
    source = source.replace(from, () => to);
  }
  return source;
}

// A later edit to the base shaders should cost the refinement, never the frame.
function guarded<T>(build: () => T, fallback: T): T {
  try { return build(); } catch (error) { console.warn(error); return fallback; }
}

// Biplanar projection. Dropping the weakest axis and trimming grazing
// ones saves up to a third of the stone reads and sharpens the overlaps.
const biplanarEdits: Edit[] = [
  ["vec3 w = max(n*n*n*n - .016, vec3(0.));",
   `vec3 w = n*n;
  w *= w;
  w = max(w - max(.04, min(w.x,min(w.y,w.z))), vec3(0.));
  // Equal shares would cancel to zero and divide 0/0 below.
  if (dot(w,vec3(1.)) < 1e-6) w = vec3(1.);`],
];
export function outcropShader(cliff: string) {
  return terrainGfx() ? guarded(() => edit(cliff, biplanarEdits), cliff) : cliff;
}

const groundRelief = /* glsl */ `
// Metre-scale form for cut banks. A coarse mip keeps the broad ribs of
// the scan and drops its speckle.
const vec3 massScale = vec3(.27,-.31,.29);
float stoneHeight(vec3 q, vec3 w, float lod) {
  vec3 m = q*massScale+.37;
  float h = 0.;
  if (w.x > 0.) h += (textureLod(terrainScans,vec3(m.zy,3.),lod).b-.5)*w.x;
  if (w.y > 0.) h += (textureLod(terrainScans,vec3(m.xz,3.),lod).b-.5)*w.y;
  if (w.z > 0.) h += (textureLod(terrainScans,vec3(m.xy,3.),lod).b-.5)*w.z;
  return h;
}
vec3 stoneForm(vec3 q, vec3 w, float lod) {
  vec3 m = q*massScale+.37;
  vec3 form = vec3(0.);
  if (w.x > 0.) form.zy += (textureLod(terrainScans,vec3(m.zy,2.),lod).rg*2.-1.)*sign(massScale.zy)*w.x;
  if (w.y > 0.) form.xz += (textureLod(terrainScans,vec3(m.xz,2.),lod).rg*2.-1.)*sign(massScale.xz)*w.y;
  if (w.z > 0.) form.xy += (textureLod(terrainScans,vec3(m.xy,2.),lod).rg*2.-1.)*sign(massScale.xy)*w.z;
  return form;
}
// Fixed planes for loose ground on steep banks: 0 overhead, 1 facing X,
// 2 facing Z. The side planes share one fixed shear, so the mapping
// stays continuous where a bank turns.
void bankFrame(int plane, out vec3 u, out vec3 v) {
  const float s = .593/2.51;
  if (plane == 0) { u = vec3(0.,0.,-s); v = vec3(s,0.,0.); }
  else if (plane == 1) { u = vec3(0.,0.,s); v = vec3(.3*s,.95*s,0.); }
  else { u = vec3(s,0.,0.); v = vec3(0.,.95*s,.3*s); }
}
vec2 onBank(vec3 p, vec3 u, vec3 v) { return vec2(dot(p,u),dot(p,v)); }
`;

export function groundShader(functions: string, shade: string): [string, string] {
  const base: [string, string] = [functions, shade];
  return terrainGfx() ? guarded(() => [groundFunctions(functions), groundShade(shade)], base) : base;
}

function groundFunctions(source: string) {
  return edit(source, [
    ...biplanarEdits,
    // Long ruled joints read as saw cuts across open terrain.
    ["vec2 fade = visible * open * width/edge", "vec2 fade = .45*visible * open * width/edge"],
  ]) + groundRelief;
}

function groundShade(source: string) {
  return edit(source, [
    ["vec2 groundDx = dFdx(vTerrain.xz), groundDy = dFdy(vTerrain.xz);",
     `vec3 worldDx = dFdx(vTerrain), worldDy = dFdy(vTerrain);
  vec2 groundDx = worldDx.xz, groundDy = worldDy.xz;`],
    [`vec2 uv = p / 2.51 + .77*vec2(drift,large) + .13*vec2(soilNoise,drift);
    vec2 uv2 = vec2(-p.y,p.x) * (.593/2.51) + .62*vec2(large,drift) - .09*soilNoise;
    vec3 a = texture2D(earthArm, uv).rgb;
    vec3 b = texture2D(earthArm, uv2).rgb;
    float blend = smoothstep(.39,.61,.65*soilNoise+.35*grains+.57*(b.b-a.b));`,
     `vec2 uv = p / 2.51 + .77*vec2(drift,large) + .13*vec2(soilNoise,drift);
    vec2 uv2 = vec2(-p.y,p.x) * (.593/2.51) + .62*vec2(large,drift) - .09*soilNoise;
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    vec2 dx2 = dFdx(uv2), dy2 = dFdy(uv2);
    // On steep banks the same two soil layers become a biplanar pair.
    // The overhead layer hands over to the second layer before the
    // first turns sideways, so no plane ever switches while visible.
    float bank = 1.-smoothstep(.6,.8,groundUp);
    bool steep = bank > 0.;
    vec3 uA = vec3(1.,0.,0.), vA = vec3(0.,0.,1.), uB = uA, vB = vA;
    float bankMix = 0.;
    if (steep) {
      vec2 facing = abs(normalize(vSlope).xz);
      float across = smoothstep(-.2,.2,facing.x-facing.y);
      vec3 k = vec3(bank*across, 1.-bank, bank*(1.-across));
      k -= min(k.x,min(k.y,k.z));
      k /= max(dot(k,vec3(1.)),1e-4);
      // Layer B keeps the overhead plane while it is visible.
      int first = k.x >= k.z ? 1 : 2;
      int second = k.y > 0. ? 0 : 3-first;
      float kb = second == 0 ? k.y : second == 1 ? k.x : k.z;
      bankMix = kb;
      bankFrame(first,uA,vA);
      uv = onBank(vTerrain,uA,vA) + .62*vec2(large,drift);
      dx = onBank(worldDx,uA,vA); dy = onBank(worldDy,uA,vA);
      bankFrame(second,uB,vB);
      if (second != 0) {
        uv2 = onBank(vTerrain,uB,vB) + .62*vec2(large,drift);
        dx2 = onBank(worldDx,uB,vB); dy2 = onBank(worldDy,uB,vB);
      }
    }
    vec3 a = textureGrad(earthArm, uv, dx, dy).rgb;
    vec3 b = textureGrad(earthArm, uv2, dx2, dy2).rgb;
    float layering = .65*soilNoise+.35*grains+.8*(b.b-a.b);
    float blend = max(smoothstep(.43,.57,layering), 1.-smoothstep(.8,.85,groundUp));
    if (steep) blend = clamp(bankMix + 2.4*(b.b-a.b)*bankMix*(1.-bankMix), 0., 1.);`],
    [`vec2 dx = dFdx(uv), dy = dFdy(uv);
    vec2 dx2 = dFdx(uv2), dy2 = dFdy(uv2);
    vec2 sod = uv + shift/2.51;`,
     `vec2 sod = uv + shift/2.51;`],
    [`vec3 dirt = vec3(0.);
    // Once the camera can no longer resolve the grain, keep the survey
    // normals and let the colour and height maps carry the larger patches.
    float normalWeight = 1.-smoothstep(.056,normalFootprint,pixelWidth);`,
     `vec3 dirt = vec3(0.);
    // Once the camera can no longer resolve the grain, keep the survey
    // normals and let the colour and height maps carry the larger patches.
    float normalWeight = 1.-smoothstep(.056,normalFootprint,pixelWidth);
    // Favour the side planes on cut banks, where an overhead projection
    // smears down the fall line.
    vec3 w = cliffWeights(normalize(slope*vec3(1.,.6,1.)));
    vec3 q = cliffCoords(vTerrain);
    vec3 qx = dFdx(q), qy = dFdy(q);
    // Height-led exposure. Raised ribs of stone break through the soil
    // and loose earth settles in the hollows, with a crisp, filtered edge.
    float mantle = slope.y + .2*(.5*(large+drift)-.5) - .21*ledge - .755;
    float rim = .014 + min(.1, .75*fwidth(mantle)) + .05*smoothstep(.04,.2,pixelWidth);
    vec3 mineral = vec3(0.);
    float mass = 0.;
    float scanTexels = float(textureSize(terrainScans,0).x);
    float massLod = max(4.+log2(scanTexels/1024.), log2(max(pixelWidth*(.115*scanTexels),1.)) + 1.);
    // Keep stray slabs off gentle, grassy banks.
    float gentle = smoothstep(.72,.84,slope.y);
    float reach = mix(.25,.05,gentle);
    if (mantle < rim + reach + .025) {
      if (w.x > 0.) mineral += textureGrad(terrainScans,vec3(q.zy,3.),qx.zy,qy.zy).rgb*w.x;
      if (w.y > 0.) mineral += textureGrad(terrainScans,vec3(q.xz,3.),qx.xz,qy.xz).rgb*w.y;
      if (w.z > 0.) mineral += textureGrad(terrainScans,vec3(q.xy,3.),qx.xy,qy.xy).rgb*w.z;
      mass = stoneHeight(q,w,massLod);
    }
    float lift = (.9*mass + .1*(mineral.b-.5) - .2*(data.b-.5))*mix(1.,.6,gentle);
    float seam = mantle - clamp(lift, -.25, reach);
    float bedrock = 1. - smoothstep(-rim, rim, seam);
    float contact = (1.-smoothstep(0.,.025+rim,abs(seam)))*(1.-smoothstep(.05,.15,pixelWidth));`],
    // Soil hidden under solid stone needs no colour or normal reads.
    ["if (blend < 1.) {", "if (blend < 1. && bedrock < 1.) {"],
    ["if (blend > 0.) {", "if (blend > 0. && bedrock < 1.) {"],
    [`n2.xy = n2.xy*2.-1.;
        soil = mix(soil,vec3(n2.y,-n2.x,n2.z),blend);
      }
    }
    vec3 roughSoil = vec3(soil.x, 0., soil.y);`,
     `n2.xy = n2.xy*2.-1.;
        if (steep) {
          roughBank = mix((uA*soil.x + vA*soil.y)*(2.51/.593), (uB*n2.x + vB*n2.y)*(2.51/.593), blend);
          soil.z = mix(soil.z,n2.z,blend);
        } else soil = mix(soil,vec3(n2.y,-n2.x,n2.z),blend);
      } else if (steep) roughBank = (uA*soil.x + vA*soil.y)*(2.51/.593);
    }
    vec3 roughSoil = steep ? roughBank : vec3(soil.x, 0., soil.y);`],
    ["vec3 soil = vec3(0.,0.,.555);", "vec3 soil = vec3(0.,0.,.555);\n    vec3 roughBank = vec3(0.);"],
    [`vec3 w = cliffWeights(slope);
    vec3 q = cliffCoords(vTerrain);
    vec3 qx = dFdx(q), qy = dFdy(q);
    // A flat bench can be entirely soil even at the highest point in the
    // rock scan. Loose scree has its own projection on these benches.
    float mantle = slope.y + .23*(mottling-.5) + .19*data.b - .21*ledge;
    vec3 mineral = vec3(0.);
    if (mantle < .88 + .19) {
      if (w.x > 0.) mineral += textureGrad(terrainScans,vec3(q.zy,3.),qx.zy,qy.zy).rgb*w.x;
      if (w.y > 0.) mineral += textureGrad(terrainScans,vec3(q.xz,3.),qx.xz,qy.xz).rgb*w.y;
      if (w.z > 0.) mineral += textureGrad(terrainScans,vec3(q.xy,3.),qx.xy,qy.xy).rgb*w.z;
    }
    float bedrock = 1. - smoothstep(.59, .88, mantle - .19*mineral.b);
`, ""],
    ["talus = textureGrad(screeColor,sod2*.58,dx2*chipScale,dy2*chipScale).rgb;",
     `// Turn and break up the pale stripes in the gravel scan.
        mat2 chipFrame;
        bool sideChip = steep && bankMix < .5;
        vec2 chipUV = sideChip ? sod : sod2;
        vec2 chipX = sideChip ? dx : dx2, chipY = sideChip ? dy : dy2;
        vec2 chipAt = gravelPatch(chipUV.yx*.7,chipFrame).xy;
        talus = textureGrad(screeColor,chipAt,chipFrame*chipX.yx*(chipScale*1.2),chipFrame*chipY.yx*(chipScale*1.2)).rgb;`],
    ["if (pasture > .0) {", "if (pasture > .0 && (bedrock < 1. || nearTrail)) {"],
    ["vec3 terrainColor = mix(dirt, rock * (.33 + .54*drift + .71*mineral.b), bedrock);",
     `float bulk = clamp(1.8*mass,-.5,.5);
    // Close to the grain response of the instanced outcrops.
    float stoneGrain = clamp((mineral.r-.887)*2. + (mineral.b-.5)*.4, -.4, .24);
    vec3 stone = rock * (.42 + .4*drift + .6*mineral.b) * (1.+.5*bulk) * (1.+stoneGrain);
    vec3 terrainColor = mix(dirt, stone, bedrock);
    terrainColor *= 1. - .25*contact;`],
    ["detail = mix(roughSoil, roughStone, bedrock) * .86;",
     `detail = mix(roughSoil, roughStone, bedrock) * .86;
    vec3 broadRelief = vec3(0.);
    if (bedrock > 0.) broadRelief = stoneForm(q,w,massLod)*2.2*bedrock;`],
    ["detail = mix(detail, vec3(powder.r,0.,powder.g)*1.84, snow*(.93-.39*crustEdge));",
     "detail = mix(detail, vec3(powder.r,0.,powder.g)*1.84, snow*(.93-.39*crustEdge));\n      broadRelief *= 1.-.5*snow;"],
    ["+ (.017*rubble*(1.-bedrock)*(talus.g-.16)+.004*stem*matCover)*(1.-driftDepth);",
     "+ (.017*rubble*(1.-bedrock)*(talus.g-.16)+.004*stem*matCover)*(1.-driftDepth)*(1.-bank);"],
    ["float surfaceAO = mix(.37 + .63*packedData.r,",
     "float surfaceAO = mix((.37 + .63*packedData.r)*(1.+.4*min(bulk,0.)*bedrock)*(1.-.25*contact),"],
    ["detail *= normalWeight*(1. - farBlend);",
     `broadRelief -= slope*dot(broadRelief,slope);
    detail = (detail*normalWeight + broadRelief*(1.-verge)*(1.-footpath))*(1. - farBlend);`],
  ]);
}
