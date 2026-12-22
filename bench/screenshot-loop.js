// The usual way to turn a page into a video, as a yardstick: one browser, one screenshot per frame, piped into ffmpeg.
//   node bench/screenshot-loop.js examples/three.html 60 out.mp4
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { basename, dirname, resolve } from 'node:path';
import { Chrome } from '../src/chrome.js';
import { acquireProfile } from '../src/profile.js';
import { startServer } from '../src/server.js';

const [page, seconds, out] = process.argv.slice(2);
if (!out) throw new Error('node bench/screenshot-loop.js <page> <seconds> <out.mp4>');
const [width, height, fps] = [1920, 1080, 30];

const started = performance.now();
const server = await startServer({ root: dirname(resolve(page)), onsocket: (_, socket) => socket.close() });
const profile = await acquireProfile('bench');
const chrome = await Chrome.launch({ profile: profile.dir });
const tab = await chrome.firstPage({ width, height });
await tab.send('Page.navigate', { url: `${server.origin}/${basename(page)}` });
await tab.evaluate(`(async () => { while (!window.seek) await new Promise((next) => setTimeout(next, 10)); await window.ready; })()`);

const ffmpeg = spawn('ffmpeg', [
  '-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', `${fps}`, '-i', '-',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', out,
], { stdio: ['pipe', 'inherit', 'inherit'] }); // prettier-ignore

const frames = Number(seconds) * fps;
for (let frame = 0; frame < frames; frame++) {
  await tab.evaluate(`window.seek(${frame / fps}, ${frame})`);
  const { data } = await tab.send('Page.captureScreenshot', { format: 'jpeg', quality: 95 });
  if (!ffmpeg.stdin.write(Buffer.from(data, 'base64'))) await once(ffmpeg.stdin, 'drain');
}
ffmpeg.stdin.end();
await once(ffmpeg, 'close');
const elapsed = (performance.now() - started) / 1000;
console.log(`${frames} frames in ${elapsed.toFixed(1)} s, ${Math.round(frames / elapsed)} fps`);

await chrome.close();
await profile.release();
server.close();
