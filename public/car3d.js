// The players' cars as a live 3D model (the Blender coupe in models/coupe.glb), drawn with three.js
// on a hidden canvas and copied into the 2D road picture. If this can't load, the game uses the car pictures instead.
//
// Car space: x = right, y = up, z = backwards, metres.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------- damage ----------
// [centre, radius, push] for each dent. Stage 1 = dented, stage 2 = wrecked.
const DENTS = [[], [
  [[0.78, 0.62, 2.05], 0.34, [-0.07, 0.01, -0.13]], [[-0.95, 0.62, 1.2], 0.30, [0.09, 0, 0]],
  [[-0.45, 0.92, 1.92], 0.20, [0, -0.04, -0.03]], [[0.95, 0.6, -0.1], 0.30, [-0.07, 0, 0]],
], [
  [[0.80, 0.62, 2.05], 0.48, [-0.13, 0.05, -0.30]], [[-0.72, 0.55, 2.1], 0.40, [0.08, -0.05, -0.22]],
  [[-0.95, 0.62, 1.1], 0.42, [0.15, 0.02, 0]], [[0.97, 0.6, 0.6], 0.42, [-0.14, 0, 0]],
  [[-0.4, 0.94, 1.88], 0.30, [0.02, -0.10, -0.05]], [[0.45, 0.98, 1.55], 0.32, [0, 0.07, 0]], [[0.35, 1.3, 0.2], 0.45, [0, -0.09, 0]],
]];
const CRUMPLE = [0, 0.006, 0.02];
// parts of a wreck that hang loose: [names, pivot, degrees, move]
const LOOSE = [[], [[['Plate'], [-0.25, 0.5, 2.1], -5, [0, 0, 0]]], [
  [['Plate'], [-0.25, 0.5, 2.1], -17, [0, 0, 0.02]], [['Spoiler'], [-0.8, 1.0, 1.95], -9, [0, -0.01, 0]],
  [['LowerBumper', 'DiffuserTray', 'Valance'], [0.7, 0.4, 1.95], -6, [0, 0, 0]],
]];
const LOST = ['Fin.001', 'Fin.004', 'Fin.005', 'Mirror', 'MirrorArm', 'MirrorGlass', 'Exhaust.001', 'ExhaustHole.001', 'Antenna'];

function dent(p, stage, out) {
  out.copy(p);
  let near = 0;
  for (const [c, r, push] of DENTS[stage]) {
    const d2 = ((p.x - c[0]) ** 2 + (p.y - c[1]) ** 2 + (p.z - c[2]) ** 2) / (r * r);
    if (d2 > 4) continue;
    const k = Math.exp(-2.5 * d2);
    out.x += push[0] * k; out.y += push[1] * k; out.z += push[2] * k;
    near = Math.max(near, k);
  }
  const a = CRUMPLE[stage] * (0.25 + near); // creased metal, strongest around the dents
  out.x += a * Math.sin(p.y * 17 + p.z * 11) * Math.cos(p.z * 7);
  out.y += a * Math.sin(p.x * 13 + p.z * 19) * Math.cos(p.x * 5);
  out.z += a * Math.sin(p.x * 19 + p.y * 13) * Math.cos(p.y * 9);
  return out;
}

// moves the vertices and turns the normals along with the bent surface
function bend(geometry, stage) {
  const pos = geometry.attributes.position, nor = geometry.attributes.normal, e = 0.004;
  const p = new THREE.Vector3(), q = new THREE.Vector3(), o = new THREE.Vector3(), n = new THREE.Vector3();
  const dx = new THREE.Vector3(), dy = new THREE.Vector3(), dz = new THREE.Vector3(), m = new THREE.Matrix3();
  const slope = (x, y, z, out) => dent(q.set(p.x + x, p.y + y, p.z + z), stage, out).sub(o).divideScalar(e);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i); n.fromBufferAttribute(nor, i);
    dent(p, stage, o);
    slope(e, 0, 0, dx); slope(0, e, 0, dy); slope(0, 0, e, dz);
    m.set(dx.x, dy.x, dz.x, dx.y, dy.y, dz.y, dx.z, dy.z, dz.z).invert().transpose();
    n.applyMatrix3(m).normalize();
    pos.setXYZ(i, o.x, o.y, o.z); nor.setXYZ(i, n.x, n.y, n.z);
  }
}

const NOISE = `
varying vec3 vCar;
float hash3(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { return noise3(p) * .5 + noise3(p * 2.03) * .27 + noise3(p * 4.1) * .15 + noise3(p * 8.3) * .08; }
// distance to the nearest edge between random cells: a cracked-glass pattern
float cracks(vec2 p) {
  vec2 c = floor(p), f = fract(p); float a = 9., b = 9.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y); vec3 h = vec3(c + g, 7.);
    float d = length(g + vec2(hash3(h), hash3(h + 19.)) - f);
    if (d < a) { b = a; a = d; } else if (d < b) b = d;
  }
  return b - a;
}`;
const PAINT = [null, `
  vec3 dirt = vec3(.035, .028, .022), metal = vec3(.42, .42, .43);
  diffuseColor.rgb = mix(diffuseColor.rgb, dirt, .6 * smoothstep(.58, .85, fbm(vCar * 2.2)));
  diffuseColor.rgb = mix(diffuseColor.rgb, metal, smoothstep(.655, .68, fbm(vCar * vec3(4., 45., 4.))));`, `
  vec3 dirt = vec3(.035, .028, .022), metal = vec3(.42, .42, .43), rust = vec3(.10, .035, .015);
  diffuseColor.rgb = mix(diffuseColor.rgb, dirt, .9 * smoothstep(.50, .74, fbm(vCar * 2.2)));
  diffuseColor.rgb = mix(diffuseColor.rgb, metal, smoothstep(.60, .63, fbm(vCar * vec3(4., 45., 4.))));
  diffuseColor.rgb = mix(diffuseColor.rgb, rust, smoothstep(.63, .66, fbm(vCar * 3.1 + 5.)));`];
const GLASS = [null, `
  float web = (1. - smoothstep(.02, .06, cracks(vCar.xz * 7.))) * (1. - smoothstep(.28, .40, distance(vCar, vec3(.35, 1.15, 1.))));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.75, .82, .88), web);`, `
  float web = (1. - smoothstep(.02, .07, cracks(vCar.xz * 13.))) * (1. - smoothstep(.7, 1.5, distance(vCar, vec3(.35, 1.15, 1.))));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.6, .67, .73), web);`];

function worn(material, code, key) {
  const m = material.clone();
  if (!code) return m;
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCar;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvCar = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${NOISE}`).replace('#include <color_fragment>', `#include <color_fragment>\n${code}`);
  };
  m.customProgramCacheKey = () => key;
  return m;
}

// ---------- building ----------
// joins all parts that share a material, so a car takes a few draw calls instead of a hundred
function joinParts(parts) {
  const group = new THREE.Group(), byMaterial = new Map();
  for (const [geometry, material] of parts) byMaterial.set(material, [...(byMaterial.get(material) || []), geometry]);
  for (const [material, list] of byMaterial) group.add(new THREE.Mesh(mergeGeometries(list), material));
  return group;
}

function geometryIn(mesh, space) {
  const g = new THREE.BufferGeometry(), src = mesh.geometry;
  g.setAttribute('position', src.attributes.position.clone()); g.setAttribute('normal', src.attributes.normal.clone()); g.setIndex(src.index.clone());
  return g.applyMatrix4(new THREE.Matrix4().copy(space.matrixWorld).invert().multiply(mesh.matrixWorld));
}

function buildStage(root, stage) {
  const paint = new Map(); // material -> this stage's version of it
  const materialFor = (m) => {
    if (!paint.has(m)) paint.set(m, m.name === 'CarPaint' ? worn(m, PAINT[stage], 'paint' + stage) : m.name === 'Glass' ? worn(m, GLASS[stage], 'glass' + stage) : m);
    return paint.get(m);
  };
  const dead = new THREE.MeshStandardMaterial({ color: 0x0a0202, roughness: 0.4 });
  const body = [], wheels = [];
  // a node with two materials loads as a group whose children carry other names, so look upwards for the part's name
  const partOf = (o) => { while (o.parent !== root) o = o.parent; return o; };
  const nameOf = (o) => o.userData.name ?? o.name; // three.js changes some names; the original is kept here
  const wheelParts = new Map();
  root.traverse((mesh) => {
    if (!mesh.isMesh) return;
    const part = partOf(mesh), name = nameOf(part);
    if (name.startsWith('Wheel_')) {
      wheelParts.set(part, [...(wheelParts.get(part) || []), [geometryIn(mesh, part), mesh.material]]);
      return;
    }
    if (stage === 2 && LOST.includes(name)) return;
    const g = geometryIn(mesh, root);
    if (stage) {
      bend(g, stage);
      const loose = LOOSE[stage].find(([names]) => names.includes(name));
      if (loose) {
        const [, [x, y, z], deg, [mx, my, mz]] = loose;
        g.translate(-x, -y, -z).rotateZ(deg * Math.PI / 180).translate(x + mx, y + my, z + mz);
      }
    }
    g.computeBoundingBox();
    const broken = stage && ((name.startsWith('TailBlade') && g.boundingBox.min.x > 0) || (stage === 2 && name === 'LightBar'));
    body.push([g, broken ? dead : materialFor(mesh.material)]);
  });
  for (const [node, parts] of wheelParts) {
    const holder = new THREE.Group(), spin = joinParts(parts); // holder steers, the wheel inside it spins
    holder.position.copy(node.position); holder.add(spin);
    wheels.push({ holder, spin, front: nameOf(node).startsWith('Wheel_F') });
  }
  const car = new THREE.Group(), shell = joinParts(body);
  car.add(shell, ...wheels.map((w) => w.holder));
  return { car, shell, wheels, paint: [...paint].find(([m]) => m.name === 'CarPaint')[1] };
}

// a soft studio sky for reflections, the same gradient the car pictures were rendered with
function studio(renderer) {
  const stops = [[0, 0.04, 0.04, 0.04], [0.47, 0.04, 0.04, 0.04], [0.52, 0.62, 0.68, 0.76], [0.7, 0.335, 0.385, 0.465], [1, 0.05, 0.09, 0.17]];
  const h = 128, data = new Float32Array(h * 4 * 4);
  for (let y = 0; y < h; y++) {
    const up = (Math.sin(((y + 0.5) / h - 0.5) * Math.PI) + 1) / 2;
    const i = Math.max(1, stops.findIndex((s) => s[0] >= up)), a = stops[i - 1], b = stops[i], t = (up - a[0]) / (b[0] - a[0]);
    for (let x = 0; x < 4; x++) data.set([1, 2, 3].map((k) => (a[k] + (b[k] - a[k]) * t) * 0.8).concat(1), (y * 4 + x) * 4);
  }
  const sky = new THREE.DataTexture(data, 4, h, THREE.RGBAFormat, THREE.FloatType);
  sky.mapping = THREE.EquirectangularReflectionMapping; sky.needsUpdate = true;
  return new THREE.PMREMGenerator(renderer).fromEquirectangular(sky).texture;
}

// ---------- drawing ----------
const SIZE = [780, 520];       // hidden canvas
const VIEW = 1.35;             // extra room around the car, for when it turns sideways
const FRAME = 1.197 * VIEW;    // width of the 3D picture when the car image is 1 wide
const GROUND = 0.4607 / VIEW;  // how far the ground is below the middle of the picture, in picture heights
const PITCH_POINT = 0.35;      // height the car tips around
const PIPES = [-0.46, 0.46, 0.595, -0.595].map((x) => new THREE.Vector3(x, 0.395, 2.2)); // exhaust ends; a wreck loses the last one
const FLAME = 0.95;            // metres a full flame reaches behind the car

export async function loadCar3D() {
  // without a working graphics card 3D would make the game stutter, so this then fails and the pictures are used
  const force = new URLSearchParams(location.search).get('3d') === 'always';
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: !force });
  renderer.setSize(...SIZE, false);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setScissorTest(true);

  const scene = new THREE.Scene();
  scene.environment = studio(renderer);
  const light = (color, power, x, y, z) => { const l = new THREE.DirectionalLight(color, power); l.position.set(x, y, z); scene.add(l); };
  light(0xfff8ef, 4.6, -0.4, 0.72, 0.56); light(0xffffff, 0.9, 0, 1, 0.16); light(0xecf6ff, 0.4, 0.48, 0.22, 0.85);

  const camera = new THREE.PerspectiveCamera(2 * Math.atan(Math.tan(0.38237 / 2) * VIEW) * 180 / Math.PI, 1.5, 1, 30);
  camera.position.set(0, 2.75, 7.6);
  camera.lookAt(0, 2.75 - 0.26986, 7.6 - 0.9629);

  const { scene: file } = await new GLTFLoader().loadAsync('models/coupe.glb');
  file.updateMatrixWorld(true);
  file.traverse((o) => { if (o.material?.name === 'Glass') { o.material.roughness = 0.22; o.material.clearcoat = 0; } }); // no hard white sun spot
  const root = file.children[0]; // every part of the car hangs under this one
  const tilt = new THREE.Group(); // tips and turns the whole car
  tilt.position.y = PITCH_POINT; tilt.rotation.order = 'YXZ';
  scene.add(tilt);
  const stages = [0, 1, 2].map((s) => buildStage(root, s));
  for (const s of stages) { s.car.position.y = -PITCH_POINT; tilt.add(s.car); }

  // w = width the car image would have. pose: { yaw, pitch, roll, dive, lean, wheel, spin } in radians, + yaw = right, + pitch = nose up
  // Returns where the exhaust flames go, in ctx pixels: [pipe x, pipe y, tip x, tip y] for each pipe.
  const point = new THREE.Vector3();
  const draw = (ctx, cx, by, w, color, damage, pose) => {
    const dw = w * FRAME, dh = dw / 1.5;
    const pw = Math.round(Math.min(SIZE[0], Math.max(60, dw * 1.25))), ph = Math.round(pw / 1.5);
    stages.forEach((s, i) => { s.car.visible = i === damage; });
    const { shell, wheels, paint } = stages[damage];
    paint.color.set(color);
    tilt.rotation.set(pose.pitch || 0, -(pose.yaw || 0), pose.roll || 0);
    shell.rotation.set(pose.dive || 0, 0, pose.lean || 0);
    for (const { holder, spin, front } of wheels) { holder.rotation.y = front ? -(pose.wheel || 0) : 0; spin.rotation.x = -(pose.spin || 0); }
    renderer.setViewport(0, 0, pw, ph); renderer.setScissor(0, 0, pw, ph);
    renderer.render(scene, camera);
    ctx.drawImage(canvas, 0, SIZE[1] - ph, pw, ph, cx - dw / 2, by - dh * (0.5 + GROUND), dw, dh);
    const at = (pipe, back) => {
      shell.localToWorld(point.copy(pipe).setZ(pipe.z + back)).project(camera);
      return [cx + point.x * dw / 2, by - dh * (GROUND + point.y / 2)];
    };
    return PIPES.slice(0, damage === 2 ? 3 : 4).map((p) => [...at(p, 0), ...at(p, FLAME)]);
  };
  // draw every stage once now, so the first crash doesn't freeze the game while the graphics card gets it ready
  const scratch = document.createElement('canvas').getContext('2d');
  stages.forEach((_, i) => draw(scratch, 0, 0, 300, '#ffffff', i, {}));
  scratch.getImageData(0, 0, 1, 1); // wait until it is really done
  return draw;
}
