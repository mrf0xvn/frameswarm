[Documentation](README.md)

# How it works

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/pipeline-dark.svg">
    <img src="assets/pipeline-light.svg" alt="The page is opened in up to six browsers. Each draws one part of the video and encodes it on the GPU. The parts are joined into one MP4 without encoding them again." width="640">
  </picture>
</p>

A screenshot loop spends most of its time moving pixels: it draws a frame, reads it back from the graphics card, compresses it as a picture, sends it to another process, decompresses it there and encodes it as video. frameswarm leaves out everything between drawing and encoding.

- [Several browsers](#several-browsers)
- [Encoding inside the browser](#encoding-inside-the-browser)
- [Colours](#colours)
- [Joining the parts](#joining-the-parts)
- [Sound](#sound)
- [The clock of the page](#the-clock-of-the-page)
- [Checking the result](#checking-the-result)
- [When a browser dies](#when-a-browser-dies)
- [Without a hardware encoder](#without-a-hardware-encoder)
- [Source files](#source-files)

## Several browsers

One page cannot keep a graphics card fully busy, because its JavaScript and its draw calls share one thread. Several tabs do not help much either: they all draw through the one GPU process of their browser. So frameswarm starts several browsers. If drawing is the slow part, two of them are nearly twice as fast as one.

Each browser draws one long part of consecutive frames, up to a minute of video, instead of every sixth frame. Neighbouring frames use the same textures and shaders, which a browser has to load and compile the first time it uses them. A browser that finishes early takes the second half of the longest part that is left.

More than six browsers rarely help, because they compete for the graphics card and the processor. Short videos get fewer, because starting a browser costs the others about a third of a second.

The browsers are the Chrome, Edge or Chromium on your machine, in headless mode, controlled over the DevTools protocol through a pipe. Each has its own profile, which is kept for the next render, so that the compiled shaders are there already.

## Encoding inside the browser

After each frame, the canvas goes into the hardware encoder of the browser as a texture (`VideoEncoder` from WebCodecs). Only the encoded video leaves the browser. In the animated short from the [benchmarks](benchmarks.md#two-films), that is about 40 KB per frame, instead of 8 MB of pixels.

The encoder runs at a constant quantizer (`--qp`). Quality is then the same in every part of the video, and no rate control has to be carried over from one part to the next.

## Colours

On Windows, Chrome copies a canvas twice on its way into the encoder and waits for the graphics card in between. The feature `MediaFoundationD3DVideoProcessing`, which is off by default, hands the texture over directly. On my machine, that doubles the speed of a single browser, from 190 to 400 frames per second.

The graphics driver then converts the colours, and drivers do not agree on how. So frameswarm tests it the first time it runs on a machine: it encodes a chart of 128 colours, decodes it and measures the result. If the driver uses the wrong range of values, a shader corrects the colours before they go in. If that does not help either, frameswarm uses Chrome's normal path. The answer is stored until the browser, the graphics card or the driver changes. An encoder that was not available gets another chance after an hour.

## Joining the parts

There is a keyframe every two seconds, always at the same places. Every part starts at one of them, and no frame refers to a frame before its keyframe. So parts from different browsers fit together as they are, and the structure of the video does not depend on the number of browsers.

The MP4 writer is part of frameswarm. It puts the index at the front of the file, where players and upload services want it, and marks the video as BT.709 in limited range.

## Sound

Chrome decodes the sound file and encodes it as AAC, in one more browser, while the others draw.

An AAC encoder adds a little silence at the start, and the amount depends on the platform. So frameswarm first encodes a click, measures how far it has moved, and tells the player to skip exactly that much. The tests check that clicks are at the right place to within one sample.

If the browser has no AAC encoder or cannot read the file, or if ffmpeg encodes the video, ffmpeg adds the sound at the end.

## The clock of the page

Before any script of the page runs, frameswarm replaces its clock: `performance.now()`, `Date`, the time stamps of `requestAnimationFrame` and `document.timeline`. While a frame is drawn, they all show the time of that frame. Each time the page reads the clock, it advances by one microsecond. Otherwise a loop that waits for time to pass would never end.

The date at the start of the video is the moment the render began, and is the same in every browser. `Math.random()` is a generator with a fixed seed: one sequence while the page loads, and one for every frame.

Before its first real frame, each browser draws one that is thrown away. If a page starts its own clock with the first frame it draws, or places its stars then, that happens at the same time and with the same random numbers in every browser.

## Checking the result

When a browser has nothing left to draw, it takes a frame of the finished video, draws the same frame again, and compares the two in squares of 32x32 pixels. An object that is missing or in the wrong place stands out there even if it is small. How much a square may differ depends on `--qp` and on the contrast in it, because encoders make their mistakes at edges. At the default quality, a plain square counts as wrong when its brightness is off by more than 10 of 255. By default, one frame per browser is compared, spread over the video.

`frameswarm check` looks for pages that break the rules, before you render. It draws a sample of frames in two browsers. In one, each frame comes right after the frame before it, as in a video. In the other they come out of order. If one frame moves something and the others do not put it back, the two differ.

## When a browser dies

If a browser exits, loses its WebGL context or its WebGPU device, or stops answering, its unfinished frames go back into the queue and a new browser starts. What was complete up to the last keyframe is kept. With ffmpeg, the whole part is drawn again. With `--workers 1`, the new browser first draws everything up to there without recording it, because every frame may build on the one before. After five crashes in one render, frameswarm gives up.

An error in your page is not a crash. It would happen again in every browser, so the render ends with the message of the page.

Some graphics cards encode only a few videos at a time. If a browser finds no place, it does not count as dead: the others do its work.

## Without a hardware encoder

Chrome on Linux usually has no hardware encoder. In that case a shader converts the canvas to NV12, the pixel format that video encoders expect, and frameswarm sends the pixels to ffmpeg. Each part has its own ffmpeg process. At the end, ffmpeg joins the parts without encoding them again.

ffmpeg uses NVENC, VideoToolbox, Quick Sync or AMF if they work, and x264 or x265 if not. VAAPI is not supported yet. x264 and x265 add keyframes at cuts.

`--encoder ffmpeg` uses this path on any machine.

## Source files

| File | What it does |
| --- | --- |
| `src/render.js` | Start reading here. Runs the browsers and picks the way to encode. |
| `src/scheduler.js` | Decides which browser draws which frames. |
| `src/swarm.js` | Starts browsers and replaces dead ones. |
| `src/worker.js` | One browser with the page open, and the conversation with it. |
| `src/page/runtime.js` | Runs inside the page: clock, drawing, encoding, comparison. |
| `src/page/textures.js` | Runs inside the page: puts 2D canvases into WebGL textures faster than Chrome. |
| `src/page/audio.js` | Runs in an empty page: turns a sound file into AAC. |
| `src/sink.js`, `src/mp4.js`, `src/h264.js` | Put the encoded frames in order and write the MP4. |
| `src/ffmpeg.js` | The path through ffmpeg. |
| `src/helper.js` | The browser on the side, for the colour test and the sound. |
| `src/check.js`, `src/stills.js`, `src/doctor.js` | The other commands. |
| `src/cli.js`, `src/index.js`, `src/index.d.ts` | The command line, the public functions and their types. |
| `src/chrome.js`, `src/cdp.js`, `src/websocket.js`, `src/server.js`, `src/profile.js` | Find, start and talk to Chrome. |
| `src/fps.js` | Reads frame rates and counts frames. |
