import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";

// Compile the local viewer in an isolated test page. Only the test copy
// exposes the scene and light. The server supplies the game assets.
export async function openTestViewer(page) {
  await page.route("**/test/**", (route) => {
    const file = new URL(route.request().url()).pathname.slice(6);
    if (file === "index.html")
      return route.fulfill({
        contentType: "text/html",
        body: `
    <style>body{margin:0}canvas{width:100vw;height:100vh}</style><canvas></canvas>
    <script type="importmap">{"imports":{"three":"/test/three.module.js","three/addons/":"/test/addons/","@/cars/1998b5a4/app/b5/":"/test/b5/"}}</script>`,
      });
    let body;
    if (/^three\.(?:module|core)\.js$/.test(file))
      body = readFileSync("node_modules/three/build/" + file, "utf8");
    else if (/^addons\/[\w/-]+(?:\.module)?\.js$/.test(file))
      body = readFileSync("node_modules/three/examples/jsm/" + file.slice(7), "utf8");
    else if (file === "lighting")
      body = `
    export { lighting, sunshine, solarVector } from "./lighting-source";
    import { film as buildFilm } from "./lighting-source";
    export function film(world,sun) {
      const frame = buildFilm(world,sun);
      window.test = { world, sun, frame };
      return frame;
    }`;
    else {
      assert.match(file, /^(?:b5\/|bush\/|glass\/|shifting\/|r5\/)?[\w-]+$/);
      const name = file === "lighting-source" ? "lighting" : file;
      const directory = file.startsWith("b5/") ? "cars/1998b5a4/app/" : "components/flagstaff/";
      const source = readFileSync(directory + name + ".ts", "utf8").replace(
        /import (\w+) from "\.\.\/\.\.\/((?:scripts|public)\/flagstaff\/[\w-]+\.json)";/g,
        (_, id, f) => "const " + id + " = " + readFileSync(f, "utf8") + ";",
      );
      body = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
    }
    return route.fulfill({ body, contentType: "text/javascript" });
  });
  await page.goto(new URL("/test/index.html", base).href);
}
