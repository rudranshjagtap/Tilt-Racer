// Track generation + pseudo-3D road renderer for Tilt Rush.
export const SEG = 200;            // segment length (world units)
export const ROAD_W = 2000;        // half road width
export const LANES = 3;
export const RUMBLE = 3;
export const DRAW = 300;           // segments drawn ahead
export const CAM_H = 1400;         // camera height: higher = you see more road ahead
const HORIZON = 0.4;               // where the horizon sits on screen, from the top
export const CAM_DEPTH = 1 / Math.tan((100 / 2) * Math.PI / 180);
export const PLAYER_Z = 1150;      // distance from the camera to your car: further = smaller car, more road
export const MAX_SPEED = SEG * 60;                 // units / second
export const M_PER_UNIT = (240 / 3.6) / MAX_SPEED; // top speed shows as 240 km/h
export const CAR_W = 700;           // width of the car image
const CAR_BODY = 463;              // width of the car itself: the image has empty space at the sides
export const CAR_HALF = CAR_BODY / ROAD_W / 2;     // car half-width in road units (-1..1 = road)

// ---------- helpers ----------
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const lerp = (a, b, p) => a + (b - a) * p;
const easeIn = (a, b, p) => a + (b - a) * p * p;
const easeInOut = (a, b, p) => a + (b - a) * (-Math.cos(p * Math.PI) / 2 + 0.5);

const THEMES = [
  { name: 'Valley', sky: ['#3a8fe0', '#bfe3ff'], rumble: ['#e4e4e4', '#c02a2a'], fog: '#bfe3ff', trees: ['tree', 'pine', 'bush', 'rock'], ground: 'grass' },
  { name: 'Desert', sky: ['#f08a3c', '#ffe1a8'], rumble: ['#fff', '#e0662b'], fog: '#ffe1a8', trees: ['cactus', 'rock', 'cactus'], ground: 'sand' },
  { name: 'Dusk', sky: ['#1c1440', '#c2457a'], rumble: ['#ddd', '#7a3cff'], fog: '#c2457a', trees: ['pine', 'tree', 'bush'], ground: 'grass', night: 0.35 },
  { name: 'Snow', sky: ['#7ea7c9', '#e9f2f9'], rumble: ['#fff', '#2b6cc0'], fog: '#e9f2f9', trees: ['pine', 'pine', 'rock'], ground: 'snow' },
];

export const TRAFFIC = ['hatchback_teal', 'hatchback_orange', 'hatchback_silver', 'van_white', 'van_yellow', 'van_blue'].map((n) => 'traffic_' + n);
export const trafficWidth = (sprite) => (sprite.includes('van') ? 590 : 520); // these images have no empty space

// ---------- sprites ----------
const images = {};   // 'car_red_C' -> Image
const textures = {}; // 'grass' -> [{ size, tiles, strip }], sharp to blurred; strip = the tile repeated sideways

export async function loadSprites(onProgress) {
  const res = await fetch('sprites/manifest.json');
  if (!res.ok) throw new Error(`sprites/manifest.json: ${res.status}`);
  const files = Object.keys(await res.json());
  let done = 0;
  await Promise.all(files.map((file) => new Promise((resolve, reject) => {
    const img = new Image();
    img.src = `sprites/${file}`;
    // decode() unpacks the picture now instead of in the middle of a race
    img.decode().then(() => { onProgress(++done / files.length); resolve(); }, () => reject(new Error(`could not load sprites/${file}`)));
    images[file.replace('.png', '')] = img;
  })));
  for (const name of ['asphalt', 'grass', 'sand', 'snow']) {
    textures[name] = [[512, 8], [128, 32], [32, 128]].map(([size, tiles]) => { // smaller copies keep distant ground from shimmering
      const strip = document.createElement('canvas'); strip.width = size * tiles; strip.height = size;
      const g = strip.getContext('2d'); g.imageSmoothingQuality = 'high';
      for (let i = 0; i < tiles; i++) g.drawImage(images['tex_' + name], i * size, 0, size, size);
      return { size, tiles, strip };
    });
  }
}

// Draws the scenery and road once, so the graphics card has it all before the race. Otherwise the first tree or sign makes the game stutter.
export function warmUp(ctx) {
  for (const name in images) if (!name.startsWith('car_')) ctx.drawImage(images[name], 0, 0, 8, 8);
  for (const levels of Object.values(textures)) for (const { strip } of levels) ctx.drawImage(strip, 0, 0, 8, 8);
}

const PAINTS = { red: [206, 29, 33], blue: [22, 89, 203], yellow: [241, 181, 22], green: [33, 149, 69], white: [231, 234, 237], purple: [121, 44, 184] };
const paintCache = new Map();
function nearestPaint(ctx, color) {
  if (!paintCache.has(color)) {
    ctx.fillStyle = '#fff'; ctx.fillStyle = color; // canvas normalises any CSS colour to #rrggbb
    const rgb = [1, 3, 5].map((i) => parseInt(ctx.fillStyle.slice(i, i + 2), 16));
    const dist = (p) => PAINTS[p].reduce((d, v, i) => d + (v - rgb[i]) ** 2, 0);
    paintCache.set(color, Object.keys(PAINTS).reduce((a, b) => (dist(b) < dist(a) ? b : a)));
  }
  return paintCache.get(color);
}
const POSES = ['L2', 'L1', 'C', 'R1', 'R2'];
// damage: 0 = fine, 1 = dented, 2 = wrecked
const carSprite = (ctx, color, steer, damage) => `car_${nearestPaint(ctx, color)}_${POSES[Math.round(steer * 2) + 2]}${damage ? '_d' + damage : ''}`;

// Draws a racer's car. With the 3D model loaded it can take any angle; otherwise the nearest car picture is used.
let car3D = null;
export const setCar3D = (draw) => { car3D = draw; };
const YAW = 0.45; // radians for yaw 1
const PICTURE_YAW = 0.3; // the car pictures turn less
function drawRacer(ctx, cx, by, w, c) {
  const lift = c.lift || 0; // pixels above the road
  const turn = car3D && w > 24 ? (c.steer || 0) * YAW : Math.max(-1, Math.min(1, c.steer || 0)) * PICTURE_YAW;
  drawShadow(ctx, cx, by + lift, w, turn, c.pose?.pitch || 0, lift / w);
  if (car3D && w > 24) {
    const pipes = car3D(ctx, cx, by, w, c.color, c.damage || 0, { ...c.pose, yaw: (c.steer || 0) * YAW });
    drawFire(ctx, pipes, w, c.fire);
    if (c.name) drawName(ctx, cx, by - w * 0.55, w, c.name);
  } else {
    const steer = Math.max(-1, Math.min(1, c.steer || 0));
    drawCar(ctx, cx, by, w, carSprite(ctx, c.color, steer, c.damage), c.name);
    drawFire(ctx, picturePipes(steer, cx, by, w, c.damage), w, c.fire);
  }
}

// where the exhausts are in the car pictures: [pipe x, pipe y, tip x, tip y] in car widths, for straight, half and full turn right
const PICTURE_PIPES = [
  [[-0.163, -0.081, -0.193, 0.079], [0.163, -0.081, 0.193, 0.079], [0.21, -0.081, 0.249, 0.079], [-0.21, -0.081, -0.249, 0.079]],
  [[-0.273, -0.094, -0.38, 0.059], [0.045, -0.075, -0.007, 0.086], [0.093, -0.072, 0.05, 0.09], [-0.318, -0.097, -0.433, 0.055]],
  [[-0.371, -0.113, -0.545, 0.027], [-0.075, -0.076, -0.206, 0.078], [-0.029, -0.07, -0.153, 0.086], [-0.412, -0.119, -0.592, 0.02]],
];
function picturePipes(steer, cx, by, w, damage) {
  const turn = Math.round(steer * 2), side = turn < 0 ? -1 : 1;
  return PICTURE_PIPES[Math.abs(turn)].slice(0, damage === 2 ? 3 : 4).map(([x, y, tx, ty]) => [cx + side * x * w, by + y * w, cx + side * tx * w, by + ty * w]);
}

// flames from the exhaust pipes; fire = 0..1
function drawFire(ctx, pipes, w, fire) {
  if (!(fire > 0.04) || w < 40) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const [x, y, tx, ty] of pipes) {
    const size = fire * (0.7 + Math.random() * 0.5); // flicker
    const dx = (tx - x) * size, dy = (ty - y) * size;
    const glow = w * 0.17 * size, g = ctx.createRadialGradient(x + dx / 2, y + dy / 2, 0, x + dx / 2, y + dy / 2, glow);
    g.addColorStop(0, 'rgba(255,120,20,0.55)'); g.addColorStop(1, 'rgba(255,60,0,0)');
    ctx.fillStyle = g; ctx.fillRect(x + dx / 2 - glow, y + dy / 2 - glow, glow * 2, glow * 2);
    // three teardrops inside each other, hottest in the middle
    for (const [length, width, color] of [[1, 0.032, 'rgba(255,80,10,0.75)'], [0.7, 0.022, 'rgba(255,190,50,0.85)'], [0.35, 0.013, 'rgba(150,190,255,0.95)']]) {
      const ex = x + dx * length + (Math.random() - 0.5) * w * 0.02 * length, ey = y + dy * length;
      const len = Math.hypot(ex - x, ey - y) || 1, half = w * width * (0.6 + 0.4 * size);
      const nx = -(ey - y) / len * half, ny = (ex - x) / len * half, mx = x + (ex - x) * 0.35, my = y + (ey - y) * 0.35;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(x + nx * 0.5, y + ny * 0.5);
      ctx.quadraticCurveTo(mx + nx * 1.5, my + ny * 1.5, ex, ey);
      ctx.quadraticCurveTo(mx - nx * 1.5, my - ny * 1.5, x - nx * 0.5, y - ny * 0.5);
      ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}

// ---------- track ----------
const MAX_CLIMB = 0.16;             // steepest average climb: keeps crests from hiding the road and shaking the car
const MAP_BEND = 0.5;              // bends on the minimap are drawn this much gentler, so the road never loops over itself
export function buildTrack(seed, distanceM, withTraffic = true) {
  const rng = mulberry32(seed || 1);
  const rand = (a, b) => a + (b - a) * rng();
  const randInt = (a, b) => Math.floor(rand(a, b + 1));
  const theme = THEMES[Math.floor(rng() * THEMES.length)];
  const finishUnits = distanceM / M_PER_UNIT;
  const finishSeg = Math.floor((finishUnits + PLAYER_Z) / SEG);
  const total = finishSeg + DRAW + 200;
  const segments = [];

  const lastY = () => (segments.length ? segments[segments.length - 1].p2.world.y : 0);
  const addSegment = (curve, y) => {
    const n = segments.length;
    segments.push({
      index: n, curve, sprites: [], cars: [], alt: Math.floor(n / RUMBLE) % 2,
      p1: { world: { y: lastY(), z: n * SEG }, camera: {}, screen: {} },
      p2: { world: { y, z: (n + 1) * SEG }, camera: {}, screen: {} },
    });
  };
  const addRoad = (enter, hold, leave, curve, hill) => {
    const len = enter + hold + leave, climb = Math.max(-len * MAX_CLIMB, Math.min(len * MAX_CLIMB, hill));
    const startY = lastY(), endY = startY + climb * SEG;
    for (let n = 0; n < enter; n++) addSegment(easeIn(0, curve, n / enter), easeInOut(startY, endY, n / len));
    for (let n = 0; n < hold; n++) addSegment(curve, easeInOut(startY, endY, (enter + n) / len));
    for (let n = 0; n < leave; n++) addSegment(easeInOut(curve, 0, n / leave), easeInOut(startY, endY, (enter + hold + n) / len));
  };

  addRoad(10, 40, 10, 0, 0); // start straight
  while (segments.length < total) {
    const hard = Math.min(1, segments.length / finishSeg); // later sections get twistier
    const hill = rng() < 0.6 ? rand(-40, 40) * (0.5 + hard) : 0;
    const kind = rng();
    if (kind < 0.25) addRoad(randInt(10, 30), randInt(25, 80), randInt(10, 30), 0, hill);
    else if (kind < 0.7) {
      const c = (rng() < 0.5 ? -1 : 1) * rand(2, 4 + 3 * hard);
      addRoad(randInt(15, 40), randInt(25, 90), randInt(15, 40), c, hill);
    } else if (kind < 0.85) { // S-bend
      const c = (rng() < 0.5 ? -1 : 1) * rand(2, 5);
      addRoad(randInt(15, 30), randInt(15, 40), randInt(15, 30), c, hill / 2);
      addRoad(randInt(15, 30), randInt(15, 40), randInt(15, 30), -c, -hill / 2);
    } else { // gentle rolling hills
      for (let i = 0; i < 2; i++) addRoad(25, 20, 25, 0, rand(-9, 9));
    }
  }
  segments.length = total;

  // now and then a small hump or dip in the road
  for (let n = 140 + randInt(0, 80); n < finishSeg - 80; n += randInt(190, 380)) {
    const len = randInt(18, 26), height = rng() < 0.55 ? rand(60, 115) : -rand(60, 110);
    for (let i = 1; i < len; i++) {
      const y = height * Math.sin(Math.PI * i / len) ** 2;
      const before = segments[n + i - 1], after = segments[n + i];
      before.p2.world.y += y; before.p2.hump = y;
      after.p1.world.y += y; after.p1.hump = y;
    }
  }

  // roadside scenery
  for (let n = 20; n < total; n++) {
    const s = segments[n];
    if (rng() < 0.18) s.sprites.push({ kind: theme.trees[randInt(0, theme.trees.length - 1)], offset: -(1.25 + rand(0, 2.5)) });
    if (rng() < 0.18) s.sprites.push({ kind: theme.trees[randInt(0, theme.trees.length - 1)], offset: 1.25 + rand(0, 2.5) });
    if (n % 40 === 0) s.sprites.push({ kind: 'post', offset: n % 80 ? -1.1 : 1.1 });
    if (Math.abs(s.curve) >= 2) s.sprites.push({ kind: 'rail', offset: s.curve > 0 ? -1.2 : 1.2 }); // outside of the bend
  }
  // distance boards every 500 m
  for (let m = 500; m < distanceM; m += 500) {
    const idx = Math.floor((m / M_PER_UNIT + PLAYER_Z) / SEG);
    segments[idx].sprites.push({ kind: 'sign', offset: -1.3, text: `${((distanceM - m) / 1000).toFixed(1)} KM` });
  }
  segments[finishSeg].sprites.push({ kind: 'banner', offset: 0, text: 'FINISH' });
  for (let i = 0; i < 2; i++) segments[finishSeg + i].finish = true;
  for (let i = 0; i < 2; i++) segments[Math.floor(PLAYER_Z / SEG) + 1 + i].start = true;

  // traffic: deterministic so every player sees the same cars
  const traffic = [];
  const nTraffic = withTraffic ? Math.floor(distanceM / 120) : 0;
  for (let i = 0; i < nTraffic; i++) {
    traffic.push({
      z0: (60 + rng() * (finishSeg - 60)) * SEG,
      x: [-0.66, 0, 0.66][randInt(0, 2)],
      speed: MAX_SPEED * rand(0.18, 0.45),
      sprite: TRAFFIC[randInt(0, TRAFFIC.length - 1)],
      lag: 0, // distance lost by braking behind the player
    });
  }
  // the road seen from above, for the minimap: one point per segment, in segment lengths; a = direction
  const map = [];
  for (let n = 0, x = 0, y = 0, a = 0; n < total; n++) {
    map.push({ x, y, a });
    a += segments[n].curve / SEG * MAP_BEND; x += Math.sin(a); y -= Math.cos(a);
  }
  return { segments, map, length: total * SEG, finishUnits, finishSeg, theme, traffic, distanceM };
}

export function findSegment(track, z) {
  const n = track.segments.length;
  return track.segments[((Math.floor(z / SEG) % n) + n) % n];
}

// ---------- drawing primitives ----------
function poly(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x3, y3); ctx.lineTo(x4, y4); ctx.closePath(); ctx.fill();
}

function project(p, camX, camY, camZ, W, H) {
  p.camera.x = (p.world.x || 0) - camX;
  p.camera.y = p.world.y - camY;
  p.camera.z = p.world.z - camZ;
  p.screen.scale = CAM_DEPTH / p.camera.z;
  p.screen.x = Math.round(W / 2 + p.screen.scale * p.camera.x * W / 2);
  p.screen.y = Math.round(H * HORIZON - p.screen.scale * p.camera.y * H / 2);
  p.screen.w = Math.round(p.screen.scale * ROAD_W * W / 2);
}

const TEX_WORLD = 1500; // world units covered by one texture tile
// one pixel row of tiled texture; slices of a single strip, because the GPU batches those and not pattern fills
function fillTexture(ctx, levels, x, y, w, centreX, pxPerUnit, z, unitsPerRow) {
  const texels = unitsPerRow / TEX_WORLD * 512, across = w / (pxPerUnit * TEX_WORLD);
  const want = texels < 3 ? 0 : texels < 12 ? 1 : 2;
  const { size, tiles, strip } = levels.find((l, i) => i >= want && across + 1 <= l.tiles) || levels[2];
  const u = (x - centreX) / (pxPerUnit * TEX_WORLD);
  // shortcut: past 127 tiles across, the row is stretched; it is a few fogged pixels at the horizon
  ctx.drawImage(strip, (u - Math.floor(u)) * size, Math.floor(z / TEX_WORLD % 1 * size), Math.min(across, tiles - 1) * size, 1, x, y, w, 1);
}

function drawSegment(ctx, W, seg, theme, camZ, maxy) { // maxy = top of the nearer road already drawn
  const { x: x1, y: y1, w: w1, scale: s1 } = seg.p1.screen;
  const { x: x2, y: y2, w: w2, scale: s2 } = seg.p2.screen;
  const a = seg.alt;
  const r1 = w1 / 6, r2 = w2 / 6, l1 = w1 / 32, l2 = w2 / 32;
  // depth is constant along a pixel row, so texturing row by row is perspective-correct
  for (let y = y2; y < Math.min(y1, maxy); y++) {
    const p = (y1 - y - 0.5) / (y1 - y2);
    const x = lerp(x1, x2, p), w = lerp(w1, w2, p), s = lerp(s1, s2, p), z = CAM_DEPTH / s;
    const unitsPerRow = z * z * (s1 - s2) / (y1 - y2) / CAM_DEPTH;
    fillTexture(ctx, textures[theme.ground], 0, y, W, x, s * W / 2, camZ + z, unitsPerRow);
    fillTexture(ctx, textures.asphalt, x - w, y, w * 2, x, s * W / 2, camZ + z, unitsPerRow);
  }
  const shade = (theme.night || 0) + (a ? 0.07 : 0);
  if (shade) { ctx.fillStyle = `rgba(10,5,40,${shade})`; ctx.fillRect(0, y2, W, y1 - y2); }
  poly(ctx, x1 - w1 - r1, y1, x1 - w1, y1, x2 - w2, y2, x2 - w2 - r2, y2, theme.rumble[a]);
  poly(ctx, x1 + w1 + r1, y1, x1 + w1, y1, x2 + w2, y2, x2 + w2 + r2, y2, theme.rumble[a]);
  if (seg.finish || seg.start) {
    const cells = seg.start ? 1 : 12;
    for (let i = 0; i < cells; i++) {
      const t0 = i / cells, t1 = (i + 1) / cells;
      const col = seg.start ? '#eee' : ((i + seg.index) % 2 ? '#111' : '#fff');
      poly(ctx, lerp(x1 - w1, x1 + w1, t0), y1, lerp(x1 - w1, x1 + w1, t1), y1, lerp(x2 - w2, x2 + w2, t1), y2, lerp(x2 - w2, x2 + w2, t0), y2, col);
    }
  } else if (!a) {
    const lw1 = (w1 * 2) / LANES, lw2 = (w2 * 2) / LANES;
    for (let lane = 1; lane < LANES; lane++) {
      const lx1 = x1 - w1 + lw1 * lane, lx2 = x2 - w2 + lw2 * lane;
      poly(ctx, lx1 - l1 / 2, y1, lx1 + l1 / 2, y1, lx2 + l2 / 2, y2, lx2 - l2 / 2, y2, '#eee');
    }
  }
  if (seg.fog < 1) {
    ctx.globalAlpha = 1 - seg.fog;
    ctx.fillStyle = theme.fog;
    ctx.fillRect(0, y2, W, y1 - y2);
    ctx.globalAlpha = 1;
  }
}

function drawBackground(ctx, W, H, theme, skyOffset) {
  const g = ctx.createLinearGradient(0, 0, 0, H * HORIZON);
  g.addColorStop(0, theme.sky[0]); g.addColorStop(1, theme.sky[1]);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff6c8'; ctx.globalAlpha = 0.85;
  ctx.beginPath(); ctx.arc(W * 0.72 - skyOffset * W * 0.05 % W, H * 0.18, H * 0.06, 0, 7); ctx.fill();
  ctx.globalAlpha = 1;
  const h = Math.round(H * HORIZON);
  for (const [layer, speed] of [['far', 0.5], ['near', 1]]) {
    const img = images[`bg_${theme.name.toLowerCase()}_${layer}`];
    const w = Math.round(h * img.width / img.height);
    const offset = Math.round(skyOffset * speed * W) % w;
    for (let x = offset > 0 ? -offset : -offset - w; x < W; x += w) {
      ctx.drawImage(img, x, 0, w, h);
      ctx.drawImage(img, 0, img.height - 1, img.width, 1, x, h, w, H - h); // extend the bottom row for when the road dips below the horizon
    }
  }
}

// soft additive glow on the road ahead of the player; w = the car's width
function drawHeadlights(ctx, cx, w, H) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.beginPath(); ctx.rect(0, H * HORIZON, cx * 2, H); ctx.clip();
  ctx.translate(cx, H * 0.68); ctx.scale(1, 0.45);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, w);
  g.addColorStop(0, 'rgba(255,225,150,0.45)'); g.addColorStop(1, 'rgba(255,225,150,0)');
  ctx.fillStyle = g; ctx.fillRect(-w, -w, w * 2, w * 2);
  ctx.restore();
}

// cx = centre x, by = bottom y, w = sprite width in px
function drawCar(ctx, cx, by, w, sprite, name = null) {
  const img = images[sprite], h = w * img.height / img.width;
  ctx.drawImage(img, cx - w / 2, by - h, w, h);
  if (name) drawName(ctx, cx, by - h, w, name);
}

function drawTraffic(ctx, cx, by, k, sprite) {
  drawShadow(ctx, cx, by, trafficWidth(sprite) * k * 1.45, 0, 0, 0);
  drawCar(ctx, cx, by, trafficWidth(sprite) * k, sprite);
}

function drawName(ctx, cx, y, w, name) {
  if (w > 30) {
    ctx.font = `bold ${Math.max(11, Math.min(22, w * 0.18))}px system-ui`;
    ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3;
    ctx.strokeText(name, cx, y - 6); ctx.fillText(name, cx, y - 6);
  }
}

// A point on the road under a car, in car widths from (cx, by). x = right, z = back, metres; seen by the same camera as car3d.js.
function onRoad(x, z, yaw, pitch) {
  const y = -0.35 * Math.cos(pitch) - z * Math.sin(pitch) + 0.35, zz = z * Math.cos(pitch) - 0.35 * Math.sin(pitch); // the road tips with the car
  const px = x * Math.cos(yaw) - zz * Math.sin(yaw), pz = x * Math.sin(yaw) + zz * Math.cos(yaw);
  const dy = y - 2.75, dz = pz - 7.6, depth = -0.26986 * dy - 0.9629 * dz;
  return [2.0616 * px / depth, -0.3676 - 2.0616 * (0.9629 * dy - 0.26986 * dz) / depth];
}

// The shadow has the car's outline and turns with it, darkest where the tyres touch, so the car looks like it stands on the road.
// It stays on the road while the car is in the air. height = how far up the car is, in car widths.
const OUTLINE = Array.from({ length: 20 }, (_, i) => { // a rectangle with round corners, -1..1
  const a = i / 20 * Math.PI * 2, round = (v) => Math.sign(v) * Math.abs(v) ** 0.45;
  return [round(Math.cos(a)), round(Math.sin(a))];
});
function drawShadow(ctx, cx, by, w, yaw, pitch, height) {
  if (w < 6) return;
  const shape = (x, z, halfW, halfL) => {
    ctx.beginPath();
    for (const [a, b] of OUTLINE) { const [sx, sy] = onRoad(x + a * halfW, z + b * halfL, yaw, pitch); ctx.lineTo(cx + sx * w, by + sy * w); }
    ctx.fill();
  };
  const fade = 1 / (1 + height * 7), layers = w < 60 ? 2 : w < 150 ? 6 : 14; // softer and wider the higher the car is
  ctx.fillStyle = `rgba(0,0,0,${1 - (1 - 0.85 * fade) ** (1 / layers)})`;
  for (let i = 0; i < layers; i++) {
    const grow = (0.38 - 0.42 * i / (layers - 1)) * (1 + height * 3);
    shape(0.06, 0.12, 0.92 + grow, 2.12 + grow);
  }
  if (height > 0.03 || w < 60) return;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  for (const x of [-0.84, 0.84]) for (const z of [-1.35, 1.4]) shape(x, z, 0.2, 0.34);
}

// puffs: [{ x, age, dark }], x = -1..1 across the car, age = 0..1; dark ones rise from a wrecked car
function drawSmoke(ctx, puffs, cx, by, w) {
  for (const p of puffs) {
    ctx.fillStyle = p.dark ? `rgba(45,45,50,${0.45 * (1 - p.age)})` : `rgba(235,235,235,${0.4 * (1 - p.age)})`;
    ctx.beginPath(); ctx.arc(cx + p.x * w * (0.4 + p.age * 0.5), by - w * (p.dark ? 0.38 + p.age * 0.35 : 0.03 + p.age * 0.12), w * (0.05 + p.age * 0.16), 0, 7); ctx.fill();
  }
}

// how close to its middle each roadside object is solid, in road units; a little less than it looks
export const SOLID = { tree: 0.03, pine: 0.05, bush: 0.12, rock: 0.09, cactus: 0.03, post: 0.02 };

// kind -> [image, world width]; heights follow the image
export const SCENERY = {
  tree: ['scenery_tree', 900], pine: ['scenery_pine', 650], bush: ['scenery_bush', 700], rock: ['scenery_rock', 550], cactus: ['scenery_cactus', 350],
  post: ['scenery_street_lamp', 650], sign: ['scenery_road_sign', 1300], banner: ['scenery_finish_gantry', ROAD_W * 2.4],
};

function drawSprite(ctx, s, cx, by, k) {
  const [name, worldW] = SCENERY[s.kind];
  const img = images[name];
  const w = worldW * k, h = w * img.height / img.width;
  if (w < 1) return;
  if (s.kind === 'post') { // the pole stands at the image's left edge; flip so the arm reaches over the road
    ctx.save(); ctx.translate(cx, by); if (s.offset > 0) ctx.scale(-1, 1);
    ctx.drawImage(img, -w * 0.08, -h, w, h); ctx.restore();
    return;
  }
  ctx.drawImage(img, cx - w / 2, by - h, w, h);
  if (s.kind === 'sign' && w > 20) {
    ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.floor(h * 0.2)}px system-ui`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(s.text, cx, by - h * 0.73); ctx.textBaseline = 'alphabetic';
  }
}

// one segment's slice of guard rail, sheared to run along the road edge
const RAIL_H = 320, RAIL_SEGS = 8;
function drawRail(ctx, seg, offset, W) {
  const img = images.scenery_guard_rail, sw = img.width / RAIL_SEGS;
  const { x: x1, y: y1, scale: s1 } = seg.p1.screen, { x: x2, y: y2, scale: s2 } = seg.p2.screen;
  const at = (t) => { // rail top on screen, t = 0..1 along the segment
    const sc = 1 / lerp(1 / s1, 1 / s2, t), p = (sc - s1) / (s2 - s1), k = sc * W / 2;
    return { x: lerp(x1, x2, p) + k * offset * ROAD_W, y: lerp(y1, y2, p) - RAIL_H * k, h: RAIL_H * k };
  };
  const n = Math.min(8, Math.ceil(RAIL_H * s1 * W / 2 / 15)), dw = sw / n; // more slices up close, where perspective is strong
  for (let i = 0; i < n; i++) {
    const a = at(i / n), b = at((i + 1) / n);
    ctx.save();
    ctx.transform((b.x - a.x) / dw, (b.y - a.y) / dw, 0, a.h / img.height, a.x, a.y);
    ctx.drawImage(img, (seg.index % RAIL_SEGS) * sw + i * dw, 0, dw, img.height, 0, 0, dw * 1.03, img.height);
    ctx.restore();
  }
}

// ---------- full frame ----------
// view: { position, playerX, speed, steer, color, air, squat, roll, smoke, damage, pose, fire }  others: [{z, x, sprite | color, steer, air, damage, pose, fire, name}]
export function render(ctx, W, H, track, view, others, skyOffset) {
  const { segments } = track;
  const base = findSegment(track, view.position);
  const basePercent = (view.position % SEG) / SEG;
  const playerSeg = findSegment(track, view.position + PLAYER_Z);
  const playerPercent = ((view.position + PLAYER_Z) % SEG) / SEG;
  const playerY = lerp(playerSeg.p1.world.y, playerSeg.p2.world.y, playerPercent);

  ctx.imageSmoothingQuality = 'medium'; // mipmaps: distant sprites don't shimmer (resizing the canvas resets this)
  drawBackground(ctx, W, H, track.theme, skyOffset);

  // bucket cars by segment
  for (let n = 0; n < DRAW; n++) segments[(base.index + n) % segments.length].cars.length = 0;
  for (const c of others) {
    if (c.z < view.position || c.z > view.position + DRAW * SEG) continue;
    findSegment(track, c.z).cars.push(c);
  }

  let maxy = H, x = 0, dx = -(base.curve * basePercent);
  // the camera glides over humps and dips, so you see the car ride them
  const camY = playerY - 0.35 * lerp(playerSeg.p1.hump || 0, playerSeg.p2.hump || 0, playerPercent) + 0.35 * (view.air || 0) + CAM_H;
  for (let n = 0; n < DRAW; n++) {
    const seg = segments[(base.index + n) % segments.length];
    seg.fog = Math.exp(-Math.pow(n / DRAW, 2) * 2.5);
    seg.clip = maxy;
    seg.visible = false;
    project(seg.p1, view.playerX * ROAD_W - x, camY, view.position, W, H);
    project(seg.p2, view.playerX * ROAD_W - x - dx, camY, view.position, W, H);
    x += dx; dx += seg.curve;
    if (seg.p1.camera.z <= CAM_DEPTH || seg.p2.screen.y >= seg.p1.screen.y || seg.p2.screen.y >= maxy) continue;
    drawSegment(ctx, W, seg, track.theme, view.position, maxy);
    seg.visible = true;
    maxy = seg.p2.screen.y;
  }

  const playerK = CAM_DEPTH / PLAYER_Z, playerW = CAR_W * playerK * W / 2;
  const playerBy = H * HORIZON - playerK * (playerY - camY) * H / 2;
  if (track.theme.night) drawHeadlights(ctx, W / 2, playerW, H);

  const drawPlayer = () => {
    const bounce = Math.abs(view.playerX) > 1 ? Math.sin(performance.now() / 40) * (view.speed / MAX_SPEED) * 3 : 0;
    const air = view.air || 0, px = playerK * H / 2;
    if (view.smoke) drawSmoke(ctx, view.smoke, W / 2, playerBy, playerW);
    ctx.save();
    ctx.translate(W / 2, playerBy - (air + (view.squat || 0)) * px + (air > 20 ? 0 : bounce));
    ctx.rotate(view.roll || 0);
    drawRacer(ctx, 0, 0, playerW, { ...view, lift: air * px });
    ctx.restore();
  };
  const playerN = Math.floor((view.position + PLAYER_Z) / SEG) - Math.floor(view.position / SEG);

  // sprites + cars back to front, with the player's car at its own depth
  for (let n = DRAW - 1; n > 0; n--) {
    if (n === playerN - 1) drawPlayer();
    const seg = segments[(base.index + n) % segments.length];
    if (seg.p1.camera.z <= CAM_DEPTH) continue;
    const k = seg.p1.screen.scale * W / 2;
    const clipped = (draw, bottom) => {
      if (bottom <= seg.clip) return draw();
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, seg.clip); ctx.clip(); draw(); ctx.restore();
    };
    for (const s of seg.sprites) {
      const cx = seg.p1.screen.x + k * s.offset * ROAD_W;
      if (s.kind === 'rail') clipped(() => drawRail(ctx, seg, s.offset, W), seg.p1.screen.y);
      else clipped(() => drawSprite(ctx, s, cx, seg.p1.screen.y, k), seg.p1.screen.y);
    }
    for (const c of seg.cars) {
      const p = (c.z % SEG) / SEG;
      const sc = lerp(seg.p1.screen.scale, seg.p2.screen.scale, p) * W / 2;
      const cx = lerp(seg.p1.screen.x, seg.p2.screen.x, p) + sc * c.x * ROAD_W;
      const by = lerp(seg.p1.screen.y, seg.p2.screen.y, p) - (c.air || 0) * sc * H / W;
      // a car between you and the camera is see-through, so it can't hide your own car
      const inView = c.z < view.position + PLAYER_Z - 50 && Math.abs(c.x - view.playerX) < 0.45;
      if (inView) ctx.globalAlpha = 0.35;
      clipped(() => (c.sprite ? drawTraffic(ctx, cx, by, sc, c.sprite) : drawRacer(ctx, cx, by, CAR_W * sc, { ...c, lift: (c.air || 0) * sc * H / W })), by);
      ctx.globalAlpha = 1;
    }
  }

  return { playerSeg, playerY };
}

// ---------- minimap ----------
const MAP_AHEAD = 480, MAP_BEHIND = 70; // segments shown (60 segments = 1 second at top speed)
// The road from above with your direction pointing up. dots: [{ z, color }], z along the road.
export function drawMinimap(ctx, W, H, track, z, dots) {
  const { map, segments, finishSeg } = track;
  const at = (zz) => {
    const n = Math.max(0, Math.min(map.length - 2, zz / SEG)), i = Math.floor(n), a = map[i], b = map[i + 1];
    return { x: lerp(a.x, b.x, n - i), y: lerp(a.y, b.y, n - i), a: lerp(a.a, b.a, n - i) };
  };
  const me = at(z), k = H * 0.8 / MAP_AHEAD, sin = Math.sin(-me.a), cos = Math.cos(-me.a);
  const place = (p) => { const x = p.x - me.x, y = p.y - me.y; return [W / 2 + (x * cos - y * sin) * k, H * 0.85 + (x * sin + y * cos) * k]; };
  const from = Math.max(0, Math.floor(z / SEG) - MAP_BEHIND), to = Math.min(finishSeg, Math.floor(z / SEG) + MAP_AHEAD);
  const STEP = 4;
  const line = (a, b, width, color) => {
    ctx.lineWidth = width; ctx.strokeStyle = color; ctx.beginPath();
    for (let n = a; n < b + STEP; n += STEP) ctx.lineTo(...place(map[Math.min(n, b)]));
    ctx.stroke();
  };
  ctx.clearRect(0, 0, W, H);
  ctx.lineCap = ctx.lineJoin = 'round';
  line(from, to, W * 0.075, '#0a1020');
  // white = straight, yellow = bend, red = sharp bend
  const bend = (n) => { const c = Math.abs(segments[n].curve); return c > 4.5 ? '#ff4d4d' : c > 1.5 ? '#ffd23a' : '#ffffff'; };
  for (let n = from; n < to;) {
    let end = n + 1; const color = bend(n);
    while (end < to && bend(end) === color) end++;
    line(n, end, W * 0.042, color);
    n = end;
  }
  if (to === finishSeg) {
    const [x, y] = place(map[finishSeg]), r = W * 0.03;
    for (let i = 0; i < 16; i++) { ctx.fillStyle = (i + (i >> 2)) % 2 ? '#111' : '#fff'; ctx.fillRect(x + (i % 4 - 2) * r, y + ((i >> 2) - 2) * r, r, r); }
  }
  for (const d of dots) {
    if (d.z < from * SEG || d.z > to * SEG) continue;
    const [x, y] = place(at(d.z));
    ctx.beginPath(); ctx.arc(x, y, W * (d.small ? 0.022 : 0.038), 0, 7);
    ctx.fillStyle = d.color; ctx.fill(); ctx.lineWidth = W * 0.012; ctx.strokeStyle = d.small ? '#0a1020' : '#fff'; ctx.stroke();
  }
  const x = W / 2, y = H * 0.85, r = W * 0.055; // you
  ctx.beginPath(); ctx.moveTo(x, y - r * 1.3); ctx.lineTo(x + r, y + r); ctx.lineTo(x, y + r * 0.5); ctx.lineTo(x - r, y + r); ctx.closePath();
  ctx.fillStyle = '#19e3ff'; ctx.fill(); ctx.lineWidth = W * 0.012; ctx.strokeStyle = '#0a1020'; ctx.stroke();
}
