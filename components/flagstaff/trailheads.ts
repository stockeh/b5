import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { triangulatedHeight, snowCover } from "./terrain-grade";
import { roadsideRealism, hash, chamferBox } from "./roadside-finish";
import { hewn, sawn, settle, fenceFinish, fittingFinish } from "./roadside-timber";
import { retroSheet, tagSheet } from "./roadside-signs";
import { rootOcclusion } from "./forest-shadows";
import type { World } from "./world";

// These small structures are visible in the driving footage but absent from
// the county guardrail layer. Their dimensions and placements are estimates.
type Site = ReturnType<typeof site>;
type Vec = THREE.Vector3;

function site(world: World, name: string) {
  const group = new THREE.Group();
  group.name = name;
  const pieces: THREE.BufferGeometry[] = [];
  const ground = triangulatedHeight(world);
  const real = roadsideRealism(world);
  let snow: number | undefined;
  const drift = (x: number, y: number, z: number) =>
    snow ??= THREE.MathUtils.smoothstep(snowCover(world, x, y, z), .45, .8) * .8;
  function base(x: number, z: number) {
    return new THREE.Vector3(x, ground(x,z), z);
  }
  function edge(s: number, lateral: number) {
    const p = world.sample(s);
    return base(p.x-p.dz*lateral, p.z+p.dx*lateral);
  }
  function add(part: THREE.BufferGeometry, color: number, shade?: (i: number) => number) {
    const rgb = new THREE.Color(color);
    const values = new Float32Array(part.getAttribute("position").count*3);
    for (let i = 0; i < values.length; i += 3) {
      const factor = shade ? shade(i/3) : 1;
      values[i] = rgb.r*factor;
      values[i+1] = rgb.g*factor;
      values[i+2] = rgb.b*factor;
    }
    part.setAttribute("color",new THREE.BufferAttribute(values,3));
    pieces.push(part);
  }
  function flush(wood: boolean) {
    if (real) {
      group.add(new THREE.Mesh(mergeGeometries(pieces), wood ? fenceFinish(world) : fittingFinish(world)));
      for (const part of pieces) part.dispose();
      pieces.length = 0;
      return;
    }
    const material = new THREE.MeshStandardMaterial({ vertexColors:true, roughness:.86 });
    if (wood) {
      material.normalMap = world.texture("timber","normal");
      material.normalScale.set(.83,.83);
      material.map = world.texture("timber","color");
      material.aoMap = material.roughnessMap = world.texture("timber","arm");
      material.color.setRGB(4.9,4.26,3.56);
    }
    group.add(new THREE.Mesh(mergeGeometries(pieces),material));
    for (const part of pieces) part.dispose();
    pieces.length = 0;
  }
  function pole(a: Vec, b: Vec, radius: number, color: number, taper = .94, split = false) {
    const length = a.distanceTo(b);
    const timber = radius > .066 || split;
    const seed = (a.x + b.z * 7.71) % 50;
    const upright = b.y-a.y > length*.8;
    // The short line clamps share the metal batch despite their girth.
    if (real && timber && (upright || length > .5)) {
      if (upright && length > .8) {
        world.collisions?.post(a.x,a.y,a.z,radius,length,0,"wood");
        rootOcclusion(world).post(a.x, a.z, .14 + 2.25*radius);
      } else if (!upright && length > 1) {
        world.collisions?.wall(lifted(a,-radius),lifted(b,-radius),radius,radius*2,undefined,"wood");
      }
      const rings = world.mobile ? (length > 4 ? 3 : 1) : length > 4 ? 4 : upright ? 2 : 3;
      const log = hewn(radius, taper, length, split, Math.abs(seed) + a.y, upright, rings);
      const vertex = log.getAttribute("position");
      const tones = Float32Array.from({ length: vertex.count }, (_, i) => {
        const h = vertex.getY(i) + length * .5;
        return upright ? .6 + .4 * THREE.MathUtils.smoothstep(h, .15, .63) : .85 + .15 * Math.sin(h / length * Math.PI);
      });
      const mid = a.clone().lerp(b, .5);
      const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      log.applyQuaternion(turn).translate(mid.x, mid.y, mid.z);
      const foot = ground(mid.x, mid.z);
      settle(log, upright ? () => foot : ground, drift(mid.x, mid.y, mid.z));
      add(log, color, i => tones[i]);
      return;
    }
    const geom = new THREE.CylinderGeometry(radius*taper,radius,length,split ? 6 : radius < .025 ? 5 : real ? 8 : 12,timber ? 4 : 1, real && radius < .025);
    const uv = geom.getAttribute("uv");
    const vertex = geom.getAttribute("position");
    const tones = new Float32Array(uv.count);
    if (upright && radius > .03 && length > .8) {
      world.collisions?.post(a.x,a.y,a.z,radius,length,0,timber ? "wood" : "post");
      rootOcclusion(world).post(a.x, a.z, .14 + 2.25*radius);
    } else if (timber && !upright && length > 1) {
      world.collisions?.wall(lifted(a,-radius),lifted(b,-radius),radius,radius*2,undefined,"wood");
    }
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      // One plank per side of a rail. Keep the grain parallel to each run
      // and the five seams in the source scan outside the cut timber.
      const board = Math.floor(Math.abs(seed))%5;
      uv.setXY(i, .2*(board+.08+u*.84),v*length/1.5+seed*.73);
      if (!timber) continue;
      const h = vertex.getY(i)+length*.5;
      const cap = Math.abs(geom.getAttribute("normal").getY(i))>.95;
      const r = 1 + Math.sin(seed+h*3)*.028;
      vertex.setX(i, vertex.getX(i)*r + .009*Math.sin(h*2+seed));
      vertex.setZ(i, vertex.getZ(i)*r*(split ? .81 : 1));
      const stain = upright ? .44+.56*THREE.MathUtils.smoothstep(h,.15,.63) : .78+.22*Math.sin(h/length*Math.PI);
      tones[i] = stain * (cap ? 1.21 : 1) * (1+.095*Math.cos(seed*4));
    }
    const mid = a.clone().lerp(b,.5);
    const turn = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0,1,0), b.clone().sub(a).normalize(),
    );
    add(geom.applyQuaternion(turn).translate(mid.x,mid.y,mid.z),color,timber ? i => tones[i] : undefined);
  }
  function finish() {
    for (const part of group.children) {
      if (part instanceof THREE.Mesh && !part.material.transparent) part.castShadow = part.receiveShadow = true;
    }
    world.scene.add(group);
    const bounds = new THREE.Box3().setFromObject(group).getBoundingSphere(new THREE.Sphere());
    return {group,bounds};
  }
  // Sawn stock: eased edges and grain along the member when improved.
  function plank(w: number, h: number, d: number, seed: number, wood = true): THREE.BufferGeometry {
    if (!real || !wood) return new THREE.BoxGeometry(w, h, d);
    const least = Math.min(w, h, d);
    return sawn(!world.mobile && least > .04 ? chamferBox(w, h, d, Math.min(.008, least * .2)) : new THREE.BoxGeometry(w, h, d), seed);
  }
  function lay(part: THREE.BufferGeometry, color: number) {
    if (real && part.getAttribute("rsGrain")) {
      const p = part.getAttribute("position");
      settle(part, ground, drift(p.getX(0), p.getY(0), p.getZ(0)));
    }
    add(part, color);
  }
  return {base,edge,add,flush,pole,finish,group,plank,lay,real,world};
}

function lifted(p: Vec, h: number) {
  return new THREE.Vector3(p.x,p.y+h,p.z);
}

// The 22 mm cables project to well under a pixel on smaller screens.
// Integrate each cable over the pixel footprint to avoid broken dashes.
function overhead(lines: Vec[][], radius = .011) {
  const position: number[] = [], height: number[] = [], indices: number[] = [];
  for (const line of lines) {
    for (const [i,p] of line.entries()) {
      const k = height.length;
      position.push(p.x,p.y-.14,p.z,p.x,p.y+.14,p.z);
      height.push(-.14,.14);
      if (i) indices.push(k-2,k-1,k,k-1,k+1,k);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(position,3));
  geometry.setAttribute("wireHeight",new THREE.Float32BufferAttribute(height,1));
  geometry.setIndex(indices);
  const material = new THREE.MeshBasicMaterial({
    color:0x393937, transparent:true, depthWrite:false, side:THREE.DoubleSide,
  });
  material.forceSinglePass = true;
  material.customProgramCacheKey = () => "wire:" + radius;
  material.onBeforeCompile = shader => {
    shader.vertexShader = "attribute float wireHeight; varying float vWireHeight;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvWireHeight = wireHeight;");
    shader.fragmentShader = "varying float vWireHeight;\n" + shader.fragmentShader.replace(
      "#include <color_fragment>",
      `float px = max(0.001, fwidth(vWireHeight));
      float coverage = min(${radius}, vWireHeight + px*0.5) - max(-${radius}, vWireHeight - px*0.5);
      diffuseColor.a *= clamp(coverage/px, 0.0, 1.0);`,
    );
  };
  return new THREE.Mesh(geometry,material);
}

function gregory(world: World) {
  const fence = site(world,"Gregory Canyon split rail");
  const posts = [[174,2283],[170,2285],[168,2287],[165,2289],[162,2293],[159,2296],[156,2301]]
    .map(([x,z]) => fence.base(x,z));
  posts.forEach((p,i) => {
    fence.pole(lifted(p,-.38), lifted(p,.88+.035*Math.sin(i*4)),.084,0x927563);
    if (!i) return;
    const previous = posts[i-1];
    world.collisions?.wall(lifted(previous,.27),lifted(p,.27),.04,.5,undefined,"wood");
    const run = p.clone().sub(previous);
    const mid = previous.clone().lerp(p,.5);
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1,0,0),run.clone().normalize());
    for (const h of [.33,.71]) {
      const beam = fence.plank(run.length()+.09,.108,.066,hash(i,h));
      fence.lay(beam.applyQuaternion(turn).translate(mid.x,mid.y+h,mid.z),0xaa8b72);
    }
  });
  fence.flush(true);
  return fence.finish();
}

// The approach to the high point shows rough-split posts on the north
// side of the bend. Space them along the offset curve to avoid stretching
// the timber as the road reverses direction.
function splitRail(world: World, from: number, to: number, lateral: number) {
  const fence = site(world,"Split rail pasture fence");
  const low = from < 3000;
  const points: Vec[] = [];
  for (let s = from; s <= to; s += 2) {
    points.push(fence.edge(s,lateral+.18*Math.cos(s*.11)));
  }
  const path = new THREE.CatmullRomCurve3(points);
  const count = Math.round(path.getLength()/3.05);
  let prev: Vec | undefined;
  for (let i = 0; i <= count; i++) {
    const p = path.getPointAt(i/count);
    const post = lifted(p,(low ? .95 : 1.45) + .057*Math.sin(i*45.3));
    post.x += Math.cos(i*32.4)*.04;
    post.z += Math.sin(i*13.6)*.043;
    fence.pole(lifted(p,-.43),post,low ? .081 : .102,low ? 0xbecee0 : 0xf1e2d3,.76,true);
    if (prev) {
      for (const h of low ? [.32,.72] : [.3,.61,.93,1.24]) {
        fence.pole(lifted(prev,h),lifted(p,h),low ? .048 : .061,low ? 0xc2ccce : 0xffecd5,.88,true);
      }
    }
    prev = p;
  }
  fence.flush(true);
  return fence.finish();
}

function powerLines(fence: Site, supports: Vec[], poleHeight: number,
  attachmentHeights: number[], offset: Vec, drops: number[] = []) {
  for (const [i,p] of supports.entries()) {
    fence.pole(lifted(p,-.54),lifted(p,poleHeight-(drops[i] || 0)),.185,0xb4937a,.62);
  }
  fence.flush(true);

  const metal = 0x58554d;
  const lines: Vec[][] = [];
  for (const h of attachmentHeights) {
    const line: Vec[] = [];
    for (const [index,support] of supports.entries()) {
      const insulator = lifted(support,h-(drops[index] || 0));
      const wire = insulator.clone().add(offset);
      fence.pole(insulator,wire,.022,metal);
      for (const d of [.68,.8,.92]) {
        fence.pole(insulator.clone().lerp(wire,d),insulator.clone().lerp(wire,d+.06),.061,0x9da09a,1);
      }
      const last = line[line.length-1];
      if (!last) line.push(wire);
      else {
        for (let i = 1; i <= 14; i++) {
          const t = i/14;
          const point = lifted(last.clone().lerp(wire,t),-Math.min(5.7,last.distanceTo(wire)*.064)*t*(1-t));
          line.push(point);
          if (drops[index-1] && h === attachmentHeights[1] && (i===2 || i===5)) {
            const clamp = wire.clone().sub(last).normalize().multiplyScalar(.077);
            fence.pole(point.clone().sub(clamp),point.clone().add(clamp),.067,metal,1);
          }
        }
      }
    }
    lines.push(line);
  }
  fence.group.add(overhead(lines,.014));
}

// The video shows a distribution line on the right through the bare
// aspens, with an initial crossing. Intermediate pole locations estimated.
function aspenLine(world: World) {
  const poles = site(world,"Aspen grove power line");
  const points = [poles.edge(7822,-8.4)];
  for (const s of [7854,7908,7968,8022,8080,8138,8191,8245,8304,8362,8419,8477,8538]) {
    points.push(poles.edge(s,6.36+.4*Math.cos(s)));
  }
  const tangent = world.sample(8191);
  const offset = new THREE.Vector3(tangent.dz*.34,0,-tangent.dx*.34);
  powerLines(poles,points,9,[7.44,7.79,8.15,8.72],offset);
  poles.flush(false);
  return poles.finish();
}

// Interpolate the posts along each measured fence run. A fence projects
// to a few pixels even at modest range, so keep the wire coverage analytic.
function stockFence(fence: Site, points: Vec[], spacing: number) {
  const strands: Vec[][] = [[],[],[],[]];
  for (let segment=1; segment<points.length; segment++) {
    const a = points[segment-1], b = points[segment];
    const count = Math.max(1, Math.round(a.distanceTo(b)/spacing));
    for (let i=segment===1?0:1; i<=count; i++) {
      const at = a.clone().lerp(b,i/count);
      const p = fence.base(at.x,at.z);
      const end = i===count || !i;
      const height = 1.22+.038*Math.sin(p.x*15.73);
      fence.pole(lifted(p,-.32),lifted(p,height),end ? .043:.022,0x404637,1);
      fence.pole(lifted(p,height-.105),lifted(p,height+.003),end ? .044:.023,0xcac2ad,1);
      strands.forEach((line,j) => {
        const tip = lifted(p,.23+j*.284);
        if (line.length) line.push(lifted(line[line.length-1].clone().lerp(tip,.5),-.028));
        line.push(tip);
      });
    }
  }
  fence.group.add(overhead(strands,.004));
}

function pasture(world: World) {
  const fence = site(world,"Upper Walker pasture");
  // Continuous line and the two returns east of Flagstaff Road in the
  // DRCOG 2020 point cloud. The entrance gap remains open.
  const corners = [
    [-3871.3,6593],[-3863.9,6618],[-3859.5,6634],[-3855.6,6651],
    [-3852.5,6672],[-3851.9,6695],[-3853.2,6739],[-3853.6,6773],
  ].map(([x,z]) => fence.base(x,z));
  for (let i=0; i+1<corners.length; i++) {
    if (i===1) continue;
    const a = corners[i], b = corners[i+1];
    const count = Math.max(1,Math.round(a.distanceTo(b)/3));
    let previous = a;
    for (let j=0; j<=count; j++) {
      const at = a.clone().lerp(b,j/count);
      const p = fence.base(at.x,at.z);
      if (j>0 || i===0 || i===2) fence.pole(lifted(p,-.39),lifted(p,1.38),.089,0xdbcdb4,.82,true);
      if (j>0) for (const h of [.32,.72,1.12]) {
        fence.pole(lifted(previous,h),lifted(p,h),.056,0xe3d2b5,.95,true);
      }
      previous = p;
    }
  }
  fence.flush(true);
  stockFence(fence,[corners[2],fence.base(-3819,6634.7),fence.base(-3784,6634.4)],3.1);
  stockFence(fence,[corners[7],fence.base(-3829,6772.6),fence.base(-3799,6771.2)],3.2);
  fence.flush(false);
  return fence.finish();
}

function walker(world: World) {
  const fence = site(world,"Walker Ranch trailhead boundary");
  // The short timber sections flank the entrance trail. Fit their bearings
  // against the 19:21–19:28 frames and heights to the DRCOG returns.
  const rails = [
    [fence.base(-3839.24,7331.01),fence.base(-3837.16,7331.82)],
    [fence.base(-3830.64,7334.86),fence.base(-3829.22,7334.6)],
  ];
  // The rails are set level across the bank. Their downhill posts
  // extend farther out of the ground.
  const beams = rails.map(([a,b],i) => {
    const beam = (a.y+b.y)*.5 + (i ? .80 : .68);
    return [lifted(a,beam-a.y-.045),lifted(b,beam-b.y+.045)];
  });
  for (const [i,[a,b]] of beams.entries()) {
    const v = b.clone().sub(a).normalize();
    for (const [j,p] of [a,b].entries()) {
      fence.pole(lifted(rails[i][j],-.38),lifted(p,.148),.099,0xd9b28a);
    }
    fence.pole(a.clone().addScaledVector(v,-.105),b.clone().addScaledVector(v,.105),.091,0xd4d7d6);
  }
  // The long spans follow the 2020 LiDAR returns. The shorter entrance
  // support is fitted to the pole silhouette behind the white notice.
  const supports = [
    [-3796.5,7126],[-3818.78,7227.84],[-3825.62,7339.58],[-3832.58,7411.68],[-3838.41,7499.61],
  ].map(([x,z]) => fence.base(x,z));
  powerLines(fence,supports,11.72,[10.84,11.13,11.48],new THREE.Vector3(.30,0,.022),[0,0,3.73]);
  const metal = 0x56574d;
  const anchor = fence.base(-3826.45,7346.87);
  fence.pole(lifted(anchor,-.18),lifted(anchor,.23),.024,metal);
  fence.group.add(overhead([[lifted(supports[2],7.64),lifted(anchor,.21)]],.008));
  stockFence(fence,[fence.base(-3868.4,7311.2),fence.base(-3856.3,7314.9),
    fence.base(-3845.5,7328.52),rails[0][0]],3.65);
  const brace = [fence.base(-3821.68,7348.54),fence.base(-3825.42,7348.37)];
  stockFence(fence,[brace[1],fence.base(-3826.9,7383.48),fence.base(-3827.8,7413.9)],3.4);
  for (const p of brace) fence.pole(lifted(p,-.32),lifted(p,1.31),.062,0x344733,1);
  fence.pole(lifted(brace[0],.97),lifted(brace[1],.97),.048,0x344733,1);
  fence.pole(lifted(brace[0],.11),lifted(brace[1],.97),.006,metal);
  for (const [i,[a,b]] of beams.entries()) {
    fence.pole(lifted(rails[i][0],.13),lifted(b,-.07),.006,metal);
    fence.pole(lifted(a,-.07),lifted(rails[i][1],.13),.006,metal);
    const across = new THREE.Vector3(b.z-a.z,0,a.x-b.x).normalize().multiplyScalar(.105);
    for (const p of [a,b]) {
      const pin = lifted(p,-.015);
      fence.pole(pin.clone().sub(across),pin.clone().add(across),.016,0xaaa69c,1);
    }
  }
  fence.flush(false);
  return fence.finish();
}

function parkingSign(booth: Site, p: Vec, angle: number, stop: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(128,128);
  ctx.beginPath();
  if (stop) {
    for (let i = 0; i < 8; i++) {
      const a = (i+.5)*Math.PI/4;
      ctx.lineTo(126*Math.cos(a),126*Math.sin(a));
    }
    ctx.closePath();
  } else ctx.roundRect(-115,-120,230,240,12);
  ctx.fillStyle = stop ? "#b52417" : "#315047";
  ctx.fill();
  ctx.strokeStyle = ctx.fillStyle = "#f7f3e9";
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.font = stop ? "bold 68px Arial" : "bold 190px Arial";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(stop ? "STOP" : "P",0,7,195);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  if (booth.real) {
    // Cut the blank to shape so the back is bare aluminium.
    const outline = new THREE.Shape();
    if (stop) for (let i = 0; i <= 8; i++) {
      const a = (i + .5) * Math.PI / 4;
      outline[i ? "lineTo" : "moveTo"](126 * Math.cos(a), 126 * Math.sin(a));
    } else {
      const [w, h, r] = [115, 120, 12];
      outline.moveTo(w - r, h); outline.absarc(-w + r, h - r, r, Math.PI / 2, Math.PI);
      outline.absarc(-w + r, -h + r, r, Math.PI, Math.PI * 1.5); outline.absarc(w - r, -h + r, r, Math.PI * 1.5, Math.PI * 2);
      outline.absarc(w - r, h - r, r, 0, Math.PI / 2);
    }
    const face = new THREE.ShapeGeometry(outline, 3);
    const uv = face.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, .5 + uv.getX(i) / 256 * .97, .5 + uv.getY(i) / 256 * .97);
    face.scale(.74 / 256, .74 / 256, 1);
    const sheet = retroSheet(booth.world, { map: texture, roughness: .45, emissive: new THREE.Color(0xfff6dc), emissiveIntensity: .075 });
    const rear = face.clone().rotateY(Math.PI).translate(0, 0, -.004);
    const front = new THREE.Mesh(tagSheet(face, 0, stop ? .62 : .3), sheet);
    const back = new THREE.Mesh(rear,
      new THREE.MeshStandardMaterial({ color: 0x9a9c9a, roughness: .55, metalness: .6 }));
    for (const mesh of [front, back]) { mesh.position.copy(p); mesh.rotation.y = angle; booth.group.add(mesh); }
    return;
  }
  const material = new THREE.MeshStandardMaterial({map:texture, alphaTest:.55, roughness:.48});
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(.74,.74),material);
  mesh.position.copy(p);
  mesh.rotation.y = angle;
  booth.group.add(mesh);
}

function panorama(world: World) {
  const booth = site(world,"Panorama Point booth");
  const p = booth.base(5,1552);
  const yaw = -.56;
  world.collisions?.wall(lifted(p,-.5),lifted(p,-.5),.94,2.8,undefined,"wood");
  let timber = true;
  function board(u: number, y: number, v: number, w: number, h: number, d: number,
    color: number, angle = 0) {
    const part = booth.plank(w,h,d,hash(u,y,v),timber).rotateZ(angle).translate(u,y,v);
    booth.lay(part.rotateY(yaw).translate(p.x,p.y,p.z),color);
  }
  board(0,.79,0,1.8,2.72,1.66,0x916f55);
  for (let i = -6; i <= 6; i++) {
    const top = 2.47 - Math.abs(i)*.047;
    board(i*.137,top*.5-.16,.85,.129,top+.32,.057,i%2?0xfdd8b5:0xe1c0a2);
    for (const side of [-1,1]) board(side*.919,.95,i*.126,.048,2.38,.12,0xf5cfb2);
  }
  board(0,1.01,.907,.87,1.99,.08,0x986c51);
  for (const side of [-1,1]) {
    board(side*.485,1.03,.924,.081,2.08,.114,0xb29175);
    board(side*.525,2.25,1.056,1.14,.156,.09,0xc79775,-side*.31);
  }
  board(0,2.045,.922,1.03,.09,.112,0xba8962);
  booth.flush(true);
  timber = false;
  for (const side of [-1,1]) board(side*.525,2.3,0,1.145,.117,2.16,0x332e2b,-side*.31);
  for (const hinge of [.27,.98,1.75]) board(-.396,hinge,.959,.112,.078,.019,0x494841);
  board(0,1.49,.957,.37,.37,.022,0xb6af98);
  board(0,1.49,.962,.344,.344,.025,0x34664f);
  board(.329,.975,.986,.125,.041,.083,0xb6af98);
  board(0,-.015,.989,1.12,.19,.39,0x827f77);
  const parking = booth.base(3.04,1552.36);
  const exit = booth.base(-1.3,1518.35);
  booth.pole(lifted(parking,-.3),lifted(parking,5.5),.047,0x82817a);
  booth.pole(lifted(exit,-.32),lifted(exit,2.04),.032,0x74746d);
  booth.flush(false);
  parkingSign(booth,lifted(parking,3.69).add(new THREE.Vector3(-.03,0,.05)),yaw,false);
  parkingSign(booth,lifted(exit,1.83).add(new THREE.Vector3(.046,0,.01)),1.35,true);
  return booth.finish();
}

export function trailheads(world: World) {
  return [
    gregory(world),panorama(world),walker(world),pasture(world),aspenLine(world),
    splitRail(world,2397,2421,-5.1),
    splitRail(world,8994,9178,7.9),
  ];
}
