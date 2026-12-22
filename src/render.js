import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { addAudio, codecOf, ENCODERS, FfmpegSink, hasFfmpeg } from './ffmpeg.js';
import { Swarm } from './swarm.js';
import { countFrames, parseFps } from './fps.js';
import { encodeAudio, isKnownToFail, probeEncoder, remember } from './helper.js';
import { Scheduler } from './scheduler.js';
import { Mp4Sink } from './sink.js';

/**
 * @typedef {import('./index.js').RenderOptions} RenderOptions
 * @typedef {import('./index.js').RenderResult} RenderResult
 * @typedef {import('./index.js').Verified} Verified
 */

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
  const [file] = page.split(/[?#]/, 1);
  const html = await readFile(file, 'utf8')
    .catch(() => readFile(join(file, 'index.html'), 'utf8'))
    .catch(() => '');
  const lengths = [...html.matchAll(/\bwindow\.duration\s*=\s*(\d+(?:\.\d+)?)[ \t]*(?=[;,}<\r\n]|\/\/|$)/g)];
  return lengths.length ? Number(lengths.at(-1)?.[1]) : undefined;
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
  const named = ['auto', 'browser', 'ffmpeg'].includes(encoder) ? null : encoder;
  if (named && !ENCODERS.includes(named)) throw new Error(`Unknown encoder ${named}. Known: ${ENCODERS.join(', ')}`);
  const makes = named ? codecOf(named) : 'h264';
  if (named && options.codec && options.codec !== makes) throw new Error(`${named} does not make ${options.codec}`);
  /** @type {Job} */
  const job = {
    size: { width: 1920, height: 1080 },
    codec: makes,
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
    encoder: named,
    since: () => (performance.now() - started) / 1000,
  };

  await mkdir(dirname(job.out), { recursive: true });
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
  const lacking = [];
  if (ways.includes('browser')) lacking.push(`this browser has no hardware ${job.codec} encoder`);
  if (ways.includes('ffmpeg')) lacking.push('ffmpeg was not found');
  throw new Error(`Nothing here can encode the video: ${lacking.join(', and ')}`);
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
  const { page, root, size, timeout, angle, audio, signal } = job;
  signal?.throwIfAborted();
  const partial = `${job.out}.${randomBytes(3).toString('hex')}.partial`; // two renders may have the same goal
  const chromeArgs = switches(way, job);
  const files = audio ? { audio } : undefined;
  const swarm = await Swarm.open({ page, root, size, files, timeout: timeout * 1000, chrome: job.chrome, angle, chromeArgs, log: job.onlog });
  /** @type {(Mp4Sink | FfmpegSink)[]} */
  const sinks = [];
  // Without its browsers, the work comes to an end by itself. It is waited for, so that nothing is written after the cleaning up.
  const stop = () => void swarm.close();
  signal?.addEventListener('abort', stop, { once: true });
  let result;
  try {
    signal?.throwIfAborted(); // while the page was looked for
    result = await renderWith(swarm, sinks, partial, way, job);
    signal?.throwIfAborted();
  } catch (error) {
    await swarm.close();
    for (const sink of sinks) await sink.close();
    await rm(partial, { force: true });
    throw signal?.aborted ? signal.reason : error;
  } finally {
    signal?.removeEventListener('abort', stop);
    await swarm.close();
  }
  if (!result) return null;
  await publish(partial, job.out);
  return { ...result, elapsed: job.since() };
}

/**
 * Gives the finished video its name. Windows refuses that while another program has the old one open.
 * @param {string} partial
 * @param {string} out
 */
async function publish(partial, out) {
  try {
    await rename(partial, out);
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    throw new Error(`The video is finished, but it cannot replace ${out} (${code}). Perhaps another program has that file open. The new one is ${partial}`);
  }
}

/**
 * The work itself. Whoever calls this has to clean up, and to give the file its name.
 * @param {Swarm} swarm
 * @param {(Mp4Sink | FfmpegSink)[]} sinks takes the one that is opened here
 * @param {string} partial where to write before the video is complete
 * @param {Way} way
 * @param {Job} job
 * @returns {Promise<Omit<RenderResult, 'elapsed'> | null>}
 */
async function renderWith(swarm, sinks, partial, way, job) {
  const { audio, fps, gop, codec, qp, workers, signal, since } = job;
  const helper = { url: swarm.server.blank, chrome: swarm.chrome, angle: job.angle, args: switches(way, job), signal };
  const { seek, loop, canvas, base, duration } = job;
  const runtime = { fps, gop, qp, codec, seek, loop, canvas, base, duration, raw: way === 'ffmpeg' };
  const launches = Array.from({ length: workers }, (_, i) => swarm.launch({ ...runtime, share: i / workers }, i));
  for (const launch of launches) launch.catch(() => {}); // the first failure is reported below, the rest would be echoes
  const probe = way === 'ffmpeg' ? null : swarm.identity.then((identity) => probeEncoder(helper, { codec, fps }, identity));
  probe?.catch(() => {});
  if (!probe) swarm.identity.then((identity) => remember({ identity })).catch(() => {}); // so that a new driver gets a new chance
  const { info } = await Promise.race(launches);
  const protect = () => {
    if (swarm.server.uses(job.out)) throw new Error(`The page itself uses ${job.out}. Give the video another name.`);
  };
  protect();
  const colours = await probe;
  if (probe && !colours) return null;
  if (info.raw && way !== 'ffmpeg') {
    // Fine with a small chart, not with this size.
    if (way === 'small direct')
      job.onlog('warning', `The canvas is ${info.width}x${info.height}, larger than the window. Pass that as the size, and the render starts sooner.`);
    return null;
  }
  const startup = since();

  const from = (base * fps.den) / fps.num;
  if (!duration && info.duration && from >= info.duration) throw new Error(`The video is only ${info.duration} s long, so it cannot start at ${from} s`);
  const total = countFrames(duration ?? (info.duration && info.duration - from), fps);
  const seconds = (total * fps.den) / fps.num;
  const { width, height } = info;
  const sound = { from, seconds, bitrate: job.audioBitrate };
  const track = audio && way !== 'ffmpeg' ? encodeAudio({ ...helper, args: [] }, { name: 'audio', ...sound }) : Promise.resolve(null);
  track.catch(() => {}); // surfaces when the sink waits for it
  const video = { out: partial, fps, gop, codec, width, height };
  const sink =
    way === 'ffmpeg'
      ? await FfmpegSink.create({ ...video, encoder: job.encoder, qp, signal })
      : await Mp4Sink.create({ ...video, total, audio: track, audioPackets: audio ? Math.ceil((seconds * 48000) / 1024) + 16 : 0 });
  sinks.push(sink);

  const verified = await renderFrames({ swarm, launches, sink, total, squeeze: colours?.squeeze ?? false, job });
  let bytes = await sink.finish({ audio: audio ?? null, ...sound });
  await sink.close();
  if (audio && way !== 'ffmpeg' && !(await track)) {
    const silent = `${partial}.silent`;
    await rename(partial, silent);
    try {
      await addAudio({ video: silent, audio, out: partial, ...sound, signal });
    } finally {
      await rm(silent, { force: true });
    }
    bytes = (await stat(partial)).size;
  }
  protect();
  const encoder = sink instanceof FfmpegSink ? sink.options.encoder : `${codec} in the browser${way === 'browser' ? '' : ', direct'}`;
  return {
    out: job.out,
    width,
    height,
    frames: total,
    fps: fps.num / fps.den,
    duration: seconds,
    bytes,
    encoder,
    workers,
    startup,
    verified,
  };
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
 * How far the average of a colour channel may be off, of 255. Rounding moves it by one at most, and strong compression by
 * three. If someone mixed up the colour ranges, it is five or more.
 * @param {number} qp
 */
export const highestShift = (qp) => 2 + 2 ** ((qp - 4) / 6) / 32;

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
        const answer = await active
          .get(victim)
          ?.stopBefore(at)
          .catch(() => null);
        scheduler.split(victim, answer ?? null);
      }
    });
    queue = turn.catch(() => {});
    return turn;
  };

  /** @param {import('./worker.js').Worker} worker */
  const compare = async (worker) => {
    for (let i; (i = unverified.findIndex((frame) => sink.has(frame))) !== -1;) {
      const [frame] = unverified.splice(i, 1);
      try {
        const measured = await worker.verify(frame, await sink.excerpt(frame));
        verified.push({ frame, ...measured, same: measured.worst.psnr > lowestPsnr(job.qp) && measured.shift <= highestShift(job.qp) });
      } catch (error) {
        unverified.push(frame); // for another browser, if there is one left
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
  if (unverified.length) job.onlog('warning', `${unverified.length} ${unverified.length === 1 ? 'frame was' : 'frames were'} not compared with the page.`);
  return verified.sort((a, b) => a.frame - b.frame);
}

/**
 * Frames to measure, spread over the video. As long as there are enough groups, they lie close behind a keyframe, so that
 * there is little to decode, but at a different distance each time.
 * @param {number} total
 * @param {number} gop
 * @param {number} count
 */
function sampleFrames(total, gop, count) {
  const groups = Math.ceil(total / gop);
  const length = Math.min(count, total);
  if (length > groups) return Array.from({ length }, (_, i) => Math.floor(((i + 0.5) * total) / length));
  return Array.from({ length }, (_, i) => {
    const group = Math.floor(((i + 0.5) * groups) / length);
    return Math.min(group * gop + ((i * 5 + 3) % Math.min(gop, 8)), total - 1);
  });
}
