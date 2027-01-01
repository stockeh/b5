import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Layer, World } from "./world";
import { roadsideRealism, hash } from "./roadside-finish";
import { dress, pane, houseFinish, glazingFinish, poleFinish, fieldstone, type Opening } from "./roadside-houses";

// Approximate roof outlines and elevations measured in the DRCOG 2020 3DEP
// returns (USGS CO_DRCOG_1_2020) over the Gregory Canyon approach. The ground
// samples are independent of the roof returns. Openings, finishes and the
// utility spans are visual estimates from the first minute of the drive.
type XYZ = [number, number, number];

// Rectangles around the larger exterior walls, in map coordinates. Keep
// secondary wings separate so that open courtyards still receive skylight.
const outliers = [
  [165,1765.35,1998,-12,18,13], [204,1761.5,2059,40,18,15], [198,1748,1968,3,15,23],
];
export const foundations = [
  [149,2106,13,9.25,37.3], [152.84,2092.05,13,25,7.6],
  [240.99,2130.59,31,11.6,23.2], [234.60,2123.26,31,9.35,7.2],
  [223.82,2075.38,-36,15,10], [230.88,2080.76,-36,7.8,8.4],
  [169,2114,25,4.8,5.6],
  ...outliers.map(([x,,z,a,w,d]) => [x,z,a,w,d]),
].map(([x,z,a,w,d]) => ({
  x,z, c: Math.cos(a*Math.PI/180), s: Math.sin(a*Math.PI/180), w: w/2, d: d/2,
}));

class Batch {
  private pieces: THREE.BufferGeometry[] = [];
  dressed = false;
  constructor(dressed = false) { this.dressed = dressed; }

  add(piece: THREE.BufferGeometry, color: number) {
    if (this.dressed && !piece.getAttribute("rsFinish")) piece = dress(piece, color, null);
    const size = piece.getAttribute("position").count;
    const rgb = new THREE.Color(color);
    const colors = new Float32Array(size * 3);
    for (let i = 0; i < size; i++) rgb.toArray(colors, 3 * i);
    piece.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this.pieces.push(piece);
  }

  bake(group: THREE.Group, material: THREE.MeshStandardMaterial) {
    const geometry = mergeGeometries(this.pieces);
    for (const g of this.pieces) g.dispose();
    this.pieces.length = 0;
    const object = new THREE.Mesh(geometry, material);
    object.castShadow = object.receiveShadow = true;
    group.add(object);
    return object;
  }
}

function neighborhood(world: World, walls: Batch, windows: Batch) {
  const real = walls.dressed;
  const plaster = 0xe0dcd0, charcoal = 0x343434, cedar = 0x714f3e;
  function site(x: number, y: number, z: number, angle: number) {
    const rotation = -THREE.MathUtils.degToRad(angle);
    const frame = { x, y, z, rotation };
    let opening: Opening | undefined;
    function place(piece: THREE.BufferGeometry, color: number, target = walls) {
      if (real && target === walls) piece = dress(piece, color, frame, piece.userData.size);
      target.add(piece.rotateY(rotation).translate(x, y, z), color);
    }
    function beam(center: XYZ, size: XYZ, color: number, slope = 0, target = walls) {
      if (real && target === windows) {
        place(pane(center, size, opening), color, target);
        // The bare side lights on the east house gain a frame and sill.
        if (size[0] < size[2] && center[0] < 0) {
          const [u, h, v] = center, [, tall, wide] = size;
          for (const k of [-1, 0, 1]) beam([u - .03, h, v + k * wide / 2], [.1, tall + .1, k ? .09 : .06], 0x28231e);
          beam([u - .03, h + tall / 2, v], [.1, .09, wide + .09], 0x28231e);
          beam([u - .07, h - tall / 2 - .03, v], [.2, .07, wide + .2], 0x807664);
        }
        return;
      }
      const piece = new THREE.BoxGeometry(...size).rotateZ(slope).translate(...center);
      if (real) piece.userData = { size, centre: [center, slope] };
      place(piece, color, target);
    }

    // South-facing glazing, shadow reveals, metal frames and mullions.
    function glazing(u: number, v: number, w: number, panes: number, h = 2.45) {
      const center = h / 2 + .46;
      beam([u, center, v], [w + .19, h + .2, .09], 0x292726);
      // Glazing sits back from the drip cap and the outer sash.
      const tints = [0x39474b,0x465352,0x384349,0x4a5354,0x374149];
      opening = { u, w, floor: .05, top: h + .46, seed: hash(u, v, x) };
      for (let i = 0; i < panes; i++) {
        const x = u + w*((i+.5)/panes-.5);
        beam([x,center,v+.054], [w/panes-.04,h,.023],tints[i%5],0,windows);
      }
      opening = undefined;
      beam([u,h+.53,v+.21],[w+.29,.034,.47],0x524c42);
      beam([u,h+.08,v+.094],[w,.057,.075],0x342f29);
      for (const j of [-1,1]) {
        beam([u+j*(w+.23)/2,center,v+.088],[.10,h+.32,.24],0x66564a);
      }
      beam([u, .33, v], [w + .26, .09, .33], 0x807664);
      beam([u, h + .44, v + .102], [w + .24, .13, .25], 0x3a332e);
      for (let j = 0; j <= panes; j++) {
        beam([u + (j / panes - .5) * w, center, v + .07], [.092, h, .103], 0x28231e);
      }
    }
    return { beam, glazing, place };
  }

  // Plaster and cedar house on the west slope. The long flat roof returns
  // cluster at 1774.4 m. The lower wing and reed-coloured plinth meet the cut.
  const west = site(149, 1770.15, 2106, 13);
  west.beam([0, -1.58, 0], [9.25, 4.1, 37.3], 0x9f8d73);
  west.beam([0, 2.2, 0], [9.05, 3.6, 37.3], 0xd6c7ad);
  west.beam([0, 3.88, 0], [10.7, .64, 38.75], 0x543930);
  west.beam([0, 4.24, 0], [10.75, .1, 38.9], 0x392b26);
  west.beam([1, 4.62, -3.8], [.88, 1.38, .82], 0x918571);
  west.beam([.6, .36, -14.45], [25, 6, 7.6], 0xbfae98);
  west.beam([.6, 3.31, -14.45], [26.1, .46, 8.4], 0x614439);
  west.glazing(0, 18.65, 6.8, 5);
  west.glazing(9, -10.65, 5.9, 4, 2.15);
  // The low horizontal roof is just visible across the drainage at the
  // start. Deep cedar jambs and the recessed plinth catch the eave shade.
  west.beam([4.56,3.43,0],[.14,.38,37.5],0x765f4f);
  west.beam([4.66,.52,0],[.39,.21,37.5],0x705944);
  for (const [v,w,n,c] of [
    [-7.2,5.2,3,0x4b575c],[-1.55,4.9,3,0x796f60],
    [5.25,7,4,0x444e51],[12.21,4.32,2,0x61625e],[16.5,2.37,2,0x424b4b],
  ]) {
    west.beam([4.54,1.90,v], [.10,2.50,w], 0x403730);
    west.beam([4.61,1.92,v], [.05,2.29,w-.16], c, 0, windows);
    west.beam([4.74,.75,v], [.48,.1,w+.26],0x735f4e);
    for (let i=0;i<=n;i++) {
      const end = i===0 || i===n;
      west.beam([4.69,1.95,v+w*(i/n-.5)], [end ? .36 : .15,2.68,end ? .19 : .076],cedar);
    }
  }

  // East side. In transverse slices through the LiDAR, the roof rises from
  // 1754.3 to 1755.35 m and rolls down to a low eave facing Boulder.
  const east = site(240, 1750.82, 2130, 31);
  east.beam([1.15, -2.94, 0], [11.6, 6.34, 23.18], 0x8f8779);
  const profile = (u: number) => 4.53 - .048 * u ** 2;
  const shell = new THREE.BoxGeometry(10, 2, 23.2, 20).translate(.5, 1, 0);
  const p = shell.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0) p.setY(i, profile(p.getX(i)) - .1);
  }
  shell.computeVertexNormals();
  east.place(shell, plaster);
  east.beam([6.1,1.04,0],[1.35,2.27,23.18], plaster);
  east.beam([6.65,2.2,0],[.34,.23,23.7], charcoal);
  for (let i = 0; i < 24; i++) {
    const a = -5 + i * .5, b = a + .5;
    const rise = profile(b) - profile(a);
    const y = (profile(a) + profile(b)) / 2 - .125;
    const span = Math.hypot(.5, rise);
    const angle = Math.atan2(rise, .5);
    east.beam([(a+b)/2, y, 0], [span + .015, .24, 24.8], charcoal, angle);
    east.beam([(a+b)/2, y-.1, 12.39], [span + .01, .05, .045], 0x53473d, angle);
  }
  east.glazing(.2, 11.60, 7.65, 5, 2.37);
  east.beam([4.98,1.26,11.65],[1.38,2.50,.15],0x503d32);
  east.beam([4.97,2.61,11.98],[1.77,.11,.89],0x463b34);
  east.beam([4.95,1.68,11.74],[.84,.88,.04],0x394047,0,windows);
  east.beam([4.44,1.21,11.79],[.047,.32,.12],0xb9aa84);
  east.beam([5.04,.18,11.99],[2.28,.28,.91],0x9d9180);
  east.beam([.38,.19,11.65],[10.14,.14,.28],0x806e5c);
  for (const x of [-4.44,5.53]) {
    east.beam([x,1.71,11.75],[.112,3.47,.099],charcoal);
  }
  for (let j=0;j<24;j++) {
    const u = -4.7+j*.49;
    const start = 3.07, top = profile(u)-.29;
    if (top > start) east.beam([u,(top+start)/2,11.606],[.026,top-start,.041],0xaa9f8f);
  }
  east.beam([-8.1, -.64, -3], [9.35, 8.01, 7.2], plaster);
  east.beam([-8.1, 3.49, -3], [10.26, .28, 8.33], charcoal);
  east.glazing(-8.34, .60, 6.1, 4, 2.16);
  for (let i = 0; i < 4; i++) {
    east.beam([-4.59, 1.7, 2.3 + i * 2.5], [.09, 1.84, 1.94], 0x29343b, 0, windows);
  }
  east.beam([-12.78, 1.3, -3], [.1, 2.53, 5.71], 0x70594a);
  for (let j = 0; j < 9; j++) {
    east.beam([-12.84, .2 + j * .275, -3], [.022, .047, 5.7], 0x4f4032);
  }
  // Small timber outbuilding beside the hillside fence.
  const shed = site(169, world.height(169, 2114), 2114, 25);
  shed.beam([0, .48, 0], [4.8, 3.35, 5.6], 0x594035);
  shed.beam([0, 2.26, 0], [2.75, .76, 5.59], 0x564033);
  for (const side of [-1,1]) {
    shed.beam([1.33*side, 2.47, 0], [2.88, .17, 6.2], 0x3a332d, -.36*side);
    shed.beam([1.65*side, 1, 2.82], [.11, 2.36, .08], 0x82644e);
  }
  shed.beam([0,1.09,2.811], [3.1,2.18,.05], 0x33271f);

  // At the left bend a distinct roof plane descends east, 33 cm per metre.
  const bend = site(225, 1754.4, 2077, -36);
  const wing = new THREE.BoxGeometry(15, 2, 10).translate(0,0,-2);
  const verts = wing.getAttribute("position");
  for (let i = 0; i < verts.count; i++) {
    verts.setY(i, verts.getY(i) > 0 ? 4.65 - .33 * verts.getX(i) : -5);
  }
  wing.computeVertexNormals();
  bend.place(wing, plaster);
  bend.beam([0,4.6,-2],[17.1,.24,11.4],0x3f3d3d,-.319);
  bend.beam([-5.3,5.65,-2.6],[1.35,5.6,.92],0xb19d88);
  bend.beam([-5.3,8.42,-2.6],[1.5,.22,1.04],charcoal);
  bend.beam([-2.4,8.23,-3.1],[.043,7.8,.043],0x504b4b);
  for (let j=0;j<4;j++) {
    bend.beam([-2.4,11.92-j*.31,-3.1],[1.1+j*.35,.03,.03],charcoal);
  }
  bend.glazing(-4.2,3,4.42,3,3.5);
  bend.beam([-7.55,4.48,-1.95],[.14,2.86,6.45],0x483f38);
  for (let j=0;j<5;j++) {
    bend.beam([-7.66,3.43+j*.53,-1.95],[.09,.5,6.27],0xdddcd3);
  }
  bend.beam([-7.85,5.94,-1.95],[.74,.15,6.62],0x52423b);
  bend.beam([2.55,-1.9,6.5],[7.8,10.3,8.4],plaster);
  bend.beam([2.55,3.3,6.5],[8.72,.21,9.7],charcoal);
  bend.beam([2.5,1.26,10.75],[6.85,2.58,.11],0x57524b);
  for (let j=0;j<5;j++) {
    bend.beam([2.5,.28+j*.493,10.82],[6.69,.466,.062],0xd6d0c4);
  }
  for (let j=0;j<7;j++) {
    bend.beam([-.36+j*.952,2.25,10.86],[.84,.28,.035],0x302c2b);
  }

  // Additional rooflines visible below the northbound climb.
  for (const [x, y, z, angle, w, d] of outliers) {
    const outlying = site(x, y, z, angle);
    outlying.beam([0,-4.1,0], [w,7.7,d], 0xbcb4a3);
    outlying.beam([0,-.12,0], [w+.8,.33,d+.8], 0x59534b);
    outlying.beam([w*.25,.28,-d*.31], [1.2,1.18,.81], 0x7e6c55);
    outlying.beam([0,-.25,d/2+.4], [w+.9,.34,.18], 0x493a34);
    for (let i = -w/2+2; i < w/2-1; i += 3.84) {
      outlying.beam([i,-1.82,d/2+.012],[2.46,1.92,.095],0x473b31);
      outlying.beam([i,-1.82,d/2+.082],[2.32,1.72,.04],0x424d50,0,windows);
      outlying.beam([i,-1.82,d/2+.11],[.082,1.8,.04],0x473b31);
      outlying.beam([i,-2.82,d/2+.11],[2.7,.12,.27],0x726052);
    }
    for (let i = -w/2; i <= w/2; i += .61) {
      outlying.beam([i,.064,0],[.03,.06,d+.81], 0x433f3d);
    }
  }
}

function power(world: World, group: THREE.Group, solid: Batch, wood: Batch) {
  const wires = new Batch();
  const spans = [[161,2145,8.9], [218,2142,9.8], [251,2157,10.5],
    [216,2105,10.1], [199,2077,10.6], [157,2037,9.8]];
  const tops = spans.map(([x,z,h], i) => {
    const ground = world.height(x,z);
    world.collisions?.post(x,ground-.5,z,.19,h+.5,0,"wood");
    const top = ground + h;
    const trunk = new THREE.CylinderGeometry(.134, .2, h + .5, 12);
    const uv = trunk.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i), uv.getY(i)*3.2);
    wood.add(trunk.translate(x, top - (h + .5)/2, z), 0xb4947e);
    const angle = i < 3 ? 0 : i === 3 ? -1.37 : -.83;
    solid.add(new THREE.BoxGeometry(.19,.16,2.86).rotateY(angle).translate(x,top-.25,z), 0x79533d);
    return [-1.2,-.47,.47,1.2].map(a => {
      const u = x + Math.sin(angle)*a, v = z + Math.cos(angle)*a;
      solid.add(new THREE.CylinderGeometry(.065,.068,.19,7).translate(u,top-.09,v), 0x394042);
      solid.add(new THREE.CylinderGeometry(.094,.094,.04,7).translate(u,top-.036,v), 0x566367);
      return new THREE.Vector3(u,top,v);
    });
  });
  for (const [from, to] of [[0,1],[1,2],[1,3],[3,4],[4,5]]) {
    for (let i = 0; i < 4; i++) {
      const start = tops[from][i], end = tops[to][i];
      const center = start.clone().lerp(end, .5);
      center.y -= start.distanceTo(end) * .049;
      const curve = new THREE.QuadraticBezierCurve3(start, center, end);
      wires.add(solid.dressed ? new THREE.TubeGeometry(curve, 16, .023, 4, false) : new THREE.TubeGeometry(curve, 20, .023, 7, false), 0x282729);
    }
  }
  // A wire thinner than one pixel would break into moving dashes against
  // the sky. Keep the projected tube at least a pixel wide, conserving its
  // original coverage in alpha. The offline mesh retains the true diameter.
  const cable = new THREE.MeshStandardMaterial({
    vertexColors:true, roughness:.81, transparent:true, depthWrite:false,
  });
  const viewport = new THREE.Vector2();
  cable.onBeforeCompile = shader => {
    shader.uniforms.wireViewport = { value: viewport };
    shader.vertexShader = "uniform vec2 wireViewport; varying float coverage;\n" +
      shader.vertexShader.replace("#include <project_vertex>", `
        #include <project_vertex>
        float pixel = max(0., -2.*mvPosition.z / (wireViewport.y*projectionMatrix[1][1]));
        float radius = max(.023, pixel*.67);
        mvPosition.xyz += normalMatrix * normal * (radius-.023);
        gl_Position = projectionMatrix*mvPosition;
        coverage = .023/radius;`);
    shader.fragmentShader = "varying float coverage;\n" +
      shader.fragmentShader.replace("#include <opaque_fragment>", `
        diffuseColor.a *= coverage;
        #include <opaque_fragment>`);
  };
  const lines = wires.bake(group, cable);
  lines.castShadow = false;
  lines.onBeforeRender = renderer => { renderer.getDrawingBufferSize(viewport); };
}

// Posts follow the surveyed slope. These short stretches are inferred from
// the visible boundary, independently of the highway's mapped guardrail.
function paddock(world: World, solid: Batch, wood: Batch) {
  for (const [x0,z0,x1,z1,rails] of [[165,2205,184,2122,0],[146,2062,160,2084,1]]) {
    const count = Math.ceil(Math.hypot(x1-x0,z1-z0) / (rails ? 2.78 : 4.2));
    const points: THREE.Vector3[] = [];
    for (let j = 0; j <= count; j++) {
      const x = x0 + j*(x1-x0)/count, z = z0 + j*(z1-z0)/count;
      const y = world.height(x,z);
      points.push(new THREE.Vector3(x,y,z));
      world.collisions?.post(x,y-.3,z,.086,1.58,0,"wood");
      const post = new THREE.CylinderGeometry(.072,.093,1.58,7).rotateZ(.035*Math.sin(8*j));
      if (rails) solid.add(post.translate(x,y+.48,z),0xbdad8d);
      else wood.add(post.translate(x,y+.48,z),0xdabda6);
    }
    for (let i = 1; i < points.length; i++) {
      const span = points[i].clone().sub(points[i-1]);
      const mid = points[i].clone().lerp(points[i-1],.5);
      const length = span.length();
      const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1,0,0),span.normalize());
      for (const h of [.34,.7,1.08]) {
        const beam = new THREE.BoxGeometry(length+.012, .012, .012);
        solid.add(beam.applyQuaternion(rotation).translate(mid.x,mid.y+h,mid.z),0x3c3730);
      }
    }
  }
}

function stonework(world: World, group: THREE.Group, solid: Batch, wood: Batch) {
  // The low stacked wall ahead of the mailbox at 00:55. Footings follow
  // the hillside while the top climbs gently along the outside of the lane.
  const stones = new Batch();
  const course = new THREE.CatmullRomCurve3([
    [197.7,2080.1],[193.6,2076],[187.3,2070.7],[180.9,2065.6],[174.6,2060.8],
  ].map(([x,z]) => new THREE.Vector3(x,world.height(x,z),z)));
  const length = course.getLength();
  for (let i=1; i<course.points.length; i++) {
    world.collisions?.wall(course.points[i-1],course.points[i],.19,.59);
  }
  let seed = 713;
  const random = () => (seed = Math.imul(seed,1664525)+1013904223 >>> 0) / 4294967296;
  for (let layer=0; layer<5; layer++) {
    let start = 0;
    while (start<length) {
      const end = Math.min(length,start+.38+random()*.28);
      const center = course.getPointAt((start+end)/2/length);
      const direction = course.getPointAt(end/length).sub(course.getPointAt(start/length));
      const block: THREE.BufferGeometry = solid.dressed
        ? fieldstone(direction.length()-.002,.153,.36+random()*.055)
        : new THREE.BoxGeometry(direction.length()-.002,.153,.36+random()*.055);
      const positions = block.getAttribute("position");
      const uvs = block.getAttribute("uv");
      const u = random(), v = random(), skew = (random()-.5)*.055;
      for (let i=0; i<positions.count; i++) {
        const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        positions.setXYZ(i, x + y*skew, y + x*skew, z + x*y*.27);
        uvs.setXY(i, u + uvs.getX(i)*.42, v + uvs.getY(i)*.19);
      }
      if (!solid.dressed) block.computeVertexNormals();
      block.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1,0,0),direction.normalize()));
      block.translate(center.x,center.y-.09+layer*.15,center.z);
      const tone = [0x88654a,0x72543e,0x966c4d,0x9a7858][Math.floor(random()*4)];
      stones.add(block, solid.dressed ? [0xc8a58c,0xa88c78,0xd4a080,0xc4b09a][Math.floor(u*4)] : tone);
      start = end;
    }
  }
  stones.bake(group, new THREE.MeshStandardMaterial({
    name:"masonry", vertexColors:true, roughness:.88,
    ...(solid.dressed ? { color: new THREE.Color(1.25, 1.75, 2.1) } : {}), map:world.texture("rock","color"),
    normalMap:world.texture("rock","normal"),
  }));
  const x = 173.45, z = 2059.87, y = world.height(x,z);
  world.collisions?.post(x,y,z,.08,1.42,0,"wood");
  wood.add(new THREE.BoxGeometry(.127,1.48,.127).translate(x,y+.53,z),0xd6bd9d);
  solid.add(new THREE.BoxGeometry(.62,.26,.31).rotateY(-.81).translate(x,y+1.32,z),0x42413d);
  const lid = new THREE.CylinderGeometry(.155,.155,.62,10,1,false,0,Math.PI);
  solid.add(lid.rotateZ(Math.PI/2).rotateY(-.81).translate(x,y+1.45,z),0x373937);
  solid.add(new THREE.BoxGeometry(.18,.065,.03).rotateY(-.81).translate(x-.12,y+1.36,z+.12),0xc33820);
}

export function houses(world: World): Layer {
  for (const {x,z,c,s,w,d} of foundations) {
    const y = world.height(x,z) - 5;
    const corner = (u: number, v: number) => ({ x:x+c*u-s*v, y, z:z+s*u+c*v });
    for (const side of [-1,1]) {
      world.collisions?.wall(corner(-w,d*side),corner(w,d*side),.035,12);
      world.collisions?.wall(corner(w*side,-d),corner(w*side,d),.035,12);
    }
  }
  const group = new THREE.Group();
  group.name = "Gregory Canyon approach";
  const real = roadsideRealism(world);
  const walls = new Batch(real), windows = new Batch(), wood = new Batch();
  neighborhood(world, walls, windows);
  power(world, group, walls, wood);
  paddock(world, walls, wood);
  stonework(world, group, walls, wood);
  if (real) {
    walls.bake(group, houseFinish(world));
    windows.bake(group, glazingFinish(world));
    wood.bake(group, poleFinish(world));
    world.scene.add(group);
    return { update(s) { group.visible = s < 2000; } };
  }
  const finish = new THREE.MeshStandardMaterial({vertexColors:true, roughness:.84});
  finish.onBeforeCompile = shader => {
    shader.uniforms.mineral = {value: world.texture("ground","arm")};
    shader.vertexShader = "varying vec3 vWall;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", `
        #include <begin_vertex>
        vWall = position;`);
    shader.fragmentShader = "uniform sampler2D mineral; varying vec3 vWall;\n" +
      shader.fragmentShader.replace("#include <color_fragment>", `
        #include <color_fragment>
        vec2 surface = vec2(dot(vWall.xz,vec2(.81,.67)), vWall.y);
        vec3 pits = texture2D(mineral, surface*.53).rgb;
        float runoff = texture2D(mineral, surface*vec2(.37,.11)).b;
        diffuseColor.rgb *= (.71+.29*pits.r)*(.87+.17*runoff+.08*pits.b);`);
  };
  walls.bake(group, finish);
  const glazing = new THREE.MeshStandardMaterial({
    vertexColors:true, roughness:.128, metalness:.12, envMapIntensity:2.35,
  });
  glazing.onBeforeCompile = shader => {
    shader.vertexShader = "varying vec2 pane;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", `
        #include <begin_vertex>
        pane = uv;`);
    shader.fragmentShader = "varying vec2 pane;\n" +
      shader.fragmentShader.replace("#include <color_fragment>", `
        #include <color_fragment>
        // Soft occlusion inside the sill and the recessed upper sash.
        vec2 edge = min(pane, 1.-pane);
        float light = smoothstep(0., .135, min(edge.x,edge.y));
        diffuseColor.rgb *= (.53+.47*light) * (.86+.25*pane.y);`);
  };
  windows.bake(group,glazing);
  wood.bake(group, new THREE.MeshStandardMaterial({
    vertexColors:true, roughness:.89, map:world.texture("bark","color"),
    normalMap:world.texture("bark","normal"), normalScale:new THREE.Vector2(.41,.41),
  }));
  world.scene.add(group);
  return {
    update(s) { group.visible = s < 2000; },
  };
}
