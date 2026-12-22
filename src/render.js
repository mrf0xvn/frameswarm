import { readFile, rename, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { addAudio, FfmpegSink, hasFfmpeg } from './ffmpeg.js';
import { Swarm } from './swarm.js';
import { countFrames, parseFps } from './fps.js';
import { encodeAudio, isKnownToFail, probeEncoder, remember } from './helper.js';
import { Scheduler } from './scheduler.js';
import { Mp4Sink } from './sink.js';

/**
 * @typedef {object} RenderOptions
 * @property {string} page an HTML file, optionally with a query string, or an http(s) URL
 * @property {string} out the MP4 to write
 * @property {string} [root] folder to serve; the current folder when the page is inside it, else the page's own
 * @property {number | string} [fps] 30 by default; "30000/1001" and 29.97 are understood
 * @property {number} [duration] seconds; `window.duration` of the page by default
 * @property {number} [from] first second to render, 0 by default
 * @property {{ width: number, height: number }} [size] browser window, 1920x1080 by default; the video has the size of the canvas
 * @property {'h264' | 'hevc'} [codec]
 * @property {number} [qp] constant quantizer, 0 to 51; lower is better and larger; 20 by default
 * @property {number} [gop] frames from one keyframe to the next, two seconds by default
 * @property {number} [workers] browsers to run side by side; by default as many as the length of the video is worth
 * @property {string} [audio] sound file to add
 * @property {number} [audioBitrate] bits per second, 192000 by default
 * @property {string} [seek] expression for the function that draws a frame; `window.seek` or `window.frame` by default
 * @property {boolean} [loop] the page has no such function: run its own requestAnimationFrame loop, one turn for every frame
 * @property {string} [canvas] CSS selector; by default the canvas is found
 * @property {string} [encoder] "auto", "browser", "ffmpeg", or the name of an ffmpeg encoder
 * @property {number} [verify] how many frames to decode again and compare with the page. One per browser by default, but
 *   none for a loop in a single browser: that is for pages where every frame builds on the one before.
 * @property {number} [timeout] seconds until a silent page is given up on, 120 by default
 * @property {string} [chrome] browser executable
 * @property {string} [angle] ANGLE backend, for example "vulkan" or "swiftshader"
 * @property {string[]} [chromeArgs] more command line switches for the browser
 * @property {(progress: { frames: number, total: number, seconds: number }) => void} [onprogress]
 * @property {(level: string, text: string) => void} [onlog] console messages and errors of the page
 */

/**
 * @typedef {object} RenderResult
 * @property {string} out
 * @property {number} width
 * @property {number} height
 * @property {number} frames
 * @property {number} fps
 * @property {number} duration length of the video in seconds
 * @property {number} bytes
 * @property {string} encoder
 * @property {number} workers
 * @property {number} elapsed seconds from the call to the finished file
 * @property {number} startup seconds of that until the first page could draw
 * @property {Verified[]} [verified] frames of the finished file, compared with the page
 */

/** @typedef {import('./worker.js').Measured & { frame: number, same: boolean }} Verified `same` is false when something else is in the picture */

const LONGEST_RUN_SECONDS = 60;
const RAW_FRAMES_IN_FLIGHT = 4;

/** More browsers than this fight over the GPU instead of feeding it. */
const MAX_WORKERS = 6;
/**
 * Starting a browser and its encoder costs the others about a third of a second. For ten seconds of video, two are
 * faster than six; from 3000 frames on, all six are worth it.
 */
const FRAMES_PER_WORKER = 600;

/**
 * Chrome for Windows copies a canvas twice on its way into the encoder and waits for the GPU in between. This switch
 * hands the texture over as it is, which is worth 40 % more frames per second. It is off by default in Chrome and
 * the colours it makes depend on the graphics driver, so it is only used after the encoder has passed `probeEncoder`.
 */
const DIRECT = '--enable-features=MediaFoundationD3DVideoProcessing';

/**
 * Before Chrome for Windows opens an encoder, it opens another one to see whether that can do more than 1920x1080 at 30
 * frames per second, and throws it away. That takes 0.3 seconds, and 0.8 with six browsers waiting for one another.
 */
const SMALL = '--disable-features=ExpandMediaFoundationEncodingResolutions';

/** @param {Pick<Job, 'size' | 'fps'>} job */
const isSmall = ({ size: { width, height }, fps }) => Math.max(width, height) <= 1920 && Math.min(width, height) <= 1080 && fps.num <= 30 * fps.den;

/** @param {number} [frames] of the video, if that is known */
export function defaultWorkers(frames = Infinity) {
  return Math.min(MAX_WORKERS, Math.max(2, Math.floor(availableParallelism() / 4)), 1 + Math.ceil(frames / FRAMES_PER_WORKER));
}

/**
 * The length of the video, if the page has it in plain sight as `window.duration = 12`. It takes a second until the page
 * itself can be asked, and by then it is too late to decide how many browsers to start.
 * @param {string} page
 */
async function durationInSource(page) {
  if (/^https?:/.test(page)) return undefined;
  const html = await readFile(page.split(/[?#]/, 1)[0], 'utf8').catch(() => '');
  const found = /\bwindow\.duration\s*=\s*(\d+(?:\.\d+)?)\s*;/.exec(html);
  return found ? Number(found[1]) : undefined;
}

/**
 * Renders a page to an MP4.
 * @param {RenderOptions} options
 * @returns {Promise<RenderResult>}
 */
export async function render(options) {
  const { fps: rate = 30, encoder = 'auto', audio, from = 0 } = options;
  const fps = parseFps(rate);
  const frames = (/** @type {number} */ seconds) => (seconds * fps.num) / fps.den;
  if (audio && !(await stat(audio).catch(() => null))) throw new Error(`No such sound file: ${resolve(audio)}`);
  const started = performance.now();
  const length = options.duration ?? (await durationInSource(options.page));
  const workers = options.workers ?? defaultWorkers(length && frames(Math.max(0, length - (options.duration ? 0 : from))));
  /** @type {Job} */
  const job = {
    size: { width: 1920, height: 1080 },
    codec: 'h264',
    qp: 20,
    workers,
    timeout: 120,
    verify: options.loop && workers === 1 ? 0 : workers,
    chromeArgs: [],
    onlog: () => {},
    ...defined(options),
    out: resolve(options.out),
    audio: audio && resolve(audio),
    audioBitrate: options.audioBitrate ?? 192000,
    fps,
    gop: options.gop ?? Math.max(1, Math.round(frames(2))),
    base: Math.round(frames(from)),
    longest: Math.round(frames(LONGEST_RUN_SECONDS)),
    encoder: ['auto', 'browser', 'ffmpeg'].includes(encoder) ? null : encoder,
    since: () => (performance.now() - started) / 1000,
  };

  /** @type {Way[]} */
  const ways = [];
  if (encoder === 'auto' || encoder === 'browser') {
    if (process.platform === 'win32') ways.push(...(isSmall(job) ? /** @type {Way[]} */ (['small direct']) : []), 'direct');
    ways.push('browser');
  }
  if (encoder !== 'browser') ways.push('ffmpeg');
  for (const way of ways) {
    const hopeless = way === 'ffmpeg' ? !(await hasFfmpeg()) : await isKnownToFail({ angle: job.angle, args: switches(way, job) }, job.codec);
    if (hopeless) continue;
    const result = await renderVia(way, job);
    if (result) return result;
  }
  throw new Error(`This browser has no hardware ${job.codec} encoder${encoder === 'browser' ? '' : ', and ffmpeg, which would do the work instead, was not found'}`);
}

/**
 * How frames get to the encoder: through the browser's hardware encoder, with or without the short cut, or as raw
 * pictures to ffmpeg. Where the video is small enough, `small` spares the browser a test.
 * @typedef {'small direct' | 'direct' | 'browser' | 'ffmpeg'} Way
 *
 * @typedef {object} OwnOptions
 * @property {import('./fps.js').Fps} fps
 * @property {number} gop
 * @property {number} base number of the first frame to render
 * @property {number} longest frames in the longest run
 * @property {number} audioBitrate
 * @property {string | null} encoder name of an ffmpeg encoder, if one was asked for
 * @property {() => number} since seconds since the start
 *
 * @typedef {Omit<RenderOptions, keyof OwnOptions | 'from'> & OwnOptions
 *   & Required<Pick<RenderOptions, 'size' | 'codec' | 'qp' | 'workers' | 'timeout' | 'verify' | 'chromeArgs' | 'onlog'>>} Job
 */

/**
 * @param {Way} way
 * @param {Pick<Job, 'codec' | 'chromeArgs'>} job
 */
function switches(way, { codec, chromeArgs }) {
  const more = [];
  if (way === 'direct' || way === 'small direct') more.push(DIRECT);
  if (way === 'small direct') more.push(SMALL);
  // Looking for an HEVC encoder takes Chrome half a second, right when it should start encoding.
  if (way !== 'ffmpeg' && codec === 'h264') more.push('--disable-features=PlatformHEVCEncoderSupport');
  return [...more, ...chromeArgs];
}

/**
 * @param {Way} way
 * @param {Job} job
 * @returns {Promise<RenderResult | null>} null when this machine cannot do it this way
 */
async function renderVia(way, job) {
  const { page, root, size, timeout, angle, audio, fps, gop, codec, qp, workers, since } = job;
  const partial = `${job.out}.partial`;
  const chromeArgs = switches(way, job);
  const files = audio ? { audio } : undefined;
  const swarm = await Swarm.open({ page, root, size, files, timeout: timeout * 1000, chrome: job.chrome, angle, chromeArgs, log: job.onlog });
  const helper = { url: swarm.server.blank, chrome: swarm.chrome, angle, args: chromeArgs };
  /** @type {Mp4Sink | FfmpegSink | null} */
  let sink = null;
  try {
    const { seek, loop, canvas, base, duration } = job;
    const runtime = { fps, gop, qp, codec, seek, loop, canvas, base, duration, raw: way === 'ffmpeg' };
    const launches = Array.from({ length: workers }, (_, i) => swarm.launch({ ...runtime, share: i / workers }, i));
    for (const launch of launches) launch.catch(() => {}); // the first failure is reported below, the rest would be echoes
    const probe = way === 'ffmpeg' ? null : swarm.identity.then((identity) => probeEncoder(helper, { codec, fps }, identity));
    probe?.catch(() => {});
    if (!probe) swarm.identity.then((identity) => remember({ identity })).catch(() => {}); // so that a new driver gets a new chance
    const { info } = await Promise.race(launches);
    const colours = await probe;
    if (probe && !colours) return null;
    if (info.raw && way !== 'ffmpeg') {
      // Fine with a small chart, not with this size.
      if (way === 'small direct') job.onlog('warning', `The canvas is ${info.width}x${info.height}, larger than the window. Pass that as the size, and the render starts sooner.`);
      return null;
    }
    const startup = since();

    const length = duration ?? (info.duration && info.duration - (base * fps.den) / fps.num);
    const total = countFrames(length, fps);
    const seconds = (total * fps.den) / fps.num;
    const { width, height } = info;
    const sound = { name: 'audio', seconds, bitrate: job.audioBitrate };
    const track = audio && way !== 'ffmpeg' ? encodeAudio({ ...helper, args: [] }, sound) : Promise.resolve(null);
    track.catch(() => {}); // surfaces when the sink waits for it
    const video = { out: partial, fps, gop, codec, width, height };
    sink =
      way === 'ffmpeg'
        ? await FfmpegSink.create({ ...video, encoder: job.encoder, qp })
        : await Mp4Sink.create({ ...video, total, audio: track, audioPackets: audio ? Math.ceil((seconds * 48000) / 1024) + 16 : 0 });

    const verified = await renderFrames({ swarm, launches, sink, total, squeeze: colours?.squeeze ?? false, job });
    let bytes = await sink.finish({ audio: audio ?? null, seconds, bitrate: job.audioBitrate });
    await sink.close();
    if (audio && way !== 'ffmpeg' && !(await track)) {
      const silent = `${job.out}.silent.partial`;
      await rename(partial, silent);
      try {
        await addAudio({ video: silent, audio, out: partial, seconds, bitrate: job.audioBitrate });
      } finally {
        await rm(silent, { force: true });
      }
      bytes = (await stat(partial)).size;
    }
    await rename(partial, job.out);
    const encoder = sink instanceof FfmpegSink ? sink.options.encoder : `${codec} in the browser${way === 'browser' ? '' : ', direct'}`;
    return { out: job.out, width, height, frames: total, fps: fps.num / fps.den, duration: seconds, bytes, encoder, workers, elapsed: since(), startup, verified };
  } catch (error) {
    await sink?.close();
    await rm(partial, { force: true });
    throw error;
  } finally {
    await swarm.close();
  }
}

/**
 * What the worst square of a picture has to reach. Encoders leave errors behind that grow with the quantizer. In a
 * detailed film they stay 7 dB above this line at any quality, while a small object in the wrong place ends up far below.
 * @param {number} qp
 */
function lowestPsnr(qp) {
  const step = 2 ** ((qp - 4) / 6); // between two values that H.264 and HEVC can tell apart
  return 10 * Math.log10(255 ** 2 / (1000 + 0.1 * step ** 2));
}

/**
 * Without the keys that are there but undefined, which would hide a default.
 * @template {object} T
 * @param {T} values
 * @returns {T}
 */
function defined(values) {
  return /** @type {T} */ (Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)));
}

/**
 * Keeps every worker busy until all frames are in the sink. Workers that run out of frames to draw decode some of the
 * finished ones and measure them against the page. Returns these measurements.
 * @param {{
 *   swarm: Swarm, launches: ReturnType<Swarm['launch']>[], sink: Mp4Sink | FfmpegSink, total: number,
 *   squeeze: boolean, job: Job,
 * }} task
 */
async function renderFrames({ swarm, launches, sink, total, squeeze, job }) {
  const { gop, longest, since, onprogress, verify } = job;
  const scheduler = new Scheduler({ total, workers: launches.length, gop, longest });
  /** @type {Map<number, import('./worker.js').Worker>} */
  const active = new Map();
  let frames = 0;
  /** @type {Verified[]} */
  const verified = [];
  const unverified = sampleFrames(total, gop, verify);

  // One worker at a time asks for work: a steal takes a round trip to the victim, and nobody else may split that run meanwhile.
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  /** @param {number} id */
  const claim = (id) => {
    const turn = queue.then(async () => {
      for (;;) {
        const work = scheduler.next(id);
        if (!work) return null;
        if ('run' in work) return work.run;
        const { victim, at } = work.steal;
        const answer = await active.get(victim)?.stopBefore(at).catch(() => null);
        scheduler.split(victim, answer ?? null);
      }
    });
    queue = turn.catch(() => {});
    return turn;
  };

  /** @param {import('./worker.js').Worker} worker */
  const compare = async (worker) => {
    if (!(sink instanceof Mp4Sink)) return;
    for (let i; (i = unverified.findIndex((frame) => sink.has(frame))) !== -1; ) {
      const [frame] = unverified.splice(i, 1);
      try {
        const measured = await worker.verify(frame, await sink.excerpt(frame));
        verified.push({ frame, ...measured, same: measured.worst.psnr > lowestPsnr(job.qp) });
      } catch (error) {
        swarm.excuse(error);
        return;
      }
    }
  };

  /** @param {ReturnType<Swarm['launch']>} launch */
  const operate = async (launch) => {
    let { worker } = await launch;
    for (;;) {
      const { id } = worker;
      const run = await claim(id);
      if (!run) return compare(worker);
      worker.onframe = (frame, data) => {
        const written = sink.write(id, frame, data);
        if (written) written.then(() => worker.allow(1));
        scheduler.delivered(id, frame);
        onprogress?.({ frames: Math.min(++frames, total), total, seconds: since() });
      };
      active.set(id, worker);
      sink.begin(id, run.from);
      if (sink instanceof FfmpegSink) worker.allow(RAW_FRAMES_IN_FLIGHT);
      try {
        await worker.render({ ...run, squeeze });
        await sink.end(id, worker.stream);
        scheduler.finished(id);
      } catch (error) {
        swarm.excuse(error);
        scheduler.failed(id, (lost) => sink.abandon(id, lost));
        active.delete(id);
        await swarm.retire(worker);
        ({ worker } = await swarm.launch(worker.options.page, worker.options.slot));
      }
    }
  };
  await Promise.all(launches.map(operate));
  return verified.sort((a, b) => a.frame - b.frame);
}

/**
 * Frames to measure, spread over the video. They lie close behind a keyframe, so that there is little to decode, but
 * at a different distance each time.
 * @param {number} total
 * @param {number} gop
 * @param {number} count
 */
function sampleFrames(total, gop, count) {
  const groups = Math.ceil(total / gop);
  const length = Math.min(count, groups);
  return Array.from({ length }, (_, i) => {
    const group = Math.floor(((i + 0.5) * groups) / length);
    return Math.min(group * gop + ((i * 5 + 3) % Math.min(gop, 8)), total - 1);
  });
}
