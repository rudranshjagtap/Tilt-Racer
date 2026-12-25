// Tilt Rush LAN server: serves the game and relays race state between players.
// Run: npm install && npm start   (then open http://localhost:3000)
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const VENDOR = path.join(__dirname, 'node_modules', '@mediapipe', 'tasks-vision');
const THREE = path.join(__dirname, 'node_modules', 'three');
const SPRITES = path.join(__dirname, 'assets', 'sprites');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.task': 'application/octet-stream' };

const handler = (req, res) => {
  // browsers only allow the webcam on localhost or HTTPS, so friends are sent to the HTTPS address
  const host = req.headers.host || '';
  if (secure && !req.socket.encrypted && !/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)) {
    res.writeHead(302, { Location: `https://${host}${req.url}` });
    return res.end();
  }
  let url;
  try { url = decodeURIComponent(req.url.split('?')[0]); } catch { res.writeHead(400); return res.end('bad request'); }
  // /vendor/* is served from node_modules so the game works without internet
  const [root, rel] = url.startsWith('/vendor/mediapipe/') ? [VENDOR, url.slice('/vendor/mediapipe/'.length)]
    : url.startsWith('/vendor/three/') ? [THREE, url.slice('/vendor/three/'.length)]
    : url.startsWith('/sprites/') ? [SPRITES, url.slice('/sprites/'.length)] : [PUBLIC, url === '/' ? 'index.html' : url];
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
};

const wss = new WebSocketServer({ noServer: true });
const onUpgrade = (req, sock, head) => {
  if (req.url.split('?')[0] !== '/ws') return sock.destroy();
  wss.handleUpgrade(req, sock, head, (ws) => wss.emit('connection', ws, req));
};
const players = new Map(); // id -> { ws, name, color, finish, racing }
let race = { state: 'lobby', seed: 0, distance: 3000, traffic: false, startAt: 0 };
let nextId = 1;
let pausedAt = null; // when the host paused the race, or null
const RESUME_MS = 3000; // countdown after a pause, so everyone is ready

// the host is the player on this PC; if nobody plays here, whoever joined first
const isLocal = (address = '') => {
  const ip = address.replace(/^::ffff:/, '');
  return ip === '::1' || ip.startsWith('127.') || Object.values(os.networkInterfaces()).some((list) => (list || []).some((a) => a.address === ip));
};
const hostId = () => { const all = [...players.entries()]; return (all.find(([, p]) => p.local) || all[0] || [null])[0]; };
function resume() {
  if (pausedAt == null) return;
  race.startAt += Date.now() - pausedAt + RESUME_MS;
  pausedAt = null;
  broadcast({ t: 'pause', paused: false, inMs: RESUME_MS });
}
const sendRoster = () => broadcast({ t: 'roster', players: roster(), host: hostId() });

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (msg, except) => { for (const p of players.values()) if (p.ws !== except) send(p.ws, msg); };
const roster = () => [...players.entries()].map(([id, p]) => ({ id, name: p.name, color: p.color, finish: p.finish, racing: p.racing, top: p.top, drift: p.drift }));

const endRaceIfDone = () => { if (![...players.values()].some((p) => p.racing)) { race.state = 'lobby'; pausedAt = null; } };

wss.on('connection', (ws, req) => {
  const id = nextId++, local = isLocal(req.socket.remoteAddress);
  ws.on('error', () => {}); // 'close' follows and cleans up
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || (m.t !== 'hello' && !players.has(id))) return;
    const me = players.get(id);
    switch (m.t) {
      case 'hello':
        // sent again when a player changes their name or colour, so keep their race state
        players.set(id, { finish: null, racing: false, ...me, ws, local, name: String(m.name || 'Player').slice(0, 16), color: String(m.color || '#e33').slice(0, 32) });
        send(ws, { t: 'welcome', id, race: { ...race, inMs: race.startAt - Date.now() } });
        sendRoster();
        break;
      case 'start': // anyone can start a race from the lobby
        if ([...players.values()].some((p) => p.racing)) { send(ws, { t: 'busy' }); return; }
        race = { state: 'racing', seed: m.seed >>> 0, distance: Math.max(500, Math.min(20000, m.distance | 0)), traffic: !!m.traffic, startAt: Date.now() + 4000 };
        for (const p of players.values()) { p.finish = p.top = p.drift = null; p.racing = true; }
        broadcast({ t: 'start', seed: race.seed, distance: race.distance, traffic: race.traffic, inMs: 4000 });
        sendRoster();
        break;
      case 'state': // { z, x, speed, steer, air, damage, pitch, fire }
        if (![m.z, m.x, m.speed, m.steer].every(Number.isFinite)) return;
        broadcast({ t: 'state', id, z: m.z, x: m.x, speed: m.speed, steer: m.steer, air: Number.isFinite(m.air) ? m.air : 0, damage: [1, 2].includes(m.damage) ? m.damage : 0, pitch: Number.isFinite(m.pitch) ? m.pitch : 0, fire: Number.isFinite(m.fire) ? Math.max(0, Math.min(1, m.fire)) : 0 }, ws);
        break;
      case 'finish':
        if (!me.racing || !Number.isFinite(m.time)) return;
        me.finish = m.time; me.racing = false;
        me.top = Number.isFinite(m.top) ? m.top : null; me.drift = Number.isFinite(m.drift) ? m.drift : null; // for the results: km/h and metres
        sendRoster();
        endRaceIfDone();
        break;
      case 'pause': // the host pauses or resumes the race for everyone
        if (id !== hostId() || race.state !== 'racing') return;
        if (!m.paused) resume();
        else if (pausedAt == null) { pausedAt = Date.now(); broadcast({ t: 'pause', paused: true, name: me.name }); }
        break;
      case 'quit': // left the race before the finish line
        if (id === hostId()) resume(); // don't leave the others stuck
        me.racing = false;
        broadcast({ t: 'leave', id });
        sendRoster();
        endRaceIfDone();
        break;
    }
  });
  ws.on('close', () => {
    if (id === hostId()) resume();
    players.delete(id);
    broadcast({ t: 'leave', id });
    sendRoster();
    endRaceIfDone();
  });
});

// ---------- HTTP and HTTPS on one port ----------
let secure = false;

// A certificate made on this PC and kept in .cert, so friends only have to accept the browser's warning once.
async function loadCert() {
  const file = path.join(__dirname, '.cert', 'cert.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.expires > Date.now()) return saved;
  } catch { /* first run */ }
  const expires = Date.now() + 365 * 86400000;
  const pems = await require('selfsigned').generate([{ name: 'commonName', value: 'Tilt Rush' }],
    { algorithm: 'sha256', keyType: 'ec', notAfterDate: new Date(expires) });
  const made = { key: pems.private, cert: pems.cert, expires };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  return made;
}

async function main() {
  const plain = http.createServer(handler).on('upgrade', onUpgrade);
  let tls = null;
  try {
    const { key, cert } = await loadCert();
    tls = https.createServer({ key, cert }, handler).on('upgrade', onUpgrade);
    secure = true;
  } catch (e) {
    console.log(`\nHTTPS is off, so friends can't use their webcam from a link. Run "npm install" and start again.\n  (${e.message.split('\n')[0]})`);
  }

  // the first byte of a connection tells HTTPS (22 = TLS handshake) from plain HTTP
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.setTimeout(10000, () => sock.destroy());
    sock.once('data', (first) => {
      sock.pause();
      sock.setTimeout(0);
      const target = first[0] === 22 ? tls : plain;
      if (!target) return sock.destroy();
      sock.unshift(first);
      target.emit('connection', sock);
      process.nextTick(() => sock.resume());
    });
  });
  server.on('error', (e) => {
    console.log(e.code === 'EADDRINUSE' ? `\nPort ${PORT} is already in use. Is Tilt Rush already running in another window?` : e.message);
    process.exit(1);
  });
  server.listen(PORT, () => {
    console.log(`\nTilt Rush server running.`);
    console.log(`  On this PC:     http://localhost:${PORT}`);
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal)
        console.log(`  Friends open:   ${secure ? 'https' : 'http'}://${a.address}:${PORT}`);
    if (secure) console.log(`\n  Friends will see "Your connection is not private". That is expected here:\n  click Advanced, then Proceed, and allow the camera.`);
    console.log('');
  });
}
main();
