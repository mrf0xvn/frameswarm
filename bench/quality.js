// How close is a video to what the page draws? Compares every tenth frame with a lossless picture of the same moment.
// Needs ffmpeg with libvmaf.
//   node bench/quality.js bench/heavy.html 60 video.mp4
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stills } from '../src/index.js';

const [page, seconds, video] = process.argv.slice(2);
if (!video) throw new Error('node bench/quality.js <page> <seconds> <video.mp4>');
const FPS = 30;
const STEP = 10;

const folder = await mkdtemp(join(tmpdir(), 'frameswarm-'));
try {
  const times = Array.from({ length: Math.ceil((Number(seconds) * FPS) / STEP) }, (_, i) => (i * STEP) / FPS);
  const pictures = await stills({ page, times, out: folder });

  // The log goes to the working directory, because a path with a colon cannot be written in a filter.
  const compare =
    `[0:v]select='not(mod(n,${STEP}))',setpts=N/TB,format=yuv420p[video];` +
    `[1:v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setpts=N/TB[page];` +
    `[video][page]libvmaf=feature=name=psnr:n_threads=8:log_fmt=json:log_path=quality.json`;
  const ffmpeg = spawn(process.env.FFMPEG || 'ffmpeg', [
    '-v', 'error', '-i', resolve(video), '-f', 'image2pipe', '-c:v', 'png', '-framerate', '1', '-i', 'pipe:0', '-lavfi', compare, '-f', 'null', '-',
  ], { cwd: folder, stdio: ['pipe', 'inherit', 'inherit'] }); // prettier-ignore
  const finished = once(ffmpeg, 'close');
  for (const picture of pictures) if (!ffmpeg.stdin.write(await readFile(picture))) await once(ffmpeg.stdin, 'drain');
  ffmpeg.stdin.end();
  const [code] = await finished;
  if (code !== 0) throw new Error(`ffmpeg failed (${code})`);

  const { frames } = JSON.parse(await readFile(join(folder, 'quality.json'), 'utf8'));
  const summary = (name) => {
    const values = frames.map(({ metrics }) => metrics[name]);
    const lowest = Math.min(...values);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    return `${mean.toFixed(2)} on average, lowest ${lowest.toFixed(2)} (frame ${values.indexOf(lowest) * STEP})`;
  };
  const { size } = await stat(video);
  console.log(`${frames.length} frames, ${((size * 8) / seconds / 1e6).toFixed(1)} Mbit/s`);
  console.log(`VMAF ${summary('vmaf')}`);
  console.log(`PSNR ${summary('psnr_y')}, in dB, luma`);
} finally {
  await rm(folder, { recursive: true, force: true });
}
