import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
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
  const { stdout, stderr } = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', filter, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], {
    maxBuffer: 1 << 30,
  });
  assert.equal(stderr.toString(), '');
  return Array.from({ length: stdout.length / 16 }, (_, i) =>
    stdout.subarray(i * 16, i * 16 + 16).reduce((sum, value, bit) => sum + (value > 128 ? 2 ** bit : 0), 0),
  );
}

/** Mean of the luma samples of the first frame, 16 for black to 235 for white. */
function luma(file) {
  const { stdout } = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-']);
  return stdout.subarray(0, 320 * 240).reduce((sum, value) => sum + value, 0) / (320 * 240);
}

const RATE = 48000;

/** A WAV file of silence with single loud samples at the given positions. With several channels, they are in the third, the centre. */
function clicks(seconds, positions, channels = 1) {
  const block = channels * 2;
  const data = Buffer.alloc(seconds * RATE * block);
  for (const position of positions) data.writeInt16LE(30000, position * block + (channels > 1 ? 4 : 0));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  [
    [16, 16, 4],
    [1, 20, 2],
    [channels, 22, 2],
    [RATE, 24, 4],
    [RATE * block, 28, 4],
    [block, 32, 2],
    [16, 34, 2],
  ].forEach(([value, at, size]) => header.writeUIntLE(value, at, size));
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
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=channels', '-of', 'csv=p=0', file]);
  return { peaks, length: samples.length, channels: parseInt(probe.stdout) };
}

/** Presentation times of the frames in microseconds. */
function times(file) {
  const { stdout } = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file]);
  return stdout
    .toString()
    .trim()
    .split(/\s+/)
    .map((line) => Math.round(parseFloat(line) * 1e6));
}

/** The browser's own encoder where there is one, and the way through ffmpeg. */
const encoders = hasFfmpeg ? ['auto', 'libx264'] : ['auto'];

const upTo = (count, first = 0) => Array.from({ length: count }, (_, i) => first + i);

/** A server that says yes to the first who asks and no to everybody else. */
async function once(use) {
  let asked = 0;
  const server = createServer((_, response) => response.setHeader('Access-Control-Allow-Origin', '*').end(asked++ ? 'no' : 'yes'));
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  await use(`http://127.0.0.1:${server.address().port}`);
  server.close();
  return asked;
}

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
    for (const encoder of encoders) {
      const result = await render({ page: page('duration=30'), out, size, angle, workers: 4, gop: 10, verify: 12, encoder, ...quiet });
      assert.equal(result.frames, 900);
      check(0, 900);
      assert.equal(result.verified.length, 12);
      for (const { frame, psnr, same, shift } of result.verified)
        assert.ok(same && psnr > 35 && shift < 1.5, `${encoder}, frame ${frame}: ${psnr} dB, shift ${shift}`);
    }
  });

  test('a piece from the middle, at a broken frame rate', async () => {
    const result = await render({ page: page(), out, size, angle, workers: 2, fps: 29.97, from: 2, duration: 3, ...quiet });
    assert.equal(result.frames, 90);
    check(60, 90);
  });

  test('frames lost with a dying browser are rendered again', async () => {
    const log = [];
    const asked = await once(async (url) => {
      const options = { page: page(`via=webgl&duration=8&crash=${url}`), out, size, angle, workers: 2, gop: 20 };
      const result = await render({ ...options, onlog: (level, text) => log.push(`${level}: ${text}`) });
      assert.equal(result.frames, 240);
    });
    assert.equal(asked, 2, 'the frame was drawn again');
    check(0, 240);
    assert.ok(
      log.some((line) => /^warning: WebGL context lost/.test(line)),
      log.join('\n'),
    );
  });

  test('a page where every frame builds on the one before survives that, too', async () => {
    for (const encoder of encoders) {
      const asked = await once(async (url) => {
        await render({ page: page(`via=steps&duration=3&crash=${url}`), out, size, angle, workers: 1, gop: 20, loop: true, encoder, ...quiet });
      });
      assert.equal(asked, 2, encoder);
      check(1, 90);
    }
  });

  test('a browser whose encoder does not start leaves the work to the others', async () => {
    const log = [];
    let result;
    // The window is larger than the canvas, so that the encoder is opened again when the page has loaded.
    const options = { out, size: { width: 640, height: 480 }, angle, workers: 3, gop: 20, onlog: (level, text) => log.push(`${level}: ${text}`) };
    await once(async (url) => void (result = await render({ page: page(`duration=4&refuse=${url}`), ...options })));
    check(0, 120);
    if (!/in the browser/.test(result.encoder)) return; // nothing to see on a machine where ffmpeg does it
    assert.equal(result.workers, 2);
    assert.deepEqual(log, ['warning: Only 2 of 3 browsers could encode. The graphics card may not take more videos at a time.']);
  });

  test('a window with an odd size', async () => {
    await render({ page: page('duration=1'), out, size: { width: 321, height: 241 }, angle, workers: 1, ...quiet });
    check(0, 30);
  });

  test('a page may load itself again, and open a dialog', async () => {
    const log = [];
    const options = { out, size, angle, workers: 3, gop: 20, onlog: (level, text) => log.push(`${level}: ${text}`) };
    await render({ page: page('duration=2&reloads&asks'), ...options });
    check(0, 60);
    assert.deepEqual([...new Set(log)], ['warning: The page has opened a dialog: May I?']);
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

  for (const via of ['loop', 'async loop', 'late loop', 'slow loop']) {
    test(`a page with nothing but an animation loop (${via})`, async () => {
      await render({ page: page(`via=${via}&duration=4`), out, size, angle, workers: 3, gop: 20, loop: true, ...quiet });
      check(0, 120);
    });
  }

  test('a page may throw away a WebGL context of its own', async () => {
    const log = [];
    await render({ page: page('probe&duration=1'), out, size, angle, workers: 1, onlog: (level, text) => log.push(`${level}: ${text}`) });
    check(0, 30);
    assert.deepEqual(
      log.filter((line) => /lost/.test(line)),
      [],
    );
  });

  test('a page where every frame builds on the one before', async () => {
    const options = { out, size, angle, loop: true, ...quiet };
    await render({ page: page('via=steps&duration=3'), ...options, workers: 1 });
    check(1, 90); // the first turn of the loop is the one that is thrown away
    for (const encoder of encoders) {
      for (const query of ['via=steps&duration=3', 'via=steps&dark&duration=3']) {
        const { verified } = await render({ page: page(query), ...options, workers: 3, gop: 10, verify: 5, encoder });
        assert.ok(
          verified.some(({ same }) => !same),
          `several browsers cannot do this, and it is noticed (${query}, ${encoder})`,
        );
      }
    }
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

  for (const seek of ['window.film.show', 'films[1].show', 'makeFilm()']) {
    test(`a seek function with another name (${seek})`, async () => {
      await render({ page: page('via=expression&duration=1'), out, size, angle, workers: 1, seek, canvas: 'canvas', ...quiet });
      check(0, 30);
    });
  }

  test('strong compression is not taken for a wrong picture', async () => {
    for (const encoder of encoders) {
      const { verified } = await render({ page: page('duration=1'), out, size, angle, workers: 1, verify: 5, qp: 46, encoder, ...quiet });
      assert.deepEqual(
        verified.map(({ frame, same }) => [frame, same]),
        [3, 9, 15, 21, 27].map((frame) => [frame, true]),
        encoder,
      );
    }
  });

  test('a render can be stopped, and leaves nothing behind', async () => {
    const stopped = join(folder, 'stopped');
    const moments = {
      'before it starts': (stop) => void stop(),
      'while the browsers start': (stop) => void setTimeout(stop, 300),
      'with the first frame': (stop) => stop,
      'with the last frame': (stop) => (progress) => progress.frames === progress.total && stop(),
    };
    for (const encoder of encoders) {
      for (const [name, when] of Object.entries(moments)) {
        const stopping = new AbortController();
        const onprogress = when(() => stopping.abort(new Error('enough')));
        const options = { page: page('duration=3'), out: join(stopped, 'out.mp4'), size, angle, workers: 2, encoder, signal: stopping.signal, ...quiet };
        await assert.rejects(render({ ...options, onprogress }), /^Error: enough$/, `${name}, ${encoder}`);
        assert.deepEqual(await readdir(stopped).catch(() => []), [], `${name}, ${encoder}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepEqual(await readdir(stopped), [], 'and nothing comes later');
    await rm(stopped, { recursive: true });
  });

  test('a file that the page uses is not overwritten', async () => {
    const own = join(folder, 'own');
    await mkdir(own);
    await copyFile(fileURLToPath(new URL('./pages/counter.html', import.meta.url)), join(own, 'clip.html'));
    await writeFile(join(own, 'clip.mp4'), 'precious');
    await assert.rejects(
      render({ page: join(own, 'clip.html?loads=clip.mp4'), out: join(own, 'clip.mp4'), size, angle, workers: 1, ...quiet }),
      /The page itself uses/,
    );
    assert.equal(await readFile(join(own, 'clip.mp4'), 'utf8'), 'precious');
    assert.deepEqual((await readdir(own)).sort(), ['clip.html', 'clip.mp4']);
    await rm(own, { recursive: true });
  });

  test('every browser is heard, but nothing twice', async () => {
    const log = [];
    await render({ page: page('talks&duration=4'), out, size, angle, workers: 2, verify: 0, onlog: (level, text) => log.push(text) });
    assert.deepEqual(log.filter((text) => /^(loading|frame)/.test(text)).sort(), ['frame 5', 'frame 95', 'loading']);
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
    assert.deepEqual(
      times(out),
      upTo(150).map((frame) => Math.round((frame * 1001e6) / 30000)),
      'the joints do not show in the timing',
    );
    assert.deepEqual(await readdir(folder), ['out.mp4'], 'nothing is left behind');
  });

  test('sound is in step with the picture to the sample, and does not change its length', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
    const wav = join(folder, 'clicks.wav');
    const positions = [100, 60000, 100001, 190000];
    const cases = [
      { seconds: 4 },
      { seconds: 9 },
      { seconds: 2 },
      { seconds: 4, from: 1 },
      { seconds: 4, channels: 6 }, // surround sound with something in the centre only, where films have their speech
      { seconds: 4, encoder: 'libx264' },
      { seconds: 2, encoder: 'libx264' },
      { seconds: 4, encoder: 'libx264', from: 1 },
      { seconds: 4, encoder: 'libx264', channels: 6 },
      { seconds: 1, from: 2 }, // it ends before the video starts
      { seconds: 4, format: 'aiff' }, // only ffmpeg can read this
    ];
    for (const { seconds, from = 0, channels, encoder = 'auto', format } of cases) {
      const name = JSON.stringify({ seconds, from, channels, encoder, format });
      let audio = wav;
      await writeFile(
        wav,
        clicks(
          seconds,
          positions.filter((position) => position < seconds * RATE),
          channels,
        ),
      );
      if (format) spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, (audio = join(folder, `clicks.${format}`))]);
      await render({ page: page('duration=4'), out, size, angle, workers: 2, gop: 20, audio, from, encoder, ...quiet });
      const { peaks, length, channels: heardChannels } = heard(out);
      assert.equal(heardChannels, channels > 2 ? 2 : 1, name);
      const expected = positions
        .filter((position) => position >= from * RATE && position < Math.min(4, seconds) * RATE)
        .map((position) => position - from * RATE);
      assert.equal(peaks.length, expected.length, name);
      peaks.forEach((peak, i) => assert.ok(Math.abs(peak - expected[i]) <= 1, `${name}: a click at ${expected[i]} is heard at ${peak}`));
      assert.ok(length <= (4 - from) * RATE + 1024, `${name}: the sound ends with the picture`);
      const frames = (4 - from) * 30;
      check(from * 30, frames);
      assert.deepEqual(
        times(out),
        upTo(frames).map((frame) => Math.round((frame * 1e6) / 30)),
        'evenly spaced frames',
      );
    }
    for (const file of await readdir(folder)) if (/^clicks/.test(file)) await rm(join(folder, file));
  });

  test('errors say what is wrong, and leave no file', async () => {
    await rm(out, { force: true });
    const attempt = (options) => render({ out, size, angle, workers: 2, ...quiet, ...options });
    await assert.rejects(attempt({ page: page('throws') }), /Frame 40: Error: out of paint/);
    await assert.rejects(attempt({ page: page('via=nothing'), timeout: 1 }), /no seek function/);
    await assert.rejects(attempt({ page: page('broken'), timeout: 1 }), /no seek function[^]*no such colour/);
    await assert.rejects(attempt({ page: 'no-such-page.html' }), /No such page/);
    await assert.rejects(attempt({ page: page(), audio: 'no-such-file.wav' }), /No such sound file/);
    const text = join(folder, 'text');
    await writeFile(text, 'neither a sound nor a program', { mode: 0o644 });
    await assert.rejects(attempt({ page: page(), audio: text }), /ffmpeg/);
    await assert.rejects(attempt({ page: page(), chrome: join(folder, 'no-such-browser') }), /^Error: No browser at/);
    await assert.rejects(attempt({ page: page(), chrome: 'no-such-browser' }), /^Error: No browser called no-such-browser in the PATH/);
    await assert.rejects(attempt({ page: page(), chrome: text }), /^Error: Could not start /);
    await assert.rejects(attempt({ page: page(), chrome: process.execPath }), /^Error: Chrome exited with code 9 while starting\n.*bad option/);
    await rm(text);
    await assert.rejects(attempt({ page: page(), codec: 'hevc', encoder: 'libx264' }), /libx264 does not make hevc/);
    await assert.rejects(attempt({ page: page(), encoder: 'x264' }), /Unknown encoder x264/);
    await assert.rejects(attempt({ page: page('duration=2'), from: 5 }), /The video is only 2 s long, so it cannot start at 5 s/);
    await assert.rejects(attempt({ page: page('odd') }), /321x240\. Video needs an even width/);
    assert.ok(!existsSync(out));
  });

  test('a server that never answers is given up on', async () => {
    const server = createServer(() => {});
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    const url = `http://127.0.0.1:${server.address().port}/`;
    await assert.rejects(render({ page: url, out, size, angle, workers: 1, timeout: 1, ...quiet }), new RegExp(`No sign of life from ${url}`));
    server.closeAllConnections();
    server.close();
  });

  test('a page with an error does not make anyone doubt the encoder', async () => {
    const usual = process.env.FRAMESWARM_CACHE;
    process.env.FRAMESWARM_CACHE = join(folder, 'cache');
    try {
      await assert.rejects(render({ page: page('via=nothing'), out, size, angle, workers: 1, timeout: 0.1, ...quiet }), /no seek function/);
      const known = await readFile(join(folder, 'cache', 'encoders.json'), 'utf8').catch(() => '{}');
      assert.ok(!Object.values(JSON.parse(known).results ?? {}).includes(null), known);
    } finally {
      if (usual === undefined) delete process.env.FRAMESWARM_CACHE;
      else process.env.FRAMESWARM_CACHE = usual;
      await rm(join(folder, 'cache'), { recursive: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  test('a 2D canvas as a texture has the right colours, and nothing else changes', async () => {
    const textures = fileURLToPath(new URL('./pages/textures.html', import.meta.url));
    assert.equal((await stills({ page: textures, times: [0], out: join(folder, 'textures'), size, angle, ...quiet })).length, 1);
  });

  test('stills', async () => {
    const files = await stills({ page: page('odd'), times: [0.5, 1, 2.25], out: join(folder, 'stills'), size, angle, ...quiet });
    assert.equal(files.length, 3);
    for (const file of files) assert.equal((await readFile(file)).toString('latin1', 1, 4), 'PNG');
  });

  test('what a page keeps from its first frame is the same in every browser', async () => {
    const { frames, different } = await compare({ page: page('via=first&duration=4'), size, angle, frames: 20, ...quiet });
    assert.deepEqual({ frames, different }, { frames: 20, different: [] });
  });

  for (const query of ['via=random', 'via=random&late', 'via=random&watched', 'via=random&batches']) {
    test(`random numbers are the same in every browser, and whichever frame came before (${query})`, async () => {
      const { frames, different } = await compare({ page: page(`${query}&duration=4`), size, angle, frames: 20, ...quiet });
      assert.deepEqual({ frames, different }, { frames: 20, different: [] });
      const files = await stills({ page: page(query), times: upTo(8), out: join(folder, 'random'), size, angle, ...quiet });
      const pictures = await Promise.all(files.map(async (file) => (await readFile(file)).toString('base64')));
      assert.equal(new Set(pictures).size, 8, 'every frame has numbers of its own');
    });
  }
});
