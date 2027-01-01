// Run without a browser. Exercise the real scene request and idle timers.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { source } from "./test-source.mjs";

const { measuredFetch, watchStartup, AssetError } = await source("loading");
const { gpuIdle } = await source("smooth-warmup");
const { nextPaint } = await source("smooth-loading");
const meter = { bytes() {}, stage() {}, stop() {} };
const request = measuredFetch(meter, 30);
let calls = 0, cancelled = false;
globalThis.fetch = async (_, { cache }) => {
  if (++calls === 1) return new Response(new ReadableStream({
    start(stream) { stream.enqueue(new Uint8Array([4, 5])); },
    cancel() { cancelled = true; },
  }));
  assert.equal(cache, "reload");
  return new Response(new Uint8Array([1, 2, 3]));
};
const response = await request("/broken-body", {});
assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3]));
assert(cancelled, "Drop the incomplete response on an idle timeout");
assert.equal(calls, 2);

calls = 0;
globalThis.fetch = () => { calls++; return new Promise(() => {}); };
await assert.rejects(request("/no-headers", {}), AssetError);
assert.equal(calls, 2, "Bound retries even when fetch ignores cancellation");
const parent = new AbortController();
const pending = request("/cancelled", { signal: parent.signal });
parent.abort();
await assert.rejects(pending, { name: "AbortError" });
assert.equal(calls, 3, "A disposed scene never retries");

globalThis.document = Object.assign(new EventTarget(), { hidden: true });
const boot = new AbortController();
const watcher = watchStartup(meter, boot, 20);
await delay(30);
assert(!boot.signal.aborted, "Background time is not a startup failure");
document.hidden = false;
document.dispatchEvent(new Event("visibilitychange"));
await delay(30);
assert.equal(boot.signal.reason.name, "TimeoutError");
watcher.stop();

const ready = new AbortController();
const stopped = watchStartup(meter, ready, 20);
stopped.stop();
globalThis.requestAnimationFrame = () => 0;
await nextPaint();
assert(!ready.signal.aborted, "No late timeout after startup");
let released = false;
await gpuIdle({
  fenceSync: () => ({}), flush() {}, getSyncParameter: () => 0,
  SIGNALED: 1, isContextLost: () => false, deleteSync() { released = true; },
}, 5);
assert(released, "An unsignaled GPU fence must not block the page");
console.log("Startup cancellation, idle timers and stalled GPU checks passed");
