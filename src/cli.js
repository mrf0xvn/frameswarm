import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { check, doctor, render, stills } from './index.js';
import { findPage, isUrl } from './swarm.js';

const HELP = `Renders a canvas or WebGL page to an MP4.

  frameswarm <page> [-o video.mp4] [options]
  frameswarm stills <page> --at 0.5,3,12.25 [-o folder] [options]
  frameswarm check <page> [--frames 100] [options]
  frameswarm doctor

<page> is an HTML file ("scene.html?theme=dark" works), a folder with an index.html, or a URL.
It has to define
  window.seek = (seconds, frame) => { draw the frame at that time on a canvas }
  window.duration = 12        in seconds, or pass --duration
  window.ready = promise      optional, for pages that load things
or to animate itself, see --loop.

Only one canvas is recorded, so draw captions on it, not as HTML. Several browsers draw different
parts of the video, so a frame may depend on its time, but not on the frame before. seek may return
a promise. In a script of type module, write window.seek = ... instead of function seek.
A complete page: https://github.com/mrf0xvn/frameswarm/blob/main/examples/three.html

Video
  -o, --out <file>          scene.mp4 for scene.html by default, in the current folder
      --fps <rate>          30 by default; 60, 29.97, 24000/1001 ...
      --duration <seconds>
      --from <seconds>      start here. With --duration, only that section is rendered.
      --size <WxH>          browser window, 1920x1080 by default. The video has the size of the canvas.
      --qp <0-51>           quality, 20 by default. Lower values look better and make larger files.
      --codec <name>        h264 (default) or hevc
      --gop <frames>        keyframe interval, two seconds by default
      --audio <file>        add a soundtrack. The video keeps its length.
      --audio-bitrate <k>   192 by default
      --verify <frames>     how many frames of the finished file to compare with the page;
                            one per browser by default, 0 for none

Stills
  -o, --out <folder>        stills by default
      --at <seconds,...>    the times to save a frame at
      --every <seconds>     or one frame every so many seconds, up to --duration
      --format <name>       png (default), jpg or webp

Check
      --frames <n>          how many frames to draw twice, in order and out of order; 100 by default

Page
      --seek <expression>   the function that draws a frame, if it is not window.seek or window.frame
      --loop                for a page without such a function: runs its own requestAnimationFrame loop.
                            If the loop counts frames instead of using the time, add --workers 1.
      --canvas <selector>   the canvas, if there are several
      --root <folder>       folder to serve, if the page loads files from outside its own

Machine
      --workers <n>         number of browsers; by default 2 to 6 for a video, depending on its length and the processor
      --encoder <name>      auto (default), browser, ffmpeg, or an ffmpeg encoder such as libx264
      --chrome <file>       browser executable, also CHROME in the environment
      --angle <backend>     d3d11, metal, gl, vulkan, swiftshader ...
      --chrome-arg=<switch> one more switch for the browser, can be repeated
      --timeout <seconds>   how long to wait for a server or a page that does not answer; 120 by default

      --json                result as JSON on standard output
  -v, --verbose             show everything the page logs
      --version
  -h, --help

Documentation: https://github.com/mrf0xvn/frameswarm/tree/main/docs
`;

const text = /** @type {const} */ ({ type: 'string' });
const flag = /** @type {const} */ ({ type: 'boolean' });
const OPTIONS = {
  out: { ...text, short: 'o' }, fps: text, duration: text, from: text, size: text, qp: text, codec: text, gop: text, audio: text,
  'audio-bitrate': text, verify: text, at: text, every: text, format: text, frames: text, seek: text, loop: flag, canvas: text, root: text, workers: text,
  encoder: text, chrome: text, angle: text, 'chrome-arg': { ...text, multiple: true }, timeout: text, json: flag, verbose: { ...flag, short: 'v' }, version: flag, help: { ...flag, short: 'h' },
}; // prettier-ignore

/**
 * Writes to standard error, in place of the progress line if there is one.
 * @param {string} message
 */
const say = (message) => process.stderr.write(`${process.stderr.isTTY ? '\r\x1b[K' : ''}${message}\n`);

/** @param {string[]} args */
export async function main(args) {
  try {
    return await run(args);
  } catch (error) {
    const { message, stack } = /** @type {Error} */ (error);
    say(`frameswarm: ${process.env.DEBUG ? stack : message}`);
    return 1;
  }
}

/** @param {string[]} args */
async function run(args) {
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  if (values.version) {
    process.stdout.write(`${JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version}\n`);
    return 0;
  }
  const command = ['stills', 'check', 'doctor', 'render'].includes(positionals[0]) ? positionals.shift() : 'render';
  if (values.help || (command !== 'doctor' && positionals.length === 0)) {
    process.stdout.write(HELP);
    return values.help ? 0 : 1;
  }
  if (positionals.length > 1) throw new Error(`Unexpected argument: ${positionals[1]}`);

  const { seek, loop, canvas, root, chrome, angle } = values;
  const shared = {
    page: positionals[0], seek, loop, canvas, root, chrome, angle, chromeArgs: /** @type {string[] | undefined} */ (values['chrome-arg']),
    size: values.size === undefined ? undefined : parseSize(values.size),
    workers: number(values, 'workers', 1, 32),
    timeout: number(values, 'timeout', 1),
    /** @type {(level: string, message: string) => void} */
    onlog: (level, message) => {
      if (values.verbose || level === 'error' || level === 'warning') say(`[${level}] ${message}`);
    },
  }; // prettier-ignore
  const duration = number(values, 'duration', 0);
  const print = (/** @type {unknown} */ result) => {
    const short = (/** @type {string} */ _key, /** @type {unknown} */ value) => (typeof value === 'number' ? Math.round(value * 1000) / 1000 : value);
    process.stdout.write(`${JSON.stringify(result, short, 2)}\n`);
  };

  if (command === 'doctor') {
    print(await doctor({ chrome, angle, chromeArgs: shared.chromeArgs }));
    return 0;
  }

  if (command === 'stills') {
    const format = oneOf(values, 'format', /** @type {const} */ (['png', 'jpg', 'webp']));
    const times = moments(values.at, number(values, 'every', 0.001), duration);
    const files = await stills({ ...shared, times, out: values.out ?? 'stills', format, fps: values.fps });
    if (values.json) print(files);
    else process.stdout.write(`${files.join('\n')}\n`);
    return 0;
  }

  if (command === 'check') {
    const result = await check({ ...shared, duration, fps: values.fps, frames: number(values, 'frames', 1) });
    if (values.json) print(result);
    else process.stdout.write(`${findings(result)}\n`);
    return result.different.length ? 1 : 0;
  }

  const out = values.out ?? (await nameFor(shared.page));
  if (!/\.(mp4|m4v)$/i.test(out)) throw new Error(`frameswarm writes MP4 files. Give "${out}" a name that ends in .mp4`);
  const interrupted = new AbortController();
  process.once('SIGINT', () => interrupted.abort(new Error('Stopped'))); // the second time ends the process
  const result = await render({
    ...shared,
    duration,
    out,
    fps: values.fps,
    from: number(values, 'from', 0),
    qp: number(values, 'qp', 0, 51),
    gop: number(values, 'gop', 1),
    codec: oneOf(values, 'codec', /** @type {const} */ (['h264', 'hevc'])),
    encoder: values.encoder,
    audio: values.audio,
    audioBitrate: thousand(number(values, 'audio-bitrate', 32, 512)),
    verify: number(values, 'verify', 0),
    signal: interrupted.signal,
    onprogress: process.stderr.isTTY && !values.json ? showProgress() : undefined,
  });
  if (values.json) print(result);
  else say(summary(result));
  const wrong = result.verified.filter(({ same }) => !same);
  if (wrong.length) {
    const list = wrong.map(({ frame, worst }) => `${frame} (around x ${worst.x}, y ${worst.y})`).join(', ');
    throw new Error(
      [
        `These frames do not show what the page draws: ${list}.`,
        'Is something left over from another frame? "frameswarm check" finds out.',
        'If every frame builds on the one before, use --workers 1 --verify 0.',
        'If check finds nothing, try --encoder ffmpeg, and please report this with the output of "frameswarm doctor".',
      ].join('\n'),
    );
  }
  return 0;
}

/**
 * The name of the page, or of its folder if it is an index.html, with .mp4 at the end.
 * @param {string} page
 */
export async function nameFor(page) {
  const path = isUrl(page) ? new URL(page).pathname : (await findPage(page)).file;
  const name = basename(path.replace(/[\\/]index\.html?$/i, '')).replace(/\.html?$/i, '');
  return `${name.replace(/[<>:"|?*]/g, '-') || 'video'}.mp4`; // Windows does not allow these characters, or gives them a meaning
}

const MAX_FINDINGS = 20;

/** @param {Awaited<ReturnType<typeof check>>} result */
function findings({ frames, different }) {
  if (!different.length) return `${frames} frames look the same in two browsers, drawn in order and out of order.`;
  const lines = different.slice(0, MAX_FINDINGS).map(({ frame, seconds, difference, box: { left, top, right, bottom } }) => {
    return `  frame ${frame} (${seconds.toFixed(2)} s): up to ${difference} of 255, x ${left} to ${right}, y ${top} to ${bottom}`;
  });
  if (different.length > lines.length) lines.push(`  and ${different.length - lines.length} more`);
  return [`${different.length} of ${frames} frames depend on the browser, or on what was drawn before them:`, ...lines].join('\n');
}

/** @param {import('./render.js').RenderResult} result */
function summary({ out, frames, width, height, fps, duration, bytes, elapsed, startup, workers, encoder, verified }) {
  const lines = [
    `${out}`,
    `${frames} frames, ${width}x${height} at ${round(fps)} fps, ${(bytes / 1e6).toFixed(1)} MB, ${((bytes * 8) / duration / 1e6).toFixed(1)} Mbit/s`,
    `${elapsed.toFixed(1)} s with ${workers} ${workers === 1 ? 'browser' : 'browsers'} (${startup.toFixed(1)} s to start), ${Math.round(frames / elapsed)} fps, ${round(duration / elapsed)}x real time, ${encoder}`,
  ];
  if (verified?.length) {
    const lowest = verified.reduce((a, b) => (b.psnr < a.psnr ? b : a));
    const mean = verified.reduce((sum, { psnr }) => sum + psnr, 0) / verified.length;
    const shift = Math.max(...verified.map((check) => check.shift));
    lines.push(
      `${verified.length} ${verified.length === 1 ? 'frame' : 'frames'} compared with the page: ${mean.toFixed(1)} dB on average, lowest ${lowest.psnr.toFixed(1)} dB (frame ${lowest.frame}), colours within ${shift.toFixed(2)} of 255`,
    );
  }
  return lines.join('\n');
}

function showProgress() {
  let shown = 0;
  let start = 0;
  return (/** @type {{ frames: number, total: number, seconds: number }} */ { frames, total, seconds }) => {
    start ||= seconds;
    if (seconds - shown < 0.1 && frames < total) return;
    shown = seconds;
    const rate = frames / Math.max(seconds - start, 0.1);
    process.stderr.write(
      `\r${String(frames).padStart(String(total).length)}/${total} frames  ${Math.round(rate)} fps  ${Math.ceil((total - frames) / rate)} s left\x1b[K`,
    );
  };
}

/**
 * @param {string | undefined} at
 * @param {number | undefined} every
 * @param {number | undefined} duration
 */
function moments(at, every, duration) {
  if (at) {
    const times = at.split(',').map(Number);
    if (times.some((time) => !(time >= 0))) throw new Error(`--at takes seconds separated by commas, not "${at}"`);
    return times;
  }
  if (!every || !duration) throw new Error('Which moments? Pass --at 1,2.5 or --every 0.5 --duration 20');
  return Array.from({ length: Math.ceil(duration / every) }, (_, i) => i * every);
}

/** @param {string} value */
function parseSize(value) {
  const match = /^(\d+)x(\d+)$/i.exec(value);
  if (!match) throw new Error(`--size takes WIDTHxHEIGHT, not "${value}"`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * @param {Record<string, any>} values
 * @param {string} name
 * @param {number} min
 * @param {number} [max]
 */
function number(values, name, min, max = Infinity) {
  if (values[name] === undefined) return undefined;
  const value = Number(values[name]);
  if (!(value >= min && value <= max))
    throw new Error(`--${name} takes a number ${max === Infinity ? `from ${min}` : `from ${min} to ${max}`}, not "${values[name]}"`);
  return value;
}

/**
 * @template {string} T
 * @param {Record<string, any>} values
 * @param {string} name
 * @param {readonly T[]} choices
 * @returns {T | undefined}
 */
function oneOf(values, name, choices) {
  if (values[name] !== undefined && !choices.includes(values[name])) throw new Error(`--${name} is one of ${choices.join(', ')}, not "${values[name]}"`);
  return values[name];
}

/** @param {number | undefined} value */
const thousand = (value) => (value === undefined ? undefined : value * 1000);
/** @param {number} value */
const round = (value) => Math.round(value * 100) / 100;
