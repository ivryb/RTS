import * as THREE from "three";

/** The desert's ambient light: its sky, and the light its sand throws back up. */
const SKY_COLOR = 0xfff4e4;
const SAND_COLOR = 0x8b765d;
const SKY_INTENSITY = 1.25;

/**
 * Lights `scene` from the whole sky. Diffuse surfaces get what a hemisphere light of these colors
 * and this intensity gave them, and metal now has a sky and a ground to reflect.
 */
export const addSkyLight = (scene: THREE.Scene, renderer: THREE.WebGLRenderer) => {
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(10, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        sky: { value: new THREE.Color(SKY_COLOR).multiplyScalar(SKY_INTENSITY / Math.PI) },
        sand: { value: new THREE.Color(SAND_COLOR).multiplyScalar(SKY_INTENSITY / Math.PI) },
      },
      vertexShader: "varying vec3 way; void main() { way = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      // Haze brightens the sky toward the horizon; over the whole dome it adds no light.
      fragmentShader: `uniform vec3 sky, sand; varying vec3 way;
        void main() {
          float up = normalize(way).y;
          gl_FragColor = vec4(mix(sand, sky * (1.3 - 0.45 * max(up, 0.0)), smoothstep(-0.06, 0.06, up)), 1.0);
        }`,
    }),
  );
  const generator = new THREE.PMREMGenerator(renderer);
  scene.environment = generator.fromScene(new THREE.Scene().add(dome), 0, 0.1, 20).texture;
  generator.dispose();
  dome.geometry.dispose();
  dome.material.dispose();
};
