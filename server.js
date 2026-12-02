// Sıcak Patates / Bomba Kaçışı — sunucu (server-authoritative)
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules/three')));
app.use(express.static(path.join(__dirname, 'public'), { etag: false, lastModified: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-store') }));

// ---------- Sabitler ----------
const MAP = require('./map.json');
const W = MAP.W, H = MAP.H;
const R = 16;                 // oyuncu yarıçapı
const SPEED = 200;            // px/sn
const BOOST = 1.3;            // bombayı verenin hız çarpanı
const TICK = 30;              // sunucu tick/sn
const TASK_REDUCE = 10;       // görev başına düşen süre (sn)
const TASK_RANGE = 60;         // E ile panel açma mesafesi
const TASK_TIMEOUT = 35000;    // panel açık kalma süresi (ms)
const MAX_TASKS = 3;
const GIVE_BACK_BLOCK = 2000; // alan kişi geri veremez (ms)
const GIVER_IMMUNE = 1500;   // veren kişi dokunulmaz + hızlı (ms)
const INTERMISSION = 3000;
const END_DELAY = 8000;
const MIN_PLAYERS = 2, MAX_PLAYERS = 10;
// Bombalı oyuncunun güçleri
const HOLDER_SPEED = 1.08;  // pasif hız bonusu
const DASH_MULT = 2.4;      // atılma hız çarpanı
const DASH_TIME = 350;      // atılma süresi (ms)
const DASH_CD = 5000;       // bekleme süresi (ms)

// Engeller ve doğuş noktaları map.json içinde (istemci aynı dosyayı çizer)
const OBSTACLES = MAP.obstacles;
const SPAWNS = MAP.spawns;

const rooms = new Map();
const rand = (a, b) => a + Math.random() * (b - a);
const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

// ---------- Fizik ----------
function pushOut(p) {
  p.x = Math.max(R, Math.min(W - R, p.x));
  p.y = Math.max(R, Math.min(H - R, p.y));
  for (const o of OBSTACLES) {
    const cx = Math.max(o.x, Math.min(p.x, o.x + o.w));
    const cy = Math.max(o.y, Math.min(p.y, o.y + o.h));
    let dx = p.x - cx, dy = p.y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < R * R) {
      if (d2 === 0) { p.y = o.y - R; continue; }
      const d = Math.sqrt(d2);
      p.x = cx + (dx / d) * R; p.y = cy + (dy / d) * R;
    }
  }
}
function insideObstacle(x, y, m) {
  return OBSTACLES.some(o => x > o.x - m && x < o.x + o.w + m && y > o.y - m && y < o.y + o.h + m);
}

// ---------- Oda yardımcıları ----------
function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c; do { c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); } while (rooms.has(c));
  return c;
}
function cleanName(n) { n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 14); return n || 'Oyuncu' + Math.floor(rand(10, 99)); }
function newPlayer(id, name, bot = false) {
  return { id, name, bot, ai: { dir: 0, next: 0, chk: 0, lx: 0, ly: 0, wander: 0, wd: 0 }, x: W / 2, y: H / 2, input: { u: 0, d: 0, l: 0, r: 0 }, taskSess: null, alive: true,
    face: [0, 1], dashDir: [0, 0], dashUntil: 0, dashReadyAt: 0, boostUntil: 0, immuneUntil: 0, noBackUntil: 0, lastGiver: null };
}
const alivePlayers = (room) => [...room.players.values()].filter(p => p.alive);
const emit = (room, type, extra = {}) => io.to(room.code).emit('event', { type, ...extra });

function lobbyInfo(room) {
  return { v: 8, code: room.code, host: room.host, bombTime: room.bombTime, phase: room.phase,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, bot: p.bot })) };
}
const sendLobby = (room) => io.to(room.code).emit('lobby', lobbyInfo(room));

function spawnTask(room) {
  for (let i = 0; i < 50; i++) {
    const x = rand(70, W - 70), y = rand(70, H - 70);
    if (insideObstacle(x, y, 40)) continue;
    if (room.tasks.some(t => Math.hypot(t.x - x, t.y - y) < 250)) continue;
    room.tasks.push({ id: ++room.taskSeq, x: Math.round(x), y: Math.round(y), kind: Math.random() < 0.5 ? 'fuse' : 'terminal' });
    return;
  }
}

// ---------- Oyun akışı ----------
function startGame(room) {
  room.tasks = [];
  for (const p of room.players.values()) { p.alive = true; p.lastGiver = null; }
  for (let i = 0; i < MAX_TASKS; i++) spawnTask(room);
  room.round = 0; room.winner = null;
  startRound(room);
}
// ---------- Görev oturumları (Among Us tarzı mini oyunlar) ----------
// Görevler ortaktır: herkes (bombalı dahil) aynı görevleri yapabilir, biri bitirince sayaçtan 10 sn düşer.
// Panel açıkken oyuncu hareket edemez; bomba ona geçerse görev yarıda kalır.
const TASK_MIN_MS = { terminal: 1500, fuse: 4000 };   // çok hızlı gönderimleri reddetmek için
function startTask(room, p, now) {
  if (p.taskSess || room.phase !== 'playing' || !p.alive) return { ok: false, reason: 'Şu an görev yapılamaz' };
  let t = null, td = 1e9;
  for (const k of room.tasks) { const d = Math.hypot(k.x - p.x, k.y - p.y); if (d <= TASK_RANGE && d < td) { td = d; t = k; } }
  if (!t) return { ok: false, reason: 'Yakında görev yok' };
  if (t.busyBy) return { ok: false, reason: 'Görevi şu an başkası yapıyor' };
  const sess = { taskId: t.id, kind: t.kind, startedAt: now, expect: null };
  let payload;
  if (t.kind === 'terminal') { sess.expect = String(Math.floor(1000 + Math.random() * 9000)); payload = { code: sess.expect }; }
  else { sess.expect = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8]).slice(0, 5); payload = { seq: sess.expect }; }
  t.busyBy = p.id; p.taskSess = sess; p.input = { u: 0, d: 0, l: 0, r: 0 };
  return { ok: true, payload: { id: t.id, kind: t.kind, limit: TASK_TIMEOUT / 1000, ...payload } };
}
function endTask(room, p, reason) {
  if (!p.taskSess) return;
  const t = room.tasks.find(k => k.id === p.taskSess.taskId);
  if (t && t.busyBy === p.id) t.busyBy = null;
  p.taskSess = null;
  if (reason) io.to(p.id).emit('taskCancel', { reason });
}
function finishTask(room, p) {
  const t = room.tasks.find(k => k.id === p.taskSess.taskId);
  p.taskSess = null; if (!t) return;
  room.timer = Math.max(0, room.timer - TASK_REDUCE);
  room.tasks = room.tasks.filter(k => k.id !== t.id);
  spawnTask(room);
  emit(room, 'task', { by: p.name, x: t.x, y: t.y });
}

function startRound(room) {
  const alive = alivePlayers(room);
  const spots = shuffle(SPAWNS.slice());
  alive.forEach((p, i) => {
    [p.x, p.y] = spots[i % spots.length];
    endTask(room, p, 'Yeni tur başladı'); p.input = { u: 0, d: 0, l: 0, r: 0 };
    p.boostUntil = p.immuneUntil = p.noBackUntil = 0; p.lastGiver = null; p.dashUntil = 0; p.dashReadyAt = 0;
  });
  room.holder = alive[Math.floor(Math.random() * alive.length)].id;
  room.timer = room.bombTime;
  room.round++;
  room.phase = 'intermission';
  room.phaseUntil = Date.now() + INTERMISSION;
  emit(room, 'round', { holder: room.holder, round: room.round });
}
function endGame(room, winner) {
  for (const q of room.players.values()) endTask(room, q, 'Oyun bitti');
  room.phase = 'ended';
  room.winner = winner ? winner.name : null;
  room.phaseUntil = Date.now() + END_DELAY;
  emit(room, 'winner', { name: room.winner });
}
function explode(room) {
  const h = room.players.get(room.holder);
  if (!h) return;
  endTask(room, h); h.alive = false;
  emit(room, 'explode', { x: h.x, y: h.y, name: h.name, id: h.id });
  const alive = alivePlayers(room);
  if (alive.length <= 1) endGame(room, alive[0]);
  else startRound(room);
}
function passBomb(room, giver, taker, now) {
  room.holder = taker.id;
  giver.boostUntil = now + GIVER_IMMUNE; giver.immuneUntil = now + GIVER_IMMUNE;
  taker.lastGiver = giver.id; taker.noBackUntil = now + GIVE_BACK_BLOCK;
  endTask(room, taker, 'Bomba sana geçti! Görev yarıda kaldı');
  giver.dashUntil = 0; taker.dashUntil = 0; taker.dashReadyAt = now + 1500;
  emit(room, 'transfer', { from: giver.id, to: taker.id });
}

// ---------- Bot yapay zekası ----------
const BOT_NAMES = ['Ali', 'Ayşe', 'Mert', 'Zeynep', 'Can', 'Elif', 'Deniz', 'Burak', 'Selin', 'Ege'];
const DIRS = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]]
  .map(([x, y]) => { const l = Math.hypot(x, y); return [x / l, y / l, x, y]; });
const ZERO = () => ({ u: 0, d: 0, l: 0, r: 0 });
const blocked = (x, y) => x < R + 4 || y < R + 4 || x > W - R - 4 || y > H - R - 4 || insideObstacle(x, y, R + 2);
function setDir(p, i) {
  const d = DIRS[i]; p.ai.dir = i;
  p.input = { u: d[3] < 0 ? 1 : 0, d: d[3] > 0 ? 1 : 0, l: d[2] < 0 ? 1 : 0, r: d[2] > 0 ? 1 : 0 };
}
function steer(p, dx, dy) {
  const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
  let best = 0, bs = -9;
  DIRS.forEach((d, i) => {
    let sc = d[0] * dx + d[1] * dy;
    if (blocked(p.x + d[0] * 35, p.y + d[1] * 35)) sc -= 2;
    else if (blocked(p.x + d[0] * 70, p.y + d[1] * 70)) sc -= .6;
    if (i === p.ai.dir) sc += .15;
    if (sc > bs) { bs = sc; best = i; }
  });
  setDir(p, best);
}
function botThink(room, p, now) {
  if (now < p.ai.next) return;
  p.ai.next = now + 120 + Math.random() * 80;
  const a = p.ai;
  // takılma tespiti
  if (now > a.chk) {
    const moving = p.input.u || p.input.d || p.input.l || p.input.r;
    if (moving && Math.hypot(p.x - a.lx, p.y - a.ly) < 6) { a.wander = now + 600; a.wd = Math.floor(Math.random() * 8); }
    a.chk = now + 500; a.lx = p.x; a.ly = p.y;
  }
  if (now < a.wander) { setDir(p, a.wd); return; }
  const holder = room.players.get(room.holder);
  if (p === holder) {
    let best = null, bd = 1e9;
    for (const q of alivePlayers(room)) {
      if (q === p || now < q.immuneUntil) continue;
      if (p.lastGiver === q.id && now < p.noBackUntil) continue;
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < bd) { bd = d; best = q; }
    }
    if (best) { steer(p, best.x - p.x, best.y - p.y); if (bd > 70 && bd < 260) tryDash(room, p, now); }
    else p.input = ZERO();
    return;
  }
  const hd = holder ? Math.hypot(holder.x - p.x, holder.y - p.y) : 1e9;
  if (p.taskSess) { if (hd < 170) endTask(room, p); else { p.input = ZERO(); return; } }
  if (hd < 230) { steer(p, p.x - holder.x, p.y - holder.y); return; }
  let t = null, td = 1e9;
  for (const k of room.tasks) { const d = Math.hypot(k.x - p.x, k.y - p.y); if (d < td) { td = d; t = k; } }
  if (!t) { p.input = ZERO(); return; }
  if (td <= TASK_RANGE - 15) { p.input = ZERO(); const r = startTask(room, p, now); if (r.ok) p.taskSess.botDoneAt = now + 3500 + Math.random() * 2500; return; }
  steer(p, t.x - p.x, t.y - p.y);
}

function tryDash(room, p, now) {
  if (room.phase !== 'playing' || room.holder !== p.id || !p.alive || p.taskSess) return;
  if (now < p.dashReadyAt) return;
  const ix = p.input.r - p.input.l, iy = p.input.d - p.input.u;
  p.dashDir = (ix || iy) ? [ix, iy] : p.face.slice();   // tuş yoksa son bakılan yöne
  p.dashUntil = now + DASH_TIME; p.dashReadyAt = now + DASH_CD;
  emit(room, 'dash', { id: p.id });
}

function tickRoom(room, dt) {
  const now = Date.now();
  if (room.phase === 'intermission') {
    if (now >= room.phaseUntil) {
      room.phase = 'playing';
      const h = room.players.get(room.holder); if (h) h.noBackUntil = now; // ilk saniye serbest
    }
  } else if (room.phase === 'ended') {
    if (now >= room.phaseUntil) { room.phase = 'lobby'; for (const p of room.players.values()) p.alive = true; sendLobby(room); }
  } else if (room.phase === 'playing') {
    const alive = alivePlayers(room);
    for (const p of alive) if (p.bot) botThink(room, p, now);
    // hareket
    for (const p of alive) {
      const dashing = p.id === room.holder && now < p.dashUntil;
      let dx = p.input.r - p.input.l, dy = p.input.d - p.input.u;
      if (dashing) [dx, dy] = p.dashDir;
      else if (dx || dy) { const l = Math.hypot(dx, dy); p.face = [dx / l, dy / l]; }
      if (p.taskSess) { dx = 0; dy = 0; }   // panel açıkken yerinde durur
      p.moving = dx !== 0 || dy !== 0;
      if (p.moving) {
        const len = Math.hypot(dx, dy);
        let mult = now < p.boostUntil ? BOOST : 1;
        if (p.id === room.holder) mult = now < p.dashUntil ? DASH_MULT : HOLDER_SPEED;
        const sp = SPEED * mult * dt;
        p.x += (dx / len) * sp; p.y += (dy / len) * sp;
        pushOut(p);
      }
    }
    // oyuncu-oyuncu itişme yok (hızlı tag oyunu); sadece bomba devri
    const holder = room.players.get(room.holder);
    // görev oturumları: uzaklaşma, zaman aşımı, bot otomatik bitirme
    for (const p of alive) {
      const ss = p.taskSess; if (!ss) continue;
      const t = room.tasks.find(k => k.id === ss.taskId);
      if (!t || Math.hypot(t.x - p.x, t.y - p.y) > TASK_RANGE + 40) { endTask(room, p, 'Görevden uzaklaştın'); continue; }
      if (now - ss.startedAt > TASK_TIMEOUT) { endTask(room, p, 'Süre doldu'); continue; }
      if (p.bot && now >= ss.botDoneAt) finishTask(room, p);
    }
    // bomba devri
    if (holder && holder.alive) {
      for (const q of alive) {
        if (q === holder) continue;
        if (Math.hypot(q.x - holder.x, q.y - holder.y) > R * 2 + 2) continue;
        if (now < q.immuneUntil) continue;
        if (holder.lastGiver === q.id && now < holder.noBackUntil) continue;
        passBomb(room, holder, q, now);
        break;
      }
    }
    // sayaç
    room.timer -= dt;
    if (room.timer <= 0) { room.timer = 0; explode(room); }
  }
  broadcast(room, now);
}

function broadcast(room, now) {
  io.to(room.code).emit('state', {
    phase: room.phase, timer: +room.timer.toFixed(2), bombTime: room.bombTime, round: room.round,
    holder: room.holder, winner: room.winner, wait: Math.max(0, (room.phaseUntil - now) / 1000),
    tasks: room.tasks.map(t => ({ id: t.id, x: t.x, y: t.y, kind: t.kind, b: !!t.busyBy })),
    players: [...room.players.values()].map(p => ({
      id: p.id, n: p.name, x: Math.round(p.x), y: Math.round(p.y), a: p.alive,
      ds: now < p.dashUntil, dc: +Math.max(0, (p.dashReadyAt - now) / 1000).toFixed(1),
      boost: now < p.boostUntil, imm: now < p.immuneUntil, tp: p.taskSess ? 1 : 0,
    })),
  });
}

setInterval(() => {
  for (const room of rooms.values()) if (room.phase !== 'lobby') tickRoom(room, 1 / TICK);
}, 1000 / TICK);

// ---------- Socket.io ----------
function leaveRoom(socket) {
  const room = rooms.get(socket.data.room);
  if (!room) return;
  const p = room.players.get(socket.id);
  if (p) endTask(room, p);
  room.players.delete(socket.id);
  socket.leave(room.code);
  socket.data.room = null;
  const humans = [...room.players.values()].filter(q => !q.bot);
  if (humans.length === 0) { rooms.delete(room.code); return; }
  if (room.host === socket.id) room.host = humans[0].id;
  if (room.phase === 'playing' || room.phase === 'intermission') {
    const alive = alivePlayers(room);
    if (alive.length <= 1) return endGame(room, alive[0]);
    if (room.holder === socket.id) {
      room.holder = alive[Math.floor(Math.random() * alive.length)].id;
      emit(room, 'round', { holder: room.holder, round: room.round });
    }
  }
  sendLobby(room);
}

io.on('connection', (socket) => {
  const join = (room, name, cb) => {
    room.players.set(socket.id, newPlayer(socket.id, cleanName(name)));
    socket.join(room.code); socket.data.room = room.code;
    cb({ ok: true, id: socket.id, code: room.code, map: { ...MAP, R } });
    sendLobby(room);
  };
  socket.on('create', ({ name } = {}, cb = () => {}) => {
    const code = makeCode();
    const room = { code, host: socket.id, players: new Map(), phase: 'lobby', bombTime: 90, tasks: [], taskSeq: 0, botSeq: 0,
      timer: 90, holder: null, round: 0, winner: null, phaseUntil: 0 };
    rooms.set(code, room); join(room, name, cb);
  });
  socket.on('join', ({ name, code } = {}, cb = () => {}) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return cb({ ok: false, error: 'Oda bulunamadı. Kodu kontrol et.' });
    if (room.phase !== 'lobby') return cb({ ok: false, error: 'Oyun başlamış. Bitmesini bekle.' });
    if (room.players.size >= MAX_PLAYERS) return cb({ ok: false, error: 'Oda dolu (en fazla 10 oyuncu).' });
    join(room, name, cb);
  });
  socket.on('settings', ({ bombTime } = {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    room.bombTime = Math.max(20, Math.min(300, parseInt(bombTime) || 90));
    sendLobby(room);
  });
  socket.on('start', (_, cb = () => {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    if (room.players.size < MIN_PLAYERS) return cb({ ok: false, error: 'En az 2 oyuncu gerekli.' });
    startGame(room); cb({ ok: true });
  });
  socket.on('addBot', (_, cb = () => {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    if (room.players.size >= MAX_PLAYERS) return cb({ ok: false, error: 'Oda dolu (en fazla 10 oyuncu).' });
    const id = `bot-${room.code}-${++room.botSeq}`;
    const used = new Set([...room.players.values()].map(p => p.name));
    const nm = 'Bot ' + (BOT_NAMES.find(n => !used.has('Bot ' + n)) || room.botSeq);
    room.players.set(id, newPlayer(id, nm, true));
    sendLobby(room); cb({ ok: true });
  });
  socket.on('removeBot', () => {
    const room = rooms.get(socket.data.room);
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    const bots = [...room.players.values()].filter(p => p.bot);
    if (bots.length) { room.players.delete(bots[bots.length - 1].id); sendLobby(room); }
  });
  socket.on('input', (k = {}) => {
    const p = rooms.get(socket.data.room)?.players.get(socket.id);
    if (p) p.input = { u: k.u ? 1 : 0, d: k.d ? 1 : 0, l: k.l ? 1 : 0, r: k.r ? 1 : 0 };
  });
  socket.on('dash', () => {
    const room = rooms.get(socket.data.room);
    const p = room?.players.get(socket.id);
    if (p) tryDash(room, p, Date.now());
  });
  socket.on('taskStart', () => {
    const room = rooms.get(socket.data.room), p = room?.players.get(socket.id); if (!p) return;
    const r = startTask(room, p, Date.now());
    if (r.ok) socket.emit('taskStart', r.payload); else socket.emit('taskDeny', { reason: r.reason });
  });
  socket.on('taskSubmit', (ans) => {
    const room = rooms.get(socket.data.room), p = room?.players.get(socket.id), ss = p?.taskSess; if (!ss) return;
    const ok = Date.now() - ss.startedAt >= TASK_MIN_MS[ss.kind] && JSON.stringify(ans) === JSON.stringify(ss.expect);
    if (ok) { finishTask(room, p); socket.emit('taskResult', { ok: true }); } else socket.emit('taskResult', { ok: false });
  });
  socket.on('taskCancel', () => {
    const room = rooms.get(socket.data.room), p = room?.players.get(socket.id); if (p) endTask(room, p);
  });
  socket.on('leave', () => leaveRoom(socket));
  socket.on('disconnect', () => leaveRoom(socket));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Oyun hazır: http://localhost:${PORT}`));
