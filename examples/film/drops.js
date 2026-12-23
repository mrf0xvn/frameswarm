// Six drops of thick liquid that circle, melt into one ball and burst apart again. Everything is one fragment shader:
// it marches a signed distance for the shape and works out light, shadow and reflections from the positions of the drops.
import * as THREE from 'three';

const COLOURS = ['#ffffff', '#f0558a', '#a77bf3', '#4f9cf9', '#2fc6a5', '#ff5a36'];
const COUNT = COLOURS.length;
const TAU = Math.PI * 2;
const SCALE = 2; // rays per pixel in each direction

const { exp, sin, cos, sqrt, PI } = Math;
const mix = (a, b, x) => a + (b - a) * x;
const smooth = (from, to, x) => {
  const at = Math.min(Math.max((x - from) / (to - from), 0), 1);
  return at * at * at * (at * (at * 6 - 15) + 10);
};

// How far a drop has melted into the ball: 0 on the circle, 1 in the ball, a little below 0 when it swings out after the burst.
function melted(i, t) {
  const since = Math.max(t - 3.62 - 0.03 * ((i * 5) % 6), 0);
  const release = exp(-4.2 * since) * (cos(4.6 * since) + 0.9 * sin(4.6 * since));
  return smooth(1.05 + 0.14 * i, 1.95 + 0.14 * i, t) * release;
}

// The turn of the circle: an even speed, and one more half turn while the drops spiral inwards.
const turn = (t) => 0.75 * t + PI * smooth(0.9, 3.4, t);

// One pulse of the ball: it swells, draws itself in and lets go.
const pulse = (t) => 1 + 0.07 * exp(-(((t - 3.05) / 0.17) ** 2)) - 0.08 * exp(-(((t - 3.5) / 0.13) ** 2));

const tilt = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.62, 0, -0.16));

function place(i, t, out) {
  const m = melted(i, t);
  const free = 1 - m;
  const angle = (i / COUNT) * TAU + turn(t) + free * 0.2 * sin(1.7 * t + i * 2.5);
  const radius = mix(1.35 + 0.1 * sin(1.3 * t + i * 1.9), 0.27 + 0.12 * sin(5.5 * t + i * 2.1), m) * pulse(t);
  const lift = mix(0.12 * sin(1.1 * t + i * 2.2), (i % 2 ? 0.2 : -0.2) * (1 + 0.4 * sin(4.7 * t + i * 1.3)), m) * pulse(t);
  return out.set(cos(angle) * radius, lift, -sin(angle) * radius).applyMatrix4(tilt);
}

const vertexShader = 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const fragmentShader = `
varying vec2 at;
uniform vec4 drops[${COUNT}];   // centre and radius
uniform vec4 stretch[${COUNT}]; // axis along the movement, and the scale across it
uniform vec3 colours[${COUNT}];
uniform float melted[${COUNT}]; // 0 = the drop is on its own, 1 = it is part of the ball
uniform float melt;             // the mean of these
uniform float soft;             // width of the necks
uniform mat3 toBall;            // into the frame that turns with the ball

const vec3 KEY = normalize(vec3(-0.62, 0.95, 0.5));
const vec3 EYE = vec3(0.0, 1.75, 7.6);
const float FLOOR = -1.62;

vec3 squeeze(vec3 v, vec4 s) { return v * s.w - s.xyz * dot(v, s.xyz); }

float shape(vec3 p) {
  float sum = 0.0;
  for (int i = 0; i < ${COUNT}; i++) sum += exp((drops[i].w - length(squeeze(p - drops[i].xyz, stretch[i]))) / soft);
  return -soft * log(sum);
}

// A softbox in direction 'to': a rounded rectangle that is brightest in the middle, with a faint glow around it.
float softbox(vec3 ray, vec3 to, vec2 size, float blur) {
  vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), to));
  float ahead = dot(ray, to);
  vec2 q = abs(vec2(dot(ray, side), dot(ray, cross(to, side)))) / max(ahead, 0.001) - size + 0.12;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.12;
  return step(0.0, ahead) * (smoothstep(blur, -blur, d) * (0.6 + 0.4 * smoothstep(0.0, -0.45, d)) + 0.05 * exp(-4.0 * max(d, 0.0)));
}

vec3 room(vec3 ray) {
  vec3 amber = mix(vec3(0.62, 0.21, 0.012), vec3(1.0, 0.52, 0.07), smoothstep(-0.7, 0.8, ray.y));
  return amber + vec3(1.0, 0.97, 0.92) * (34.0 * softbox(ray, KEY, vec2(0.46, 0.58), 0.025)
    + 13.0 * softbox(ray, normalize(vec3(0.95, 0.25, 0.1)), vec2(0.1, 0.8), 0.025) + 2.5 * softbox(ray, normalize(vec3(0.25, 0.9, -0.7)), vec2(0.9, 0.3), 0.3));
}

vec3 backdrop(vec3 ray) {
  vec2 off = (at - vec2(0.64, 0.6)) * vec2(1.25, 1.0); // the wall is lightest behind the drops
  float glow = exp(-3.0 * dot(off, off));
  vec3 colour = mix(vec3(0.93, 0.32, 0.006), vec3(1.0, 0.53, 0.055), glow);
  if (ray.y > -0.02) return colour;
  vec3 p = EYE + ray * (FLOOR - EYE.y) / ray.y;
  float sum = 1e-30, reach = 0.0, near = 0.0; // far away every part is too small for a float
  vec3 bounce = vec3(0.0);
  for (int i = 0; i < ${COUNT}; i++) {
    vec3 v = drops[i].xyz - p;
    float along = max(dot(v, KEY), 0.0);
    float part = exp((drops[i].w - length(squeeze(v - KEY * along, stretch[i]))) / soft);
    sum += part;
    reach += part * along;
    float size = drops[i].w * drops[i].w;
    float facing = size * v.y / pow(dot(v, v), 1.5);
    near += facing;
    bounce += colours[i] * facing;
  }
  float blur = 0.1 + 0.17 * reach / sum;
  float shadow = smoothstep(blur, -blur, -soft * log(sum));
  colour *= mix(vec3(1.0), vec3(0.76, 0.42, 0.14), shadow * 0.75);
  colour *= exp(-near * vec3(0.12, 0.38, 0.6));
  return colour + bounce * vec3(0.10, 0.05, 0.03);
}

// Turns the paint around an axis, most of all close to it, as a stick would.
vec3 stirred(vec3 p, vec3 axis, float angle) {
  angle *= exp(3.2 * (dot(normalize(p), axis) - 1.0));
  return p * cos(angle) + cross(axis, p) * sin(angle) + axis * dot(axis, p) * (1.0 - cos(angle));
}

// The ribbon of paint at a point of the ball. Ribbon 1 has the colour of drop 1, and so on, over and over.
float ribbon(vec3 p) {
  vec3 q = toBall * p;
  q = stirred(q, normalize(vec3(0.78, 0.54, 0.32)), 3.6);
  q = stirred(q, normalize(vec3(0.03, 0.42, 0.91)), -3.2);
  q += 0.3 * sin(q.yzx * 2.3 + vec3(0.0, 1.7, 3.9));
  return 2.5 * q.y + 0.9 * q.x + 4.6;
}

vec3 liquid(vec3 p, vec3 ray) {
  vec3 normal = vec3(0.0);
  float parts[${COUNT}];
  float sum = 0.0, stir = 0.0;
  for (int i = 0; i < ${COUNT}; i++) {
    vec3 q = squeeze(p - drops[i].xyz, stretch[i]);
    float size = length(q);
    parts[i] = exp((drops[i].w - size) / soft);
    sum += parts[i];
    stir += parts[i] * melted[i];
    normal += parts[i] * squeeze(q / size, stretch[i]);
  }
  normal = normalize(normal);
  vec3 mirror = reflect(ray, normal);

  // Other drops hide light from this point and show up in its reflection. Spheres are close enough for both.
  float open = 1.0, lit = 1.0, seen = 0.0;
  vec3 spill = vec3(0.0), image = vec3(0.0);
  for (int i = 0; i < ${COUNT}; i++) {
    float other = (1.0 - melt) * pow(1.0 - parts[i] / sum, 4.0);
    vec3 v = drops[i].xyz - p;
    float size = drops[i].w, far = length(v);
    float cover = other * size * size / (far * far) * max(0.3 + 0.7 * dot(normal, v) / far, 0.0);
    open *= 1.0 - 0.7 * cover;
    spill += cover * colours[i];
    float along = dot(v, KEY);
    lit *= 1.0 - other * step(0.0, along) * smoothstep(0.25, -0.25, length(v - KEY * along) - size);
    along = dot(v, mirror);
    float miss = length(v - mirror * along) / size;
    float hit = 0.8 * other * step(0.0, along) * smoothstep(1.0, 0.7, miss);
    vec3 facing = (mirror * (along - size * sqrt(max(1.0 - miss * miss, 0.0))) - v) / size;
    image = mix(image, colours[i] * (0.8 + 0.6 * max(dot(facing, KEY), 0.0)) + 0.12, hit);
    seen = max(seen, hit);
  }

  // Outside the ball, a point has the colour of its drop. Inside, the ribbon of a drop grows while the drop melts in.
  vec3 colour = vec3(0.0);
  float band = ribbon(p), total = 0.0;
  stir = smoothstep(0.6, 1.0, stir / sum);
  for (int i = 0; i < ${COUNT}; i++) {
    float away = abs(fract((band - float(i)) / ${COUNT}.0 + 0.5) - 0.5) * ${COUNT}.0;
    float part = pow(max(parts[i] / sum, 1e-9), 1.0 - stir) * exp(-11.0 * stir * (away + 3.0 - 3.0 * melted[i]));
    total += part;
    colour += part * colours[i];
  }
  colour /= total;

  // Light that shines through: the thinner the liquid towards the softbox, the more.
  float thin = exp(-5.0 * max(-shape(p - normal * 0.1 + KEY * 0.3), 0.0));
  vec3 light = vec3(0.98, 0.96, 0.93) * lit * smoothstep(-0.4, 1.1, dot(normal, KEY));
  light += vec3(0.24, 0.21, 0.19) * (0.6 + 0.4 * normal.y);
  light += vec3(0.62, 0.35, 0.12) * max(0.2 - 0.8 * normal.y, 0.0);
  vec3 result = colour * light * open + colour * spill * 0.35;
  result += colour * sqrt(colour) * thin * 0.3 * lit;

  float grazing = 1.0 - max(-dot(ray, normal), 0.0);
  result += colour * vec3(0.5, 0.36, 0.22) * pow(grazing, 2.5) * open;
  float edge = pow(grazing, 5.0);
  result += mix(room(mirror), image, seen) * mix(0.045, 0.55, edge) * mix(open, 1.0, 0.5);
  // A soft shoulder, so that the softboxes end in white without a hard step.
  return mix(result, 1.0 - 0.3 * exp((0.7 - result) / 0.3), step(0.7, result));
}

void main() {
  // The lens is shifted: the ball stands at 64 % of the width and 40 % of the height, clear of the caption at the lower left.
  vec2 lens = (at - vec2(0.64, 0.595)) * vec2(${(16 / 9).toFixed(5)}, 1.0) * 0.51;
  vec3 forward = normalize(-EYE), right = vec3(1.0, 0.0, 0.0);
  vec3 ray = normalize(forward + lens.x * right + lens.y * cross(right, forward));
  gl_FragColor = vec4(backdrop(ray), 1.0);

  float middle = -dot(EYE, ray), inside = 5.3 - dot(EYE, EYE) + middle * middle;
  if (inside < 0.0) return;
  float t = middle - sqrt(inside), end = middle + sqrt(inside), best = 1000.0, closest = t;
  for (int i = 0; i < 56; i++) {
    float d = shape(EYE + ray * t);
    if (d < best) { best = d; closest = t; }
    if (d < 0.0006 || t > end) break;
    t += d * 0.9;
  }
  float cover = smoothstep(0.0055, 0.0006, best); // a ray that only just misses counts in part, which smooths the outline
  if (cover > 0.0) gl_FragColor.rgb = mix(gl_FragColor.rgb, liquid(EYE + ray * closest, ray), cover);
}`;

// Four bilinear samples that cover 4 x 4 rays, and noise of half a step of 8 bits against bands in the backdrop.
const shrinkShader = `
varying vec2 at;
uniform sampler2D rays;
uniform vec2 texel;
void main() {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 4; i++) sum += texture2D(rays, at + texel * (vec2(i & 1, i >> 1) * 1.5 - 0.75)).rgb;
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  gl_FragColor = vec4(max(sum / 4.0 + noise / 255.0 * 2.0 * sqrt(sum / 4.0), 0.0), 1.0);
}`;

export async function create(renderer, { width, height }) {
  const options = { type: THREE.HalfFloatType, depthBuffer: false };
  const rays = new THREE.WebGLRenderTarget(width * SCALE, height * SCALE, options);
  const picture = new THREE.WebGLRenderTarget(width, height, options);
  const uniforms = {
    drops: { value: COLOURS.map(() => new THREE.Vector4()) },
    stretch: { value: COLOURS.map(() => new THREE.Vector4()) },
    colours: { value: COLOURS.map((colour) => new THREE.Color(colour).multiplyScalar(0.92)) },
    melted: { value: COLOURS.map(() => 0) },
    melt: { value: 0 },
    soft: { value: 0 },
    toBall: { value: new THREE.Matrix3() },
  };
  const shrink = { rays: { value: rays.texture }, texel: { value: new THREE.Vector2(1 / rays.width, 1 / rays.height) } };
  const plane = new THREE.PlaneGeometry(2, 2);
  const pass = (settings) => new THREE.Mesh(plane, new THREE.ShaderMaterial({ vertexShader, depthTest: false, ...settings }));
  const march = pass({ uniforms, fragmentShader });
  const reduce = pass({ uniforms: shrink, fragmentShader: shrinkShader });
  const camera = new THREE.Camera();
  const [here, before, after, spin] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Matrix4()];

  function render(seconds) {
    let melt = 0;
    for (let i = 0; i < COUNT; i++) {
      const m = melted(i, seconds);
      uniforms.melted.value[i] = Math.max(m, 0);
      melt += uniforms.melted.value[i] / COUNT;
      const speed = place(i, seconds + 0.02, after)
        .sub(place(i, seconds - 0.02, before))
        .divideScalar(0.04);
      const longer = 1 + (0.32 * (1 - uniforms.melted.value[i]) * speed.length()) / (speed.length() + 2.5);
      const across = sqrt(longer); // thinner across, so that the volume stays the same
      place(i, seconds, here);
      uniforms.drops.value[i].set(here.x, here.y, here.z, mix(0.47, 0.51, m) * mix(1, pulse(seconds), m));
      uniforms.stretch.value[i].copy(speed.setLength(sqrt(across - 1 / longer)));
      uniforms.stretch.value[i].w = across;
    }
    uniforms.melt.value = melt;
    uniforms.soft.value = mix(0.09, 0.24, melt * melt);
    uniforms.toBall.value.setFromMatrix4(spin.makeRotationY(turn(seconds)).premultiply(tilt).invert());

    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(rays);
    renderer.render(march, camera);
    renderer.setRenderTarget(picture);
    renderer.render(reduce, camera);
    renderer.setRenderTarget(target);
  }

  return { texture: picture.texture, render };
}
