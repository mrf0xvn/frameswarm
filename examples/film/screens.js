// What the browsers show on their screens while they work: their part of the film. Only one of the scenes is drawn at any time.
// Everything else is a still picture from screens.webp, which has three in a row (see STILLS in timeline.js).
import * as THREE from 'three';
import { BODY, COLOURS, SCREEN } from './browsers.js';
import { chance, clamp, ramp, smooth } from './motion.js';
import { SCENES } from './timeline.js';

const vertexShader = 'varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const fragmentShader = `
varying vec2 at;
uniform sampler2D stills, live;
uniform vec2 cell;
uniform vec3 colour;
uniform float isLive, corner, soft, shown, progress;
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec2 q = abs(at - 0.5) * vec2(${SCREEN.width}, ${SCREEN.height}) - vec2(${SCREEN.width / 2}, ${SCREEN.height / 2}) + corner;
  float edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - corner;
  vec2 still = (cell + mix(vec2(0.003), vec2(0.997), vec2(at.x, 1.0 - at.y))) / 3.0;
  vec3 c = isLive > 0.5 ? texture2D(live, at).rgb : toLinear(texture2D(stills, still).rgb);
  c = mix(c, colour, step(at.y, 0.055) * step(at.x, progress));
  c = mix(vec3(0.006, 0.008, 0.012), c, shown); // a dark screen
  c = mix(c, 0.8 - 0.2 * log(max(1.0 - (c - 0.8) / 0.2, 0.002)), step(0.8, c)); // the opposite of shoulder() in film.js
  gl_FragColor = vec4(c, min(shown * 4.0, 1.0) * (1.0 - smoothstep(-soft, 0.0, edge)));
}`;

export class Screens {
  constructor(browsers, stills, T) {
    this.T = T;
    this.meshes = browsers.map((browser, i) => {
      const uniforms = {
        stills: { value: stills },
        live: { value: null },
        cell: { value: new THREE.Vector2() },
        colour: { value: new THREE.Color(COLOURS[i]) },
        ...Object.fromEntries(['isLive', 'corner', 'soft', 'shown', 'progress'].map((name) => [name, { value: 0 }])),
      };
      const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, transparent: true });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.width, SCREEN.height), material);
      browser.body.add(mesh);
      return mesh;
    });
  }

  // `close` says for each browser how much of the picture its screen fills, from 0 to 1. `scene` is the live one.
  update(t, close, scene) {
    this.meshes.forEach((mesh, i) => {
      const { live, cell, isLive, corner, soft, shown, progress } = mesh.material.uniforms;
      const own = SCENES.findIndex(({ browser }) => browser === i);
      isLive.value = own >= 0 && t >= SCENES[own].live[0] && t < SCENES[own].live[1] ? 1 : 0;
      live.value = isLive.value ? scene.texture : null;
      const still = own >= 0 && t >= SCENES[own].live[1] ? 6 + own : own === 2 && t > this.T.dives[0][1] ? 8 : i;
      cell.value.set(still % 3, Math.floor(still / 3));
      shown.value = smooth(ramp(t, this.T.works + i * 0.04, this.T.works + 0.25 + i * 0.04)) * (1 - smooth(ramp(t, 25, 25.3)));
      progress.value = ramp(t, this.T.works + 0.1 + i * 0.05, 10.6 + chance(i) * 1.4) * (1 - ramp(t, 9.3, 9.7));
      // Close up, the screen has to be a plain rectangle in front of its frame, so that the cut to the scene is invisible.
      corner.value = 0.08 * (1 - close[i]);
      soft.value = 1e-5 + 0.004 * (1 - close[i]);
      mesh.position.set(0, SCREEN.y, BODY.depth / 2 + 0.006 + 0.034 * close[i]);
      mesh.visible = shown.value > 0;
    });
  }
}

export const closeness = (distance, aside) => clamp(1 - (Math.log(distance) + Math.abs(aside)) / 0.9);
