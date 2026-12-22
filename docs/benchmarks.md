[Documentation](README.md)

# Benchmarks

- [Speed](#speed)
- [What limits the speed](#what-limits-the-speed)
- [A finished film](#a-finished-film)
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
| frameswarm | 6.2 | 8.2 | **7.8** |
| frameswarm, best number of browsers | 5.5 (2) | 7.2 (6) | 7.0 (6) |
| seek2mp4 0.2.9 | **4.5** | **7.6** | 40.8 |
| seek2mp4, best number of workers | 4.3 (2) | 6.5 (8) | 20.3 (10) |
| Screenshot loop | 128.2 | 164.0 | 236.5 |

By default, frameswarm uses four browsers for 1,800 frames on this machine. Bold is the fastest tool with its default settings. Median of three runs. One run before them was not counted, so that shaders were compiled and files were cached. The screenshot loop ran once.

frameswarm and seek2mp4 encoded H.264 at quantizer 20. The screenshot loop is [bench/screenshot-loop.js](../bench/screenshot-loop.js): one browser, a JPEG of quality 95 for every frame, encoded with x264, preset veryfast, CRF 20.

- seek2mp4 can keep running in the background (`--daemon`), which saves the start. The light scene then took DAEMON_LIGHT seconds, and the heavy one DAEMON_HEAVY. frameswarm has nothing like that: every render starts its browsers.
- With its experimental option `--graphite`, seek2mp4 took GRAPHITE_DEFAULT seconds for the scene with captions, and GRAPHITE_TEN with 10 workers.

## What limits the speed

**Pages that draw quickly** wait for the encoder. Chrome gets about 430 frames per second out of the encoder of this card with one browser and 520 with several, at 1920x1080. seek2mp4 brings its own module for NVIDIA cards, which is faster than that. More browsers do not help here, and starting them takes time.

**Pages that draw slowly** gain from every browser until the graphics card or the processor is busy. On this machine that is the case with six.

**2D canvases as textures** are where the tools differ most. A caption or a face is often painted on a 2D canvas and then uploaded as an sRGB texture. For 512x512 pixels that takes Chrome 10 ms, because it reads the canvas back from the graphics card, converts it and uploads it again. frameswarm moves such canvases to ordinary memory, and the upload then takes 2 ms. In the scene with captions this brings the time per frame from 75 ms down to 9 ms.

## A finished film

An animated short made with three.js: 2 minutes and 15 seconds, 4,042 frames of 1080x1920 at 30 frames per second, with sound. It is not public, so you cannot repeat this one.

| Tool | Seconds | Frames per second |
| --- | ---: | ---: |
| frameswarm, 6 browsers | FILM_FS | FILM_FS_FPS |
| seek2mp4, 10 workers | FILM_S2M | FILM_S2M_FPS |
| Screenshot loop | FILM_LOOP | FILM_LOOP_FPS |

The loop is the script that rendered this film before: `canvas.toDataURL()` as JPEG, piped into x264. seek2mp4 was fastest with 10 workers. With its defaults it took FILM_S2M_DEFAULT seconds.

The animation at the top of the README is a recording of this render. [docs/run](run) contains the time of every second frame and the page that draws them.

## Picture quality

Every tenth frame of the heavy scene, compared with a lossless picture of the same frame:

| Tool | Mbit/s | VMAF | VMAF, lowest | PSNR | PSNR, lowest |
| --- | ---: | ---: | ---: | ---: | ---: |
QUALITY_ROWS

VMAF estimates how close a video looks to the original, from 0 to 100. PSNR measures the difference in brightness, in dB. Higher is better for both.

The same for the film, with 404 frames. 99% of the frames are at or above the 1st percentile.

| Tool | Mbit/s | VMAF | VMAF, 1st percentile | PSNR |
| --- | ---: | ---: | ---: | ---: |
| frameswarm | 9.7 | 99.91 | 98.21 | 42.8 dB |
| seek2mp4 | 10.7 | 99.88 | 98.06 | 42.6 dB |
| Screenshot loop | 10.7 | 99.37 | 95.93 | 41.5 dB |

At the same quantizer, frameswarm and seek2mp4 are practically equal. The screenshot loop is not at the same setting: it compresses every frame as a JPEG first, and CRF 20 of x264 is not the same as quantizer 20. In the heavy scene its file is smaller, but the PSNR is also 6 dB lower.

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

# Quality, needs ffmpeg with libvmaf
node bench/quality.js bench/heavy.html 60 heavy.mp4
```

For seek2mp4:

```sh
npx seek2mp4 setup   # downloads Electron, once
npx seek2mp4 render bench/heavy.html -o heavy.mp4 --width 1920 --height 1080 --fps 30 --duration 60 --qp 20
```

Render every page once before you measure, close other programs that use the graphics card, and take the median of several runs.
