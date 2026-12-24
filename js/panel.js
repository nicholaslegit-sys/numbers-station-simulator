// The radio's face. Everything on it that is printed or lit is drawn here on canvases: the 3D
// radio wears them as textures and the flat view shows them as they are, so the two always agree.

import L from './panel-layout.js';
import { state } from './store.js';
import { app } from './context.js';
import { catalog, inEighties } from './catalog.js';
import { BANDS, METER_BANDS, MODES, bandFor, spectrum, signalLevel } from './receiver.js';

const FONT = 'Lauscher, "Avenir Next", "Trebuchet MS", sans-serif';
const make = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const size = (k) => [L[k].x1 - L[k].x0, L[k].y1 - L[k].y0];
const DRUM = [2048, 1732]; // a paper drum 556 mm long and 470 mm round, one strip for each band
const STRIP = DRUM[1] / BANDS.length;

export const faces = {
  print: make(2400, 1120), badge: make(804, 114), drum: make(...DRUM), strip: make(1668, 198),
  counter: make(756, 204), meter: make(684, 444), scope: make(340, 340),
};
const ctx = Object.fromEntries(Object.entries(faces).map(([k, c]) => [k, c.getContext('2d')]));
const keys = {};
const once = (k, v) => (keys[k] === v ? false : ((keys[k] = v), true));

/** Letters set in the panel's own engraving. */
function text(g, s, x, y, px, { color, align = 'center', bold = false, max } = {}) {
  g.font = `${bold ? 700 : 400} ${px}px ${FONT}`;
  g.textAlign = align; g.textBaseline = 'middle';
  if (color) g.fillStyle = color;
  g.fillText(s, x, y, max);
}

// ---------- engraving ----------

export const SWEEP = 2.36; // knobs turn 135 degrees either side of the top
export const bandAngle = (i) => (i - (BANDS.length - 1) / 2) * 0.62;
export const modeAngle = (i) => (i - (MODES.length - 1) / 2) * 0.86;

function drawPrint() {
  const g = ctx.print, s = 4000; // px per metre
  g.clearRect(0, 0, 2400, 1120);
  const P = (x, y) => [x * s, (L.h - y) * s];
  const ink = '#e9e1c9';
  g.strokeStyle = g.fillStyle = ink; g.lineCap = 'round';
  const around = (k, r, a) => P(L[k].x + r * Math.sin(a), L[k].y + r * Math.cos(a));
  const tick = (k, a, r0, r1, w) => { g.lineWidth = w; g.beginPath(); g.moveTo(...around(k, r0, a)); g.lineTo(...around(k, r1, a)); g.stroke(); };
  for (const k of ['volume', 'static']) {
    for (let i = 0; i <= 10; i++) tick(k, -SWEEP + (i / 10) * 2 * SWEEP, 0.0205, i % 5 ? 0.0230 : 0.0250, i % 5 ? 3.5 : 6);
  }
  BANDS.forEach((b, i) => {
    tick('band', bandAngle(i), 0.0205, 0.0225, 5);
    text(g, String(b.lo / 1000), ...around('band', 0.0285, bandAngle(i)), 25, { bold: true });
  });
  MODES.forEach((m, i) => {
    tick('mode', modeAngle(i), 0.0205, 0.0225, 5);
    text(g, m, ...around('mode', m.length > 2 ? 0.031 : 0.029, modeAngle(i)), 25, { bold: true });
  });
  for (const [k, label] of [['tune', 'Tuning'], ['fine', 'Fine'], ['volume', 'Volume'], ['static', 'Static'], ['band', 'Band MHz'], ['mode', 'Mode']]) {
    if (k === 'tune') continue; // it needs no label: it's the big one
    text(g, label, ...P(L[k].x, 0.0135), 34);
  }
  text(g, 'On', ...P(L.power.x + 0.021, L.power.y + 0.010), 28);
  text(g, 'Off', ...P(L.power.x + 0.021, L.power.y - 0.010), 28);
}

function drawBadge() {
  const g = ctx.badge;
  g.clearRect(0, 0, 804, 114);
  text(g, 'Lauscher 58', 402, 60, 74, { color: '#1c130a', bold: true });
}

// ---------- the dial drum ----------
// One strip of paper for each band: metre bands, the MHz scale and the broadcasters, as the old
// sets printed their cities. Numbers stations are never printed: those you find yourself.

const EDGE = 60; // px of the drum's 2048 at either end of a scale
export const dialX = (f, b = bandFor(f)) => (EDGE + ((f - b.lo) / (b.hi - b.lo)) * (DRUM[0] - 2 * EDGE)) / DRUM[0];
export const dialFreq = (u, b = bandFor(state.settings.tune)) => b.lo + Math.min(1, Math.max(0, (u * DRUM[0] - EDGE) / (DRUM[0] - 2 * EDGE))) * (b.hi - b.lo);

function broadcasters(b) {
  const old = state.settings.era === '1980s';
  const out = [];
  for (const s of catalog.broadcasters || []) {
    if (old ? !(s.closed && inEighties(s.yearsOnAir)) : s.closed) continue;
    for (const f of s.freqsKhz || []) if (f >= b.lo && f <= b.hi) out.push({ f, name: s.short });
  }
  return out.sort((a, c) => a.f - c.f);
}

function drawStrip(g, b, top) {
  const mid = top + STRIP / 2;
  const x = (f) => dialX(f, b) * DRUM[0];
  g.fillStyle = '#f3e6c2'; g.fillRect(0, top, DRUM[0], STRIP + 1);
  const red = '#a02414', ink = '#1d140b';
  // the scale runs along the middle: figures above it, names below, metre bands along the top
  const step = [100, 200, 250, 500, 1000, 2000].find((st) => (b.hi - b.lo) / st <= 10) || 2000;
  const base = mid + 2;
  g.fillStyle = ink; g.fillRect(EDGE, base, DRUM[0] - 2 * EDGE, 3);
  const minor = step / 10;
  for (let i = Math.ceil(b.lo / minor); i * minor <= b.hi + 1; i++) {
    const big = i % 10 === 0, half = i % 5 === 0;
    g.fillStyle = ink; g.fillRect(x(i * minor) - (big ? 2.5 : 1.5), base - (big ? 26 : half ? 20 : 13), big ? 5 : 3, big ? 26 : half ? 20 : 13);
    if (big) text(g, String(+(i * minor / 1000).toFixed(2)), x(i * minor), base - 50, 46, { color: ink, bold: true });
  }
  for (const [name, a, c] of METER_BANDS) {
    if (c < b.lo || a > b.hi) continue;
    const x1 = x(Math.max(a, b.lo)), x2 = x(Math.min(c, b.hi));
    g.fillStyle = red; g.fillRect(x1, base + 3, Math.max(6, x2 - x1), 8);
    text(g, name.replace('m', ' m'), (x1 + x2) / 2, top + STRIP - 24, 26, { color: red, bold: true });
  }
  const ends = [-1e9, -1e9];
  for (const { f, name } of broadcasters(b)) {
    g.font = `400 34px ${FONT}`;
    const w = g.measureText(name).width, cx = Math.min(DRUM[0] - EDGE / 2 - w / 2, Math.max(EDGE / 2 + w / 2, x(f)));
    const row = ends.findIndex((e) => cx - w / 2 > e + 16);
    if (row < 0) continue;
    ends[row] = cx + w / 2;
    g.fillStyle = ink; g.beginPath(); g.arc(x(f), base + 7, 5, 0, 7); g.fill();
    text(g, name, cx, base + 32 + row * 34, 34, { color: ink });
  }
}

function drawDrum() {
  const g = ctx.drum;
  // band 0 is centred on the seam, so it is drawn at both ends of the sheet
  BANDS.forEach((b, i) => drawStrip(g, b, DRUM[1] - i * STRIP - STRIP / 2));
  drawStrip(g, BANDS[0], -STRIP / 2);
}

// The drum rolls round to the band in use.
let roll = null;
export const drumTurn = () => (roll * 2 * Math.PI) / BANDS.length;
function rollDrum(dt) {
  const n = BANDS.length, want = BANDS.indexOf(bandFor(state.settings.tune));
  if (roll === null) { roll = want; return true; }
  let d = want - (((roll % n) + n) % n);
  if (d > n / 2) d -= n; else if (d < -n / 2) d += n;
  if (!d) return false;
  roll += Math.abs(d) < 0.004 ? d : d * Math.min(1, dt * 7);
  return true;
}

/** The part of the drum that shows in the window, with the pointer over it, for the flat view. */
function drawWindow() {
  const g = ctx.strip, { width: w, height: h } = faces.strip;
  const span = STRIP * 0.982, top = (((1 - roll / BANDS.length) * DRUM[1] - span / 2) % DRUM[1] + DRUM[1]) % DRUM[1];
  for (const y of [top, top - DRUM[1]]) g.drawImage(faces.drum, 0, y, DRUM[0], span, 0, 0, w, h);
  const s = g.createLinearGradient(0, 0, 0, h); // it curves away above and below
  s.addColorStop(0, 'rgba(40,20,4,.75)'); s.addColorStop(0.22, 'rgba(40,20,4,.08)'); s.addColorStop(0.78, 'rgba(40,20,4,.08)'); s.addColorStop(1, 'rgba(40,20,4,.8)');
  g.fillStyle = s; g.fillRect(0, 0, w, h);
  g.fillStyle = '#c0281a'; g.fillRect(pointer * w - 2, 0, 4, h);
}

let pointer = 0.5;
export const pointerAt = () => pointer;

// ---------- the counter ----------

const wheels = Array(7).fill(0);
function drawCounter(dt, on) {
  const v = Math.round(state.settings.tune * 100);
  let moving = false;
  for (let i = 0; i < 7; i++) {
    const digit = Math.floor(v / 10 ** (6 - i)) % 10;
    let d = digit - wheels[i];
    if (d > 5) d -= 10; else if (d < -5) d += 10;
    if (!d) continue;
    moving = true;
    wheels[i] = Math.abs(d) < 0.03 ? digit : (wheels[i] + d * Math.min(1, dt * 16) + 10) % 10;
  }
  if (!moving && !once('counter', on)) return false;
  if (moving) keys.counter = null;
  const g = ctx.counter, w = 92, h = 204;
  g.fillStyle = '#120e0a'; g.fillRect(0, 0, 756, 204);
  for (let i = 0; i < 7; i++) {
    const x = 8 + i * w + (i > 4 ? 14 : 0), last = i > 4;
    g.save(); g.beginPath(); g.rect(x + 3, 8, w - 6, h - 16); g.clip();
    g.fillStyle = last ? '#b23420' : '#efe6cc'; g.fillRect(x, 0, w, h);
    const n = Math.floor(wheels[i]), fr = wheels[i] - n;
    for (const k of [-1, 0, 1, 2]) text(g, String((n + k + 10) % 10), x + w / 2, h / 2 + 6 + (fr - k) * 150, 142, { color: last ? '#f6ead0' : '#17110b', bold: true });
    const s = g.createLinearGradient(0, 8, 0, h - 8);
    s.addColorStop(0, 'rgba(10,6,2,.8)'); s.addColorStop(0.3, 'rgba(10,6,2,0)'); s.addColorStop(0.7, 'rgba(10,6,2,0)'); s.addColorStop(1, 'rgba(10,6,2,.85)');
    g.fillStyle = s; g.fillRect(x, 0, w, h);
    g.restore();
  }
  text(g, 'kHz', 712, 150, 40, { color: '#cbb98f', bold: true });
  return true;
}

// ---------- the signal meter ----------

let swing = 0, vel = 0;
function drawMeter(dt, on) {
  // a real movement: a little inertia, a little overshoot
  const want = on ? signalLevel() : 0;
  vel += ((want - swing) * 90 - vel * 13) * Math.min(dt, 0.04); swing += vel * Math.min(dt, 0.04);
  if (!once('meter', `${Math.round(swing * 400)}`)) return false;
  const g = ctx.meter, W = 684, H = 444, cx = W / 2, cy = 500, R = 372;
  g.fillStyle = '#f1e5c6'; g.fillRect(0, 0, W, H);
  const at = (v, r) => { const a = -0.80 + v * 1.60; return [cx + r * Math.sin(a), cy - r * Math.cos(a)]; };
  const arc = (a, b, color, w) => { g.strokeStyle = color; g.lineWidth = w; g.beginPath(); g.arc(cx, cy, R, -Math.PI / 2 - 0.8 + a * 1.6, -Math.PI / 2 - 0.8 + b * 1.6); g.stroke(); };
  arc(0, 0.72, '#1d140b', 5); arc(0.72, 1, '#a8261a', 12);
  for (let i = 0; i <= 9; i++) {
    const v = (i / 9) * 0.72, big = i % 2 === 1;
    g.strokeStyle = '#1d140b'; g.lineWidth = big ? 6 : 3; g.beginPath(); g.moveTo(...at(v, R)); g.lineTo(...at(v, R + (big ? 28 : 16))); g.stroke();
    if (big) text(g, String(i), ...at(v, R + 58), 50, { color: '#1d140b', bold: true });
  }
  for (const [v, s] of [[0.86, '+20'], [1, '+40']]) { g.strokeStyle = '#a8261a'; g.lineWidth = 6; g.beginPath(); g.moveTo(...at(v, R)); g.lineTo(...at(v, R + 28)); g.stroke(); text(g, s, ...at(v - 0.012, R + 58), 38, { color: '#a8261a', bold: true }); }
  text(g, 'S', cx, 330, 64, { color: '#1d140b', bold: true });
  const v = Math.max(-0.03, Math.min(1.04, swing * 0.72));
  for (const [dx, c, w] of [[9, 'rgba(60,35,10,.28)', 7], [0, '#0e0a07', 5]]) { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(cx + dx, cy + dx); const [x, y] = at(v, R + 10); g.lineTo(x + dx, y + dx); g.stroke(); }
  return true;
}

// ---------- the scope ----------
// What's within 15 kHz of the dial, drawn by a green trace: a pip for every carrier.

const grass = new Float32Array(170);
let scopeAt = 0;
function drawScope(t, on, warm) {
  if (t - scopeAt < 45) return false;
  scopeAt = t;
  if (!on && !once('scope', 'dark')) return false;
  if (on) keys.scope = null;
  const g = ctx.scope, S = 340;
  g.fillStyle = on ? 'rgba(3,14,8,.42)' : '#07110b'; g.fillRect(0, 0, S, S);
  g.strokeStyle = on ? 'rgba(90,190,120,.16)' : 'rgba(110,140,115,.10)'; g.lineWidth = 1.5;
  for (const k of [-10, -5, 0, 5, 10]) { const x = S / 2 + (k / 15) * S / 2; g.beginPath(); g.moveTo(x, 40); g.lineTo(x, S - 40); g.stroke(); }
  g.beginPath(); g.moveTo(14, 238); g.lineTo(S - 14, 238); g.stroke();
  if (!on) return true;
  const level = spectrum(grass.length);
  g.strokeStyle = `rgba(150,255,170,${0.25 + 0.75 * warm})`; g.lineWidth = 3; g.shadowColor = '#4dff84'; g.shadowBlur = 12;
  g.beginPath();
  level.forEach((v, i) => { grass[i] += (v - grass[i]) * 0.6; const x = 10 + (i / (level.length - 1)) * (S - 20), y = 238 - Math.min(1, grass[i]) * 170 * warm; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
  g.stroke(); g.shadowBlur = 0;
  return true;
}

// ---------- once a frame ----------

let fontReady = false, last = 0;
Promise.all([document.fonts.load(`400 40px Lauscher`), document.fonts.load(`700 40px Lauscher`)]).finally(() => { fontReady = true; });

/** Redraw whatever has changed. Returns the names of the faces that did. */
export function drawPanel(t = performance.now(), { flat = false } = {}) {
  const dt = Math.min(0.1, (t - last) / 1000); last = t;
  const on = !!app.radio?.on, warm = app.radio?.warmth?.() ?? 0, out = [];
  if (once('print', fontReady)) { drawPrint(); drawBadge(); out.push('print', 'badge'); }
  const drum = once('drum', `${fontReady}|${state.settings.era}|${(catalog.broadcasters || []).length}`);
  if (drum) { drawDrum(); out.push('drum'); }
  const rolled = rollDrum(dt), want = dialX(state.settings.tune), was = pointer;
  pointer += Math.abs(want - pointer) < 2e-4 ? want - pointer : (want - pointer) * Math.min(1, dt * 12);
  if (flat && (drum || rolled || pointer !== was || once('strip', flat))) { drawWindow(); out.push('strip'); }
  if (!flat) keys.strip = null;
  if (once('font', fontReady)) keys.counter = keys.meter = null;
  if (drawCounter(dt, on)) out.push('counter');
  if (drawMeter(dt, on)) out.push('meter');
  if (drawScope(t, on, warm)) out.push('scope');
  return out;
}
export const layout = L;
export { size };
