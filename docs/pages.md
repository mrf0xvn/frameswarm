[Documentation](README.md)

# Writing a page

frameswarm asks your page to draw one frame at a time and turns the frames into a video. This guide covers what the page has to define, what it can rely on, and how to set up the usual libraries.

- [What the page defines](#what-the-page-defines)
- [Three rules](#three-rules)
- [Time and random numbers](#time-and-random-numbers)
- [Pages with an animation loop](#pages-with-an-animation-loop)
- [Loading fonts, pictures and models](#loading-fonts-pictures-and-models)
- [Size](#size)
- [Recipes](#recipes)
- [Speed](#speed)

## What the page defines

```html
<!doctype html>
<canvas width="1920" height="1080"></canvas>
<script>
  const context = document.querySelector('canvas').getContext('2d');

  window.duration = 5;
  window.seek = (seconds, frame) => {
    context.fillStyle = '#0b1020';
    context.fillRect(0, 0, 1920, 1080);
    context.fillStyle = '#ffb224';
    context.fillRect(300 * seconds, 440, 200, 200);
  };
</script>
```

| Name | Needed | What it is |
| --- | --- | --- |
| `window.seek(seconds, frame)` | yes, or [`--loop`](#pages-with-an-animation-loop) | Draws the frame at that time. It may return a promise. `window.frame` works too, and `--seek "film.drawAt"` takes any other name. |
| `window.duration` | yes, or `--duration` | Length of the video in seconds. |
| `window.ready` | no | A promise, or a value that becomes true, once everything has loaded. |
| `window.canvas` | no | The canvas, if it is not in the document. Without it, frameswarm takes the largest canvas in the document. `--canvas "#stage"` chooses one with a selector. |

A video has `duration × fps` frames, rounded up. Frame 0 is at second 0.

To watch the page in your own browser while you write it, add a loop that calls `seek`. `window.__frameswarm` is only there when frameswarm has opened the page, and frameswarm does not need the loop:

```js
if (!window.__frameswarm) {
  requestAnimationFrame(async function play(now) {
    await window.ready;
    const seconds = (now / 1000) % window.duration;
    await window.seek(seconds, Math.floor(seconds * 30));
    requestAnimationFrame(play);
  });
}
```

## Three rules

Several browsers draw different parts of the video at the same time, so the page has to follow three rules. (With `--workers 1 --verify 0`, the first one does not apply.)

1. **The same time always looks the same.** Nothing may be left over from another frame. If `seek(3)` turns a wheel, `seek(8)` has to turn it back.
2. **Everything is on one canvas.** HTML on top of the canvas is not in the video. If you draw captions on a second canvas, [copy both into one](#a-caption-over-a-threejs-scene).
3. **When `seek` returns, the frame is complete.** If something takes a while, return a promise.

The first rule is easy to break by accident. This command finds the frames that do:

```sh
frameswarm check scene.html
```

It draws 100 frames in two browsers. In the first, each comes right after the frame before it, as in a video. In the second, they come out of order. Then it lists the frames that differ, with the time and the place in the picture. `--frames 500` checks more frames. The comparison uses a quarter of the width and height, so a small difference can go unnoticed.

Each browser first calls `seek(0)` for a frame that is thrown away, as if the page were opened at the beginning. So `seek` is called more often than the video has frames, and whatever a library remembers from the first frame it draws is the same in every browser.

## Time and random numbers

The page does not see the clock of the machine. While a frame is drawn, all of these return the time of that frame:

- `performance.now()`
- `Date.now()` and `new Date()`
- the time that `requestAnimationFrame` hands to its callback
- `document.timeline.currentTime`

While the page loads, they stand at the start of the video. The date starts with the moment you gave the command, and is the same in every browser. So a page that reads `performance.now()` or uses `THREE.Timer`, instead of the arguments of `seek`, is still drawn correctly, with any number of browsers.

`Math.random()` is seeded. Every browser gets the same numbers while the page loads, and each frame has its own sequence. You can use it to place stars while the page loads, and for film grain that changes in every frame.

These do not follow the video:

- **Timers.** `setTimeout` and `setInterval` run normally, because pages use them to wait. Do not animate with them.
- **Playing media and CSS animations.** A `<video>` that plays, an `AudioContext` and CSS transitions keep their own time. [Video clips](#video-clips) shows how to draw a clip frame by frame.
- **Web workers.** They have their own clock and random numbers.
- **`crypto.getRandomValues()`** and `crypto.randomUUID()`. Use `Math.random()` instead.

## Pages with an animation loop

If your page has no `seek` function and animates itself, you can often render it unchanged:

```sh
frameswarm demo.html --loop --duration 10
```

frameswarm then runs one turn of the page's `requestAnimationFrame` loop for every frame. This includes `renderer.setAnimationLoop` in three.js. The clock is one frame ahead in this mode: as in a browser, the first animation frame comes a little after the page has loaded. Its first turn is not in the video.

Whether several browsers can share the work depends on the loop:

| The loop | Add |
| --- | --- |
| uses the time: `mesh.rotation.y = performance.now() / 1000` | nothing |
| counts frames or simulates: `mesh.rotation.y += 0.01`, physics | `--workers 1` |

With `--workers 1`, one browser draws everything in order, so every frame can build on the one before. If that browser crashes, another one starts again from the first frame. If you are not sure which kind of loop you have, run `frameswarm check demo.html --loop --duration 10`.

## Loading fonts, pictures and models

Set `window.ready` to a promise. frameswarm waits for it before it draws, for up to two minutes (`--timeout`):

```js
window.ready = Promise.all([
  document.fonts.load('700 80px Inter'),
  new GLTFLoader().loadAsync('robot.glb').then((model) => scene.add(model.scene)),
]);
```

`document.fonts.load()` only knows fonts that are declared with `@font-face` or in a stylesheet.

A script of type `module` may also use `await` at the top level and define `window.seek` last. frameswarm waits until the function exists.

Local files are served over HTTP from the current folder, or from the folder of the page if that is somewhere else, so `fetch('data.json')` works. If the page needs files from further up, pass `--root`.

You can also pass the address of a development server: `frameswarm http://localhost:5173`. Such a page starts with empty cookies and an empty `localStorage` every time.

## Size

The video has the size of the canvas, in pixels. Width and height have to be even, and the canvas has to stay the same one, in the same size, for the whole video.

`--size 1080x1920` sets the size of the browser window, which the page sees as `innerWidth` and `innerHeight`. The default is 1920x1080. One pixel in the page is one pixel in the video: `devicePixelRatio` is 1.

If your canvas is larger than 1920x1080, pass its size as `--size` too. The render then starts one to two seconds sooner.

## Recipes

The linked pages are complete. The ones for p5.js and physics need `--loop --workers 1 --duration 10`, the others need no options.

### three.js

Render inside `seek`, and give the canvas its size with `setSize`. See [three.html](../examples/three.html).

```js
window.seek = (seconds) => {
  knot.rotation.y = seconds;
  mixer.setTime(seconds); // for animated models: setTime(), not update()
  renderer.render(scene, camera);
};
```

If the instances of an `InstancedMesh`, the points of a `Points` object or the vertices of a mesh move, set `frustumCulled = false` on it. three.js measures such an object once, at the first frame, and leaves it out when that old place is no longer in the picture. It does the same in an ordinary browser.

### A caption over a three.js scene

Put a 2D canvas into the document and leave the canvas of three.js out of it. Copy the scene first, then write on top:

```js
const film = document.querySelector('canvas').getContext('2d');
window.ready = document.fonts.load('80px Pacifico');

window.seek = (seconds) => {
  renderer.render(scene, camera);
  film.drawImage(renderer.domElement, 0, 0); // right after render(), in the same call
  film.font = '80px Pacifico';
  film.fillStyle = '#fff';
  film.fillText('Hello', 100, 980);
};
```

### WebGPU

Submit the commands inside `seek`. You do not have to wait for the GPU. See [webgpu.html](../examples/webgpu.html).

### PixiJS

Start the application with `autoStart: false` and call `app.render()` in `seek`. See [pixi.html](../examples/pixi.html).

### Babylon.js

Babylon.js compiles shaders in the background and does not draw objects whose shaders are not ready. Wait for them with `window.ready = scene.whenReadyAsync()`. See [babylon.html](../examples/babylon.html).

### GSAP

Let a paused timeline animate plain objects, and draw them. See [gsap.html](../examples/gsap.html).

```js
window.duration = timeline.duration();
window.seek = (seconds) => {
  timeline.time(seconds);
  draw();
};
```

### Lottie

Use the canvas renderer, and `goToAndStop` in `seek`. See [lottie.html](../examples/lottie.html).

### p5.js

An unchanged sketch needs `--loop --workers 1`, because p5.js does not draw when time goes backwards. See [p5.html](../examples/p5.html).

If the sketch uses `millis()` and not `frameCount`, three more lines in `setup` let all browsers work on it:

```js
function setup() {
  createCanvas(1920, 1080);
  noLoop();
  window.duration = 10;
  window.seek = () => redraw();
}
```

p5.js looks for a translation file and does not find it. You can ignore the two errors about `en-US`.

### Video clips

A `<video>` element sometimes shows the frame before the one you asked for, even after its `seeked` event. [Mediabunny](https://mediabunny.dev) decodes exactly the right one:

```js
import { ALL_FORMATS, CanvasSink, Input, UrlSource } from 'https://cdn.jsdelivr.net/npm/mediabunny@1/+esm';

const input = new Input({ source: new UrlSource('clip.mp4'), formats: ALL_FORMATS });
const clip = new CanvasSink(await input.getPrimaryVideoTrack());

window.seek = async (seconds, frame) => {
  const { canvas } = await clip.getCanvas((frame + 0.5) / 30); // for a clip with 30 frames per second
  context.drawImage(canvas, 0, 0);
};
```

For every frame, the browser has to decode everything from the last keyframe on. A copy of the clip in which every frame is a keyframe was drawn about four times as fast:

```sh
ffmpeg -i clip.mp4 -c:v libx264 -crf 16 -g 1 -an clip-keyframes.mp4
```

### Physics

A simulation needs `--loop --workers 1`. Advance it by the time that has passed, in fixed steps. See [physics.html](../examples/physics.html), which gives the same video, bit for bit, every time.

## Speed

- **The first render of a page is slower.** The browsers keep the shaders they compile, so the second one starts faster.
- **Do not read frames back.** `readPixels`, `getImageData` and `toBlob` in `seek` make the page wait for the GPU. If your function returns `canvas.toDataURL()` because it was written for a screenshot loop, you can leave it: frameswarm skips the work.
- **Try other numbers of browsers.** If a page draws a frame in less than a millisecond, `--workers 2` is fastest, because then the encoder is the limit. If its JavaScript is slow, more browsers help, as long as there are processor cores for them. A clip of 10 seconds in which every frame took 125 ms was done in 38 seconds with one browser and in 10 seconds with `--workers 6`, although only five of them had work.
- **Short clips with slow frames.** A clip of 10 seconds gets two browsers by default, so set `--workers` yourself. A browser draws at least one keyframe interval, which is two seconds long. That clip therefore keeps no more than five browsers busy. `--gop 15` makes the intervals shorter.
- **2D canvases as textures** are slow in Chrome, but not in frameswarm. You do not have to do anything. [Benchmarks](benchmarks.md#what-limits-the-speed) has the numbers.
