<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" alt="frameswarm" width="400">
  </picture>
</p>

<p align="center">
  <strong>Turns canvas and WebGL pages into MP4 files,<br>20 to 30 times as fast as a screenshot loop.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-b45309" alt="Licence: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/node-20.11%20or%20newer-1f6feb" alt="Node 20.11 or newer">
  <img src="https://img.shields.io/badge/npm%20dependencies-0-0f766e" alt="No npm dependencies">
</p>

<p align="center">
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#works-with">Works with</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

https://github.com/user-attachments/assets/b972c09b-81f6-4c72-81db-84ddbdd7a4f1

<p align="center">
  <sub>This film is a <a href="examples/film">web page</a>. frameswarm rendered its 40 seconds, with sound, in 6.8 seconds on an RTX 3070. A <a href="bench/screenshot-loop.js">script that takes one screenshot per frame</a> needs 131 seconds.<br>GitHub plays videos of up to 10 MB, so this copy is compressed more than the original. It starts without sound.</sub>
</p>

frameswarm is for people who make videos with code: three.js scenes, shaders, 2D canvas animations. You write a page that draws on a canvas, and frameswarm turns it into an MP4. It opens the page in several headless Chrome browsers at once. Each one draws a different part of the video and encodes it on the graphics card.

Only the canvas is recorded. For pages made of HTML and CSS, use [another tool](#other-tools).

- **20 to 30 times as fast as a screenshot loop** that uses one browser, [measured on my machine](#benchmarks). Each frame goes from the canvas straight into the hardware encoder and is encoded once.
- **No jumps between the parts.** The page has its own clock, which follows the video. `performance.now()`, `Date`, `requestAnimationFrame` and `Math.random()` give the same values in every browser.
- **It checks its own output.** frameswarm decodes a few frames of the finished file, by default one per browser, and compares them with the page. If one does not match, the command fails and names the frame and the place.
- **One crash does not end the render.** If a browser or the graphics driver crashes, a new browser draws the missing frames.
- **No npm dependencies.** It uses the Chrome or Edge you already have. There is no Electron and no native addon.

## Benchmarks

Seconds to render one minute of 1920x1080 video at 30 frames per second, including the time to start the browsers. Shorter is better.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/benchmark-dark.svg">
    <img src="docs/assets/benchmark-light.svg" alt="Light scene: frameswarm 5.9 s, seek2mp4 4.5 s, screenshot loop 171 s. Heavy scene: frameswarm 7.4 s, seek2mp4 7.3 s, screenshot loop 199 s. Scene with captions: frameswarm 7.3 s, seek2mp4 37.8 s, screenshot loop 222 s." width="640">
  </picture>
</p>

[seek2mp4](https://github.com/TongDucThanhNam/seek2mp4) is the fastest other tool I found for pages like these. It is faster when everything is drawn with WebGL, because its native module uses NVIDIA's encoder directly. frameswarm is faster when a scene also uses 2D canvases, for example for faces, captions or gauges, because it avoids a slow step in Chrome. The screenshot loop is the usual home-made script: one browser, one screenshot per frame, piped into ffmpeg.

Median of three runs with the default settings of each tool, on an RTX 3070 and a 22-core Xeon with Windows 10 and Chrome 159. With fewer processor cores, frameswarm starts fewer browsers. [Benchmarks](docs/benchmarks.md) describes the pages, other settings and the picture quality.

### A finished film

An animated short made with three.js: 2 minutes and 15 seconds in 1080x1920, with sound. frameswarm rendered its 4,042 frames in 13.3 seconds. The screenshot script I used for it before took more than four minutes.

<table>
  <tr>
    <td width="50%">

https://github.com/user-attachments/assets/ec16cd20-f4e0-4c16-b9d0-c2346f946032

</td>
    <td width="50%">

https://github.com/user-attachments/assets/37a05c2a-4675-4c33-b22f-a54d489e18a9

</td>
  </tr>
  <tr>
    <td align="center">The whole film, compressed again to fit into 10 MB</td>
    <td align="center">Twelve seconds of it, exactly as frameswarm wrote them</td>
  </tr>
</table>

## Quick start

You need Node 20.11 or newer, and Chrome or Edge. On Linux you also need ffmpeg.

Save this as `scene.html`:

```html
<!doctype html>
<canvas width="1920" height="1080"></canvas>
<script>
  const context = document.querySelector('canvas').getContext('2d');

  window.duration = 5;
  window.seek = (seconds) => {
    context.fillStyle = '#0b1020';
    context.fillRect(0, 0, 1920, 1080);
    context.fillStyle = '#ffb224';
    for (let i = 1; i <= 40; i++) {
      const angle = seconds + i / 4;
      context.fillRect(940 + 12 * i * Math.cos(angle), 520 + 12 * i * Math.sin(angle), 40, 40);
    }
  };
</script>
```

Then render it:

```sh
npx frameswarm scene.html -o video.mp4
```

```text
C:\films\video.mp4
150 frames, 1920x1080 at 30 fps, 0.8 MB, 1.2 Mbit/s
2.2 s with 2 browsers (1.1 s to start), 67 fps, 2.24x real time, h264 in the browser, direct
2 frames compared with the page: 56.3 dB on average, lowest 55.3 dB (frame 120), colours within 0.51 of 255
```

The last line says how closely frames of the file match the page. Above 40 dB, the difference is hard to see.

<img src="docs/assets/quick-start.webp" alt="A spiral of orange squares on dark blue" width="320">

frameswarm calls `window.seek` for every frame, with the time in seconds. Several browsers draw different parts of the video, so a frame must not depend on the frame before it. `frameswarm check scene.html` finds frames that do.

[Writing a page](docs/pages.md) explains how to wait for fonts and models, how time and random numbers work, and how to use the libraries below.

## Works with

Anything that draws on a canvas: 2D, WebGL or WebGPU, with or without a library, such as three.js, Babylon.js, PixiJS, p5.js, GSAP, Lottie or Matter.js. Each picture links to a complete page. [Examples](examples/README.md) lists the command for each.

<table>
  <tr>
    <td align="center"><a href="examples/canvas-2d.html"><img src="docs/assets/examples/canvas-2d.webp" alt="Blue and violet dots moving in a ring" width="138"></a><br>2D canvas</td>
    <td align="center"><a href="examples/shader.html"><img src="docs/assets/examples/shader.webp" alt="Soft blue and orange waves" width="138"></a><br>WebGL shaders</td>
    <td align="center"><a href="examples/three.html"><img src="docs/assets/examples/three.webp" alt="Two strands of boxes winding around each other" width="138"></a><br>three.js</td>
    <td align="center"><a href="examples/webgpu.html"><img src="docs/assets/examples/webgpu.webp" alt="A wavy sheet of glowing dots" width="138"></a><br>WebGPU</td>
    <td align="center"><a href="examples/pixi.html"><img src="docs/assets/examples/pixi.webp" alt="A spiral of green and blue petals" width="138"></a><br>PixiJS</td>
  </tr>
  <tr>
    <td align="center"><a href="examples/babylon.html"><img src="docs/assets/examples/babylon.webp" alt="A square field of coloured blocks in waves" width="138"></a><br>Babylon.js</td>
    <td align="center"><a href="examples/gsap.html"><img src="docs/assets/examples/gsap.webp" alt="The word frameswarm on coloured stripes" width="138"></a><br>GSAP</td>
    <td align="center"><a href="examples/lottie.html"><img src="docs/assets/examples/lottie.webp" alt="Coloured rings, partly open" width="138"></a><br>Lottie</td>
    <td align="center"><a href="examples/p5.html"><img src="docs/assets/examples/p5.webp" alt="Wavy rings in yellow, green and blue" width="138"></a><br>p5.js</td>
    <td align="center"><a href="examples/physics.html"><img src="docs/assets/examples/physics.webp" alt="Hundreds of coloured balls falling between pegs" width="138"></a><br>Matter.js</td>
  </tr>
</table>

## Usage

Install the command:

```sh
npm install --global frameswarm
```

Then, for example:

```sh
frameswarm scene.html --audio music.wav --fps 60       # with sound
frameswarm "scene.html?theme=dark" --size 1080x1920    # the page sees the query string and the window size
frameswarm scene.html --from 40 --duration 5           # only seconds 40 to 45
frameswarm demo.html --loop --duration 10              # a page that animates itself and has no seek function
frameswarm stills scene.html --at 0.5,3,12.25          # single frames as PNG files
frameswarm check scene.html                            # finds frames that depend on other frames
frameswarm doctor                                      # what this machine can do
```

The [command line reference](docs/cli.md) lists every option.

To call it from Node, install it in your project with `npm install frameswarm`:

```js
import { render } from 'frameswarm';

const { frames, elapsed } = await render({ page: 'scene.html', out: 'video.mp4', fps: 60 });
```

`stills`, `check` and `doctor` are functions too. TypeScript types are included. See the [API reference](docs/api.md).

### With an AI agent

If Claude Code, Codex, Cursor, Gemini CLI or another coding agent writes your scenes, give it the [frameswarm skill](skills/frameswarm/SKILL.md):

```sh
npx skills add mrf0xvn/frameswarm
```

The agent then knows how to write a page that renders correctly, and it checks the page and looks at it before it renders. Ask, for example: "Make a 10 second vertical video of a rocket taking off with three.js, and render it with frameswarm."

## Where it runs

This is version 0.1. I have made the two films on this page with it, but it has been tested on few machines, and options may still change. I build frameswarm with Claude, an AI coding agent. It writes most of the code; I decide what it should do and test it on my own films.

| System | Encoder | Tested with |
| --- | --- | --- |
| Windows, NVIDIA | Chrome, on the graphics card | RTX 3070, Windows 10, Chrome 159 |
| Windows, AMD or Intel | Chrome, on the graphics card | not yet |
| Linux | ffmpeg, on the graphics card if possible | Debian 12 without a graphics card, Chromium 156 |
| macOS | Chrome, or ffmpeg with VideoToolbox | not yet |

If your system is marked "not yet" or is not in the table, please try it: install the command, save [three.html](examples/three.html), run `frameswarm three.html --duration 60`, and [tell me how it went](https://github.com/mrf0xvn/frameswarm/issues/new?template=hardware.yml), good or bad.

## How it works

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-dark.svg">
    <img src="docs/assets/pipeline-light.svg" alt="The page is opened in up to six browsers. Each draws one part of the video and encodes it on the GPU. The parts are joined into one MP4 without encoding them again." width="640">
  </picture>
</p>

One page cannot keep a graphics card fully busy, because its JavaScript and its draw calls share one thread. So frameswarm starts several browsers, and each draws one long part of the video. The canvas goes straight into Chrome's hardware encoder. In the finished film above, about 40 KB per frame leave the browser, instead of 8 MB of pixels. The parts are then joined without encoding them again.

[How it works](docs/how-it-works.md) has the rest: the clock, the sound, the colour test on Windows, and what happens without a hardware encoder.

## Other tools

frameswarm only renders pages that draw on a canvas. For other work, these tools fit better:

- [seek2mp4](https://github.com/TongDucThanhNam/seek2mp4) renders ordinary web pages too, with HTML, CSS animations and videos. It can also add motion blur.
- [Strobe](https://github.com/hridaya423/strobe) renders existing Remotion and HyperFrames projects.
- [Remotion](https://www.remotion.dev) and [HyperFrames](https://github.com/heygen-com/hyperframes) are complete frameworks for making videos: Remotion with React, HyperFrames with HTML.

## Documentation

[Installation](docs/install.md) · [Writing a page](docs/pages.md) · [Command line](docs/cli.md) · [Node API](docs/api.md) · [How it works](docs/how-it-works.md) · [Benchmarks](docs/benchmarks.md) · [Troubleshooting](docs/troubleshooting.md)

## Contributing

Bug reports, hardware reports and pull requests are welcome, in English or Vietnamese. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up the project and what to keep in mind. Please report security problems [by email](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). You can use frameswarm for anything, including paid work, and change it for yourself. If you give it to others, changed or not, alone or as part of a larger program, you have to offer them the source code under the same licence. The same applies if you change it and let people use it over a network.

**Your pages and your videos are yours.** An [additional permission](NOTICE.md) says so: rendering a page with frameswarm does not put the page under the AGPL. The files that frameswarm writes are not under it either.

The [skill](skills/frameswarm) and the [example pages](examples/README.md) are under the [MIT licence](skills/frameswarm/LICENSE), so that you can start from them. The film is not one of those pages.

If the AGPL does not fit your product, write to foxvn.work@gmail.com for a commercial licence.
