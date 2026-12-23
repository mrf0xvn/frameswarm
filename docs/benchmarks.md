[Documentation](README.md)

# Benchmarks

- [Speed](#speed)
- [What limits the speed](#what-limits-the-speed)
- [Two films](#two-films)
- [Picture quality](#picture-quality)
- [Repeat the measurements](#repeat-the-measurements)

All numbers are from one machine: RTX 3070 (driver 621.47), Xeon E5-2696 v4 with 22 cores, Windows 10, Chrome 159, Node 24. Other machines will give other numbers, and other graphics cards may change the order. If you measure yours, please [share the result](https://github.com/mrf0xvn/frameswarm/issues/new?template=hardware.yml).

## Speed

Three pages, one minute each, 1920x1080 at 30 frames per second. That is 1,800 frames.

| Picture | Page | What it is |
| --- | --- | --- |
| <img src="assets/examples/three.webp" alt="Two strands of boxes winding around each other" width="240"> | [Light scene](../examples/three.html) | One three.js object made of 96 boxes, drawn in one call, on a floor with a shadow. Drawing takes less than a millisecond, so the encoder is the limit. |
| <img src="assets/examples/heavy.webp" alt="A city of a thousand towers with glowing bands at night" width="240"> | [Heavy scene](../bench/heavy.html) | 2,000 separate objects with shadows, six lights and bloom. |
| <img src="assets/examples/layered.webp" alt="Twelve figures with drawn faces, a caption and a panel of gauges" width="240"> | [Scene with captions](../bench/layered.html) | How animated shorts are made: characters with drawn faces, captions, gauges and a vignette over a 3D scene. |

Seconds from the command to the finished file:

| Tool | Light scene | Heavy scene | Scene with captions |
| --- | ---: | ---: | ---: |
| frameswarm | 5.9 | 7.4 | **7.3** |
| frameswarm, best number of browsers | 5.3 (2) | 6.9 (6) | 6.6 (6) |
| seek2mp4 0.2.9 | **4.5** | **7.3** | 37.8 |
| seek2mp4, best number of workers | 4.4 (2) | 6.0 (8) | 18.7 (10) |
| Screenshot loop | 171.4 | 198.8 | 221.8 |

By default, frameswarm uses four browsers for 1,800 frames on this machine. Bold is the fastest tool with its default settings. Each time is the median of three runs. For the two tools, one run before them was not counted, so that shaders were compiled and files were cached.

frameswarm and seek2mp4 encoded H.264 at quantizer 20. The screenshot loop is [bench/screenshot-loop.js](../bench/screenshot-loop.js): one browser, a JPEG of quality 95 for every frame, encoded with x264, preset veryfast, CRF 20. Its speed changes from day to day: on another one, it took 128, 164 and 236 seconds. Compared with frameswarm, that is 20 to 30 times as long.

seek2mp4 can also keep running in the background (`--daemon`), which saves the start and makes it faster still for short videos. frameswarm has nothing like that: every render starts its browsers.

## What limits the speed

**Pages that draw quickly** wait for the encoder. Chrome gets about 420 frames per second out of the encoder of this card with one browser and 560 with two or more, at 1920x1080. seek2mp4 brings its own module for NVIDIA cards, which is faster than that. More browsers do not help here, and starting them takes time.

**Pages that draw slowly** gain from every browser until the graphics card or the processor is busy. On this machine that is the case with six.

**2D canvases as textures** are where the tools differ most. A caption or a face is often painted on a 2D canvas and then uploaded as an sRGB texture, as three.js does if you set `colorSpace` to `SRGBColorSpace`. Chrome then reads the canvas back from the graphics card, converts it and uploads it again. frameswarm avoids that in two ways:

- It copies a large canvas into an ordinary texture, and draws from there into the one in sRGB. The pixels never leave the graphics card. For a canvas of 1920x1080, that takes 2 ms instead of 73.
- It moves small canvases to ordinary memory, where the conversion is quick. Twelve canvases of 256x256 take 5 ms instead of 32.

With one browser, a frame of the scene with captions takes 10 ms instead of 58.

## Two films

The two films in the [README](../README.md) are pages like any other. Both have sound, and both were rendered with the default settings, with six browsers:

| Film | Frames | frameswarm | Screenshots, one by one |
| --- | --- | ---: | ---: |
| [About frameswarm](../examples/film), 40 seconds | 1,200 of 1920x1080 | 6.8 s | 131 s |
| An animated short, 2 minutes and 15 seconds | 4,042 of 1080x1920 | 13.3 s | more than 4 minutes |

The first one is in this repository, so you can repeat it. frameswarm took between 6.6 and 6.9 seconds in five runs. The loop is [bench/screenshot-loop.js](../bench/screenshot-loop.js) again, without sound, and took 19 times as long.

Of the second one, only the video is public. In other runs it took 12 to 14 seconds. For this film I had a script of my own before: `canvas.toDataURL()` as JPEG for every frame, piped into x264. This is how the render with frameswarm went, at its real speed. Each square is two frames, each colour is one browser.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/run-dark.webp">
  <img src="assets/run-light.webp" alt="A grid of squares that fills up in six places at once, each in its own colour. After 13.3 seconds, all 4,042 frames are there." width="830">
</picture>

[docs/run](run) contains the time of every second frame and the page that draws them.

## Picture quality

Every tenth frame of the heavy scene, compared with a lossless picture of the same frame:

| Tool | Mbit/s | VMAF | PSNR | PSNR, lowest |
| --- | ---: | ---: | ---: | ---: |
| frameswarm | 22.3 | 99.98 | 47.1 dB | 45.0 dB |
| seek2mp4 | 22.4 | 99.97 | 47.0 dB | 44.6 dB |
| Screenshot loop | 15.0 | 99.96 | 40.6 dB | 38.8 dB |

VMAF estimates how close a video looks to the original, from 0 to 100. PSNR measures the difference in brightness, in dB. Higher is better for both.

At the same quantizer, frameswarm and seek2mp4 are practically equal. The screenshot loop is not at the same setting: it compresses every frame as a JPEG first, and CRF 20 of x264 is not the same as quantizer 20. Its file is smaller, but the PSNR is also 6 dB lower.

Files from frameswarm have BT.709 colours in limited range and are marked as such, so players and YouTube show the colours of the page.

## Repeat the measurements

```sh
git clone https://github.com/mrf0xvn/frameswarm.git
cd frameswarm

# Speed. The loop needs ffmpeg.
node bin/frameswarm.js examples/three.html --duration 60 -o light.mp4
node bin/frameswarm.js bench/heavy.html -o heavy.mp4
node bin/frameswarm.js bench/layered.html -o captions.mp4
node bench/screenshot-loop.js bench/heavy.html 60 heavy-loop.mp4
node bin/frameswarm.js examples/film/index.html -o film.mp4   # without sound
node examples/film/update.js film.mp4                          # with sound, renews the numbers in the film

# Quality, needs ffmpeg with libvmaf
node bench/quality.js bench/heavy.html 60 heavy.mp4
```

For seek2mp4:

```sh
npx seek2mp4 setup   # downloads Electron, once
npx seek2mp4 render bench/heavy.html -o heavy.mp4 --width 1920 --height 1080 --fps 30 --duration 60 --qp 20
```

Render every page once before you measure, close other programs that use the graphics card, and take the median of several runs.
