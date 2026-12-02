// Sıcak Patates — istemci (sadece girdi gönderir ve sunucu durumunu çizer)
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const socket = io();
const $ = (id) => document.getElementById(id);
const glCv = $('gl'), ovCv = $('ov'), octx = ovCv.getContext('2d');

let myId = null, map = null, host = null, state = null, lobby = null;
const disp = new Map();      // yumuşatılmış pozisyonlar
let particles = [], flashes = [], ready = false, sceneReady = null;

const show = (id) => { document.querySelectorAll('.screen').forEach(s => s.classList.remove('active')); $(id).classList.add('active'); };
const hueOf = (id) => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const colorOf = (id) => `hsl(${hueOf(id)} 70% 58%)`;

// ---------- Menü / Lobi ----------
function entered(res, errEl) {
  if (!res.ok) { errEl.textContent = res.error; return; }
  myId = res.id; map = res.map; errEl.textContent = '';
  sceneReady = buildScene(map).then(() => true);
  $('roomCode').textContent = res.code;
  show('lobby');
}
$('btnCreate').onclick = () => { initAudio(); socket.emit('create', { name: $('nick').value }, r => entered(r, $('menuErr'))); };
$('btnJoin').onclick = () => { initAudio(); socket.emit('join', { name: $('nick').value, code: $('code').value }, r => entered(r, $('menuErr'))); };
$('btnLeave').onclick = () => { socket.emit('leave'); state = null; show('menu'); };
$('btnStart').onclick = () => socket.emit('start', null, r => { if (!r.ok) $('lobbyErr').textContent = r.error; });
$('btnAddBot').onclick = () => {
  $('lobbyErr').textContent = '';
  socket.timeout(1500).emit('addBot', null, (err, r) => {
    if (err) $('lobbyErr').textContent = 'Sunucu eski sürüm. Terminalde Ctrl+C yapıp npm start komutunu yeniden çalıştır.';
    else if (!r.ok) $('lobbyErr').textContent = r.error;
  });
};
$('btnRemBot').onclick = () => socket.emit('removeBot');
$('bombTime').onchange = (e) => socket.emit('settings', { bombTime: e.target.value });

socket.on('lobby', (l) => {
  lobby = l; host = l.host; state = null;
  $('ver').textContent = 'sürüm ' + (l.v || 1);
  if (!$('game').classList.contains('active') && !$('lobby').classList.contains('active')) return;
  show('lobby');
  $('roomCode').textContent = l.code;
  $('plist').innerHTML = '';
  l.players.forEach(p => {
    const li = document.createElement('li');
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = colorOf(p.id);
    const nm = document.createElement('span'); nm.textContent = (p.bot ? '🤖 ' : '') + p.name + (p.id === myId ? ' (sen)' : '');
    li.append(dot, nm);
    if (p.id === l.host) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'host'; li.append(t); }
    $('plist').append(li);
  });
  const isHost = l.host === myId;
  $('hostBox').classList.toggle('hidden', !isHost);
  $('waitMsg').classList.toggle('hidden', isHost);
  if (isHost) $('bombTime').value = l.bombTime;
});

// ---------- Oyun durumu ----------
socket.on('state', (s) => {
  state = s;
  if (!$('game').classList.contains('active')) show('game');
  for (const p of s.players) {
    const d = disp.get(p.id);
    if (!d) disp.set(p.id, { x: p.x, y: p.y });
  }
});
socket.on('event', (e) => {
  if (e.type === 'transfer') { beep(520, .12, 'square'); beep(780, .12, 'square', .08); shake = Math.max(shake, 8); }
  if (e.type === 'task') { beep(880, .15, 'sine'); beep(1320, .2, 'sine', .1); spark(e.x, e.y, '#3fe0c5', 18); }
  if (e.type === 'explode') { boom(); spark(e.x, e.y, '#ff8a1f', 70); if (ready) onExplode(e); }
  if (e.type === 'dash') { beep(180, .25, 'sawtooth', 0, .1); beep(360, .2, 'square', .03, .05); }
  if (e.type === 'round') beep(300, .25, 'sawtooth');
  if (e.type === 'winner') { [523, 659, 784, 1046].forEach((f, i) => beep(f, .25, 'triangle', i * .12)); }
});

// ---------- Girdi ----------
let toastT = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 1400);
}
const keys = { u: 0, d: 0, l: 0, r: 0 };
const KEYMAP = { KeyW: 'u', ArrowUp: 'u', KeyS: 'd', ArrowDown: 'd', KeyA: 'l', ArrowLeft: 'l', KeyD: 'r', ArrowRight: 'r' };
function setKey(code, v) {
  if (code === 'KeyE') { if (v) requestTask(); return; }
  if (code === 'Space') {
    if (!v) return;
    const me = state && state.players.find(p => p.id === myId);
    if (state && state.phase !== 'playing') return;
    if (me && state && me.id !== state.holder) toast('Atılma sadece bombayı taşırken çalışır');
    else if (me && me.dc > 0) toast(`Atılma ${me.dc.toFixed(1)} sn sonra hazır`);
    socket.emit('dash');
    return;
  }
  const k = KEYMAP[code]; if (!k || keys[k] === v) return;
  keys[k] = v; socket.emit('input', keys);
}
addEventListener('keydown', (e) => { if (!$('game').classList.contains('active') || taskOpen) return; if (KEYMAP[e.code] || e.code === 'KeyE' || e.code === 'Space') e.preventDefault(); if (!e.repeat) setKey(e.code, 1); });
addEventListener('keyup', (e) => { if ($('game').classList.contains('active') && !taskOpen) setKey(e.code, 0); });
addEventListener('blur', () => { for (const k in keys) keys[k] = 0; socket.emit('input', keys); });

// ---------- Ses ----------
let ac = null, nextTick = 0;
function initAudio() {
  try { if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); }
  catch (e) { ac = null; }
}
function beep(f, dur, type = 'sine', delay = 0, vol = .08) {
  if (!ac) return;
  const t = ac.currentTime + delay, o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur);
}
function boom() {
  if (!ac) return;
  const len = ac.sampleRate * .7, buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
  const s = ac.createBufferSource(), g = ac.createGain(); s.buffer = buf; g.gain.value = .5;
  s.connect(g).connect(ac.destination); s.start();
}
function tickSound(t) {
  if (!ac || t > 30) return;
  const now = ac.currentTime;
  if (now < nextTick) return;
  const gap = t > 15 ? .8 : t > 8 ? .5 : t > 4 ? .3 : .15;
  beep(t > 8 ? 700 : 1000, .06, 'square', 0, .05);
  nextTick = now + gap;
}

// ---------- Parçacıklar ----------
function spark(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.28, v = 60 + Math.random() * 260;
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, color });
  }
}

// ---------- 3B model yükleme ----------
const MODEL_FILES = { floor: 'floor-tile', ice: 'ice-slab', wall: 'partition', door: 'door-set', table: 'boardroom-table',
  park: 'car-park', bay: 'structure-bay', display: 'docking-display', tree: 'cone-tree', sign: 'aisle-sign', clip: 'clipboard' };
const models = {}, matCache = new Map();
const METAL = /steel|hardware|gold|frame|trim|lever/, GLOW = /downlight|led|lamp|beacon|guidance|alert|lens/;
// FBX Phong materyallerini PBR (Standard) materyale çevir: yansıma, gölge ve parlama için
function upgrade(m, key) {
  if (m.isMeshStandardMaterial) return m;
  const id = m.uuid + key; if (matCache.has(id)) return matCache.get(id);
  const n = (m.name || '').toLowerCase();
  const s = new THREE.MeshStandardMaterial({ name: m.name, color: m.color.clone(), roughness: .62, metalness: 0, side: THREE.DoubleSide });
  if (METAL.test(n)) { s.metalness = .85; s.roughness = .32; }
  if (/glass/.test(n)) { s.transparent = true; s.opacity = .3; s.roughness = .08; s.metalness = .2; }
  if (GLOW.test(n)) { s.emissive = s.color.clone(); s.emissiveIntensity = 1.8; }
  if (/screen/.test(n)) { s.emissive = new THREE.Color(0x0b3a52); s.emissiveIntensity = 1.2; s.roughness = .1; }
  if (key === 'floor') { s.color.multiplyScalar(.55); s.roughness = .34; s.metalness = .25; }
  if (key === 'ice') { s.color.multiply(new THREE.Color(.8, .95, 1.25)); s.roughness = .28; s.metalness = .3; }
  matCache.set(id, s); return s;
}
function prep(o, k) {
  o.traverse(m => { if (m.isMesh) { m.castShadow = m.receiveShadow = true; m.material = Array.isArray(m.material) ? m.material.map(x => upgrade(x, k)) : upgrade(m.material, k); } });
  o.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(o), c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3());
  models[k] = { obj: o, cx: c.x, cy: c.y, cz: c.z, minY: b.min.y, size: s };
}
const modelsP = (async () => {
  const L = new FBXLoader();
  await Promise.all(Object.entries(MODEL_FILES).map(([k, f]) => new Promise((res, rej) => L.load(`/assets/${f}.fbx`, o => { prep(o, k); res(); }, undefined, rej))));
  const g = new THREE.Group();
  models.bay.obj.traverse(m => { if (m.isMesh && /column/i.test(m.name + [].concat(m.material).map(x => x.name).join())) g.add(m.clone()); });
  prep(g, 'pillar');
})();

// ---------- Sahne ----------
const DEG = Math.PI / 180;
const LITE = location.search.includes('lite');   // yavaş bilgisayarlar için: adresin sonuna ?lite ekle
let bloomPass, renderer, composer, renderPass, scene, camera, sun, bomb, taskLights = [], flashLight, fx3d = [];
const taskMeshes = new Map(), playerMeshes = new Map();
let shake = 0, zoom = 1, spectateId = null;
const camFocus = new THREE.Vector3(), camS = { dist: 1500, pitch: 62 * DEG, fov: 50 };

function xf(k, x, z, sx, sy, sz, rot = 0, elev = 0) {
  const M = models[k];
  return new THREE.Matrix4().makeTranslation(x, elev, z).multiply(new THREE.Matrix4().makeRotationY(rot))
    .multiply(new THREE.Matrix4().makeScale(sx, sy, sz)).multiply(new THREE.Matrix4().makeTranslation(-M.cx, -M.minY, -M.cz));
}
function addInstanced(k, mats) {
  const src = models[k].obj; src.updateMatrixWorld(true);
  const casts = !(k === 'floor' || k === 'ice');
  src.traverse(m => {
    if (!m.isMesh) return;
    const im = new THREE.InstancedMesh(m.geometry, m.material, mats.length);
    mats.forEach((M, i) => im.setMatrixAt(i, M.clone().multiply(m.matrixWorld)));
    im.castShadow = casts; im.receiveShadow = true; im.instanceMatrix.needsUpdate = true; scene.add(im);
  });
}
function placeObstacle(o, add) {
  const { x, y, w, h, kind } = o, cx = x + w / 2, cz = y + h / 2;
  if (kind === 'wall' || kind === 'door') {
    const M = models[kind].size, horiz = w >= h, len = horiz ? w : h, th = horiz ? h : w;
    const n = Math.max(1, Math.round(len / M.x)), step = len / n, sy = (o.vh || 130) / M.y;
    for (let i = 0; i < n; i++) { const a = (i + .5) * step; add(kind, xf(kind, horiz ? x + a : cx, horiz ? cz : y + a, step / M.x, sy, th / M.z, horiz ? 0 : Math.PI / 2)); }
    return;
  }
  const M = models[kind].size, vh = o.vh || { table: 75, park: 170, pillar: 130, tree: 150, display: 144 }[kind];
  if (kind === 'tree') add(kind, xf(kind, cx, cz, .4, vh / M.y, .4));
  else add(kind, xf(kind, cx, cz, w / M.x, vh / M.y, h / M.z));
}
function makeBomb() {
  const g = new THREE.Group();
  const shell = new THREE.Mesh(new THREE.SphereGeometry(11, 28, 20), new THREE.MeshStandardMaterial({ color: 0x17171c, metalness: .85, roughness: .28 }));
  const band = new THREE.Mesh(new THREE.TorusGeometry(11.2, 1.7, 10, 32), new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff2a1a, emissiveIntensity: 2.2 }));
  band.rotation.x = Math.PI / 2;
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 4.6, 5, 14), new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: .9, roughness: .3 })); cap.position.y = 11.5;
  const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 13, 0), new THREE.Vector3(3, 19, 1), new THREE.Vector3(9, 22, 0), new THREE.Vector3(12, 19, -1)]);
  const fuse = new THREE.Mesh(new THREE.TubeGeometry(curve, 14, .9, 6), new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: .9 }));
  const spark = new THREE.Mesh(new THREE.SphereGeometry(2.8, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffc060 })); spark.position.set(12, 19, -1);
  const body = new THREE.Group(); body.add(shell, band, cap, fuse, spark); body.position.y = 76; g.add(body);
  const rg = new THREE.Mesh(new THREE.RingGeometry(40, 47, 64), new THREE.MeshBasicMaterial({ color: 0xff2a1a, transparent: true, opacity: .85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  rg.rotation.x = -Math.PI / 2; rg.position.y = 1.5; g.add(rg);
  const light = new THREE.PointLight(0xff2a1a, 0, 520, 2); light.position.y = 50; g.add(light);
  g.userData = { body, spark, ring: rg, light };
  return g;
}
async function buildScene(map) {
  await modelsP;
  const { W, H } = map;
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ canvas: glCv, antialias: false, powerPreference: 'high-performance' });
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = .95;
    addEventListener('resize', resize);
  }
  taskMeshes.clear(); playerMeshes.clear(); fx3d = [];
  scene = new THREE.Scene(); scene.background = new THREE.Color(0x07050d); scene.fog = new THREE.Fog(0x07050d, 1400, 3400);
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture; scene.environmentIntensity = .28;
  scene.add(new THREE.HemisphereLight(0xbfd0ff, 0x241c38, .5));
  sun = new THREE.DirectionalLight(0xfff0dc, 1.6); sun.castShadow = true; sun.shadow.mapSize.set(LITE ? 768 : 1024, LITE ? 768 : 1024); sun.shadow.bias = -.0004; sun.shadow.normalBias = 1.5;
  Object.assign(sun.shadow.camera, { left: -800, right: 800, top: 800, bottom: -800, near: 50, far: 2600 });
  scene.add(sun, sun.target);
  taskLights = [];   // görev ışıkları kaldırıldı (performans); ışık huzmeleri yeterli
  flashLight = new THREE.PointLight(0xffa040, 0, 900, 2); scene.add(flashLight);
  bomb = makeBomb(); scene.add(bomb);
  const void_ = new THREE.Mesh(new THREE.PlaneGeometry(14000, 14000), new THREE.MeshStandardMaterial({ color: 0x0a0814, roughness: 1 }));
  void_.rotation.x = -Math.PI / 2; void_.position.y = -3; void_.receiveShadow = true; scene.add(void_);

  const inst = {}; const add = (k, m) => (inst[k] || (inst[k] = [])).push(m);
  const paved = (x, y) => map.paving.some(([px, py, pw, ph]) => x >= px && x < px + pw && y >= py && y < py + ph);
  for (let i = 0; i < W / 100; i++) for (let j = 0; j < H / 100; j++) {
    const cx = i * 100 + 50, cz = j * 100 + 50, k = paved(cx, cz) ? 'ice' : 'floor', s = 100 / models[k].size.x;
    add(k, xf(k, cx, cz, s, 1, 100 / models[k].size.z));
  }
  [...map.perimeter, ...map.obstacles].forEach(o => placeObstacle(o, add));
  (map.decor || []).forEach(d => add(d.kind, xf(d.kind, d.x, d.y, d.s, d.s, d.s, d.rot || 0, d.elev || 0)));
  Object.entries(inst).forEach(([k, mats]) => addInstanced(k, mats));

  camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 10, 7000);
  camFocus.set(W / 2, 0, H / 2);
  renderPass = new RenderPass(scene, camera);
  if (!composer) {
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 0 }));
    composer.addPass(renderPass);
    bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), .45, .6, 1.1); composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
  } else composer.passes[0] = renderPass;
  resize(); ready = true;
}
function resize() {
  if (!renderer || !camera) return;
  const w = innerWidth, h = innerHeight, dpr = qRatio();
  renderer.setPixelRatio(dpr); renderer.setSize(w, h, false); composer.setPixelRatio(dpr); composer.setSize(w, h);
  bloomPass.setSize(Math.round(w * dpr / 2), Math.round(h * dpr / 2));   // parlama yarı çözünürlükte (çok daha ucuz)
  const od = Math.min(dpr, 1.25); ovCv.width = w * od; ovCv.height = h * od; octx.setTransform(od, 0, 0, od, 0, 0);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}

// ---------- Karakterler ----------
const capBody = new THREE.CapsuleGeometry(13, 18, 6, 18), capLeg = new THREE.CapsuleGeometry(4.6, 6, 4, 10);
const visorGeo = new THREE.SphereGeometry(8, 18, 14), packGeo = new THREE.BoxGeometry(16, 20, 8);
const visorMat = new THREE.MeshStandardMaterial({ color: 0x0c1824, metalness: .9, roughness: .06, emissive: 0x0b4a70, emissiveIntensity: .9 });
function makePlayer(id) {
  const hue = hueOf(id) / 360;
  const suit = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(hue, .78, .5), roughness: .42, metalness: .08 });
  const dark = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(hue, .6, .3), roughness: .5 });
  const g = new THREE.Group(), body = new THREE.Group(); g.add(body);
  const torso = new THREE.Mesh(capBody, suit); torso.position.y = 33;
  const visor = new THREE.Mesh(visorGeo, visorMat); visor.scale.set(1.4, .85, .75); visor.position.set(0, 40, 9.5);
  const pack = new THREE.Mesh(packGeo, dark); pack.position.set(0, 32, -13.5);
  const mk = (x) => { const p = new THREE.Group(); p.position.set(x, 13, 0); const l = new THREE.Mesh(capLeg, dark); l.position.y = -5; p.add(l); return p; };
  const legL = mk(-6.5), legR = mk(6.5);
  body.add(torso, visor, pack, legL, legR);
  body.traverse(m => { if (m.isMesh) m.castShadow = true; });
  g.userData = { body, legL, legR, suit };
  g.scale.setScalar(1.25); scene.add(g); return g;
}
function makeClip() {
  const M = models.clip, g = new THREE.Group(), pivot = new THREE.Group(), inner = M.obj.clone(true);
  inner.position.set(-M.cx, -M.cy, -M.cz); pivot.add(inner); pivot.rotation.x = -Math.PI / 2; pivot.scale.setScalar(2.8); pivot.position.y = 26;
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(20, 20, 300, 20, 1, true), new THREE.MeshBasicMaterial({ color: 0x3fe0c5, transparent: true, opacity: .12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  beam.position.y = 150;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(40, 40), new THREE.MeshBasicMaterial({ color: 0x3fe0c5, transparent: true, opacity: .22, blending: THREE.AdditiveBlending, depthWrite: false }));
  disc.rotation.x = -Math.PI / 2; disc.position.y = 1.2;
  g.add(pivot, beam, disc); g.userData.pivot = pivot; scene.add(g); return g;
}
function onExplode(e) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), new THREE.MeshBasicMaterial({ color: 0xff9a30, transparent: true, opacity: .9, blending: THREE.AdditiveBlending, depthWrite: false }));
  m.position.set(e.x, 28, e.y); scene.add(m); fx3d.push({ m, t: 0 });
  flashLight.position.set(e.x, 80, e.y); flashLight.userData.t = 0; shake = 22;
  const f = $('flash'); f.style.transition = 'none'; f.style.opacity = .85; void f.offsetWidth; f.style.transition = 'opacity .8s'; f.style.opacity = 0;
}

// ---------- Güncelleme ----------
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
function update(dt) {
  for (const p of state.players) {
    let d = disp.get(p.id); if (!d) continue;
    if (d.face === undefined) Object.assign(d, { face: 0, phase: 0, speed: 0 });
    const ox = d.x, oy = d.y, k = 1 - Math.pow(.0005, dt);
    d.x += (p.x - d.x) * k; d.y += (p.y - d.y) * k;
    const vx = (d.x - ox) / dt, vy = (d.y - oy) / dt, sp = Math.hypot(vx, vy);
    d.speed += (sp - d.speed) * Math.min(1, dt * 12);
    if (sp > 25) d.face = d.face + wrapAngle(Math.atan2(vx, vy) - d.face) * Math.min(1, dt * 14);
    d.phase += d.speed * dt * .055;
  }
  for (const q of particles) { q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= .97; q.vy *= .97; q.life -= dt * 1.4; }
  particles = particles.filter(q => q.life > 0);
  for (const f of fx3d) { f.t += dt; const s = 10 + f.t * 330; f.m.scale.setScalar(s); f.m.material.opacity = Math.max(0, .9 - f.t * 1.6); }
  fx3d = fx3d.filter(f => { if (f.t > .6) { scene.remove(f.m); return false; } return true; });
  if (flashLight.userData.t !== undefined) { flashLight.userData.t += dt; flashLight.intensity = Math.max(0, 600000 * (1 - flashLight.userData.t * 2.2)); }
  shake *= Math.exp(-dt * 6);

  const me = state.players.find(p => p.id === myId), playing = state.phase === 'playing', t = state.timer;
  $('timer').textContent = Math.ceil(t); $('timer').classList.toggle('low', t <= 15);
  const bar = $('timerbar').firstElementChild; bar.style.width = (100 * t / state.bombTime).toFixed(1) + '%'; bar.style.background = t <= 15 ? '#ff3b3b' : t <= 30 ? '#ff8a1f' : '#3fe0c5';
  const alive = state.players.filter(p => p.a), holder = state.players.find(p => p.id === state.holder);
  $('info').textContent = `Tur ${state.round} · ${alive.length} oyuncu hayatta`;
  const dEl = $('dash');
  if (me && me.a && me.id === state.holder && playing) {
    dEl.classList.remove('hidden'); dEl.textContent = me.dc > 0 ? `Atılma ${me.dc.toFixed(1)} sn` : 'Atılma hazır — BOŞLUK'; dEl.classList.toggle('ready', me.dc <= 0);
  } else dEl.classList.add('hidden');
  const v = $('vignette');
  if (playing && t <= 25) { const rate = t > 15 ? 1.2 : t > 8 ? 2.2 : 4; v.style.opacity = (0.25 + 0.45 * (0.5 + 0.5 * Math.sin(performance.now() / 1000 * rate * Math.PI)) + (25 - t) / 60).toFixed(2); } else v.style.opacity = 0;
  if (playing) tickSound(t);
  let html = '';
  if (state.phase === 'intermission') html = `Tur ${state.round}<small>${holder ? holder.n : ''} bombayı aldı · ${Math.ceil(state.wait)}</small>`;
  else if (state.phase === 'ended') html = state.winner ? `🏆 ${state.winner} kazandı!<small>Lobiye dönülüyor…</small>` : `Kimse kalmadı<small>Lobiye dönülüyor…</small>`;
  else if (me && !me.a) html = `Elendin — izleyici modu<small>TAB: oyuncu değiştir</small>`;
  else if (me && me.id === state.holder) html = `Bomba sende! Birine dokun!`;
  const b = $('banner'); if (b.dataset.h !== html) { b.dataset.h = html; b.innerHTML = html; } b.classList.toggle('hidden', !html);
  updateBoard();
  if (taskOpen && (!playing || !me || !me.a)) closeTask();
  const md = me && disp.get(me.id);
  let near = null;
  if (md && me.a && playing && !taskOpen) near = state.tasks.find(t => !t.b && Math.hypot(t.x - md.x, t.y - md.y) <= 60);
  $('prompt').classList.toggle('hidden', !near);
  if (taskOpen) { const hd = holder && md && holder.id !== myId ? Math.hypot((disp.get(holder.id) || holder).x - md.x, (disp.get(holder.id) || holder).y - md.y) : 1e9; $('taskWarn').classList.toggle('hidden', hd > 280); }
}
function syncObjects(time) {
  const ids = new Set(state.tasks.map(t => t.id));
  for (const [id, m] of taskMeshes) if (!ids.has(id)) { scene.remove(m); taskMeshes.delete(id); }
  state.tasks.forEach((t, i) => {
    let m = taskMeshes.get(t.id); if (!m) { m = makeClip(); taskMeshes.set(t.id, m); }
    m.position.set(t.x, 0, t.y); m.userData.pivot.position.y = 28 + Math.sin(time * 2.4 + t.id) * 4; m.userData.pivot.rotation.z = time * .8;
  });
  taskLights.forEach((l, i) => { const t = state.tasks[i]; if (t) { l.position.set(t.x, 70, t.y); l.intensity = 30000; } else l.intensity = 0; });
  const pids = new Set(state.players.map(p => p.id));
  for (const [id, m] of playerMeshes) if (!pids.has(id)) { scene.remove(m); playerMeshes.delete(id); }
  let holderMesh = null;
  for (const p of state.players) {
    let m = playerMeshes.get(p.id); if (!m) { m = makePlayer(p.id); playerMeshes.set(p.id, m); }
    const d = disp.get(p.id) || p, U = m.userData, moving = (d.speed || 0) > 30;
    m.visible = p.a; m.position.set(d.x, 0, d.y); m.rotation.y = d.face || 0;
    const sw = Math.sin(d.phase || 0) * (moving ? .9 : 0), bob = moving ? Math.abs(Math.sin(d.phase || 0)) * 3 : Math.sin(time * 2 + d.x) * .6;
    U.legL.rotation.x = sw; U.legR.rotation.x = -sw; U.body.position.y = bob;
    U.body.rotation.x = moving ? .12 + (p.ds ? .25 : 0) : 0; U.body.scale.set(1, 1 + (moving ? 0 : Math.sin(time * 2 + d.y) * .012), 1);
    const hold = p.id === state.holder && p.a; if (hold) holderMesh = m;
    U.suit.emissive.setHex(hold ? 0x551008 : p.imm ? 0x444444 : 0x000000);
  }
  const U = bomb.userData;
  if (holderMesh) {
    if (bomb.parent !== holderMesh) holderMesh.add(bomb);
    const pulse = .5 + .5 * Math.sin(time * 9);
    U.body.position.y = 78 + Math.sin(time * 4) * 3; U.body.rotation.y = time * 1.5;
    U.spark.scale.setScalar(.8 + Math.random() * .7); U.ring.material.opacity = .45 + pulse * .45; U.ring.scale.setScalar(1 + pulse * .1);
    U.light.intensity = 40000 + pulse * 40000; bomb.visible = true;
  } else { U.light.intensity = 0; bomb.visible = false; if (bomb.parent !== scene) scene.add(bomb); }
}

// ---------- Kamera ----------
function updateCamera(dt) {
  const me = state.players.find(p => p.id === myId), overview = state.phase !== 'playing';
  let tx = map.W / 2, tz = map.H / 2;
  if (!overview) {
    let f = me && me.a ? me : state.players.find(p => p.id === spectateId && p.a) || state.players.find(p => p.a);
    if (f) { spectateId = f.id; const d = disp.get(f.id) || f; tx = d.x; tz = d.y; }
  }
  const k = 1 - Math.exp(-dt * (overview ? 2.2 : 5)), wide = map.W / map.H;
  const goal = overview ? { dist: 1250 + 330 / Math.min(wide, innerWidth / innerHeight) * 0, pitch: 64 * DEG, fov: 50 } : { dist: 520 * zoom, pitch: 55 * DEG, fov: me && me.ds ? 60 : 50 };
  camFocus.x += (tx - camFocus.x) * k; camFocus.z += (tz - camFocus.z) * k;
  for (const key of ['dist', 'pitch', 'fov']) camS[key] += (goal[key] - camS[key]) * k;
  camera.fov = camS.fov; camera.updateProjectionMatrix();
  camera.position.set(camFocus.x + (Math.random() - .5) * shake, camS.dist * Math.sin(camS.pitch) + (Math.random() - .5) * shake, camFocus.z + camS.dist * Math.cos(camS.pitch));
  camera.lookAt(camFocus.x, 12, camFocus.z);
  camera.updateMatrixWorld();
  const fx = Math.round(camFocus.x / 8) * 8, fz = Math.round(camFocus.z / 8) * 8;
  sun.target.position.set(fx, 0, fz); sun.position.set(fx - 380, 900, fz + 560); sun.target.updateMatrixWorld();
}
addEventListener('wheel', (e) => { if (state) zoom = Math.min(1.5, Math.max(.65, zoom + Math.sign(e.deltaY) * .06)); }, { passive: true });
addEventListener('keydown', (e) => {
  if (e.code !== 'Tab' || !state) return; e.preventDefault();
  const alive = state.players.filter(p => p.a); if (!alive.length) return;
  const i = alive.findIndex(p => p.id === spectateId); spectateId = alive[(i + 1) % alive.length].id;
});

// ---------- Otomatik kalite (dinamik çözünürlük) ----------
// FPS 50'nin altına düşerse çözünürlük kademeli azalır, uzun süre akıcıysa geri yükselir. Sayaç için adrese ?fps ekle.
const Q = { ratios: LITE ? [1, .85, .7] : [1.25, 1, .85, .7], i: 0, acc: 0, n: 0, warm: 2.5, good: 0, failed: new Set(), fps: 0 };
const qRatio = () => Math.min(devicePixelRatio || 1, Q.ratios[Q.i]);
let frameN = 0, fpsEl = null;
if (location.search.includes('fps')) { fpsEl = document.createElement('div'); fpsEl.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:20;font:12px monospace;color:#9f9;background:#000a;padding:4px 8px;border-radius:6px'; document.body.append(fpsEl); }
function perf(raw) {
  Q.warm -= raw; if (Q.warm > 0) return;
  Q.acc += raw; Q.n++;
  if (Q.acc < 1.5) return;
  Q.fps = Q.n / Q.acc; Q.acc = 0; Q.n = 0;
  if (Q.fps < 50 && Q.i < Q.ratios.length - 1) { Q.failed.add(Q.i); Q.i++; Q.good = 0; Q.warm = 1.5; resize(); }
  else if (Q.fps >= 57 && Q.i > 0 && !Q.failed.has(Q.i - 1)) { if (++Q.good >= 6) { Q.i--; Q.good = 0; Q.warm = 1.5; resize(); } }
  else if (Q.fps < 57) Q.good = 0;
  if (fpsEl) fpsEl.textContent = `${Q.fps.toFixed(0)} fps · çözünürlük x${qRatio()}`;
}

// ---------- Döngü ----------
let last = performance.now();
function frame(now) {
  const raw = (now - last) / 1000, dt = Math.min(.05, Math.max(.001, raw)); last = now; frameN++;
  const loading = $('loading');
  if (state && ready) {
    loading.classList.add('hidden'); update(dt); syncObjects(now / 1000); updateCamera(dt);
    if (frameN % 2 === 0) renderer.shadowMap.needsUpdate = true;   // gölge her 2 karede bir yenilenir
    composer.render(dt); perf(raw);
    drawOverlay(now / 1000); drawMini(now / 1000);
  } else if ($('game').classList.contains('active')) loading.classList.remove('hidden');
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- Skor tablosu ve mini harita ----------
let boardKey = '';
function updateBoard() {
  const key = state.players.map(p => p.id + p.a + (p.id === state.holder)).join();
  if (key === boardKey) return; boardKey = key;
  const box = $('board'); box.replaceChildren();
  for (const p of state.players) {
    const row = document.createElement('div'); row.className = (p.a ? '' : 'dead ') + (p.id === state.holder ? 'hold' : '');
    const dot = document.createElement('i'); dot.style.background = colorOf(p.id);
    row.append(dot, document.createTextNode(p.n + (p.id === state.holder && p.a ? ' 💣' : '') + (p.id === myId ? ' (sen)' : ''))); box.append(row);
  }
}
const mini = $('mini'), mctx = mini.getContext('2d');
function drawMini(time) {
  const s = mini.width / map.W; mctx.clearRect(0, 0, mini.width, mini.height);
  mctx.fillStyle = 'rgba(20,16,31,.8)'; mctx.fillRect(0, 0, mini.width, mini.height);
  mctx.fillStyle = '#5a4a8a'; for (const o of map.obstacles) mctx.fillRect(o.x * s, o.y * s, o.w * s, o.h * s);
  mctx.fillStyle = '#3fe0c5'; for (const t of state.tasks) { mctx.beginPath(); mctx.arc(t.x * s, t.y * s, 4, 0, 6.2832); mctx.fill(); }
  for (const p of state.players) {
    if (!p.a) continue; const d = disp.get(p.id) || p, hold = p.id === state.holder;
    mctx.beginPath(); mctx.arc(d.x * s, d.y * s, hold ? 5.5 + Math.sin(time * 9) : 3.6, 0, 6.2832);
    mctx.fillStyle = hold ? '#ff3b3b' : colorOf(p.id); mctx.fill();
    if (p.id === myId) { mctx.strokeStyle = '#fff'; mctx.lineWidth = 1.5; mctx.stroke(); }
  }
}

// ---------- 2B bindirme: isimler, halkalar, parçacıklar, bomba oku ----------
const _v = new THREE.Vector3();
function proj(x, y, z) { _v.set(x, y, z).project(camera); return [(_v.x * .5 + .5) * innerWidth, (-_v.y * .5 + .5) * innerHeight, _v.z]; }
function ring(x, z, r, color, lw, a0 = 0, a1 = 6.2832) {
  const c = proj(x, .5, z), e = proj(x + r, .5, z), s = proj(x, .5, z + r);
  if (c[2] > 1) return;
  octx.beginPath(); octx.ellipse(c[0], c[1], Math.abs(e[0] - c[0]), Math.abs(s[1] - c[1]), 0, a0, a1);
  octx.strokeStyle = color; octx.lineWidth = lw; octx.stroke();
}
const DEBUG = location.search.includes('debug');
function drawOverlay(time) {
  octx.clearRect(0, 0, innerWidth, innerHeight); octx.textAlign = 'center'; octx.textBaseline = 'middle';
  if (DEBUG) { octx.strokeStyle = '#ff00ff'; octx.lineWidth = 2; for (const o of map.obstacles) { octx.beginPath(); [[o.x, o.y], [o.x + o.w, o.y], [o.x + o.w, o.y + o.h], [o.x, o.y + o.h]].forEach(([x, y], i) => { const [sx, sy] = proj(x, 0, y); i ? octx.lineTo(sx, sy) : octx.moveTo(sx, sy); }); octx.closePath(); octx.stroke(); } }
  for (const t of state.tasks) {
    ring(t.x, t.y, 40 + Math.sin(time * 4 + t.id) * 2, t.b ? 'rgba(255,90,90,.9)' : 'rgba(63,224,197,.9)', 2.5);
    const [sx, sy, z] = proj(t.x, 118, t.y); if (z > 1) continue;
    octx.font = '700 13px Rubik, sans-serif'; octx.lineWidth = 4; octx.strokeStyle = 'rgba(7,5,13,.9)';
    const txt = t.b ? 'Meşgul' : t.kind === 'fuse' ? 'Sigorta · E' : 'Şifre · E'; octx.strokeText(txt, sx, sy); octx.fillStyle = t.b ? '#ff8a8a' : '#3fe0c5'; octx.fillText(txt, sx, sy);
  }
  for (const p of state.players) {
    if (!p.a) continue; const d = disp.get(p.id) || p, hold = p.id === state.holder;
    if (p.boost || p.ds) ring(d.x, d.y, 28, p.ds ? '#ff8a1f' : '#3fe0c5', 3);
    if (p.id === myId) ring(d.x, d.y, 22, 'rgba(255,255,255,.85)', 2);
    if (p.ds) spark(d.x, d.y, '#ff8a1f', 3);
    if (p.tp > 0) ring(d.x, d.y, 34, '#3fe0c5', 6, -Math.PI / 2, -Math.PI / 2 + 6.2832 * p.tp);
    const [nx, ny, z] = proj(d.x, hold ? 150 : 86, d.y); if (z > 1) continue;
    octx.font = '700 14px Rubik, sans-serif'; octx.lineWidth = 4; octx.strokeStyle = 'rgba(7,5,13,.92)'; octx.strokeText(p.n, nx, ny);
    octx.fillStyle = hold ? '#ffb0a8' : '#fff'; octx.fillText(p.n, nx, ny);
  }
  for (const q of particles) { const [sx, sy, z] = proj(q.x, 24, q.y); if (z > 1) continue; octx.globalAlpha = Math.max(0, q.life); octx.fillStyle = q.color; octx.fillRect(sx, sy, 5, 5); }
  octx.globalAlpha = 1;
  // ekran dışındaki bombalı oyuncuyu gösteren ok
  const h = state.players.find(p => p.id === state.holder && p.a);
  if (h && h.id !== myId && state.phase === 'playing') {
    const d = disp.get(h.id) || h; let [sx, sy, z] = proj(d.x, 40, d.y); const cx = innerWidth / 2, cy = innerHeight / 2;
    if (z > 1) { sx = cx * 2 - sx; sy = cy * 2 - sy; }
    const m = 60;
    if (sx < m || sx > innerWidth - m || sy < m || sy > innerHeight - m || z > 1) {
      const a = Math.atan2(sy - cy, sx - cx), k = Math.min((cx - m) / Math.abs(Math.cos(a) || 1e-6), (cy - m) / Math.abs(Math.sin(a) || 1e-6));
      const ax = cx + Math.cos(a) * k, ay = cy + Math.sin(a) * k; octx.save(); octx.translate(ax, ay); octx.rotate(a);
      octx.fillStyle = '#ff3b3b'; octx.beginPath(); octx.moveTo(18, 0); octx.lineTo(-12, -13); octx.lineTo(-12, 13); octx.closePath(); octx.fill(); octx.restore();
      octx.font = '700 12px Rubik, sans-serif'; octx.fillStyle = '#ffb0a8'; octx.fillText('💣 ' + h.n, ax - Math.cos(a) * 34, ay - Math.sin(a) * 34);
    }
  }
}

// ---------- Görev mini oyunları (Among Us tarzı paneller) ----------
let taskOpen = false, taskCur = null, taskTick = null, taskDigits = '', fuseInput = [], fuseLocked = true;
function requestTask() { if (taskOpen || !state || state.phase !== 'playing') return; socket.emit('taskStart'); }
socket.on('taskDeny', ({ reason }) => toast(reason));
socket.on('taskStart', (t) => openTask(t));
socket.on('taskCancel', ({ reason }) => { closeTask(); if (reason) toast(reason); });
socket.on('taskResult', (r) => {
  const p = $('taskPanel');
  if (r.ok) { p.classList.add('ok'); $('taskStatus').textContent = '✔ Görev tamam · bomba süresi −10 sn'; beep(880, .15, 'sine'); beep(1320, .2, 'sine', .1); setTimeout(closeTask, 900); }
  else { p.classList.remove('shake'); void p.offsetWidth; p.classList.add('shake'); beep(160, .25, 'sawtooth'); if (taskCur && taskCur.kind === 'terminal') { taskDigits = ''; drawDigits(); } }
});
function closeTask() { taskOpen = false; taskCur = null; clearInterval(taskTick); $('taskModal').classList.add('hidden'); $('taskPanel').classList.remove('ok', 'shake'); }
function cancelTask() { if (!taskOpen) return; socket.emit('taskCancel'); closeTask(); }
$('taskX').onclick = cancelTask;
function openTask(t) {
  taskOpen = true; taskCur = t; for (const k in keys) keys[k] = 0; socket.emit('input', keys);
  $('taskModal').classList.remove('hidden'); $('taskWarn').classList.add('hidden');
  const body = $('taskBody'); body.replaceChildren();
  const left = Date.now() + t.limit * 1000; clearInterval(taskTick);
  taskTick = setInterval(() => { $('taskTime').textContent = `Kalan süre: ${Math.max(0, Math.ceil((left - Date.now()) / 1000))} sn`; }, 250);
  if (t.kind === 'terminal') buildTerminal(body, t); else buildFuse(body, t);
}
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; };
function drawDigits() { $('taskDisp').textContent = Array.from({ length: 4 }, (_, i) => taskDigits[i] || '•').join(' '); }
function pressDigit(d) {
  if (!taskCur || taskCur.kind !== 'terminal' || taskDigits.length >= 4) return; beep(520 + d * 40, .06, 'square', 0, .04);
  taskDigits += d; drawDigits(); if (taskDigits.length === 4) socket.emit('taskSubmit', taskDigits);
}
function buildTerminal(body, t) {
  taskDigits = ''; $('taskTitle').textContent = '🔐 Terminal erişimi';
  const note = el('div', 'note'); note.append(el('span', null, 'ŞİFRE'), el('b', null, t.code));
  const disp = el('div', 'disp'); disp.id = 'taskDisp';
  const pad = el('div', 'pad');
  [1, 2, 3, 4, 5, 6, 7, 8, 9].forEach(n => { const b = el('button', null, n); b.onclick = () => pressDigit(n); pad.append(b); });
  const back = el('button', 'alt', '⌫'); back.onclick = () => { taskDigits = taskDigits.slice(0, -1); drawDigits(); };
  const zero = el('button', null, '0'); zero.onclick = () => pressDigit(0);
  pad.append(back, zero, el('span')); body.append(note, disp, pad); $('taskStatus').textContent = 'Şifreyi tuş takımıyla gir (klavye de olur)'; drawDigits();
}
function buildFuse(body, t) {
  fuseInput = []; fuseLocked = true; $('taskTitle').textContent = '⚡ Sigorta paneli';
  const grid = el('div', 'fuses'); const btns = [];
  for (let i = 0; i < 9; i++) { const b = el('button', 'fuse'); b.onclick = () => clickFuse(i); grid.append(b); btns.push(b); }
  body.append(grid); taskCur.btns = btns;
  const play = async () => {
    fuseLocked = true; fuseInput = []; $('taskStatus').textContent = 'Sırayı izle…'; await new Promise(r => setTimeout(r, 600));
    for (const i of t.seq) { if (!taskOpen) return; btns[i].classList.add('lit'); beep(400 + i * 60, .2, 'sine', 0, .05); await new Promise(r => setTimeout(r, 450)); btns[i].classList.remove('lit'); await new Promise(r => setTimeout(r, 250)); }
    if (taskOpen) { fuseLocked = false; $('taskStatus').textContent = 'Sıra sende: aynı sırayla bas'; }
  };
  taskCur.replay = play; play();
}
function clickFuse(i) {
  if (!taskCur || taskCur.kind !== 'fuse' || fuseLocked) return;
  const b = taskCur.btns[i]; b.classList.add('lit'); setTimeout(() => b.classList.remove('lit'), 150); beep(400 + i * 60, .12, 'sine', 0, .05);
  fuseInput.push(i);
  if (fuseInput[fuseInput.length - 1] !== taskCur.seq[fuseInput.length - 1]) {
    fuseLocked = true; const p = $('taskPanel'); p.classList.remove('shake'); void p.offsetWidth; p.classList.add('shake'); beep(160, .25, 'sawtooth');
    setTimeout(() => taskCur && taskCur.replay && taskCur.replay(), 900); return;
  }
  if (fuseInput.length === taskCur.seq.length) { fuseLocked = true; socket.emit('taskSubmit', fuseInput); }
}
addEventListener('keydown', (e) => {
  if (!taskOpen) return;
  if (e.code === 'Escape') { cancelTask(); return; }
  if (taskCur && taskCur.kind === 'terminal') {
    if (/^(Digit|Numpad)\d$/.test(e.code)) { pressDigit(+e.code.slice(-1)); e.preventDefault(); }
    else if (e.code === 'Backspace') { taskDigits = taskDigits.slice(0, -1); drawDigits(); e.preventDefault(); }
  }
});
