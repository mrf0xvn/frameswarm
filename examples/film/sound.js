// Writes the sound of the film: node examples/film/sound.js film.wav
// Everything is computed here, there are no recordings. The noises follow timeline.js, and while the wall fills, the notes come
// from run.json: every tenth frame of a browser plays one.
import { readFileSync, writeFileSync } from 'node:fs';
import { BEAT, SCENES, timeline } from './timeline.js';
import { chance } from './motion.js';

const run = JSON.parse(readFileSync(new URL('run.json', import.meta.url), 'utf8'));
const T = timeline(run);
const RATE = 48000;
const LENGTH = Math.round(T.duration * RATE);
const TURN = Math.PI * 2;
const dry = [new Float32Array(LENGTH), new Float32Array(LENGTH)];
const wet = [new Float32Array(LENGTH), new Float32Array(LENGTH)]; // goes through the reverb
const frequency = (note) => 440 * 2 ** ((note - 69) / 12); // 60 is the middle C

// Adds a voice, a function from seconds since `from` to a sample. pan goes from -1 to 1, room is the share for the reverb.
function play(from, length, { gain = 1, pan = 0, room = 0.25 }, voice) {
  const [left, right] = [Math.cos(((pan + 1) * Math.PI) / 4) * gain, Math.sin(((pan + 1) * Math.PI) / 4) * gain];
  const start = Math.round(from * RATE);
  for (let i = Math.max(0, -start); i < length * RATE && start + i < LENGTH; i++) {
    const sample = voice(i / RATE);
    dry[0][start + i] += sample * left;
    dry[1][start + i] += sample * right;
    wet[0][start + i] += sample * left * room;
    wet[1][start + i] += sample * right * room;
  }
}

// ---------------------------------------------------------------- instruments
const wood = (from, note, gain, options = {}) => {
  const f = frequency(note);
  const fade = 3.2 + f / 260; // high bars ring shorter
  play(from, 2.2, { gain, room: 0.3, ...options }, (t) => {
    const strike = Math.min(1, t * 700);
    return (
      strike *
      (Math.sin(TURN * f * t) * Math.exp(-t * fade) +
        0.28 * Math.sin(TURN * 3.98 * f * t) * Math.exp(-t * fade * 3.4) +
        0.07 * Math.sin(TURN * 9.1 * f * t) * Math.exp(-t * fade * 9))
    );
  });
};
const bell = (from, note, gain, options = {}) => {
  const f = frequency(note);
  play(
    from,
    3.5,
    { gain, room: 0.55, ...options },
    (t) => Math.min(1, t * 400) * Math.sin(TURN * f * t + 1.1 * Math.exp(-t * 5) * Math.sin(TURN * 3.01 * f * t)) * Math.exp(-t * 1.9),
  );
};
const bass = (from, note, length, gain = 0.3) => {
  const f = frequency(note);
  play(from, length + 0.12, { gain, room: 0.02 }, (t) => {
    const shape = Math.min(1, t * 120) * Math.min(1, (length + 0.12 - t) * 10) * (0.55 + 0.45 * Math.exp(-t * 5));
    return shape * Math.tanh(1.3 * (Math.sin(TURN * f * t) + 0.32 * Math.sin(TURN * 2 * f * t) + 0.1 * Math.sin(TURN * 3 * f * t)));
  });
};
const kicks = [];
const kick = (from, gain = 0.55) => {
  kicks.push(from);
  play(from, 0.4, { gain, room: 0.03 }, (t) => Math.min(1, t * 900) * Math.sin(TURN * (46 * t + 2.4 * (1 - Math.exp(-t * 34)))) * Math.exp(-t * 11));
};
let seed = 1;
const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
// Noise with a moving colour: a band-pass filter whose middle goes from `low` to `high`.
const wind = (from, length, low, high, gain, { pan = 0, room = 0.35, narrow = 0.9, shape = (x) => Math.sin(Math.PI * x) ** 2 } = {}) => {
  let [a, b] = [0, 0];
  play(from, length, { gain, pan, room }, (t) => {
    const x = t / length;
    const cut = 2 * Math.sin((Math.PI * low * (high / low) ** x) / RATE);
    a += cut * b;
    const top = noise() - a - narrow * b;
    b += cut * top;
    return b * shape(x);
  });
};
const shaker = (from, gain) => wind(from, 0.055, 7200, 8200, gain, { room: 0.08, shape: (x) => Math.exp(-x * 5) });
const snap = (from, gain = 0.1) =>
  [0, 0.011, 0.021].forEach((later, i) =>
    wind(from + later, i === 2 ? 0.13 : 0.02, 1900, 1500, gain, { room: 0.45, narrow: 0.5, shape: (x) => Math.exp(-x * 5) }),
  );
const pop = (from, note, gain, options = {}) => {
  const f = frequency(note);
  play(
    from,
    0.2,
    { gain, room: 0.2, ...options },
    (t) => Math.min(1, t * 500) * Math.sin(TURN * f * (t + 1.6 * t * t * Math.exp(-t * 12) * 4)) * Math.exp(-t * 24),
  );
};
const thud = (from, gain) => {
  play(from, 0.5, { gain, room: 0.15 }, (t) => Math.sin(TURN * (52 * t + 1.6 * (1 - Math.exp(-t * 26)))) * Math.exp(-t * 12));
  wind(from, 0.12, 500, 160, gain * 0.9, { shape: (x) => Math.exp(-x * 6) });
};

// A soft chord, held. Two slightly different copies of every note make it wide. Every kick pushes it down for a moment.
const pad = (from, length, notes, gain) => {
  for (const [i, note] of notes.entries()) {
    for (const side of [-1, 1]) {
      const f = frequency(note) * (1 + side * 0.0021);
      const phase = chance(i + side) * TURN;
      play(from, length + 0.9, { gain, pan: side * (0.35 + 0.1 * i), room: 0.4 }, (t) => {
        const shape = Math.min(1, t / 0.45) * Math.min(1, (length + 0.9 - t) / 0.9);
        const duck = 1 - 0.4 * kicks.reduce((most, at) => (from + t >= at && from + t < at + 0.6 ? Math.exp(-(from + t - at) * 8) : most), 0);
        const w = TURN * f * t + phase;
        return shape * shape * duck * (Math.sin(w) + 0.36 * Math.sin(2 * w) + 0.13 * Math.sin(3 * w) + 0.05 * Math.sin(4 * w));
      });
    }
  }
};

// ---------------------------------------------------------------- music, in F
const F = { low: 41, pad: [57, 60, 64, 67], run: [65, 69, 72, 76, 79] };
const C = { low: 40, pad: [55, 60, 62, 67], run: [64, 67, 72, 74, 79] };
const Dm = { low: 38, pad: [57, 60, 64, 65], run: [65, 69, 72, 76, 77] };
const Bb = { low: 34, pad: [58, 62, 65, 69], run: [65, 70, 74, 77, 81] };
const Csus = { low: 36, pad: [55, 60, 65, 67], run: [60, 65, 67, 72, 77] };
const PATTERN = [0, 2, 4, 2, 1, 3, 2, 3, 0, 2, 4, 3, 1, 2, 3, 2];

function bar(from, chord, { rhythm = 1, notes = 1, every = 1, soft = 1, length = 4 * BEAT } = {}) {
  if (rhythm) {
    for (const at of [0, 1.75, 2]) if (at * BEAT < length) kick(from + at * BEAT, 0.42 * rhythm);
    for (const at of [1, 3]) if (at * BEAT < length) snap(from + at * BEAT, 0.085 * rhythm);
    for (let i = 0; i < 16; i++) if ((i * BEAT) / 4 < length) shaker(from + (i * BEAT) / 4, (i % 4 === 2 ? 0.13 : 0.05) * rhythm);
    for (const [at, long, up] of [
      [0, 1.4, 0],
      [1.75, 0.5, 0],
      [2.5, 0.4, 12],
      [3, 0.8, 0],
    ])
      if (at * BEAT < length) bass(from + at * BEAT, chord.low + up, long * BEAT, 0.15 * rhythm);
  } else bass(from, chord.low, length * 0.9, 0.1);
  for (let i = 0; i < 16; i += every) {
    if ((i * BEAT) / 4 >= length) break;
    wood(from + (i * BEAT) / 4, chord.run[PATTERN[i]], notes * (i % 4 === 0 ? 0.17 : 0.115), { pan: 0.5 * Math.sin(i * 1.9) });
  }
  pad(from, length, chord.pad, 0.0095 * soft);
}
const tune = (from, notes, gain = 0.1) => notes.forEach(([at, note]) => bell(from + at * BEAT, note, gain, { pan: 0.15 }));

const BAR = 4 * BEAT;
bar(0, F, { rhythm: 0, every: 2 });
bar(BAR, C, { rhythm: 0.6, every: 2, length: T.page.lands - BAR - 0.3 });
bar(2 * BAR, Dm, { rhythm: 0.8 });
bar(3 * BAR, Bb, { rhythm: 1 });
tune(0, [
  [0, 81],
  [1.5, 79],
  [2, 77],
]);
tune(2 * BAR, [
  [0, 77],
  [1, 81],
  [2, 84],
  [3, 81],
]);
tune(3 * BAR, [
  [0, 82],
  [1.5, 81],
  [2, 77],
]);
// The island is quiet.
bar(4 * BAR, Dm, { rhythm: 0, every: 2, notes: 0.8, soft: 1.15 });
bar(5 * BAR, Bb, { rhythm: 0, every: 2, notes: 0.8, soft: 1.15 });
tune(
  4 * BAR,
  [
    [0, 84],
    [2, 81],
  ],
  0.08,
);
tune(
  5 * BAR,
  [
    [0, 77],
    [2, 79],
    [3, 81],
  ],
  0.08,
);
bar(6 * BAR, F);
bar(7 * BAR, C);
bar(8 * BAR, Dm);
bar(9 * BAR, Bb, { length: 24.6 - 9 * BAR });
tune(
  6 * BAR,
  [
    [0.5, 84],
    [2, 81],
    [3, 79],
  ],
  0.07,
);
tune(
  8 * BAR,
  [
    [0.5, 77],
    [2, 81],
    [3, 84],
  ],
  0.07,
);
pad(10 * BAR, T.start - 10 * BAR, Csus.pad, 0.011);
bass(10 * BAR, Csus.low, T.start - 10 * BAR - 0.2, 0.2);

// While the wall fills, everything waits on one chord and grows. The end of the render is the end of the wait.
pad(T.start, run.seconds, Csus.pad, 0.0095);
for (let at = 0; at < run.seconds - 0.05; at += BEAT / 2) {
  const grown = at / run.seconds;
  bass(T.start + at, Csus.low + (Math.round(at / (BEAT / 2)) % 4 === 3 ? 12 : 0), 0.2, 0.1 + 0.16 * grown);
  shaker(T.start + at, 0.03 + 0.05 * grown);
  shaker(T.start + at + BEAT / 4, 0.02 + 0.05 * grown);
  if (Math.round(at / (BEAT / 2)) % 2 === 0) kick(T.start + at, 0.18 + 0.3 * grown);
}
const drawn = [0, 0, 0, 0, 0, 0];
const order = run.at.map((at, frame) => [at / 100, frame]).sort((a, b) => a[0] - b[0]);
order.forEach(([at, frame], i) => {
  const browser = Number(run.by[frame]);
  if (drawn[browser]++ % 10) return;
  const step = [60, 62, 65, 67, 69, 72][browser] + (i > 700 ? 12 : i > 300 ? 7 : 0);
  wood(T.start + at, step + 12 * (drawn[browser] % 20 > 10 ? 1 : 0), 0.05 + (0.03 * i) / 1200, { pan: ((frame % 40) / 40 - 0.5) * 1.5, room: 0.35 });
});
wind(T.done - 1.6, 1.6, 300, 5200, 0.13, { shape: (x) => x ** 3 });

const end = T.done;
bar(end, F, { rhythm: 1 });
[53, 65, 69, 72, 77, 84].forEach((note, i) => bell(end + i * 0.012, note, 0.12, { pan: (i - 2.5) * 0.2 }));
bar(T.word, Bb, { rhythm: 0.8 });
tune(
  end,
  [
    [1, 81],
    [2, 84],
    [3, 81],
  ],
  0.08,
);
tune(
  T.word,
  [
    [0, 82],
    [1, 81],
    [2, 77],
  ],
  0.08,
);
const last = T.word + BAR;
pad(last, Math.max(0.5, T.duration - last - 1), F.pad, 0.013);
bass(last, 41, 1.6, 0.24);
kick(last, 0.45);
[53, 60, 65, 69, 72, 77].forEach((note, i) => wood(last + i * 0.05, note, 0.15, { pan: (i - 2.5) * 0.2 }));
bell(last + 0.32, 84, 0.12);

// ---------------------------------------------------------------- noises
for (let i = 0; i < 6; i++) {
  const pan = (i - 2.5) * 0.28;
  const step = [65, 67, 69, 72, 74, 77][i];
  pop(T.wave + 0.15 + i * 0.156, step, 0.16, { pan });
  pop(T.page.enters + 0.175 + i * 0.078, step + 5, 0.15, { pan }); // a page goes in
  pop(T.works + i * 0.04, step + 12, 0.07, { pan, room: 0.5 });
  pop(T.greet + 0.15 + i * 0.1, step, 0.14, { pan });
  wind(T.page.splits + i * 0.078, 0.6, 500, 1900, 0.05, { pan });
}
wind(T.page.falls, 0.52, 2600, 500, 0.12, { shape: (x) => x * x });
thud(T.page.lands, 0.5);
for (const [i, [from, to]] of T.dives.entries()) wind(from, to - from, i === 3 ? 2400 : 350, i === 3 ? 350 : 2600, 0.16);
wind(T.wall, T.stands - T.wall, 1900, 380, 0.13, { shape: (x) => x * x }); // the wall falls
thud(T.stands, 0.46);

const [island, drops, drawing] = SCENES.map(({ from }) => from);
wind(island - 0.6, 5.7, 420, 520, 0.05, { narrow: 1.4, shape: (x) => Math.sin(Math.PI * x) * (0.65 + 0.35 * Math.sin(x * 14)) }); // the sea
bell(island + 1.2, 89, 0.07, { pan: 0.4 }); // the lamp goes on
[1.2, 1.5, 1.8, 2.1, 2.4].forEach((at, i) => pop(drops + at, 57 + i * 3, 0.16, { pan: 0.25, room: 0.4 }));
pop(drops + 3.6, 50, 0.24, { room: 0.4 });
for (let i = 0; i < 6; i++) pop(drops + 3.65 + i * 0.035, 65 + i * 3, 0.07, { pan: (i - 2.5) * 0.3 });
for (let i = 0; i < 40; i++) pop(drawing + 0.45 + i * 0.051, 84 + 5 * chance(i), 0.022, { pan: -0.7 + (i / 40) * 1.4 });
wind(drawing + 2.5, 1.4, 500, 3200, 0.12, { shape: (x) => x * x * (1 - x ** 8) });
thud(drawing + 3.9, 0.28);
bell(drawing + 3.92, 77, 0.08);

const SCALE = [53, 55, 57, 60, 62, 65, 67, 69, 72, 74, 77, 79, 81, 84, 86, 89];
SCALE.forEach((note, i) => wood(T.flip + 0.12 + i * 0.066, note + 12, 0.075, { pan: -0.8 + i * 0.1, room: 0.5 })); // the cards turn
wind(T.flip, 1.3, 1200, 4200, 0.05);
wind(T.word, 1.25, 700, 3000, 0.1);
for (let i = 0; i < 26; i++)
  wood(T.word + 0.25 + 0.95 * Math.sqrt(chance(i + 40)), SCALE[5 + Math.floor(chance(i) * 11)] + 12, 0.035, { pan: chance(i + 80) * 1.4 - 0.7, room: 0.5 });

// ---------------------------------------------------------------- room and level
// A small reverb after Schroeder and Moorer: eight echoes with soft tops side by side, then four that blur them.
function reverb(input, offset) {
  const output = new Float32Array(LENGTH);
  for (const size of [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]) {
    const line = new Float32Array(Math.round((size + offset) * 1.09));
    let [at, dull] = [0, 0];
    for (let i = 0; i < LENGTH; i++) {
      const echo = line[at];
      dull = echo * 0.7 + dull * 0.3;
      line[at] = input[i] + dull * 0.82;
      at = (at + 1) % line.length;
      output[i] += echo * 0.125;
    }
  }
  for (const size of [556, 441, 341, 225]) {
    const line = new Float32Array(Math.round((size + offset) * 1.09));
    let at = 0;
    for (let i = 0; i < LENGTH; i++) {
      const echo = line[at];
      line[at] = output[i] + echo * 0.5;
      output[i] = echo - output[i] * 0.5;
      at = (at + 1) % line.length;
    }
  }
  return output;
}

const mixed = dry.map((channel, side) => {
  const echoes = reverb(wet[side], side * 23);
  let [before, clean] = [0, 0];
  return channel.map((sample, i) => {
    const sum = sample + echoes[i] * 0.9;
    clean = 0.9965 * (clean + sum - before); // nothing below 27 Hz
    before = sum;
    return clean * Math.min(1, (LENGTH - i) / (RATE * 1.1));
  });
});
const loudest = Math.max(...mixed.map((channel) => channel.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0)));
const bytes = Buffer.alloc(44 + LENGTH * 4);
bytes.write('RIFF', 0);
bytes.writeUInt32LE(36 + LENGTH * 4, 4);
bytes.write('WAVEfmt ', 8);
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(1, 20);
bytes.writeUInt16LE(2, 22);
bytes.writeUInt32LE(RATE, 24);
bytes.writeUInt32LE(RATE * 4, 28);
bytes.writeUInt16LE(4, 32);
bytes.writeUInt16LE(16, 34);
bytes.write('data', 36);
bytes.writeUInt32LE(LENGTH * 4, 40);
for (let i = 0; i < LENGTH; i++) {
  for (let side = 0; side < 2; side++) {
    const level = Math.tanh((mixed[side][i] / loudest) * 1.3) / Math.tanh(1.3); // rounds off the few highest peaks
    bytes.writeInt16LE(Math.round(level * 0.7 * 32767), 44 + i * 4 + side * 2);
  }
}
writeFileSync(process.argv[2] ?? 'film.wav', bytes);
