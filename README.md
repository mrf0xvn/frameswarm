# frameswarm

Renders a canvas or WebGL page to an MP4 as fast as the graphics card allows.

```sh
npx github:mrf0xvn/frameswarm scene.html -o video.mp4
```

It opens several copies of the Chrome you already have. Each one draws a different part of the video and encodes its own frames. Where Chrome has a hardware encoder, the pictures stay on the GPU all the way, and nothing is encoded twice. There is no Electron, no bundled browser and no native addon to install.

<img src="docs/three.png" alt="Three frames from examples/three.html: two strands of coloured boxes winding around each other above a dark blue floor" width="720">

## How fast

The test is a finished film made with three.js: 135 seconds, 4042 frames of 1080x1920 at 30 fps, 72 shots. The time runs from the command to the finished file.

| | Time | Frames per second |
| --- | ---: | ---: |
| screenshot loop, one page | 272 s | 15 |
| [seek2mp4](https://github.com/TongDucThanhNam/seek2mp4) 0.2.9, 10 workers | 39.5 s | 102 |
| frameswarm, 6 browsers | 13.0 s | 310 |

Median of three runs after a warm-up run; the screenshot loop ran once. RTX 3070, Xeon E5-2696 v4, Windows 10, Chrome 159, driver 621.47. frameswarm and seek2mp4 both made H.264 at quantizer 20 and added the soundtrack.

The screenshot loop is how this film used to be made: `canvas.toDataURL()` for every frame, piped into ffmpeg. seek2mp4 is the fastest other tool I found that takes a page like this one. I tried it with 4 to 14 workers, and 10 were the fastest here. It also does things that frameswarm does not ([see below](#other-tools)).

## What your page needs

```html
<canvas width="1080" height="1920"></canvas>
<script>
  window.duration = 12;            // seconds
  window.seek = (seconds, frame) => {
    // draw exactly this moment on the canvas
  };
  window.ready = loadEverything(); // optional: a promise, or true when done
</script>
```

[examples/canvas-2d.html](examples/canvas-2d.html) and [examples/three.html](examples/three.html) are complete pages. Three rules come with being drawn by several browsers at once:

1. **The same moment always looks the same.** Frames are drawn out of order and in different browsers, so nothing may be left over from the frame before. `frameswarm check scene.html` finds out.
2. **Everything is on one canvas.** HTML on top of the canvas is not in the video. If you draw text on a second canvas, copy both into one.
3. **The frame is finished when `seek` is.** If drawing takes a while (`await device.queue.onSubmittedWorkDone()`, loading a picture), return a promise.

If your function has another name, pass it: `--seek "window.film.drawAt"`. If a page has several canvases, choose one with `--canvas "#stage"`.

### Time and chance

The page has a clock of its own and does not see the one of the machine. `performance.now()`, `new Date()` and the time that `requestAnimationFrame` passes on stand at the frame being drawn. A page that goes by them, or by `THREE.Clock`, comes out right however many browsers draw it and however long a frame takes. `Math.random()` gives every browser the same numbers while the page loads, and each frame has numbers of its own.

Two things keep running in real time: timers, because pages wait for things with `setTimeout`, and web workers.

### Pages without a `seek` function

If your page animates itself with `requestAnimationFrame`, or with `setAnimationLoop` in three.js, you can render it as it is:

```sh
frameswarm demo.html --loop --duration 10
```

This works for loops that go by the time. A loop that counts frames (`rotation += 0.01`) or simulates physics builds every frame on the one before. Add `--workers 1` for those: one browser then draws everything in order.

## Commands

```sh
frameswarm scene.html -o video.mp4                      # the whole thing
frameswarm "scene.html?w=1080&h=1920" --size 1080x1920  # query strings reach the page
frameswarm scene.html --from 40 --duration 5            # a quick look at one passage
frameswarm scene.html --audio music.wav --fps 60 --qp 18
frameswarm stills scene.html --at 0.5,3,12.25 -o shots  # PNG files of single moments
frameswarm check scene.html                             # finds frames that depend on other frames
frameswarm doctor                                       # what this machine can do
```

| Option | |
| --- | --- |
| `--fps` | 30 by default. `29.97` and `24000/1001` work |
| `--qp` | quality from 0 to 51, lower is better and larger; 20 by default |
| `--codec` | `h264` (default) or `hevc` |
| `--audio` | adds a soundtrack, in step with the picture to the sample |
| `--size` | size of the browser window; the video has the size of the canvas |
| `--loop` | the page has no `seek` function and animates itself |
| `--workers` | browsers side by side. By default 2 to 6, depending on the length of the video and the processor |
| `--verify` | how many frames of the finished file to compare with the page |
| `--encoder` | `auto`, `browser`, `ffmpeg`, or an ffmpeg encoder such as `libx264` |

`frameswarm --help` lists the rest. Compiled shaders, one browser profile per worker and the results of the encoder check are kept in `%LOCALAPPDATA%\frameswarm`, `~/Library/Caches/frameswarm` or `~/.cache/frameswarm`. That takes about 25 MB per browser. Set `FRAMESWARM_CACHE` to move the folder. The first render of a page with many shaders is slower because they have to be compiled once.

From Node:

```js
import { render, stills } from 'frameswarm';

const { frames, elapsed } = await render({ page: 'scene.html', out: 'video.mp4', fps: 60, onprogress: console.log });
```

## How it works

```mermaid
flowchart LR
  A[scheduler] -- "frames 0-673" --> B1[Chrome 1<br>draw, encode]
  A -- "frames 674-1347" --> B2[Chrome 2<br>draw, encode]
  A -- "..." --> B3[Chrome n<br>draw, encode]
  B1 & B2 & B3 -- "compressed frames" --> M[MP4 writer]
```

**Several browsers.** One page can only keep a GPU busy for part of the time: its JavaScript and its draw calls share a single thread. So frameswarm gives every worker a Chrome of its own, which draws one long run of consecutive frames. Consecutive matters, because neighbouring frames use the same textures and shaders. A worker that runs out takes over the second half of the longest run that is left.

**Encoding where the picture is.** The canvas goes into the browser's hardware encoder (WebCodecs) as a texture. What leaves the browser is about 40 kilobytes of H.264 per frame instead of eight megabytes of pixels. Every two seconds there is a keyframe, always at the same place, so pieces from different browsers join without a second encode. The MP4 writer is 335 lines of JavaScript in this repository.

**A shortcut on Windows.** Chrome copies a canvas twice on its way into the encoder and waits for the GPU in between. A Chrome feature that is off by default hands the texture over directly, which gave 40 % more frames per second here. The colours it produces depend on the graphics driver, though. So the first time on each machine, frameswarm encodes a colour chart, decodes it and measures it. If the colours are off, it either corrects them exactly in a shader or leaves the shortcut alone.

**Crashes.** If a browser dies or loses its WebGL context, its unfinished frames go to a new one.

## Is the picture right?

Every render checks itself. When a worker has nothing left to draw, it decodes a frame of the finished file and compares it, square by square, with what the page draws at that moment. This is one frame per browser by default, and `--verify 100` checks more. If something else is in the picture, the command fails and names the frame and the place.

A handful of frames cannot tell whether the page keeps the first rule. That is what `frameswarm check scene.html` is for. It draws 100 moments twice, once right after the frame before them, as in a video, and once out of order in another browser. Then it lists where the two pictures differ. In the film above it found a wheel that kept its angle from an earlier shot. Nobody had noticed.

I also measured the film against a lossless render, every tenth frame:

| | Mbit/s | VMAF, mean | VMAF, 1st percentile | PSNR, luma |
| --- | ---: | ---: | ---: | ---: |
| screenshot loop (JPEG, then x264 at CRF 20) | 10.7 | 99.4 | 95.9 | 41.5 dB |
| seek2mp4 | 10.7 | 99.9 | 98.1 | 42.6 dB |
| frameswarm | 9.7 | 99.9 | 98.2 | 42.8 dB |

Files are BT.709 with video range and are tagged as such, so players and YouTube show the colours of the page.

## Where it runs

Node 20.11 or newer, and Chrome, Edge or Chromium. ffmpeg is optional on Windows and does the encoding on machines where the browser cannot.

| | Encoder | Tested |
| --- | --- | --- |
| Windows, NVIDIA | in the browser, on the GPU | RTX 3070, Windows 10, Chrome 159 |
| Windows, AMD or Intel | in the browser, on the GPU | not yet |
| Linux | Chrome on Linux usually has no hardware encoder, so raw frames go to ffmpeg, which uses NVENC if it can | the test suite, in a Debian container without a GPU |
| macOS | in the browser if it offers constant quality, otherwise ffmpeg with VideoToolbox | not yet |

If yours is not in the table, `frameswarm doctor` prints what frameswarm found. I would like to see it in an issue, whether it works or not.

Inside a container Chrome's sandbox usually cannot start. Either allow it (`--security-opt seccomp=unconfined`) or turn it off with `--chrome-arg=--no-sandbox`, but only for pages you trust.

## Other tools

frameswarm does one thing: pages that draw on a canvas. If yours is something else, use something else.

- [seek2mp4](https://github.com/TongDucThanhNam/seek2mp4) renders ordinary web pages too: HTML, CSS animations, videos. It has motion blur.
- [Strobe](https://github.com/hridaya423/strobe) renders existing Remotion and HyperFrames projects.
- [Remotion](https://www.remotion.dev) and [HyperFrames](https://github.com/heygen-com/hyperframes) are complete frameworks for building videos from HTML and React, with editors and libraries.

## Development

```sh
npm ci
npm run check   # types, from the JSDoc comments
npm test        # starts real browsers; ANGLE=swiftshader on a machine without a GPU
```

There is no build step and there are no runtime dependencies. [CONTRIBUTING.md](CONTRIBUTING.md) has the rest.

## Licence

[AGPL-3.0](LICENSE). In short: use it for anything, including paid work. If you change it, or build it into something you distribute or offer as a service, the source of that has to be available under the same licence.

**Your pages and your videos are yours.** As an additional permission under section 7 of the AGPL, a page does not become a covered work because frameswarm renders it, and neither do the files that frameswarm writes.

If the AGPL does not fit your product, write to foxvn.work@gmail.com for a commercial licence.
