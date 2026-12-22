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
    const chrome = await Chrome.launch({ executable, profile: profile.dir, angle, args });
    const stop = () => void chrome.close();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      signal?.throwIfAborted();
      const page = await chrome.firstPage({ width: 100, height: 100 });
      await page.send('Page.navigate', { url });
      return await work(page, chrome);
    } finally {
      signal?.removeEventListener('abort', stop);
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

/**
 * Has the browser encode a colour chart, decodes it and measures the result. Returns null when there is no hardware
 * encoder or its colours are wrong. The answer is remembered until browser, graphics card or driver change.
 * @param {Parameters<typeof inEmptyPage>[0]} options
 * @param {{ codec: 'h264' | 'hevc', fps: import('./fps.js').Fps }} video
 * @param {string} identity what the browser runs on, see `Chrome.identity`
 * @returns {Promise<Colours | null>}
 */
export async function probeEncoder(options, video, identity) {
  const key = nameOf(options, video.codec, identity);
  const { results } = await recall();
  if (key in results) return results[key];
  const colours = await inEmptyPage(options, (page) => page.evaluate(`${RUNTIME}\nwindow.__frameswarm.probe(${JSON.stringify(video)})`));
  await remember({ identity, results: { [key]: colours } });
  return colours;
}

/**
 * Whether the encoder failed the test before, on the machine as it was seen last. Asking for it now would only cost time.
 * @param {{ angle?: string, args?: string[] }} options
 * @param {'h264' | 'hevc'} codec
 */
export async function isKnownToFail(options, codec) {
  const { identity, results } = await recall();
  return results[nameOf(options, codec, identity)] === null;
}

/** @returns {Promise<{ identity: string, results: Record<string, Colours | null> }>} */
async function recall() {
  try {
    const { identity = '', results = {} } = JSON.parse(await readFile(join(cacheRoot(), 'encoders.json'), 'utf8'));
    return { identity, results };
  } catch {
    return { identity: '', results: {} }; // not there yet, or damaged: then the encoder is tested again
  }
}

/** @param {{ identity: string, results?: Record<string, Colours | null> }} news */
export async function remember({ identity, results }) {
  const known = await recall();
  if (known.identity === identity && !results) return;
  const file = join(cacheRoot(), 'encoders.json');
  await writeFile(`${file}.${process.pid}`, JSON.stringify({ identity, results: { ...known.results, ...results } }, null, 2));
  await rename(`${file}.${process.pid}`, file);
}

/**
 * @param {{ angle?: string, args?: string[] }} options
 * @param {string} codec
 * @param {string} identity
 */
function nameOf({ angle, args = [] }, codec, identity) {
  return [identity, codec, angle, ...args].filter(Boolean).join(' | ');
}
