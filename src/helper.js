import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Chrome } from './chrome.js';
import { acquireProfile, cacheRoot } from './profile.js';

const RUNTIME = await readFile(new URL('./page/runtime.js', import.meta.url), 'utf8');
const AUDIO = await readFile(new URL('./page/audio.js', import.meta.url), 'utf8');

/**
 * Runs `work` in an empty page of a browser of its own, so that it takes no time from the browsers that draw.
 * @template T
 * @param {{ url: string, chrome: string, angle?: string, args?: string[], signal?: AbortSignal }} options `url` has to be an empty page
 * @param {(page: import('./chrome.js').Page, chrome: Chrome) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function inEmptyPage({ url, chrome: executable, angle, args, signal }, work) {
  const profile = await acquireProfile('helper');
  try {
    const chrome = await Chrome.launch({ executable, profile: profile.dir, angle, args, signal });
    try {
      const page = await chrome.firstPage({ width: 100, height: 100 });
      const { errorText } = await page.send('Page.navigate', { url });
      if (errorText) throw new Error(`Could not open an empty page: ${errorText}`); // Chrome shows one of its own instead, where nothing works
      return await work(page, chrome);
    } finally {
      await chrome.close();
    }
  } finally {
    await profile.release();
  }
}

/**
 * Encodes a sound file to AAC. Returns null when the browser has no AAC encoder.
 * @param {Parameters<typeof inEmptyPage>[0]} options
 * @param {{ name: string, from: number, seconds: number, bitrate: number }} job `name` is served next to the empty page
 * @returns {Promise<import('./mp4.js').AudioTrack | null>}
 */
export async function encodeAudio(options, { name, from, seconds, bitrate }) {
  const job = JSON.stringify({ url: options.url + name, from, seconds, bitrate });
  const track = await inEmptyPage(options, (page) => page.evaluate(`${AUDIO}\nencodeAudio(${job})`));
  if (!track) return null;
  return {
    ...track,
    description: Buffer.from(track.description, 'base64'),
    packets: track.packets.map((/** @type {string} */ packet) => Buffer.from(packet, 'base64')),
  };
}

/** @typedef {{ squeeze: boolean, error: number }} Colours `squeeze`: colours need preparing; `error`: what is left, in 8-bit steps */
/** @typedef {Record<string, Colours | { failed: number }>} Results by encoder. `failed` is the time when it did. */

/** An encoder that was not there gets another chance after an hour. Other programs may have been using it. */
const FAILURE_LASTS_MS = 60 * 60 * 1000;

/**
 * Has the browser encode a colour chart, decodes it and measures the result. Returns null when there is no hardware
 * encoder or its colours are wrong. The answer is remembered until browser, graphics card or driver change. If the encoder
 * does not start, this fails, and nothing is remembered, unless nobody else was encoding.
 * @param {Parameters<typeof inEmptyPage>[0]} options
 * @param {{ codec: 'h264' | 'hevc', fps: import('./fps.js').Fps }} video
 * @param {string} identity what the browser runs on, see `Chrome.identity`
 * @param {boolean} [alone] whether nobody else is encoding
 * @returns {Promise<Colours | null>}
 */
export async function probeEncoder(options, video, identity, alone = false) {
  const key = nameOf(options, video.codec, identity);
  const known = lookUp((await recall()).results, key);
  if (known !== undefined) return known;
  const test = `${RUNTIME}\nwindow.__frameswarm.probe(${JSON.stringify(video)})`;
  const colours = await inEmptyPage(options, (page) => page.evaluate(test)).catch((error) => {
    if (!alone || options.signal?.aborted) throw error;
    return null;
  });
  await remember({ identity, results: { [key]: colours ?? { failed: Date.now() } } }).catch(() => {}); // then it is tested again next time
  return colours;
}

/**
 * @param {Results} results
 * @param {string} key
 * @returns {Colours | null | undefined} null for an encoder that has failed, undefined for one that has to be tested
 */
function lookUp(results, key) {
  const known = results[key];
  if (!known || 'squeeze' in known) return known || undefined;
  return Math.abs(Date.now() - known.failed) < FAILURE_LASTS_MS ? null : undefined;
}

/**
 * Whether the encoder failed the test before, on the machine as it was seen last. Asking for it now would only cost time.
 * @param {{ angle?: string, args?: string[] }} options
 * @param {'h264' | 'hevc'} codec
 */
export async function isKnownToFail(options, codec) {
  const { identity, results } = await recall();
  return lookUp(results, nameOf(options, codec, identity)) === null;
}

/** @returns {Promise<{ identity: string, results: Results }>} */
async function recall() {
  try {
    const { identity = '', results = {} } = JSON.parse(await readFile(join(cacheRoot(), 'encoders.json'), 'utf8'));
    return { identity, results };
  } catch {
    return { identity: '', results: {} }; // not there yet, or damaged: then the encoder is tested again
  }
}

/** @param {{ identity: string, results?: Results }} news */
export async function remember({ identity, results }) {
  const known = await recall();
  if (known.identity === identity && !results) return;
  const file = join(cacheRoot(), 'encoders.json');
  const draft = `${file}.${randomBytes(3).toString('hex')}`;
  await writeFile(draft, JSON.stringify({ identity, results: { ...known.results, ...results } }, null, 2));
  await rename(draft, file);
}

/**
 * @param {{ angle?: string, args?: string[] }} options
 * @param {string} codec
 * @param {string} identity
 */
function nameOf({ angle, args = [] }, codec, identity) {
  return [identity, codec, angle, ...args].filter(Boolean).join(' | ');
}
