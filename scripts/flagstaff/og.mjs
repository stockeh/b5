// From the repository root, with Chrome installed, run node scripts/flagstaff/og.mjs.
// Playwright serves local assets to an isolated page. No dev server or game UI.
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright-core";

const sharp = createRequire(import.meta.resolve("next"))("sharp");
const station = 3459;
const minutes = 7 * 60 + 29;

// A fixed 55 mm full-frame camera on the opposite shoulder. Survey landmarks
// are in metres along the road, across from its centre, and above the surface.
function roadside({ camera, sample, renderer }, ground) {
  function point(s, offset, height) {
    const p = sample(s);
    const x = p.x - p.dz * offset, z = p.z + p.dx * offset;
    return camera.position.clone().set(x, ground(x, z).height + height, z);
  }
  return {
    update() {
      const aim = point(station + 0.12, 1.76, 0.86);
      camera.position.copy(point(station + 7.8, -4.85, 0.9));
      camera.lookAt(aim);
      camera.focus = camera.position.distanceTo(aim);
      camera.near = 0.16;
      camera.filmGauge = 36;
      camera.setFocalLength(55);
      camera.updateMatrixWorld();
      renderer.setDrawingBufferSize(1200, 630, 3);
      return false;
    },
  };
}

const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.route("**/*", (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const js = (body) => route.fulfill({ contentType: "text/javascript", body });
    if (!name) return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><script type="importmap">{"imports":{
        "three":"/node_modules/three/build/three.module.js",
        "three/addons/":"/node_modules/three/examples/jsm/", "@/":"/"
      }}</script><canvas style="width:1200px;height:630px"></canvas>`,
    });
    // Substitute the tripod for the moving camera and retain every GLB vertex.
    if (name === "components/flagstaff/chase")
      return js(`const station = ${station}; export const DEFAULT_FOV = 60, chase = ${roadside};`);
    if (name.endsWith("/meshopt_simplifier.module.js"))
      return js("export const MeshoptSimplifier = { supported: false };");
    if (name.startsWith("node_modules/three/")) return route.fulfill({ path: name });
    if (/^(b5|flagstaff)\//.test(name)) return route.fulfill({ path: "public/" + name });
    if (name.endsWith(".json")) return js("export default " + readFileSync(name, "utf8"));
    let source = readFileSync(name + ".ts", "utf8");
    // Open the portrait aperture slightly for softer out-of-focus pine needles.
    if (name === "components/flagstaff/lighting")
      source = source.replace("viewport.y * .005;", "viewport.y * .007;");
    return js(stripTypeScriptTypes(source));
  });
  // The tripod sets its own 3× buffer. Skip the interactive display scaler.
  await page.goto(`http://flagstaff.test/?m=${station}&display=0`);
  const frame = await page.evaluate(async (minutes) => {
    const { createViewer } = await import("/components/flagstaff/viewer");
    const canvas = document.querySelector("canvas");
    const settings = { minutes, headlights: false, fov: 60 };
    const viewer = await createViewer(canvas, new AbortController().signal, undefined, settings);
    // Startup waits for the GPU. Draw and read back in the same browser task
    // before WebGL can discard the presented frame.
    viewer.draw("home", settings);
    return canvas.toDataURL("image/png").split(",")[1];
  }, minutes);
  mkdirSync("public/og", { recursive: true });
  await sharp(Buffer.from(frame, "base64")).resize(1200, 630)
    .jpeg({ quality: 91, mozjpeg: true }).toFile("public/og/b5.jpg");
} finally {
  await browser.close();
}
