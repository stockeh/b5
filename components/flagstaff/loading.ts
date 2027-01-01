// Progress uses the response body after HTTP content decoding, matching the
// bytes on disk even when a CDN compresses the car or terrain in transit.
export type AssetFetch = (url: string, options: RequestInit) => Promise<Response>;

export interface SceneProgress {
  mobile: boolean;
  bytes(url: string, loaded?: number): void;
  omit(url: string): void;
  stage(label: string): void;
  stop(): void;
  // Work-based meter (app/smooth-meter.js). Absent with `?smooth=0`.
  plan?(tasks: [id: string, cost: number, title: string, note: string][]): void;
  step?(id: string): void;
  work?(id: string, part: number, note?: string): void;
  done?(id: string): void;
  finish?(): void;
}

// The server hints and the browser fetch must have identical URLs, even
// when the meter has already seen the preload. Standalone graphics tests
// use the original paths without a Next.js environment or a progress UI.
let revisions: Record<string, string> | undefined;
export function sceneURL(path: string) {
  revisions ??= JSON.parse(process.env.NEXT_PUBLIC_SCENE_REVISIONS || "{}") as Record<string, string>;
  return revisions[path] ? path + "?v=" + revisions[path] : path;
}

export class AssetError extends Error {}
export class GraphicsError extends Error {}

// Stop waiting even when the underlying API has no cancellation primitive
// (e.g. Three's shader polling). Its eventual rejection is still observed.
export function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

// iOS can suspend both downloads and frame delivery while the tab is
// hidden. Only count idle time while the scene can make progress.
function idleTimer(controller: AbortController, idleMs: number, message: string) {
  const page = typeof document === "undefined" ? null : document;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  function reset() {
    if (stopped) return;
    clearTimeout(timer);
    if (!page?.hidden) timer = setTimeout(() => {
      controller.abort(new DOMException(message, "TimeoutError"));
    }, idleMs);
  }
  page?.addEventListener("visibilitychange", reset);
  reset();
  return {
    reset,
    stop() {
      stopped = true;
      clearTimeout(timer);
      page?.removeEventListener("visibilitychange", reset);
    },
  };
}

// A slow connection is fine as long as bytes keep arriving. Keep compressed
// chunks until EOF so a broken body can be retried without splicing two
// responses together or feeding partial data into a decompressor.
async function download(url: string, options: RequestInit, progress: SceneProgress, idleMs: number) {
  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal?.reason);
  options.signal?.throwIfAborted();
  options.signal?.addEventListener("abort", cancel, { once: true });
  const idle = idleTimer(controller, idleMs, url);
  try {
    const { signal } = controller;
    const response = await abortable(fetch(sceneURL(url), { ...options, signal }), signal);
    if (!response.ok || !response.body) {
      controller.abort();
      return response;
    }
    const reader = response.body.getReader();
    // A stalled preload may leave the reader open even after fetch aborted.
    signal.addEventListener("abort", () => { void reader.cancel().catch(() => {}); }, { once: true });
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      idle.reset();
      chunks.push(value);
      loaded += value.byteLength;
      progress.bytes(url, loaded);
    }
    signal.throwIfAborted();
    return new Response(new ReadableStream({
      start(stream) {
        for (const chunk of chunks) stream.enqueue(chunk);
        stream.close();
      },
    }), { headers: response.headers });
  } finally {
    idle.stop();
    options.signal?.removeEventListener("abort", cancel);
  }
}

export function measuredFetch(progress: SceneProgress, idleMs = 25_000): AssetFetch {
  return async (url, options) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await download(url, options, progress, idleMs);
        if (response.ok && response.body) return response;
        if (attempt || (response.status < 500 && response.status !== 408))
          throw new AssetError(`Could not load ${url} (${response.status})`);
      } catch (error) {
        options.signal?.throwIfAborted();
        if (error instanceof AssetError) throw error;
        if (attempt) throw new AssetError("Could not load " + url, { cause: error });
      }
      // Bypass a failed speculative preload on the second request.
      options = { ...options, cache: "reload" };
    }
  };
}

// Decode and shader APIs can stall independently of the network. Measure
// inactivity in the foreground, never total elapsed time on a slow link.
export function watchStartup(meter: SceneProgress, controller: AbortController, idleMs = 60_000): SceneProgress {
  const idle = idleTimer(controller, idleMs, "Drive startup stalled");
  return {
    ...meter,
    bytes(path, count) { idle.reset(); meter.bytes(path, count); },
    stage(label) { idle.reset(); meter.stage(label); },
    step(id) { idle.reset(); meter.step?.(id); },
    work(id, part, note) { idle.reset(); meter.work?.(id, part, note); },
    done(id) { idle.reset(); meter.done?.(id); },
    stop() {
      idle.stop();
      meter.stop();
    },
  };
}
