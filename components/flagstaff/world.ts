import type { Collisions } from "./collisions";
import type { AssetFetch } from "./loading";
import * as THREE from "three";

// UTM 13N metres. x = easting - 475000, z = 4430000 - northing, y = elevation.
export interface Station {
  x: number;
  y: number;
  z: number;
  lat: number;
  lon: number;
  s: number; // chainage (m)
  dx: number; // horizontal unit tangent
  dz: number;
  grade: number; // rise / run
}

export interface Grid {
  x: number;
  z: number;
  width: number;
  height: number;
  step: number;
  scale: number;
  offset: number;
  data: Uint16Array;
}

export interface World {
  collisions: Collisions;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  mobile: boolean;
  // Late landscape requests share the drive's cancellation and retry policy.
  // Offline survey tools and standalone captures use ordinary fetch.
  request?: AssetFetch;
  signal?: AbortSignal;
  route: Station[];
  length: number;
  sample(s: number): Station;
  grids: Grid[];
  height(x: number, z: number): number; // bilinear, unmodified terrain
  nearest(x: number, z: number): { s: number; y: number; distance: number; lateral: number } | null; // within 25 m, right is positive
  photo(name: "near" | "west" | "regional" | "bough"): THREE.Texture;
  texture(
    name:
      "asphalt" | "rock" | "ground" | "gravel" | "bark" | "straw" | "rust" | "timber" | "litter",
    map: "color" | "normal" | "arm",
  ): THREE.Texture;
  terrainScans: THREE.DataArrayTexture;
  windTime: { value: number }; // Elapsed visible animation time in seconds
  wetness: { value: number };
  sky: import("./astronomy").Sky;
  sunDirection: THREE.Vector3; // active shadow caster (sun or moon)
  shadowPhase: THREE.Vector2; // sub-grid translation as the sky rotates, in texels
}

export interface RearView {
  views: readonly { camera: THREE.Camera; frustum: THREE.Frustum }[];
  intersectsSphere(sphere: THREE.Sphere): boolean;
}

export interface Layer {
  // The camera is already positioned. A cut begins a new view with
  // no continuous motion from the preceding one.
  update?(s: number, rear?: RearView, cut?: boolean): void;
  dispose?(): void; // only custom resources; scene meshes, materials, textures disposed centrally
}
