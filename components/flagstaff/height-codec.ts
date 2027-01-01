import type { AssetFetch } from "./loading";

// Mirror scripts/flagstaff/elevation_codec.py. Undo the two first differences
// using a per-row running sum, then the previous row of reconstructed heights.
export async function readElevation(
  url: string,
  width: number,
  height: number,
  signal?: AbortSignal,
  request: AssetFetch = fetch,
): Promise<Uint16Array> {
  const response = await request(url, { signal });
  if (!response.ok || !response.body) throw new Error(`Could not load ${url} (${response.status})`);
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const count = width * height;
  if (bytes.length !== count * 2) throw new Error(`Invalid elevation data in ${url}`);

  const data = new Uint16Array(count);
  for (let row = 0; row < count; row += width) {
    let sum = 0;
    for (let i = row; i < row + width; i++) {
      const code = bytes[i] | (bytes[count + i] << 8);
      sum += (code >> 1) ^ -(code & 1);
      data[i] = sum + (row ? data[i - width] : 0);
    }
  }
  return data;
}
