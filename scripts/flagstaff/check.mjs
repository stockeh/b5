// Run against a local Next.js server with Playwright and system Chrome.
// Pass percentages as arguments for a shorter screenshot-only route check.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const base = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const dir = "build/flagstaff/check";
const requested = process.argv.slice(2).map(Number);
assert.ok(requested.every((n) => n >= 0 && n <= 100), "Expected course percentages from 0 to 100");
const chainages = ["public/flagstaff/stations.json", "scripts/flagstaff/observations-2.json"]
  .flatMap((name) => JSON.parse(readFileSync(name)).map(({ s }) => s));
const startMeters = Math.min(...chainages);
const endMeters = Math.max(...chainages);
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu"] });
const issues = [];
async function open(options) {
  const page = await browser.newPage(options);
  page.on("pageerror", (e) => issues.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || /texture units|GL_INVALID/.test(msg.text())) issues.push(msg.text().slice(0, 2500));
  });
  return page;
}
async function capture(page, name) {
  await page.screenshot({ path: dir + "/" + name + ".jpg", quality: 94, animations: "disabled" });
  console.log(name, await page.locator("main:visible").innerText());
}
async function checkKeys(page) {
  const keys = page.locator("main kbd:visible");
  assert.deepEqual(await keys.allInnerTexts(), ["W", "A", "S", "D", "Space", "<", ">"]);
  assert.equal(await keys.nth(4).getAttribute("title"), "Handbrake");
}
async function waitForCamera(page, pose) {
  await page.waitForFunction((pose) => {
    const view = document.querySelector("canvas[data-speed]")?.dataset;
    const yaw = Math.abs(Number(view?.azimuth));
    const pitch = Math.abs(Number(view?.elevation));
    if (pose === "center") return yaw < 0.01 && pitch < 0.01;
    return yaw > 0.15 && (pose === "horizontal" || pitch > 0.02);
  }, pose, { timeout: 12000 });
}
async function waitForControls(page, controls) {
  await page.waitForFunction((expected) => {
    const data = document.querySelector("canvas[data-speed]")?.dataset;
    return Object.entries(expected).every(([key, value]) =>
      Math.abs(Number(data?.[key]) - value) < 0.1,
    );
  }, controls, { timeout: 5000 });
}
async function touchDriver(phone) {
  const slider = phone.getByRole("slider", { name: "Steering" });
  await slider.waitFor();
  const box = await slider.boundingBox();
  const thumb = await slider.locator("span").boundingBox();
  const travel = (box.width - thumb.width) / 2 - 6;
  const steer = (amount) => ({
    id: 1, x: box.x + box.width / 2 + amount * travel, y: box.y + box.height / 2,
  });
  const look = (x) => ({ id: 2, x, y: 340 });
  async function pedal(name, id) {
    const { x, y, width, height } = await phone.getByRole("button", { name, exact: true }).boundingBox();
    assert.ok(width >= 44);
    assert.equal(height, name === "Handbrake" ? box.height / 2 : box.height);
    return { point: { id, x: x + width / 2, y: y + height / 2 }, x, y, width, height };
  }
  const handbrake = await pedal("Handbrake", 3);
  const gas = await pedal("Gas", 4);
  const brake = await pedal("Brake", 5);
  assert.ok(Math.abs(handbrake.width - box.width * .8) < 1, "Pedals span 80% of the steering width");
  assert.equal(brake.y, box.y);
  assert.equal(gas.y, box.y);
  assert.equal(handbrake.x, brake.x);
  assert.equal(handbrake.x + handbrake.width, gas.x + gas.width);
  assert.ok(gas.x - brake.x - brake.width >= 8);
  assert.ok(brake.y - handbrake.y - handbrake.height >= 8);
  const pan = { id: 2, x: (box.x + box.width + brake.x) / 2, y: handbrake.y - 20 };
  const cdp = await phone.context().newCDPSession(phone);
  const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  return { slider, steer, look, pan, handbrake: handbrake.point, gas: gas.point, brake: brake.point, touch };
}
async function checkCameras(page, mobile) {
  const activate = (name) => {
    const button = page.getByRole("button", { name, exact: true });
    return mobile ? button.tap() : button.click();
  };
  const canvas = page.locator("canvas[data-speed]");
  const angles = () => canvas.evaluate(({ dataset }) => [Number(dataset.azimuth), Number(dataset.elevation)]);
  const camera = async (view, expected = [0, 0]) => {
    await activate("Camera");
    await page.waitForSelector('canvas[data-camera="' + view + '"]');
    assert.deepEqual(await angles(), expected, view + " camera angle");
    assert.equal(await page.locator("footer button:focus").count(), 0,
      "Driving keys must not reveal a focus ring after a pointer switches views");
  };
  const touchInput = mobile && await touchDriver(page);
  async function pan(driver) {
    if (touchInput) {
      const { touch, look } = touchInput;
      await touch("touchStart", look(25));
      await touch("touchMove", { ...look(driver ? 365 : 115), y: driver ? 480 : 595 });
      await touch("touchEnd");
    } else {
      await page.mouse.move(100, 250);
      await page.mouse.down();
      await page.mouse.move(driver ? 1200 : 260, driver ? 420 : 200);
      await page.mouse.up();
    }
    await waitForCamera(page, "orbit");
    const held = await angles();
    // Wait beyond the entire chase hold and return animation.
    await page.waitForTimeout(4000);
    assert.deepEqual(await angles(), held, "Mounted view should hold its aim");
    return held;
  }
  assert.equal(await canvas.getAttribute("data-camera"), "chase");
  const label = mobile ? "phone" : "desktop";
  const icons = await page.locator("footer button").evaluateAll(buttons =>
    buttons.map(b => [b.getAttribute("aria-label"), b.innerText, !!b.querySelector("svg"),
      b.clientWidth >= 44 && b.clientHeight >= 44]));
  assert.deepEqual(icons, ["Home", "Settings", "Camera"].map(name => [name, "", true, true]));
  const map = page.getByLabel("Minimap");
  const gear = page.getByLabel("Gear", { exact: true });
  const width = (await map.boundingBox()).width;
  const box = await gear.boundingBox();
  assert.ok(Math.abs(box.width - box.height) < .1, "Gear stays square");
  const mapBox = await map.boundingBox();
  const speedBox = await page.getByLabel("Speed", { exact: true }).boundingBox();
  assert.ok(box.y > mapBox.y + mapBox.height && box.x + box.width <= speedBox.x,
    "Gear sits left of the speed under the minimap");
  await camera("hood");
  await capture(page, label + "-hood");
  const hood = await pan(false);
  await camera("driver");
  await capture(page, label + "-driver");
  const driver = await pan(true);
  assert.equal(driver[0], 1.72);
  const fov = page.getByRole("slider", { name: "FOV" });
  await activate("Settings");
  assert.equal(await fov.inputValue(), "48", "Driver defaults to the closer framing");
  await fov.fill("52");
  await activate("Close settings");
  const range = page.getByRole("slider", { name: "Course position" });
  if (!mobile) {
    await range.click();
    await page.keyboard.press("w");
    assert.equal(await range.evaluate(el => el.matches(":focus-visible")), false,
      "Driving after a pointer scrub must not put a ring around the thumb");
  }
  await range.press("ArrowRight");
  if (!mobile) assert.ok(await range.evaluate(el => el.matches(":focus-visible")), "Keyboard seeks retain focus");
  await range.press("ArrowLeft");
  await activate("Home");
  await activate("Play");
  await range.waitFor();
  assert.deepEqual(await angles(), driver, "Keep the seat angle through Settings, seeks and Home");
  await camera("chase");
  await activate("Settings");
  assert.equal(await fov.inputValue(), "60", "Driver adjustment leaves the chase view alone");
  await activate("Close settings");
  await camera("hood", hood);
  await camera("driver", driver);
  await activate("Settings");
  assert.equal(await fov.inputValue(), "52", "The seat keeps its own FOV");
  await fov.fill("48");
  await activate("Close settings");
  await camera("chase");
  assert.equal((await map.boundingBox()).width, width);
}

async function checkToolbarSwipe(phone) {
  // Headless Chrome has no retractable toolbar. Reserve the same 40px
  // Safari takes from the game when its compact bar is tapped.
  const game = phone.locator("main:visible");
  const wheel = phone.getByLabel("Swipe up to minimize the browser toolbar");
  const cdp = await phone.context().newCDPSession(phone);
  const origin = await phone.evaluate(() => scrollY);
  for (let pass = 0; pass < 2; pass++) {
    await game.evaluate(el => { el.style.height = "calc(100dvh - 40px)"; });
    await wheel.waitFor();
    const box = await wheel.boundingBox();
    const finger = { x: box.x + box.width / 2, y: box.y + box.height - 40 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ ...finger, y: finger.y - 120 }],
    });
    await phone.waitForFunction(y => scrollY > y + 20, origin, { timeout: 3000 });
    assert.ok(Math.abs((await game.boundingBox()).y) < 1, "The wheel scrolls the page, keeping the game still");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await game.evaluate(el => {
      el.style.removeProperty("height");
      // Reproduce the worst case, a flick reaching the very end of the page.
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await wheel.waitFor({ state: "hidden" });
    await phone.waitForFunction(y => scrollY === y, origin, { timeout: 5000 });
    if (!pass) {
      await phone.getByRole("button", { name: "Play", exact: true }).tap();
      const { touch, gas } = await touchDriver(phone);
      await touch("touchStart", gas);
      await waitForControls(phone, { throttle: 1 });
      await touch("touchEnd");
      await phone.getByRole("button", { name: "Home", exact: true }).tap();
    }
  }
  await cdp.detach();
}

async function checkTouchControls(phone) {
  const { slider, steer, handbrake, gas, brake, pan, touch } = await touchDriver(phone);
  const resting = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
  await waitForControls(phone, resting);
  const footer = await phone.locator("footer").boundingBox();
  assert.ok(steer(1).x < brake.x && brake.x < handbrake.x && handbrake.x < gas.x);
  assert.ok(handbrake.y < brake.y && gas.y < footer.y && steer(0).y < footer.y);

  // Safari can start native text selection independently of pointer capture.
  // Only the scene and touch console own gestures. Keep footer taps native.
  const gesture = await phone.evaluate(() => {
    const game = document.querySelector("canvas[data-speed]");
    const pad = document.querySelector('[aria-label="Driving controls"]');
    const targets = [game, pad, pad.querySelector('[role="slider"]'), ...pad.querySelectorAll("button"),
      document.querySelector("footer button"), document.querySelector("footer input")];
    return targets.map(el => {
      const finger = new Touch({ identifier: 1, target: el });
      const event = new TouchEvent("touchstart", {
        bubbles: true, cancelable: true, touches: [finger], targetTouches: [finger], changedTouches: [finger],
      });
      return [getComputedStyle(el).userSelect, el.dispatchEvent(event)];
    });
  });
  assert.deepEqual(gesture, [...Array(6).fill(["none", false]), ...Array(2).fill(["none", true])]);

  // Misses just above the handbrake, in the center gap and below the
  // pedals stay inert even when dragged back up into the scene.
  for (const start of [
    { ...pan, y: pan.y + 14 }, { ...pan, y: gas.y }, { ...pan, x: 8, y: gas.y + 34 },
  ]) {
    await touch("touchStart", start);
    await touch("touchMove", { ...pan, x: pan.x - 80, y: pan.y - 60 });
    await touch("touchEnd");
    await phone.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const angles = await phone.locator("canvas[data-speed]").evaluate(({ dataset }) =>
      [Number(dataset.azimuth), Number(dataset.elevation)]);
    assert.deepEqual(angles, [0, 0], "A touch in the driving area must not pan");
    await waitForControls(phone, resting);
  }

  // A pan started above the controls can still cross them without driving.
  await touch("touchStart", pan);
  await touch("touchMove", { ...gas, id: pan.id });
  await waitForCamera(phone, "horizontal");
  await waitForControls(phone, resting);
  await touch("touchEnd");
  await waitForCamera(phone, "center");

  // Each finger owns its action. Steering tracks x even far above the rail.
  await touch("touchStart", gas);
  await waitForControls(phone, { ...resting, throttle: 1 });
  await touch("touchStart", gas, steer(0));
  await phone.waitForTimeout(800);
  await waitForControls(phone, { ...resting, throttle: 1 });
  assert.ok(await phone.evaluate(() => window.getSelection().isCollapsed), "A hold must not select HUD text");
  for (const amount of [0.1, 0.25, 0.5, -0.1]) {
    const finger = steer(amount);
    await touch("touchMove", gas, finger);
    await phone.waitForFunction(value =>
      Math.abs(Number(document.querySelector("canvas[data-speed]").dataset.steer) - value) < 0.02,
      amount, { timeout: 3000 });
    const grip = await slider.locator("span").boundingBox();
    assert.ok(Math.abs(grip.x + grip.width / 2 - finger.x) < 1, "Grip follows the steering finger");
  }
  await touch("touchMove", gas, { ...steer(1), y: 60 });
  await waitForControls(phone, { ...resting, throttle: 1, steer: 1 });
  await touch("touchStart", gas, steer(1), handbrake);
  await touch("touchMove", gas, steer(-1), handbrake);
  await waitForControls(phone, { ...resting, throttle: 1, steer: -1, handbrake: 1 });
  await touch("touchStart", gas, steer(-1), handbrake, pan);
  await touch("touchMove", gas, steer(-1), handbrake, { ...pan, x: pan.x - 100, y: pan.y - 80 });
  await waitForCamera(phone, "orbit");
  await waitForControls(phone, { ...resting, throttle: 1, steer: -1, handbrake: 1 });
  await touch("touchEnd");
  await waitForControls(phone, resting);
  assert.equal(await slider.getAttribute("aria-valuenow"), "0");

  // The slim handbrake also accepts a touch just above its visible edge.
  await touch("touchStart", { ...handbrake, y: handbrake.y - 22 });
  await waitForControls(phone, { ...resting, handbrake: 1 });
  await touch("touchEnd");
  await touch("touchStart", brake);
  await waitForControls(phone, { ...resting, brake: 1 });
  await touch("touchMove", { ...gas, id: brake.id });
  await waitForControls(phone, { ...resting, throttle: 1 });
  await touch("touchStart", { ...gas, id: brake.id }, steer(1));
  await touch("touchCancel");
  await waitForControls(phone, resting);
  await waitForCamera(phone, "center");
  const thumb = await slider.locator("span").boundingBox();
  assert.ok(Math.abs(thumb.x + thumb.width / 2 - steer(0).x) < 1, "Steering springs back to center");
}

// Compare a partial slider correction and a sustained steering key at the same speed.
// Give the real-time speed and distance samples a frame of tolerance.
async function checkModes(page, mobile) {
  const activate = (element) => mobile ? element.tap() : element.click();
  const play = page.getByRole("button", { name: "Play", exact: true });
  const slider = page.getByRole("slider", { name: "Course position" });
  const distances = [], turns = [];
  if (!mobile) {
    // Compare handling with the same gearbox in both modes.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Auto", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  }
  for (const mode of ["Realism", "Casual"]) {
    const radio = page.getByRole("radio", { name: mode });
    if (mobile) await activate(radio);
    else if (mode === "Casual") await page.getByRole("radio", { name: "Realism" }).press("ArrowLeft");
    assert.ok(await radio.isChecked());
    await activate(play);
    await slider.evaluate((el) => {
      el.valueAsNumber = 94.25;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelector('[aria-label="Course position"]')?.value === "94.25"
      && Number(document.querySelector("canvas[data-speed]")?.dataset.speed) === 0);
    const start = startMeters + (endMeters - startMeters) * 0.9425;
    const driver = mobile && await touchDriver(page);
    if (driver) {
      await driver.touch("touchStart", driver.gas);
      await waitForControls(page, { throttle: 1 });
      assert.equal(await page.locator("canvas[data-speed]").getAttribute("data-steer"), "0.000");
    } else await page.keyboard.down("w");
    const reached = await page.waitForFunction(() => {
      const data = document.querySelector("canvas[data-speed]").dataset;
      return Number(data.speed) >= 20 && Number(data.position);
    });
    distances.push(await reached.jsonValue() - start);
    if (driver) {
      await driver.touch("touchEnd");
      await driver.touch("touchStart", driver.steer(0));
      await driver.touch("touchMove", driver.steer(-0.25));
    } else {
      await page.keyboard.up("w");
      await page.keyboard.down("a");
    }
    await page.waitForFunction(() => Number(document.querySelector("canvas[data-speed]").dataset.steer) < -0.2);
    const entry = await page.locator("canvas[data-speed]").evaluate(({ dataset }) => ({
      heading: Number(dataset.heading), position: Number(dataset.position),
    }));
    const turn = await page.waitForFunction(({ heading, position, distance }) => {
      const data = document.querySelector("canvas[data-speed]").dataset;
      if (Number(data.position) < position + distance) return false;
      return { yaw: Math.sin(heading - Number(data.heading)) };
    }, { ...entry, distance: mobile ? 8 : 12 });
    turns.push((await turn.jsonValue()).yaw);
    if (driver) await driver.touch("touchEnd");
    else await page.keyboard.up("a");
    await slider.press("Home");
    await activate(page.getByRole("button", { name: "Home", exact: true }));
    await play.waitFor();
    assert.ok(await radio.isChecked());
  }
  console.log(mobile ? "Touch" : "Keyboard", "metres to 20 m/s and steering response", distances, turns);
  assert.ok(Math.abs(distances[1] - distances[0]) < 2.5, "Match straight-line acceleration");
  if (mobile) assert.ok(turns.every(yaw => yaw > 0.045 && yaw < 0.12),
    "Quarter travel produces a controlled turn within eight metres in both modes");
  else assert.ok(turns[1] > turns[0], "Stronger cornering on a sustained key press");
}
try {
  const page = await open({ viewport: { width: 1440, height: 850 } });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const range = page.getByRole("slider", { name: "Course position" });
  const canvas = page.locator("canvas[data-speed]");
  const telemetry = () => canvas.evaluate(({ dataset }) => ({
    v: Number(dataset.speed), gear: Number(dataset.gear), heading: Number(dataset.heading),
    surface: dataset.surface, position: Number(dataset.position), miles: Number(dataset.tripMiles),
  }));
  const waitForSpeed = (min, max) => page.waitForFunction(([min, max]) => {
    const v = Number(document.querySelector("canvas[data-speed]")?.dataset.speed);
    return min <= v && v <= max;
  }, [min, max]);
  const snap = (name) => capture(page, name);
  await page.addInitScript(() => {
    window.loadSamples = [];
    const observer = new MutationObserver(() => {
      const bar = document.querySelector('[role="progressbar"]');
      if (bar) window.loadSamples.push(Number(bar.getAttribute("aria-valuenow")));
      if (document.querySelector("main[data-ready=true]")) observer.disconnect();
    });
    observer.observe(document, { subtree: true, childList: true, attributeFilter: ["aria-valuenow"] });
  });
  const start = Date.now();
  await page.goto(base);
  await page.waitForSelector("main[data-ready=true]", { timeout: 90000 });
  const samples = await page.evaluate(() => window.loadSamples);
  assert.ok(samples.some((p) => p > 0 && p < 100), "Loader should show intermediate progress");
  assert.ok(samples.every((p, i) => p >= (samples[i - 1] ?? 0) && p <= 100));
  assert.equal(await page.getByRole("progressbar").count(), 0);
  console.log("Loaded in", Date.now() - start, "ms");
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await snap("home");
  assert.equal(await page.locator("main button:visible").count(), 4);
  assert.ok(await page.getByRole("button", { name: "AI ghost: Easy", exact: true }).isVisible());
  assert.ok(await page.getByRole("radio", { name: "Realism" }).isChecked());
  await checkKeys(page);
  const keyPlaces = () => page.locator("main kbd:visible").evaluateAll(async keys => {
    await Promise.all(keys[0].closest('[role="group"]').getAnimations().map(a => a.finished));
    return keys.slice(0, 5).map(key => key.getBoundingClientRect().toJSON());
  });
  const realismKeys = await keyPlaces();
  await page.getByRole("radio", { name: "Casual" }).click();
  assert.deepEqual(await page.locator("main kbd:visible").allInnerTexts(), ["W", "A", "S", "D", "Space"]);
  assert.deepEqual(await keyPlaces(), realismKeys, "Casual keeps the keys where Realism has them");
  await page.getByRole("radio", { name: "Realism" }).click();
  await page.getByRole("radio", { name: "Realism" }).blur();
  await checkKeys(page);
  const fov = page.getByRole("slider", { name: "FOV" });
  const time = page.getByRole("slider", { name: "Time" });
  const volume = page.getByRole("slider", { name: "Volume" });
  if (!requested.length) {
    await button("Settings").click();
    assert.equal(await fov.inputValue(), "60");
    assert.equal(await volume.inputValue(), "25");
    await volume.press("Home");
    assert.equal(await volume.getAttribute("aria-valuetext"), "Muted");
    await volume.press("End");
    await volume.press("ArrowLeft");
    assert.equal(await volume.getAttribute("aria-valuetext"), "99%");
    assert.equal(await time.getAttribute("aria-valuetext"), "4:47 PM MDT");
    assert.doesNotMatch(await page.getByRole("dialog").innerText(), /Look around|Return to menu|Home button|Drag/i);
    await button("km/h").click();
    await fov.press("End");
    await time.press("Home");
    await snap("home-settings-night");
    await page.keyboard.press("Escape");
  }
  const middle = async target => {
    const box = await target.boundingBox();
    return box.y + box.height / 2;
  };
  const lastKey = page.locator('kbd[title="Handbrake"]');
  await lastKey.evaluate(key => Promise.all(key.closest('[role="group"]').parentElement
    .getAnimations({ subtree: true }).map(a => a.finished)));
  const homeRow = [await middle(lastKey), await middle(button("Settings"))];
  await button("Play").click();
  await range.waitFor();
  await canvas.waitFor();
  const toolbarRow = await middle(button("Home"));
  for (const y of [...homeRow, await middle(lastKey)])
    assert.ok(Math.abs(y - toolbarRow) < 1, "Menu controls share a row with the driving toolbar");
  assert.ok(await page.locator('canvas[aria-label="Minimap"]').isVisible());
  assert.ok(await page.getByLabel("Gear", { exact: true }).isVisible());
  assert.equal(await page.locator("main button:visible").count(), 3);
  assert.ok(await button("Settings").isVisible());
  if (!requested.length) {
    await button("Settings").click();
    assert.equal(await fov.inputValue(), "75");
    assert.equal(await volume.inputValue(), "99", "Home and the drive share volume");
    assert.equal(await time.inputValue(), "0");
    assert.equal(await canvas.getAttribute("data-headlights"), "true");
    const lightsRow = page.getByRole("dialog").getByText("Headlights").locator("..");
    assert.ok(await lightsRow.getByText("L", { exact: true }).isVisible());
    await page.keyboard.press("l");
    const stopped = await telemetry();
    await page.keyboard.press("w");
    await snap("play-settings-night");
    await time.press("ArrowRight");
    assert.equal(await time.getAttribute("aria-valuetext"), "12:01 AM MDT");
    const change = (field, n) => field.evaluate((el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, n);
    await change(fov, 60);
    await change(time, 1007);
    await snap("play-settings");
    assert.deepEqual(await telemetry(), stopped);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.ok(await range.isVisible());
    const waitForLights = (on) => page.locator(`canvas[data-headlights="${on}"]`).waitFor();
    await waitForLights(false);
    await page.keyboard.down("l");
    await page.keyboard.down("l");
    await page.keyboard.up("l");
    await waitForLights(true);
    await page.keyboard.press("l");
    await waitForLights(false);
    await checkCameras(page, false);
  }
  assert.ok(await button("Home").isVisible());
  assert.equal(await range.getAttribute("min"), "0");
  assert.equal(await range.getAttribute("max"), "100");
  const seek = async (n) => {
    const percent = await range.evaluate((el, n) => {
      el.valueAsNumber = n;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return el.valueAsNumber;
    }, n);
    const meters = startMeters + (endMeters - startMeters) * percent / 100;
    await page.waitForFunction((target) => {
      const data = document.querySelector("canvas[data-speed]").dataset;
      return Math.abs(Number(data.position) - target) < 0.01 && Number(data.speed) === 0;
    }, meters);
    assert.equal(await page.getByLabel("Course percentage").innerText(), percent.toFixed(2) + "%");
  };
  for (const n of requested.length ? requested : [0, 4.5, 21, 52.5, 67.25, 74, 100]) {
    await seek(n);
    await snap("at-" + n);
    const t = await telemetry();
    assert.ok(Number.isFinite(t.position + t.heading) && t.surface);
  }
  if (!requested.length) {
    // A clear, gently downhill straight long enough for a full 1–2 shift.
    // Wait on actual motion rather than assuming a GPU refresh rate.
    await seek(94.25);
    assert.equal(await canvas.getAttribute("data-odometer"), "255136");
    assert.equal(Number(await canvas.getAttribute("data-trip-miles")), 0,
      "The Home preview and course seeks leave both mileage displays untouched");
    const initial = await telemetry();
    await page.mouse.move(540, 455);
    await page.mouse.down();
    await page.mouse.move(904, 355, { steps: 10 });
    await waitForCamera(page, "orbit");
    await snap("orbit");
    const orbit = () => canvas.evaluate(({ dataset }) => [dataset.azimuth, dataset.elevation]);
    const held = await orbit();
    await page.mouse.up();
    // Sample inside the parked camera's 2.3 s hold before it eases back.
    await page.waitForTimeout(1000);
    assert.deepEqual(await orbit(), held, "Keep the released orbit still for at least one second");
    await waitForCamera(page, "center");
    assert.deepEqual(await telemetry(), initial, "Looking around must leave parked pose unchanged");
    await snap("recentered");
    await checkKeys(page);
    await page.keyboard.down("Shift");
    await page.keyboard.down("w");
    await waitForControls(page, { throttle: 1, handbrake: 0 });
    await page.keyboard.up("Shift");
    await page.locator("main kbd").first().waitFor({ state: "hidden" });
    await waitForSpeed(13, 30);
    await page.keyboard.press(".");
    await page.waitForFunction(() => Number(document.querySelector("canvas[data-speed]").dataset.gear) === 2);
    await page.keyboard.up("w");
    const moving = await telemetry();
    assert.ok(moving.v > 12 && moving.position > initial.position + 10);
    assert.ok(Math.abs(moving.miles * 1609.344 - (moving.position - initial.position)) < 2,
      "Trip stays in miles with the HUD in km/h");
    assert.match(await page.getByLabel("Speed", { exact: true }).innerText(), /km\/h/i);
    await page.keyboard.down("s");
    await waitForSpeed(0, 0.25);
    await page.keyboard.up("s");
    assert.ok((await telemetry()).position > moving.position + 4, "S brakes over a finite distance");
    await snap("braked");
    await seek(94.25);
    const parked = await telemetry();
    await page.keyboard.press(",");
    await page.waitForFunction(() => document.querySelector("canvas[data-speed]").dataset.gear === "R");
    await page.keyboard.down("w");
    await waitForSpeed(2, 8);
    assert.equal(await page.getByLabel("Gear", { exact: true }).innerText(), "R");
    assert.ok((await telemetry()).position < parked.position);
    await snap("reverse");
    await page.keyboard.up("w");
    await page.keyboard.down("s");
    await waitForSpeed(0, 0.5);
    await page.keyboard.up("s");
    await page.keyboard.press(".");
    await page.keyboard.down("w");
    await page.waitForFunction(() => document.querySelector("canvas[data-speed]").dataset.gear === "1");
    await waitForSpeed(1, 10);
    await page.keyboard.up("w");

    for (const [key, direction] of [["a", -1], ["d", 1]]) {
      await seek(94.25);
      const { heading } = await telemetry();
      await page.keyboard.down("w");
      await waitForSpeed(7, 20);
      await page.keyboard.up("w");
      await page.keyboard.down(key);
      await page.waitForFunction(([start, sign]) => {
        const yaw = Number(document.querySelector("canvas[data-speed]").dataset.heading);
        return sign * Math.sin(yaw - start) > 0.06;
      }, [heading, direction]);
      await page.keyboard.up(key);
      const before = await telemetry();
      await page.keyboard.down("Space");
      await waitForControls(page, { handbrake: 1 });
      await waitForSpeed(0, before.v - 1.5);
      await page.keyboard.up("Space");
      assert.ok(await range.isVisible(), "Space applies the handbrake and keeps driving active");
      await snap("steering-" + key);
    }

    await range.press("Home");
    assert.equal(Number(await range.inputValue()), 0);
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, 300);
    await canvas.click();
    assert.ok(await range.isVisible(), "Orbit clicks should stay in the game");
    await page.keyboard.press("Escape");
    await button("Play").waitFor();
    assert.ok(await range.isHidden());
    await button("Play").click();
    await range.waitFor();
    assert.equal(Number(await range.inputValue()), 0, "Scrolling must not advance the car");
    await button("Home").click();
    await button("Play").waitFor();
    assert.ok(await range.isHidden());
    await checkModes(page, false);
    const road = await canvas.elementHandle();
    const station = (await telemetry()).position;
    await button("Showroom").click();
    const showroom = page.locator("main:visible[data-ready=true][data-view]");
    await showroom.waitFor();
    assert.equal(await showroom.getAttribute("data-view"), "Exterior");
    assert.equal(new URL(page.url()).pathname, "/showroom");
    assert.equal(Number(new URL(page.url()).searchParams.get("m")), station);
    assert.equal(await button("Compare parts").count(), 0);
    assert.equal(await page.getByRole("progressbar").count(), 0);
    await snap("showroom");
    const performance = page.getByRole("button", { name: /^Performance,/ });
    await performance.click();
    const panel = page.getByRole("dialog", { name: /performance/i });
    await panel.waitFor();
    assert.match(await panel.innerText(), /Casual/);
    assert.match(await panel.innerText(), /0–100 km\/h/);
    const dyno = panel.getByRole("region", { name: "Engine dyno" });
    assert.match(await panel.innerText(), /Flagstaff Road · [\d,]+ m/);
    assert.doesNotMatch(await panel.innerText(), /Sea level/);
    await button("US").click();
    assert.match(await panel.innerText(), /0–60 mph/);
    await panel.getByRole("slider").press("End");
    assert.doesNotMatch(await dyno.innerText(), /Peak power/);
    await panel.locator("summary").click();
    await panel.getByRole("table").waitFor();
    await snap("showroom-performance");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    const wheelMenu = page.getByRole("button", { name: /^Wheels,/ });
    assert.equal(await road.getAttribute("data-wheels"), "v710");
    for (const [wheel, name] of [["avus", /B5 Avus/], ["v710", /VMR V710/]]) {
      await wheelMenu.click();
      await page.getByRole("group", { name: "Wheels" }).getByRole("button", { name }).click();
      assert.equal(await page.locator("main:visible canvas").getAttribute("data-wheels"), wheel);
    }
    const views = page.getByRole("button", { name: /^Camera views,/ });
    for (const view of ["Cockpit", "Engine", "Brakes", "Exterior"]) {
      await views.click();
      await button(view).click();
      assert.equal(await views.getAttribute("aria-expanded"), "false");
      assert.equal(await showroom.getAttribute("data-view"), view);
      await snap("showroom-" + view.toLowerCase());
    }
    const assets = await page.evaluate(() => performance.getEntriesByType("resource")
      .map((r) => new URL(r.name).pathname).filter((name) => name.startsWith("/b5/")));
    assert.deepEqual(assets.filter((path) => path.endsWith(".glb")), ["/b5/rebuilt.glb"]);
    assert.equal(assets.filter(path => path === "/b5/upholstery.webp").length, 1,
      "Use one upholstery texture across the drive and showroom");
    assert.ok(!assets.some((path) => /\.hdr$|asphalt\.jpg$/.test(path)));
    await button("Home").click();
    await button("Play").waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    assert.ok(await page.getByRole("radio", { name: "Casual" }).isChecked());
    assert.ok(await road.isVisible(), "Retain the same road canvas and WebGL context");
    assert.equal(await road.getAttribute("data-wheels"), "v710");
    await snap("home-return");
    await button("Play").click();
    await range.waitFor();
    assert.equal((await telemetry()).position, station);
    assert.equal(await road.getAttribute("data-wheels"), "v710");
    await snap("drive-return");
    await page.keyboard.down("w");
    await waitForSpeed(4, 15);
    await page.keyboard.up("w");
    assert.match(await page.getByLabel("Speed", { exact: true }).innerText(), /km\/h/i);
    await page.close();

    // Exercise the slider, camera and Home with real mobile touch input.
    // The pixel budget makes the internal scale fractional at this DPR.
    // A one-pixel overshoot repeats a depth row or column at screen centre.
    const phone = await open({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    });
    async function checkViewport() {
      const { viewport, buffer } = await phone.locator("canvas[data-speed]").evaluate((canvas) => {
        const gl = canvas.getContext("webgl2");
        return {
          viewport: Array.from(gl.getParameter(gl.VIEWPORT)),
          buffer: [0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight],
        };
      });
      assert.deepEqual(viewport, buffer, "Final pass must match the colour and depth buffers");
    }
    await phone.goto(base);
    const play = phone.getByRole("button", { name: "Play", exact: true });
    const slider = phone.getByRole("slider", { name: "Course position" });
    async function checkToolbarAlignment() {
      const center = async (target) => {
        const box = await target.boundingBox();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, height: box.height };
      };
      const icon = name => center(phone.getByRole("button", { name, exact: true }));
      const controlStyle = target => target.evaluate(element => {
        const style = getComputedStyle(element);
        return {
          font: style.font, letterSpacing: style.letterSpacing, textShadow: style.textShadow,
          // The ghost toggle shares Play's right edge.
          background: style.backgroundColor, border: style.borderTop, radius: style.borderTopLeftRadius,
        };
      });
      const car = await icon("Showroom");
      const settings = await icon("Settings");
      const modes = await center(phone.getByRole("radiogroup"));
      const start = await center(play);
      const group = await center(play.locator(".."));
      const playStyle = await controlStyle(play);
      const gap = modes.y - start.y - (start.height + modes.height) / 2;
      assert.ok(Math.abs(group.x - modes.x) < 1 && gap >= 0 && gap <= 5,
        "Play and the ghost toggle sit directly above the modes");
      await play.tap();
      await slider.waitFor();
      for (const pedal of ["brake", "throttle"]) {
        const button = phone.locator(`button[name="${pedal}"]`);
        assert.equal((await center(button)).height, start.height, `Play matches the ${pedal} pedal height`);
        assert.deepEqual(await controlStyle(button), playStyle, `Play matches the ${pedal} style`);
      }
      assert.deepEqual(await controlStyle(phone.getByLabel("Gear", { exact: true })), playStyle,
        "Gear and Play share the mobile control style");
      assert.deepEqual(await icon("Home"), car, "Home replaces Showroom in place");
      assert.deepEqual(await icon("Settings"), settings, "Settings stays in place through Play");
      const percent = await center(phone.locator("footer output"));
      for (const target of [settings, modes, await icon("Camera"), await center(slider), percent]) {
        assert.ok(Math.abs(target.y - car.y) < 1, "Mobile menu and driving toolbar share a centerline");
      }
    }
    await play.waitFor({ timeout: 90000 });
    assert.ok(await phone.getByRole("radio", { name: "Casual" }).isChecked());
    assert.equal(await phone.locator("main kbd:visible").count(), 0);
    await capture(phone, "phone-home");
    await checkToolbarAlignment();
    const box = await slider.boundingBox();
    assert.ok(box.x > 0 && box.x + box.width <= 390, "Slider fits narrow screens");
    await slider.tap({ position: { x: box.width * 0.65, y: box.height / 2 } });
    assert.ok(await slider.isVisible() && Number(await slider.inputValue()) > 50);
    await capture(phone, "phone-drive");
    await checkViewport();
    await checkCameras(phone, true);
    await phone.getByRole("button", { name: "Settings", exact: true }).tap();
    assert.doesNotMatch(await phone.getByRole("dialog").innerText(), /Look around|Drag outside controls/i);
    assert.ok(await phone.getByRole("slider", { name: "Volume" }).isVisible());
    await phone.getByRole("slider", { name: "Time" }).press("Home");
    await capture(phone, "phone-night");
    await phone.getByRole("button", { name: "Close settings", exact: true }).tap();
    await checkTouchControls(phone);
    assert.ok(await slider.isVisible(), "Dragging the camera must not exit the game");
    await phone.getByRole("button", { name: "Home", exact: true }).tap();
    await play.waitFor();
    assert.ok(await slider.isHidden());
    await checkModes(phone, true);
    await play.tap();
    await checkTouchControls(phone);

    await phone.setViewportSize({ width: 844, height: 390 });
    await capture(phone, "phone-landscape");
    await checkViewport();
    await checkTouchControls(phone);
    await phone.getByRole("button", { name: "Home", exact: true }).tap();
    await play.waitFor();
    await capture(phone, "phone-home-landscape");
    await checkToolbarAlignment();
    await phone.getByRole("button", { name: "Home", exact: true }).tap();
    await phone.setViewportSize({ width: 390, height: 844 });
    await play.waitFor();
    await checkToolbarSwipe(phone);
  }
  assert.deepEqual(issues, []);
} catch (error) {
  for (const issue of issues) console.error(issue);
  throw error;
} finally {
  await browser.close();
}
