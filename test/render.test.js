import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../src/chrome.js';
import { check as compare, render, stills } from '../src/index.js';

// These tests start real browsers. On a machine without a GPU, set ANGLE=swiftshader.
const page = (query = '') => `${fileURLToPath(new URL('./pages/counter.html', import.meta.url))}?${query}`;
const size = { width: 320, height: 240 };
const angle = process.env.ANGLE;
const quiet = { onlog: () => {} };
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const hasChrome = (() => {
  try {
    return Boolean(findChrome());
  } catch {
    return false;
  }
})();

/** Decodes a video with ffmpeg and reads the number in every frame. */
function numbers(file) {
  const filter = 'crop=320:160:0:40,scale=8:2:flags=area,format=gray';
  const { stdout, stderr } = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', filter, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
  assert.equal(stderr.toString(), '');
  return Array.from({ length: stdout.length / 16 }, (_, i) => stdout.subarray(i * 16, i * 16 + 16).reduce((sum, value, bit) => sum + (value > 128 ? 2 ** bit : 0), 0));
}

/** Mean of the luma samples of the first frame, 16 for black to 235 for white. */
function luma(file) {
  const { stdout } = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-']);
  return stdout.subarray(0, 320 * 240).reduce((sum, value) => sum + value, 0) / (320 * 240);
}

const RATE = 48000;

/** A mono WAV file of silence with single loud samples at the given positions. */
function clicks(seconds, positions) {
  const data = Buffer.alloc(seconds * RATE * 2);
  for (const position of positions) data.writeInt16LE(30000, position * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  [[16, 16, 4], [1, 20, 2], [1, 22, 2], [RATE, 24, 4], [RATE * 2, 28, 4], [2, 32, 2], [16, 34, 2]].forEach(([value, at, size]) => header.writeUIntLE(value, at, size));
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Positions of the loudest sample in every second of a video's sound, as a player presents it. */
function heard(file) {
  const { stdout } = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a', '-ac', '1', '-ar', `${RATE}`, '-f', 's16le', '-'], { maxBuffer: 1 << 30 });
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length / 2);
  const peaks = [];
  for (let from = 0; from < samples.length; from += RATE) {
    const second = samples.subarray(from, from + RATE);
    const peak = second.reduce((best, value, i) => (Math.abs(value) > Math.abs(second[best]) ? i : best), 0);
    if (Math.abs(second[peak]) > 1000) peaks.push(from + peak);
  }
  return { peaks, length: samples.length };
}

/** Presentation times of the frames in microseconds. */
function times(file) {
  const { stdout } = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file]);
  return stdout.toString().trim().split(/\s+/).map((line) => Math.round(parseFloat(line) * 1e6));
}

const upTo = (count, first = 0) => Array.from({ length: count }, (_, i) => first + i);

describe('render', { skip: !hasChrome && 'no Chrome', concurrency: false }, () => {
  let folder;
  let out;
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), 'frameswarm-'));
    out = join(folder, 'out.mp4');
  });
  after(() => rm(folder, { recursive: true, maxRetries: 5, retryDelay: 200 }));

  const check = (first, count) => hasFfmpeg && assert.deepEqual(numbers(out), upTo(count, first));

  test('all frames, in order, from several browsers that steal from each other', async () => {
    const result = await render({ page: page('duration=30'), out, size, angle, workers: 4, gop: 10, verify: 12, ...quiet });
    assert.equal(result.frames, 900);
    check(0, 900);
    if (!result.verified.length) return; // encoded by ffmpeg
    assert.equal(result.verified.length, 12);
    for (const { frame, psnr, same, shift } of result.verified) assert.ok(same && psnr > 35 && shift < 1.5, `frame ${frame}: ${psnr} dB, shift ${shift}`);
  });

  test('a piece from the middle, at a broken frame rate', async () => {
    const result = await render({ page: page(), out, size, angle, workers: 2, fps: 29.97, from: 2, duration: 3, ...quiet });
    assert.equal(result.frames, 90);
    check(60, 90);
  });

  test('frames lost with a dying browser are rendered again', async () => {
    const log = [];
    const options = { page: page('via=webgl&crash=90&duration=8'), out, size, angle, workers: 2, gop: 20 };
    const result = await render({ ...options, onlog: (level, text) => log.push(`${level}: ${text}`) });
    assert.equal(result.frames, 240);
    check(0, 240);
    assert.ok(log.some((line) => /^warning: WebGL context lost/.test(line)), log.join('\n'));
  });

  for (const via of ['returned', 'offscreen', 'webgl', 'async&slow', 'deferred']) {
    test(`a page that draws via ${via}`, async () => {
      await render({ page: page(`via=${via}&duration=2`), out, size, angle, workers: 1, ...quiet });
      check(0, 60);
    });
  }

  for (const via of ['performance', 'date', 'calendar', 'stopwatch', 'patient']) {
    test(`a page that goes by the clock (${via})`, async () => {
      await render({ page: page(`via=${via}&duration=4`), out, size, angle, workers: 3, gop: 20, ...quiet });
      check(0, 120);
    });
  }

  for (const via of ['loop', 'async loop']) {
    test(`a page with nothing but an animation loop (${via})`, async () => {
      await render({ page: page(`via=${via}&duration=4`), out, size, angle, workers: 3, gop: 20, loop: true, ...quiet });
      check(0, 120);
    });
  }

  test('a page may throw away a WebGL context of its own', async () => {
    const log = [];
    await render({ page: page('probe&duration=1'), out, size, angle, workers: 1, onlog: (level, text) => log.push(`${level}: ${text}`) });
    check(0, 30);
    assert.deepEqual(log.filter((line) => /lost/.test(line)), []);
  });

  test('a page where every frame builds on the one before', async () => {
    const options = { page: page('via=steps&duration=3'), out, size, angle, loop: true, ...quiet };
    await render({ ...options, workers: 1 });
    if (hasFfmpeg) {
      const shown = numbers(out);
      assert.deepEqual(shown, upTo(90, shown[0]), 'one step for every frame');
    }
    const { verified } = await render({ ...options, workers: 3, gop: 10, verify: 5 });
    if (verified.length) assert.ok(verified.some(({ same }) => !same), 'several browsers cannot do this, and it is noticed');
  });

  test('check finds frames that depend on the ones before', async () => {
    const options = { size, angle, frames: 40, ...quiet };
    assert.deepEqual(await compare({ page: page('via=performance&duration=4'), ...options }), { frames: 40, different: [] });
    const { different } = await compare({ page: page('via=leaky&duration=4'), ...options });
    assert.ok(different.length > 5, `${different.length} found`);
    for (const { frame, seconds, difference, box } of different) {
      assert.equal(seconds, frame / 30);
      assert.ok(difference > 50 && box.top === 200 && box.bottom === 240, JSON.stringify({ frame, difference, box }));
    }
  });

  test('a seek function with another name', async () => {
    await render({ page: page('via=expression&duration=1'), out, size, angle, workers: 1, seek: 'window.film.show', canvas: 'canvas', ...quiet });
    check(0, 30);
  });

  test('a see-through canvas is shown on black', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
    for (const encoder of ['auto', 'libx264']) {
      await render({ page: page('via=half&duration=0.2'), out, size, angle, workers: 1, encoder, ...quiet });
      assert.ok(Math.abs(luma(out) - (16 + 219 * 0.5)) < 1.5, `${encoder}: ${luma(out)}`);
    }
  });

  test('raw frames through ffmpeg', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
    const result = await render({ page: page('duration=5'), out, size, angle, workers: 3, gop: 7, fps: 29.97, encoder: 'libx264', ...quiet });
    assert.equal(result.encoder, 'libx264');
    check(0, 150);
    assert.deepEqual(times(out), upTo(150).map((frame) => Math.round((frame * 1001e6) / 30000)), 'the joints do not show in the timing');
    assert.deepEqual(await readdir(folder), ['out.mp4'], 'nothing is left behind');
  });

  test('sound is in step with the picture to the sample, and does not change its length', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
    const audio = join(folder, 'clicks.wav');
    const expected = [12345, 60000, 100001, 190000];
    for (const [seconds, encoder] of [[4, 'auto'], [9, 'auto'], [2, 'auto'], [4, 'libx264'], [2, 'libx264']]) {
      await writeFile(audio, clicks(seconds, expected.filter((position) => position < seconds * RATE)));
      await render({ page: page('duration=4'), out, size, angle, workers: 2, gop: 20, audio, encoder, ...quiet });
      const { peaks, length } = heard(out);
      const inside = expected.filter((position) => position < Math.min(4, seconds) * RATE);
      assert.equal(peaks.length, inside.length, `${seconds} s of sound, ${encoder}`);
      peaks.forEach((peak, i) => assert.ok(Math.abs(peak - inside[i]) <= 1, `${encoder}: a click at ${inside[i]} is heard at ${peak}`));
      assert.ok(length <= 4 * RATE + 1024, 'the sound ends with the picture');
      check(0, 120);
      assert.deepEqual(times(out), upTo(120).map((frame) => Math.round((frame * 1e6) / 30)), 'evenly spaced frames');
    }
    await rm(audio);
  });

  test('errors say what is wrong, and leave no file', async () => {
    await rm(out, { force: true });
    const attempt = (options) => render({ out, size, angle, workers: 2, ...quiet, ...options });
    await assert.rejects(attempt({ page: page('throws') }), /Frame 40: Error: out of paint/);
    await assert.rejects(attempt({ page: page('via=nothing'), timeout: 1 }), /no seek function/);
    await assert.rejects(attempt({ page: 'no-such-page.html' }), /No such page/);
    await assert.rejects(attempt({ page: page(), audio: 'no-such-file.wav' }), /No such sound file/);
    assert.ok(!existsSync(out));
  });

  test('stills', async () => {
    const files = await stills({ page: page(), times: [0.5, 1, 2.25], out: join(folder, 'stills'), size, angle, ...quiet });
    assert.equal(files.length, 3);
    for (const file of files) assert.equal((await readFile(file)).toString('latin1', 1, 4), 'PNG');
  });

  for (const query of ['via=random', 'via=random&late']) {
    test(`random numbers are the same in every browser, and whichever frame came before (${query})`, async () => {
      const { frames, different } = await compare({ page: page(`${query}&duration=4`), size, angle, frames: 20, ...quiet });
      assert.deepEqual({ frames, different }, { frames: 20, different: [] });
      const files = await stills({ page: page(query), times: upTo(8), out: join(folder, 'random'), size, angle, ...quiet });
      const pictures = await Promise.all(files.map(async (file) => (await readFile(file)).toString('base64')));
      assert.equal(new Set(pictures).size, 8, 'every frame has numbers of its own');
    });
  }
});
