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

export function measuredFetch(progress: SceneProgress): AssetFetch {
  return async (url, options) => {
    const response = await fetch(sceneURL(url), options);
    if (!response.ok || !response.body) return response;
    let loaded = 0;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        progress.bytes(url, loaded);
        controller.enqueue(chunk);
      },
    }));
    return new Response(body, { headers: response.headers });
  };
}
