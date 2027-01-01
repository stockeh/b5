import * as THREE from "three";
import { abortable, type AssetFetch } from "./loading";

export async function decodeScan(...args: Parameters<typeof readScan>) {
  const decode = await readScan(...args);
  return decode();
}

// Keep network transfer independent of the number of concurrent decoders.
export async function readScan(
  url: string, signal: AbortSignal | undefined, useBitmap: boolean, request: AssetFetch, priority: RequestPriority,
) {
  const response = await request(url, { signal, priority });
  if (!response.ok) throw new Error("Could not load " + url);
  return () => decode(response, signal, useBitmap);
}

async function decode(response: Response, signal: AbortSignal | undefined, useBitmap: boolean) {
  signal?.throwIfAborted();
  // Chrome can reject blob() on several concurrent, large preloads even
  // after a successful response. Finish reading each body before decoding.
  const bytes = new Blob([await response.arrayBuffer()], {
    type: response.headers.get("content-type") ?? "",
  });
  signal?.throwIfAborted();
  // WebGL skips UNPACK_FLIP_Y for bitmaps, so orient them during decode.
  if (useBitmap && typeof createImageBitmap === "function") {
    try {
      const image = await createImageBitmap(bytes, {
        imageOrientation: "flipY",
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      });
      if (signal?.aborted) image.close();
      signal?.throwIfAborted();
      const texture = new THREE.Texture(image);
      texture.needsUpdate = true;
      texture.onUpdate = () => {
        image.close();
        texture.onUpdate = null;
      };
      return texture;
    } catch {
      signal?.throwIfAborted();
    }
  }
  const source = URL.createObjectURL(bytes);
  try {
    const task = new THREE.TextureLoader().loadAsync(source);
    return await (signal ? abortable(task, signal) : task);
  } finally {
    URL.revokeObjectURL(source);
  }
}
