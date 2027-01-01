import { landform } from "./landform-switch";

// Round 2 edits on top of the round 1 terrain and outcrop shaders.
type Edit = [string, string];
function edit(source: string, edits: Edit[]) {
  for (const [from, to] of edits) {
    if (!source.includes(from)) throw new Error("Landform shader anchor missing: " + from);
    source = source.replace(from, () => to);
  }
  return source;
}
function guarded<T>(build: () => T, fallback: T): T {
  try { return build(); } catch (error) { console.warn(error); return fallback; }
}

export function landformGround(base: [string, string]): [string, string] {
  return landform ? guarded(() => [stone(base[0]) + groundFns, edit(base[1], groundEdits)], base) : base;
}
export function landformStone(cliff: string) {
  return landform ? guarded(() => stone(cliff), cliff) : cliff;
}
const stone = (source: string) => edit(geology + source, stoneEdits);

// Rock albedo gain along the climb, fitted to reference frames and
// smoothed with a 900 m Gaussian kernel. Knots are (elevation, r, g, b);
// elevation follows chainage closely up to the crest.
const knots = [[1785, .944, 1.037, .797], [1851, 1.002, 1.024, .757], [1909, 1.103, .996, .734],
  [1969, 1.097, .995, .762], [2026, 1.064, 1.005, .759], [2140, 1.053, 1.011, .739]];
const v3 = (k: number[]) => `vec3(${k.slice(1).map(x => x.toFixed(3)).join(",")})`;
const geology = `vec3 geologyGain(float y) {
  vec3 g = ${v3(knots[0])};
${knots.slice(1).map((k, i) => `  g = mix(g, ${v3(k)}, smoothstep(${knots[i][0]}., ${k[0]}., y));`).join("\n")}
  return g;
}
`;
const stoneEdits: Edit[] = [
  // The wide dark runnels read as soot. Keep them narrow and faint.
  ["float seam = (1.-smoothstep(.023,.077, grain.g)) * smoothstep(.24,.78,wash);",
   "float seam = (1.-smoothstep(.02,.055, grain.g)) * smoothstep(.4,.85,wash);"],
  ["return mineral * (1.-.51*seam) * mix(.85,1.12,wash);",
   "return mineral * geologyGain(point.y) * (1.-.3*seam) * mix(.9,1.1,wash);"],
];

const groundFns = /* glsl */ `
// Broad, wind-combed drift field. Three rotated octaves with most of the
// energy in the lowest keep melt patches coherent at 5-30 m.
float driftField(vec2 p) {
  const mat2 turn = mat2(.8,.6,-.6,.8);
  vec2 a = turn*p*vec2(.055,.085);
  float n = .58*field(a);
  a = turn*a*2.3+7.1;
  n += .29*field(a);
  a = turn*a*2.7+3.3;
  return n + .13*field(a);
}
`;

const groundEdits: Edit[] = [
  // Thawed high meadow is dormant tan grass, where the base soil is dark duff.
  ["terrainColor *= 1. - .37*moisture;",
   `float dormant = smoothstep(2150.,2300.,vTerrain.y)*(1.-frost)*(1.-bedrock)*(1.-verge)*(1.-.7*duff)*smoothstep(.8,.95,groundUp);
    terrainColor = mix(terrainColor, terrainColor*vec3(1.25,1.3,1.3)+vec3(.03,.026,.018), dormant*(.5+.5*tuft));
    terrainColor *= 1. - .37*moisture;`],
  // Snow: coherent drifts in place of speckle.
  [`float hollows = .70*(.5-flakes.b) + .16*(grains-.5);
    float retention = vClimate.x + .78*(mottling-.5) + .42*(drift-.5)
                    + hollows`,
   `// The lower canyon keeps its thin, hand-tuned ribbons.
    float upland = smoothstep(1960.,2040.,vTerrain.y);
    float hollows = mix(.70*(.5-flakes.b) + .16*(grains-.5), .45*(.5-flakes.b) + .06*(grains-.5), upland);
    float combed = upland > 0. && vClimate.x > .12 ? driftField(p)-.5 : 0.;
    float scatter = mix(.78*(mottling-.5) + .42*(drift-.5),
      mix(1.35,.7,smoothstep(.4,.7,vClimate.x))*combed + .2*(soilNoise-.5)
        + .05*(1.-smoothstep(.3,.55,vClimate.x)), upland);
    float retention = vClimate.x + scatter + hollows`],
  ["- .13*verge - .39*roots - .092*duff", "- mix(.13,.05,upland)*verge - .39*roots - mix(.092,.03,upland)*duff"],
  ["float melt = retention + .12*powder.b;", "float melt = retention + .07*powder.b;"],
  ["float feather = .034 + min(.3, .65*fwidth(melt));", "float feather = .022 + min(.3, .65*fwidth(melt));"],
  ["float crustEdge = 1.-smoothstep(.01,.17,abs(retention-.49));", "float crustEdge = 1.-smoothstep(.005,.09,abs(retention-.49));"],
  ["float thaw = smoothstep(.26,.51,retention)*(1.-verge);", "float thaw = smoothstep(mix(.26,.36,upland),.51,retention)*(1.-verge);"],
  ["crust *= (1.-.18*crustEdge) * (1.-.11*shade) * (1.+.52*powder.b);\n      crust *= 1. + relief*(.24+.6*crustEdge);",
   "crust *= (1.-.12*crustEdge) * (1.-.08*shade) * (1.+.36*powder.b);\n      crust *= 1. + relief*(.08+.5*crustEdge);"],
  ["terrainColor = mix(terrainColor, crust, snow*(1.-(.14+.34*crustEdge)*litter));",
   "terrainColor = mix(terrainColor, crust, snow*(1.-(.05+.4*crustEdge)*litter));"],
  ["detail = mix(detail, vec3(powder.r,0.,powder.g)*1.84, snow*(.93-.39*crustEdge));",
   "detail = mix(detail, vec3(powder.r,0.,powder.g)*1.3, snow*(.95-.3*crustEdge));"],
  // Distant cover follows the same broader pattern.
  ["float coverDepth = vClimate.x + .58*(drift-.5) - .56*grain - .48*cliff - .1*shade + .04*pasture;\n    float snow = smoothstep(.34,.66,coverDepth)",
   "float uplandFar = smoothstep(1960.,2040.,vTerrain.y);\n    float coverDepth = vClimate.x + mix(.58,.4,uplandFar)*(drift-.5) - mix(.56,.3,uplandFar)*grain - .48*cliff - mix(.1,.04,uplandFar)*shade + .04*pasture;\n    float snow = smoothstep(mix(.34,.4,uplandFar),mix(.66,.6,uplandFar),coverDepth)"],
];
