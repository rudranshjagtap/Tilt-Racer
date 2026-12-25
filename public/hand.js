// Webcam hand steering using MediaPipe Hand Landmarker (runs fully in the browser).
// Output: { steer: -1..1, throttle: -1..1, hands: 0|1|2 }
// The tracking itself runs in hand-worker.js, on its own thread. Everything is served locally, so no internet is needed.

const ONE_HAND_LOCK = 35;   // degrees of palm tilt for full steering lock
const WHEEL_LOCK = 40;      // degrees of "steering wheel" rotation for full lock
const DEADZONE = 0.08;
// Wheel mode starts only when both hands are properly in the picture, and stays while both are seen.
const WHEEL_EDGE = 0.02;    // every point of both hands must be at least this far inside the picture
const WHEEL_AFTER = 0.35;   // seconds both hands must be there first
const WHEEL_KEEP = 0.3;     // seconds one hand may drop out before going back to one-hand steering
// Smoothing, in seconds: how long the controls take to follow the hand. It goes by time, so slow tracking doesn't add to the delay.
const FOLLOW_FAST = 0.025, FOLLOW_STEADY = 0.07; // steering: big movements are followed at once, small shakes are smoothed out
const LOST_AFTER = 1.5;     // seconds without any answer from the tracker (camera unplugged, for example) until the hand counts as lost
const FOLLOW_THROTTLE = 0.05, FOLLOW_LOST = 0.2; // gas and brake; and everything when no hand is seen

const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
const dz = (v) => (Math.abs(v) < DEADZONE ? 0 : (v - Math.sign(v) * DEADZONE) / (1 - DEADZONE));

export class HandInput {
  constructor(video, overlay, statusEl) {
    this.video = video; this.overlay = overlay; this.statusEl = statusEl;
    this.state = { steer: 0, throttle: 0, hands: 0 };
    this.target = { steer: 0, throttle: 0 };
    this.running = false;
    this.phase = 'off'; // 'off', 'loading', 'on' (the camera is being read) or 'failed'
    this.ms = 0; // how long the last camera frame took
  }

  // the box changed size: draw the hand at the new size from now on
  resized() { this.size = null; }

  status(t) { if (this.shown !== t) this.statusEl.textContent = this.shown = t; }

  // starts the tracker once; it stays loaded when you switch to the keyboard and back
  loadTracker() {
    return this.loading ??= new Promise((resolve, reject) => {
      const worker = new Worker('hand-worker.js');
      worker.onerror = (e) => reject(new Error(e.message || 'hand-worker.js did not load'));
      worker.onmessage = ({ data }) => (data.ready ? resolve(worker) : reject(new Error(data.error)));
    }).catch((e) => { this.loading = null; throw e; });
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.phase = 'loading';
    const run = this.run = (this.run || 0) + 1;
    try {
      if (!window.isSecureContext) throw new Error('The browser blocks the camera on http:// pages. Open this address with https:// instead.');
      this.status('Loading hand tracker…');
      this.worker = await this.loadTracker();
      if (run !== this.run) return; // switched to the keyboard while loading
      this.status('Starting camera…');
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' }, audio: false });
      if (run !== this.run) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.video.srcObject = stream;
      await this.video.play();
      if (run !== this.run) return;
      this.status('Show your hand to the camera');
      this.loop();
    } catch (e) {
      if (run !== this.run) return;
      this.running = false;
      this.phase = 'failed';
      this.status('Hand tracking failed: ' + e.message);
      console.error(e);
    }
  }

  // turns the webcam off
  stop() {
    this.run = (this.run || 0) + 1;
    this.running = false;
    this.phase = 'off';
    if (this.video.srcObject) this.video.srcObject.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
    this.state = { steer: 0, throttle: 0, hands: 0 };
    this.target = { steer: 0, throttle: 0 };
  }

  // sends the newest camera frame to the tracker, one at a time: a slow frame delays the next one, not the game
  loop() {
    const run = this.run, { video, worker } = this;
    let busy = false, lastT = -1;
    worker.onmessage = ({ data }) => {
      busy = false;
      if (run !== this.run) return;
      if (data.error) { this.phase = 'failed'; this.status('Hand tracking failed: ' + data.error); return; }
      this.phase = 'on';
      this.answered = performance.now();
      this.ms = data.ms;
      this.process(data.hands);
      sendFrame(); // a newer picture may be waiting already
      this.draw(data.hands);
    };
    // only a handle to the picture is passed on; reading its pixels here could make the game wait for the graphics card
    const grab = window.VideoFrame ? async () => new VideoFrame(video) : () => createImageBitmap(video);
    const sendFrame = async () => {
      if (busy || video.readyState < 2 || video.currentTime === lastT) return;
      busy = true; lastT = video.currentTime;
      try {
        const frame = await grab();
        worker.postMessage({ frame, time: performance.now() }, [frame]);
      } catch { busy = false; } // the camera was just turned off
    };
    let last = performance.now();
    const tick = (now) => {
      if (run !== this.run) return;
      requestAnimationFrame(tick);
      sendFrame();
      if (this.state.hands && performance.now() - this.answered > LOST_AFTER * 1000) this.process([]);
      this.follow(Math.max(0, now - last) / 1000); last = now;
    };
    requestAnimationFrame(tick);
  }

  // finger openness: fingertip distance from wrist relative to palm length (~1 = fist, ~2 = open)
  openness(h) {
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const palm = d(h[0], h[9]) || 1e-6;
    return [8, 12, 16, 20].reduce((s, i) => s + d(h[i], h[0]), 0) / 4 / palm;
  }

  // moves the controls towards what the hand shows; runs every drawn frame, so steering is smooth between camera pictures
  follow(dt) {
    const s = this.state, to = this.target, ease = (time) => 1 - Math.exp(-dt / time);
    const gap = Math.min(1, Math.abs(to.steer - s.steer) / 0.3);
    s.steer += (to.steer - s.steer) * ease(s.hands ? FOLLOW_STEADY + (FOLLOW_FAST - FOLLOW_STEADY) * gap : FOLLOW_LOST);
    s.throttle += (to.throttle - s.throttle) * ease(s.hands ? FOLLOW_THROTTLE : FOLLOW_LOST);
  }

  // both hands whole, a similar size, and side by side instead of on top of each other (one hand is sometimes found twice)
  bothInFrame([a, b]) {
    const size = (h) => Math.hypot(h[0].x - h[9].x, h[0].y - h[9].y);
    const whole = (h) => h.every((p) => p.x > WHEEL_EDGE && p.x < 1 - WHEEL_EDGE && p.y > WHEEL_EDGE && p.y < 1 - WHEEL_EDGE);
    const big = Math.max(size(a), size(b)), small = Math.min(size(a), size(b));
    return whole(a) && whole(b) && small > big * 0.5 && Math.abs(a[9].x - b[9].x) > small;
  }

  // decides between one hand and wheel mode; returns the hands to steer with, or null to keep steering as before for a moment
  chooseHands(hands, now) {
    if (!hands.length) { this.bothSince = null; if (this.wheel && now - this.wheelSeen < WHEEL_KEEP * 1000) return null; this.wheel = false; this.lastHand = null; return []; }
    if (hands.length >= 2) {
      if (this.wheel) { this.wheelSeen = now; return hands; }
      if (this.bothInFrame(hands)) {
        this.bothSince ??= now;
        if (now - this.bothSince >= WHEEL_AFTER * 1000) { this.wheel = true; this.wheelSeen = now; return hands; }
      } else this.bothSince = null;
    } else {
      this.bothSince = null;
      if (this.wheel && now - this.wheelSeen < WHEEL_KEEP * 1000) return null;
      this.wheel = false;
    }
    // one hand steers: keep following the same one
    const from = this.lastHand, away = (h) => (from ? Math.hypot(h[9].x - from.x, h[9].y - from.y) : 0);
    const hand = hands.reduce((a, b) => (away(b) < away(a) ? b : a));
    this.lastHand = hand[9];
    return [hand];
  }

  process(found, now = performance.now()) {
    const hands = this.chooseHands(found, now);
    if (!hands) return;
    const aspect = (this.video.videoWidth || 4) / (this.video.videoHeight || 3);
    // mirror x so "right" means the player's right
    const m = hands.map((h) => h.map((p) => ({ x: (1 - p.x) * aspect, y: p.y })));
    let steer = 0, throttle = 0;
    if (m.length >= 2) {
      const [L, R] = m[0][9].x < m[1][9].x ? [m[0], m[1]] : [m[1], m[0]];
      const ang = Math.atan2(R[9].y - L[9].y, R[9].x - L[9].x) * 180 / Math.PI; // right hand lower = turn right
      steer = clamp(ang / WHEEL_LOCK);
      throttle = this.toThrottle((this.openness(m[0]) + this.openness(m[1])) / 2);
    } else if (m.length === 1) {
      const h = m[0];
      const ang = Math.atan2(h[9].x - h[0].x, h[0].y - h[9].y) * 180 / Math.PI; // palm tilted right = positive
      steer = clamp(ang / ONE_HAND_LOCK);
      throttle = this.toThrottle(this.openness(h));
    }
    this.target = { steer: dz(steer), throttle };
    this.state.hands = m.length;
    this.status(m.length === 0 ? 'No hand seen: coasting'
      : `${m.length === 2 ? 'Wheel mode' : found.length > 1 ? 'One hand (show both fully for the wheel)' : 'One hand'} | ${throttle > 0 ? 'GAS' : throttle < 0 ? 'BRAKE' : 'coast'}`);
  }

  toThrottle(o) {
    if (o > 1.55) return 1;      // open hand
    if (o < 1.2) return -1;      // fist
    return 0;
  }

  draw(hands) {
    const c = this.overlay, ctx = c.getContext('2d');
    if (!this.size?.[0]) this.size = [c.clientWidth, c.clientHeight]; // asking for the size makes the browser lay out the page again, so ask once
    if (c.width !== this.size[0]) [c.width, c.height] = this.size;
    ctx.clearRect(0, 0, c.width, c.height);
    const bones = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
    for (const h of hands) {
      ctx.strokeStyle = '#ffd23a'; ctx.lineWidth = 2;
      for (const [a, b] of bones) { ctx.beginPath(); ctx.moveTo(h[a].x * c.width, h[a].y * c.height); ctx.lineTo(h[b].x * c.width, h[b].y * c.height); ctx.stroke(); }
      ctx.fillStyle = '#e8392f';
      for (const p of h) { ctx.beginPath(); ctx.arc(p.x * c.width, p.y * c.height, 2.5, 0, 7); ctx.fill(); }
    }
  }
}
