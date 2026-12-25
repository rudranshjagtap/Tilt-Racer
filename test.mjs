// Run: node test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { buildTrack, findSegment, TRAFFIC, SCENERY, MAX_SPEED, PLAYER_Z } from './public/game.js';
import { newCar, stepCar, collide, trafficZ, damageStage } from './public/physics.js';

const manifest = JSON.parse(fs.readFileSync(new URL('./assets/sprites/manifest.json', import.meta.url)));
for (const c of ['red', 'blue', 'yellow', 'green', 'white', 'purple']) for (const p of ['L2', 'L1', 'C', 'R1', 'R2']) for (const d of ['', '_d1', '_d2']) assert(manifest[`car_${c}_${p}${d}.png`], `car_${c}_${p}${d} missing`);
for (const name of [...TRAFFIC, ...Object.values(SCENERY).map(([n]) => n)]) assert(manifest[name + '.png'], `${name} missing from manifest`);

for (let seed = 1; seed <= 50; seed++) {
  const t = buildTrack(seed, 4000);
  assert.deepStrictEqual(t.traffic, buildTrack(seed, 4000).traffic); // every player must see the same cars
  for (const s of t.segments) for (const sp of s.sprites) assert(sp.kind === 'rail' || SCENERY[sp.kind], `no art for ${sp.kind}`);
}

// a simple driver goes round real tracks flat out: aims for the middle, either drifting through tight bends or lifting off the gas
function drive(seed, canDrift, dt = 1 / 60) {
  const t = buildTrack(seed, 4000), car = newCar();
  const out = { time: 0, offroad: 0, drift: 0, jumps: 0, maxAir: 0, rails: 0 };
  while (car.position < t.finishUnits && out.time < 300) {
    const curve = findSegment(t, car.position + PLAYER_Z + car.speed * 0.25).curve, sp = car.speed / MAX_SPEED;
    const steer = Math.max(-1, Math.min(1, curve * sp * 0.3 - car.playerX * 1.5));
    const tight = Math.abs(curve) * sp * 0.3 > 1.05;
    const hold = tight || (car.drift && Math.abs(curve) * sp * 0.3 > 0.5); // a drift lasts while the brake is held
    const ev = stepCar(car, t, steer, canDrift ? (hold ? -1 : 1) : tight ? 0 : 1, dt);
    for (const k of ['position', 'playerX', 'speed', 'vx', 'air', 'squat', 'yaw']) assert(Number.isFinite(car[k]), k);
    out.time += dt; if (Math.abs(car.playerX) > 1) out.offroad += dt; if (car.drift) out.drift += dt;
    if (ev.landed) out.jumps++; if (ev.railHit) out.rails++; out.maxAir = Math.max(out.maxAir, car.air);
  }
  return out;
}
if (process.env.VERBOSE) console.log('lift, drift');
const sum = { grip: 0, drift: 0 };
for (let seed = 1; seed <= 20; seed++) {
  const a = drive(seed, false), b = drive(seed, true), slow = drive(seed, true, 1 / 30);
  if (process.env.VERBOSE) console.log(seed, JSON.stringify(a), JSON.stringify(b), slow.time.toFixed(1), slow.maxAir.toFixed(0));
  for (const r of [a, b, slow]) { assert(r.time < 200, 'race never ends'); assert(r.jumps < 12, `too bumpy: ${r.jumps} jumps`); assert(r.maxAir < 400, `flew ${r.maxAir}`); }
  assert(Math.abs(slow.time - b.time) < 0.1 * b.time, 'physics depends on frame rate');
  sum.grip += a.time; sum.drift += b.time;
}
assert(sum.drift < sum.grip, 'drifting should beat lifting off the gas');

// traffic: one car, on a straight piece of road
function meet({ x, carSpeed, trafficSpeed, ahead, seconds = 4, steerInto = 0 }) {
  const t = buildTrack(1, 4000, false);
  for (const s of t.segments) { s.curve = 0; s.sprites = []; for (const p of [s.p1, s.p2]) p.world.y = 0; }
  const car = newCar(x), c = { z0: 100 * 200 + PLAYER_Z + ahead, x: 0, speed: trafficSpeed, sprite: 'traffic_van_blue', lag: 0 };
  t.traffic = [c]; car.position = 100 * 200; car.speed = carSpeed;
  let hits = 0, passed = false, time = 0;
  for (; time < seconds; time += 1 / 60) {
    const last = { position: car.position, playerX: car.playerX }, v = car.speed;
    stepCar(car, t, steerInto, 0, 1 / 60); car.speed = Math.min(v, carSpeed);
    if (collide(car, t, last, time, 1 / 60)) hits++;
    if (trafficZ(c, time) > car.position + PLAYER_Z) passed = true;
  }
  return { hits, passed, car };
}
let m = meet({ x: 0, carSpeed: 10000, trafficSpeed: 3000, ahead: 2000 });
assert(m.hits > 0 && m.car.crashes === 1, 'running into a car is a hit');
m = meet({ x: 0.3, carSpeed: 10000, trafficSpeed: 3000, ahead: 2000 });
assert(m.hits === 0 && m.car.crashes === 0, 'passing close by is not a hit');
for (const carSpeed of [0, 1500]) {
  m = meet({ x: 0, carSpeed, trafficSpeed: 5000, ahead: -3000 });
  assert(m.hits === 0 && !m.passed, 'traffic must not drive through you from behind');
}
m = meet({ x: 0.4, carSpeed: 0, trafficSpeed: 5000, ahead: -3000 });
assert(m.hits === 0 && m.passed, 'traffic in another lane overtakes');
// drift feel, on a straight road at speed: the back swings out before the car moves sideways, and letting go settles it
{
  const t = buildTrack(1, 4000, false), car = newCar();
  for (const s of t.segments) { s.curve = 0; s.sprites = []; for (const p of [s.p1, s.p2]) p.world.y = 0; }
  car.speed = 11000; car.position = 20000;
  const log = [], run = (sec, steer, throttle) => { for (let i = 0; i < sec * 60; i++) { stepCar(car, t, steer, throttle, 1 / 60); log.push([car.yaw, car.playerX, car.vx, car.drift]); } };
  run(0.3, 1, -1);
  assert(car.drift === 1 && car.yaw > 0.5 && car.playerX < 0.3, `slides sideways at once: yaw ${car.yaw} x ${car.playerX}`);
  run(0.4, 1, -1); assert(car.yaw > 1);
  assert(car.speed > 0.85 * MAX_SPEED, 'a drift keeps its speed');
  run(0.3, 0, 1); assert(car.drift === 0, 'letting go of the brake ends the drift');
  run(0.7, 0, 1); assert(Math.abs(car.yaw) < 0.12 && Math.abs(car.vx) < 0.1, `does not settle ${car.yaw} ${car.vx}`);
  for (let i = 1; i < log.length; i++) assert(Math.abs(log[i][0] - log[i - 1][0]) < 0.12, 'jerky');
  if (process.env.VERBOSE) console.log('drift', log.filter((_, i) => i % 6 === 0).map((l) => l.slice(0, 3).map((v) => v.toFixed(2)).join('/')).join(' '));
}
// reverse: keep braking after the car has stopped
{
  const t = buildTrack(1, 4000, false), car = newCar();
  for (const s of t.segments) { s.curve = 0; s.sprites = []; for (const p of [s.p1, s.p2]) p.world.y = 0; }
  const run = (sec, steer, throttle) => { for (let i = 0; i < sec * 60; i++) stepCar(car, t, steer, throttle, 1 / 60); };
  car.position = 40000; car.speed = 3000;
  run(0.3, 0, -1); assert(car.speed === 0, `stops first: ${car.speed}`);
  run(2, 0, -1); assert(car.speed < -1500 && car.speed >= -MAX_SPEED / 5 && car.position < 40500, `reverses: ${car.speed}`);
  const x = car.playerX; run(0.5, 1, -1); assert(car.playerX > x && car.yaw < 0, 'backs up towards the side you steer, nose the other way');
  run(0.2, 0, 1); assert(car.speed <= 0); run(1, 0, 1); assert(car.speed > 0, 'gas goes forward again');
  car.speed = -1000; run(2, 0, 0); assert(car.speed === 0, 'rolls to a stop');
  car.speed = 2000; run(4, 0, -0.3); assert(car.speed === 0, 'light braking after the finish never reverses');
  car.position = 300; run(3, 0, -1); assert(car.position === 0, 'cannot back up past the start');
  for (const ahead of [-3000, 2000]) { // backing towards a car behind, and away from one in front
    const c = { z0: 40000 + PLAYER_Z + ahead, x: 0, speed: 3000, sprite: 'traffic_van_blue', lag: 0 }; t.traffic = [c];
    Object.assign(car, newCar(0), { position: 40000 }); let hits = 0;
    for (let time = 0; time < 4; time += 1 / 60) { const last = { position: car.position, playerX: car.playerX }; stepCar(car, t, 0, -1, 1 / 60); if (collide(car, t, last, time, 1 / 60)) hits++; if (ahead < 0) assert(trafficZ(c, time) < car.position + PLAYER_Z, 'traffic drove through'); }
    assert(hits === 0 && car.speed < 0, 'no crash while reversing');
  }
}
// 3 crashes = damaged, 6 = wrecked, and a second touch right after a crash doesn't count
{
  const t = buildTrack(1, 4000, false), stages = [];
  for (const s of t.segments) { s.curve = 0; s.sprites = s.index % 100 ? [] : [{ kind: 'rock', offset: 1.5 }, { kind: 'rock', offset: 1.5 }]; for (const p of [s.p1, s.p2]) p.world.y = 0; }
  const car = newCar();
  for (let i = 1; i <= 7; i++) {
    Object.assign(car, { position: (100 * i - 10) * 200 - PLAYER_Z, playerX: 1.5, vx: 0, speed: 8000, crashWait: 0 });
    for (let k = 0; k < 40; k++) { const last = { position: car.position, playerX: car.playerX }; stepCar(car, t, 0, 1, 1 / 60); collide(car, t, last, 0, 1 / 60); }
    assert.equal(car.crashes, i); stages.push(damageStage(car));
  }
  assert.deepStrictEqual(stages, [0, 0, 1, 1, 1, 2, 2]);
}
// body movement: nose up on the way up a hill, down on the way down, and no jumps between frames
{
  const t = buildTrack(1, 4000, false), h = 200, car = newCar();
  for (const s of t.segments) { s.curve = 0; for (const p of [s.p1, s.p2]) p.world.y = 2000 * Math.sin(Math.PI * Math.max(0, Math.min(1, (p.world.z / 200 - h) / 60))) ** 2; }
  car.speed = 3000; car.position = (h - 5) * 200 - PLAYER_Z;
  const flat = car.slope = 0; let up = 0, down = 0, jump = 0, yawJump = 0;
  while (car.position + PLAYER_Z < (h + 65) * 200) {
    const p = car.pitch, y = car.yaw; car.speed = 3000;
    stepCar(car, t, car.position % 1000 < 500 ? 1 : -1, 0.5, 1 / 60);
    up = Math.max(up, car.pitch); down = Math.min(down, car.pitch); jump = Math.max(jump, Math.abs(car.pitch - p)); yawJump = Math.max(yawJump, Math.abs(car.yaw - y));
  }
  assert(up > flat + 0.1 && down < flat - 0.1, `pitch ${up} ${down}`);
  assert(jump < 0.08 && yawJump < 0.15, `jerky: ${jump} ${yawJump}`);
}
assert(buildTrack(3, 4000, false).traffic.length === 0);
assert.deepStrictEqual(buildTrack(3, 4000, false).segments, buildTrack(3, 4000).segments); // same road with or without traffic
assert.deepStrictEqual([0, 2, 3, 5, 6, 9].map((crashes) => damageStage({ crashes })), [0, 0, 1, 1, 2, 2]);
console.log('ok');
