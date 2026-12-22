import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Swarm } from './swarm.js';
import { parseFps } from './fps.js';
import { defaultWorkers } from './render.js';

const FORMATS = { png: { mime: 'image/png' }, jpg: { mime: 'image/jpeg', quality: 0.92 }, webp: { mime: 'image/webp', quality: 0.92 } };
/** A browser takes a second or two to start; below this many pictures per browser it is not worth it. */
const PICTURES_PER_WORKER = 4;

/**
 * Saves single frames as pictures: for a poster, a contact sheet, or a look at a moment without rendering a video.
 * @param {{
 *   page: string, times: number[], out: string, format?: keyof typeof FORMATS, root?: string, size?: { width: number, height: number },
 *   workers?: number, seek?: string, loop?: boolean, canvas?: string, timeout?: number, chrome?: string, angle?: string, chromeArgs?: string[],
 *   onlog?: (level: string, text: string) => void,
 * }} options `times` are in seconds, `out` is a folder
 * @returns {Promise<string[]>} the files, in the order of `times`
 */
export async function stills({ page, times, out, format = 'png', timeout = 120, onlog = () => {}, ...options }) {
  const { root, size = { width: 1920, height: 1080 }, seek, loop, canvas, chrome, angle, chromeArgs } = options;
  const count = Math.max(1, Math.min(options.workers ?? defaultWorkers(), Math.ceil(times.length / PICTURES_PER_WORKER)));
  const digits = String(Math.floor(Math.max(...times))).length;
  const files = times.map((time) => join(out, `${time.toFixed(3).padStart(digits + 4, '0')}s.${format}`));
  await mkdir(out, { recursive: true });
  const swarm = await Swarm.open({ page, root, size, timeout: timeout * 1000, chrome, angle, chromeArgs, log: onlog });
  try {
    const runtime = { fps: parseFps(30), gop: 1, qp: 0, codec: 'h264', seek, loop, canvas, base: 0, raw: true };
    await Promise.all(
      Array.from({ length: count }, async (_, i) => {
        const { worker } = await swarm.launch({ ...runtime, share: i / count }, i);
        // Neighbours in time stay in one browser, for the same reason as in a render.
        for (let n = Math.floor((i * times.length) / count); n < Math.floor(((i + 1) * times.length) / count); n++) {
          await writeFile(files[n], await worker.still(times[n], FORMATS[format]));
        }
      }),
    );
    return files;
  } finally {
    await swarm.close();
  }
}
