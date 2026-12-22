import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { parseArgs } from 'node:util';
import { check, doctor, render, stills } from './index.js';

const HELP = `Renders a canvas or WebGL page to an MP4, on every GPU cycle you have.

  frameswarm <page> [-o video.mp4] [options]
  frameswarm stills <page> --at 0.5,3,12.25 [-o folder] [options]
  frameswarm check <page> [--frames 100] [options]
  frameswarm doctor

<page> is an HTML file ("scene.html?w=1080&h=1920" works) or a URL. It has to define
  window.seek = (seconds, frame) => { draw exactly that moment on a canvas }
  window.duration = 12        in seconds, or pass --duration
  window.ready = promise      optional, for pages that load things
or to animate itself, see --loop.

Video
  -o, --out <file>          default: the name of the page with .mp4
      --fps <rate>          30 by default; 60, 29.97, 24000/1001 ...
      --duration <seconds>
      --from <seconds>      start in the middle, together with --duration for a short preview
      --size <WxH>          browser window, 1920x1080 by default. The video has the size of the canvas.
      --qp <0-51>           quality, lower is better and larger; 20 by default
      --codec <name>        h264 (default) or hevc
      --gop <frames>        keyframe distance, two seconds by default
      --audio <file>        add a soundtrack. The length of the picture rules.
      --audio-bitrate <k>   192 by default
      --verify <frames>     decode this many frames of the finished file and compare them with the page;
                            one per browser by default, 0 for none

Stills
      --at <seconds,...>    the moments to save
      --every <seconds>     or one picture every so often, up to --duration
      --format <name>       png (default), jpg or webp

Check
      --frames <n>          how many frames to draw twice, in order and out of order; 100 by default

Page
      --seek <expression>   the function that draws a frame, if it is not window.seek
      --loop                there is no such function: the page animates itself with requestAnimationFrame.
                            If it counts frames instead of going by the time, add --workers 1.
      --canvas <selector>   the canvas, if there are several
      --root <folder>       folder to serve, if the page loads files from outside its own

Machine
      --workers <n>         browsers side by side; by default 2 to 6, depending on the length and the processor
      --encoder <name>      auto (default), browser, ffmpeg, or an ffmpeg encoder such as libx264
      --chrome <file>       browser executable, also CHROME in the environment
      --angle <backend>     d3d11, metal, gl, vulkan, swiftshader ...
      --chrome-arg=<switch> one more switch for the browser, can be repeated
      --timeout <seconds>   give up on a page that stays silent this long; 120 by default

      --json                result as JSON on standard output
  -v, --verbose             show everything the page logs
      --version
  -h, --help
`;

const text = /** @type {const} */ ({ type: 'string' });
const flag = /** @type {const} */ ({ type: 'boolean' });
const OPTIONS = {
  out: { ...text, short: 'o' }, fps: text, duration: text, from: text, size: text, qp: text, codec: text, gop: text, audio: text,
  'audio-bitrate': text, verify: text, at: text, every: text, format: text, frames: text, seek: text, loop: flag, canvas: text, root: text, workers: text,
  encoder: text, chrome: text, angle: text, 'chrome-arg': { ...text, multiple: true }, timeout: text, json: flag, verbose: { ...flag, short: 'v' }, version: flag, help: { ...flag, short: 'h' },
}; // prettier-ignore

/** Rounding can move the average of a plain picture by one step of 255. Mixed up colour ranges move it by five and more. */
const SAME_COLOUR_STEPS = 2;

/** @param {string[]} args */
export async function main(args) {
  try {
    return await run(args);
  } catch (error) {
    const { message, stack } = /** @type {Error} */ (error);
    process.stderr.write(`\nframeswarm: ${process.env.DEBUG ? stack : message}\n`);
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
      if (values.verbose || level === 'error' || level === 'warning') process.stderr.write(`\r[${level}] ${message}\x1b[K\n`);
    },
  }; // prettier-ignore
  const duration = number(values, 'duration', 0);
  const print = (/** @type {unknown} */ result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);

  if (command === 'doctor') {
    print(await doctor({ chrome, angle, chromeArgs: shared.chromeArgs }));
    return 0;
  }

  if (command === 'stills') {
    const format = oneOf(values, 'format', /** @type {const} */ (['png', 'jpg', 'webp']));
    const files = await stills({ ...shared, times: moments(values.at, number(values, 'every', 0.001), duration), out: values.out ?? 'stills', format });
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

  const name = basename(shared.page.replace(/[?#].*$/s, '')) || 'video';
  const result = await render({
    ...shared,
    duration,
    out: values.out ?? `${basename(name, extname(name))}.mp4`,
    fps: values.fps,
    from: number(values, 'from', 0),
    qp: number(values, 'qp', 0, 51),
    gop: number(values, 'gop', 1),
    codec: oneOf(values, 'codec', /** @type {const} */ (['h264', 'hevc'])),
    encoder: values.encoder,
    audio: values.audio,
    audioBitrate: thousand(number(values, 'audio-bitrate', 32, 512)),
    verify: number(values, 'verify', 0),
    onprogress: process.stderr.isTTY && !values.json ? showProgress() : undefined,
  });
  if (values.json) print(result);
  else process.stderr.write(`\r${summary(result)}\x1b[K\n`);
  const { verified = [] } = result;
  const wrong = verified.filter(({ same }) => !same);
  if (wrong.length) {
    const list = wrong.map(({ frame, worst }) => `${frame} (around x ${worst.x}, y ${worst.y})`).join(', ');
    throw new Error(`These frames do not show what the page draws: ${list}. Is something left over from another frame? "frameswarm check" finds out. If every frame builds on the one before, use --workers 1 --verify 0.`);
  }
  const tinted = verified.filter(({ shift }) => shift > SAME_COLOUR_STEPS);
  if (tinted.length) {
    const list = tinted.map(({ frame, shift }) => `${frame} (off by ${shift.toFixed(1)} of 255)`).join(', ');
    throw new Error(`The colours of these frames are wrong: ${list}. Try again with --encoder ffmpeg, and please report this with the output of "frameswarm doctor".`);
  }
  return 0;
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
    lines.push(`${verified.length} ${verified.length === 1 ? 'frame' : 'frames'} compared with the page: ${mean.toFixed(1)} dB on average, lowest ${lowest.psnr.toFixed(1)} dB (frame ${lowest.frame}), colours within ${shift.toFixed(2)} of 255`);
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
    process.stderr.write(`\r${String(frames).padStart(String(total).length)}/${total} frames  ${Math.round(rate)} fps  ${Math.ceil((total - frames) / rate)} s left\x1b[K`);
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
  if (!(value >= min && value <= max)) throw new Error(`--${name} takes a number ${max === Infinity ? `from ${min}` : `from ${min} to ${max}`}, not "${values[name]}"`);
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
