// Renders the film, and renews the three files from which it knows itself:
//
//   node examples/film/update.js film.mp4 [--runs 5] [--on "an RTX 3070"] [--loop 140]
//
//   run.json       how long the render takes, and which browser delivers which frame when. --on is the machine, --loop how
//                  many seconds bench/screenshot-loop.js takes. Without them, the old values stay.
//   screens.webp   what the browsers have on their screens
//   frames.webp    all frames, very small
//
// Next to film.mp4 it puts film-10mb.mp4 for GitHub, which plays videos in a README up to that size. It needs ffmpeg.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { render, stills } from '../../src/index.js';
import { Mp4Sink } from '../../src/sink.js';
import { partsOf, STILLS } from './timeline.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { runs: { type: 'string', default: '5' }, on: { type: 'string' }, loop: { type: 'string' } },
});
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const folder = await mkdtemp(join(tmpdir(), 'film-'));
const quiet = { onlog: () => {} };

function run(command, ...args) {
  const { status, stderr } = spawnSync(command, args);
  if (status !== 0) throw new Error(`${command}: ${stderr}`);
}
const webp = (input, filter, out) =>
  run('ffmpeg', '-v', 'error', '-y', '-i', input, '-vf', filter, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '86', here(out));

// Every encoded frame goes through write().
let [start, at, by] = [0, [], []];
const { write } = Mp4Sink.prototype;
Mp4Sink.prototype.write = function (browser, frame, ...rest) {
  at[frame] = performance.now() - start;
  by[frame] = browser;
  return write.call(this, browser, frame, ...rest);
};
const page = here('index.html');
async function renderFilm(out, sound) {
  await new Promise((resolve) => setTimeout(resolve, 3000)); // the browsers before have to give back their memory
  [start, at, by] = [performance.now(), [], []];
  const { elapsed, bytes, workers } = await render({ page, audio: sound, out, workers: 6, ...quiet }); // the film is about six
  console.log(`${elapsed.toFixed(2)} s, ${(bytes / 1e6).toFixed(2)} MB, ${workers} browsers`);
  return { elapsed, at, by };
}

// The record: several runs, because no two take the same time. The one in the middle counts.
const [sound, draft] = [join(folder, 'film.wav'), join(folder, 'film.mp4')];
run(process.execPath, here('sound.js'), sound);
const runs = [];
for (let i = 0; i < Number(values.runs); i++) runs.push(await renderFilm(draft, sound));
runs.sort((a, b) => a.elapsed - b.elapsed);
const middle = runs[Math.floor(runs.length / 2)];
// The browsers get their numbers in the order of the parts they began with.
const browsers = partsOf(middle).map(([from]) => middle.by[from]);
const old = JSON.parse(await readFile(here('run.json'), 'utf8'));
const record = {
  seconds: Number(middle.elapsed.toFixed(2)),
  on: values.on ?? old.on,
  loop: Number(values.loop ?? old.loop),
  at: middle.at.map((ms) => Math.round(ms / 10)), // hundredths of a second
  by: middle.by.map((browser) => browsers.indexOf(browser)).join(''),
};
await writeFile(here('run.json'), JSON.stringify(record) + '\n');

// The film has changed with the record, and so have the pictures and the sound.
run(process.execPath, here('sound.js'), sound);
for (const [i, { film, scene, at }] of STILLS.entries()) {
  const [picture] = await stills({ page: scene ? `${page}?scene=${scene}&at=${at}` : page, times: [film ?? 0], out: join(folder, 'still'), ...quiet });
  await rename(picture, join(folder, `${i}.png`));
}
webp(join(folder, '%d.png'), 'scale=960:540:flags=lanczos,tile=3x3', 'screens.webp');
await renderFilm(draft, sound);
webp(draft, 'scale=96:54:flags=area:in_color_matrix=bt709,format=rgb24,tile=40x30', 'frames.webp');
const film = positionals[0] ?? 'film.mp4';
await renderFilm(film, sound);

// x264 may take its time here, so it gets a better picture out of 10 MB than any hardware encoder.
const rate = (10e6 * 8) / 40 - 128_000; // what is left for the picture. x264 stays a little below it.
// prettier-ignore
const twice = [
  '-c:v', 'libx264', '-preset', 'veryslow', '-tune', 'animation', '-aq-mode', '3', '-aq-strength', '0.9',
  '-b:v', `${rate}`, '-passlogfile', join(folder, 'pass'),
];
run('ffmpeg', '-v', 'error', '-y', '-i', film, ...twice, '-pass', '1', '-an', '-f', 'null', '-');
const small = film.replace(/\.mp4$/, '-10mb.mp4');
run('ffmpeg', '-v', 'error', '-y', '-i', film, ...twice, '-pass', '2', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', small);
console.log(`${small}: ${((await stat(small)).size / 1e6).toFixed(2)} MB`);
await rm(folder, { recursive: true });
