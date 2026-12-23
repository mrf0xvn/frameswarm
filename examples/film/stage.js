// The studio: one large soft lamp, a floor that shows nothing but shadows, and a paper background.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const PAPER = '#f7f1e5';
export const INK = '#1b1f24';

export function createStage(renderer) {
  const scene = new THREE.Scene();
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 0.5;

  // Six lamps next to each other light the scene like one large one. That is what makes the shadows soft.
  const LAMPS = 6;
  for (let i = 0; i < LAMPS; i++) {
    const [angle, distance] = [i * 2.4, 4.4 * Math.sqrt((i + 0.5) / LAMPS)];
    const lamp = new THREE.DirectionalLight('#fff1de', 2.35 / LAMPS);
    lamp.position.set(-5.5 + distance * Math.cos(angle), 13, 8.5 + distance * Math.sin(angle));
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(1024, 1024);
    lamp.shadow.radius = 7;
    lamp.shadow.normalBias = 0.02;
    Object.assign(lamp.shadow.camera, { left: -10, right: 10, top: 9, bottom: -9, near: 1, far: 40 });
    scene.add(lamp);
  }

  // ShadowMaterial multiplies the shadows of all lamps. For one large lamp they have to be averaged.
  const shade = new THREE.ShadowMaterial({ color: '#4a3524', opacity: 0.34 });
  shade.onBeforeCompile = (shader) => {
    const mask = THREE.ShaderChunk.shadowmask_pars_fragment
      .replace('float shadow = 1.0;', 'float shadow = 0.0;')
      .replaceAll('shadow *= ', 'shadow += ')
      .replace('return shadow;', 'return shadow / float( NUM_DIR_LIGHT_SHADOWS );');
    shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmask_pars_fragment>', mask);
  };
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 60), shade);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  return scene;
}
