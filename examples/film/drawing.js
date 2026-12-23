// How frameswarm makes a film, drawn on a plain 2D canvas: six browsers draw six parts side by side,
// the parts become one strip, and the strip runs into one file.
import { CanvasTexture, SRGBColorSpace } from 'three';
import { clock, partsOf } from './timeline.js';

const COLOURS = ['#ffb224', '#f0558a', '#a77bf3', '#4f9cf9', '#2fc6a5', '#ff7a45'];
const FILL = [0.4, 2.3]; // the pictures appear between these seconds, at the pace of the real render
const BACKGROUND = '#0d1117';
const TRACK = '#1c222b';
const TEXT = '#f0f3f6';
const SECONDARY = '#aab4bf';
const GREY = '#2b333e';

const SLOTS = 20;
const LEFT = 110;
const RIGHT = 1810;
const ROWS_MIDDLE = 445;
const MIDDLE = 440;
// One part of the film: as a row under its icon, and as a piece of the strip, where only the middle of each picture is left.
const ROW = { pitch: 70, slot: 64, picture: 36, height: 58, padding: 8, line: 4 };
const PIECE = { pitch: 13, slot: 11, picture: 66, height: 102, padding: 0, line: 6 };
const ROW_LEFT = 212;
const ROW_DISTANCE = 128;
const PIECE_WIDTH = SLOTS * PIECE.pitch;
const STRIP_WIDTH = COLOURS.length * PIECE_WIDTH;
const STRIP_LEFT = RIGHT - STRIP_WIDTH;
// The strip disappears behind the middle of the file, so the file is centred on the head of the strip.
const FILE = {
  width: 2 * (STRIP_LEFT - LEFT),
  height: 356,
  paper: new Path2D('M196 0H26A26 26 0 0 0 0 26V330A26 26 0 0 0 26 356H254A26 26 0 0 0 280 330V84Z'),
  corner: new Path2D('M196 0V68A16 16 0 0 0 212 84H280Z'),
  play: new Path2D('M106 126L190 178L106 230Z'),
};
const TEXT_LEFT = LEFT + FILE.width + 76;
const RUN = [3.2, 3.94];

const clamp = (x) => Math.min(1, Math.max(0, x));
const ramp = (seconds, from, to) => clamp((seconds - from) / (to - from));
const mix = (a, b, x) => a + (b - a) * x;
const easeOut = (x) => 1 - (1 - x) ** 3;
const easeInOut = (x, power) => (x < 0.5 ? (2 * x) ** power / 2 : 1 - (2 - 2 * x) ** power / 2);
const blend = (from, to, x) => `color-mix(in srgb, ${to} ${100 * x}%, ${from})`;
const overshoot = (x, amount) => 1 + (amount + 1) * (x - 1) ** 3 + amount * (x - 1) ** 2;

export async function create(renderer, { width, height, frames, run }) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const pen = canvas.getContext('2d', { alpha: false });
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;

  // Twenty pictures from the part of each browser: when they were ready, and who drew them.
  const [first, last] = [Math.min(...run.at), Math.max(...run.at)];
  const rows = partsOf(run).map(([from, to], index) => ({
    colour: COLOURS[index],
    part: [from, to].map((frame) => clock(frame / 30)).join(' – '),
    slots: Array.from({ length: SLOTS }, (_, i) => {
      const frame = Math.floor(from + ((i + 0.5) / SLOTS) * (to - from));
      return { frame, appears: mix(...FILL, (run.at[frame] - first) / (last - first)), colour: COLOURS[Number(run.by[frame])] };
    }),
  }));
  const pictures = await sheet(frames, rows);

  function box(x, y, w, h, radius, colour) {
    pen.beginPath();
    pen.roundRect(x, y, w, h, radius);
    pen.fillStyle = colour;
    pen.fill();
  }

  // Draws a number that ends at `right`. Digits have cells of equal width, so that it does not shake while it runs.
  function figures(text, right, y) {
    const cell = pen.measureText('0').width;
    for (const character of [...text].reverse()) {
      const natural = pen.measureText(character).width;
      const space = /\d/.test(character) ? cell : natural;
      right -= space;
      pen.fillText(character, right + (space - natural) / 2, y);
    }
  }

  function browserIcon(x, y, colour) {
    box(x, y, 74, 58, 12, colour);
    box(x + 6, y + 18, 62, 34, 7, BACKGROUND);
    for (let i = 0; i < 3; i++) box(x + 9 + i * 9, y + 7, 5, 5, 2.5, BACKGROUND);
    box(x + 40, y + 7, 25, 5, 2.5, BACKGROUND);
  }

  function row(index, seconds) {
    const { colour, part } = rows[index];
    // Until its turn, a row waits: dim and a little to the left.
    const arrival = easeOut(ramp(seconds, 0.05 * index, 0.3 + 0.05 * index));
    // First the row becomes short, then it moves to the middle. In this order, no part crosses another one.
    const fold = easeInOut(ramp(seconds, 2.48 + 0.025 * index, 2.98 + 0.025 * index), 5);
    const drop = easeInOut(ramp(seconds, 2.84 + 0.01 * index, 3.26 + 0.01 * index), 3);
    const join = easeInOut(ramp(seconds, 3.12, 3.36), 3);
    const run = ramp(seconds, ...RUN) ** 2 * STRIP_WIDTH;
    const size = Object.fromEntries(Object.keys(ROW).map((key) => [key, mix(ROW[key], PIECE[key], fold)]));

    const rowY = ROWS_MIDDLE + (index - 2.5) * ROW_DISTANCE;
    const y = mix(rowY, MIDDLE, drop);
    const shift = -36 * (1 - arrival);
    const gap = 14 * (index - 2.5) * (1 - join);
    const x = mix(ROW_LEFT + shift, STRIP_LEFT + index * PIECE_WIDTH + gap, fold) - run;
    const total = 2 * size.padding + SLOTS * size.pitch;
    const top = y - size.height / 2;

    // Joined pieces overlap by a pixel, otherwise the background shines through between them.
    const last = index === rows.length - 1;
    const inner = mix(10, 0, join);
    box(
      x,
      top,
      total + (last ? 0 : join),
      size.height,
      [index ? inner : 10, last ? 10 : inner, last ? 10 : inner, index ? inner : 10],
      blend(TRACK, GREY, fold),
    );

    const slots = rows[index].slots.map(({ appears, colour }, i) => {
      const age = seconds - appears;
      const scale = age > 0 ? mix(0.55, 1, overshoot(ramp(age, 0, 0.28), 2)) : 0;
      return { age, scale, colour, middle: x + size.padding + (i + 0.5) * size.pitch };
    });
    const done = slots.reduce((sum, { age }) => sum + clamp(age / 0.12), 0);

    const visible = 1 - ramp(seconds, 2.42 + 0.025 * index, 2.6 + 0.025 * index);
    if (visible > 0) {
      browserIcon(LEFT + shift, rowY - 29, blend(BACKGROUND, blend(GREY, colour, arrival), visible));
      pen.font = '500 28px Geist';
      pen.fillStyle = blend(BACKGROUND, blend(SECONDARY, TEXT, clamp(done - SLOTS + 1)), arrival * visible);
      figures(part, RIGHT + shift, rowY + 10);
    }

    const outline = ({ middle }, scale) => {
      const [w, h] = [size.slot * scale, size.picture * scale];
      pen.roundRect(middle - w / 2, y - h / 2, w, h, mix(5, 2, fold) * scale);
    };

    pen.fillStyle = BACKGROUND;
    pen.beginPath();
    for (const slot of slots) outline(slot, 1);
    pen.fill();

    pen.save();
    pen.beginPath();
    for (const slot of slots) if (slot.scale) outline(slot, slot.scale);
    pen.clip();
    const cut = Math.min(96, (size.slot / size.picture) * 54);
    slots.forEach(({ middle, scale }, i) => {
      const [w, h] = [size.slot * scale, size.picture * scale];
      if (scale) pen.drawImage(pictures, i * 96 + 48 - cut / 2, index * 54, cut, 54, middle - w / 2, y - h / 2, w, h);
    });
    pen.restore();

    pen.lineWidth = 3;
    for (const slot of slots) {
      if (slot.age <= 0 || slot.age > 0.4) continue;
      pen.strokeStyle = slot.colour;
      pen.globalAlpha = 1 - ramp(slot.age, 0.12, 0.4);
      pen.beginPath();
      outline(slot, slot.scale);
      pen.stroke();
    }

    const holes = ramp(fold, 0.8, 1);
    if (holes) {
      pen.globalAlpha = holes;
      pen.fillStyle = BACKGROUND;
      pen.beginPath();
      for (let i = 0; i < SLOTS / 2; i++) {
        const hole = x + ((i + 0.5) * total) / (SLOTS / 2) - 6;
        pen.roundRect(hole, top + 6, 12, 7, 2);
        pen.roundRect(hole, top + size.height - 13, 12, 7, 2);
      }
      pen.fill();
    }
    pen.globalAlpha = 1;
    // The line below shows who drew what.
    slots.forEach((slot, i) => {
      if (slot.age > 0) box(x + (i * total) / SLOTS, top + size.height + 6, (total / SLOTS) * clamp(slot.age / 0.12) + join, size.line, 0, slot.colour);
    });
  }

  function file(seconds, progress) {
    const scale = overshoot(ramp(seconds, 3.11, 3.42), 1.4);
    if (scale <= 0) return;
    const { width: w, height: h } = FILE;
    // The end of the strip gives the file a small push.
    const push = ramp(seconds, RUN[1] - 0.03, RUN[1] + 0.4);
    pen.save();
    pen.translate(STRIP_LEFT - 12 * Math.sin(Math.PI * push ** 0.6) * (1 - push), MIDDLE);
    pen.scale(scale, scale);
    pen.translate(-w / 2, -h / 2);

    pen.fillStyle = GREY;
    pen.fill(FILE.paper);
    pen.fillStyle = '#566272';
    pen.fill(FILE.corner);
    // Stroked as well as filled: that rounds the corners.
    pen.fillStyle = pen.strokeStyle = COLOURS[0];
    pen.lineJoin = 'round';
    pen.lineWidth = 18;
    pen.fill(FILE.play);
    pen.stroke(FILE.play);

    const piece = (w - 72) / COLOURS.length;
    box(36, h - 48, w - 72, 10, 5, BACKGROUND);
    pen.beginPath();
    pen.roundRect(36, h - 48, w - 72, 10, 5);
    pen.clip();
    COLOURS.forEach((colour, i) => box(36 + i * piece, h - 48, piece * clamp(progress * COLOURS.length - i), 10, 0, colour));
    pen.restore();
  }

  function words(seconds, progress) {
    // The end of the strip uncovers the name.
    const tail = RIGHT - progress * STRIP_WIDTH;
    if (progress) {
      pen.save();
      pen.globalAlpha = ramp(seconds, 3.9, 4.06);
      pen.beginPath();
      pen.rect(Math.max(tail, LEFT + FILE.width), 0, width, height);
      pen.clip();
      pen.font = '600 136px Geist';
      pen.letterSpacing = '-3px';
      pen.fillStyle = TEXT;
      pen.fillText('film.mp4', TEXT_LEFT - 4, 454);
      pen.restore();
    }

    pen.font = '500 46px Geist';
    pen.fillStyle = SECONDARY;
    pen.globalAlpha = ramp(seconds, 3.16, 3.36);
    let x = TEXT_LEFT + pen.measureText('0000,').width;
    figures(Math.round(1200 * progress).toLocaleString('en-US'), x, 556);
    [' frames', ', 40 seconds', ', 1920 × 1080'].forEach((text, i) => {
      if (i) pen.globalAlpha = ramp(seconds, 3.84 + 0.1 * i, 4.04 + 0.1 * i);
      pen.fillText(text, x, 556);
      x += pen.measureText(text).width;
    });
    pen.globalAlpha = 1;
  }

  function render(seconds) {
    const progress = ramp(seconds, ...RUN) ** 2;
    pen.fillStyle = BACKGROUND;
    pen.fillRect(0, 0, width, height);
    pen.imageSmoothingQuality = 'high';
    if (progress < 1) {
      pen.save();
      pen.beginPath();
      pen.rect(progress ? STRIP_LEFT : 0, 0, width, height);
      pen.clip();
      rows.forEach((_, index) => row(index, seconds));
      pen.restore();
    }
    words(seconds, progress);
    file(seconds, progress);
    texture.needsUpdate = true;
  }

  return { texture, render };
}

// `frames` shows the whole film, 40 frames per line. Drawing from a sheet with only the pictures in the rows is twice as fast.
async function sheet(frames, rows) {
  const canvas = Object.assign(document.createElement('canvas'), { width: SLOTS * 96, height: rows.length * 54 });
  const pen = canvas.getContext('2d');
  rows.forEach(({ slots }, line) =>
    slots.forEach(({ frame }, i) => pen.drawImage(frames, (frame % 40) * 96, Math.floor(frame / 40) * 54, 96, 54, i * 96, line * 54, 96, 54)),
  );
  return createImageBitmap(canvas);
}
