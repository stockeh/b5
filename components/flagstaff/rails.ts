import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import inventory from "../../public/flagstaff/rails.json";
import { trimRoadside } from "./roadside-visibility";
import { reflectiveSheet } from "./signs";
import { roadBank } from "./road-bank";
import { gradeRoad } from "./terrain-grade";
import { roadsideRealism, chamferBox } from "./roadside-finish";
import { boltHead, postBlock, bracketBlock, ashlarBlock } from "./roadside-rails";
import { retroSheet } from "./roadside-signs";
import { rootOcclusion } from "./forest-shadows";
import { trailheads } from "./trailheads";
import type { Layer, World } from "./world";

type Span = (typeof inventory)[number];
type Section = [number, number, number][]; // outward, up, relative albedo

// Timber and steel use the same UVs for every channel of their respective
// packed scans. Keep Three's diffuse and specular occlusion with one read.
const packedAO = THREE.ShaderChunk.aomap_fragment.replace(
  "texture2D( aoMap, vAoMapUv ).r", "texelRoughness.r",
);

// Folded lips, two crests and the recessed bolt channel of a 310 mm W-beam.
const steel: Section = [
  [.075,.298,.45], [.061,.298,.66], [.01,.348,1.05], [0,.362,1.2],
  [0,.38,1], [.01,.396,.92], [.066,.44,.67], [.068,.464,.58],
  [.01,.508,1], [0,.524,1.15], [0,.542,1.17], [.01,.556,1.06],
  [.061,.608,.98], [.075,.608,.76],
];
const concrete: Section = [
  [0,-.55,.18], [0,-.057,.47], [0,.029,.63], [.006,.04,.69],
  [.151,.275,.84], [.156,.289,.79], [.224,.642,.94], [.226,.653,1.12],
  [.247,.675,1.07], [.251,.675,.91], [.431,.675,.93], [.452,.653,.9], [.515,-.55,.54],
];

function profile(world: World, path: THREE.CatmullRomCurve3, side: number, section: Section, panelLength?: number) {
  const positions: number[] = [], colors: number[] = [], uvs: number[] = [], triangles: number[] = [];
  const length = path.getLength();
  const panels = panelLength ? Math.ceil(length / panelLength) : 1;
  // Match the metre spacing of the survey on phones. Keep both crests
  // and the folded edges of the steel, even around a flared turnout.
  const spacing = world.mobile && section === steel ? 1 : .65;
  const steps = Math.ceil(length / panels / spacing);
  const n = section.length;
  // Unroll the sheet before applying the scan. Height alone compresses
  // the inclined faces and collapses both horizontal returns to a line.
  const rolled = [0];
  for (let j = 1; section === steel && j < n; j++) {
    const [d,h] = section[j], [prevD,prevH] = section[j-1];
    rolled.push(rolled[j-1] + Math.hypot(d-prevD, h-prevH));
  }
  const caps = panelLength ? THREE.ShapeUtils.triangulateShape(
    section.map(([d,h]) => new THREE.Vector2(d,h)),[],
  ) : [];
  function ring(t: number, tone: number, join: boolean, cap = false) {
    const p = path.getPointAt(t);
    const tangent = path.getTangentAt(t);
    const across = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize().multiplyScalar(side);
    for (let j = 0; j < n; j++) {
      const [d, h, shade] = section[j];
      positions.push(p.x + across.x*d, p.y+h, p.z + across.z*d);
      // Mineral staining gathers along the foot and at expansion joints.
      const damp = panelLength ? (1-THREE.MathUtils.smoothstep(h,-.09,.32))*(.9 + .1*Math.sin(t*length*2)) : 0;
      colors.push(shade*tone, shade*tone*(1-.134*damp), shade*tone*(1-.24*damp));
      if (section === steel) uvs.push(t*length, rolled[j]);
      // Unfold the 180 mm crown, keeping the face in height coordinates.
      else if (panelLength) uvs.push(cap ? -d : t*length, cap ? h : h + THREE.MathUtils.clamp(d-.251,0,.18));
      else uvs.push(t*length / 2.2, h / 2.2 + .07*Math.sin(t*length/4));
      if (join && j) {
        const k = positions.length/3-1;
        if (side > 0) triangles.push(k-n-1,k-n,k, k-n-1,k,k-1);
        else triangles.push(k-n-1,k,k-n, k-n-1,k-1,k);
      }
    }
  }
  // Separate cast sections have a small expansion joint and flat end
  // faces. Duplicate the rings at the ends to keep those normals sharp.
  for (let i = 0; i < panels; i++) {
    const a = i/panels + (i ? .008/length : 0);
    const b = (i+1)/panels - (i+1 < panels ? .008/length : 0);
    const tone = panelLength ? .91 + .09*Math.sin(i*9.88) : 1;
    for (let j = 0; j <= steps; j++) {
      const seam = j === 0 || j === steps;
      ring(a+(b-a)*j/steps,tone*(panelLength && seam ? .82 : 1),j > 0);
    }
    if (panelLength) {
      for (const t of [a,b]) {
        const k = positions.length/3;
        ring(t,.58*tone,false,true);
        for (const [u,v,w] of caps) {
          if ((side > 0) === (t === a)) triangles.push(k+u,k+v,k+w);
          else triangles.push(k+u,k+w,k+v);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(triangles);
  g.computeVertexNormals();
  return g;
}

// Rail chainages and sides come from Boulder County. The normal roadway
// uses its graded shoulder. Preserve flared ends around the gravel pullouts.
function barrierPath(world: World, span: Span) {
  const {start, end, side, offsets} = span;
  const ground = gradeRoad(world);
  const points = [];
  const count = Math.ceil(end - start);
  for (let i = 0; i <= count; i++) {
    const s = start + (end - start) * i/count;
    const p = world.sample(s);
    let d = 4.11;
    if (offsets) {
      const k = offsets.findIndex(([station]) => station >= s);
      const [b, hi] = offsets[k < 0 ? offsets.length - 1 : k];
      const [a, lo] = offsets[Math.max(0, k - 1)];
      d = Math.max(d, a === b ? hi : THREE.MathUtils.lerp(lo, hi, (s-a)/(b-a)));
    }
    const x = p.x - side*d*p.dz, z = p.z + side*d*p.dx;
    // Sample just inside the edge of the bench, away from the cut face.
    const y = d <= 4.5 ? p.y + roadBank(world,s)*side*d :
      .18 + ground(x+side*p.dz*.5,z-side*p.dx*.5);
    points.push(new THREE.Vector3(x,y,z));
  }
  // Do not fold the steel around every individual stone at a turnout.
  if (offsets) {
    const raw = points.map(p => p.y);
    for (let i = 1; i < count; i++) {
      const before = raw[Math.max(0,i-2)], after = raw[Math.min(count,i+2)];
      points[i].y = (before+2*raw[i-1]+3*raw[i]+2*raw[i+1]+after)/9;
    }
  }
  const path = new THREE.CatmullRomCurve3(points);
  path.arcLengthDivisions = Math.max(100, count*2);
  return path;
}

/** One batch per material, including small fittings at the post stations. */
function instances(geometry: THREE.BufferGeometry, material: THREE.Material) {
  const matrices: THREE.Matrix4[] = [];
  const colors: THREE.Color[] = [];
  return {
    add(p: THREE.Vector3, yaw: number, w: number, h: number, d: number, tone: number, pitch = 0) {
      const matrix = new THREE.Matrix4().makeRotationY(yaw);
      if (pitch) matrix.multiply(new THREE.Matrix4().makeRotationZ(pitch));
      matrix.scale(new THREE.Vector3(w,h,d)).setPosition(p);
      matrices.push(matrix);
      colors.push(new THREE.Color().setScalar(tone));
    },
    mesh() {
      // RoundedBoxGeometry expands each triangle. Reuse the corners of
      // its bevels in every instance, preserving hard normals and UVs.
      const indexed = geometry.index ? geometry : mergeVertices(geometry, 1e-7);
      const mesh = new THREE.InstancedMesh(indexed, material, matrices.length);
      matrices.forEach((m,i) => {
        mesh.setMatrixAt(i,m);
        mesh.setColorAt(i,colors[i]);
      });
      return mesh;
    },
  };
}

// Only the transforms and per-instance tones change between spans.
// Share the indexed hardware, timber scan and finishes along the route.
function guardrailHardware(world: World) {
  const real = roadsideRealism(world);
  const wood = new THREE.MeshStandardMaterial({
    color: new THREE.Color(1.62,1.06,.69), roughness: .95, map: world.texture("timber","color"),
    normalMap: world.texture("timber","normal"), normalScale: new THREE.Vector2(.81,.81),
    aoMap:world.texture("timber","arm"), roughnessMap:world.texture("timber","arm"), vertexColors:true,
  });
  // At driving distance the 4 mm bevels cover less than a phone pixel.
  // Keep a middle ring for the change in tone above the buried foot.
  const timber = world.mobile ? new THREE.BoxGeometry(1,1,1,1,2,1) : real ? postBlock() : new RoundedBoxGeometry(1,1,1,1,.028);
  const uv = timber.getAttribute("uv");
  const grain = new Float32Array(uv.count*3);
  for (let i = 0; i < uv.count; i++) {
    const h = timber.getAttribute("position").getY(i);
    const shade = .42+.58*THREE.MathUtils.smoothstep(h,-.29,.145);
    grain.set([shade,shade,shade],i*3);
    const end = Math.abs(timber.getAttribute("normal").getY(i)) > .8;
    uv.setXY(i, .025+uv.getX(i)*.14, uv.getY(i)*(end ? .13 : .80));
  }
  timber.setAttribute("color",new THREE.BufferAttribute(grain,3));
  // The timber scan has five separate boards. Use one continuous strip
  // per upright. Stay inside the gaps and below the photographed screws.
  wood.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace("#include <uv_vertex>", `
      float board = floor(5.*fract(dot(instanceMatrix[3].xz,vec2(.761,.317))));
      vMapUv = uv + vec2(.2*board,0.);
      vNormalMapUv = vRoughnessMapUv = vAoMapUv = vMapUv;
    `);
    shader.fragmentShader = shader.fragmentShader.replace("#include <aomap_fragment>", packedAO);
  };
  const post = timber.index ? timber : mergeVertices(timber, 1e-7);
  // Put the equator in the plane of the beam. Both faces retain a
  // round fastener silhouette without extra rings through the steel.
  // Untextured plating can also share both poles and the UV seam.
  const dome = world.mobile
    ? new THREE.SphereGeometry(1,6,2).rotateX(Math.PI/2)
    : new THREE.SphereGeometry(1,8,5);
  const bolt = mergeVertices(real && !world.mobile ? boltHead() : dome.deleteAttribute("uv"), 1e-7);
  const plating = new THREE.MeshStandardMaterial({color:0x8b7461, metalness:.68, roughness:.54});
  const reflector = new THREE.BoxGeometry();
  const lens = real ? retroSheet(world, {color:0xfffdf1, emissive:0x686154}) : reflectiveSheet({color:0xfffdf1, roughness:.34, emissive:0x686154});
  // The shared mobile box supplies UVs to the lens. Only the separate
  // desktop bracket can share its untextured bevels across those seams.
  const clip = world.mobile ? reflector : real ? bracketBlock() :
    mergeVertices(new RoundedBoxGeometry(1,1,1,1,.052).deleteAttribute("uv"), 1e-7);
  const zincClip = new THREE.MeshStandardMaterial({color:0x85857c, roughness:.65, metalness:.25});
  const rustClip = new THREE.MeshStandardMaterial({color:0x694433, roughness:.65, metalness:.25});
  return (zinc: boolean) => ({
    posts: instances(post, wood),
    bolts: instances(bolt, plating),
    fittings: instances(clip, zinc ? zincClip : rustClip),
    reflectors: instances(reflector, lens),
  });
}

function guardrail(
  world: World, path: THREE.CatmullRomCurve3, span: Span, group: THREE.Group,
  hardware: ReturnType<typeof guardrailHardware>,
) {
  const { side, start } = span;
  const length = path.getLength();
  const arm = world.texture("rust","arm");
  // Light, galvanized runs in the descent at 4:08, 6:11, 8:13 and
  // 9:16. Retain the brown weathering steel on the lower cliff traverse.
  const zinc = [1502,2163,3259,4274].includes(Math.round(start));
  const count = Math.max(1,Math.round((length-.4)/1.905));
  const metal = new THREE.MeshStandardMaterial({
    color: zinc ? 0xb4b6b4 : new THREE.Color(1,1.08,1.36),
    metalness: zinc ? .52 : .09, roughness: (zinc ? .73 : .94) - .23*world.wetness.value,
    side: THREE.DoubleSide, vertexColors: true,
    map: zinc ? null : world.texture("rust","color"), roughnessMap: arm, aoMap: arm,
    normalMap: world.texture("rust","normal"), normalScale: new THREE.Vector2().setScalar(zinc ? .73 : .93),
  });
  metal.onBeforeCompile = shader => {
    shader.uniforms.splice = { value: new THREE.Vector2(2 * (length - .4) / count, length - .2) };
    // Keep a metric frame on the unfolded sheet for the hardware. Offset
    // the rust and zinc grain independently of the punched holes.
    shader.vertexShader = "varying vec2 vSteel;\n" + shader.vertexShader.replace(
      "#include <uv_vertex>", `
      vSteel = uv;
      #ifdef USE_MAP
        vec2 scan = uv / vec2(2.2,1.48);
      #else
        // The fresh coating shows a finer grain than the oxide patches.
        vec2 scan = uv / vec2(.48,.38);
      #endif
      scan.y += .09 + .08*sin(uv.x*.25);
      vNormalMapUv = vRoughnessMapUv = vAoMapUv = scan;
      #ifdef USE_MAP
        vMapUv = scan;
      #endif
    `);
    if (world.mobile) {
      shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `
        #include <project_vertex>
        // At a few pixels per 16 cm rib the ridges alternate between
        // highlights and shadow from one frame to the next. Converge
        // toward the broad face, keeping some sky light on the top folds.
        float distant = smoothstep(11., 38., -mvPosition.z / projectionMatrix[1][1]);
        vec3 up = viewMatrix[1].xyz;
        vNormal += up * (distant * (.14 - .8 * dot(up, vNormal)));
        vColor.rgb = mix(vColor.rgb, vec3(.94), .8 * distant);
      `);
    }
    shader.fragmentShader = "uniform vec2 splice; varying vec2 vSteel;\n" + shader.fragmentShader.replace(
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
      // The crest flats are at 110 and 335 mm on the unfolded sheet.
      // Raised zinc catches the light, oxide builds up in the pits.
      float grain = clamp(5.8*(texelRoughness.b-.5) + .74*(texelRoughness.g-.78),-.30,.27);
      float along = vSteel.x, arc = vSteel.y;
      vec2 span = fwidth(vSteel);
      float crest = abs(abs(arc-.2225)-.1125);
      float exposed = (1.-smoothstep(.005,.028,crest))*(1.-smoothstep(.012,.052,span.y));
      // Adjacent lengths age separately, with the step under each lap.
      float panel = max(0.,floor((along-.358)/splice.x));
      float age = (fract(.618*panel+.123*splice.y)-.5)*(1.-smoothstep(.10,.63,span.x));
      roughnessFactor += .07*age - exposed * (.084 + .15*grain);
      #ifndef USE_MAP
        diffuseColor.rgb *= 1. + grain + .10*exposed - .08*age;
      #else
        diffuseColor.rgb *= 1. + .45*grain + .13*exposed - .18*age;
      #endif

      // Seat the central fixing in the channel. Every second post has
      // two further rows of four domed bolts and a 158 mm lap beyond.
      float offset = (fract((along-.2)/splice.x+.5)-.5)*splice.x;
      float post = min(abs(offset), .5*splice.x-abs(offset));
      float resolved = 1.-smoothstep(.015,.10,max(span.x,span.y));
      float seat = 1.-smoothstep(.019,.056,length(vec2(post,arc-.223)));
      if (abs(offset)<.30 && along>.5 && along<splice.y-.30) {
        float row = abs(abs(offset)-.082)-.033;
        float flange = 1.-smoothstep(.012,.035,length(vec2(row,crest)));
        seat = max(seat,flange);
        float joint = abs(offset-.158);
        float lap = (1.-smoothstep(.004,.018+span.x,joint)) * (.012/(.012+span.x));
        diffuseColor.rgb *= 1.-.78*lap;
      }
      float splash = (1.-smoothstep(.025,.17,arc)) * (.12-.32*grain);
      diffuseColor.rgb *= (1.-splash*vec3(.70,.89,1.))*(1.-.54*resolved*seat);
      roughnessFactor += .069*resolved*seat + .12*splash;`,
    ).replace("#include <aomap_fragment>", packedAO);
  };
  group.add(new THREE.Mesh(profile(world,path,side,steel),metal));
  const { posts, bolts, fittings, reflectors } = hardware(zinc);
  for (let i = 0; i <= count; i++) {
    const t = (.2+(length-.4)*i/count)/length;
    const p = path.getPointAt(t);
    const tangent = path.getTangentAt(t);
    const yaw = Math.atan2(-tangent.z,tangent.x);
    const point = (d: number, h: number, along = 0) => new THREE.Vector3(
      p.x + side*d*Math.sin(yaw), p.y+h, p.z + side*d*Math.cos(yaw),
    ).addScaledVector(tangent,along);
    const base = point(.177, -.03);
    posts.add(base, yaw, .157, 1.31, .207, .92+.18*Math.cos(i*7.3));
    rootOcclusion(world).post(base.x, base.z, .43);
    bolts.add(point(.055, .452), yaw, .022,.022,.019, .94);
    // Eight hot-dip galvanized domed bolts through the overlaps of
    // adjoining W profiles, two pairs on each raised rib.
    if (i > 0 && i < count && i % 2 === 0) {
      const pitch = Math.asin(tangent.y);
      for (const h of [.369,.533]) {
        fittings.add(point(-.002,h,.158),yaw,.009,.048,.004,.48,pitch);
        for (const d of [-.115,-.049,.049,.115]) {
          bolts.add(point(-.003,h,d),yaw,.014,.014,.008,1.14,pitch);
        }
      }
    }
    if (i % 2 === 0 || i === count) {
      fittings.add(point(.082,.606),yaw, .018,.196,.115,.72);
      reflectors.add(point(.082,.651),yaw, .024,.087,.092,1);
    }
    if (i === 0 || i === count) {
      // The exposed ends fold back behind the corrugation.
      const end = point(.078,.452).addScaledVector(tangent,i === 0 ? -.2 : .2);
      fittings.add(end,yaw,.072,.317,.196,1);
      for (const h of [.367,.537]) {
        bolts.add(point(-.007,h),yaw,.014,.014,.009,.87);
      }
    }
  }
  const heads = bolts.mesh();
  group.add(posts.mesh(),heads,fittings.mesh(),reflectors.mesh());
  return { metal, heads };
}

function castBarrier(world: World, path: THREE.CatmullRomCurve3, span: Span, group: THREE.Group) {
  const panelLength = 2.16;
  const length = path.getLength();
  const panels = Math.ceil(length/panelLength);
  const marked = span.start >= 6000;
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(3.51,4.32,5.48), vertexColors:true, roughness:.9-.16*world.wetness.value,
    side:THREE.DoubleSide,
    map:world.texture("asphalt","color"), aoMap:world.texture("asphalt","arm"),
    normalMap:world.texture("asphalt","normal"), normalScale:new THREE.Vector2(.23,.23),
  });
  // Independent low-frequency runoff and exposed aggregate. Vertical
  // streaks sample the existing rust scan in metre-scale coordinates.
  material.onBeforeCompile = shader => {
    shader.uniforms.weather = {value:world.texture("rust","color")};
    shader.uniforms.panel = {value:new THREE.Vector2(length/panels, Number(marked))};
    shader.vertexShader = "varying vec2 vCast;\n" + shader.vertexShader.replace(
      "#include <uv_vertex>", `
      // Negative distances map the two exposed end faces separately.
      vCast = uv;
      vMapUv = vec2(abs(uv.x),uv.y)/2.2 + vec2(0.,.07*sin(uv.x*.25));
      vNormalMapUv = vAoMapUv = vMapUv;
    `);
    shader.fragmentShader = "uniform sampler2D weather; uniform vec2 panel; varying vec2 vCast;\n" + shader.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      vec2 uv = vMapUv;
      float rust = texture2D(weather, uv*vec2(.86,.53)).r;
      float runoff = texture2D(weather, uv*vec2(1.91,.117)).r;
      float joint = abs(fract(vCast.x/panel.x+.5)-.5)*panel.x;
      float detail = 1.-smoothstep(.036,.18,fwidth(vCast.x));
      float seam = 1.-smoothstep(.012,.10+.32*runoff,joint);
      float foot = 1.-smoothstep(.03,.37,vCast.y);
      // Paired marker pads trap water above the inclined face. Fade the
      // stains with the fittings, keeping the broad salt band at distance.
      float drip = 1.-smoothstep(.04,.115,abs(joint-.126));
      drip *= panel.y*smoothstep(.09,.50,vCast.y)*(1.-smoothstep(.55,.59,vCast.y));
      float damp = (seam+.61*drip)*detail*step(0.,vCast.x);
      float streak = clamp((runoff-.09)*1.94 + rust*.46 + damp*(.23+runoff) + foot*.11,0.,.73);
      diffuseColor.rgb *= mix(vec3(1.13),vec3(.70,.50,.30),streak)*(1.-.15*damp);`,
    );
  };
  const real = roadsideRealism(world);
  group.add(new THREE.Mesh(profile(world,path,span.side,concrete,panelLength),material));
  // Pairs of amber reflectors either side of each panel seam are visible
  // on both upper switchbacks in the 10:27 and 12:37 frames.
  if (!marked) return;
  const reflectors = instances(
    world.mobile ? new THREE.BoxGeometry() : real ? chamferBox(1,1,1,.11) : new RoundedBoxGeometry(1,1,1,1,.11),
    real ? retroSheet(world, {color:0xf4aa1b, emissive:0x7f4805}) : reflectiveSheet({color:0xf4aa1b, roughness:.39, emissive:0x7f4805}),
  );
  for (let i = 0; i < panels; i++) {
    for (const t of [i/panels+.126/length,(i+1)/panels-.126/length]) {
      const p = path.getPointAt(t), tangent = path.getTangentAt(t);
      const yaw = Math.atan2(-tangent.z,tangent.x);
      p.x += span.side*.19*Math.sin(yaw);
      p.z += span.side*.19*Math.cos(yaw);
      p.y += .55;
      reflectors.add(p,yaw,.18,.08,.033,.94,Math.asin(tangent.y));
    }
  }
  group.add(reflectors.mesh());
}

// Near Gregory Canyon the low parapet is constructed of thin, warm
// sandstone courses, with a poured cap and a darker recessed mortar bed.
function masonry(world: World, path: THREE.CatmullRomCurve3, side: number, group: THREE.Group) {
  const normalMap = world.texture("rock","normal");
  const mortar = new THREE.MeshStandardMaterial({
    color:0x97836b, roughness:.94, vertexColors:true, side:THREE.DoubleSide, normalMap,
  });
  group.add(new THREE.Mesh(profile(world,path,side,[
    [.04,-.42,.44], [.04,.417,.7], [.39,.417,.7], [.39,-.42,.44],
  ]),mortar));
  // Compensate for each scan's linear mean to retain the warm sandstone
  // and the lighter stone dust in the poured cap.
  const real = roadsideRealism(world);
  const stone = new THREE.MeshStandardMaterial({
    color:new THREE.Color(2.35,3.08,3.61), roughness:.94, map:world.texture("rock","color"), normalMap,
    normalScale:new THREE.Vector2(.62,.62),
  });
  const cement = new THREE.MeshStandardMaterial({
    color:new THREE.Color(5.07,5.31,5.30), roughness:.88, map:world.texture("asphalt","color"),
    normalMap:world.texture("asphalt","normal"), normalScale:new THREE.Vector2(.18,.18),
  });
  for (const surface of [stone,cement]) {
    surface.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader.replace("#include <uv_vertex>", `
        // Project continuously over each bevel and pick a different
        // patch for each block, independent of the instance draw order.
        vec3 size = vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));
        vec3 block = position * size;
        vec3 centre = instanceMatrix[3].xyz;
        vec2 phase = fract(.71*centre.xz + centre.y*vec2(.77,1.91));
        vMapUv = vNormalMapUv = phase + .5*(block.xy + block.z*vec2(.36,.84));
      `);
    };
  }
  const blocks = instances(real ? ashlarBlock() : new RoundedBoxGeometry(1,1,1,world.mobile ? 1 : 2,.061),stone);
  const caps = instances(world.mobile ? new THREE.BoxGeometry() : real ? chamferBox(1,1,1,[.01,.12,.02]) : new RoundedBoxGeometry(1,1,1,1,.028),cement);
  const length = path.getLength();
  let seed = 413;
  const rand = () => (seed = seed*16807 % 2147483647)/2147483647;
  let base = -.256;
  for (const h of [.112,.146,.082,.111,.088,.122,.091]) {
    const cap = base > .4;
    for (let s = 0; s < length;) {
      let w = cap ? 1.14 : .27 + rand()*.45;
      if (length - s < w+.18) w = length-s;
      const t = (s+w*.5)/length;
      const p = path.getPointAt(t);
      const tangent = path.getTangentAt(t);
      const yaw = Math.atan2(-tangent.z,tangent.x);
      p.x -= side*tangent.z*.213;
      p.z += side*tangent.x*.213;
      p.y += base+h*.5;
      const pitch = Math.asin(tangent.y);
      if (cap) caps.add(p,yaw,w-.004,h,.51,.9+.1*rand(),pitch);
      else blocks.add(p,yaw+(rand()-.5)*.034,w-.008,h-.007,.4+.054*rand(),.55+.8*rand(),pitch);
      s += w;
    }
    base += h;
  }
  group.add(blocks.mesh(),caps.mesh());
}

export function rails(world: World): Layer {
  const hardware = guardrailHardware(world);
  const real = roadsideRealism(world);
  const steelMaterials: THREE.MeshStandardMaterial[] = [];
  const spans = inventory.map(record => {
    const span = {...record};
    const group = new THREE.Group();
    group.name = "Roadside barrier";
    if (span.type === "Other") {
      // The video shows masonry on the left and a short metal rail
      // on the right after the bend. Leave Gregory Canyon's entrance open.
      if (span.side < 0) span.end = 269;
      else { span.start = 275; span.end = 289; }
    }
    const path = barrierPath(world,span);
    // Offset the beams outward so their road-facing surface follows the
    // fitted spline, including flared ends, openings and the masonry cap.
    const cast = span.type === "Concrete";
    const stone = span.type === "Other" && span.side < 0;
    const radius = cast ? .18 : stone ? .25 : .14;
    const bottom = cast || stone ? -.4 : .295;
    const height = (cast ? .675 : stone ? .49 : .61) - bottom;
    const length = Math.ceil(path.getLength());
    let previous: THREE.Vector3 | undefined;
    for (let i = 0; i <= length; i++) {
      const p = path.getPointAt(i/length), t = path.getTangentAt(i/length);
      const offset = span.side * (radius + (cast ? .1 : stone ? -.04 : 0));
      p.set(p.x-t.z*offset, p.y+bottom, p.z+t.x*offset);
      if (previous) world.collisions.wall(previous,p,radius,height,cast || stone ? .41 : .23,
        cast || stone ? "stone" : "metal",true);
      previous = p;
    }
    let bolts: THREE.InstancedMesh | undefined;
    if (span.type === "Concrete") {
      castBarrier(world,path,span,group);
    } else if (span.type === "Other" && span.side < 0) {
      masonry(world,path,span.side,group);
    } else {
      const rail = guardrail(world,path,span,group,hardware);
      steelMaterials.push(rail.metal);
      bolts = rail.heads;
    }
    for (const part of group.children) {
      if (part instanceof THREE.Mesh) trimRoadside(part, world.mobile ? 256 : 768);
      part.receiveShadow = true;
      // A 28–44 mm fastener is smaller than one mobile sun shadow texel
      // (83 mm). Let the continuous beam cast its silhouette.
      part.castShadow = !(world.mobile || real) || part !== bolts;
    }
    world.scene.add(group);
    return {group, bounds:new THREE.Sphere().setFromPoints(path.points)};
  });
  spans.push(...trailheads(world));
  return {
    update() {
      for (const steel of steelMaterials) steel.roughness = (steel.map ? .94 : .73) - .23*world.wetness.value;
      for (const {group,bounds} of spans) {
        group.visible = bounds.distanceToPoint(world.camera.position) < (world.mobile ? 300 : 640);
      }
    },
  };
}
