// The six browsers: a window with a face on its screen, noodle arms and legs, white gloves.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { INK } from './stage.js';

export const COLOURS = ['#ffb224', '#f0558a', '#a77bf3', '#4f9cf9', '#2fc6a5', '#ff7a45'];
export const BODY = { width: 1.52, height: 1.2, depth: 0.5, legs: 0.36 };
export const SCREEN = { width: 1.28, height: 0.72, y: 0.47 }; // 16:9, its middle above the lower edge of the window
const FRONT = BODY.depth / 2;

export const roundedRect = (width, height, radius) => {
  const [x, y] = [width / 2 - radius, height / 2 - radius];
  const shape = new THREE.Shape();
  shape.absarc(-x, -y, radius, Math.PI, Math.PI * 1.5);
  shape.absarc(x, -y, radius, Math.PI * 1.5, Math.PI * 2);
  shape.absarc(x, y, radius, 0, Math.PI / 2);
  shape.absarc(-x, y, radius, Math.PI / 2, Math.PI);
  return shape.closePath();
};

// A flat picture with round corners.
export function pictureGeometry(width, height, radius) {
  const geometry = new THREE.ShapeGeometry(roundedRect(width, height, radius), 12);
  const { position, uv } = geometry.attributes;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, position.getX(i) / width + 0.5, position.getY(i) / height + 0.5);
  return geometry;
}

// Parts in several colours become one object, because every object is drawn once more for each lamp's shadow.
const merge = (parts) =>
  mergeGeometries(
    parts.map(([geometry, colour, x = 0, y = 0, z = 0]) => {
      const part = (geometry.index ? geometry.toNonIndexed() : geometry.clone()).translate(x, y, z);
      const { r, g, b } = new THREE.Color(colour);
      part.setAttribute(
        'color',
        new THREE.BufferAttribute(
          new Float32Array(part.attributes.position.count * 3).map((_, i) => [r, g, b][i % 3]),
          3,
        ),
      );
      return part;
    }),
  );

const windowGeometry = (colour) => {
  const [base, white] = [new THREE.Color(colour), new THREE.Color('#ffffff')];
  const frame = Object.assign(roundedRect(SCREEN.width + 0.09, SCREEN.height + 0.09, 0.12), {
    holes: [roundedRect(SCREEN.width - 0.01, SCREEN.height - 0.01, 0.075)],
  });
  const dot = new THREE.SphereGeometry(0.046, 24, 16).scale(1, 1, 0.45);
  return merge([
    [new RoundedBoxGeometry(BODY.width, BODY.height, BODY.depth, 8, 0.2), base, 0, BODY.height / 2],
    [
      new THREE.ExtrudeGeometry(frame, { depth: 0.012, bevelThickness: 0.014, bevelSize: 0.012, bevelSegments: 4, curveSegments: 12 }),
      base.clone().multiplyScalar(0.55),
      0,
      SCREEN.y,
      FRONT - 0.006,
    ],
    ...[-0.56, -0.415, -0.27].map((x) => [dot, white, x, 1.02, FRONT]),
    [new THREE.CapsuleGeometry(0.052, 0.66, 8, 20).rotateZ(Math.PI / 2).scale(1, 1, 0.35), base.clone().lerp(white, 0.6), 0.25, 1.02, FRONT],
    [new RoundedBoxGeometry(1.02, 0.012, 0.1, 3, 0.006), base.clone().multiplyScalar(0.12), 0, BODY.height], // the slot on top
  ]);
};

// Three fingers and a thumb. The arm comes from below, into the cuff.
const finger = (length, x, y, turn) =>
  new THREE.CapsuleGeometry(0.038, length, 6, 14)
    .translate(0, length / 2, 0)
    .rotateZ(turn)
    .translate(x, y, 0);
const gloveGeometry = merge(
  [
    new THREE.SphereGeometry(0.108, 26, 18).scale(1, 0.98, 0.72).translate(0, 0.075, 0),
    finger(0.075, -0.058, 0.13, 0.24),
    finger(0.09, 0.002, 0.145, 0),
    finger(0.075, 0.06, 0.13, -0.24),
    finger(0.07, 0.075, 0.055, -1.0),
    new THREE.TorusGeometry(0.06, 0.028, 12, 28).rotateX(Math.PI / 2),
  ].map((part) => [part, '#ffffff']),
);
const shoeGeometry = new RoundedBoxGeometry(0.27, 0.17, 0.43, 6, 0.082).translate(0, 0.085, 0.07);

// All six faces are on one 2D canvas, three in a row. One large canvas gets onto the graphics card faster than six small ones.
const FACE = { width: 640, height: 360, columns: 3, rows: 2 };
const faces = Object.assign(document.createElement('canvas'), { width: FACE.width * FACE.columns, height: FACE.height * FACE.rows });
const pen = faces.getContext('2d', { alpha: false });
const facesTexture = new THREE.CanvasTexture(faces);
Object.assign(facesTexture, { colorSpace: THREE.SRGBColorSpace, anisotropy: 4 });
const cell = (index) => [index % FACE.columns, Math.floor(index / FACE.columns)];

function screenGeometry(index) {
  const geometry = pictureGeometry(SCREEN.width, SCREEN.height, 0.08);
  const [column, row] = cell(index);
  const { uv } = geometry.attributes;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) + column) / FACE.columns, (uv.getY(i) + FACE.rows - 1 - row) / FACE.rows);
  return geometry;
}

// Arms and legs of one browser: four tubes in one geometry, each along a curve from a to b whose middle is pushed aside.
class Limbs extends THREE.Mesh {
  static RINGS = 14;
  static SIDES = 10;
  constructor(material) {
    const { RINGS, SIDES } = Limbs;
    const count = 4 * (RINGS + 1) * (SIDES + 1);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    const index = [];
    for (let i = 0; i < count; i++) {
      const [ring, side] = [Math.floor(i / (SIDES + 1)) % (RINGS + 1), i % (SIDES + 1)];
      if (ring < RINGS && side < SIDES) index.push(i, i + 1, i + SIDES + 1, i + 1, i + SIDES + 2, i + SIDES + 1);
    }
    geometry.setIndex(index);
    super(geometry, material);
    Object.assign(this, { castShadow: true, frustumCulled: false });
  }

  bend(limb, radius, a, middle, b) {
    const { RINGS, SIDES } = Limbs;
    const { position, normal } = this.geometry.attributes;
    const [point, along, across, up] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    let i = limb * (RINGS + 1) * (SIDES + 1);
    for (let ring = 0; ring <= RINGS; ring++) {
      const t = ring / RINGS;
      point
        .set(0, 0, 0)
        .addScaledVector(a, (1 - t) ** 2)
        .addScaledVector(middle, 2 * t * (1 - t))
        .addScaledVector(b, t * t);
      along
        .set(0, 0, 0)
        .addScaledVector(a, t - 1)
        .addScaledVector(middle, 1 - 2 * t)
        .addScaledVector(b, t)
        .normalize();
      across.set(-along.y, along.x, 0.001).normalize();
      up.crossVectors(along, across);
      for (let side = 0; side <= SIDES; side++, i++) {
        const angle = (side / SIDES) * Math.PI * 2;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        normal.setXYZ(i, c * across.x + s * up.x, c * across.y + s * up.y, c * across.z + s * up.z);
        position.setXYZ(i, point.x + radius * normal.getX(i), point.y + radius * normal.getY(i), point.z + radius * normal.getZ(i));
      }
    }
    position.needsUpdate = normal.needsUpdate = true;
  }
}

export class Browser {
  constructor(index) {
    this.index = index;
    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.root.add(this.body);
    const plastic = (options) => new THREE.MeshPhysicalMaterial({ roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.25, ...options });
    const add = (parent, geometry, material) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    add(this.body, windowGeometry(COLOURS[index]), plastic({ vertexColors: true }));

    const glass = plastic({ color: '#000', emissive: '#fff', emissiveMap: facesTexture, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.05 });
    this.glass = add(this.body, screenGeometry(index), glass);
    this.glass.castShadow = false;
    this.glass.position.set(0, SCREEN.y, FRONT + 0.004);

    this.limbs = new Limbs(plastic({ color: INK, roughness: 0.5 }));
    this.root.add(this.limbs);
    this.gloves = [-1, 1].map(() => add(this.root, gloveGeometry, plastic({ vertexColors: true, roughness: 0.6, clearcoat: 0.1 })));
    this.shoes = [-1, 1].map(() => add(this.root, shoeGeometry, plastic({ color: INK, roughness: 0.35 })));
  }

  // Everything about the browser at one moment. Hands are measured from the lower edge of the window, feet from the floor.
  pose({ x = 0, y = 0, z = 0, turn = 0, lean = 0, nod = 0, squash = 0, hands = [], feet = [], face = {} }) {
    const stretch = 1 - squash;
    const wide = 1 / Math.sqrt(stretch);
    this.root.position.set(x, 0, z);
    this.root.rotation.y = turn;
    this.body.position.set(0, BODY.legs * (1 - 1.3 * Math.max(0, squash)) + y, 0);
    this.body.rotation.set(nod, 0, lean);
    this.body.scale.set(wide, stretch, wide);
    this.body.updateMatrix();

    const [from, middle, wrist, along] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (const [i, side] of [-1, 1].entries()) {
      const [hx, hy, hz] = hands[i] ?? [side * 0.84, 0.16, 0.14];
      from.set(side * (BODY.width / 2 - 0.12), 0.46, 0).applyMatrix4(this.body.matrix); // well inside the window
      wrist.set(hx, hy, hz).applyMatrix4(this.body.matrix);
      middle.lerpVectors(from, wrist, 0.5);
      middle.x += side * 0.17;
      middle.y -= 0.04;
      this.limbs.bend(i, 0.048, from, middle, wrist);
      along.subVectors(wrist, middle).normalize();
      this.gloves[i].position.copy(wrist);
      this.gloves[i].quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along);
      this.gloves[i].scale.set(-side, 1, 1);
    }
    for (const [i, side] of [-1, 1].entries()) {
      const [fx, fy, fz, pitch] = feet[i] ?? [side * 0.36, y * 0.92, 0, clamp01(y * 2.2) * 0.5];
      const shoe = this.shoes[i];
      from.set(side * 0.34, 0.06, 0).applyMatrix4(this.body.matrix);
      shoe.position.set(fx, fy, fz);
      shoe.rotation.set(pitch, side * 0.24, 0);
      wrist.set(0, 0.12, 0).applyEuler(shoe.rotation).add(shoe.position);
      middle.lerpVectors(from, wrist, 0.5);
      middle.x += side * 0.05;
      middle.z += 0.1;
      this.limbs.bend(2 + i, 0.054, from, middle, wrist);
    }
    drawFace(this.index, face);
    facesTexture.needsUpdate = true;
  }
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const TINTS = COLOURS.map((colour) => `#${new THREE.Color(colour).lerp(new THREE.Color('#ffffff'), 0.72).getHexString()}`);

// Eyes and mouth. `open` closes the eyes, `happy` bends them, `look` moves them, `loading` replaces them with a turning ring,
// and `off` leaves the screen dark.
function drawFace(index, { off = false, open = 1, happy = 0, wide = 0, look = [0, 0], mouth = 'smile', brow = 0, loading = 0 }) {
  const [column, row] = cell(index);
  pen.save();
  pen.beginPath();
  pen.rect(column * FACE.width, row * FACE.height, FACE.width, FACE.height);
  pen.clip();
  pen.translate(column * FACE.width, row * FACE.height);
  pen.fillStyle = '#12161d';
  pen.fillRect(0, 0, FACE.width, FACE.height);
  if (off) return pen.restore();
  Object.assign(pen, { fillStyle: TINTS[index], strokeStyle: TINTS[index], lineCap: 'round', lineJoin: 'round' });
  if (loading) {
    pen.lineWidth = 24;
    pen.beginPath();
    pen.arc(320, 180, 66, loading, loading + Math.PI * 1.45);
    pen.stroke();
    pen.restore();
    return;
  }
  pen.translate(320 + look[0] * 60, 168 + look[1] * 44);

  for (const side of [-1, 1]) {
    pen.save();
    pen.translate(side * 104, 0);
    if (happy > 0.5) {
      pen.lineWidth = 27;
      pen.beginPath();
      pen.arc(0, 34, 40, Math.PI * 1.12, Math.PI * 1.88);
      pen.stroke();
    } else {
      const [width, height] = [66 + 10 * wide, Math.max(14, (118 + 16 * wide) * open)];
      pen.beginPath();
      pen.roundRect(-width / 2, -height / 2, width, height, Math.min(width, height) / 2);
      pen.fill();
    }
    if (brow) {
      pen.lineWidth = 18;
      pen.beginPath();
      pen.moveTo(-side * 34, -84 + 20 * brow);
      pen.lineTo(side * 36, -84 - 12 * brow);
      pen.stroke();
    }
    pen.restore();
  }

  pen.lineWidth = 17;
  pen.beginPath();
  if (mouth === 'smile') {
    pen.arc(0, 74, 38, Math.PI * 0.16, Math.PI * 0.84);
    pen.stroke();
  } else if (mouth === 'flat') {
    pen.moveTo(-26, 102);
    pen.lineTo(26, 102);
    pen.stroke();
  } else if (mouth === 'open') {
    pen.arc(0, 82, 40, 0, Math.PI);
    pen.closePath();
    pen.fill();
    pen.stroke();
  } else if (mouth === 'oh') {
    pen.ellipse(0, 106, 18, 22, 0, 0, Math.PI * 2);
    pen.fill();
  }
  pen.restore();
}
