import * as THREE from "three";
import { lighting, vertexShader } from "./reflections";

// Resolve the neutral sweep, rotating plinth and soft
// contact shadows in one pass, including at grazing angles. The platform
// and the tire patches share the car's rigid transform.
export function studio(renderer: THREE.WebGLRenderer, scene: THREE.Scene, bodyFrame: THREE.Matrix4) {
  const environment = lighting(renderer);
  scene.environment = environment.texture;
  const brakes = { value: false };
  const wheelOffset = { value: 0 };
  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(68, 68, 68),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { bodyFrame: { value: bodyFrame }, brakes, wheelOffset },
      vertexShader,
      fragmentShader: `
        varying vec3 ray;
        uniform mat4 bodyFrame;
        uniform bool brakes;
        uniform float wheelOffset;
        float footprint(vec2 p, vec2 size, float blur) {
          vec2 q = max(abs(p) - size, 0.) / blur;
          return exp(-dot(q, q));
        }
        float falloff(float x) { return exp(-x*x); }
        float grain(vec2 p) { return fract(52.982 * fract(dot(p,vec2(.06711,.005837))))-.5; }
        void main() {
          vec3 d = normalize(ray);
          float halo = falloff((d.y+.058)*8.8);
          vec3 color = vec3(.049,.055,.065) + vec3(.166,.18,.207)*halo;
          float noise = grain(gl_FragCoord.xy);

          if (d.y < -.0001) {
            vec2 upper = cameraPosition.xz - d.xz*(cameraPosition.y+.001)/d.y;
            vec2 p = (vec4(upper.x,0.,upper.y,0.) * bodyFrame).xz;
            float r = length(p);
            float aa = clamp(.5*fwidth(r), .001, .2);
            float disc = 1. - smoothstep(2.63-aa, 2.63+aa, r);
            float bevel = falloff((r-2.61)/(.012+aa))*.012/(.012+aa);
            float groove = falloff((r-2.55)/(.006+aa))*.006/(.006+aa);
            float angle = atan(p.y,p.x);
            float seam = falloff(sin(6.*angle)*155.) * smoothstep(2.48,2.57,r);
            float pool = falloff(r*.39);
            vec3 top = vec3(.207,.217,.23) + vec3(.16,.17,.18)*pool;
            top += .024 * cos(2.*angle+.52) * smoothstep(1.,3.,r);
            top += .41*bevel - .14*groove - .08*seam + .01*noise;

            float shade = (1.-.76*footprint(p,vec2(1.62,.5),.52)) *
                          (1.-.52*footprint(p,vec2(1.74,.56),.3));
            if (!brakes || p.x > 0. || p.y < 0.) {
              float center = (p.x < 0. ? .737 : .731) + wheelOffset;
              vec2 hub = vec2(min(abs(p.x+1.35), abs(p.x-1.26)), abs(abs(p.y)-center));
              shade *= (1.-.79*footprint(hub,vec2(.064,.093),.13)) *
                       (1.-.97*footprint(hub,vec2(.052,.091),.028));
            }
            vec2 lower = cameraPosition.xz - d.xz*(cameraPosition.y+.089)/d.y;
            float radius = length(lower);
            // Test the segment between the two planes so the silhouette of
            // the machined rim stays continuous at the ends of the ellipse.
            vec2 segment = lower - upper;
            float along = clamp(-dot(upper,segment) / max(.000001,dot(segment,segment)), 0., 1.);
            float side = length(upper+along*segment);
            float base = 1. - smoothstep(2.63-aa, 2.63+aa, side);
            float recess = falloff(max(0.,radius-2.62)*2.8);
            vec3 floorLight = vec3(.076,.084,.094) + .052 * falloff(radius*.19);
            floorLight *= 1. - .79*recess;
            color = mix(floorLight, color, smoothstep(4.,16.,radius));
            vec3 fascia = vec3(.058,.064,.072) + .25*falloff((radius-2.57)/(.022+aa));
            color = mix(color, fascia, base);
            color = mix(color, top*shade, disc);
          }
          gl_FragColor = vec4(color + noise*.006, 1.);
        }`,
    }),
  );
  shell.renderOrder = 10;
  scene.add(shell);
  return {
    shell,
    brakes,
    wheelOffset,
    dispose() {
      environment.dispose();
      shell.material.dispose();
      shell.geometry.dispose();
    },
  };
}
