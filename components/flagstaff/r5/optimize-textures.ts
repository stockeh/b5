import * as THREE from "three";
import { decodeScan } from "../scan";
import type { World } from "../world";
import { compressedTexture, r5Encoder, type R5Kind } from "./optimize-bc7";
import { r5 } from "./optimize-switch";

// Loads round 5 PBR sets from /flagstaff/r5/<id>-<map>.webp.
//   color:  sRGB albedo
//   normal: OpenGL tangent-space normal. Read only RG; rebuild Z.
//   arm:    R ambient occlusion, G roughness, B height (0.5 on the mesh)
// Opaque maps are block-compressed where the GPU supports BC7 and BC5.

export type R5Map = R5Kind | "metal";
export type R5Set = Record<R5Kind, THREE.Texture>;
export type R5Arrays = R5Set & { layer(id: string): number };
export interface R5TextureOptions {
  anisotropy?: number; // default 4
  alpha?: boolean;     // skip compression; WebP alpha is detected anyway
}

const kinds: R5Kind[] = ["color", "normal", "arm"];
interface Store {
  tasks: Map<string, Promise<THREE.Texture>>;
  encoder?: ReturnType<typeof r5Encoder> | null;
  busy: number;
  idle?: ReturnType<typeof setTimeout>;
}
const stores = new WeakMap<World, Store>();

function store(world: World) {
  let found = stores.get(world);
  if (!found) {
    stores.set(world, found = { tasks: new Map(), busy: 0 });
    // The viewer aborts this signal when it is disposed.
    world.signal?.addEventListener("abort", () => releaseR5Textures(world), { once: true });
  }
  return found;
}

function once(world: World, key: string, options: R5TextureOptions, make: () => Promise<THREE.Texture>) {
  const { tasks } = store(world);
  const id = `${key}|${options.anisotropy ?? 4}|${!!options.alpha}`;
  let task = tasks.get(id);
  if (!task) tasks.set(id, task = make());
  return task;
}

function encoder(world: World, options: R5TextureOptions) {
  if (options.alpha || !r5.optimize || world.mobile) return null;
  const s = store(world);
  if (s.encoder === undefined) s.encoder = r5Encoder(world.renderer) ?? null;
  return s.encoder;
}

// Whether a WebP file declares an alpha channel.
export function webpHasAlpha(b: Uint8Array) {
  const tag = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (tag === "VP8X") return (b[20] & 0x10) !== 0;
  if (tag === "VP8L") return (b[24] & 0x10) !== 0;
  return false;
}

const cutouts = new WeakSet<THREE.Texture>();

async function fetchMap(world: World, id: string, map: R5Map) {
  const request = world.request ?? fetch;
  let alpha = false;
  const texture = await decodeScan(`/flagstaff/r5/${id}-${map}.webp`, world.signal, true, async (url, init) => {
    const response = await request(url, init);
    if (!response.ok) return response;
    const bytes = new Uint8Array(await response.arrayBuffer());
    alpha = webpHasAlpha(bytes);
    return new Response(bytes, { headers: { "content-type": response.headers.get("content-type") ?? "image/webp" } });
  }, "auto");
  if (alpha) cutouts.add(texture);
  return texture;
}

function finish<T extends THREE.Texture>(world: World, texture: T, map: R5Map, name: string, options: R5TextureOptions) {
  texture.name = "r5-" + name;
  texture.colorSpace = map === "color" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = options.anisotropy ?? 4;
  texture.needsUpdate = true;
  world.renderer.initTexture(texture);
  if ((texture as unknown as THREE.CompressedTexture).isCompressedTexture) {
    // The GPU holds the only copy needed from here on.
    for (const level of texture.mipmaps as unknown as { data: Uint8Array }[]) level.data = new Uint8Array(0);
    texture.source.dataReady = false;
  }
  return texture;
}

async function resized(texture: THREE.Texture, width: number, height: number) {
  if (texture.width === width && texture.height === height) return texture;
  const image = texture.image as ImageBitmap;
  const out = new THREE.Texture(await createImageBitmap(image, {
    resizeWidth: width, resizeHeight: height, resizeQuality: "high", premultiplyAlpha: "none", colorSpaceConversion: "none",
  }));
  image.close?.();
  if (cutouts.has(texture)) cutouts.add(out);
  return out;
}

async function compress(world: World, sources: THREE.Texture[], map: R5Map, array: boolean, options: R5TextureOptions) {
  // Block compression here drops alpha.
  if (sources.some(source => cutouts.has(source))) return null;
  const pack = encoder(world, options);
  if (!pack) return null;
  const images = sources.map(source => source.image as ImageBitmap);
  if (typeof ImageBitmap === "undefined" || images.some(i => !(i instanceof ImageBitmap) || i.width % 4 || i.height % 4 || Math.max(i.width, i.height) > 4096)) return null;
  const s = store(world);
  s.busy++;
  clearTimeout(s.idle);
  try {
    const kind = map === "metal" ? "arm" : map;
    const chains = await Promise.all(images.map(i => pack.encode(i, kind)));
    world.signal?.throwIfAborted();
    for (const i of images) i.close();
    return compressedTexture(chains, array, kind);
  } catch (error) {
    world.signal?.throwIfAborted();
    console.warn("r5 texture compression disabled:", error);
    s.encoder = null;
    return null;
  } finally {
    // Free the encoder's scratch target once loading settles.
    if (--s.busy === 0) s.idle = setTimeout(() => {
      pack.dispose();
      if (s.encoder === pack) s.encoder = undefined;
    }, 2000);
  }
}

async function collect(get: (map: R5Kind) => Promise<THREE.Texture>): Promise<R5Set> {
  const [color, normal, arm] = await Promise.all(kinds.map(get));
  return { color, normal, arm };
}

// One repeating 2D texture, shared per world.
export function loadR5Map(world: World, id: string, map: R5Map, options: R5TextureOptions = {}): Promise<THREE.Texture> {
  const key = `${id}-${map}`;
  return once(world, key, options, async () => {
    const source = await fetchMap(world, id, map);
    return finish(world, await compress(world, [source], map, false, options) ?? source, map, key, options);
  });
}

// One set as three 2D textures.
export function loadR5Set(world: World, id: string, options: R5TextureOptions = {}): Promise<R5Set> {
  return collect(map => loadR5Map(world, id, map, options));
}

// Several sets in three texture arrays, so they cost three samplers.
// Layer i holds ids[i]. Smaller maps are scaled up to the largest.
export async function loadR5Arrays(world: World, ids: string[], options: R5TextureOptions = {}): Promise<R5Arrays> {
  const arrays = await collect(map => {
    const key = `${ids.join("+")}-${map}`;
    return once(world, key, options, async () => {
      const loaded = await Promise.all(ids.map(id => fetchMap(world, id, map)));
      const width = Math.max(...loaded.map(t => t.width)), height = Math.max(...loaded.map(t => t.height));
      const sources = await Promise.all(loaded.map(t => resized(t, width, height)));
      const packed = await compress(world, sources, map, true, options);
      if (packed) return finish(world, packed, map, key, options);
      const array = new THREE.DataArrayTexture(null, width, height, ids.length);
      array.source.dataReady = false;
      array.generateMipmaps = true;
      finish(world, array, map, key, options);
      const area = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(width, height));
      sources.forEach((source, i) => {
        if (map === "color") source.colorSpace = THREE.SRGBColorSpace;
        source.generateMipmaps = false;
        source.minFilter = THREE.LinearFilter;
        array.mipmapsAutoUpdate = i === ids.length - 1;
        world.renderer.copyTextureToTexture(source, array, area, new THREE.Vector3(0, 0, i));
        source.dispose();
      });
      return array;
    });
  });
  return { ...arrays, layer: id => ids.indexOf(id) };
}

// Frees every texture loaded for this world.
export function releaseR5Textures(world: World) {
  const s = stores.get(world);
  if (!s) return;
  stores.delete(world);
  clearTimeout(s.idle);
  s.encoder?.dispose();
  for (const task of s.tasks.values()) task.then(texture => texture.dispose(), () => {});
}
