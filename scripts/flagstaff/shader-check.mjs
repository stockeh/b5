// Compare the two real mobile compile paths on one GPU. A fresh page
// isolates each GL context, but the driver may still cache native shaders.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { openTestViewer } from "./test-viewer.mjs";

const browser = await chromium.launch({ channel: "chrome", args: ["--enable-gpu"] });
async function capture(parallel, expected = 0) {
  const page = await browser.newPage({
    viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
  });
  try {
    await openTestViewer(page);
    return await page.evaluate(async ({ parallel, expected }) => {
      window.process = { env: {} };
      const { createViewer } = await import("/test/viewer");
      const canvas = document.querySelector("canvas");
      const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false });
      const extension = "KHR_parallel_shader_compile";
      if (parallel && !gl.getExtension(extension)) throw new Error("Test requires parallel shader support");
      const get = gl.getExtension.bind(gl), link = gl.linkProgram.bind(gl);
      gl.getExtension = name => !parallel && name === extension ? null : get(name);
      let links = 0, foreground = 0;
      gl.linkProgram = program => { links++; link(program); };
      const start = performance.now();
      const viewer = await createViewer(canvas, new AbortController().signal, {
        mobile: true,
        bytes() {}, omit() {}, plan() {}, work() {}, done() {}, finish() {},
        step(id) { if (id === "upload") foreground = links; },
      });
      const readyMs = Math.round(performance.now() - start);
      const frames = [];
      // Switch cameras and seek immediately, while optional links can
      // still be pending. Read before WebGL discards the drawing buffer.
      for (const [station, minutes, view] of [
        [1007, 800, "chase"], [1007, 800, "driver"], [2500, 375, "chase"],
        [4770, 1230, "driver"], [6500, 120, "chase"],
      ]) {
        viewer.drive.place(station);
        viewer.draw("play", { fov: 55, driverFov: 68, minutes, headlights: true }, 0, 0, 0, view);
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        frames.push(Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", pixels))));
      }
      const deadline = performance.now() + 15000;
      while (links < expected && performance.now() < deadline) await new Promise(r => setTimeout(r, 50));
      const error = gl.getError();
      viewer.dispose();
      return { foreground, links, readyMs, frames, error };
    }, { parallel, expected });
  } finally {
    await page.close();
  }
}

try {
  const fallback = await capture(false);
  const parallel = await capture(true, fallback.links);
  for (const [mode, { foreground, links, readyMs, error }] of Object.entries({ fallback, parallel })) {
    console.log(mode, { foreground, links, readyMs });
    assert.equal(error, 0);
  }
  assert(parallel.foreground < fallback.foreground, "Skip hidden programs before geometry upload");
  assert.equal(parallel.links, fallback.links, "Warm the complete shader set without redundant links");
  assert.deepEqual(parallel.frames, fallback.frames, "Every rendered pixel matches the full precompile");
} finally {
  await browser.close();
}
