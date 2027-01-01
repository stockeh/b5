import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

// Run against the standalone car project or the parent game's /showroom.
const base = process.env.SHOWROOM_URL ?? "http://127.0.0.1:3105/b5";
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];

async function open(width, height) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (event) => {
    if (event.type() === "error") errors.push(event.text());
  });
  return page;
}

const wheelLabels = { b7: /B7 A4/, avus: /B5 Avus/, v710: /VMR V710/ };
async function equip(page, choice) {
  const toggle = page.getByRole("button", { name: /^Wheels,/ });
  await toggle.click();
  const options = page.getByRole("group", { name: "Wheels" });
  assert.equal(await options.getByRole("button", { pressed: true }).count(), 1);
  await options.getByRole("button", { name: wheelLabels[choice] }).click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator("main canvas").getAttribute("data-wheels"), choice);
}

async function checkViewer() {
  const page = await open(1370, 822);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const ready = page.locator("main[data-ready=true]");
  const views = page.getByRole("button", { name: /^Camera views,/ });
  async function select(view) {
    assert.equal(await views.getAttribute("aria-expanded"), "false");
    await views.click();
    assert.equal(await page.getByRole("navigation").getByRole("button", { pressed: true }).count(), 1);
    await button(view).click();
    assert.equal(await views.getAttribute("aria-expanded"), "false");
    assert.equal(await page.locator("main").getAttribute("data-view"), view);
    assert.equal(await views.getAttribute("aria-label"), "Camera views, " + view);
  }
  const assets = () => page.evaluate(() => performance.getEntriesByType("resource")
    .map((entry) => new URL(entry.name).pathname).filter((path) => path.startsWith("/b5/")).sort());

  await page.addInitScript(() => {
    const compile = WebGL2RenderingContext.prototype.compileShader;
    window.shaderCount = 0;
    WebGL2RenderingContext.prototype.compileShader = function (shader) {
      window.shaderCount++;
      return compile.call(this, shader);
    };
  });

  // Keep the network request open while exercising the UI over its poster.
  const gate = Promise.withResolvers();
  await page.route(/\/b5\/rebuilt\.glb(?:\?.*)?$/, async (route) => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await page.goto(base + "?model=s4&parts=Rolling", { waitUntil: "domcontentloaded" });
  await page.locator('main[data-ready=false]').waitFor();
  await button("Fullscreen").waitFor(); // Hydrated, with the model still held at the gate.
  assert.equal(await page.locator("h1").innerText(), "Audi A4 1.8T");
  assert.doesNotMatch(await page.locator("main").innerText(), /loading|compare|S4|scan/i);
  assert.equal(await button("Engine").count(), 0, "Folded views are hidden from assistive tools");
  await views.press("ArrowRight");
  await page.locator('nav button[aria-pressed="true"]:focus').waitFor();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.locator(":focus").innerText(), "Cockpit");
  await page.keyboard.press("Escape");
  assert.equal(await views.evaluate(el => el === document.activeElement), true);
  await select("Engine");
  gate.resolve();
  await ready.waitFor();
  assert.equal(await ready.getAttribute("data-view"), "Engine");
  const shaderCount = await page.evaluate(() => window.shaderCount);
  assert.ok(shaderCount > 0);
  for (const view of ["Brakes", "Cockpit", "Exterior", "Engine", "Exterior"]) {
    await select(view);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await page.evaluate(() => window.shaderCount), shaderCount, view);
  }
  const wheels = page.getByRole("button", { name: /^Wheels,/ });
  assert.match(await wheels.getAttribute("aria-label"), wheelLabels.v710);
  await wheels.click();
  await page.keyboard.press("Escape");
  assert.equal(await wheels.getAttribute("aria-expanded"), "false");
  for (const choice of ["avus", "b7", "v710"]) {
    await equip(page, choice);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await page.evaluate(() => window.shaderCount), shaderCount, choice);
  }
  await button("Start rotation").click();
  await button("Pause rotation").click();
  await button("Reset view").click();
  assert.deepEqual(await assets(), ["/b5/rebuilt.glb", "/b5/showroom-v710.webp", "/b5/upholstery.webp"]);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [link, view] of [["detail=Clip02", "Cockpit"], ["photo=5613", "Engine"], ["photo=3449", "Exterior"]]) {
    await page.goto(base + "?model=scan&" + link);
    await ready.waitFor();
    assert.equal(await views.getAttribute("aria-label"), "Camera views, " + view);
    assert.deepEqual(await assets(), ["/b5/rebuilt.glb", "/b5/showroom-v710-portrait.webp", "/b5/upholstery.webp"]);
  }
  await page.close();
}

// Re-render the opening images after changes to the camera or materials.
// Opt in with `pnpm check:viewer --posters`. Only the WebGL canvas is saved.
async function poster(width, height, suffix) {
  const page = await open(width, height);
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
      if (type === "webgl2") options = { ...options, preserveDrawingBuffer: true };
      return get.call(this, type, options);
    };
  });
  await page.goto(base);
  const canvas = page.locator("main[data-ready=true] canvas");
  await canvas.waitFor();
  for (const choice of ["b7", "avus", "v710"]) {
    await equip(page, choice);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const image = await canvas.evaluate((element) => element.toDataURL("image/webp", 0.924));
    assert.match(image, /^data:image\/webp;base64,/);
    const name = "showroom" + (choice === "b7" ? "" : "-" + choice) + suffix;
    await writeFile(new URL("../public/b5/" + name + ".webp", import.meta.url), Buffer.from(image.split(",")[1], "base64"));
  }
  await page.close();
}

try {
  await checkViewer();
  assert.deepEqual(errors, []);
  if (process.argv.includes("--posters")) {
    await poster(2400, 960, "");
    await poster(1032, 2380, "-portrait");
    assert.deepEqual(errors, []);
  }
  console.log("A4 showroom, view switches, legacy cameras and assets OK.");
} finally {
  await browser.close();
}
