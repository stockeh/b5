import * as THREE from "three";
import { crownLightMaterial } from "./trees-canopy-shading";

// Relightable impostors. Beside the colour atlas, a half-resolution
// atlas stores the directional part of each crown's fitted sun
// visibility in the billboard frame, so distant trees light up mass by
// mass from the live sun direction.

type Form = { bark: THREE.BufferGeometry; sprays: THREE.BufferGeometry };

export function bakeCrownLight(renderer: THREE.WebGLRenderer, forms: Form[], profiles: number, unit: number,
                               map: THREE.Texture) {
  const leaf = crownLightMaterial(map);
  const n = forms.length;
  const target = new THREE.WebGLRenderTarget(unit * 12 * n, unit * 16 * profiles, {
    generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
  });
  const scene = new THREE.Scene();
  const lens = new THREE.OrthographicCamera(0, 12 * n, 16 * profiles - 2, -2, 1, 40);
  lens.position.z = 20;
  // Wood takes the neutral value.
  const bark = new THREE.ShaderMaterial({
    vertexShader: "void main(){ gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }",
    fragmentShader: "void main(){ gl_FragColor = vec4(.5,.56,.6,1.); }",
  });
  for (let row = 0; row < profiles; row++) for (let i = 0; i < n; i++) {
    const wood = new THREE.Mesh(forms[i].bark, bark), crown = new THREE.Mesh(forms[i].sprays, leaf);
    wood.position.set(i * 12 + 6, row * 16, 0);
    crown.position.copy(wood.position);
    wood.rotation.y = crown.rotation.y = row * 2 * Math.PI / profiles;
    scene.add(wood, crown);
  }
  const prior = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(scene, lens);
  renderer.setRenderTarget(prior);
  renderer.setClearColor(clear, alpha);
  bark.dispose(); leaf.dispose();
  return target;
}

export const crownLightPars = "uniform sampler2D crownTransfer;\n";

// Replaces crownFragment. vCrownLight.xyz is the sun in the billboard frame.
export const crownRelight = /* glsl */ `
    vec2 pick = vec2(0., vProfiles.z < .5 ? vProfiles.x : vProfiles.y);
    vec4 transfer = texture2D(crownTransfer, vMapUv + pick, .5);
    vec3 lobe = transfer.a > .02 ? (transfer.rgb / transfer.a - .5) * 2. : vec3(0., .12, .2);
    float clump = smoothstep(.012,.075,rgb.g);
    // The constant term follows the occlusion baked into the colour.
    float vis = saturate(.12 + .42*clump + 1.25*dot(lobe, vCrownLight.xyz));
    float rim = saturate(-vCrownLight.z);
    float glow = rim*rim*rim*(.25+.75*clump)*(1.-.3*crown.a);
    float sun = smoothstep(-7.,-1.,vTreeSun.x) * (.6+.4*top)
              * clamp(.1 + .64*vis*(.55+.7*clump) + .16*glow, .04, 1.1);
    vec3 sky = diffuse*vec3(.95,1.,1.1)*(.9+.32*clump)*(1.+.15*vTreeSun.z);
    diffuseColor.rgb *= rgb * (sky + treeLight*sun*(1.+.25*vTreeSun.z));
  `;
