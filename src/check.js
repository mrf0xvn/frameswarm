import { countFrames, parseFps } from './fps.js';
import { Swarm } from './swarm.js';

/** The pictures are compared at a quarter of their size. That is enough to see a difference, and they all fit into memory. */
const SCALE = 4;
/** Drawing the same thing twice can move a colour by a step or two, */
const TOLERANCE = 3;
/**
 * and some graphics cards do not smooth edges the same way every time, even for the same commands. So what goes beyond the
 * tolerance has to add up to this, over the whole picture. Such noise adds up to 40 at most, an object that is out of
 * place to hundreds or thousands.
 */
const NOTICEABLE = 64;

/**
 * @typedef {object} Difference
 * @property {number} frame
 * @property {number} seconds
 * @property {number} difference the largest one in a colour channel, of 255
 * @property {{ left: number, top: number, right: number, bottom: number }} box around all of them, in pixels of the canvas
 */

/**
 * Looks for frames that do not look the same every time. Draws a sample in two browsers: in one as in a video, each
 * frame after the one before it, and in the other out of order. Then compares the pictures. If one frame moves an
 * object and the others do not put it back, that shows up here.
 * @param {{
 *   page: string, frames?: number, fps?: number | string, duration?: number, root?: string, size?: { width: number, height: number },
 *   seek?: string, loop?: boolean, canvas?: string, timeout?: number, chrome?: string, angle?: string, chromeArgs?: string[],
 *   onlog?: (level: string, text: string) => void,
 * }} options `frames` is the size of the sample, 100 by default
 * @returns {Promise<{ frames: number, different: Difference[] }>}
 */
export async function check({ page, frames = 100, fps: rate = 30, duration, timeout = 120, onlog = () => {}, ...options }) {
  const { root, size = { width: 1920, height: 1080 }, seek, loop, canvas, chrome, angle, chromeArgs } = options;
  const fps = parseFps(rate);
  const swarm = await Swarm.open({ page, root, size, timeout: timeout * 1000, chrome, angle, chromeArgs, log: onlog });
  try {
    const runtime = { fps, gop: 1, qp: 0, codec: 'h264', seek, loop, canvas, base: 0, duration, raw: true };
    const browsers = await Promise.all([0, 0.5].map((share, slot) => swarm.launch({ ...runtime, share }, slot)));
    const { info } = browsers[0];
    const total = countFrames(duration ?? info.duration, fps);
    const count = Math.min(frames, total);
    const sample = Array.from({ length: count }, (_, i) => Math.floor(((i + 0.5) * total) / count));
    const small = { width: Math.ceil(info.width / SCALE), height: Math.ceil(info.height / SCALE) };
    const [one, other] = await Promise.all(
      [sample, shuffle(sample)].map(async (order, i) => {
        const { worker } = browsers[i];
        /** @type {Map<number, Buffer>} */
        const pictures = new Map();
        for (const frame of order) {
          const after = i === 0 && frame > 0 ? frame - 1 : undefined;
          pictures.set(frame, await worker.glance(frame, { ...small, after }));
        }
        return pictures;
      }),
    );
    const different = sample.flatMap((frame) => {
      const found = compare(/** @type {Buffer} */ (one.get(frame)), /** @type {Buffer} */ (other.get(frame)), small.width);
      return found ? [{ frame, seconds: (frame * fps.den) / fps.num, ...found }] : [];
    });
    return { frames: count, different };
  } finally {
    await swarm.close();
  }
}

/**
 * The same order every time, but neighbours end up far apart.
 * @param {number[]} frames
 */
function shuffle(frames) {
  const hash = (/** @type {number} */ frame) => Math.imul(frame + 1, 0x9e3779b1) >>> 0;
  return frames.toSorted((a, b) => hash(a) - hash(b));
}

/**
 * @param {Buffer} one RGBA
 * @param {Buffer} other
 * @param {number} width
 * @returns {Pick<Difference, 'difference' | 'box'> | null}
 */
function compare(one, other, width) {
  let difference = 0;
  let excess = 0;
  let [left, top, right, bottom] = [Infinity, Infinity, 0, 0];
  for (let i = 0; i < one.length; i++) {
    const step = Math.abs(one[i] - other[i]);
    if (step <= TOLERANCE) continue;
    const x = (i >> 2) % width;
    const y = Math.floor((i >> 2) / width);
    difference = Math.max(difference, step);
    excess += step - TOLERANCE;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + 1);
    bottom = Math.max(bottom, y + 1);
  }
  if (excess < NOTICEABLE) return null;
  return { difference, box: { left: left * SCALE, top: top * SCALE, right: right * SCALE, bottom: bottom * SCALE } };
}
