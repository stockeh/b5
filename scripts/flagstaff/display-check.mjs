import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { source } from "./test-source.mjs";

const { displayEnabled, displayProfile, gpuClass, supersampleGovernor, watchDisplay } = await source("display-quality");
const { renderDensity, setRenderDensity } = await source("render-density");

assert.ok(displayEnabled("") && displayEnabled("?m=400&display=1"));
assert.ok(!displayEnabled("?display=0") && !displayEnabled("?gfx=0"));

const legacy = (dpr, w, h, mobile) => Math.min(dpr, 2, Math.sqrt((mobile ? 1200000 : 3350000) / (w * h)));
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

// Phones and Retina panels keep exactly the earlier sizing.
for (const [w, h] of [[390, 844], [844, 390], [1024, 768], [1440, 850], [1728, 1117], [3008, 1692]]) {
  for (const dpr of [1, 2, 2.625, 3]) {
    const phone = displayProfile(dpr, w, h, true);
    assert.equal(phone.output, legacy(dpr, w, h, true));
    assert.equal(phone.render, phone.output);
    assert.ok(!phone.resolve);
    if (dpr < 2) continue;
    const retina = displayProfile(dpr, w, h);
    assert.equal(retina.name, "retina");
    assert.equal(retina.output, legacy(dpr, w, h, false));
    assert.ok(!retina.resolve);
  }
}

const standard = displayProfile(1, 1600, 900);
assert.equal(standard.name, "standard");
assert.equal(standard.output, 1);
close(standard.supersample, 1.5);
assert.equal(standard.smoothing, 0);

// Extra samples stay inside the desktop budget at every window size.
for (const dpr of [.8, 1, 1.25, 1.5]) for (let w = 640; w <= 3840; w += 160) {
  const h = Math.round(w * 9 / 16), p = displayProfile(dpr, w, h);
  assert.ok(p.output >= legacy(dpr, w, h, false) - 1e-12 && p.output <= dpr + 1e-12);
  assert.ok(p.supersample >= 1 && p.supersample <= 1.5 + 1e-9);
  if (p.supersample > 1) assert.ok(w * h * p.render ** 2 <= 3350000 + 1);
  else assert.ok(p.smoothing > 0);
}
assert.equal(displayProfile(1, 2560, 1440).output, 1, "1440p at 1x is shown 1:1");
assert.equal(displayProfile(1, 1600, 900, false, 1).supersample, 1);
assert.equal(displayProfile(NaN, 800, 600).density, 1);

// With headroom, large 1x windows supersample above the usual budget.
for (const [w, h, least] of [[2560, 1440, 1.25], [2560, 1300, 1.3], [1920, 1080, 1.5]]) {
  const p = displayProfile(1, w, h, false, 1.5, true);
  assert.ok(p.extended && p.supersample >= least && p.output === 1, `${w}x${h}: ${p.supersample}`);
}
assert.ok(!displayProfile(1, 1600, 900, false, 1.5, true).extended);
assert.deepEqual(displayProfile(2, 1728, 1117, false, 1.5, true), displayProfile(2, 1728, 1117));
assert.deepEqual(displayProfile(3, 390, 844, true, 1.5, true), displayProfile(3, 390, 844, true));
for (const dpr of [.8, 1, 1.25, 1.5]) for (let w = 640; w <= 3840; w += 160) {
  const h = Math.round(w * 9 / 16), p = displayProfile(dpr, w, h, false, 1.5, true);
  if (p.supersample > 1) assert.ok(w * h * p.render ** 2 <= 5800000 + 1);
}
for (const [name, kind] of [
  ["ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)", "fast"],
  ["ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)", "fast"],
  ["ANGLE (AMD, AMD Radeon RX 7800 XT Direct3D11 vs_5_0 ps_5_0, D3D11)", "fast"],
  ["ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)", "modest"],
  ["ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)", "modest"],
  ["Apple GPU", "unknown"],
  ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), SwiftShader driver)", "software"],
]) assert.equal(gpuClass(name), kind, name);

// The coverage edits must still find their anchors.
const { crownCoverage, rockCoverage } = await source("display-shading");
const text = name => readFileSync(new URL(`../../components/flagstaff/${name}.ts`, import.meta.url), "utf8");
assert.ok(crownCoverage(text("boulder")), "boulder.ts crown cutout");
assert.ok(rockCoverage(text("rocks") + "#include <opaque_fragment>"), "rocks.ts fade");
assert.equal(crownCoverage("void main(){}"), null);

setRenderDensity(1.5);
setRenderDensity(0);
assert.equal(renderDensity.value, 1.5);
setRenderDensity(1);

// Governor.
const run = (g, seconds, dt) => { for (let t = 0; t < seconds; t += dt()) g.update(dt()); };
let g = supersampleGovernor();
run(g, 30, () => 1 / 60);
assert.equal(g.share, 1, "60 fps keeps full supersampling");
for (let i = 0; i < 100; i++) g.update(0);
assert.equal(g.share, 1);
run(g, 4, () => .025);
assert.equal(g.share, .5, "Sustained slow frames give back samples");
run(g, 4, () => 1 / 60);
assert.equal(g.share, .5);
run(g, 60, () => 1 / 60);
assert.equal(g.share, 1, "Samples return after a long calm stretch");
g = supersampleGovernor();
run(g, 60, () => 1 / 30);
assert.equal(g.share, 1, "A 30 Hz cap is not mistaken for GPU load");
g = supersampleGovernor([1, 0]);
run(g, 4, () => .025);
assert.equal(g.share, 0, "A modest factor drops in one step");
g = supersampleGovernor([1, 0], 1);
run(g, 3, () => 1 / 60);
assert.equal(g.share, 0);
run(g, 5, () => 1 / 60);
assert.equal(g.share, 1, "An unknown GPU tries more samples after smooth frames");
run(g, 6, () => .025);
run(g, 20, () => 1 / 60);
assert.equal(g.share, 0, "A failed trial backs off and waits");
g = supersampleGovernor([1]);
run(g, 10, () => .03);
assert.equal(g.share, 1);

// Watcher: several events for one move produce one notification.
const host = new EventTarget();
const queries = [];
let queue = [], poll = null;
Object.assign(host, {
  devicePixelRatio: 2,
  document: new EventTarget(),
  matchMedia(media) { const q = Object.assign(new EventTarget(), { media }); queries.push(q); return q; },
  requestAnimationFrame(f) { return queue.push(f); },
  cancelAnimationFrame() { queue = []; },
  setInterval(f) { poll = f; return 1; },
  clearInterval() { poll = null; },
});
const frame = () => { const now = queue; queue = []; now.forEach(f => f()); };
let calls = 0;
const stop = watchDisplay(() => calls++, undefined, host);
assert.equal(queries[0].media, "(resolution: 2dppx)");
host.dispatchEvent(new Event("resize"));
frame();
assert.equal(calls, 0, "A plain resize is not a display change");
host.devicePixelRatio = 1;
queries[0].dispatchEvent(new Event("change"));
host.dispatchEvent(new Event("resize"));
frame();
assert.equal(calls, 1);
assert.equal(queries[1].media, "(resolution: 1dppx)");
host.devicePixelRatio = 2;
queries[1].dispatchEvent(new Event("change"));
frame();
assert.equal(calls, 2);
host.devicePixelRatio = 1.5;
poll();
frame();
assert.equal(calls, 3, "Silent changes are noticed");
stop();
host.devicePixelRatio = 1;
host.dispatchEvent(new Event("resize"));
frame();
assert.equal(calls, 3);
assert.equal(poll, null);
console.log("display checks passed");
