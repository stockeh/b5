// Three bundles this WASM helper without its declarations.
declare module "three/addons/libs/meshopt_simplifier.module.js" {
  export const MeshoptSimplifier: {
    supported: boolean;
    ready: Promise<void>;
    simplify(
      indices: Uint32Array,
      positions: Float32Array,
      stride: number,
      count: number,
      error: number,
      flags: string[],
    ): [Uint32Array, number];
    simplifyWithAttributes(
      indices: Uint32Array,
      positions: Float32Array,
      stride: number,
      attributes: Float32Array,
      attributeStride: number,
      weights: number[],
      lock: Uint8Array | null,
      count: number,
      error: number,
      flags: string[],
    ): [Uint32Array, number];
  };
}
