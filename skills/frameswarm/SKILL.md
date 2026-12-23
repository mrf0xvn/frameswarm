---
name: frameswarm
description: Renders a web page that draws on a canvas (three.js, WebGL, WebGPU, 2D canvas, PixiJS, Babylon.js, p5.js, GSAP or Lottie on canvas, Matter.js) to an MP4 file with the frameswarm command. Use when the user wants a video, short, clip or MP4 from a three.js scene, shader or canvas animation, wants to export or record a canvas, or has a slow script that takes one screenshot per frame. Covers how to write the page so that every frame is right, how to check it, and how to render it with sound. Not for pages made of HTML and CSS elements.
license: MIT (this skill). The frameswarm program is AGPL-3.0. Pages and videos stay yours.
compatibility: Needs Node 20.11 or newer, and Chrome, Edge or Chromium. On Linux also ffmpeg.
---

# Make an MP4 from a canvas page

You write a page with a function `window.seek(seconds, frame)` that draws one frame. frameswarm opens the page in several headless browsers. Each draws a different part of the video, so frames are drawn **out of order and in different browsers**. Most mistakes come from forgetting this.

## When not to use it

- The picture is made of HTML, CSS or SVG elements: use HyperFrames, Remotion or seek2mp4. frameswarm records one canvas and nothing on top of it.
- The project already uses Remotion or HyperFrames: use its own render command.
- The video needs a transparent background: transparent parts come out black.
- Cutting or converting existing video files: use ffmpeg.

## Start from this page

Save it as `scene.html`, then change `update` and `caption`. It is complete: a three.js scene with text on top.

```html
<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Baloo+2:wght@700">
<canvas id="film"></canvas>
<script type="importmap">
  { "imports": { "three": "https://cdn.jsdelivr.net/npm/three@0.188.0/build/three.module.js",
                 "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.188.0/examples/jsm/" } }
</script>
<script type="module">
  import * as THREE from 'three';
  window.duration = 6; // seconds

  // The size comes from --size, 1920x1080 by default.
  const width = innerWidth, height = innerHeight;
  const canvas = document.querySelector('#film'); // this canvas is the video
  canvas.width = width;
  canvas.height = height;
  const film = canvas.getContext('2d');
  // The canvas of three.js stays out of the document. It is copied into the film.
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(width, height);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#141b33');
  const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 100);
  const distance = 7 * Math.max(1, 0.95 * height / width); // farther away in a vertical video
  const sun = new THREE.DirectionalLight('#ffe2c4', 3);
  sun.position.set(4, 6, 5);
  scene.add(sun, new THREE.HemisphereLight('#9db8ff', '#5a3a4a', 2));
  const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(1, 0.32, 200, 32), new THREE.MeshStandardMaterial({ color: '#ffb224', roughness: 0.4 }));
  scene.add(knot);

  // Everything that has to load. No frame is drawn before. Add loader.loadAsync('robot.glb').then(...) here.
  window.ready = Promise.all([document.fonts.load('700 80px "Baloo 2"')]);

  const ease = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  function update(t) { // set everything that moves, from t alone
    knot.rotation.set(0.4 * t, 0.7 * t, 0);
    knot.scale.setScalar(ease(t / 0.8));
    camera.position.set(Math.sin(0.3 * t) * distance, 1.5, Math.cos(0.3 * t) * distance);
    camera.lookAt(0, 0, 0);
  }
  function caption(t) {
    film.save(); // so that no style is left over for the next frame
    film.globalAlpha = ease((t - 1) / 0.4);
    film.font = `700 ${Math.round(Math.min(width, height) * 0.08)}px "Baloo 2"`;
    film.textAlign = 'center';
    film.fillStyle = '#fff';
    film.fillText('Hello from three.js', width / 2, height * 0.88);
    film.restore();
  }
  window.seek = (t) => {
    update(t);
    renderer.render(scene, camera);
    film.drawImage(renderer.domElement, 0, 0); // right after render(), in the same call
    caption(t);
  };
  // Preview in a normal browser. frameswarm does not need it.
  if (!window.__frameswarm) (function play(now = 0) { window.seek((now / 1000) % window.duration); requestAnimationFrame(play); })();
</script>
```

Without three.js, draw on `film` directly. Files next to the page are served too: scripts, models, pictures, `fetch('data.json')`.

## Rules

1. **Compute everything from `t`.** `x = 3 * t`, never `x += 0.05`. No `clock.getDelta()`, no `mixer.update(delta)`: use `mixer.setTime(t)`. For GSAP, a paused timeline and `timeline.time(t)`.
2. **Set everything in every call.** With several scenes, write `launch.visible = t < 3; space.visible = t >= 3;` at the start of `seek`, and put back whatever a scene hides, moves or recolours.
3. **In three.js, set `frustumCulled = false`** on every `InstancedMesh`, `Points` or mesh whose vertices or instances move. three.js measures them once, at the first frame, and leaves the whole object out as soon as that old place is outside the picture.
4. **One canvas, one size, even numbers.** Captions are drawn on the canvas, not as HTML. The size never changes.
5. **When `seek` returns, the frame is complete.** Return a promise if something takes a while.
6. **Random numbers:** `Math.random()` while the page loads is the same in every browser, so place things there. Inside `seek` it changes with every frame, which is good only for film grain. Never use `crypto`.
7. **No `setTimeout`, `setInterval`, CSS animation or playing `<video>`.** They do not follow the time of the video.
8. **Physics:** simulate the whole film while the page loads, store the positions for every frame, and look them up in `seek`. Trails and feedback effects need the frame before: leave out `seek`, write a `requestAnimationFrame` loop, and render with `--loop --workers 1 --duration 10`.

## Check, look, render

If `frameswarm --version` does not work, write `npx -y frameswarm@0.1.0` in place of `frameswarm`.

```sh
frameswarm check scene.html --timeout 20
frameswarm stills scene.html --at 0,1.5,3,5.9 -o shots
frameswarm scene.html -o video.mp4
```

1. `check` finds frames that depend on other frames and names the time and the place. Exit code 1 means there are some: fix the page first.
2. Open the pictures in `shots` and look at them. Is anything black, cut off, or in the wrong font? Take a still from every scene.
3. Render. Exit code 0 means that the file is complete and the frames compared with the page (one per browser) match.

Give `--size 1080x1920` (vertical video) and `--fps 60` to all three commands. `--audio music.wav` adds sound, which always comes from a file; it is cut to the length of the video. `--from 10 --duration 5` renders one section. `--json` prints a result you can parse.

## If it fails

- **"The page was not ready"**: the message says what is missing, usually a file that did not load. In a module, write `window.seek = …`; a plain `function seek` is not found.
- **Black video**: `renderer.render()` is not called inside `seek`, or the wrong canvas was taken: `--canvas "#film"`.
- **Slow, or Chrome does not start**: run `frameswarm doctor`. Without a graphics card, add `--angle swiftshader`.
