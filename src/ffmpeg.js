import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';

/**
 * How to ask each encoder for constant quality.
 * @type {Record<string, (qp: number) => string[]>}
 */
const QUALITY = {
  h264_nvenc: (qp) => ['-preset', 'p4', '-rc', 'constqp', '-qp', `${qp}`, '-bf', '0'],
  hevc_nvenc: (qp) => ['-preset', 'p4', '-rc', 'constqp', '-qp', `${qp}`, '-bf', '0'],
  h264_videotoolbox: (qp) => ['-q:v', `${Math.max(1, 100 - 2 * qp)}`],
  hevc_videotoolbox: (qp) => ['-q:v', `${Math.max(1, 100 - 2 * qp)}`],
  h264_qsv: (qp) => ['-global_quality', `${qp}`],
  hevc_qsv: (qp) => ['-global_quality', `${qp}`],
  h264_amf: (qp) => ['-rc', 'cqp', '-qp_i', `${qp}`, '-qp_p', `${qp}`],
  hevc_amf: (qp) => ['-rc', 'cqp', '-qp_i', `${qp}`, '-qp_p', `${qp}`],
  libx264: (qp) => ['-preset', 'veryfast', '-crf', `${qp}`],
  libx265: (qp) => ['-preset', 'fast', '-crf', `${qp}`, '-x265-params', 'log-level=error'],
};
const PREFERENCE = {
  h264: ['h264_nvenc', 'h264_videotoolbox', 'h264_qsv', 'h264_amf', 'libx264'],
  hevc: ['hevc_nvenc', 'hevc_videotoolbox', 'hevc_qsv', 'hevc_amf', 'libx265'],
};
const BT709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'];

/**
 * @param {string[]} args
 * @param {AbortSignal} [signal]
 * @returns {Promise<Buffer>} what it wrote to its standard output
 */
async function run(args, signal) {
  const child = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    killSignal: 'SIGKILL',
    signal,
  });
  /** @type {Buffer[]} */
  const output = [];
  let stderr = '';
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const [code] = await once(child, 'close');
  if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${stderr.trim().slice(-1000)}`);
  return Buffer.concat(output);
}

/** Names of the encoders that can be asked for. */
export const ENCODERS = Object.keys(QUALITY);

/** @param {string} encoder */
export const codecOf = (encoder) => (/hevc|265/.test(encoder) ? 'hevc' : 'h264'); // Apple's players want the tag hvc1 for the first

/** Whether ffmpeg can be started at all. */
export function hasFfmpeg() {
  return run(['-version']).then(
    () => true,
    () => false,
  );
}

/**
 * The first encoder that really works on this machine. Being listed by `ffmpeg -encoders` says nothing about the hardware.
 * @param {'h264' | 'hevc'} codec
 * @param {AbortSignal} [signal]
 */
export async function pickEncoder(codec, signal) {
  for (const name of PREFERENCE[codec]) {
    const works = await run(['-f', 'lavfi', '-i', 'color=s=256x256:d=0.1', '-c:v', name, '-f', 'null', '-'], signal).then(
      () => true,
      () => false,
    );
    if (works) return name;
  }
  throw new Error(`ffmpeg has no working ${codec} encoder`);
}

/**
 * Adds a soundtrack to a finished video. The video is copied, and its length rules: longer sound is cut, shorter
 * sound is followed by silence. Surround sound becomes stereo. (`-shortest` would drop frames from the end of the video instead.)
 * @param {{ video: string, audio: string, out: string, from: number, seconds: number, bitrate: number, signal?: AbortSignal }} job
 *   `from` is where in the sound the video starts
 */
export function addAudio({ video, audio, out, from, seconds, bitrate, signal }) {
  return run([
    '-i', video, '-ss', from.toFixed(6), '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', `${bitrate}`,
    '-af', 'aformat=channel_layouts=mono|stereo,apad', '-t', seconds.toFixed(6), '-movflags', '+faststart', '-f', 'mp4', out,
  ], signal); // prettier-ignore
}

/**
 * Encodes raw frames outside the browser: one ffmpeg process per run of frames, joined without re-encoding at the end.
 * Used when the browser has no hardware encoder, or when an encoder is asked for by name.
 */
export class FfmpegSink {
  /** @type {Map<number, { child: import('node:child_process').ChildProcess, closed: Promise<any[]>, from: number, frames: number, path: string, stderr: string }>} */
  #open = new Map();
  /** @type {{ from: number, frames: number, path: string }[]} */
  #parts = [];
  #count = 0;
  #closed = false;

  /**
   * @param {{ out: string, folder: string, encoder: string, qp: number, gop: number, fps: { num: number, den: number }, width: number, height: number, signal?: AbortSignal }} options
   */
  constructor(options) {
    this.options = options;
  }

  /** @param {{ out: string, codec: 'h264' | 'hevc', encoder: string | null, qp: number, gop: number, fps: { num: number, den: number }, width: number, height: number, signal?: AbortSignal }} options */
  static async create({ codec, encoder, ...options }) {
    const name = encoder ?? (await pickEncoder(codec, options.signal));
    const folder = await mkdtemp(join(dirname(resolve(options.out)), '.frameswarm-'));
    return new FfmpegSink({ ...options, encoder: name, folder });
  }

  /**
   * @param {number} worker
   * @param {number} from
   */
  begin(worker, from) {
    if (this.#closed) throw new Error('The render has ended'); // or this ffmpeg would wait for frames for ever
    const { folder, encoder, qp, gop, fps, width, height } = this.options;
    const path = join(folder, `${this.#count++}.mp4`); // Matroska would round the time of every frame to a millisecond
    const padded = Math.ceil(width / 4) * 4;
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'nv12', '-video_size', `${padded}x${height}`, '-framerate', `${fps.num}/${fps.den}`, ...BT709, '-i', 'pipe:0',
      ...(padded === width ? [] : ['-vf', `crop=${width}:${height}:0:0`]),
      '-c:v', encoder, ...(codecOf(encoder) === 'hevc' ? ['-tag:v', 'hvc1'] : []), ...QUALITY[encoder](qp), '-g', `${gop}`, '-pix_fmt', encoder.startsWith('lib') ? 'yuv420p' : 'nv12', ...BT709, path,
    ]; // prettier-ignore
    const child = spawn(FFMPEG, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    const part = { child, closed: once(child, 'close'), from, frames: 0, path, stderr: '' };
    child.stderr.on('data', (chunk) => (part.stderr += chunk));
    child.stdin.on('error', () => {}); // reported through the exit code
    this.#open.set(worker, part);
  }

  /**
   * Resolves when ffmpeg has taken the frame, or is gone, which `end` reports.
   * @param {number} worker
   * @param {number} _frame
   * @param {Buffer} data
   * @returns {Promise<void>}
   */
  write(worker, _frame, data) {
    const part = this.#open.get(worker);
    const input = part?.child.stdin;
    if (!part || !input) return Promise.resolve();
    part.frames++;
    return new Promise((resolve) => input.write(data, () => resolve()));
  }

  /** @param {number} worker */
  async end(worker) {
    const part = this.#open.get(worker);
    if (!part) return;
    this.#open.delete(worker);
    part.child.stdin?.end();
    const [code] = await part.closed;
    if (code !== 0) throw new Error(`${this.options.encoder} failed (${code}): ${part.stderr.trim().slice(-1000)}`);
    this.#parts.push(part);
  }

  /**
   * Drops the unfinished part of a worker that died. All of its run is missing now.
   * @param {number} worker
   * @param {{ from: number }} run
   */
  abandon(worker, { from }) {
    this.#kill(worker);
    return from;
  }

  /** @param {number} frame */
  #partWith(frame) {
    return this.#parts.find(({ from, frames }) => frame >= from && frame < from + frames);
  }

  /**
   * Whether the part with this frame is complete.
   * @param {number} frame
   */
  has(frame) {
    return this.#partWith(frame) !== undefined;
  }

  /**
   * The frame as a player gets it, in I420.
   * @param {number} frame
   */
  async excerpt(frame) {
    const part = this.#partWith(frame);
    if (!part) throw new Error('Nothing has been encoded');
    const { fps, signal } = this.options;
    const seconds = Math.max(0, ((frame - part.from - 0.5) * fps.den) / fps.num); // halfway from the frame before, where rounding does no harm
    const args = ['-ss', seconds.toFixed(6), '-i', part.path, '-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1'];
    return { picture: await run(args, signal) };
  }

  /**
   * Joins the parts, adds the sound and returns the size of the file.
   * @param {{ audio: string | null, from: number, seconds: number, bitrate: number }} options
   */
  async finish({ audio, from, seconds, bitrate }) {
    const { out, folder, fps, signal } = this.options;
    const list = join(folder, 'list.txt');
    this.#parts.sort((a, b) => a.from - b.from);
    // The length says where the next part starts. Left to itself, ffmpeg would guess it from the last frame.
    const entry = (/** @type {{ path: string, frames: number }} */ { path, frames }) =>
      `file '${path.replaceAll('\\', '/').replaceAll("'", "'\\''")}'\nduration ${((frames * fps.den) / fps.num).toFixed(6)}\n`;
    await writeFile(list, this.#parts.map(entry).join(''));
    const joined = join(folder, 'video.mp4');
    await run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', joined], signal);
    if (audio) await addAudio({ video: joined, audio, out, from, seconds, bitrate, signal });
    else await rename(joined, out);
    return (await stat(out)).size;
  }

  /**
   * Asked politely, ffmpeg would first wait for the frame it is reading, which never comes.
   * @param {number} worker
   */
  #kill(worker) {
    this.#open.get(worker)?.child.kill('SIGKILL');
    this.#open.delete(worker);
  }

  async close() {
    this.#closed = true;
    for (const worker of [...this.#open.keys()]) this.#kill(worker);
    await rm(this.options.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
