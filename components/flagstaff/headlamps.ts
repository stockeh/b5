import * as THREE from "three";

// Local MDT, just before sunset through shortly after sunrise.
export function automaticHeadlights(minutes: number) {
  return minutes >= 18 * 60 + 45 || minutes < 7 * 60 + 35;
}

// Instance batches need the current beam before Three starts its depth
// pass, including on the first frame after a seek. Keep the original,
// horizon-stabilised texel grid on ordinary roads. On a steep bank,
// follow the car just enough to keep the shield inside the cropped map.
export function aimHeadlamp(lamp: THREE.SpotLight, frame: THREE.Matrix4, cropped = true) {
  if (cropped) {
    const m = frame.elements;
    // Limit the local Z/Y ratio of world up. A .18 slope leaves room in
    // the .375 guard for the .025 m normal bias at the .18 m near plane.
    const limit = .18 * m[5];
    const up = lamp.shadow.camera.up;
    up.setFromMatrixColumn(frame, 2).multiplyScalar(THREE.MathUtils.clamp(m[9], -limit, limit) - m[9]);
    up.y += 1;
  }
  lamp.updateWorldMatrix(false, false);
  lamp.target.updateWorldMatrix(false, false);
  lamp.shadow.updateMatrices(lamp);
}

// The two dipped beams share one perspective depth map at the nose.
// This keeps the road material within the WebGL 2 sampler budget while
// letting trunks, terrain and guardrails cut off the spill behind them.
export function headlamps(model: THREE.Group, mobile: boolean) {
  // Valeo D2S projectors. Balance the white arc against warm pavement
  // in the night exposure. The cone only bounds the two optical profiles.
  const lamp = new THREE.SpotLight(0xe5f2ff, 0, 110, .79, .38, 2);
  lamp.position.set(-2.12, .637, 0);
  lamp.target.position.set(-22.12, .637, 0);
  lamp.castShadow = true;
  lamp.shadow.mapSize.setScalar(mobile ? 512 : 1024);
  if (mobile) {
    // The shield cuts the beam off just above horizontal. Keep a 96-row
    // guard above the centre for normal bias and PCF, and every row below.
    // Compensate for SpotLightShadow's aspect scaling so the cropped
    // projection still has the exact texel pitch of the 512-square map.
    lamp.shadow.mapSize.y = 352;
    lamp.shadow.aspect = 352 / 512;
    lamp.shadow.camera.setViewOffset(512, 512, 0, 160, 512, 352);
  }
  lamp.shadow.camera.near = .18;
  lamp.shadow.bias = -.00006;
  lamp.shadow.normalBias = .025;
  lamp.shadow.radius = 1.1;
  lamp.shadow.autoUpdate = false;
  lamp.shadow.needsUpdate = true;
  // Low-mounted rear lamps spill a little light on the road and
  // nearby barriers. The white reversing bulbs override the red glow.
  const rear = new THREE.SpotLight(0xff2310, 0, 5.6, 1.28, .72, 2);
  rear.position.set(2.32, .69, 0);
  rear.target.position.set(3.45, .16, 0);
  model.add(lamp, lamp.target, rear, rear.target);
  return {
    lamp,
    update(enabled: boolean, braking: boolean, reverse: boolean) {
      const level = Number(enabled);
      lamp.intensity = level * 20000;
      rear.color.setHex(reverse ? 0xffe6c5 : 0xff2410);
      rear.intensity = reverse ? 5.4 : (braking ? 1.5 : .29 * level);
      if (level > 0) lamp.shadow.needsUpdate = true;
      return level;
    },
    dispose() { lamp.shadow.dispose(); },
  };
}

// Slopes from each projector in the moving car frame (-X ahead, -Z right).
// The US Valeo shield has a short step up to a second shelf on the right.
// Both lenses project this pattern, with a little diffusion at the cutoff.
export const dippedBeams = /* glsl */ `
  uniform mat4 lampFrame;
  float lowBeam(vec3 p, float side) {
    vec2 angle = vec2(side * .571 - p.z, p.y) / max(.01, -p.x);
    float shoulder = smoothstep(.0, .035, angle.x);
    float cut = -.011 + .014 * shoulder;
    float edge = 1. - smoothstep(cut - .004, cut + .004, angle.y);
    if (edge == 0.) return 0.;
    // Concentrate the arc just under the shield for reach. The wider
    // reflector fill lights the verges without washing out the near road.
    vec2 arc = (angle - vec2(.025, -.022 + .006*shoulder)) * vec2(6.,40.);
    vec2 lane = (angle - vec2(.04,-.04)) * vec2(3.,21.);
    vec2 fill = (angle - vec2(.05,-.054)) * vec2(1.8,7.3);
    return edge * (.75*exp(-dot(arc,arc)) + .21*exp(-dot(lane,lane)) + .04*exp(-dot(fill,fill)));
  }
` + THREE.ShaderChunk.lights_pars_begin.replace(
  "if ( spotAttenuation > 0.0 )",
  // Skip both projector profiles past the lamp's cutoff, and most rear
  // light calculations outside the 5.6 m pool behind the vehicle.
  `if ( spotLight.color.r > 0.0 && spotAttenuation > 0.0 &&
        (spotLight.distance == 0. || dot(lVector,lVector) < spotLight.distance * spotLight.distance) )`,
).replace(
  "light.color = spotLight.color * spotAttenuation;",
  `
    vec3 p = -lVector * mat3(viewMatrix * lampFrame);
    float profile = spotLight.distance < 6. ? 1. : lowBeam(p,-1.) + lowBeam(p,1.);
    light.color = spotLight.color * spotAttenuation * profile;
  `,
);
