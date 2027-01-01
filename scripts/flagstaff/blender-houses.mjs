// Carry the same canopy inventory, roadside models, utility lines and
// junction controls into Blender. No browser or external requests needed.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { CubicInterpolant, Scene, Texture } from "three";
import ts from "typescript";

const output = new URL("../../build/flagstaff/", import.meta.url);
const input = new URL("../../public/flagstaff/", import.meta.url);
const component = new URL("../../components/flagstaff/", import.meta.url);
await mkdir(output, { recursive: true });

const file = name => new URL("blender-" + name, output);
const json = (name, data) => writeFile(file(name + ".json"), JSON.stringify(data));
const bridge = {
  "road-junctions": "\nexport { asphalt, gravel, continuation, through };",
  trailheads: "\nexport const boards = [];",
};
const modules = [
  "height-codec", "survey", "road-bank", "terrain-grade", "road-junctions",
  "roadside-finish", "roadside-houses", "roadside-timber", "roadside-signs",
  "forest-shadows", "forest-model", "forest", "trailheads", "houses", "rocks"
];
for (const name of modules) {
  let source = await readFile(new URL(name + ".ts", component), "utf8");
  if (name === "rocks") {
    // Only the CPU survey belongs here. Keep the web-specific GLB loader
    // and fragment shader out of the offline export.
    const code = ts.createSourceFile(name + ".ts", source, ts.ScriptTarget.Latest);
    const survey = code.statements.find(
      row => ts.isFunctionDeclaration(row) && row.name?.text === "outcrops"
    );
    const rows = survey.body.statements;
    const start = id => rows.findIndex(row =>
      ts.isVariableStatement(row) && row.declarationList.declarations[0].name.getText(code) === id
    );
    const ground = start("ground"), capacity = start("capacity");
    if (ground < 0 || capacity <= ground) throw Error("Outcrop survey boundaries changed");
    const pieces = rows.filter((row,i) => {
      if (i>=ground && i<capacity) return true;
      return i===start("cells") || i===start("tile");
    });
    source = [
      'import * as THREE from "three";',
      'import { gradeRoad, snowCover } from "./terrain-grade";',
      'import { onSideRoad } from "./road-junctions";',
      'export function surveyBlocks(world) {',
      ...pieces.map(row => row.getText(code)),
      'return Array.from(cells.values()).flat(); }',
    ].join("\n");
  }
  if (name === "trailheads") {
    // Blender uses editable native text for these panels in place of Canvas.
    const code = ts.createSourceFile(name + ".ts", source, ts.ScriptTarget.Latest);
    const panel = code.statements.find(
      row => ts.isFunctionDeclaration(row) && row.name?.text === "parkingSign"
    );
    if (panel?.body) {
      source = source.slice(0, panel.body.pos) +
        "{ boards.push({position:p.toArray(), angle, stop}); }" +
        source.slice(panel.body.end);
    }
  }
  const { outputText } = ts.transpileModule(source + (bridge[name] ?? ""), {
    compilerOptions:{ module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022 },
  });
  const esm = outputText.replace(/from ["']\.\/([a-z-]+)["']/g, 'from "./blender-$1.mjs"');
  await writeFile(file(name + ".mjs"), esm);
}

// The application's survey reader calls fetch with relative URLs. Limit
// this adapter to the local Flagstaff directory.
globalThis.fetch = async url => {
  const path = String(url);
  if (!/^\/flagstaff\/[a-z0-9_.\/-]+$/i.test(path)) throw Error(path);
  const asset = new URL(path.slice("/flagstaff/".length), input);
  if (!asset.href.startsWith(input.href)) throw Error(path);
  return new Response(await readFile(asset));
};

const { survey } = await import(file("survey.mjs"));
const { houses } = await import(file("houses.mjs"));
const { trailheads, boards } = await import(file("trailheads.mjs"));
const { surveyForest } = await import(file("forest.mjs"));
const { brush, creekTree, bankTree, aspen } = await import(file("forest-model.mjs"));
const { asphalt, gravel, through } = await import(file("road-junctions.mjs"));
const world = {
  ...await survey(new AbortController().signal),
  scene: new Scene(),
  texture: name => Object.assign(new Texture(), { name }),
};

houses(world);
trailheads(world);
world.scene.updateMatrixWorld(true);
const pieces = [], cables = [];
world.scene.traverse(item => {
  if (!item.isMesh) return;
  const geometry = item.geometry.clone().applyMatrix4(item.matrixWorld);
  const { index, attributes } = geometry;
  if (attributes.wireHeight) {
    // The web uses antialiased wire quads. Recover their centrelines for
    // true circular-profile bevelled curves in the offline renderer.
    const lines = new Map();
    for (let i=0; i<index.count; i+=6) {
      const start = index.getX(i);
      if (!lines.has(start)) lines.set(start,[start]);
      const line = lines.get(start);
      lines.delete(start);
      line.push(start + 2);
      lines.set(start + 2,line);
    }
    for (const line of lines.values()) {
      cables.push(line.map(i => [
        attributes.position.getX(i),
        attributes.position.getY(i) - attributes.wireHeight.getX(i),
        attributes.position.getZ(i),
      ]));
    }
    return;
  }
  if (!index || !attributes.color || !attributes.uv) throw Error("Unrecognised mesh " + item.name);
  pieces.push({
    name:item.parent.name || "Gregory Canyon approach",
    xyz:Array.from(attributes.position.array),
    rgb:Array.from(attributes.color.array),
    uv:Array.from(attributes.uv.array),
    faces:Array.from(index.array),
    roughness:item.material.roughness,
    metalness:item.material.metalness,
    surface:item.material.map?.name,
  });
});
await json("houses", pieces);
await json("utilities", { cables, boards });
await json("junctions", { asphalt, gravel, through:through.map(p => [p.x,p.z]) });

const flora = {};
for (const [name, makers] of Object.entries({
  brush:[() => brush(0)],
  creek:[() => creekTree(0), () => creekTree(1), bankTree],
  aspen:[() => aspen(0), () => aspen(1)],
})) {
  flora[name] = makers.map(create => {
    const {index, attributes} = create();
    return {
      xyz:Array.from(attributes.position.array),
      uv:Array.from(attributes.uv.array),
      faces:Array.from(index.array),
    };
  });
}
await json("stems", flora);

const raw = await readFile(new URL("forest/trees.bin", input));
const cells = surveyForest(world, new DataView(raw.buffer, raw.byteOffset, raw.byteLength));
const counts = [0,0,0,0];
for (const cell of cells.values()) {
  for (const tree of cell) counts[["pine","aspen","creek","brush"].indexOf(tree.species)]++;
}
const points = new Float32Array(counts.reduce((a,b) => a+b, 0)*9);
let k = 0;
for (const cell of cells.values()) {
  for (const t of cell) {
    const id = ["pine","aspen","creek","brush"].indexOf(t.species);
    points.set([t.x,t.z,t.w,t.h,t.angle,t.variant,t.lean,t.hue,id], k);
    k += 9;
  }
}
await writeFile(file("canopy.bin"),points);
console.log("Roadside meshes",pieces.length,"cable spans",cables.length,"stems by species",counts);

const { surveyBlocks } = await import(file("rocks.mjs"));
const blocks = surveyBlocks(world);
const transforms = new Float32Array(blocks.length * 18);
for (const [i, rock] of blocks.entries()) {
  transforms.set(rock.matrix.elements, i*18);
  transforms[i*18 + 16] = rock.kind;
  transforms[i*18 + 17] = rock.retention;
}
await writeFile(file("blocks.bin"), transforms);
console.log("Bedrock blocks", blocks.length);

// Read numeric camera controls from the interactive viewer. Sample its
// interpolant at 1 cm intervals so both renderers pan to the same gate.
const viewer = ts.createSourceFile(
  "viewer.ts", await readFile(new URL("viewer.ts", component), "utf8"), ts.ScriptTarget.Latest
);
const gaze = {};
const numeric = node => {
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(numeric);
  const n = Number(node.getText(viewer));
  if (!Number.isFinite(n)) throw Error("Non-numeric camera control");
  return n;
};
function controls(node) {
  if (ts.isVariableDeclaration(node)) {
    const name = node.name.getText(viewer);
    const args = node.initializer?.arguments;
    if (name === "pans") gaze.pans = numeric(node.initializer);
    if (name === "arrive" && args) gaze.fade = args.slice(1).map(numeric);
    if (name === "look" && args) {
      const x = numeric(args[0].arguments[0]);
      const y = numeric(args[1].arguments[0]);
      const look = new CubicInterpolant(new Float64Array(x), new Float64Array(y), 2);
      const n = Math.ceil((x.at(-1) - x[0]) * 100);
      gaze.view = Array.from({ length: n + 1 }, (_, i) => {
        const s = x[0] + (x.at(-1) - x[0]) * i / n;
        return [s, ...look.evaluate(s)];
      });
    }
  }
  ts.forEachChild(node, controls);
}
controls(viewer);
if (!gaze.pans || !gaze.fade || !gaze.view) throw Error("Incomplete camera controls");
await json("gaze", gaze);
