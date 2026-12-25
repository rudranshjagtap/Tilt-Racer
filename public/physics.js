// How the player's car moves: grip, drifting, crashes, and leaving the ground over sharp crests.
// Pure functions with no drawing or input, so test.mjs can drive the car without a browser.
import { findSegment, SEG, MAX_SPEED, PLAYER_Z, CAR_HALF, ROAD_W, SOLID, trafficWidth } from './game.js';

// ---------- tuning ----------
export const ACCEL = MAX_SPEED / 5, BRAKE = MAX_SPEED, COAST = MAX_SPEED / 5;
const REVERSE_MAX = MAX_SPEED / 5, REVERSE_ACCEL = MAX_SPEED / 6;
const REVERSE_WAIT = 0.25;     // seconds standing still with the brake held before the car backs up
export const OFFROAD_DECEL = MAX_SPEED / 2, OFFROAD_LIMIT = MAX_SPEED / 4;
const CENTRIFUGAL = 0.18;      // how hard bends push the car outwards
const TURN = 2;                // sideways speed at full steering (road half-widths per second)
const TOP_SPEED_TURN = 0.65;   // share of that left at top speed: less twitchy
const CENTRE_SOFT = 0.35;      // at top speed small steering movements count this much less, so a shaky hand doesn't make the car weave
const GRIP = 20, DIRT_GRIP = 5, AIR_GRIP = 1; // how fast the car follows the wheel: lower = more slide

// Drift, modelled on PhoneRacer: turn and hold the brake. The back swings out first, then the car
// carves round the bend; letting go of the brake straightens it out.
const DRIFT_MIN_SPEED = 0.4, DRIFT_END_SPEED = 0.25; // share of top speed
const DRIFT_MIN_STEER = 0.3;   // steering needed to start one
const DRIFT_RELEASE = 0.15;    // seconds the brake may be off before the drift ends (a hand can flicker)
const DRIFT_GRIP = 3.5;        // low: the car keeps its momentum and changes direction slowly
const DRIFT_BASE = 0.15, DRIFT_STEER = 0.6;  // drifting towards the inside = base + steer * this; steer the other way to run wide
const DRIFT_HOLD_BEND = 0.67;   // how much of a bend's outward push a full drift cancels
const DRIFT_BUILD = 2;         // how fast a drift bites: 2 = fully after half a second
const DRIFT_SPEED = 0.92, DRIFT_SPEED_RATE = MAX_SPEED * 0.22; // speed settles towards this share of top speed
const DRIFT_ANGLE = 0.55, DRIFT_ANGLE_STEER = 0.85, DRIFT_ANGLE_RATE = 2.7; // how far the back hangs out, and how fast it gets there
const RECOVER = 0.7;           // seconds of calmer steering after a drift

const GRAVITY = 11000;         // world units / s^2
const KICK = 1;                // how strongly crests throw the car up
const JUMP_MAX = 2900;         // fastest take-off
const AIR_MAX = 400;           // lift fades out up to this height, so steep hills don't launch the car into orbit
const SPRING = 400, DAMPING = 24; // suspension: more damping = less bouncing

// how the car body moves on screen (looks only, no effect on speed or grip)
const YAW_SPRING = 500, YAW_DAMPING = 42;    // how the nose follows the wheel: quick, and without swinging past it
const SETTLE_SPRING = 70, SETTLE_DAMPING = 12, SETTLE_GRIP = 12; // the same just after a drift: gentle
const DRIFT_YAW_SPRING = 150, DRIFT_YAW_DAMPING = 20; // the same in a drift: quicker
const PITCH_SPRING = 260, PITCH_DAMPING = 22; // how fast the car tips with the road
const PITCH_EXAGGERATE = 1.3, PITCH_UP = 0.3, PITCH_DOWN = 0.24; // radians

const FORGIVE = 0.85;          // hitboxes are this much narrower than the cars look
const TOUCH = 120;             // distance at which bumpers meet
const KEEP_BEHIND = 150;       // traffic never gets closer than this from behind
const CLEAR_HEIGHT = 380;      // jump higher than this and you clear a car
export const DENTED = 3, WRECKED = 6; // crashes until the car looks damaged, then wrecked
const CRASH_GAP = 1;           // seconds before the next crash counts, so one accident isn't counted twice

export const newCar = (playerX = 0) => ({
  position: 0, playerX, speed: 0,
  vx: 0,                       // sideways speed from steering
  drift: 0, driftIdle: 0,      // drift direction: -1, 0 or 1; seconds since the brake was let go
  stopped: 0,                  // seconds standing still with the brake held
  bite: 0, driftYaw: 0,        // how far the drift has built up, 0..1, and the angle it aims for
  recover: 0,                  // seconds of calm steering left after a drift
  yaw: 0, yawV: 0,             // how far the car is turned on screen: 0.5 = steering, more = sliding (1 = 0.45 radians)
  pitch: 0, pitchV: 0,         // nose up (+) or down (-), radians
  dive: 0, lean: 0,            // body tipping on its springs: under gas and brake, and in turns
  wheel: 0, spin: 0,           // front wheel angle and wheel rotation, radians
  slope: 0, air: 0, airV: 0,   // road slope under the car, height above the road
  squat: 0, squatV: 0,         // body movement on the suspension
  onRail: false,
  crashes: 0, crashWait: 0,    // crashes so far, and seconds until another one can count
});

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// road slope at z, blended between segments so the ride is smooth
export function slopeAt(track, z) {
  const at = (zz) => { const s = findSegment(track, zz); return (s.p2.world.y - s.p1.world.y) / SEG; };
  const a = z - SEG / 2, p = (((a % SEG) + SEG) % SEG) / SEG;
  return at(a) * (1 - p) + at(a + SEG) * p;
}

function moveBody(car, steer, throttle, speedPct, dt) {
  const ease = (rate) => 1 - Math.exp(-rate * dt);
  const moving = Math.min(1, Math.abs(speedPct) * 4);
  const way = car.speed < 0 ? -1 : 1; // backing up to the right points the nose to the left

  // the harder you steer in a drift, the further the back slides out
  const out = car.drift ? car.drift * (DRIFT_ANGLE + DRIFT_ANGLE_STEER * clamp(steer * car.drift, -0.3, 1)) : 0;
  if (car.drift) car.driftYaw += clamp(out - car.driftYaw, -DRIFT_ANGLE_RATE * dt, DRIFT_ANGLE_RATE * dt);
  const yaw = car.drift ? car.driftYaw : steer * way * 0.5 * moving * (1 - 0.75 * car.recover / RECOVER);
  const settling = car.recover / RECOVER, mix = (a, b) => a + (b - a) * settling;
  const [spring, damping] = car.drift ? [DRIFT_YAW_SPRING, DRIFT_YAW_DAMPING] : [mix(YAW_SPRING, SETTLE_SPRING), mix(YAW_DAMPING, SETTLE_DAMPING)];
  car.yawV += ((yaw - car.yaw) * spring - car.yawV * damping) * dt;
  car.yaw += car.yawV * dt;

  // on the ground the car tips with the road; in the air the nose follows its path up and then down
  const rise = car.air > 20 ? car.slope + 0.5 * car.airV / Math.max(car.speed, MAX_SPEED / 4) : car.slope;
  const pitch = clamp(Math.atan(rise) * PITCH_EXAGGERATE, -PITCH_DOWN, PITCH_UP);
  car.pitchV += ((pitch - car.pitch) * PITCH_SPRING - car.pitchV * PITCH_DAMPING) * dt;
  car.pitch += car.pitchV * dt;

  const push = car.air > 20 ? 0 : throttle > 0 ? 0.02 * throttle * (1 - speedPct * 0.7) : 0.045 * throttle * moving;
  car.dive += (push - car.dive) * ease(8);
  car.lean += (car.vx * (car.drift ? 0.035 : 0.025) - car.lean) * ease(7);
  // in a slide the front wheels point back towards the road
  car.wheel += ((car.drift ? -car.drift * 0.3 : steer * 0.45) - car.wheel) * ease(14);
  car.spin = (car.spin + Math.min(0.55, car.speed / MAX_SPEED * 190 * dt)) % (Math.PI * 2); // capped, or fast wheels look like they turn backwards
}

export function endDrift(car) { if (car.drift) { car.drift = 0; car.recover = RECOVER; } }

// Moves the car by dt seconds. Returns what happened: { landed: 0..1, railHit: bool }
export function stepCar(car, track, steer, throttle, dt) {
  const events = { landed: 0, railHit: false };
  car.crashWait = Math.max(0, car.crashWait - dt);
  const seg = findSegment(track, car.position + PLAYER_Z);
  const speedPct = car.speed / MAX_SPEED;
  const flying = car.air > 20;
  const offroad = Math.abs(car.playerX) > 1;

  // drifting: brake while turning at speed, and keep the brake held
  if (!car.drift) {
    if (!flying && !offroad && speedPct > DRIFT_MIN_SPEED && throttle < -0.3 && Math.abs(steer) > DRIFT_MIN_STEER) {
      car.drift = Math.sign(steer); car.driftIdle = 0; car.driftYaw = car.drift * DRIFT_ANGLE;
    }
  } else {
    car.driftIdle = throttle < -0.1 ? 0 : car.driftIdle + dt;
    if (car.driftIdle > DRIFT_RELEASE || speedPct < DRIFT_END_SPEED || Math.abs(car.playerX) > 1.1) endDrift(car);
  }
  car.bite = clamp(car.bite + (car.drift ? DRIFT_BUILD : -1 / RECOVER) * dt, 0, 1);
  car.recover = car.drift ? 0 : Math.max(0, car.recover - dt);

  // turning: the car needs a moment to follow the wheel, and steers better at medium speed than flat out
  const authority = TURN * Math.min(1, Math.abs(speedPct) * 1.5);
  const fast = clamp((speedPct - 0.5) * 2, 0, 1); // 0 up to half of top speed, 1 flat out
  const calm = (1 - (1 - TOP_SPEED_TURN) * fast) * (1 - CENTRE_SOFT * fast * (1 - Math.abs(steer)));
  const want = authority * (car.drift
    ? car.drift * (DRIFT_BASE + DRIFT_STEER * steer * car.drift) * (0.3 + 0.7 * car.bite) // the path follows once the back is out
    : steer * calm * (1 - 0.75 * car.recover / RECOVER));
  const grip = flying ? AIR_GRIP : car.drift ? DRIFT_GRIP : offroad ? DIRT_GRIP : GRIP + (SETTLE_GRIP - GRIP) * car.recover / RECOVER;
  car.vx += (want - car.vx) * (1 - Math.exp(-grip * dt));
  const lastX = car.playerX;
  const push = TURN * speedPct * speedPct * seg.curve * CENTRIFUGAL; // bends carry the car outwards
  car.playerX += (car.vx - push * (1 - DRIFT_HOLD_BEND * Math.min(1, car.bite * 2.5))) * dt;

  // gas and brake do nothing while the wheels are off the ground
  if (!flying) {
    if (car.drift) car.speed += clamp(MAX_SPEED * DRIFT_SPEED - car.speed, -DRIFT_SPEED_RATE * dt, DRIFT_SPEED_RATE * dt);
    else if (throttle > 0) car.speed = car.speed < 0 ? Math.min(0, car.speed + BRAKE * throttle * dt) : car.speed + ACCEL * throttle * dt;
    else if (throttle < 0 && car.speed > 0) car.speed = Math.max(0, car.speed + BRAKE * throttle * dt);
    else if (throttle < -0.5) { // a firm brake at a standstill: reverse (the light braking after the finish line is not enough)
      car.stopped += dt;
      if (car.stopped > REVERSE_WAIT) car.speed += REVERSE_ACCEL * throttle * dt;
    } else car.speed -= Math.sign(car.speed) * Math.min(Math.abs(car.speed), COAST * dt);
    if (car.speed > 0 || throttle >= 0) car.stopped = 0;
    if (offroad && car.speed > OFFROAD_LIMIT) car.speed -= OFFROAD_DECEL * dt;
  }
  car.speed = clamp(car.speed, -REVERSE_MAX, MAX_SPEED);

  // guard rails are solid from the road side
  const rail = seg.sprites.find((s) => s.kind === 'rail');
  let touching = false;
  if (rail) {
    const side = Math.sign(rail.offset), edge = Math.abs(rail.offset), limit = edge - CAR_HALF;
    if (lastX * side <= edge && car.playerX * side > limit) {
      car.playerX = limit * side; car.vx = 0; car.drift = 0;
      touching = true;
    }
  }
  events.railHit = touching && !car.onRail;
  if (events.railHit && speedPct > 0.4) countCrash(car);
  car.onRail = touching;
  car.playerX = clamp(car.playerX, -3, 3);

  car.position += car.speed * dt;
  if (car.position < 0) { car.position = 0; car.speed = 0; } // the road starts here

  // vertical: when the road drops away faster than gravity pulls, the car flies
  const slope = slopeAt(track, car.position + PLAYER_Z);
  const lift = (car.slope - slope) * car.speed * KICK; // upward speed relative to the road gained this step
  car.slope = slope;
  const wasFlying = car.air > 20;
  car.airV = Math.min(JUMP_MAX, car.airV + lift * Math.max(0, 1 - car.air / AIR_MAX) - GRAVITY * dt);
  car.air += car.airV * dt;
  if (car.air <= 0) {
    if (wasFlying) { events.landed = clamp(-car.airV / JUMP_MAX, 0.1, 1); car.squatV += car.airV * 0.45; car.airV *= -0.25; }
    else { car.squatV += lift * 0.2; car.airV = 0; }
    car.air = 0;
  }
  car.squatV += (-SPRING * car.squat - DAMPING * car.squatV) * dt;
  car.squat = clamp(car.squat + car.squatV * dt, -70, 50);

  moveBody(car, steer, car.drift ? 0 : throttle, speedPct, dt);
  return events;
}

export const damageStage = (car) => (car.crashes >= WRECKED ? 2 : car.crashes >= DENTED ? 1 : 0);
function countCrash(car) {
  if (!car.crashWait) car.crashes++;
  car.crashWait = CRASH_GAP;
}

// where a traffic car is, `time` seconds after the start
export const trafficZ = (c, time) => c.z0 + c.speed * time - c.lag;

// Roadside objects and traffic. Call after stepCar with the car's position and playerX from before it.
// Returns the strength of the hit, 0..1 (0 = no hit).
export function collide(car, track, last, time, dt) {
  let hit = 0;
  const speedPct = car.speed / MAX_SPEED;

  if (Math.abs(car.playerX) > 1 && car.air < CLEAR_HEIGHT) {
    // check every segment passed in this step, so nothing is skipped at low frame rates
    for (let z = last.position + PLAYER_Z; ; z += SEG) {
      const end = z >= car.position + PLAYER_Z;
      for (const s of findSegment(track, Math.min(z, car.position + PLAYER_Z)).sprites) {
        const reach = CAR_HALF * FORGIVE + SOLID[s.kind]; // NaN for things you can drive through
        if (!(Math.abs(car.playerX - s.offset) < reach)) continue;
        if (car.speed > MAX_SPEED / 6) { hit = Math.max(hit, speedPct); countCrash(car); }
        car.speed = Math.min(car.speed, MAX_SPEED / 6);
        car.playerX = s.offset - Math.sign(s.offset) * reach; // pushed back towards the road
        car.vx = 0;
      }
      if (end) break;
    }
  }

  const lastZ = last.position + PLAYER_Z;
  for (const c of track.traffic) {
    let rel = trafficZ(c, time) - (car.position + PLAYER_Z); // > 0 = ahead of you
    const lastRel = c.seen == null ? rel : c.seen - lastZ;
    const reach = (CAR_HALF + trafficWidth(c.sprite) / ROAD_W / 2) * FORGIVE;
    if (Math.abs(car.playerX - c.x) < reach) {
      if (lastRel >= TOUCH && rel < TOUCH && car.air < CLEAR_HEIGHT) { // you ran into the back of it
        const closing = Math.max(0, car.speed - c.speed) / MAX_SPEED;
        hit = Math.max(hit, closing, 0.1); countCrash(car);
        car.speed = Math.min(car.speed, c.speed * 0.6);
        car.position = trafficZ(c, time) - PLAYER_Z - TOUCH;
        car.drift = 0;
      } else if (lastRel > -KEEP_BEHIND && lastRel < TOUCH && car.air < CLEAR_HEIGHT) { // alongside: cars push apart sideways
        const side = Math.sign(last.playerX - c.x) || 1;
        if (car.vx * side < -0.2) { hit = Math.max(hit, 0.15); countCrash(car); }
        car.playerX = c.x + side * reach; car.vx = side * 0.3; car.drift = 0;
      } else if (lastRel <= -KEEP_BEHIND && rel > -1000) { // it is behind you: it brakes instead of driving through
        c.lag += Math.max(0, c.speed - car.speed * 0.9) * dt;
        c.lag += Math.max(0, trafficZ(c, time) - (car.position + PLAYER_Z) + KEEP_BEHIND);
      }
    }
    c.seen = trafficZ(c, time);
  }
  return hit;
}
