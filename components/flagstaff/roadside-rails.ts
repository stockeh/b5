import * as THREE from "three";
import { chamferBox, hash } from "./roadside-finish";

/** Domed fastener head: 16 triangles in place of a 64-triangle sphere. */
export function boltHead() {
  const g = new THREE.SphereGeometry(1, 8, 2).rotateX(Math.PI / 2);
  g.deleteAttribute("uv");
  return g;
}

/** Sawn post with eased arrises. The buried foot needs no cap. */
export function postBlock() {
  // Instance scale is about .157 × 1.31 × .207, so widen the side bevels.
  return chamferBox(1, 1, 1, [.07, .008, .055], false);
}

export function bracketBlock() {
  return chamferBox(1, 1, 1, .06).deleteAttribute("uv");
}

/** Rough-dressed sandstone block with chipped arrises. */
export function ashlarBlock() {
  const g = chamferBox(1, 1, 1, [.05, .12, .06]);
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = hash(Math.sign(x), Math.sign(y), Math.sign(z));
    const chip = k > .55 ? (k - .55) * .14 : 0;
    p.setXYZ(i, x * (1 - chip * .5), y * (1 - chip), z * (1 - chip * .6) + .02 * Math.sin(x * 5 + y * 3));
  }
  return g;
}
