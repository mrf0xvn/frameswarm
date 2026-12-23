// When things happen, in seconds. The picture and the sound both read this file. The music has 96 beats a minute, so a beat is
// 0.625 s and a bar 2.5 s. Most moments below fall on a beat.
export const BEAT = 0.625;

// Seconds as 0:07.
export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

// `run` is run.json, the record of a render of this film: how long it took, on what, and when which browser delivered which frame.
// This finds the part of the film that each browser began with, as numbers of frames. After that, they help each other.
export function partsOf({ at, by }) {
  const first = new Map(); // the first frame that each browser delivered
  for (let frame = 0; frame < at.length; frame++) if (!(at[first.get(by[frame])] <= at[frame])) first.set(by[frame], frame);
  const starts = [...first.values()].sort((a, b) => a - b);
  return starts.map((from, i) => [from, starts[i + 1] ?? at.length]);
}

export function timeline(run) {
  const start = 26.875;
  const done = start + run.seconds;
  return {
    duration: 40,
    wave: 1.1, // the browsers jump one after the other, a quarter of a beat apart
    page: { falls: 3.5625, lands: 4.0625, splits: 5.625, enters: 6.25 },
    works: 7.1875, // the screens go on
    dives: [
      [9.2, 10], // into the second screen
      [14.55, 15.45], // over to the third
      [19.55, 20.45], // over to the fourth
      [24.6, 25.8], // and out again
    ],
    wall: 25.35, // it falls from above
    stands: 25.75,
    start, // the record is played back at its real speed
    done,
    flip: done + 0.7, // the cards turn around
    closer: done + 1.3, // the camera takes a look at them
    word: done + 2.75,
    greet: done + 4,
  };
}

// The three scenes in the middle. Each is live for five seconds, and its own clock starts at `from`.
export const SCENES = [
  { name: 'island', browser: 1, from: 10, live: [9.2, 15] },
  { name: 'drops', browser: 2, from: 15, live: [15, 20] },
  { name: 'drawing', browser: 3, from: 19.5, live: [20, 25.5] },
];

// The pictures in screens.webp: moments of the film, or of one of the scenes. The first six are on the screens while the
// browsers work. The others stand in for a scene just before or after it is live.
export const STILLS = [
  { film: 0 },
  { scene: 'island', at: -0.8 },
  { scene: 'drops', at: 0 },
  { scene: 'drawing', at: 2.2 },
  { film: 30.9 },
  { film: 39 },
  { scene: 'island', at: 5 },
  { scene: 'drops', at: 5 },
  { scene: 'drawing', at: 0.5 },
];
