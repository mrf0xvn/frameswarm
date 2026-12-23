// Everything that is written, on one 2D canvas that lies over the picture.
import * as THREE from 'three';
import { BODY } from './browsers.js';
import { clamp, ramp, settle, smooth } from './motion.js';
import { INK } from './stage.js';
import { clock, partsOf } from './timeline.js';
import { LEAD, WALL } from './wall.js';

const LIGHT = '#f0f3f6';
const GREY = '#6f675a'; // on paper
const DARK_AMBER = '#c26a00'; // on paper
const AMBER = '#ffb224'; // on the wall
const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six'];

export class Writing {
  constructor(width, height, T, run) {
    Object.assign(this, { width, height, T, run, time: run.seconds.toFixed(1) });
    this.frames = `${run.at.length.toLocaleString('en')} frames`;
    this.first = Math.min(...run.at) / 100 - LEAD; // the first card is on its way
    this.parts = partsOf(run).map((part) => part.map((frame) => clock((frame / run.at.length) * T.duration)).join(' – '));
    this.canvas = Object.assign(document.createElement('canvas'), { width, height });
    this.pen = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    Object.assign(this.texture, { generateMipmaps: false, minFilter: THREE.LinearFilter, premultiplyAlpha: true });
  }

  text(text, x, y, font, colour, align = 'left') {
    Object.assign(this.pen, { font, fillStyle: colour, textAlign: align });
    this.pen.fillText(text, x, y);
    return this.pen.measureText(text).width;
  }

  bar(x, y, width, height, colour) {
    this.pen.fillStyle = colour;
    this.pen.beginPath();
    this.pen.roundRect(x, y, Math.max(height, width), height, height / 2);
    this.pen.fill();
  }

  // Words come in one after the other and leave together. A word with a star in front stands out.
  say(t, from, to, text, { x = this.width / 2, y, size = 92, colour = INK, align = 'center' }) {
    if (t < from || t > to) return;
    const { pen } = this;
    pen.font = `600 ${size}px Geist`;
    const words = text.split(' ').map((word) => ({ word: word.replace('*', ''), strong: word.startsWith('*') }));
    const gap = pen.measureText(' ').width;
    const widths = words.map(({ word }) => pen.measureText(word).width);
    let left = align === 'center' ? x - (widths.reduce((a, b) => a + b, 0) + gap * (words.length - 1)) / 2 : x;
    const leaving = smooth(ramp(t, to - 0.2, to));
    words.forEach(({ word, strong }, i) => {
      const come = settle(ramp(t, from + i * 0.055, from + i * 0.055 + 0.32));
      pen.globalAlpha = come * (1 - leaving);
      this.text(word, left, y + (1 - come) * 34 - leaving * 22, pen.font, strong ? (colour === INK ? DARK_AMBER : AMBER) : colour);
      left += widths[i] + gap;
    });
    pen.globalAlpha = 1;
  }

  // The first frame is also the still picture that people see before they press play.
  title(t) {
    const { pen, T, run, time } = this;
    this.say(t, -1, 3.55, `This film is ${T.duration} seconds long.`, { y: 236, size: 100 });
    this.say(t, -1, 3.55, `It took *${time} *seconds to render.`, { y: 362, size: 100 });

    pen.globalAlpha = 1 - smooth(ramp(t, 3.35, 3.55));
    this.logo(64);
    const [left, second, font] = [610, 21, '600 36px Geist'];
    const line = (y, name, seconds, colour) => {
      this.text(name, left - 28, y + 29, font, GREY, 'right');
      this.bar(left, y, seconds * second, 38, colour);
    };
    line(436, 'This film', T.duration, '#d8cdb9');
    this.bar(left, 436, t * second, 38, '#b9ad97'); // where the film is now
    this.text(`${T.duration} s, ${this.width} × ${this.height}`, left + T.duration * second + 20, 465, font, GREY);
    line(490, 'frameswarm', run.seconds, '#f59f00');
    this.text(`${time} s on ${run.on}`, left + run.seconds * second + 20, 519, font, DARK_AMBER);
    line(544, 'One browser, screenshots', run.loop, '#4a4f57'); // runs out of the picture
    this.text(`${run.loop} s`, left + 28, 573, font, '#ffffff');
    // Two cuts say that the bar is longer than the picture is wide.
    Object.assign(pen, { globalCompositeOperation: 'destination-out', lineWidth: 7 });
    for (const x of [1800, 1822]) {
      pen.beginPath();
      pen.moveTo(x + 9, 536);
      pen.lineTo(x - 9, 590);
      pen.stroke();
    }
    pen.globalCompositeOperation = 'source-over';
    pen.globalAlpha = 1;
  }

  logo(y) {
    const { pen, width } = this;
    const [name, line, bold, light] = ['frameswarm', 'turns canvas and WebGL pages into MP4', '700 46px Geist', '500 38px Geist'];
    const wide = (text, font) => Object.assign(pen, { font }).measureText(text).width;
    const after = 58 + wide(name, bold) + 18;
    const x = (width - after - wide(line, light)) / 2;
    ['#ffc95c', '#ffb02e', '#fb9310', '#ec7100'].forEach((colour, column) => {
      pen.fillStyle = colour;
      pen.beginPath();
      for (let row = 0; row < 4 - column; row++) pen.roundRect(x + column * 10.9, y + column * 6.05 + row * 12.1, 9.8, 9.8, 2.9);
      pen.fill();
    });
    this.text(name, x + 58, y + 39, bold, INK);
    this.text(line, x + after, y + 39, light, GREY);
  }

  // Which part of the film each browser has, above its head.
  overHeads(t, camera, places) {
    const { pen, T } = this;
    places.forEach((place, i) => {
      const come = settle(ramp(t, T.works + 0.2 + i * 0.06, T.works + 0.5 + i * 0.06));
      pen.globalAlpha = come * (1 - smooth(ramp(t, 9.1, 9.3)));
      const [x, y] = this.onScreen(camera, place, BODY.legs + BODY.height + 0.3, 0.25);
      this.text(this.parts[i], x, y + (1 - come) * 20, '600 36px Geist', GREY, 'center');
    });
    pen.globalAlpha = 1;
  }

  onScreen(camera, x, y, z) {
    const point = new THREE.Vector3(x, y, z).project(camera);
    return [((point.x + 1) / 2) * this.width, ((1 - point.y) / 2) * this.height];
  }

  // What stands on the wall. All of it moves with the wall.
  onWall(t, camera, wall) {
    const { pen, T, run, time } = this;
    const at = (x, y) => this.onScreen(camera, WALL.x + x, wall.root.position.y + y, WALL.z);
    const [left, line] = at(-WALL.header.x, WALL.header.y);
    const [right] = at(WALL.header.x, 0);
    const [middle, centre] = at(0, 0);
    const zoom = (right - left) / 1375;
    const now = clamp(t - T.start, 0, run.seconds);

    pen.globalAlpha = 1 - smooth(ramp(t, T.done + 0.95, T.done + 1.15));
    if (pen.globalAlpha > 0) {
      const [large, small] = [`600 ${68 * zoom}px Geist`, `500 ${46 * zoom}px Geist`];
      if (now < this.first) this.text(`Starting ${NUMBERS[this.parts.length]} browsers`, left, line - 4 * zoom, small, '#aab4bf');
      else {
        const width = this.text((t < T.done ? wall.arrived(now) : run.at.length).toLocaleString('en'), left, line, large, LIGHT);
        this.text(`of ${this.frames}`, left + width + 16, line, small, '#8b949e');
      }
      this.text(`${now.toFixed(1)} s`, right, line, large, LIGHT, 'right');
    }
    pen.globalAlpha = 1;

    const white = { x: middle, colour: LIGHT, size: 84 };
    const first = T.start + this.first;
    this.say(t, 25.95, first, 'This is how the render went,', { ...white, y: centre - 16 });
    this.say(t, 26.2, first, 'at its real speed.', { ...white, y: centre + 88 });
    this.say(t, T.done + 1.15, 99, `${T.duration} seconds of film in *${time} *seconds.`, { ...white, y: line, size: 66 * zoom });

    const come = settle(ramp(t, T.word + 1.05, T.word + 1.45));
    if (come > 0) {
      const [command, font] = ['npx github:mrf0xvn/frameswarm index.html', '500 44px "Geist Mono"'];
      pen.globalAlpha = come;
      pen.font = font;
      const width = pen.measureText(`$ ${command}`).width;
      const [x, y] = [middle - width / 2, centre + 212 + (1 - come) * 24];
      this.bar(x - 40, y - 56, width + 80, 84, '#262d37');
      this.text('$', x, y, font, '#8b949e');
      this.text(command, x + pen.measureText('$ ').width, y, font, LIGHT);
      pen.globalAlpha = 1;
    }
  }

  update(t, { camera, places, wall }) {
    const { T } = this;
    const [into, second, third, out] = T.dives;
    this.pen.clearRect(0, 0, this.width, this.height);
    if (t < 3.55) this.title(t);
    this.say(t, 3.9, 5.65, 'The film is a web page.', { y: 230 });
    this.say(t, 5.65, 7.35, 'Six browsers open it together,', { y: 230 });
    this.say(t, 7.35, 9.35, 'and each draws its own part.', { y: 230 });
    if (t > T.works && t < 9.3) this.overHeads(t, camera, places);
    const caption = { x: 110, y: 972, size: 88, align: 'left' };
    this.say(t, into[1] + 0.1, second[0], 'This part is a three.js scene.', { ...caption, colour: '#ffffff' });
    this.say(t, second[1] + 0.05, third[0], 'This one is a shader.', caption);
    this.say(t, third[1] + 0.05, 22.5, 'Whoever finishes first helps the others.', { ...caption, colour: '#ffffff' });
    this.say(t, 22.5, out[0], 'The parts become one MP4.', { ...caption, colour: '#ffffff' });
    if (t > T.wall) this.onWall(t, camera, wall);
    this.texture.needsUpdate = true;
  }
}
