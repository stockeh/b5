import * as THREE from "three";
import { steeringRim } from "./steering-rim";
import { steeringHub } from "./steering-hub";

// The GLB groups the trim by finish. Split out the moving islands once,
// before the showroom and driving rig make their own copies of the car.
const trim = new Set(["B5 bump_leather", "B5 bump_stitching", "B5 wheel shroud", "B5 metal"]);
const replaced = new Set([
  "B5 chrome", "B5 plastic", "B5 bump_plastic2", "B5 horn embossing", "Embossed horn",
]);

export function fitSteeringWheel(shell: THREE.Object3D) {
  const wheel = new THREE.Group();
  wheel.name = "Steering wheel";
  wheel.position.set(-.5073, .7814, .3513);
  const point = new THREE.Vector3();
  for (const part of [...shell.children]) {
    if (!(part instanceof THREE.Mesh)) continue;
    const name = part.material.name;
    if (!trim.has(name) && !replaced.has(name)) continue;
    const { index, attributes } = part.geometry;
    const moving: number[] = [], fixed: number[] = [];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const { x, y, z } = point.fromBufferAttribute(attributes.position, a).applyMatrix4(part.matrix);
      // The shroud extends behind the back plane of the rim.
      const onWheel = name === "B5 wheel shroud" ||
        (x + .308 * (y - .777) > -.555 && x < -.42 && y > .58 && y < .97 && z > .15 && z < .55);
      (onWheel ? moving : fixed).push(a, index.getX(i + 1), index.getX(i + 2));
    }
    if (!moving.length) continue;
    if (fixed.length) part.geometry.setIndex(fixed);
    else part.removeFromParent();
    if (replaced.has(name)) continue;
    const mesh = part.clone(false);
    mesh.geometry = new THREE.BufferGeometry();
    mesh.geometry.attributes = { ...attributes };
    mesh.geometry.setIndex(moving);
    mesh.position.sub(wheel.position);
    mesh.updateMatrix();
    wheel.add(mesh);
  }
  steeringRim(wheel);
  steeringHub(wheel);
  shell.add(wheel);
  return wheel;
}

// Reflections of the two side windows and the studio strip. Evaluate in
// body space so the reflections travel across the grain as the wheel turns.
// On the road the shadowed directional light supplies the key highlight.
export function steeringLight(name: string, studio: boolean) {
  const chrome = name === "B5 steering chrome";
  if (!chrome && name !== "Embossed horn" && name !== "B5 horn embossing" &&
      name !== "B5 bump_leather" && name !== "B5 bump_stitching" && name !== "B5 wheel shroud") return "";
  return `
    vec3 n = normal*mat3(carView);
    vec3 ray = reflect(-normalize(vViewPosition)*mat3(carView),n);
    float occ = 1.;
    #ifdef USE_COLOR_ALPHA
      occ = vColor.a * smoothstep(.25,.86,vColor.r);
    #endif
    float side = smoothstep(.16,.96,abs(ray.z));
    float pane = exp(-7.*(ray.y-.35)*(ray.y-.35)) * side;
    float strength = ${studio ? "1." : ".62*(1.-.985*dusk)"};
    float gloss = 1.-roughnessFactor;
    ${chrome ? `
      // The bottom of the rim sees the dark spokes. Bright strips of
      // light reflect only on the polished roll of the chrome.
      float sky = smoothstep(-.3,.2,ray.y);
      outgoingLight *= .27+.83*sky;
      float edge = abs(ray.y-.48+.12*ray.z);
      outgoingLight += vec3(1.,.96,.91)*exp(-edge*11.)*1.8*(1.-.97*dusk);
    ` : ""}
    vec3 reflection = vec3(.105,.137,.185)*pane;
    // Sky through the rear glass lights the lower spoke and die stamp.
    float rear = max(0.,dot(ray,vec3(.994,-.105,.022)));
    reflection += vec3(.14,.15,.16)*pow(rear,25.)*${name === "B5 horn embossing" ? ".16" : "1."};
    ${studio ? `
      // Broad diffuser above the driver's left shoulder. The smoother
      // rim keeps a narrow bright line within the soft falloff.
      float key = max(0., dot(ray,vec3(.59,.72,.365)));
      float strip = max(0., dot(ray,vec3(.58,.38,-.72)));
      float fill = max(0.,dot(ray,vec3(.91,.39,.13)));
      reflection += vec3(.197,.212,.24)*pow(fill,14.)
                  + vec3(1.,.89,.74)*(.22*pow(key,8.)+1.5*pow(key,68.))
                  + vec3(1.,.95,.85)*(.20*pow(strip,10.)+1.12*pow(strip,55.));
    ` : ""}
    outgoingLight += reflection*strength*occ*gloss*gloss*${chrome ? "4." : "1."};
  `;
}
