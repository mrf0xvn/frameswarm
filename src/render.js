import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { findChrome } from './chrome.js';
import { addAudio, BusyError, canRead, codecOf, ENCODERS, FfmpegSink, hasFfmpeg } from './ffmpeg.js';
import { findPage, isUrl, Swarm } from './swarm.js';
import { countFrames, parseFps } from './fps.js';
import { encodeAudio, isKnownToFail, probeEncoder, remember } from './helper.js';
import { Scheduler } from './scheduler.js';
import { startServer } from './server.js';
import { Mp4Sink } from './sink.js';
import { CrashError } from './worker.js';

/**
 * @typedef {import('./index.js').RenderOptions} RenderOptions
 * @typedef {import('./index.js').RenderResult} RenderResult
 * @typedef {import('./index.js').Verified} Verified
 * @typedef {import('./helper.js').Colours} Colours
 */

const LONGEST_RUN_SECONDS = 60;

/** More browsers than this fight over the GPU instead of feeding it. */
const MAX_WORKERS = 6;
/**
 * Starting a browser and its encoder costs the others about a third of a second. For ten seconds of video, two are
 * faster than six; from 3000 frames on, all six are worth it.
 */
const FRAMES_PER_WORKER = 600;

/**
 * Chrome for Windows copies a canvas twice on its way into the encoder and waits for the GPU in between. This switch
 * hands the texture over as it is, which doubles the speed of a single browser. It is off by default in Chrome and the
 * colours it makes depend on the graphics driver, so it is only used after the encoder has passed `probeEncoder`.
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
  if (isUrl(page)) return undefined;
  const html = await readFile((await findPage(page)).file, 'utf8');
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
 * What has been started for a render, and what has to be cleaned up when it ends.
 * @typedef {object} Site
 * @property {Swarm} swarm
 * @property {string} partial where to write before the video is complete
 * @property {(Mp4Sink | FfmpegSink)[]} sinks
 * @property {Promise<unknown>[]} errands what other browsers do on the side
 * @property {AbortSignal} signal ends all of it
 */

/**
 * @param {Way} way
 * @param {Job} job
 * @param {Colours} [tested] what is known about the encoder, if it has been tested for this render already
 * @returns {Promise<RenderResult | null>} null when this machine cannot do it this way
 */
async function renderVia(way, job, tested) {
  const { page, root, size, timeout, angle, audio, signal } = job;
  signal?.throwIfAborted();
  const chromeArgs = switches(way, job);
  const files = audio ? { audio } : undefined;
  const swarm = await Swarm.open({ page, root, size, files, timeout: timeout * 1000, chrome: job.chrome, angle, chromeArgs, log: job.onlog });
  const ending = new AbortController();
  /** @type {Site} */
  const site = {
    swarm,
    partial: `${job.out}.${randomBytes(3).toString('hex')}.partial`, // two renders may have the same goal
    sinks: [],
    errands: [],
    signal: ending.signal,
  };
  ending.signal.addEventListener('abort', () => void swarm.close(), { once: true });
  const stop = () => ending.abort(signal?.reason);
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop(); // while the page was looked for
  /** @type {Awaited<ReturnType<typeof renderWith>>} */
  let result = null;
  try {
    const rendered = await renderWith(site, way, job, tested);
    ending.signal.throwIfAborted();
    result = rendered;
  } catch (error) {
    ending.abort(error);
    throw ending.signal.reason; // the first one: what is torn down now has errors of its own
  } finally {
    signal?.removeEventListener('abort', stop);
    await swarm.close();
    await Promise.allSettled(site.errands);
    for (const sink of site.sinks) await sink.close();
    if (!result || result === 'untested') await rm(site.partial, { force: true });
  }
  if (result === 'untested') {
    const colours = await testAlone(way, job, await swarm.identity);
    return colours && renderVia(way, job, colours);
  }
  if (!result) return null;
  await publish(site.partial, job.out);
  return { ...result, elapsed: job.since() };
}

/**
 * Tests the encoder while nobody else is encoding. Some graphics cards take only a few videos at a time, and the browsers of
 * the render may have taken all the places.
 * @param {Way} way
 * @param {Job} job
 * @param {string} identity
 */
async function testAlone(way, job, identity) {
  const server = await startServer({ root: null, onsocket: (_, socket) => socket.close() });
  try {
    const helper = { url: server.blank, chrome: findChrome(job.chrome), angle: job.angle, args: switches(way, job), signal: job.signal };
    return await probeEncoder(helper, job, identity, true);
  } catch (error) {
    throw job.signal?.aborted ? job.signal.reason : error;
  } finally {
    server.close();
  }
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
 * @param {Site} site
 * @param {Way} way
 * @param {Job} job
 * @param {Colours} [tested]
 * @returns {Promise<Omit<RenderResult, 'elapsed'> | null | 'untested'>} 'untested' if the encoder did not start for its test
 */
async function renderWith({ swarm, partial, sinks, errands, signal }, way, job, tested) {
  const { audio, fps, gop, codec, qp, workers, since } = job;
  const raw = way === 'ffmpeg';
  const helper = { url: swarm.server.blank, chrome: swarm.chrome, angle: job.angle, args: switches(way, job), signal };
  const { seek, loop, canvas, base, duration } = job;
  const runtime = { fps, gop, qp, codec, seek, loop, canvas, base, duration, raw, alone: workers === 1 };
  const launches = Array.from({ length: workers }, (_, i) => swarm.launch({ ...runtime, share: i / workers }, i));
  const probe = raw ? null : tested ? Promise.resolve(tested) : swarm.identity.then((identity) => probeEncoder(helper, { codec, fps }, identity));
  if (probe) errands.push(probe.catch(() => {}));
  else swarm.identity.then((identity) => remember({ identity })).catch(() => {}); // so that a new driver gets a new chance

  const { info, able } = await firstReady(launches, raw);
  const protect = async () => {
    if (await swarm.server.uses(job.out)) throw new Error(`The page itself uses ${job.out}. Give the video another name.`);
  };
  await protect();
  /** @type {Colours | null | undefined} */
  const colours = await probe?.catch(() => undefined);
  signal.throwIfAborted();
  if (probe && colours === undefined) return 'untested';
  if (probe && !colours) return null;
  if (!able) {
    if (way === 'small direct' && !isSmall({ size: info, fps }))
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
  const track = audio && !raw ? soundtrack({ ...helper, args: job.chromeArgs }, audio, sound) : Promise.resolve(null);
  errands.push(track.catch(() => {})); // surfaces when the sink waits for it
  const video = { out: partial, fps, gop, codec, width, height };
  const sink = raw
    ? await FfmpegSink.create({ ...video, total, encoder: job.encoder, qp, signal })
    : await Mp4Sink.create({ ...video, total, audio: track, audioPackets: audio ? Math.ceil((seconds * 48000) / 1024) + 16 : 0 });
  sinks.push(sink);

  const { verified, browsers } = await renderFrames({ swarm, launches, sink, total, squeeze: colours?.squeeze ?? false, job });
  let bytes = await sink.finish({ audio: audio ?? null, ...sound });
  await sink.close();
  if (audio && !raw && !(await track)) {
    const silent = `${partial}.silent`;
    await rename(partial, silent);
    try {
      await addAudio({ video: silent, audio, out: partial, ...sound, signal });
    } finally {
      await rm(silent, { force: true });
    }
    bytes = (await stat(partial)).size;
  }
  await protect();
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
    workers: browsers,
    startup,
    verified,
  };
}

/**
 * Waits for the first browser that is ready to draw and to encode. If all are ready and none of them can encode, `able` is
 * false. The first error ends the waiting.
 * @param {ReturnType<Swarm['launch']>[]} launches
 * @param {boolean} raw whether something else does the encoding
 * @returns {Promise<{ info: import('./worker.js').PageInfo, able: boolean }>}
 */
function firstReady(launches, raw) {
  return new Promise((resolve, reject) => {
    const answers = launches.map(async (launch) => {
      const { info } = await launch;
      if (raw || !info.raw) resolve({ info, able: true });
      return info;
    });
    Promise.all(answers).then(([info]) => resolve({ info, able: false }), reject);
  });
}

/**
 * The sound, encoded by a browser. Null if ffmpeg has to add it to the finished video, because the browser has no AAC
 * encoder or cannot read the file.
 * @param {Parameters<typeof encodeAudio>[0]} helper
 * @param {string} audio
 * @param {{ from: number, seconds: number, bitrate: number }} sound
 */
async function soundtrack(helper, audio, sound) {
  let reason = 'the browser cannot encode sound';
  const track = await encodeAudio(helper, { name: 'audio', ...sound }).catch(({ message }) => {
    reason = message.split('\n')[0].replace(/^\w*Error: /, ''); // what comes after that is where in our own script it happened
    return null;
  });
  if (!track && !(await canRead(audio, helper.signal))) {
    throw new Error(`Audio: ${reason}, and ${(await hasFfmpeg()) ? 'ffmpeg cannot read it either' : 'ffmpeg, which could help, was not found'}`);
  }
  return track;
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
 * finished ones and measure them against the page. Returns these measurements, and how many browsers took part.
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
  const raw = sink instanceof FfmpegSink;
  let browsers = launches.length;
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
        verified.push({ frame, ...(await worker.verify(frame, await sink.excerpt(frame))) });
      } catch (error) {
        unverified.push(frame); // for another browser, if there is one left
        swarm.excuse(error);
        return;
      }
    }
  };

  /**
   * Starts a browser in the place of one that has died.
   * @param {import('./worker.js').Worker} dead
   */
  const replace = async ({ options: { page, slot } }) => {
    for (;;) {
      const { worker, info } = await swarm.launch(page, slot);
      if (raw || !info.raw) return worker;
      await swarm.retire(worker);
      swarm.excuse(new CrashError('The video encoder does not take another video'));
    }
  };

  /**
   * Browsers that could not encode while others did.
   * @type {import('./worker.js').Worker[]}
   */
  const refused = [];

  /** @param {import('./worker.js').Worker} first */
  const operate = async (first) => {
    let current = first;
    for (;;) {
      const worker = current; // some of the callbacks below may come when it has been replaced already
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
      sink.begin(id, run.from, () => worker.cancel());
      try {
        await worker.render({ ...run, squeeze });
        await sink.end(id, worker.stream);
        scheduler.finished(id);
      } catch (error) {
        if (error instanceof BusyError) {
          scheduler.failed(id, ({ from }) => from);
          refused.push(worker);
          return;
        }
        swarm.excuse(error);
        scheduler.failed(id, (lost) => sink.abandon(id, lost));
        active.delete(id);
        await swarm.retire(worker);
        current = await replace(worker);
      }
    }
  };
  await Promise.all(
    launches.map(async (launch) => {
      const { worker, info } = await launch;
      if (raw || !info.raw) return operate(worker);
      browsers--; // At least one can encode, see `firstReady`.
      await swarm.retire(worker);
    }),
  );
  browsers -= refused.length;
  // Perhaps the others had finished before the last one was refused. Then its frames are still missing, but now there is a place.
  for (const worker of refused) await operate(worker);
  if (browsers < launches.length)
    job.onlog('warning', `Only ${browsers} of ${launches.length} browsers could encode. The graphics card may not take more videos at a time.`);
  if (unverified.length) job.onlog('warning', `${unverified.length} ${unverified.length === 1 ? 'frame was' : 'frames were'} not compared with the page.`);
  return { verified: verified.sort((a, b) => a.frame - b.frame), browsers };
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
