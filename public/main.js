import { buildTrack, findSegment, render, drawMinimap, SEG, MAX_SPEED, M_PER_UNIT, PLAYER_Z, DRAW, loadSprites, warmUp, setCar3D } from './game.js';
import { stepCar, newCar, collide, endDrift, trafficZ, damageStage, WRECKED } from './physics.js';
import { HandInput } from './hand.js';
import { Sound } from './sound.js';

const $ = (id) => document.getElementById(id);
const canvas = $('game'), ctx = canvas.getContext('2d');

// ---------- tuning ----------
const KEY_STEER_RATE = 6;     // keyboard steering: 6 = full lock in 1/6 s

const BACKFIRE_SPEED = 0.45;  // share of top speed above which letting off the gas makes the exhaust spit fire
const DRIFT_FIRE = 0.6;       // flame size while drifting, 0..1
const HAND_LOST_AFTER = 0.3;  // seconds without a hand before the HAND LOST sign shows
const TOP_KMH = 240;          // what the speedometer shows at top speed
const CHECK_STEER = 0.5;      // how far you must steer to tick Left and Right in the hand check, 0..1

// ---------- settings ----------
const saved = JSON.parse(localStorage.getItem('tiltrush') || '{}');
for (const k of ['name', 'color', 'input', 'distance', 'server', 'traffic']) if (saved[k] != null) $('in-' + k).value = saved[k];
const settings = () => {
  const s = { name: $('in-name').value.trim() || 'Rider', color: $('in-color').value, input: $('in-input').value, distance: +$('in-distance').value, server: $('in-server').value.trim(), traffic: $('in-traffic').value };
  localStorage.setItem('tiltrush', JSON.stringify(s));
  return s;
};

// ---------- input ----------
const keys = {};
addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, select')) return; // typing in the lobby
  keys[e.code] = true;
  if (e.code.startsWith('Arrow')) e.preventDefault();
  if (e.code === 'Escape' && !e.repeat) pressEsc();
  if (e.code === 'KeyM' && !e.repeat) toggleMute();
  if (e.code === 'KeyP' && !e.repeat) $('perf').classList.toggle('hidden');
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; }); // a key released in another window never sends keyup
let keySteer = 0;
const sound = new Sound();
const showMute = () => { $('btn-mute').textContent = sound.muted ? 'Sound: off' : 'Sound: on'; };
function toggleMute() { sound.toggleMute(); showMute(); }
$('btn-mute').onclick = toggleMute;
showMute();
const hand = new HandInput($('cam'), $('cam-overlay'), $('cam-status'));
function readInput(dt) {
  const kl = keys.ArrowLeft || keys.KeyA, kr = keys.ArrowRight || keys.KeyD;
  const ku = keys.ArrowUp || keys.KeyW, kd = keys.ArrowDown || keys.KeyS;
  const target = (kr ? 1 : 0) - (kl ? 1 : 0), step = dt * KEY_STEER_RATE;
  keySteer += Math.max(-step, Math.min(step, target - keySteer)); // ease in like a wheel instead of snapping to full lock
  let steer = keySteer, throttle = (ku ? 1 : 0) - (kd ? 1 : 0);
  if ($('in-input').value === 'hand') {
    if (!kl && !kr) steer = Math.abs(keySteer) > Math.abs(hand.state.steer) ? keySteer : hand.state.steer;
    if (!ku && !kd) throttle = hand.state.throttle;
  }
  $('steer-needle').style.left = `${50 + steer * 50}%`;
  return { steer, throttle };
}
function syncInputMode() {
  const isHand = $('in-input').value === 'hand';
  $('cam-box').classList.toggle('hidden', !isHand);
  if (isHand) hand.start(); else hand.stop();
}
$('in-input').addEventListener('change', () => { settings(); syncInputMode(); });
syncInputMode();

// ---------- hand check in the lobby ----------
const CHECKS = [['left', 'Tilt your hand to the left.'], ['right', 'Tilt your hand to the right.'], ['gas', 'Open your hand for gas.'], ['brake', 'Make a fist to brake.']];
const checked = new Set();
function drawHandCheck() {
  const { steer, throttle, hands } = hand.state;
  const on = { left: steer < -CHECK_STEER, right: steer > CHECK_STEER, gas: throttle > 0.5, brake: throttle < -0.5 };
  for (const [name] of CHECKS) {
    const box = document.querySelector(`[data-check="${name}"]`), active = hands > 0 && on[name];
    if (active) checked.add(name);
    box.classList.toggle('on', active);
    box.classList.toggle('done', checked.has(name));
  }
  text('check-tip', hand.phase === 'failed' ? 'The camera is not working. You can pick Keyboard under Advanced.'
    : hand.phase !== 'on' ? 'Starting the camera…'
    : !hands ? 'Hold your palm up to the camera.'
    : CHECKS.find(([name]) => !checked.has(name))?.[1] ?? 'Everything works. You are ready to race!');
}

// the lobby line that shows what is set under Advanced
const showAdvanced = () => { const s = settings(); $('advanced-now').textContent = `(${s.distance / 1000} km, traffic ${s.traffic}, ${s.input === 'hand' ? 'hand' : 'keyboard'} control)`; };
for (const k of ['input', 'distance', 'traffic']) $('in-' + k).addEventListener('change', showAdvanced);
showAdvanced();
if (saved.server) $('advanced').open = true; // another server is set, so Join server is needed

// ---------- networking ----------
let ws = null, myId = null, hostId = null, roster = [];
const remotes = new Map(); // id -> { z, x, speed, t, dispZ, dispX }
function netStatus(t) { $('net-status').textContent = t; }
function connect() {
  const s = settings();
  const host = s.server || location.host;
  if (ws) ws.close();
  remotes.clear();
  netStatus(`Connecting to ${host}…`);
  let sock;
  try { sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${host.replace(/^wss?:\/\/|^https?:\/\//, '').replace(/\/.*$/, '')}/ws`); }
  catch { ws = null; netStatus(`"${host}" is not a valid address. Example: 192.168.1.20:3000`); return; }
  ws = sock;
  // the previous socket's events still arrive after a new one replaced it, so ignore those
  let failed = false;
  sock.onopen = () => { sock.send(JSON.stringify({ t: 'hello', name: s.name, color: s.color })); };
  sock.onclose = () => { if (sock !== ws) return; if (!failed) netStatus('Disconnected: solo mode.'); ws = null; myId = hostId = null; roster = []; remotes.clear(); drawRoster(); resumeRace(0); if (game.state === 'results') showResults(); };
  sock.onerror = () => { if (sock !== ws) return; failed = true; netStatus(`Could not reach ${host}. Is the server running there and the firewall open?`); };
  sock.onmessage = (ev) => {
    if (sock !== ws) return;
    const m = JSON.parse(ev.data);
    if (m.t === 'welcome') { myId = m.id; netStatus(`Connected to ${host}. Anyone can press Start race.`); }
    else if (m.t === 'roster') { roster = m.players; hostId = m.host; drawRoster(); if (game.state === 'results') showResults(); }
    else if (m.t === 'busy') netStatus('A race is still running. Wait for everyone to finish, then press Start race.');
    else if (m.t === 'start') startRace(m.seed, m.distance, m.inMs, m.traffic);
    else if (m.t === 'state') {
      const r = remotes.get(m.id) || { dispZ: m.z, dispX: m.x };
      Object.assign(r, { z: m.z, x: m.x, speed: m.speed, steer: m.steer, air: m.air, damage: m.damage, pitch: m.pitch, fire: m.fire, t: performance.now() });
      remotes.set(m.id, r);
    } else if (m.t === 'pause') { if (m.paused) pauseRace(m.name); else resumeRace(m.inMs); }
    else if (m.t === 'leave') remotes.delete(m.id);
  };
}
const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
function drawRoster() {
  $('roster').innerHTML = '';
  for (const p of roster) {
    const li = document.createElement('li');
    const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = p.color;
    li.append(sw, document.createTextNode(p.name + (p.id === myId ? ' (you)' : '') + (p.id === hostId && roster.length > 1 ? ' (host)' : '')));
    $('roster').append(li);
  }
}
$('btn-connect').onclick = connect;
for (const k of ['name', 'color']) $('in-' + k).addEventListener('change', () => { const s = settings(); send({ t: 'hello', name: s.name, color: s.color }); });
if (location.protocol.startsWith('http') && !saved.server) connect(); // auto-join the server this page came from

// ---------- game state ----------
const game = { state: 'lobby', track: null, ...newCar(), steer: 0, smoke: [], fire: 0, pops: 0, startAt: 0, finishTime: null, skyOffset: 0, lastSend: 0 };

// a race has its own layout: no menus, and the camera in a small box
function setRacing(on) { document.body.classList.toggle('racing', on); hand.resized(); }
addEventListener('resize', () => hand.resized());

function startRace(seed, distance, inMs, traffic) {
  game.race = { seed, distance, traffic }; // for a rematch
  const s = settings();
  game.track = buildTrack(seed, distance, traffic);
  game.finishTime = null; game.skyOffset = 0;
  const idx = Math.max(0, roster.findIndex((p) => p.id === myId));
  Object.assign(game, newCar([0, -0.6, 0.6, -0.3, 0.3][idx % 5]), { smoke: [], fire: 0, pops: 0, gasOn: false, gear: 1, wasDrifting: false, topSpeed: 0, bestDrift: 0 });
  game.startAt = performance.now() + Math.max(0, inMs);
  worst = null;
  game.state = 'countdown';
  game.pause = null; $('paused').classList.add('hidden');
  game.me = s;
  remotes.clear();
  $('lobby').classList.add('hidden'); $('results').classList.add('hidden'); $('hud').classList.remove('hidden');
  setRacing(true);
  buildProgressDots();
}
$('btn-start').onclick = () => {
  const s = settings();
  askForRace({ seed: (Math.random() * 2 ** 32) >>> 0, distance: s.distance, traffic: s.traffic === 'on' });
};
function askForRace({ seed, distance, traffic }) {
  if (ws && ws.readyState === 1) send({ t: 'start', seed, distance, traffic });
  else startRace(seed, distance, 3000, traffic);
}
$('btn-rematch').onclick = () => askForRace(game.race); // the same road again
function toLobby() { game.state = 'lobby'; game.pause = null; $('paused').classList.add('hidden'); $('results').classList.add('hidden'); $('hud').classList.add('hidden'); $('lobby').classList.remove('hidden'); setRacing(false); }
$('btn-back').onclick = toLobby;
function quitRace() {
  if (game.state === 'lobby') return;
  if (game.state === 'countdown' || game.state === 'racing') send({ t: 'quit' });
  toLobby();
}

// ---------- pause ----------
// While paused the race clock stands still. On resume the start time moves forward by the length of the pause,
// so race times, traffic and everyone's finish stay right.
const clock = () => game.pause?.at ?? performance.now();
const inRace = () => ['countdown', 'racing', 'finished'].includes(game.state);
const canPause = () => !ws || myId === hostId;
function pauseRace(name) {
  if (!inRace()) return;
  game.pause = { at: clock(), until: null };
  $('paused-text').textContent = canPause() ? 'Press Esc to carry on.' : `${name} paused the race.`;
  $('btn-resume').classList.toggle('hidden', !canPause());
  $('paused').classList.remove('hidden');
}
function resumeRace(inMs) {
  if (!game.pause) return;
  game.pause.until = performance.now() + inMs;
  $('paused').classList.add('hidden');
}
function endPause() {
  const length = performance.now() - game.pause.at;
  game.startAt += length;
  for (const r of remotes.values()) r.t += length;
  game.pause = null;
}
function togglePause() {
  const paused = !game.pause || game.pause.until != null;
  if (ws) send({ t: 'pause', paused });
  else if (paused) pauseRace(); else resumeRace(3000);
}
let escAt = -Infinity;
function pressEsc() {
  if (!inRace()) return;
  if (canPause()) return togglePause();
  // a friend can't stop the race for everyone, but can leave it
  if (performance.now() - escAt < 3000) return quitRace();
  escAt = performance.now();
  $('hint').textContent = 'Only the host can pause. Press Esc again to leave the race.';
  $('hint').classList.remove('hidden');
  setTimeout(() => $('hint').classList.add('hidden'), 3000);
}
$('btn-resume').onclick = togglePause;
$('btn-leave').onclick = quitRace;

function buildProgressDots() {
  const t = $('progress-track'); t.innerHTML = '';
  game.dots = new Map();
  const mk = (id, color) => { const d = document.createElement('div'); d.className = 'dot'; d.style.background = color; t.append(d); game.dots.set(id, d); };
  for (const p of roster) if (p.id !== myId) mk(p.id, p.color);
  mk('me', game.me.color);
}

function fmtTime(s) { const m = Math.floor(s / 60); return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`; }

const raceStats = () => ({ top: Math.round(game.topSpeed / MAX_SPEED * TOP_KMH), drift: Math.round(game.bestDrift) });
function showResults() {
  $('hud').classList.add('hidden');
  $('results').classList.remove('hidden');
  const list = $('results-list'); list.innerHTML = '';
  const rows = roster.length ? roster : [{ id: 'me', name: game.me.name, color: game.me.color, finish: game.finishTime, ...raceStats() }];
  rows.slice().sort((a, b) => (a.finish ?? 1e9) - (b.finish ?? 1e9)).forEach((p, i) => {
    const mine = p.id === myId || p.id === 'me', done = p.finish != null;
    const tr = document.createElement('tr'), sw = document.createElement('span');
    tr.classList.toggle('me', mine);
    const cells = [done ? i + 1 : '', p.name + (mine ? ' (you)' : ''), done ? fmtTime(p.finish) : p.racing === false ? 'did not finish' : 'still racing…', p.top != null ? `${p.top} km/h` : '-', p.drift != null ? `${p.drift} m` : '-'];
    for (const value of cells) tr.insertCell().textContent = value;
    sw.className = 'sw'; sw.style.background = p.color;
    tr.cells[1].prepend(sw);
    list.append(tr);
  });
  const waiting = rows.some((p) => p.racing);
  $('btn-rematch').disabled = waiting;
  $('rematch-note').textContent = waiting ? 'You can start a rematch when everyone has finished.' : 'Rematch: the same road again. For a new road, go back to the lobby.';
}

// ---------- update ----------
function updateSmoke(dt) {
  for (const p of game.smoke) p.age += dt * 2;
  game.smoke = game.smoke.filter((p) => p.age < 1);
  if (game.drift && !game.air) for (const side of [-1, 1]) game.smoke.push({ x: side + (Math.random() - 0.5) * 0.4, age: 0 });
  if (damageStage(game) === 2 && Math.random() < dt * 14) game.smoke.push({ x: (Math.random() - 0.5) * 0.8, age: 0, dark: true });
}
// Exhaust flames: a steady flame in a drift, and a few loud pops when you let off the gas, shift up or leave a drift
function updateFire(dt, throttle) {
  const speedPct = game.speed / MAX_SPEED, gear = gearAt(game.speed);
  if (throttle > 0.6) game.gasOn = true;
  const letOff = game.gasOn && throttle < 0.15;
  if (letOff) game.gasOn = false;
  if (letOff && speedPct > BACKFIRE_SPEED && !game.drift) game.pops = 3;
  else if (game.wasDrifting && !game.drift && speedPct > BACKFIRE_SPEED) game.pops = 3;
  else if (gear > game.gear && gear > 2 && throttle > 0.3) game.pops = 1;
  game.gear = gear;
  game.wasDrifting = !!game.drift;
  game.popWait = Math.max(0, (game.popWait || 0) - dt);
  if (game.pops && !game.popWait) { // one pop after another
    game.pops--; game.popWait = 0.07 + Math.random() * 0.08;
    game.fire = 0.8 + Math.random() * 0.2;
    sound.pop();
  }
  const steady = game.drift && game.air < 20 ? DRIFT_FIRE * game.bite : 0;
  game.fire = steady + Math.max(0, game.fire - steady) * Math.exp(-11 * dt);
}
function landingDust(strength) {
  for (let i = 0; i < 6 + 10 * strength; i++) game.smoke.push({ x: (Math.random() - 0.5) * 2.6, age: Math.random() * 0.3 });
}
function update(dt) {
  const now = performance.now();
  const t = game.track;
  const { steer, throttle } = readInput(dt);
  game.steer = steer;
  game.throttle = throttle;
  const racing = game.state === 'racing' || game.state === 'finished';
  if (game.state === 'countdown' && now >= game.startAt) game.state = 'racing';

  // remote interpolation
  for (const r of remotes.values()) {
    const pz = r.z + r.speed * Math.min(0.5, (now - r.t) / 1000); // don't guess further than half a second ahead
    r.dispZ += (pz - r.dispZ) * Math.min(1, dt * 10);
    r.dispX += (r.x - r.dispX) * Math.min(1, dt * 10);
    const pose = r.pose ??= { pitch: 0, wheel: 0, spin: 0 };
    r.dispYaw = (r.dispYaw ?? 0) + ((r.steer ?? 0) - (r.dispYaw ?? 0)) * Math.min(1, dt * 12);
    r.dispAir = (r.dispAir ?? 0) + ((r.air ?? 0) - (r.dispAir ?? 0)) * Math.min(1, dt * 14);
    r.dispFire = Math.max(r.fire ?? 0, (r.dispFire ?? 0) * Math.exp(-11 * dt));
    pose.pitch += ((r.pitch ?? 0) - pose.pitch) * Math.min(1, dt * 14);
    pose.wheel = Math.abs(r.dispYaw) > 0.8 ? -Math.sign(r.dispYaw) * 0.3 : r.dispYaw * 0.9;
    pose.spin += Math.min(0.55, r.speed / MAX_SPEED * 190 * dt);
  }
  if (!racing) return;

  const finished = game.state === 'finished';
  const last = { position: game.position, playerX: game.playerX };
  const { landed, railHit } = stepCar(game, t, finished ? 0 : steer, finished ? -0.3 : throttle, dt);
  if (landed) { sound.thump(landed); landingDust(landed); if (landed > 0.5) game.shake = Math.max(game.shake || 0, 0.12); }
  if (railHit) sound.crash(0);
  const playerSeg = findSegment(t, game.position + PLAYER_Z);
  game.skyOffset += playerSeg.curve * game.speed / MAX_SPEED * dt * 0.02;
  updateSmoke(dt);
  updateFire(dt, finished ? 0 : throttle);

  const hit = collide(game, t, last, Math.max(0, (now - game.startAt) / 1000), dt);
  if (hit) { sound.crash(hit); game.shake = Math.max(game.shake || 0, 0.15 + 0.25 * hit); }

  if (!finished) game.topSpeed = Math.max(game.topSpeed, game.speed);
  if (!finished && game.position >= t.finishUnits) {
    game.state = 'finished';
    game.sinceFinish = 0;
    endDrift(game); // the automatic braking after the line would otherwise hold the drift
    game.finishTime = (now - game.startAt) / 1000;
    send({ t: 'finish', time: game.finishTime, ...raceStats() });
    sound.finish();
  }
  if (finished && (game.sinceFinish += dt) > 2.5) { game.state = 'results'; showResults(); }

  if (now - game.lastSend > 50) {
    game.lastSend = now;
    send({ t: 'state', z: game.position + PLAYER_Z, x: game.playerX, speed: game.speed, steer: game.yaw, air: Math.round(game.air), damage: damageStage(game), pitch: +game.pitch.toFixed(3), fire: +game.fire.toFixed(2) });
  }
}

// ---------- draw ----------
const GEARS = 6;
const gearAt = (speed) => Math.min(GEARS, Math.floor(speed / MAX_SPEED * GEARS) + 1);
function text(id, value) { const el = $(id), v = String(value); if (el.textContent !== v) el.textContent = v; }

// every racer in order, with the distance to you
function drawStandings(order, myZ) {
  const list = $('standings');
  list.classList.toggle('hidden', order.length < 2);
  list.replaceChildren(...order.map((o, i) => {
    const li = document.createElement('li'), sw = document.createElement('span'), name = document.createElement('b'), gap = document.createElement('i');
    li.classList.toggle('me', !!o.me);
    sw.style.background = o.color;
    name.textContent = `${i + 1}  ${o.name}`;
    const m = Math.round((o.z - myZ) * M_PER_UNIT);
    gap.textContent = o.finish != null ? fmtTime(o.finish) : o.me ? 'YOU' : `${m > 0 ? '+' : ''}${m} m`;
    li.append(sw, name, gap);
    return li;
  }));
}

// GAS, BRAKE and HAND LOST next to the car, so you never have to look at the camera box
let handSeenAt = 0;
function drawHandSigns() {
  const now = performance.now(), driving = game.state === 'countdown' || game.state === 'racing';
  const show = driving && !game.pause && $('in-input').value === 'hand';
  if (hand.state.hands || !show) handSeenAt = now;
  const byKeyboard = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].some((k) => keys[k]);
  const lost = show && !byKeyboard && now - handSeenAt > HAND_LOST_AFTER * 1000;
  $('hand-lost').classList.toggle('hidden', !lost);
  if (lost) {
    const [title, tip] = hand.phase === 'on' ? ['HAND LOST', 'Show your hand to the camera'] : hand.phase === 'loading' ? ['STARTING CAMERA', 'Use the arrow keys until it is ready'] : ['CAMERA OFF', 'Use the arrow keys'];
    text('hand-lost-title', title); text('hand-lost-tip', tip);
  }
  $('pedal').classList.toggle('hidden', !show || lost);
  const pedal = game.throttle > 0.3 ? 'GAS' : game.throttle < -0.3 ? (game.speed < -50 ? 'REVERSE' : 'BRAKE') : 'COAST';
  if ($('pedal').dataset.pedal !== pedal) $('pedal').dataset.pedal = $('pedal').textContent = pedal;
}

let roadDone = 0; // when the road picture was finished, for the P readout
function draw() {
  const W = canvas.width, H = canvas.height;
  if (!game.track) { // lobby backdrop
    game.track = buildTrack(12345, 4000);
  }
  const t = game.track;
  const now = clock();
  const tt = game.state === 'lobby' ? now / 1000 : Math.max(0, (now - game.startAt) / 1000);
  if (game.state === 'lobby') { game.position = (now / 1000 * MAX_SPEED * 0.3) % (t.finishUnits - DRAW * SEG); game.speed = MAX_SPEED * 0.3; game.playerX = Math.sin(now / 2000) * 0.4; Object.assign(game, { yaw: 0, pitch: 0, dive: 0, lean: 0, wheel: 0, vx: 0, air: 0, squat: 0, smoke: [], crashes: 0, fire: 0 }); }

  const others = [];
  for (const c of t.traffic) others.push({ z: trafficZ(c, tt), x: c.x, sprite: c.sprite });
  if (game.state !== 'lobby') {
    for (const [id, r] of remotes) {
      const p = roster.find((q) => q.id === id);
      others.push({ z: r.dispZ, x: r.dispX, steer: r.dispYaw, air: r.dispAir, damage: r.damage, pose: r.pose, fire: r.dispFire, color: p ? p.color : '#fff', name: p ? p.name : '?' });
    }
  }
  ctx.save();
  if (game.shake > 0 && !game.pause) { ctx.translate((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 8); }
  render(ctx, W, H, t, { position: game.position, playerX: game.playerX, speed: game.speed, steer: game.yaw, air: game.air, squat: game.squat, pose: game, smoke: game.smoke, fire: game.fire, damage: damageStage(game), color: game.state === 'lobby' ? $('in-color').value : game.me.color }, others, game.skyOffset);
  ctx.restore();
  roadDone = performance.now();

  if (game.state === 'lobby') { if ($('in-input').value === 'hand') drawHandCheck(); return; }
  if (game.state === 'results') return; // the race display is hidden
  // HUD
  const speedPct = game.speed / MAX_SPEED;
  text('hud-speed', Math.round(Math.abs(speedPct) * TOP_KMH));
  text('hud-gear', game.speed < -50 ? 'R' : game.speed < 50 ? 'N' : gearAt(game.speed));
  $('gauge-fill').style.strokeDashoffset = 100 - 100 * Math.abs(speedPct);
  $('speed-lines').style.opacity = Math.max(0, (speedPct - 0.75) * 4) * 0.55;
  text('hud-time', fmtTime(game.finishTime ?? Math.max(0, (now - game.startAt) / 1000)));
  text('hud-dist', Math.round(Math.max(0, t.distanceM - game.position * M_PER_UNIT)));

  const stage = damageStage(game);
  $('condition').dataset.stage = stage;
  text('condition-text', ['PERFECT', 'DAMAGED', 'WRECKED'][stage]);
  $('condition-fill').style.width = `${100 * Math.max(0, 1 - game.crashes / WRECKED)}%`;

  const myZ = game.position + PLAYER_Z;
  const order = [{ me: true, name: game.me.name, color: game.me.color, z: myZ, finish: game.finishTime }];
  for (const [id, r] of remotes) {
    const p = roster.find((q) => q.id === id);
    order.push({ name: p?.name ?? '?', color: p?.color ?? '#fff', z: r.dispZ, finish: p?.finish ?? null });
  }
  order.sort((a, b) => (a.finish ?? Infinity) - (b.finish ?? Infinity) || b.z - a.z); // finish times decide once someone is over the line
  const rank = order.findIndex((o) => o.me) + 1;
  text('hud-pos', rank);
  text('hud-ord', ['ST', 'ND', 'RD'][rank - 1] ?? 'TH');
  text('hud-of', `/${order.length}`);
  if (now - (game.lastStandings ?? 0) > 250) { game.lastStandings = now; drawStandings(order, myZ); }

  const pct = (z) => `${Math.max(0, Math.min(100, (z - PLAYER_Z) / t.finishUnits * 100))}%`;
  if (game.dots) {
    game.dots.get('me').style.left = $('progress-fill').style.width = pct(myZ);
    for (const [id, r] of remotes) { const d = game.dots.get(id); if (d) d.style.left = pct(r.dispZ); }
  }
  const map = $('minimap'), size = Math.round(map.clientWidth * devicePixelRatio);
  if (map.width !== size) map.width = map.height = size;
  drawMinimap(map.getContext('2d'), size, size, t, myZ, [...t.traffic.map((c) => ({ z: trafficZ(c, tt), color: '#9fb0c0', small: true })), ...order.filter((o) => !o.me).reverse()]);
  if (game.drift) game.driftM = (game.driftM || 0) + game.speed * M_PER_UNIT * Math.min(0.05, (now - (game.lastDraw ?? now)) / 1000);
  else game.driftM = 0;
  if (game.state === 'racing') game.bestDrift = Math.max(game.bestDrift, game.driftM);
  game.lastDraw = now;
  $('drift').classList.toggle('hidden', !game.drift);
  if (game.drift) text('drift-m', `${Math.round(game.driftM)} m`);
  drawHandSigns();
  const banner = $('banner');
  if (game.pause) banner.textContent = game.pause.until ? Math.max(1, Math.ceil((game.pause.until - performance.now()) / 1000)) : '';
  else if (game.state === 'countdown') banner.textContent = Math.max(1, Math.ceil((game.startAt - now) / 1000));
  else if (game.state === 'racing' && now - game.startAt < 800) banner.textContent = 'GO!';
  else if (game.state === 'finished' || game.state === 'results') banner.textContent = 'FINISH';
  else banner.textContent = '';
}

function resize() {
  // render at reduced resolution for speed, CSS scales it up
  const scale = Math.min(1, 960 / innerWidth);
  canvas.width = Math.round(innerWidth * scale);
  canvas.height = Math.round(innerHeight * scale);
}
addEventListener('resize', resize); resize();

function playSounds() {
  const driving = !game.pause && (game.state === 'countdown' || game.state === 'racing' || game.state === 'finished');
  sound.update({ on: driving, speed: Math.abs(game.speed) / MAX_SPEED, throttle: game.state === 'finished' ? 0 : game.drift ? 0.6 : game.speed < 0 ? -game.throttle : game.throttle, offroad: Math.abs(game.playerX) > 1 && !game.air, drift: driving && !!game.drift && !game.air });
  const count = game.state === 'countdown' ? Math.max(1, Math.ceil((game.startAt - clock()) / 1000)) : 0;
  if (count !== game.lastCount) {
    if (count > 0) sound.beep(); else if (game.state === 'racing') sound.go();
    game.lastCount = count;
  }
}

// P shows how smoothly the game runs, and the worst freeze of the race with where the time went.
// "outside" = not spent in the game's own code: another program, the browser or the graphics card.
const spent = { driving: 0, road: 0, car: 0, panels: 0 }; // ms in the last frame
let worst = null;
function noteFreeze(gap) { // the gap before this frame belongs to the work done in the frame before it
  if (game.state !== 'racing' || game.pause || document.hidden || gap > 5000 || (worst && gap <= worst.gap)) return;
  const own = Object.values(spent).reduce((a, b) => a + b, 0);
  worst = { gap, at: (performance.now() - game.startAt) / 1000, parts: { ...spent, outside: Math.max(0, gap - Math.max(own, 16)) } };
  const parts = Object.entries(worst.parts).map(([k, v]) => `${k} ${Math.round(v)}`).join(', ');
  text('perf-worst', `worst this race: ${Math.round(gap)} ms at ${fmtTime(worst.at)} (${parts})`);
}
const perf = { since: 0, frames: 0, gap: 0, work: 0 };
function showPerf(now, gap, work) {
  perf.frames++; perf.gap = Math.max(perf.gap, gap); perf.work = Math.max(perf.work, work);
  if (now - perf.since < 2000) return;
  text('perf-now', `${Math.round(perf.frames * 1000 / (now - perf.since))} fps | longest freeze ${Math.round(perf.gap)} ms | game ${Math.round(perf.work)} ms | hand tracking ${Math.round(hand.ms)} ms`);
  Object.assign(perf, { since: now, frames: 0, gap: 0, work: 0 });
}

let last = performance.now();
let slow = 0; // seconds of low frame rate in a row
function frame(now) {
  const started = performance.now();
  const real = (now - last) / 1000, dt = Math.min(0.05, real); last = now;
  // under 20 frames a second for 3 s: this PC can't keep up, so go back to the lighter car pictures
  if (game.state === 'racing' && real < 0.5 && !location.search.includes('3d=always')) {
    slow = real > 0.05 ? slow + real : 0;
    if (slow > 3) setCar3D(null);
  }
  noteFreeze(real * 1000);
  if (game.shake > 0 && !game.pause) game.shake -= dt;
  spent.car = 0;
  if (game.pause?.until && performance.now() >= game.pause.until) endPause();
  if (!game.pause) update(dt);
  playSounds();
  const drove = performance.now();
  draw();
  spent.driving = drove - started; spent.road = roadDone - drove - spent.car; spent.panels = performance.now() - roadDone;
  showPerf(now, real * 1000, performance.now() - started);
  requestAnimationFrame(frame);
}

// the 3D car is optional: without it (no three.js installed, or no WebGL) the game uses the car pictures
const load3D = import('./car3d.js').then((m) => m.loadCar3D()).then((drawCar) => setCar3D((...args) => { // timed for the P readout
  const t = performance.now(), pipes = drawCar(...args);
  spent.car += performance.now() - t;
  return pipes;
}), (err) => console.warn('No 3D car, using pictures:', err.message));

Promise.all([loadSprites((p) => { $('load-bar').value = p; }), load3D]).then(() => {
  warmUp(ctx);
  $('loading').classList.add('hidden');
  $('btn-start').disabled = false;
  requestAnimationFrame(frame);
}, (err) => { $('loading').textContent = `Could not load the artwork (${err.message}). Reload the page to try again.`; });
