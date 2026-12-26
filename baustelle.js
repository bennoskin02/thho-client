'use strict';
// Wartungs-Bild: Ein Kran setzt das THHO-Logo aus Blöcken zusammen. Dasselbe Bild zeichnet Baustelle.java in Minecraft.
window.baustelle = canvas => {
  const W = 112, H = 160, U = 8, OX = 8, OY = 50, GROUND = 146, STEP = 1500, HOLD = 3500;
  const PARTS = [[2, 9, 3, 3], [9, 9, 3, 3], [2, 6, 3, 3], [9, 6, 3, 3], [5, 6, 4, 3], [2, 3, 3, 3], [9, 3, 3, 3], [3, 0, 4, 3], [0, 0, 3, 3], [9, 0, 3, 3]];
  canvas.width = W; canvas.height = H; const c = canvas.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const r = (col, x, y, w, h) => { c.fillStyle = col; c.fillRect(x, y, w, h); }, ease = v => v * v * (3 - 2 * v), lim = v => Math.max(0, Math.min(1, v));
  const part = (p, x, y) => { for (let j = 0; j < p[3]; j++) for (let i = 0; i < p[2]; i++) { const a = x + i * U, b = y + j * U; r('#b3bac0', a, b, U, U); r('#e4e7ea', a, b, U - 1, U - 1); r('#fff', a, b, U - 1, 1); } };
  let start = 0;
  const draw = now => {
    start ||= now;
    if (!canvas.isConnected) return; // Bildschirm ist zu: nichts mehr zeichnen
    const t = still ? PARTS.length * STEP : (now - start) % (PARTS.length * STEP + HOLD), n = Math.min(PARTS.length, Math.floor(t / STEP)), f = (t % STEP) / STEP;
    r('#1d252b', 0, 0, W, H); for (const p of PARTS) r('#252f36', OX + p[0] * U, OY + p[1] * U, p[2] * U, p[3] * U);
    for (let i = 0; i < W; i += 14) { r('#39444c', i, GROUND, 14, H - GROUND); r('#4b5861', i, GROUND, 13, 1); r('#2b343a', i + 13, GROUND, 1, H - GROUND); }
    for (let i = 0; i < n; i++) part(PARTS[i], OX + PARTS[i][0] * U, OY + PARTS[i][1] * U);
    let hx = OX + 84, hy = 20;
    if (n < PARTS.length) {
      const p = PARTS[n], q = PARTS[Math.max(0, n - 1)], mid = OX + (p[0] + p[2] / 2) * U, from = OX + (q[0] + q[2] / 2) * U, end = OY + p[1] * U;
      hx = Math.round(from + (mid - from) * ease(lim(f / .35))); hy = Math.round(22 + (end - 22) * ease(lim((f - .35) / .6)));
      if (f > .35) part(p, OX + p[0] * U, hy);
    }
    r('#b9c1c7', hx, 12, 1, hy - 12); r('#8a949b', hx - 3, hy - 3, 7, 3);
    for (let i = 0; i < W; i += 8) { r('#e3b34c', i, 6, 4, 6); r('#22282d', i + 4, 6, 4, 6); }
    r('#c79a3b', hx - 6, 4, 13, 10); r('#f0c868', hx - 6, 4, 13, 2);
    if (!still) requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
};

// „Bugs werden behoben“: Käfer krabbeln über das fertige Logo, eine Fliegenklatsche erwischt sie nacheinander. Dasselbe Bild: Baustelle.bugs in Minecraft.
window.kaeferjagd = canvas => {
  const W = 112, H = 160, U = 8, OX = 8, OY = 34, STEP = 1700, HOLD = 3500, HIT = .6;
  const PARTS = [[2, 3, 3, 9], [9, 0, 3, 12], [5, 6, 4, 3], [0, 0, 7, 3]], BUGS = [[2, 1], [10, 4], [3, 9], [6, 7], [10, 10]]; // Käfer sitzen auf diesen Blöcken
  canvas.width = W; canvas.height = H; const c = canvas.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const r = (col, x, y, w, h) => { c.fillStyle = col; c.fillRect(x, y, w, h); }, ease = v => v * v * (3 - 2 * v), lim = v => Math.max(0, Math.min(1, v));
  const at = i => [OX + BUGS[i][0] * U + 4, OY + BUGS[i][1] * U + 4];
  const bug = (x, y, left, step) => { const p = (col, a, b, w, h) => r(col, left ? x + 6 - a - w : x - 6 + a, y - 5 + b, w, h);
    for (const a of [2, 5, 8]) { p('#1b2417', a + step, 0, 1, 2); p('#1b2417', a + 1 - step, 8, 1, 2); }
    p('#3f7a33', 1, 2, 8, 6); p('#6fb553', 1, 2, 8, 3); p('#a5d98a', 2, 2, 4, 1); p('#28501f', 0, 3, 1, 4); p('#28501f', 1, 5, 8, 1); p('#1b2417', 9, 3, 2, 4); p('#1b2417', 11, 2, 1, 1); p('#1b2417', 11, 7, 1, 1); };
  const swat = (x, y, lift) => { const s = Math.round(lift / 2); c.fillStyle = 'rgba(0,0,0,.28)'; c.fillRect(x - 12 + s, y - 12 + lift + s, 24, 24); y -= Math.round(lift / 3);
    r('#8b5e34', x - 2, y + 12, 4, H); r('#b07a45', x - 2, y + 12, 1, H); r('#c8433c', x - 12, y - 12, 24, 3); r('#c8433c', x - 12, y + 9, 24, 3); r('#c8433c', x - 12, y - 12, 3, 24); r('#c8433c', x + 9, y - 12, 3, 24); r('#e8736c', x - 12, y - 12, 24, 1);
    for (let i = -6; i <= 6; i += 4) { r('#d9574f', x + i, y - 9, 1, 18); r('#d9574f', x - 9, y + i, 18, 1); } };
  let start = 0;
  const draw = now => {
    start ||= now; if (!canvas.isConnected) return;
    const t = still ? STEP * .1 : (now - start) % (BUGS.length * STEP + HOLD), n = Math.min(BUGS.length, Math.floor(t / STEP)), f = n < BUGS.length ? (t % STEP) / STEP : lim((t - BUGS.length * STEP) / STEP);
    r('#1d252b', 0, 0, W, H); for (let y = 0; y < H; y += 16) for (let x = (y / 16 % 2) * 16; x < W; x += 32) r('#212a30', x, y, 16, 16);
    for (const p of PARTS) for (let j = 0; j < p[3]; j++) for (let i = 0; i < p[2]; i++) { const a = OX + (p[0] + i) * U, b = OY + (p[1] + j) * U; r('#b3bac0', a, b, U, U); r('#e4e7ea', a, b, U - 1, U - 1); r('#fff', a, b, U - 1, 1); }
    for (let i = 0; i < BUGS.length; i++) { if (i < n || (i === n && f >= HIT)) continue; const [x, y] = at(i), w = (t / 45 + i * 7) % 24, d = i === n && f > .45 ? 0 : (w < 12 ? w : 24 - w) - 6;
      r('#4a545b', x - 4, y - 4, U - 1, U - 1); r('#2b343a', x - 3, y - 3, 3, 4); r('#2b343a', x, y - 1, 2, 3); bug(Math.round(x + d), y, w >= 12, Math.floor(t / 120) % 2); }
    if (!still) {
      const home = [96, 150], from = n ? at(n - 1) : home, to = n < BUGS.length ? at(n) : home, g = ease(lim((n < BUGS.length ? f : f * .6) / .45)), lift = n < BUGS.length ? (f < .45 ? 12 * lim(f / .1) : f < HIT ? 12 * (1 - lim((f - .5) / .1)) : f < .85 ? 0 : 0) : 12 * lim(f / .1);
      swat(Math.round(from[0] + (to[0] - from[0]) * g), Math.round(from[1] + (to[1] - from[1]) * g), Math.round(lift));
      if (n < BUGS.length && f >= HIT && f < .8) { const k = Math.round(14 + (f - HIT) * 40); for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) r('#f0c868', to[0] + a * k - 1, to[1] + b * k - 1, 3, 3); }
      requestAnimationFrame(draw);
    }
  };
  requestAnimationFrame(draw);
};
