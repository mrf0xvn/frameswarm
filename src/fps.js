/** @typedef {{ num: number, den: number }} Fps frames per second as a fraction */

/**
 * Reads a frame rate: 30, "60", "30000/1001", or a rounded NTSC rate such as 29.97.
 * @param {number | string} value
 * @returns {Fps}
 */
export function parseFps(value) {
  const fraction = /^(\d+)\/(\d+)$/.exec(String(value));
  if (fraction) return reduce(Number(fraction[1]), Number(fraction[2]));
  const rate = Number(value);
  if (!(rate > 0 && rate <= 1000)) throw new RangeError(`Not a frame rate: ${value}`);
  const ntsc = Math.round(rate) * 1000;
  if (!Number.isInteger(rate) && Math.abs(ntsc / 1001 - rate) < 0.005) return reduce(ntsc, 1001);
  return reduce(Math.round(rate * 1000), 1000);
}

/**
 * @param {number} num
 * @param {number} den
 */
function reduce(num, den) {
  if (!num || !den) throw new RangeError(`Not a frame rate: ${num}/${den}`);
  let [a, b] = [num, den];
  while (b) [a, b] = [b, a % b];
  return { num: num / a, den: den / a };
}

/**
 * How many frames a video of this length has. A last, incomplete frame counts, unless it is only there by rounding.
 * @param {number | null | undefined} seconds
 * @param {Fps} fps
 */
export function countFrames(seconds, { num, den }) {
  if (!seconds || seconds <= 0) throw new Error('How long is the video? Set window.duration in the page, in seconds, or pass --duration.');
  return Math.ceil((seconds * num) / den - 1e-6);
}
