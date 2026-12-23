// The film at the top of the README. It is about itself: six browsers draw it, and later the film shows how they did.
//
//   frameswarm examples/film/index.html
//   frameswarm "examples/film/index.html?scene=island" --duration 5      one of the scenes in the middle
//
// It knows itself from three files, which update.js renews: run.json, frames.webp and screens.webp.
import * as THREE from 'three';

const [WIDTH, HEIGHT] = [1920, 1080];
const file = (name) => fetch(new URL(name, import.meta.url));
const picture = async (name) => createImageBitmap(await (await file(name)).blob(), { colorSpaceConversion: 'none' });
// Everything that takes time starts now, at the same time.
const loading = Promise.all([
  file('run.json').then((response) => response.json()),
  picture('frames.webp'),
  picture('screens.webp'),
  ...['500 90px Geist', '600 90px Geist', '700 90px Geist', '500 90px Geist Mono'].map((font) => document.fonts.load(font)),
]);

const { createStage, PAPER } = await import('./stage.js');
const { BODY, Browser, SCREEN } = await import('./browsers.js');
const { director } = await import('./acting.js');
const { Pages } = await import('./page.js');
const { closeness, Screens } = await import('./screens.js');
const { SCENES, timeline } = await import('./timeline.js');
const { Wall, WALL } = await import('./wall.js');
const { Writing } = await import('./writing.js');
const { mix, ramp, settle, slowFastSlow, smooth } = await import('./motion.js');

const renderer = new THREE.WebGLRenderer();
renderer.setSize(WIDTH, HEIGHT);
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);
const stage = createStage(renderer);
const [run, frames, stills] = await loading;
const T = timeline(run);

// Pictures without a colour space get onto the graphics card faster. The shaders that use them convert the colours.
const texture = (image) => Object.assign(new THREE.Texture(image), { flipY: false, generateMipmaps: true, anisotropy: 8, needsUpdate: true });
const places = Array.from({ length: 6 }, (_, i) => (i - 2.5) * 1.95);
const browsers = places.map((_, i) => new Browser(i));
const act = director(T, run, places);
const screens = new Screens(browsers, texture(stills), T);
const pages = new Pages(places);
const wall = new Wall(run, texture(frames));
stage.add(...browsers.map(({ root }) => root), pages.root, wall.root);
const writing = new Writing(WIDTH, HEIGHT, T, run);

// ---------------------------------------------------------------- the scenes in the middle

// Every browser draws only a part of the film, so a scene is built when it is first needed.
const built = {};
function build(name) {
  built[name] ??= import(`./${name}.js`).then(async ({ create }) => {
    const scene = await create(renderer, { width: WIDTH, height: HEIGHT, frames, run });
    // It is also seen small, on a screen.
    Object.assign(scene.texture, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 8 });
    return scene;
  });
  return built[name];
}

// ---------------------------------------------------------------- camera

const camera = new THREE.PerspectiveCamera(28, WIDTH / HEIGHT, 0.1, 120);
const near = SCREEN.height / 2 / Math.tan((camera.fov * Math.PI) / 360); // from here, a screen fills the picture
const facing = (i) => ({ x: places[i], y: BODY.legs + SCREEN.y, distance: near });
const ROW = { x: 0, y: 2.68, distance: 14.1 };
const FAR = { x: 0, y: 3.74, distance: 16.8 }; // the row, and the wall behind it
const CARDS = { x: 0, y: 5.03, distance: 9.8 }; // the pictures on the wall
// From a to b in a straight line. The distance changes by the same factor in the same time, which looks like an even speed.
function between(a, b, x) {
  const distance = a.distance * (b.distance / a.distance) ** x;
  const way = (distance - a.distance) / (b.distance - a.distance);
  return { x: mix(a.x, b.x, way), y: mix(a.y, b.y, way), distance };
}

function viewAt(t) {
  const [into, second, third, out] = T.dives;
  if (t < into[0]) return ROW;
  if (t < into[1]) {
    // A little to the side first, then in.
    const x = slowFastSlow(ramp(t, ...into));
    const [from, to] = [ROW, facing(1)];
    return { x: mix(from.x, to.x, settle(x)), y: mix(from.y, to.y, settle(x)), distance: between(from, to, x).distance };
  }
  for (const [[from, to], i] of [
    [second, 2],
    [third, 3],
  ]) {
    if (t >= to) continue;
    const x = ramp(t, from, to);
    return { ...facing(i), x: mix(places[i - 1], places[i], slowFastSlow(x)), distance: near * Math.exp(1.05 * Math.sin(x * Math.PI) ** 2) };
  }
  if (t < out[1]) return between(facing(3), FAR, slowFastSlow(ramp(t, ...out)));
  return between(FAR, CARDS, smooth(ramp(t, T.closer, T.closer + 0.9)) - smooth(ramp(t, T.word, T.word + 0.8)));
}

// ---------------------------------------------------------------- putting the picture together

const target = new THREE.WebGLRenderTarget(WIDTH, HEIGHT, { type: THREE.HalfFloatType, samples: 4 });
const finish = new THREE.ShaderMaterial({
  uniforms: {
    picture: { value: null },
    writing: { value: writing.texture },
    words: { value: 1 },
    onPaper: { value: 1 },
    paper: { value: new THREE.Color().setStyle(PAPER, THREE.LinearSRGBColorSpace) }, // as it is on the screen
  },
  vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `
    varying vec2 at;
    uniform sampler2D picture, writing;
    uniform vec3 paper;
    uniform float onPaper, words;
    vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
    vec3 shoulder(vec3 c) { return mix(c, 1.0 - 0.2 * exp(-(c - 0.8) / 0.2), step(0.8, c)); } // highlights fade to white
    void main() {
      vec4 over = texture2D(picture, at);
      vec3 colour = toScreen(over.rgb);
      if (onPaper > 0.5) {
        // Darker towards the floor, by the same amount in red, green and blue. Otherwise a video shows bands in slightly different tints.
        vec3 behind = paper - 0.065 * (1.0 - smoothstep(0.0, 0.85, at.y));
        colour = mix(behind, over.a > 0.0 ? toScreen(shoulder(over.rgb / over.a)) : behind, over.a);
      }
      vec4 word = texture2D(writing, at) * words;
      gl_FragColor = vec4(colour * (1.0 - word.a) + word.rgb, 1.0);
    }`,
  depthTest: false,
});
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), finish);
const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
function show(texture, { onPaper = false, words = true } = {}) {
  finish.uniforms.picture.value = texture;
  finish.uniforms.onPaper.value = Number(onPaper);
  finish.uniforms.words.value = Number(words);
  renderer.setRenderTarget(null);
  renderer.render(quad, flat);
}

async function drawFilm(t) {
  const live = SCENES.find(({ live: [from, to] }) => t >= from && t < to);
  const scene = live && (await build(live.name));
  scene?.render(t - live.from);

  const { x, y, distance } = viewAt(t);
  const alone = distance === near; // the scene fills the picture
  if (!alone) {
    const poses = browsers.map((browser, i) => act(t, i));
    browsers.forEach((browser, i) => browser.pose(poses[i]));
    pages.update(t, T.page);
    screens.update(
      t,
      places.map((place) => closeness(distance / near, x - place)),
      scene,
    );
    wall.root.visible = t > T.wall;
    if (wall.root.visible) {
      const fall = ramp(t, T.wall, T.stands);
      const bounce = 0.22 * Math.exp(-(t - T.stands) * 7) * Math.abs(Math.sin((t - T.stands) * 11));
      wall.root.position.set(WALL.x, WALL.y + (fall < 1 ? 8.4 * (1 - fall * fall) : bounce), WALL.z);
      wall.update(t - T.start, t - T.flip, t - T.word, poses);
    }
    camera.position.set(x, y, distance + (distance < 5 ? BODY.depth / 2 + 0.04 : 0));
    camera.lookAt(x, y, 0);
    renderer.setRenderTarget(target);
    renderer.setClearColor('#000000', 0);
    renderer.clear();
    renderer.render(stage, camera);
  }
  writing.update(t, { camera, places, wall });
  show(alone ? scene.texture : target.texture, { onPaper: !alone });
}

const query = new URLSearchParams(location.search);
const only = query.get('scene');
window.duration = only ? 5 : T.duration;
window.seek = async (t) => {
  if (!only) return drawFilm(t);
  const scene = await build(only);
  scene.render(t + Number(query.get('at')));
  show(scene.texture, { words: false });
};
