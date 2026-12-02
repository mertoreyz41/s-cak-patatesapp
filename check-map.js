// Harita doğrulama: node check-map.js
const M = require('./map.json'); const R = 16; let bad = 0;
const O = M.obstacles; const gap = (a, b) => { const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0), dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0); return Math.hypot(dx, dy); };
const MIN = 100;
O.forEach((a, i) => {
  const edge = Math.min(a.x, a.y, M.W - a.x - a.w, M.H - a.y - a.h);
  if (edge < MIN) { console.log('SINIRA YAKIN', i, a.kind, edge); bad++; }
  O.forEach((b, j) => { if (j > i) { const g = gap(a, b); if (g < MIN) { console.log('DAR GEÇİT', i, a.kind, j, b.kind, Math.round(g)); bad++; } } });
});
M.spawns.forEach(([x, y], i) => {
  const d = Math.min(...O.map(o => gap({ x, y, w: 0, h: 0 }, o)));
  if (d < R + 25) { console.log('SPAWN SIKIŞIK', i, [x, y], Math.round(d)); bad++; }
  M.spawns.forEach(([x2, y2], j) => { if (j > i && Math.hypot(x - x2, y - y2) < 120) { console.log('SPAWN YAKIN', i, j); bad++; } });
});
// bağlantı (grid 10px, oyuncu yarıçapı + pay)
const S = 10, gw = M.W / S, gh = M.H / S, free = new Uint8Array(gw * gh); let nf = 0;
for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
  const x = i * S + 5, y = j * S + 5; const ok = x > R + 2 && y > R + 2 && x < M.W - R - 2 && y < M.H - R - 2 && O.every(o => gap({ x, y, w: 0, h: 0 }, o) > R + 2);
  if (ok) { free[j * gw + i] = 1; nf++; }
}
const seen = new Uint8Array(gw * gh); const st = [free.indexOf(1)]; seen[st[0]] = 1; let n = 0;
while (st.length) { const c = st.pop(); n++; const i = c % gw, j = (c / gw) | 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= gw || y >= gh) continue; const k = y * gw + x; if (free[k] && !seen[k]) { seen[k] = 1; st.push(k); } } }
console.log(`serbest alan ${nf}, ulaşılabilir ${n} (${(100 * n / nf).toFixed(1)}%)`);
if (n !== nf) { console.log('BAĞLANTISIZ BÖLGE VAR'); bad++; }
console.log(bad ? `${bad} SORUN` : 'HARİTA TAMAM');
