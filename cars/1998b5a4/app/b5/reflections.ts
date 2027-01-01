import * as THREE from "three";

// The annular diffuser lights the car and its reflections off camera.
// Dimensions in metres above the surface of the turntable.
const ringHeight = 2.51;
const ringRadius = 1.78;
const halfBand = 0.052;
export const vertexShader = `
  varying vec3 ray;
  void main() {
    ray = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`;

export function lighting(renderer: THREE.WebGLRenderer) {
  const lights = new THREE.Scene();
  const lightbox = new THREE.Mesh(
    new THREE.BoxGeometry(4, 4, 4),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader,
      fragmentShader: `
        varying vec3 ray;
        void main() {
          vec3 d = normalize(ray);
          const float h = ${ringHeight} - .8;
          const float r = ${ringRadius};
          float radial = abs(length(d.xz)*h - d.y*r);
          float band = 1. - smoothstep(-.008, .008, radial - ${halfBand}*d.y);
          // Diffuse return from the sweep and the platform. Integrate the
          // ring's inverse-square falloff around the circle on the floor.
          const float height2 = ${ringHeight} * ${ringHeight};
          float x = .8 * length(d.xz) / max(.08,-d.y);
          float a = x*x + r*r + height2;
          float floorReturn = a*height2 / pow(a*a-4.*r*r*x*x, 1.5);
          float wallReturn = .004 + .006 * exp(-12. * (d.y-.1) * (d.y-.1));
          float bounce = wallReturn + .09*floorReturn*smoothstep(.03,.52,-d.y);
          gl_FragColor = vec4(vec3(23.8,24.,24.4) * (band + bounce), 1.);
        }`,
    }),
  );
  lights.add(lightbox);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const map = pmrem.fromScene(lights);
  pmrem.dispose();
  lightbox.geometry.dispose();
  lightbox.material.dispose();
  return map;
}
