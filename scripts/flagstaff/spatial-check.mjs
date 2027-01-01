// Run with Node 26 and system Chrome. No server, microphone or audio device.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright-core";

const file = new URL("../../components/flagstaff/spatial.ts", import.meta.url);
const code = stripTypeScriptTypes(readFileSync(file, "utf8"));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  const test = await page.evaluate(async url => {
    const { spatialAudio } = await import(url);
    const rate = 48000;
    async function render(source, hz, shot, side = 0, cliff = 0, speed = 0, motion = false, woods = false) {
      const ctx = new OfflineAudioContext(2, rate * (motion ? 2 : .25), rate);
      const mixer = spatialAudio(ctx, ctx.destination);
      const state = {
        x: 0, y: 0, z: 0, pitch: 0, roll: 0, yaw: 0, vx: 0, vz: -speed,
        wheels: Array(4).fill({ surface: "asphalt" }),
      };
      const camera = {
        position: shot === "driver" ? { x: -.35, y: 1.12, z: .32 }
          : shot === "hood" ? { x: 0, y: 1.085, z: -.91 } : { x: 0, y: 2, z: 8.45 },
        matrixWorld: { elements: [1, 0, side, 0, 0, 1, 0, 0, -side, 0, 1, 0] },
      };
      if (side) camera.matrixWorld.elements[0] = camera.matrixWorld.elements[10] = 0;
      const world = {
        camera, height: x => Math.max(0, x * cliff),
        collisions: {
          crowns(_, range, visit) {
            if (woods) for (const x of [-3, 0, 3]) visit(x, 8, -4, 3);
          },
        },
      };
      if (hz) {
        const osc = ctx.createOscillator();
        osc.frequency.value = hz;
        osc.connect(mixer[source]);
        osc.start();
      } else {
        const impulse = ctx.createBufferSource();
        impulse.buffer = ctx.createBuffer(1, 1, rate);
        impulse.buffer.getChannelData(0)[0] = 1;
        impulse.connect(mixer[source]);
        impulse.start();
      }
      function frame(t) {
        // Pull away at 8 m/s, close again, then cut to the moving hood.
        if (motion) {
          state.z = -speed * t;
          camera.position.z = state.z + (t < 1.6 ? 4 + 8 * Math.min(t, 1.6 - t) - 1.08 : -.91);
          camera.position.y = t < 1.6 ? .65 : 1.085;
        }
        mixer.update(world, state, t < 1.6 ? shot : "hood", .02);
      }
      frame(0);
      const frames = motion ? Array.from({ length: 99 }, (_, i) => {
        const t = (i + 1) / 50;
        return ctx.suspend(t).then(() => { frame(t); return ctx.resume(); });
      }) : [];
      const [buffer] = await Promise.all([ctx.startRendering(), ...frames]);
      mixer.dispose();
      const samples = [buffer.getChannelData(0), buffer.getChannelData(1)];
      if (!motion) {
        const rms = samples.map(channel => {
          const window = channel.subarray(rate * .045);
          return Math.sqrt(window.reduce((sum, s) => sum + s * s, 0) / window.length);
        });
        const arrival = samples.map(channel => channel.findIndex(x => Math.abs(x) > .001));
        return { rms, level: Math.hypot(...rms), arrival };
      }
      const signal = samples[0];
      function frequency(from, to) {
        const crossings = [];
        for (let i = Math.round(rate * from); i < rate * to; ++i) {
          if (signal[i] < 0 && signal[i + 1] >= 0)
            crossings.push(i - signal[i] / (signal[i + 1] - signal[i]));
        }
        return rate * (crossings.length - 1) / (crossings.at(-1) - crossings[0]);
      }
      let jump = 0;
      for (let i = 1.59 * rate; i < 1.72 * rate; ++i)
        jump = Math.max(jump, Math.abs(signal[i] - signal[i - 1]));
      return [frequency(.35, .79), frequency(1.15, 1.59), frequency(1.72, 1.98), jump];
    }
    return {
      motion: await render("intake", 480, "chase", 0, 0, 31, true),
      bank: await render("exhaust", 0, "chase", 0, 1),
      flat: await render("exhaust", 0, "chase"),
      front: await render("intake", 350, "driver", 1),
      back: await render("exhaust", 350, "driver", 1),
      lookLeft: await render("exhaust", 350, "driver", -1),
      ears: await render("intake", 0, "driver", 1),
      chase: await render("intake", 8000, "chase"),
      hood: await render("intake", 8000, "hood"),
      cabin: await render("intake", 8000, "driver"),
      idle: await render("ambience", 700, "chase"),
      moving: await render("ambience", 700, "chase", 0, 0, 34),
      sealed: await render("ambience", 700, "driver"),
      clearing: await render("canopy", 2800, "chase"),
      pinesLeft: await render("canopy", 2800, "chase", 1, 0, 0, false, true),
      pinesRight: await render("canopy", 2800, "chase", -1, 0, 0, false, true),
      inside: await render("canopy", 2800, "driver", -1, 0, 0, false, true),
    };
  }, "data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  const [away, toward, fixed, step] = test.motion;
  assert(Math.abs(away - 480 * (1 - 8 / 340)) < 1, "receding pitch");
  assert(Math.abs(toward - 480 * (1 + 8 / 340)) < 1, "approaching pitch");
  assert(Math.abs(fixed - 480) < 1 && step < .2, "camera cut should settle cleanly at emitted pitch");
  assert(test.bank.level > 4 * test.flat.level, "nearby rock should return more sound");
  assert(test.bank.rms[1] > test.bank.rms[0] * 2, "return from the raised right shoulder");
  const right = ({ rms: [l, r] }) => r > 1.5 * l;
  const left = ({ rms: [l, r] }) => l > 1.5 * r;
  assert(right(test.back) && left(test.lookLeft) && left(test.front), "head turn swaps stereo image");
  const [l, r] = test.ears.arrival;
  assert(l > 0 && r - l > 5 && r - l < 30, "near ear receives the engine first");
  assert(test.hood.level > test.chase.level && test.chase.level > test.cabin.level * 2, "hood detail and cabin filtering");
  assert(test.idle.level > test.moving.level && test.moving.level > test.sealed.level, "outdoor sound recedes");
  assert(left(test.pinesLeft) && right(test.pinesRight), "forest stays in place as the camera turns");
  assert(test.pinesLeft.level > test.clearing.level * 1.45, "nearby branches lift forest ambience");
  assert(test.inside.level < test.pinesRight.level * .25, "closed cabin softens the canopy");
  console.log("Spatial checks passed. Receding, approaching and mounted Hz", [away, toward, fixed].map(x => x.toFixed(2)));
} finally {
  await browser.close();
}
