import type { AssetFetch } from "./loading";

// Older WebKit builds can render WebGL 2 without native gzip streams.
// Only load the JS decoder there, leaving current browsers on native inflate.
export async function unpackSurvey(response: Response, signal?: AbortSignal) {
  if (typeof DecompressionStream === "function") {
    return response.body!.pipeThrough(new DecompressionStream("gzip"));
  }
  const [bytes, { gunzipSync }] = await Promise.all([
    response.arrayBuffer(), import("three/addons/libs/fflate.module.js"),
  ]);
  signal?.throwIfAborted();
  return new Response(gunzipSync(new Uint8Array(bytes))).body!;
}

// Mirror scripts/flagstaff/elevation_codec.py. Undo the two first differences
// using a per-row running sum, then the previous row of reconstructed heights.
export async function readElevation(
  url: string,
  width: number,
  height: number,
  signal?: AbortSignal,
  request: AssetFetch = fetch,
): Promise<Uint16Array> {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0)
    throw new Error(`Invalid elevation dimensions in ${url}`);
  const response = await request(url, { signal });
  if (!response.ok || !response.body) throw new Error(`Could not load ${url} (${response.status})`);
  const stream = await unpackSurvey(response, signal);
  const count = width * height;
  // Store the first byte plane in the destination itself. As high bytes
  // arrive, reconstruct heights in place. Nine parallel grids otherwise
  // need a second full set of uncompressed buffers (~39 MiB in total).
  const data = new Uint16Array(count);
  let offset = 0, carry = 0, rowEnd = width;
  await stream.pipeTo(new WritableStream<Uint8Array>({
    write(chunk) {
      if (offset + chunk.length > count * 2) throw new Error(`Excess elevation data in ${url}`);
      const low = Math.min(chunk.length, Math.max(0, count - offset));
      if (low) data.set(chunk.subarray(0, low), offset);
      // Decode a row at a time so only chunk boundaries need to save
      // the running sum. A chunk can start or finish partway down a row.
      let sum = carry;
      let i = offset + low - count;
      for (let k = low; k < chunk.length;) {
        if (i === rowEnd) {
          rowEnd += width;
          sum = 0;
        }
        const stop = Math.min(rowEnd, i + chunk.length - k);
        for (; i < stop; i++, k++) {
          const code = data[i] | (chunk[k] << 8);
          sum += (code >> 1) ^ -(code & 1);
          data[i] = sum + (i >= width ? data[i - width] : 0);
        }
      }
      carry = sum;
      offset += chunk.length;
    },
  }), { signal });
  if (offset !== count * 2) throw new Error(`Incomplete elevation data in ${url}`);
  return data;
}
