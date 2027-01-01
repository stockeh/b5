import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DoubleSide, Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

const model = new URL("../../cars/1998b5a4/public/b5/rebuilt.glb", import.meta.url);

export async function loadCarScene(path = model) {
  const bytes = readFileSync(path);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  loader.register(() => ({ name: "skipImages", loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "",
  );
  scene.updateMatrixWorld(true);

  return scene;
}

export async function loadCarMeshes(path) {
  const scene = await loadCarScene(path);
  return function meshes(group, finish) {
    const parent = scene.getObjectByName(group);
    assert(parent, `Missing ${group}`);
    const parts = [];
    parent.traverse((part) => {
      if (part.isMesh && part.material.name === finish) {
        part.material.side = DoubleSide;
        parts.push(part);
      }
    });
    assert(parts.length, `Missing ${group} / ${finish}`);
    return parts;
  };
}
