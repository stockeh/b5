// The ground cover and its contact shadows must be independent of scrub history.
import assert from "node:assert/strict";
import { source } from "./test-source.mjs";
import { createRequire } from "node:module";

const { end, percentage } = await source("course");
const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu"] });
const url = process.env.FLAGSTAFF_URL || "http://127.0.0.1:3000/";
const errors = [];
try {
  for (const isMobile of [false, true]) {
    const viewport = isMobile ? { width: 390, height: 844 } : { width: 1440, height: 850 };
    const page = await browser.newPage({ viewport, isMobile, hasTouch: isMobile });
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(url);
    await page.waitForSelector("main[data-ready=true]", { timeout: 60000 });
    await page.getByRole("button", { name: "Play", exact: true }).click();
    // Freeze both the input clock and the display timestamps. The slider
    // still redraws on the next frame even with zero elapsed drive time.
    await page.evaluate(() => {
      const time = performance.now();
      const frame = window.requestAnimationFrame.bind(window);
      performance.now = () => time;
      window.requestAnimationFrame = callback => frame(() => callback(time));
    });
    await page.addStyleTag({
      content: "main > :not(canvas),nextjs-portal{display:none!important}",
    });
    const slider = page.locator("input[type=range]");
    await slider.evaluate(el => el.step = "any");
    async function seek(s) {
      await slider.evaluate((el, n) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, n);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, percentage(s));
      await page.waitForFunction(n =>
        Math.abs(Number(document.querySelector("main canvas").dataset.position) - n) < 0.01,
        s,
      );
      await page.evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ));
    }
    // Flush the old tile set, then take a small step through the final tile.
    async function approach(stop, sign) {
      await seek(Math.min(end, stop + sign * 43));
      await seek(stop + sign * 1.4);
      await seek(stop);
      return page.screenshot();
    }
    // The open bend at 11825 m shows all three grass scales at once,
    // from the roadside stems to the sunlit ridge beyond Walker Ranch.
    const stops = [170, 402, 593, 1115, 2300, 4550, 4810, 5000, 7300, 8170, 11150, 11825, 11946];
    const size = `${viewport.width} × ${viewport.height}`;
    let matches = 0;
    for (const stop of stops) {
      const forward = await approach(stop, -1);
      const reverse = await approach(stop, 1);
      if (forward.equals(reverse)) matches++;
      else errors.push(`Frame changed at ${stop} m, viewport ${size}`);
    }
    await page.close();
    console.log(`${matches}/${stops.length} stops matched from both directions at ${size}`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
