import * as THREE from "three";

// Millimetre outlines of the raised deck scripts. Shade only the A4
// paint under them, including the small openings inside the 8 and 4.
export const scriptShadows = `
  #ifdef USE_COLOR_ALPHA
  if(pos.x>2.09 && pos.y>.65 && pos.y<.94){
    vec2 p=vec2(-pos.z,pos.y)*1000.;
    float d=100.;
    if(p.x>338. && p.x<463. && p.y<730.){
      vec2 plaque=abs(p-vec2(402.,677.))-vec2(40.,6.);
      d=max(plaque.x,plaque.y);
      vec2 eight=abs(p-vec2(392.,701.));
      float loop=length(max(vec2(eight.x-10.,abs(eight.y-6.)-1.),0.));
      d=min(d,abs(loop-4.5)-2.7);
      vec2 stem=abs(p-vec2(362.,701.))-vec2(3.,12.);
      vec2 hook=abs(p-vec2(357.,710.))-vec2(4.,2.);
      vec2 post=abs(p-vec2(436.,700.))-vec2(5.6,10.);
      vec2 top=abs(p-vec2(434.,711.))-vec2(16.7,2.);
      d=min(d,min(max(top.x,top.y),max(post.x,post.y)));
      d=min(d,min(max(stem.x,stem.y),max(hook.x,hook.y)));
      d=min(d,length(p-vec2(371.,690.))-2.);
    } else if(p.x< -344. && p.x> -485. && p.y<740.){
      float a=abs(p.x+439.);
      float leg=abs(.826*a+.565*(p.y-716.))-3.;
      d=max(leg,abs(p.y-701.)-19.);
      d=min(d,max(a-18.,abs(p.y-692.)-2.5));
      vec2 four=p-vec2(-382.,682.);
      float crossbar=max(abs(four.x)-21.,abs(four.y-7.)-2.4);
      float diagonal=max(abs(four.x+2.)-18.,abs(four.y-.40*four.x-16.)-2.4);
      float upright=max(abs(four.x-15.)-3.,abs(four.y-12.)-12.);
      d=min(d,min(min(crossbar,diagonal),upright));
    } else if(abs(p.x)<100. && p.y>838.){
      vec2 circle=vec2(abs(abs(p.x)-40.)-20.,p.y-885.);
      d=abs(length(circle)-26.7)-2.1;
    }
    outgoingLight*=.56+.28*smoothstep(-1.,2.8,d)+.16*smoothstep(.0,6.,d);
  }
  #endif
`;

// The wide, low B5 script has a straight right stem on q and a, open
// stems on the two t's, and a rounded rectangular counter in the o.
// Make one die in hundredths of the word width for all three plaques.
function script() {
  const shapes: THREE.Shape[] = [];
  for (const x of [0, 34, 85]) {
    const end = x + 15;
    const shape = new THREE.Shape();
    shape.moveTo(x + 4, -4);
    shape.quadraticCurveTo(x, -4, x, 0);
    shape.quadraticCurveTo(x, 4, x + 4, 4);
    if (x === 85) {
      shape.lineTo(end - 4, 4);
      shape.quadraticCurveTo(end, 4, end, 0);
      shape.quadraticCurveTo(end, -4, end - 4, -4);
    } else {
      shape.lineTo(end, 4);
      shape.lineTo(end, x === 0 ? -7 : -4);
      if (x === 0) {
        shape.lineTo(end - 1.9, -7);
        shape.lineTo(end - 1.9, -4);
      }
    }
    shape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(x + 4, -2.35);
    if (x === 85) {
      hole.lineTo(end - 4, -2.35);
      hole.quadraticCurveTo(end - 2, -2.35, end - 2, 0);
      hole.quadraticCurveTo(end - 2, 2.35, end - 4, 2.35);
    } else {
      hole.lineTo(end - 1.9, -2.35);
      hole.lineTo(end - 1.9, 2.35);
    }
    hole.lineTo(x + 4, 2.35);
    hole.quadraticCurveTo(x + 2, 2.35, x + 2, 0);
    hole.quadraticCurveTo(x + 2, -2.35, x + 4, -2.35);
    shape.holes.push(hole);
    shapes.push(shape);
  }
  const u = new THREE.Shape();
  u.moveTo(17.6, 4);
  u.lineTo(17.6, -.4);
  u.quadraticCurveTo(17.6, -4, 21.6, -4);
  u.lineTo(31.5, -4);
  u.lineTo(31.5, 4);
  u.lineTo(29.5, 4);
  u.lineTo(29.5, -2.35);
  u.lineTo(21.6, -2.35);
  u.quadraticCurveTo(19.6, -2.35, 19.6, -.4);
  u.lineTo(19.6, 4);
  u.closePath();
  shapes.push(u);
  for (const x of [51.6, 63.6]) {
    const t = new THREE.Shape();
    t.moveTo(x, 6.8);
    t.lineTo(x, -.4);
    t.quadraticCurveTo(x, -4, x + 4, -4);
    t.lineTo(x + 9.5, -4);
    t.lineTo(x + 9.5, -2.35);
    t.lineTo(x + 4, -2.35);
    t.quadraticCurveTo(x + 2, -2.35, x + 2, -.4);
    t.lineTo(x + 2, 2.35);
    t.lineTo(x + 9.5, 2.35);
    t.lineTo(x + 9.5, 4);
    t.lineTo(x + 2, 4);
    t.lineTo(x + 2, 6.8);
    t.closePath();
    shapes.push(t);
  }
  const r = new THREE.Shape();
  r.moveTo(75.5, -4);
  r.lineTo(75.5, .4);
  r.quadraticCurveTo(75.5, 4, 79.5, 4);
  r.lineTo(84, 4);
  r.lineTo(84, 2.35);
  r.lineTo(79.5, 2.35);
  r.quadraticCurveTo(77.5, 2.35, 77.5, .4);
  r.lineTo(77.5, -4);
  r.closePath();
  shapes.push(r);
  const die = new THREE.ExtrudeGeometry(shapes, {
    curveSegments: 5, depth: .78, bevelSize: .22, bevelThickness: .22, bevelSegments: 1,
  });
  die.translate(-50, 0, 0);
  die.deleteAttribute("uv");
  die.clearGroups();
  // Match the normalized GLB attributes so both stamps batch with their trim.
  const { position, normal } = die.attributes;
  const normals = new THREE.Int16BufferAttribute(new Int16Array(normal.count * 3), 3, true);
  const color = new THREE.Uint8BufferAttribute(new Uint8Array(position.count * 4).fill(255), 4, true);
  for (let i = 0; i < normal.count; i++) {
    // A shallow convex face picks up a band of light along the top
    // strokes while the lower returns reflect the silver backing.
    const slope = normal.getZ(i) > .999 ? .03 * position.getY(i) : 0;
    normals.setXYZ(i, normal.getX(i), normal.getY(i) + slope, normal.getZ(i));
  }
  die.setAttribute("normal", normals);
  die.setAttribute("color", color);
  die.setIndex(new THREE.Uint16BufferAttribute(Uint16Array.from({ length: position.count }, (_, i) => i), 1));
  return die;
}

function mesh(part: THREE.Object3D): part is THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const m = part as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  return m.isMesh && m.material.isMeshStandardMaterial;
}

// The export has a dead flat cap on every character. Roll its normals
// partway to the first row of the 1.35 mm bevel to crown each stroke.
function crown(geometry: THREE.BufferGeometry) {
  const { position: p, normal: n } = geometry.attributes;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    if (n.getY(i) < .999) continue;
    let nearest = .001 ** 2;
    v.set(0, 1, 0);
    for (let j = 0; j < p.count; j++) {
      if (n.getY(j) < .90 || n.getY(j) > .995) continue;
      const d = (p.getX(i)-p.getX(j)) ** 2 + (p.getZ(i)-p.getZ(j)) ** 2;
      if (d >= nearest) continue;
      nearest = d;
      v.set(n.getX(j) * .42, 1, n.getZ(j) * .42).normalize();
    }
    n.setXYZ(i, v.x, v.y, v.z);
  }
}

// The A4's 1.8T badge has a much thinner rolled crossbar than the donor.
// These are the outlines of the flat faces in mm, before the bevel.
function casting(shape: THREE.Shape, radius: number, top = 4.25, depth = 6.2) {
  const extruded = new THREE.ExtrudeGeometry(shape, {
    curveSegments: 9, depth, bevelSegments: 4, bevelThickness: radius, bevelSize: radius,
  });
  // Weld adjacent bevel facets and average their normals, retaining a
  // shallow crown on the face. Use the same attribute layout as the GLB.
  const { position, normal } = extruded.attributes;
  const vertices: number[] = [], normals: THREE.Vector3[] = [], index: number[] = [];
  const ids = new Map<number, number>();
  const v = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    const key = Math.round(x*1000)*1e10 + Math.round(y*1000)*1e5 + Math.round(z*1000);
    let id = ids.get(key);
    if (id === undefined) {
      id = normals.length;
      ids.set(key, id);
      vertices.push(.001*x, .001*(z+top-depth-radius), -.001*y);
      normals.push(new THREE.Vector3());
    }
    v.set(normal.getX(i), normal.getZ(i), -normal.getY(i));
    normals[id].add(v);
    index.push(id);
  }
  const g = new THREE.BufferGeometry();
  const n = new THREE.Int16BufferAttribute(new Int16Array(normals.length*3), 3, true);
  normals.forEach((v,i) => {
    v.normalize();
    if (vertices[3*i+1] > .001*(top-.01)) {
      // A cap vertex can meet several triangles on the same flat plane.
      // Keep reflection width independent of that triangulation.
      const roll = .072 / Math.max(.001, Math.hypot(v.x,v.z));
      v.set(v.x*roll, 1, v.z*roll).normalize();
    }
    n.setXYZ(i,v.x,v.y,v.z);
  });
  g.setIndex(index);
  g.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  g.setAttribute("normal", n);
  g.setAttribute("color", new THREE.Uint8BufferAttribute(new Uint8Array(normals.length*4).fill(255), 4, true));
  return g;
}

function roundedEight() {
  const eight = new THREE.Shape();
  eight.moveTo(-10, .1);
  eight.lineTo(10, .1);
  eight.bezierCurveTo(16.6, .1, 17.6, 8.8, 13, 11);
  eight.bezierCurveTo(17.3, 13.5, 16.4, 22, 10, 22);
  eight.lineTo(-10, 22);
  eight.bezierCurveTo(-16.4, 22, -17.3, 13.5, -13, 11);
  eight.bezierCurveTo(-17.6, 8.8, -16.6, .1, -10, .1);
  for (const h of [5.5, 16.55]) {
    const hole = new THREE.Path();
    hole.moveTo(-10, h-4.15);
    hole.lineTo(10, h-4.15);
    hole.bezierCurveTo(15.5,h-4.15,15.5,h+4.15,10,h+4.15);
    hole.lineTo(-10,h+4.15);
    hole.bezierCurveTo(-15.5,h+4.15,-15.5,h-4.15,-10,h-4.15);
    eight.holes.push(hole);
  }
  return casting(eight, .98);
}

export function fitBadges(shell: THREE.Object3D, tail: THREE.Object3D, bonnet: THREE.Object3D) {
  const insert = tail.children.find(p => mesh(p) && p.material.name === "Turbo insert");
  const bar = bonnet.children.find(p => mesh(p) && p.material.name === "B5 plaque alloy");
  if (!insert || !mesh(insert) || !bar || !mesh(bar)) return;
  const front = bar.children.find(p => mesh(p) && p.material.name === "B5 plaque enamel");
  if (!front || !mesh(front)) return;
  const die = script();
  // The grille bar rotates with the bonnet, so keep the letters local.
  front.geometry = die;
  front.rotation.set(0, -Math.PI / 2, 0);
  front.position.set(-.00587, -.008295, 0);
  front.scale.set(.000576, .00056, .00061);
  front.material.color.setHex(0x141619);
  front.material.metalness = .64;
  front.material.roughness = .32;
  const lettering = tail.children.filter(mesh).filter(p => p.material.name === "Chrome.001");
  for (const part of lettering) {
    // Local +X runs to the viewer's right, +Y out of the trunk, -Z up.
    if (Math.abs(part.position.z + .433) < .001) {
      const outline = (points: number[][]) => new THREE.Shape(points.map(([x,y]) => new THREE.Vector2(x,y)));
      // Polished left stem and tapered red enamel set inside the right rim.
      part.geometry = casting(outline([[-14.5,22], [17.5,22], [17.5,20.1], [9,20.1],
        [6.2,.1], [-3.6,.1], [-3.6,20.1], [-14.5,20.1]]), .93);
      insert.geometry = casting(outline([[1.45,18.8],[8.0,18.8],[5.55,1.05],[1.45,1.05]]), .24, 4.56, .36);
      insert.position.copy(part.position);
      insert.quaternion.copy(part.quaternion);
      insert.material.color.setHex(0xc81c30);
      insert.material.roughness = .18;
      continue;
    }
    if (Math.abs(part.position.z + .392) < .001) {
      part.geometry = roundedEight();
      continue;
    }
    if (Math.abs(part.position.z + .402) > .001) {
      if (Math.abs(part.position.z) > .35) crown(part.geometry);
      continue;
    }
    const panel = tail.children.find(p => mesh(p) && p.material.name === "Emblem backing" && p.position.z < -.36);
    if (!panel || !mesh(panel)) continue;
    // Use the very same chrome as the rings and numerals at all three
    // mounts. The black faces have their own brushed finish.
    bar.material = panel.material = part.material;
    const across = new THREE.Vector3(0, 0, -1).applyQuaternion(panel.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(panel.quaternion);
    const out = new THREE.Vector3(1, 0, 0).applyQuaternion(panel.quaternion);
    part.geometry = die;
    part.material = front.material;
    part.position.copy(panel.position).addScaledVector(out, .00303);
    part.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, out));
    part.scale.set(.00058, .00053, .00064);
    // The dash insert tilts upwards and sweeps towards the passenger door.
    out.set(.9385, .3407, .0568).normalize();
    across.set(.0606, .002, -.9982).normalize();
    up.crossVectors(out, across).normalize();
    across.crossVectors(up, out);
    const dash = new THREE.Mesh(die, front.material);
    dash.scale.set(.000475, .000455, .00051);
    dash.position.set(-.69339, .7479, -.22564);
    dash.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, out));
    const mount = new THREE.Mesh(panel.geometry, bar.material);
    mount.scale.set(.55, .92, .79);
    mount.position.copy(dash.position).addScaledVector(out, -.00168);
    mount.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(out, up, across.negate()));
    shell.add(mount, dash);
  }
}
