// The web page that all six browsers open: one sheet of paper falls down, becomes six, and each drops into a browser.
import * as THREE from 'three';
import { pictureGeometry } from './browsers.js';
import { mix, ramp, slowFastSlow, smooth } from './motion.js';
import { INK } from './stage.js';

const SIZE = { width: 1.02, height: 1.3 };
const LARGE = 1.35; // before it splits

function print() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 510, height: 650 });
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fffdf8';
  pen.fillRect(0, 0, 510, 650);
  pen.fillStyle = INK;
  pen.font = '700 62px Geist';
  pen.fillText('index.html', 46, 104);
  // Lines of code: [left, width, colour] for every word.
  const grey = '#d8d2c6';
  const code = [
    [
      [0, 150, '#a77bf3'],
      [165, 110, grey],
    ],
    [
      [40, 130, '#4f9cf9'],
      [185, 200, grey],
    ],
    [
      [40, 90, '#2fc6a5'],
      [145, 150, '#f0558a'],
    ],
    [[80, 240, grey]],
    [[80, 170, '#ffb224']],
    [[40, 60, '#4f9cf9']],
    [[0, 120, '#a77bf3']],
  ];
  for (const [line, words] of code.entries()) {
    for (const [left, width, colour] of words) {
      pen.fillStyle = colour;
      pen.beginPath();
      pen.roundRect(46 + left, 160 + line * 62, width, 26, 13);
      pen.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  return Object.assign(texture, { colorSpace: THREE.SRGBColorSpace, anisotropy: 8 });
}

export class Pages {
  constructor(places) {
    this.places = places;
    this.root = new THREE.Group();
    const geometry = pictureGeometry(SIZE.width, SIZE.height, 0.06);
    const front = new THREE.MeshStandardMaterial({ map: print(), roughness: 0.75 });
    const back = new THREE.MeshStandardMaterial({ color: '#e9e2d4', roughness: 0.8, side: THREE.BackSide });
    this.sheets = places.map(() => {
      const sheet = new THREE.Group();
      for (const material of [front, back]) sheet.add(Object.assign(new THREE.Mesh(geometry, material), { castShadow: true, receiveShadow: true }));
      this.root.add(sheet);
      return sheet;
    });
  }

  update(t, { falls, lands, splits, enters }) {
    const fall = ramp(t, falls, lands);
    const landed = Math.max(0, t - lands);
    const sway = Math.exp(-landed * 5) * Math.sin(landed * 20) * 0.1 + (1 - fall) * 0.25;
    // The six lie on a pile. They leave one after the other like cards, stop above the browsers and drop in.
    this.sheets.forEach((sheet, i) => {
      const away = t - splits - i * 0.05;
      const fly = slowFastSlow(ramp(away, 0, 0.7));
      const down = smooth(ramp(t, enters + i * 0.078, enters + 0.3 + i * 0.078));
      sheet.visible = t > falls && (i === 5 || away > 0) && down < 1;
      const arc = Math.sin(fly * Math.PI);
      const apart = 0.24 * i * ramp(t, splits - 0.12, splits + 0.05) * (1 - fly); // or they would cut through each other when they turn
      const standing = (SIZE.height / 2) * LARGE;
      const height = mix(mix(8, standing, fall * fall), 2.55, fly) + 0.8 * arc - 1.62 * down;
      sheet.position.set(mix(0, this.places[i], fly), height, mix(1.5 + 0.02 * i, 0, fly) + apart + 0.3 * arc * i);
      sheet.rotation.set(-0.25 * arc, 0, sway * (1 - fly) - Math.sign(this.places[i]) * 0.4 * arc);
      sheet.scale.setScalar(mix(LARGE, 0.92, fly));
    });
  }
}
