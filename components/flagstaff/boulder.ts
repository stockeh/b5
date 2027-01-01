import * as THREE from "three";
import type { ridgeShadows } from "./atmosphere";
import { canopyData, onLowerCliff } from "./forest-shadows";
import { unpackSurvey } from "./height-codec";
import type { sunshine } from "./lighting";
import type { AssetFetch } from "./loading";
import { fetchData } from "./survey";
import type { Layer, World } from "./world";
import { crownMask } from "./trees-mask";
import { useGrownTrees } from "./trees-switch";

// See scripts/flagstaff/boulder.py. A single local download covers the rock
// exposures, the city's active footprints and the canopy beyond the lidar.
export async function readBoulder(signal: AbortSignal, request: AssetFetch = fetch) {
  const response = await fetchData("boulder.bin", signal, request);
  const stream = await unpackSurvey(response, signal);
  const buffer = await new Response(stream).arrayBuffer();
  signal.throwIfAborted();
  const header = new DataView(buffer);
  const roofs = header.getUint32(0, true), crowns = header.getUint32(4, true);
  const start = 8 + 768 * 768;
  if (buffer.byteLength !== start + roofs * 9 + crowns * 6) throw new Error("Invalid Boulder survey");
  return {
    exposure: new Uint8Array(buffer, 8, start - 8),
    roofs: new DataView(buffer, start, roofs * 9),
    crowns: new DataView(buffer, start + roofs * 9),
  };
}

const light = /* glsl */ `
  uniform sampler2D occluders;
  uniform vec4 ridgeArea;
  uniform vec3 ridgeDecode;
  attribute vec4 site, shape;
  varying float sunlit, seed;
  void place(vec3 p) {
    seed = site.w;
    vec2 cell = (site.xz - ridgeArea.xy) / ridgeArea.zw;
    vec2 edge = min(cell,1.-cell);
    float shade = dot(ridgeDecode,vec3(textureLod(occluders,cell,0.).rg,1.));
    sunlit = 1.-smoothstep(0.,.04,min(edge.x,edge.y))*smoothstep(1.,7.,shade-p.y);
    gl_Position = projectionMatrix * viewMatrix * vec4(p,1.);
  }
`;

const finish = /* glsl */ `
  uniform vec3 sun, beam;
  uniform float skyLight;
  varying float sunlit, seed;
  vec3 illuminate(vec3 albedo, float facing, float ambient) {
    vec3 fill = mix(vec3(.014,.022,.039),vec3(.41,.49,.61),skyLight);
    return albedo*(fill*ambient + sunlit*beam*max(0.,facing));
  }
`;

// The same ten vertices describe a flat commercial roof, two sloping
// tiled faces, or a steep cottage gable. The basement extends into the
// coarser survey under the building, including on the Chautauqua slope.
const building = {
  position: [
    -.5,0,-.5, .5,0,-.5, .5,0,.5, -.5,0,.5,
    -.5,1,-.5, .5,1,-.5, .5,1,.5, -.5,1,.5,
    -.5,2,0, .5,2,0,
  ],
  index: [
    0,4,1, 1,4,5, 1,5,2, 2,5,6, 2,6,3, 3,6,7, 3,7,0, 0,7,4,
    4,7,8, 5,9,6, 4,8,5, 5,8,9, 8,7,9, 9,7,6,
  ],
  vertexShader: light + /* glsl */ `
    attribute vec2 roof;
    varying vec3 wall;
    varying vec2 plan;
    varying float finishId, eave;
    void main() {
      finishId = roof.y;
      eave = shape.z-shape.w;
      plan = position.xz*shape.xy;
      float c = cos(roof.x), s = sin(roof.x);
      vec2 base = mat2(c,s,-s,c)*plan;
      float h = position.y == 0. ? -8. : shape.z - (2.-position.y)*shape.w;
      wall = vec3(base.x,h,base.y);
      place(site.xyz + wall);
    }
  `,
  fragmentShader: finish + /* glsl */ `
    varying vec3 wall;
    varying vec2 plan;
    varying float finishId, eave;
    void main() {
      vec3 normal = normalize(cross(dFdx(wall),dFdy(wall)));
      vec3 plaster = mix(vec3(.099,.067,.042),vec3(.35,.311,.265),seed);
      plaster = mix(plaster,vec3(.115,.135,.15),.86*step(.69,fract(seed*47.)));
      vec3 tile = vec3(.041,.039,.039) * (1.+.74*finishId);
      if (finishId > 2.5) tile = vec3(.29,.26,.24);
      if (finishId > 3.5) tile = vec3(.32,.108,.052);
      if (finishId > 4.5) tile = vec3(.18,.115,.073);
      if (finishId > 3.5) plaster = vec3(.315,.227,.146);
      float roof = step(.35,normal.y);
      float ao = mix(.24,.92,smoothstep(.1,6.,wall.y));
      float pixel = max(length(dFdx(wall)),length(dFdy(wall)));
      // Resolve individual bays only in the closest residential blocks.
      // At a few pixels per house the mean glazing and light survive.
      vec2 bays = vec2((plan.x+plan.y)*(.23+.13*seed),wall.y*.32);
      float lamp = fract(sin(dot(floor(bays),vec2(5.42,7.4))+seed*88.)*2314.);
      vec2 edge = abs(fract(bays)-.5);
      float panes = (1.-smoothstep(.16,.24,max(edge.x,edge.y)))*step(.45,wall.y);
      float light = smoothstep(.79,.93,lamp)*panes;
      // At distance, represent lit rooms by small clusters rather than
      // filling the entire facade once a window is smaller than a pixel.
      float room = fract(sin(dot(floor(vec2(plan.x+plan.y,wall.y)/6.),vec2(4.7,8.2))+seed*31.)*726.);
      light = mix(light,.42*smoothstep(.88,.98,room),smoothstep(.52,3.,pixel));
      panes = mix(panes,.27,smoothstep(.45,2.,pixel));
      float shadow = (.49+.5*smoothstep(.2,6.,wall.y))*(1.-.47*smoothstep(-.65,-.12,wall.y-eave));
      vec3 facade = plaster*(1.-panes*.78)*shadow;
      vec3 col = illuminate(mix(facade,tile,roof)*mix(.72,1.12,seed),
                            dot(normal,sun),mix(ao,1.,roof));
      float lights = (1.-smoothstep(.08,.53,skyLight))*smoothstep(.38,.94,seed);
      col += mix(vec3(1.,.47,.135),vec3(.79,.78,.69),step(.78,seed)) * light * lights * (1.-roof)*2.3;
      gl_FragColor = vec4(col,1.);
    }
  `,
};

const canopy = {
  position: [-.5,0,0, .5,0,0, -.5,1,0, .5,1,0],
  index: [0,1,2, 2,1,3],
  vertexShader: light + /* glsl */ `
    varying vec3 crown;
    varying vec2 direction;
    void main() {
      // The roadside atlas fades over its last 56 m. Keep the silhouette
      // of the same lidar tree as the road turns away from the slope.
      vec2 offset = cameraPosition.xz-site.xz;
      float width = shape.x;
      if (shape.w > 0.) {
        float fade = smoothstep(-58.,-2.,length(offset)-shape.w);
        if (fade == 0.) {
          gl_Position = vec4(2.,2.,2.,1.);
          return;
        }
        width *= fade;
      }
      vec2 eye = normalize(offset);
      direction = vec2(eye.y,-eye.x);
      crown = vec3(position.x*2.,position.y,shape.z);
      vec2 p = site.xz+direction*(position.x*width);
      place(vec3(p.x,site.y+position.y*shape.y,p.y));
    }
  `,
  fragmentShader: finish + /* glsl */ `
    varying vec3 crown;
    varying vec2 direction;
    uniform sampler2D bough;
    void main() {
      float t = crown.y;
      float x = crown.x+.09*sin(seed*61.+t*9.);
      float pine = crown.z;
      vec2 tile = floor(fract(seed*vec2(8.7,3.4))*2.);
      vec2 uv = .5*(tile+vec2(.5+.49*crown.x,.01+t*.98));
      float needles = texture2D(bough,uv,-.64).a;
      float whorl = sin(32.*t+seed*48.+x*4.)*.08;
      float radius = mix(sqrt(max(0.,1.-pow(abs(t-.55)*2.12,2.))),1.05-t,pine);
      float mass = radius*(.58+.35*seed+whorl)-abs(x)+.57*(needles-.5);
      if (mass < .0 && (abs(x) > .025 || t > .43)) discard;
      float sunward = dot(direction,sun.xz)*x+.59*sun.y;
      vec3 wood = mix(vec3(.055,.044,.032),vec3(.125,.115,.078),seed);
      vec3 tint = mix(wood,vec3(.031,.055,.039),pine);
      tint *= (.24+1.22*needles+.48*whorl)*(.27+1.12*t);
      gl_FragColor = vec4(illuminate(tint,sunward,.75+.25*t),1.);
    }
  `,
};

export async function boulder(world: World, data: Awaited<ReturnType<typeof readBoulder>>,
                              sun: ReturnType<typeof sunshine>, ridge: ReturnType<typeof ridgeShadows>): Promise<Layer> {
  const inventory = await canopyData(world);
  const group = new THREE.Group();
  group.name = "Boulder and Chautauqua";
  const beam = new THREE.Color();
  const mask = useGrownTrees ? crownMask() : null;
  const uniforms = {
    ...ridge.uniforms, bough: { value: mask ?? world.photo("bough") },
    beam: { value: beam }, sun: { value: world.sunDirection }, skyLight: sun.skyLight,
  };

  // Split into broad sectors for independent frustum culling. Each buffer
  // stays resident during the drive, with the largest apparent sizes first.
  function batch(records: DataView, kind: "roofs" | "crowns" | "lidar") {
    const trees = kind !== "roofs";
    const model = trees ? canopy : building;
    const material = new THREE.ShaderMaterial({
      uniforms, vertexShader: model.vertexShader, fragmentShader: model.fragmentShader,
    });
    const stride = trees ? 6 : 9;
    const sectors = new Map<number, number[]>();
    for (let k = 0; k < records.byteLength; k += stride) {
      const x = records.getInt16(k,true)*.25, z = records.getInt16(k+2,true)*.25;
      if (kind === "lidar") {
        // The lower switchbacks overlook forest that is inside the lidar
        // corridor but beyond the viewer-centred atlas. Use its measured
        // crowns up to the foothills, well short of the sandstone fins.
        if (x < -1550 || x > 470 || z < 890 || z > 3100 || onLowerCliff(x,z)) continue;
        if (records.getUint8(k+4) < (world.mobile ? 130 : 80)) continue;
        const dx = world.height(x+4,z) - world.height(x-4,z);
        const dz = world.height(x,z+4) - world.height(x,z-4);
        if (dx*dx + dz*dz > 64) continue;
      }
      const sector = Math.floor(x/2048) + 10*Math.floor(z/2048);
      const offsets = sectors.get(sector);
      if (offsets) offsets.push(k);
      else sectors.set(sector,[k]);
    }
    for (const offsets of sectors.values()) {
      const geometry = new THREE.InstancedBufferGeometry();
      const count = Math.ceil(offsets.length * (world.mobile && kind !== "lidar" ? (trees ? .42 : .63) : 1));
      const sites = new Float32Array(count*4), shapes = new Float32Array(count*4);
      const roofs = new Float32Array(trees ? 0 : count*2);
      const bounds = new THREE.Box3();
      const point = new THREE.Vector3();
      for (let i = 0; i < count; ++i) {
        const k = offsets[i];
        const x = records.getInt16(k,true)*.25, z = records.getInt16(k+2,true)*.25;
        const y = world.height(x,z);
        const seed = (Math.imul(x*4,73856093) ^ Math.imul(z*4,19349663)) >>> 0;
        sites.set([x,y,z,seed/4294967296],4*i);
        bounds.expandByPoint(point.set(x,y,z));
        if (kind === "lidar") {
          // Unlike the aerial estimates, trees.bin stores decimetres.
          const w = records.getUint8(k+5)*.1, h = records.getUint8(k+4)*.1;
          shapes.set([w,h,1,world.mobile ? 420 : 700],4*i);
        } else if (trees) {
          const d = records.getUint8(k+5);
          shapes.set([(d & 127)*.25,records.getUint8(k+4)*.25,d >> 7,0],4*i);
        } else {
          const w = records.getUint8(k+4)*.5, d = records.getUint8(k+5)*.5;
          const h = records.getUint8(k+6)*.25, tone = records.getUint8(k+8);
          const rise = tone === 5 ? 7 : (d < 19 || tone === 4) ? Math.min(.24*d,.34*h,4) : 0;
          shapes.set([w,d,h,rise],4*i);
          roofs.set([records.getUint8(k+7)*Math.PI/256,tone],2*i);
        }
      }
      geometry.instanceCount = count;
      geometry.setAttribute("site", new THREE.InstancedBufferAttribute(sites,4));
      geometry.setAttribute("shape", new THREE.InstancedBufferAttribute(shapes,4));
      if (!trees) geometry.setAttribute("roof", new THREE.InstancedBufferAttribute(roofs,2));
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(model.position,3));
      geometry.setIndex(model.index);
      geometry.boundingSphere = bounds.expandByScalar(trees ? 26 : 96).getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(geometry, material);
      if (world.mobile) {
        // Long, nearly flat sectors have oversized bounding spheres.
        // Save their actual survey bounds for the narrow phone view.
        geometry.boundingBox = bounds;
        mesh.renderOrder = trees ? 4 : 2;
      }
      mesh.name = trees ? "Distant crowns" : "Boulder rooflines";
      group.add(mesh);
    }
  }

  batch(data.roofs,"roofs");
  batch(data.crowns,"crowns");
  batch(inventory,"lidar");
  world.scene.add(group);
  const clip = new THREE.Matrix4();
  const frustum = new THREE.Frustum();
  return {
    dispose() { mask?.dispose(); },
    update(_s, rear) {
      beam.copy(sun.direct.color).multiplyScalar(sun.direct.intensity/Math.PI);
      // Beyond the crest the entire basin is hidden by Green Mountain.
      group.visible = world.camera.position.z < 5100;
      if (world.mobile && group.visible) {
        frustum.setFromProjectionMatrix(clip.multiplyMatrices(
          world.camera.projectionMatrix, world.camera.matrixWorldInverse));
        for (const sector of group.children) {
          const box = (sector as THREE.Mesh).geometry.boundingBox!;
          sector.visible = frustum.intersectsBox(box) ||
            !!rear?.views.some(view => view.frustum.intersectsBox(box));
        }
      }
    },
  };
}
