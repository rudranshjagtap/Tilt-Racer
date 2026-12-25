// All sound is synthesised with Web Audio, so there are no audio files to load.
const GEARS = 5;

export class Sound {
  constructor() {
    this.muted = localStorage.getItem('tiltrush-muted') === '1';
    this.lastCrash = 0;
    // browsers keep audio off until the player clicks or presses something
    for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => this.unlock());
  }

  unlock() {
    if (!this.ctx) this.build();
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  build() {
    const ctx = this.ctx = new AudioContext();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.5;
    this.master.connect(ctx.createDynamicsCompressor()).connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    // engine: two detuned saws and a square an octave down, through a filter that opens with the gas
    this.engineGain = ctx.createGain(); this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter(); this.engineFilter.type = 'lowpass'; this.engineFilter.frequency.value = 400;
    this.engineFilter.connect(this.engineGain).connect(this.master);
    this.oscs = [['sawtooth', 1, 0.5], ['sawtooth', 1.01, 0.4], ['square', 0.5, 0.45]].map(([type, ratio, level]) => {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = type; osc.frequency.value = 50 * ratio; g.gain.value = level;
      osc.connect(g).connect(this.engineFilter); osc.start();
      return { osc, ratio };
    });
    this.wind = this.noiseLoop('bandpass', 900);
    this.dirt = this.noiseLoop('lowpass', 220); // grass, sand or snow under the wheels
    this.tyres = this.noiseLoop('bandpass', 1500, 9); // tyre squeal in a drift
  }

  noiseLoop(type, freq, q = 1) {
    const src = this.ctx.createBufferSource(), filter = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    src.buffer = this.noise; src.loop = true; filter.type = type; filter.frequency.value = freq; filter.Q.value = q; g.gain.value = 0;
    src.connect(filter).connect(g).connect(this.master); src.start();
    return g.gain;
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem('tiltrush-muted', this.muted ? '1' : '0');
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.5, this.ctx.currentTime, 0.02);
    return this.muted;
  }

  // called every frame; speed is 0..1, throttle -1..1
  update({ on, speed, throttle, offroad, drift }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, set = (param, v, lag = 0.06) => param.setTargetAtTime(v, t, lag);
    const gear = Math.min(GEARS - 1, Math.floor(speed * GEARS));
    const revs = speed * GEARS - gear; // 0..1 within the gear
    const pitch = 48 + (gear ? 45 : 0) + gear * 9 + revs * (gear ? 55 : 90);
    const gas = Math.max(0, throttle);
    for (const { osc, ratio } of this.oscs) set(osc.frequency, pitch * ratio);
    set(this.engineFilter.frequency, 300 + pitch * 4 + gas * 700);
    set(this.engineGain.gain, on ? 0.16 + gas * 0.12 : 0);
    set(this.wind, on ? speed * speed * 0.12 : 0);
    set(this.tyres, drift ? 0.6 : 0);
    set(this.dirt, on && offroad ? Math.min(1, speed * 3) * 0.9 : 0);
  }

  // strength 0..1
  crash(strength) {
    if (!this.ctx || this.ctx.currentTime - this.lastCrash < 0.3) return; // one hit can last several frames
    const ctx = this.ctx, t = this.lastCrash = ctx.currentTime, level = 0.4 + 0.6 * Math.min(1, strength);
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = this.noise; filter.type = 'lowpass';
    filter.frequency.setValueAtTime(3500, t); filter.frequency.exponentialRampToValueAtTime(200, t + 0.4);
    g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    src.connect(filter).connect(g).connect(this.master); src.start(t, Math.random()); src.stop(t + 0.5);
    this.tone(110, 0.25, level, 'sine', 0, 40);
  }

  // the exhaust spitting fire
  pop() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime, src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = this.noise; filter.type = 'lowpass'; filter.frequency.value = 1400 + Math.random() * 800;
    g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    src.connect(filter).connect(g).connect(this.master); src.start(t, Math.random()); src.stop(t + 0.1);
    this.tone(130, 0.09, 0.35, 'sine', 0, 50);
  }

  // landing after a jump, strength 0..1
  thump(strength) { this.tone(90, 0.18, 0.3 + 0.5 * strength, 'sine', 0, 35); }

  tone(freq, length, level, type = 'square', delay = 0, endFreq = freq) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay, osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t); osc.frequency.exponentialRampToValueAtTime(endFreq, t + length);
    g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.001, t + length);
    osc.connect(g).connect(this.master); osc.start(t); osc.stop(t + length);
  }

  beep() { this.tone(440, 0.18, 0.2); }
  go() { this.tone(880, 0.5, 0.25); }
  finish() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, i === 3 ? 0.7 : 0.2, 0.2, 'square', i * 0.13)); }
}
