// A toy island with a lighthouse, from sunset to moonlight in five seconds.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const { sin, cos, exp, sqrt, hypot, atan2, PI } = Math;
const clamp = (x) => Math.min(Math.max(x, 0), 1);
const smooth = (from, to, x) => clamp((x - from) / (to - from)) ** 2 * (3 - 2 * clamp((x - from) / (to - from)));
const [NEAR, FAR] = [4, 4000];
const LAMP = new THREE.Vector3(0.9, 9.3, -0.6);

// Colours at four moments. Everything in between is mixed.
const MOMENTS = [0.6, 1.5, 2.3, 3.1];
const MOOD = {
  sky0: ['#ffb224', '#ff8f45', '#c4588f', '#3a5a9c'], // at the horizon
  sky1: ['#f0558a', '#d84c8e', '#6f4aa6', '#26397a'],
  sky2: ['#7a5cc9', '#5f4cb6', '#343a88', '#182250'],
  sky3: ['#33439c', '#263580', '#1a2258', '#10152f'], // at the top of the picture
  shallow: ['#39c3b8', '#2f9fae', '#23688f', '#1f5a86'],
  deep: ['#2c4aa6', '#263b92', '#1b2a6c', '#101a42'],
  foam: ['#ffe9dc', '#f3c9d8', '#9a9bd6', '#8fa9e0'],
  above: ['#b79af0', '#a27fe0', '#5f62c0', '#4a63b8'], // light from the sky
  below: ['#c4607a', '#a04f80', '#3a2f6c', '#1a2450'], // light from the ground
  rim: ['#ff9a6a', '#d5608f', '#4a4aa0', '#3f63c0'],
};

const SKY = `
  uniform vec3 sky0, sky1, sky2, sky3, sun;
  vec3 sky(vec3 d) {
    float side = 1.0 - exp((dot(normalize(d.xz), normalize(sun.xz)) - 1.0) * 5.0);
    float e = max(d.y, 0.0) / length(d.xz) + 0.09 * side;
    vec3 low = mix(sky0, sky1, smoothstep(0.0, 0.17, e));
    return mix(mix(low, sky2, smoothstep(0.1, 0.34, e)), sky3, smoothstep(0.28, 0.62, e));
  }`;
const SCREEN = 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
// For layers that fill the picture: the ray through each pixel, one unit deep.
const RAY = `varying vec3 ray;
  void main() {
    vec2 slope = (position.xy + projectionMatrix[2].xy) / vec2(projectionMatrix[0].x, projectionMatrix[1].y);
    ray = transpose(mat3(viewMatrix)) * vec3(slope, -1.0);
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }`;

// The outline of the island: 1 on the shore, 0 in the middle. The water shader has the same formula.
const shore = (x, z, a = atan2(z, x)) => hypot(x / 6.5, z / 4.5) / (1 + 0.05 * sin(2 * a + 0.6) + 0.04 * sin(3 * a + 2) + 0.02 * sin(5 * a));
function ground(x, z) {
  const at = shore(x, z);
  const inside = clamp((0.82 - at) / 0.1);
  const hill = 1.15 * exp(-((x - 0.9) ** 2) / 8 - (z + 0.6) ** 2 / 5);
  return Math.min(0.4, (1 - at) * 2.2) + sqrt(1 - (1 - inside) ** 2) * 0.34 + hill * smooth(0, 1, inside);
}

// prettier-ignore
const TREES = [ // x, z, size
  [3.2, -1.5, 1.25], [4.3, -0.5, 1], [2.7, 0.7, 0.8], [3.7, 0.9, 1.05], [4.6, 0.8, 0.7], [2.3, -2.2, 0.85], [-0.9, -2.1, 1],
  [-2.2, -2.2, 1.2], [-3.4, -1.6, 0.95], [-4.4, -0.8, 1.15], [-4.6, 0.3, 0.75], [-0.5, 2.1, 0.62], [1.9, 2.1, 0.7],
];
// prettier-ignore
const ROCKS = [[6.9, 1.6, 0.62], [7.7, 0.7, 0.36], [5.6, 3.2, 0.42], [-7.4, -0.6, 0.5], [2.6, 5, 0.34]]; // in the water
// prettier-ignore
const WINDOWS = [[-0.32, 1.0, 3.95], [0.12, 0.86, 5.6], [-0.24, 0.76, 7.4]]; // of the lighthouse: angle, distance from its middle, height
const HOUSE = [-2.3, 0.82, 0.9, 0.38]; // x, y, z, turn

const place = (geometry, x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0) => geometry.rotateX(rx).rotateZ(rz).rotateY(ry).translate(x, y, z);
const box = (w, h, d, r = 0.06) => new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.01, h / 2.01, d / 2.01));
const tube = (r, h, top = r) => new THREE.CylinderGeometry(top, r, h, 24);
const outline = (points) => points.map((point) => new THREE.Vector2(...point));
const lathe = (points) => new THREE.LatheGeometry(outline(points), 56);
const plate = (points, depth, bevel) =>
  new THREE.ExtrudeGeometry(new THREE.Shape(outline(points)), { depth, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4 }).translate(0, 0, -depth / 2);

// One geometry out of many parts. Parts get darker towards the ground, like soft contact shadows.
function build(parts, floor = () => -9) {
  const shapes = parts.map(([geometry, colour]) => {
    const { position, normal } = (geometry.index ? geometry.toNonIndexed() : geometry).attributes;
    const tint = new THREE.Color(colour);
    const colours = [];
    for (let i = 0; i < position.count; i++) {
      const light = 0.6 + 0.4 * smooth(-0.05, 0.7, position.getY(i) - floor(position.getX(i), position.getZ(i)));
      colours.push(tint.r * light, tint.g * light, tint.b * light);
    }
    const shape = new THREE.BufferGeometry().setAttribute('position', position).setAttribute('normal', normal);
    return shape.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  });
  return mergeGeometries(shapes);
}

function terrain() {
  const SIDES = 180;
  const rings = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.68, 0.72, 0.745, 0.77, 0.79, 0.805, 0.814, 0.82, 0.82, 0.86, 0.9, 0.95, 1, 1.12];
  const EDGE = rings.lastIndexOf(0.82); // a second ring at the same place, for a clean line between grass and sand
  const [grass, sand] = [new THREE.Color('#5cc274'), new THREE.Color('#f4d6a0')];
  const [positions, colours, index] = [[], [], []];
  rings.forEach((ring, r) => {
    for (let s = 0; s <= SIDES; s++) {
      const angle = (s / SIDES) * 2 * PI;
      const reach = ring / shore(cos(angle), sin(angle));
      const [x, z] = [cos(angle) * reach, sin(angle) * reach];
      const near = (cx, cz, size) => 1 - 0.5 * exp(-((Math.max(hypot(x - cx, z - cz) - size, 0) / 0.35) ** 2));
      const shade = TREES.reduce((all, [cx, cz, size]) => all * near(cx, cz, size * 0.2), near(LAMP.x, LAMP.z, 1.2) * near(HOUSE[0], HOUSE[2], 0.9));
      const colour = r < EDGE ? grass : sand;
      positions.push(x, ground(x, z), z);
      colours.push(colour.r * shade, colour.g * shade, colour.b * shade);
      if (r && s && r !== EDGE) {
        const [a, b] = [r * (SIDES + 1) + s, (r - 1) * (SIDES + 1) + s];
        index.push(a, a - 1, b, b, a - 1, b - 1);
      }
    }
  });
  const geometry = new THREE.BufferGeometry().setIndex(index);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function buildings() {
  const parts = [];
  const add = (colour, geometry, ...at) => parts.push([place(geometry, ...at), colour]);
  const [WHITE, PINK, INK, STONE] = ['#fff6ec', '#f0558a', '#2a2f55', '#9a9cc4'];

  // Lighthouse
  const radius = (y) => 0.72 + 0.46 * (1 - (y - 1.7) / 6.8) ** 1.5;
  const at = [LAMP.x, 0, LAMP.z];
  add(STONE, lathe([[1.2, 1.4], [1.42, 1.5], [1.46, 1.6], [1.46, 1.95], [1.42, 2.05], [1.32, 2.1], [0.9, 2.1]]), ...at); // prettier-ignore
  for (let band = 0; band < 7; band++) {
    const [low, high] = [2.05 + band * 0.92, 2.97 + band * 0.92];
    const heights = [low, low + 0.03, low + 0.1, low + 0.4, high - 0.4, high - 0.1, high - 0.03, high];
    add(band % 2 ? PINK : WHITE, lathe(heights.map((y, i) => [radius(y) - (i % 7 ? 0 : 0.035), y])), ...at);
  }
  add(INK, lathe([[0.7, 8.2], [0.8, 8.3], [1.2, 8.46], [1.27, 8.52], [1.27, 8.6], [1.2, 8.66], [0.2, 8.66]]), ...at); // prettier-ignore
  for (const y of [8.95, 9.22]) add(WHITE, new THREE.TorusGeometry(1.17, 0.035, 10, 64), LAMP.x, y, LAMP.z, 0, PI / 2);
  for (let i = 0; i < 16; i++) add(WHITE, tube(0.03, 0.6), LAMP.x + 1.17 * cos((i * PI) / 8), 8.93, LAMP.z + 1.17 * sin((i * PI) / 8));
  add(WHITE, lathe([[0.72, 8.6], [0.76, 8.64], [0.76, 8.8], [0.7, 8.85], [0.2, 8.85]]), ...at); // prettier-ignore
  for (let i = 0; i < 8; i++) add(INK, tube(0.035, 1), LAMP.x + 0.66 * cos((i * PI) / 4 + 0.2), 9.3, LAMP.z + 0.66 * sin((i * PI) / 4 + 0.2));
  add(INK, lathe([[0.2, 9.76], [0.85, 9.76], [0.92, 9.8], [0.92, 9.88], [0.84, 9.96], [0.5, 10.3], [0.2, 10.52], [0, 10.58]]), ...at); // prettier-ignore
  add(PINK, new THREE.SphereGeometry(0.15, 24, 16), LAMP.x, 10.68, LAMP.z);
  for (const [angle, reach, y] of WINDOWS) add(INK, box(0.46, 0.74, 0.16, 0.18), LAMP.x + sin(angle) * reach, y, LAMP.z + cos(angle) * reach, angle);
  add('#ff8a4c', box(0.62, 1.1, 0.3, 0.14), LAMP.x - 0.55, 2.62, LAMP.z + 1.0, -0.5);

  // House, built around its own middle
  const house = (colour, geometry, ...local) => add(colour, place(geometry, ...local), ...HOUSE);
  house('#fff1dc', box(2.2, 1.4, 1.6, 0.1), 0, 0.6, 0);
  house('#fff1dc', plate([[-0.72, 0], [0.72, 0], [0, 0.78]], 2.1, 0.03), 0, 1.26, 0, PI / 2); // prettier-ignore
  for (const side of [-1, 1]) house('#ff7d4a', box(2.6, 0.16, 1.36, 0.07), 0, 1.66, side * 0.48, 0, side * 0.8);
  house('#e9dccb', box(0.36, 0.9, 0.36, 0.05), 0.6, 2.05, -0.3);
  house(INK, box(0.46, 0.14, 0.46, 0.05), 0.6, 2.5, -0.3);
  house('#4a9bff', box(0.46, 0.9, 0.14, 0.12), 0, 0.5, 0.79);
  for (const x of [-0.68, 0.68]) {
    house('#ffffff', box(0.6, 0.66, 0.12, 0.08), x, 0.78, 0.8);
    house('#ffffff', box(0.05, 0.5, 0.06, 0.02), x, 0.78, 0.9);
    house('#ffffff', box(0.44, 0.05, 0.06, 0.02), x, 0.8, 0.9);
  }

  // Jetty, stepping stones and rocks
  for (let i = 0; i < 12; i++) {
    const [x, z] = [-4.45 - i * 0.27, 2.4 + i * 0.13];
    add(i % 2 ? '#c98d5e' : '#d99d6b', box(0.25, 0.1, 1, 0.04), x, 0.46, z, PI + 0.45);
    if (i % 4 === 3) for (const side of [-1, 1]) add('#a86d48', tube(0.08, 1.2), x + side * 0.22, 0.25, z + side * 0.47);
  }
  // prettier-ignore
  for (const [x, z] of [[-3.9, 2.1], [-3.35, 1.95], [-2.8, 2.05], [-1.2, 1.75], [-0.7, 1.35], [-0.15, 1.1], [0.2, 0.75]]) {
    add('#e6dccb', lathe([[0, -0.1], [0.24, -0.1], [0.27, 0], [0.24, 0.05], [0, 0.06]]), x, ground(x, z), z);
  }
  const stones = [...ROCKS, [5.1, 1.7, 0.42], [4.5, 2.3, 0.3], [-5.6, 0.9, 0.34], [5.5, -0.9, 0.5], [0.7, 3.6, 0.26], [-1.6, 3.2, 0.2]];
  stones.forEach(([x, z, size], i) => {
    const y = Math.max(ground(x, z), -0.1);
    add(i % 2 ? '#8b8fbd' : STONE, box(size * 1.9, size * 1.5, size * 1.6, size * 0.45), x, y + size * 0.3, z, i * 1.7, 0.25 * sin(i * 3), 0.3 * cos(i * 5));
    add('#8085b4', box(size, size * 0.8, size, size * 0.3), x + size * 1.05, y + size * 0.15, z + size * 0.5, i * 2.3, 0.2, 0.2);
  });
  return build(parts, ground);
}

function pine() {
  const tier = (r, y, h) =>
    lathe([[0, 0.05], [0.8, 0], [0.96, 0.04], [1, 0.12], [0.92, 0.24], [0.42, 0.68], [0.1, 0.95], [0, 1]].map(([a, b]) => [a * r, y + b * h])); // prettier-ignore
  return build(
    [
      [place(tube(0.13, 0.6), 0, 0.2), '#8a5a48'],
      [tier(0.72, 0.35, 0.95), '#238a72'],
      [tier(0.58, 0.85, 0.9), '#2b9a7c'],
      [tier(0.42, 1.33, 0.85), '#38ad88'],
    ],
    () => 0.1,
  );
}

function boat() {
  const main = [[-0.12, 0.75], [-1.45, 0.75], [-1.12, 1.4], [-0.7, 2.2], [-0.12, 3.15]]; // prettier-ignore
  return build([
    [new THREE.SphereGeometry(1, 40, 12, 0, 2 * PI, PI / 2, PI / 2).scale(1.55, 0.62, 0.6).translate(0, 0.42, 0), '#ff7d4a'],
    [place(tube(1, 0.1).scale(1.6, 1, 0.64), 0, 0.45), '#fff1dc'],
    [place(tube(0.05, 3), 0, 1.9), '#8a5a48'],
    [plate(main, 0.04, 0.04), '#fff6ec'],
    [plate([[0.14, 0.75], [1.2, 0.75], [0.14, 2.75]], 0.04, 0.04), '#f0558a'], // prettier-ignore
    [place(tube(0.035, 1), -1.5, 0.95), '#8a5a48'],
  ]);
}

const cloud = (puffs) => {
  const parts = puffs.map(([x, r]) => [new THREE.SphereGeometry(r, 40, 24).scale(1.25, 1, 0.8).translate(x, 0, 0), '#ffffff']);
  const geometry = build(parts);
  const { position } = geometry.attributes;
  for (let i = 0; i < position.count; i++) if (position.getY(i) < 0) position.setY(i, position.getY(i) * 0.25); // flat underneath
  return geometry;
};

export async function create(renderer, { width, height }) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog('#000', 45, 330);
  const [camera, mirrored] = [0, 1].map(() => new THREE.PerspectiveCamera(43.6, width / height, NEAR, FAR));
  // Moves the horizon down without tilting the camera, so that the lighthouse stays upright.
  camera.setViewOffset(width, height, 0, -0.05 * height, width, height);
  mirrored.setViewOffset(width, height, 0, 0.05 * height, width, height);
  camera.layers.enable(1); // layer 1: everything that the water does not mirror

  const time = { value: 0 };
  const mood = Object.fromEntries(Object.keys(MOOD).map((key) => [key, { value: new THREE.Color() }]));
  const palette = Object.fromEntries(Object.entries(MOOD).map(([key, colours]) => [key, colours.map((colour) => new THREE.Color(colour))]));
  const [sun, moon, beam] = [0, 1, 2].map(() => ({ value: new THREE.Vector3() }));
  const [sunlight, moonlight, beamlight] = [0, 1, 2].map(() => ({ value: 0 }));

  // A matt clay with a bright rim. The shadows of three.js use noise, which video codecs do not like: here, 16 even samples.
  const clay = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62 });
  clay.onBeforeCompile = (shader) => {
    shader.uniforms.rim = mood.rim;
    const shadows = THREE.ShaderChunk.shadowmap_pars_fragment.replace(
      /shadow = \(\s*texture\( shadowMap[\s\S]*?\) \* 0\.2;/,
      `shadow = 0.0;
      for (int i = 0; i < 16; i++) shadow += texture(shadowMap, vec3(shadowCoord.xy + vogelDiskSample(i, 16, 0.0) * radius, shadowCoord.z)) / 16.0;`,
    );
    shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', `${shadows}\nuniform vec3 rim;`).replace(
      '#include <opaque_fragment>',
      `float up = inverseTransformDirection(normal, viewMatrix).y;
        outgoingLight += diffuseColor.rgb * rim * pow(max(1.0 - abs(dot(normal, normalize(vViewPosition))), 0.0), 2.5) * (1.0 + 0.6 * up) * smoothstep(1.0, 0.7, up);
        #include <opaque_fragment>`,
    );
  };
  const solid = (geometry, parent = scene) => {
    const mesh = new THREE.Mesh(geometry, clay);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const glowing = (geometry, parent = scene) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ fog: false }));
    parent.add(mesh);
    return mesh;
  };

  solid(terrain());
  solid(buildings());
  const pineShape = pine();
  const trees = TREES.map(([x, z, size], i) => {
    const tree = solid(pineShape);
    tree.position.set(x, ground(x, z) - 0.05, z);
    tree.scale.setScalar(size * 1.05);
    tree.rotation.y = i;
    return tree;
  });
  const puffShape = build([[new THREE.SphereGeometry(0.3, 24, 16), '#fff4ee']]);
  const smoke = Array.from({ length: 4 }, () => solid(puffShape));

  // Windows, in the order in which they light up: tower, house, lantern of the boat
  const ship = new THREE.Group();
  scene.add(ship);
  solid(boat(), ship);
  const lights = WINDOWS.map(([angle, reach, y], i) => {
    const [x, z] = [LAMP.x + sin(angle) * (reach + 0.05), LAMP.z + cos(angle) * (reach + 0.05)];
    return [1.65 + i * 0.25, glowing(place(box(0.3, 0.56, 0.1, 0.14), x, y, z, angle))];
  });
  for (const [i, x] of [-0.68, 0.68].entries()) {
    lights.push([2.4 + i * 0.3, glowing(place(place(box(0.42, 0.48, 0.08, 0.05), x, 0.78, 0.85), ...HOUSE))]);
  }
  lights.push([2.9, glowing(new THREE.SphereGeometry(0.14, 24, 16).translate(-1.5, 1.5, 0), ship)]);
  const lamp = glowing(new THREE.SphereGeometry(0.34, 32, 20).translate(...LAMP));
  const glass = glowing(place(tube(0.62, 0.92), ...LAMP));
  Object.assign(glass.material, { transparent: true, depthWrite: false });

  // Light: one lamp for sun and moon, a turning one in the lighthouse, two small ones
  const star = new THREE.DirectionalLight();
  const ambient = new THREE.HemisphereLight('#fff', '#fff', 1);
  const turning = new THREE.SpotLight('#ffe2a0', 0, 60, 0.62, 1, 0);
  const porch = new THREE.PointLight('#ffa94d', 0, 6);
  const lantern = new THREE.PointLight('#ffa94d', 0, 6);
  porch.position.set(-1.7, 1.75, 3);
  lantern.position.set(-1.3, 1.5, 0.9);
  ship.add(lantern);
  turning.position.copy(LAMP);
  star.castShadow = turning.castShadow = true;
  star.shadow.mapSize.set(2048, 2048);
  Object.assign(star.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 60 });
  Object.assign(star.shadow, { radius: 9, normalBias: 0.04, bias: -0.0005 });
  turning.shadow.mapSize.set(1024, 1024);
  Object.assign(turning.shadow, { radius: 6, normalBias: 0.04 });
  turning.shadow.camera.near = 2;
  scene.add(star, star.target, ambient, turning, turning.target, porch);

  const wing = plate([[0, -0.1], [0.45, -0.02], [1, 0.12], [0.5, 0.17], [0, 0.14]], 0.02, 0.015).rotateX(-PI / 2); // prettier-ignore
  const gullParts = [new THREE.SphereGeometry(0.13, 20, 12).scale(1, 0.9, 2.6), wing, wing.clone().rotateZ(PI)].map((part) => build([[part, '#fff6ec']]));
  const gulls = [0, 1, 2].map(() => {
    const gull = new THREE.Group();
    gullParts.forEach((part) => solid(part, gull));
    scene.add(gull);
    return gull;
  });

  // prettier-ignore
  const clouds = [ // x, distance, height, size, puffs
    [-142, 150, 17, 1, [[-10, 3.4], [-5, 5.6], [1, 7.4], [7, 5], [12, 3]]],
    [-62, 190, 6, 0.8, [[-9, 3.6], [-3, 6], [4, 4.6], [9, 2.8]]],
    [-36, 170, 19, 0.9, [[-9, 3], [-4, 5], [2, 6.4], [8, 4]]],
    [40, 160, 8, 1, [[-8, 4], [-1, 6.8], [6, 5], [12, 3.2]]],
    [6, 210, 5, 1, [[-12, 4], [-5, 7], [3, 5.4], [10, 3.4]]],
  ].map(([x, away, y, size, puffs]) => {
    const mesh = new THREE.Mesh(cloud(puffs), clay);
    mesh.position.set(x, y, -away);
    mesh.scale.setScalar(size);
    scene.add(mesh);
    return [mesh, x];
  });

  // Layers with their own shaders
  const layer = (geometry, order, options) => {
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial(options));
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.layers.set(1);
    scene.add(mesh);
  };
  const reflection = new THREE.WebGLRenderTarget(width / 2, height / 2, { type: THREE.HalfFloatType, samples: 4 });
  const full = new THREE.PlaneGeometry(2, 2);
  layer(full, -2, {
    depthTest: false,
    depthWrite: false,
    uniforms: { ...mood, sun, moon, sunlight, moonlight },
    vertexShader: RAY,
    fragmentShader: `${SKY}
      varying vec3 ray;
      uniform vec3 moon;
      uniform float sunlight, moonlight;
      void main() {
        vec3 d = normalize(ray);
        vec3 toSun = mat3(viewMatrix) * sun, toMoon = mat3(viewMatrix) * moon; // compared in the plane of the picture, so that both stay round
        vec2 here = (mat3(viewMatrix) * ray).xy, onMoon = here + toMoon.xy / toMoon.z;
        float fromSun = length(here + toSun.xy / toSun.z), fromMoon = length(onMoon);
        vec3 colour = sky(d) + sunlight * vec3(0.55, 0.25, 0.06) * exp(-fromSun * 6.0) + moonlight * vec3(0.1, 0.16, 0.32) * exp(-fromMoon * 6.0);
        colour = mix(colour, vec3(1.6, 1.0, 0.36), smoothstep(0.0515, 0.05, fromSun));
        float craters = smoothstep(0.0105, 0.009, distance(onMoon, vec2(0.013, 0.012))) + smoothstep(0.0085, 0.007, distance(onMoon, vec2(-0.015, -0.004)));
        craters += smoothstep(0.0055, 0.004, distance(onMoon, vec2(0.006, -0.02))) + smoothstep(0.0045, 0.003, distance(onMoon, vec2(-0.006, 0.022)));
        vec3 disc = vec3(0.93, 0.93, 1.0) * (1.0 - 0.17 * craters) * (1.0 - 0.18 * smoothstep(-0.01, 0.05, onMoon.x - onMoon.y));
        colour = mix(colour, disc, moonlight * smoothstep(0.0415, 0.04, fromMoon)); // comes out while the sky gets dark
        gl_FragColor = vec4(colour, 1.0);
      }`,
  });

  const rocks = ROCKS.map((rock) => new THREE.Vector3(...rock));
  layer(new THREE.PlaneGeometry(2 * FAR, 2 * FAR).rotateX(-PI / 2), 0, {
    uniforms: { ...mood, sun, moon, sunlight, moonlight, beam, beamlight, time, rocks: { value: rocks }, reflection: { value: reflection.texture } },
    vertexShader: 'varying vec3 world; void main() { world = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: `${SKY}
      varying vec3 world;
      uniform vec3 shallow, deep, foam, moon, beam, rocks[${rocks.length}];
      uniform float sunlight, moonlight, beamlight, time;
      uniform sampler2D reflection;
      // Slope of one long wave. Waves that would be narrower than a few pixels fade out.
      vec2 wave(vec2 k, float speed, float away) {
        float pixels = 28000.0 / (length(k) * away * away);
        return normalize(k) * cos(dot(k, world.xz) + 0.3 * speed * time) * pixels / (pixels + 45.0);
      }
      // The path of light below sun and moon: closed near the horizon, broken into long flakes near the camera.
      float path(vec3 light) {
        vec2 p = world.xz - cameraPosition.xz, d = normalize(light.xz);
        float along = max(dot(p, d), 0.1), across = dot(p, vec2(-d.y, d.x)) / along, v = log(along), u = across * 24.0;
        float wide = across / (0.035 + 1.1 / along), core = exp(-wide * wide);
        float flakes = sin(v * 20.0 + 1.9 * sin(u * 0.9 + v * 3.0 + time * 0.3) - time * 0.7) + 0.55 * sin(v * 33.0 + 2.3 * sin(u * 1.4 - v * 4.0) + 0.6 * time);
        return core * mix(smoothstep(1.0 - 2.1 * core, 1.5 - 2.1 * core, flakes), 0.75, smoothstep(60.0, 260.0, along));
      }
      void main() {
        vec3 toEye = cameraPosition - world;
        float away = length(toEye);
        toEye /= away;
        vec2 slope = 0.034 * wave(vec2(0.35, 1.1), 1.1, away) + 0.03 * wave(vec2(-0.6, 0.9), -0.9, away) + 0.022 * wave(vec2(0.9, 2.1), 1.5, away) + 0.03 * wave(vec2(0.1, 0.34), 0.6, away);
        vec3 normal = normalize(vec3(slope.x, 1.0, slope.y));

        // Distance to the nearest shore
        float a = atan(world.z, world.x);
        float outline = 1.0 + 0.05 * sin(2.0 * a + 0.6) + 0.04 * sin(3.0 * a + 2.0) + 0.02 * sin(5.0 * a);
        float shore = (length(world.xz / vec2(6.5, 4.5)) / outline - 1.0) * 5.0;
        float stone = 99.0;
        for (int i = 0; i < ${rocks.length}; i++) stone = min(stone, distance(world.xz, rocks[i].xy) - rocks[i].z * 1.15);
        float edge = min(shore, stone);

        float mirror = 0.22 + 0.62 * pow(1.0 - clamp(dot(normal, toEye), 0.0, 1.0), 4.0);
        vec3 bounce = reflect(-toEye, normal);
        bounce.y = abs(bounce.y);
        vec2 at = gl_FragCoord.xy / vec2(${width}.0, ${height}.0);
        vec2 there = vec2(at.x, 1.0 - at.y) + slope * vec2(0.2, 0.55);
        vec4 image = 0.4 * texture2D(reflection, there) + 0.3 * texture2D(reflection, there + vec2(0.0, 0.006)) + 0.3 * texture2D(reflection, there - vec2(0.0, 0.006));
        vec3 colour = mix(mix(deep, shallow, exp(-max(shore, 0.0) * 0.42)), mix(sky(bounce), image.rgb / max(image.a, 0.01), image.a), mirror);

        // Light on the water. It ends above the caption.
        float calm = smoothstep(0.17, 0.32, at.y);
        colour += calm * (sunlight * vec3(1.5, 0.72, 0.2) * path(sun) + moonlight * vec3(0.42, 0.55, 0.85) * path(moon));
        vec2 fromLamp = world.xz - vec2(${LAMP.x}, ${LAMP.z});
        float along = max(dot(fromLamp, normalize(beam.xz)), 0.0), wide = dot(fromLamp, normalize(vec2(-beam.z, beam.x))) / (0.5 + 0.16 * along);
        float pool = (0.15 + 0.85 * calm) * smoothstep(2.0, 6.0, along) * exp(-wide * wide - along / 16.0);
        colour += beamlight * pool * vec3(0.4, 0.33, 0.17) * (1.0 + 5.0 * slope.y);

        // Foam: one line on the shore and one that comes and goes
        float lap = 0.55 + 0.16 * sin(time * 1.4 + a * 2.0);
        float line = smoothstep(0.17 + 0.05 * sin(a * 9.0 + time), 0.1, edge) + 0.55 * smoothstep(0.09, 0.03, abs(edge - lap)) * smoothstep(-0.5, 0.2, sin(a * 7.0 + 1.0 + sin(a * 3.0)));
        colour = mix(colour, foam * (1.0 + beamlight * pool * 1.5), min(line, 1.0) * 0.85);
        gl_FragColor = vec4(colour, 1.0);
      }`,
  });

  // Stars: small discs, spread evenly
  const heaven = Array.from({ length: 66 }, (_, i) => {
    const [side, up, size] = [0.6180339887, 0.7548776662, 0.41421356].map((step) => ((i + 1) * step) % 1);
    const [height, angle] = [0.12 + 0.55 * up, 1.25 - 1.75 * side];
    const hidden = Math.abs(angle - 0.82) < 0.06 && height < 0.36; // the moon passes here
    return new THREE.CircleGeometry(hidden ? 0 : 3 + 6 * size ** 4, 20).translate(0, 0, -3000).rotateX(height).rotateY(angle);
  });
  const stars = glowing(mergeGeometries(heaven));
  Object.assign(stars.material, { transparent: true, depthWrite: false });
  stars.material.color.set('#dfe8ff');
  stars.layers.set(1);

  // The beam in the air: how much lit haze each view ray crosses. It writes its own depth, so that the tower can hide it.
  layer(full, 3, {
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { beam, beamlight },
    vertexShader: RAY,
    fragmentShader: `varying vec3 ray;
      uniform vec3 beam;
      uniform float beamlight;
      void main() {
        vec3 from = cameraPosition - vec3(${LAMP.toArray().join(', ')}), d = normalize(ray);
        float turn = dot(d, beam), rest = max(1.0 - turn * turn, 0.004);
        float along = max((dot(beam, from) - turn * dot(d, from)) / rest, 0.0); // where the ray passes the beam
        float depth = max(dot(beam * along - from, d), ${NEAR}.0);
        float size = 0.24 + 0.062 * along;
        float across = distance(from + d * depth, beam * along) / size;
        float haze = exp(-across * across * 1.6) * smoothstep(0.0, 0.9, along) * exp(-along / 12.0) / sqrt(rest) * (0.3 + 0.7 / (1.0 + along * 0.25));
        gl_FragColor = vec4(vec3(1.0, 0.8, 0.45) * min(haze, 1.6) * beamlight, 1.0);
        gl_FragDepth = 0.5 + 0.5 * (${FAR + NEAR}.0 - ${2 * FAR * NEAR}.0 * length(ray) / depth) / ${FAR - NEAR}.0;
      }`,
  });

  // Glow: the brightest parts, blurred at four sizes
  const picture = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: 4 });
  const result = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: false });
  const blurs = [4, 8, 16, 32].map((part) =>
    [0, 1].map(() => new THREE.WebGLRenderTarget(width / part, height / part, { type: THREE.HalfFloatType, depthBuffer: false })),
  );
  const screen = (uniforms, fragmentShader) =>
    new THREE.Mesh(full, new THREE.ShaderMaterial({ uniforms, vertexShader: SCREEN, fragmentShader, depthTest: false, depthWrite: false }));
  const bright = screen(
    { source: { value: picture.texture }, texel: { value: new THREE.Vector2(1 / width, 1 / height) } },
    `varying vec2 at; uniform sampler2D source; uniform vec2 texel;
    vec3 over(vec2 by) { vec3 c = texture2D(source, at + by * texel).rgb; float top = max(c.r, max(c.g, c.b)); return min(c, 4.0) * smoothstep(1.05, 1.7, top); }
    void main() { gl_FragColor = vec4((over(vec2(-1.0)) + over(vec2(1.0)) + over(vec2(1.0, -1.0)) + over(vec2(-1.0, 1.0))) / 4.0, 1.0); }`,
  );
  const blur = screen(
    { source: { value: null }, by: { value: new THREE.Vector2() } },
    `varying vec2 at; uniform sampler2D source; uniform vec2 by;
    vec3 pair(float x) { return texture2D(source, at + by * x).rgb + texture2D(source, at - by * x).rgb; }
    void main() { gl_FragColor = vec4(0.1964826 * texture2D(source, at).rgb + 0.2969069 * pair(1.4117647) + 0.0944704 * pair(3.2941176) + 0.0103814 * pair(5.1764706), 1.0); }`,
  );
  const finish = screen(
    { picture: { value: picture.texture }, ...Object.fromEntries(blurs.map(([, done], i) => [`glow${i}`, { value: done.texture }])) },
    `varying vec2 at; uniform sampler2D picture, glow0, glow1, glow2, glow3;
    void main() {
      vec3 colour = texture2D(picture, at).rgb;
      colour += 0.16 * texture2D(glow0, at).rgb + 0.2 * texture2D(glow1, at).rgb + 0.3 * texture2D(glow2, at).rgb + 0.45 * texture2D(glow3, at).rgb;
      colour *= 1.0 - 0.42 * smoothstep(0.27, 0.07, at.y) * smoothstep(0.95, 0.65, at.x); // behind the caption
      gl_FragColor = vec4(mix(colour, 1.0 - 0.3 * exp(-(colour - 0.7) / 0.3), step(0.7, colour)), 1.0); // soft shoulder
    }`,
  );
  const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const warm = new THREE.Color();
  const draw = (what, target, view = flat) => {
    renderer.setRenderTarget(target);
    renderer.render(what, view);
  };

  function pose(t) {
    time.value = t;
    const next = MOMENTS.findIndex((moment, i) => i > 0 && (moment > t || i === MOMENTS.length - 1));
    const mix = smooth(MOMENTS[next - 1], MOMENTS[next], t);
    for (const key in MOOD) mood[key].value.lerpColors(palette[key][next - 1], palette[key][next], mix);
    scene.fog.color.lerpColors(mood.sky0.value, mood.sky1.value, 0.55);

    // Camera: comes a little closer and moves a few degrees around the island
    const orbit = -0.03 + 0.012 * t;
    const away = 21.45 - 0.07 * t;
    for (const view of [camera, mirrored]) {
      view.position.set(sin(orbit) * away, view === camera ? 3.4 : -3.4, cos(orbit) * away);
      view.rotation.y = orbit + 0.303;
    }

    const [sunk, risen] = [0.04 - 0.028 * t - 0.012 * Math.max(t, 0) ** 2, 0.31 - 0.13 * (1 - clamp((t - 2) / 3.4)) ** 2.5];
    sun.value.set(-sin(0.5), sunk, -cos(0.5));
    moon.value.set(-sin(0.82), risen, -cos(0.82)); // left of the boat and the clouds, in clear sky
    sunlight.value = 1 - smooth(1, 2, t);
    moonlight.value = stars.material.opacity = smooth(2.2, 3.4, t);
    const day = t < 2.1;
    star.position.set(...(day ? [-18, 8.5 - 0.9 * t, -3] : [-15, 13, -14]));
    star.color.set(day ? '#ffab5e' : '#a9c0ff');
    star.intensity = day ? 8 * sunlight.value : 3 * moonlight.value;
    ambient.color.copy(mood.above.value);
    ambient.groundColor.copy(mood.below.value);
    ambient.intensity = 2 + 0.2 * smooth(1.2, 3.2, t);

    // The lamp goes on, then its beam turns once in three seconds
    const on = smooth(1.15, 1.35, t);
    const angle = PI + 0.2 - 2.1 * (t - 4.8);
    beam.value.set(cos(angle), -0.07, sin(angle)).normalize();
    beamlight.value = smooth(1.25, 1.7, t) * (0.55 + 0.45 * smooth(1.5, 2.8, t));
    turning.intensity = 4.2 * beamlight.value;
    turning.target.position.set(LAMP.x + cos(angle), LAMP.y - 0.95, LAMP.z + sin(angle));
    const flash = Math.max(cos(angle - PI / 2 + orbit), 0) ** 24;
    lamp.material.color.set('#6d6a8c').lerp(warm.setRGB(3.2, 2.3, 1.1).multiplyScalar(1 + 2.5 * flash), on);
    glass.material.color.set('#9fc4ff').lerp(warm.setRGB(1.5, 1.0, 0.45), on);
    glass.material.opacity = 0.25 + 0.2 * on;
    for (const [start, pane] of lights) pane.material.color.set('#3a4a86').lerp(warm.setRGB(2.3, 1.25, 0.36), smooth(start, start + 0.18, t));
    porch.intensity = 5 * smooth(2.4, 2.8, t);
    lantern.intensity = 7 * smooth(2.9, 3.1, t);

    trees.forEach((tree, i) => (tree.rotation.z = 0.02 * sin(t * 1.5 + tree.position.x * 0.7 + i)));
    smoke.forEach((puff, i) => {
      const age = (((t * 0.2 + i / smoke.length) % 1) + 1) % 1;
      puff.position.set(-1.85 + 1.5 * age ** 1.4 + 0.1 * sin(i * 2 + t), 3.35 + 2.3 * age, 0.4 - 0.3 * age);
      puff.scale.setScalar((0.5 + 1.1 * age) * smooth(0, 0.15, age) * (1 - smooth(0.6, 1, age)) + 0.001);
    });
    clouds.forEach(([mesh, x], i) => (mesh.position.x = x + (0.5 + 0.12 * i) * t));
    gulls.forEach((gull, i) => {
      gull.position.set(-8.5 + i * 1.5 + 1.1 * t, 7.4 + [0, 0.9, -0.5][i] + 0.25 * sin(t + i) + 0.25 * t, -1 - i * 1.6);
      gull.rotation.set(0.35, -0.55, 0.14 * sin(t + i * 2));
      gull.scale.setScalar(1.25 * (1 - smooth(1.4, 3 + i * 0.2, t)) + 0.001); // they fly away
      const flap = 0.22 + 0.36 * sin(t * 4.2 + i * 1.8);
      gull.children[1].rotation.z = flap;
      gull.children[2].rotation.z = -flap;
    });
    ship.position.set(-21 + 2.5 * (t - 3.5), -0.12 + 0.05 * sin(t * 1.7), -6);
    ship.rotation.set(0.03 * sin(t * 1.3), 0.25, 0.035 * sin(t * 1.7 + 1));
    ship.scale.setScalar(1.25);
  }

  return {
    texture: result.texture,
    render(seconds) {
      pose(seconds);
      const { autoClear, shadowMap } = renderer;
      const [auto, alpha] = [shadowMap.autoUpdate, renderer.getClearAlpha()];
      const colour = renderer.getClearColor(new THREE.Color());
      renderer.autoClear = true;
      renderer.setClearColor('#000', 0);
      shadowMap.autoUpdate = false; // both views share the same shadows
      shadowMap.needsUpdate = true;
      draw(scene, reflection, mirrored);
      draw(scene, picture, camera);
      draw(bright, blurs[0][1]);
      blurs.forEach(([half, done], i) => {
        const { source, by } = blur.material.uniforms;
        source.value = blurs[Math.max(i - 1, 0)][1].texture;
        by.value.set(1 / half.width, 0);
        draw(blur, half);
        source.value = half.texture;
        by.value.set(0, 1 / half.height);
        draw(blur, done);
      });
      draw(finish, result);
      renderer.setRenderTarget(null);
      renderer.setClearColor(colour, alpha);
      renderer.autoClear = autoClear;
      shadowMap.autoUpdate = auto;
    },
  };
}
