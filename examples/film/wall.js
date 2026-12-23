// The wall: one card for every frame of the film. The cards fly in exactly as six browsers delivered the frames in a real render.
import * as THREE from 'three';
import { BODY, COLOURS, roundedRect } from './browsers.js';
import { chance, mix, ramp, settle, smooth } from './motion.js';

export const WALL = { x: 0, y: 4.42, z: -2.2, header: { x: 6.1, y: 3 }, word: 0.42 }; // header and word are measured from the middle
const [COLUMNS, ROWS] = [40, 30]; // the same as in frames.webp
const [STEP_X, STEP_Y] = [0.316, 0.17775];
const CARD = { width: 0.29, height: 0.163, depth: 0.02 };
export const FLIGHT = 0.42; // seconds from the browser to the wall
// A card starts this long before its frame was delivered. It slows down at the end, so it is as good as there when it is counted.
export const LEAD = 0.29;
const COUNT = COLUMNS * ROWS;

const WORD_COLOURS = [0, 0, 1, 1, 2, 2, 3, 4, 4, 5]; // of the ten letters
const colours = COLOURS.map((colour) => new THREE.Color(colour));

// A word made of `count` cells with the shape of a card: where they are, and to which letter they belong.
function letters(word, count) {
  const [width, height, baseline, size] = [1240, 260, 200, 200];
  const pen = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true });
  Object.assign(pen, { font: `700 ${size}px Geist`, fillStyle: '#fff' });
  const left = (width - pen.measureText(word).width) / 2;
  pen.fillText(word, left, baseline);
  const { data } = pen.getImageData(0, 0, width, height);
  const ends = [...word].map((_, i) => left + pen.measureText(word.slice(0, i + 1)).width);

  // How much of each cell the letters cover. A line of cells stands exactly on the baseline.
  const cover = (step) => {
    const high = step * 0.5625;
    const cells = [];
    for (let y = baseline % high; y + high <= height; y += high) {
      for (let x = 0; x + step <= width; x += step) {
        let [sum, samples] = [0, 0];
        for (let v = Math.round(y); v < Math.round(y + high); v++)
          for (let u = Math.round(x); u < Math.round(x + step); u++, samples++) sum += data[(v * width + u) * 4 + 3];
        const middle = x + step / 2;
        cells.push({ covered: sum / samples / 255, x: middle, y: y + high / 2, letter: ends.findIndex((end) => middle < end) });
      }
    }
    return cells.filter(({ covered }) => covered > 0.45);
  };
  let step = 14;
  let cells = cover(step);
  while (cells.length < count) cells = cover((step -= 0.1));
  cells = cells.sort((a, b) => b.covered - a.covered).slice(0, count);
  const unit = 10.8 / (width - 2 * left); // width of the word on the wall
  return {
    step: step * unit,
    cells: cells
      .sort((a, b) => a.letter - b.letter || a.x - b.x || a.y - b.y)
      .map((cell) => ({ ...cell, x: (cell.x - width / 2) * unit, y: (baseline - size * 0.27 - cell.y) * unit })),
  };
}

export class Wall {
  constructor(run, pictures) {
    this.run = run;
    this.root = new THREE.Group();
    const add = (geometry, material) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      this.root.add(mesh);
      return mesh;
    };
    const matt = (color, options) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.85, specularIntensity: 0.25, envMapIntensity: 0.35, ...options });
    const slab = (width, height, radius, depth, bevel) =>
      new THREE.ExtrudeGeometry(roundedRect(width, height, radius), { depth, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 10 });

    // The board is a window too.
    const [width, height, header] = [COLUMNS * STEP_X + 0.4, ROWS * STEP_Y + 0.4, 0.78];
    add(slab(width, height + header, 0.2, 0.12, 0.03), matt('#141920')).position.set(0, header / 2, -0.2);

    // Empty places, then the cards.
    const flat = new THREE.ShapeGeometry(roundedRect(CARD.width, CARD.height, 0.022), 3);
    const places = new THREE.InstancedMesh(flat, matt('#28303b', { transparent: true }), COUNT);
    for (let i = 0; i < COUNT; i++) places.setMatrixAt(i, new THREE.Matrix4().makeTranslation(...Wall.place(i), -0.046));
    places.receiveShadow = true;
    this.root.add(places);
    this.places = places;

    const geometry = new THREE.ExtrudeGeometry(roundedRect(CARD.width, CARD.height, 0.022), { depth: CARD.depth, bevelEnabled: false, curveSegments: 3 });
    geometry.translate(0, 0, -CARD.depth / 2);
    const cells = new Float32Array(COUNT * 2);
    for (let i = 0; i < COUNT; i++) cells.set([i % COLUMNS, Math.floor(i / COLUMNS)], i * 2);
    geometry.setAttribute('cell', new THREE.InstancedBufferAttribute(cells, 2));
    this.cards = new THREE.InstancedMesh(geometry, Wall.cardMaterial(pictures), COUNT);
    this.cards.castShadow = this.cards.receiveShadow = true;
    this.cards.frustumCulled = false;
    this.root.add(this.cards);
    this.inOrder = [...run.at].sort((a, b) => a - b);
    this.prepare();
  }

  static place(i) {
    return [((i % COLUMNS) - (COLUMNS - 1) / 2) * STEP_X, ((ROWS - 1) / 2 - Math.floor(i / COLUMNS)) * STEP_Y];
  }

  // The front of a card has the colour of its browser, the back shows the frame.
  static cardMaterial(pictures) {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.45 });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.pictures = { value: pictures };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 cell; varying vec2 vCell; varying float vBack;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vCell = (cell + vec2(0.5 - position.x / ${CARD.width.toFixed(4)}, 0.5 - position.y / ${CARD.height.toFixed(4)}) * 0.98 + 0.01) / vec2(${COLUMNS}.0, ${ROWS}.0);
          vBack = step(normal.z, -0.5);`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D pictures; varying vec2 vCell; varying float vBack;')
        .replace(
          '#include <color_fragment>',
          '#include <color_fragment>\nvec3 frame = texture2D(pictures, vCell).rgb;\nframe = mix(frame / 12.92, pow((frame + 0.055) / 1.055, vec3(2.4)), step(0.04045, frame));\ndiffuseColor.rgb = mix(diffuseColor.rgb, frame * 0.2, step(0.5, vBack));',
        )
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += frame * 0.86 * step(0.5, vBack);');
    };
    return material;
  }

  // Everything about the cards that does not change. The font has to be there when this is called.
  prepare() {
    const { at, by } = this.run;
    this.plan = Array.from({ length: COUNT }, (_, i) => {
      const [x, y] = Wall.place(i);
      const turns = (i % COLUMNS) * 0.017 + Math.floor(i / COLUMNS) * 0.006;
      return { x, y, a: chance(i), b: chance(i + 0.31), c: chance(i + 0.77), landing: at[i] / 100, browser: Number(by[i]), turns };
    });
    // Each card gets a place in the word. Those of one browser stay together, and letters that they do not quite fill take
    // the colour of the letter on the way.
    const { cells, step } = letters('frameswarm', COUNT);
    this.wordScale = (step * 0.94) / CARD.width;
    const byBrowser = [...this.plan.keys()].sort((a, b) => Number(by[a]) - Number(by[b]) || (a % COLUMNS) - (b % COLUMNS) || a - b);
    byBrowser.forEach((card, i) => {
      const { x, y, letter } = cells[i];
      Object.assign(this.plan[card], { wordX: x, wordY: y + WALL.word, leaves: 0.1 * this.plan[card].a + 0.03 * (x + 5.4), colour: WORD_COLOURS[letter] });
    });
  }

  arrived(seconds) {
    let low = 0;
    for (let high = COUNT; low < high;) {
      const middle = (low + high) >> 1;
      if (this.inOrder[middle] / 100 <= seconds) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  // `seconds` since the render began, `flip` and `word` in seconds since these moves began, `from` where the browsers are.
  update(seconds, flip, word, from) {
    this.places.material.opacity = 1 - smooth(ramp(word, 0.2, 1));
    const [position, euler, turn, scale, matrix] = [new THREE.Vector3(), new THREE.Euler(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Matrix4()];
    const paint = new THREE.Color();
    this.plan.forEach(({ x, y, a, b, c, landing, browser, turns, wordX, wordY, leaves, colour }, i) => {
      const way = settle(ramp(seconds, landing - LEAD, landing - LEAD + FLIGHT));
      let size = way > 0 ? 1 : 0;
      position.set(x, y, 0);
      euler.set(0, 0, 0);
      if (way > 0 && way < 1) {
        // From the slot of the browser towards us, and to its place: in an arc if that is low, else from below.
        const [startX, startY] = [from[browser].x + (a - 0.5) * 0.5 - WALL.x, from[browser].y + BODY.legs + BODY.height - WALL.y];
        const [p, q, r] = [(1 - way) ** 2, 2 * way * (1 - way), way * way];
        position.set(
          startX * p + mix(startX, x, 0.3) * q + x * r,
          startY * p + (y + mix(1.3, -1.6, (y + 2.6) / 5.2) + 0.3 * b) * q + y * r,
          -WALL.z * p + (1.8 + 0.4 * c) * q,
        );
        euler.set((1 - way) * -1.5, (1 - way) * (a - 0.5) * 0.8, (1 - way) * (0.5 * Math.sign(x - startX) + (c - 0.5) * 0.6));
        size = mix(0.4, 1, ramp(way, 0, 0.3)) * (1 + 0.25 * Math.sin(way * Math.PI));
      } else if (size) position.z = 0.05 * Math.exp(-(seconds - landing + LEAD - FLIGHT) * 12);

      const half = smooth(ramp(flip, turns, turns + 0.5));
      euler.y += half * Math.PI;
      position.z += 0.16 * Math.sin(half * Math.PI);

      const move = smooth(ramp(word, leaves, leaves + 0.7));
      if (move > 0) {
        const swirl = Math.sin(move * Math.PI);
        const turned = Math.min(1, move * 3); // the coloured side comes to the front first
        position.x = mix(position.x, wordX, move) + swirl * (b - 0.5) * 0.5;
        position.y = mix(position.y, wordY, move) + swirl * (0.2 + 0.4 * c);
        position.z += swirl * (0.5 + 0.5 * a);
        euler.y = turned < 1 ? euler.y + turned * Math.PI : 0;
        euler.z += swirl * (c - 0.5) * 0.8;
        size = mix(size, this.wordScale, turned);
      }
      this.cards.setColorAt(i, paint.copy(colours[browser]).lerp(colours[colour], move));
      if (euler.x || euler.y || euler.z) matrix.compose(position, turn.setFromEuler(euler), scale.setScalar(size));
      else matrix.makeScale(size, size, size).setPosition(position);
      this.cards.setMatrixAt(i, matrix);
    });
    this.cards.instanceMatrix.needsUpdate = this.cards.instanceColor.needsUpdate = true;
  }
}
