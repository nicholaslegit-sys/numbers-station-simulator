// The knobs. Each is a real, focusable HTML control laid over the picture of the radio: over the
// 3D set the scene moves them to where the knobs appear, over the flat one they sit in place.

import L from './panel-layout.js';
import { state, save } from './store.js';
import { app } from './context.js';
import { $, fmtKhz, toast } from './ui.js';
import { BANDS, MODES, STEPS, bandFor, tune, setBand, setMode, setPower, signalLevel } from './receiver.js';
import { SWEEP, bandAngle, modeAngle, dialFreq } from './panel.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const step = () => state.settings.tuneStep || 1;
const S = () => state.settings;

/** How far each knob is turned now, in radians clockwise from upright. */
export const turns = { tune: 0, fine: 0, volume: 0, static: 0, band: 0, mode: 0, power: 0 };
/** What his hand is on, and since when: the scene moves his arm to it. */
export const touch = { at: '', since: 0, last: -1e9 };
const touched = (at) => { const t = performance.now(); if (touch.at !== at || t - touch.last > 1200) touch.since = t; touch.at = at; touch.last = t; };

let lastF = null, byHand = false;
function sync() {
  const s = S(), f = s.tune;
  if (lastF !== null && f !== lastF && !byHand) { // tuned some other way: the knob follows
    turns.tune += clamp((f - lastF) * 0.12, -2.5, 2.5);
    touched('tune');
  }
  lastF = f;
  turns.volume = -SWEEP + 2 * SWEEP * s.volume;
  turns.static = -SWEEP + 2 * SWEEP * s.noise;
  const b = BANDS.indexOf(bandFor(f)), m = MODES.indexOf(s.rxMode || 'AM');
  turns.band = bandAngle(b); turns.mode = modeAngle(m); turns.power = app.radio?.on ? 1 : 0;
  const says = (id, now, text) => { const el = $(id); el.setAttribute('aria-valuenow', String(now)); el.setAttribute('aria-valuetext', text); };
  says('#k-tune', f, `${fmtKhz(f)} kilohertz`); says('#k-fine', f, `${fmtKhz(f)} kilohertz`); says('#k-drum', f, `${fmtKhz(f)} kilohertz`);
  says('#k-volume', Math.round(s.volume * 100), `${Math.round(s.volume * 100)} percent`);
  says('#k-static', Math.round(s.noise * 100), `${Math.round(s.noise * 100)} percent`);
  says('#k-band', b, `${BANDS[b].label} megahertz`); says('#k-mode', m, MODES[m]);
  for (const id of ['#power', '#key-power']) $(id).setAttribute('aria-pressed', String(!!app.radio?.on));
  $('#key-power').textContent = app.radio?.on ? 'Switch off' : 'Switch on';
  $('#switch-on').hidden = !!app.radio?.on;
  const freq = $('#freq-input');
  if (document.activeElement !== freq) freq.value = fmtKhz(f);
  $('#key-band').value = String(b); $('#key-mode').value = MODES[m]; $('#key-volume').value = s.volume; $('#key-static').value = s.noise;
}

/** A knob you turn: round and round it for the big one, up and down for the rest. */
function turnable(id, { round = false, turn, nudge, done }) {
  const el = $(id);
  let from = null;
  const angle = (e) => { const r = el.getBoundingClientRect(); return Math.atan2(e.clientX - r.left - r.width / 2, -(e.clientY - r.top - r.height / 2)); };
  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(e.pointerId);
    from = { a: angle(e), x: e.clientX, y: e.clientY, t: performance.now(), v: 0, moved: 0 };
    fly = 0;
  });
  el.addEventListener('pointermove', (e) => {
    if (!from) return;
    const t = performance.now(), dt = Math.max(1, t - from.t) / 1000;
    let d;
    if (round) {
      const a = angle(e); d = a - from.a;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      from.a = a;
    } else { d = (e.clientX - from.x - (e.clientY - from.y)) / 60; from.x = e.clientX; from.y = e.clientY; }
    if (!d) return;
    from.moved += Math.abs(d); from.v = 0.6 * from.v + 0.4 * (d / dt); from.t = t;
    turn(d, from.v, e);
  });
  const up = () => { if (from) { const f = from; from = null; done?.(f); } };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', () => { from = null; });
  let wheel = 0;
  el.addEventListener('wheel', (e) => {
    e.preventDefault(); wheel += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? -e.deltaY : e.deltaX;
    const n = Math.trunc(wheel / 24); if (n) { wheel -= n * 24; fly = 0; nudge(clamp(n, -4, 4), e.shiftKey); }
  }, { passive: false });
  el.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key];
    if (k) { e.preventDefault(); fly = 0; nudge(k, e.shiftKey); }
  });
}

/** Tuning by hand: slowly for a few kHz a turn, faster the faster you spin it. */
export const kHzPerTurn = (radPerSec) => 14 * (1 + Math.min(60, (Math.abs(radPerSec) / 5) ** 2));
function spin(d, v) {
  byHand = true; touched('tune'); turns.tune += d;
  tune(S().tune + (d / (2 * Math.PI)) * kHzPerTurn(v));
  byHand = false;
}
let fly = 0; // a flicked knob runs on: its speed in rad/s
function coast(t0) {
  requestAnimationFrame((t) => {
    if (!fly) return;
    const dt = Math.min(0.05, (t - t0) / 1000);
    spin(fly * dt, fly * 0.6);
    fly *= Math.exp(-2.6 * dt);
    if (Math.abs(fly) < 0.8) fly = 0; else coast(t);
  });
}

const level = (key, el) => ({
  turn: (d) => put(key, S()[key] + d * 0.35), nudge: (n) => put(key, S()[key] + n * 0.04, true), done: () => save('settings'), el,
});
function put(key, v, keep) { S()[key] = clamp(Math.round(v * 100) / 100, 0, 1); touched(key === 'noise' ? 'static' : key); app.radio.applyLevels(); sync(); if (keep) save('settings'); }
/** A switch with stops: it moves on once you've turned it far enough, and a click takes the next one. */
function stops(id, k, get, set, n) {
  let acc = 0;
  const go = (i) => { touched(k); set(clamp(i, 0, n - 1)); };
  turnable(id, {
    turn: (d) => { acc += d; if (Math.abs(acc) > 0.45) { go(get() + Math.sign(acc)); acc = 0; } },
    nudge: (d) => go(get() + Math.sign(d)),
    done: (f) => { acc = 0; if (f.moved < 0.08) { touched(k); set((get() + 1) % n); } },
  });
}

export function initControls() {
  app.hooks.turned = sync;
  turnable('#k-tune', { round: true, turn: spin, nudge: (n, big) => tune(S().tune + n * step() * (big ? 10 : 1)), done: (f) => { if (performance.now() - f.t < 90 && Math.abs(f.v) > 4) { fly = clamp(f.v, -26, 26); coast(performance.now()); } } });
  turnable('#k-fine', { turn: (d) => { turns.fine += d; byHand = true; touched('fine'); tune(S().tune + d * 0.06); byHand = false; }, nudge: (n) => { turns.fine += n * 0.12; byHand = true; touched('fine'); tune(S().tune + n * 0.01); byHand = false; } });
  turnable('#k-volume', level('volume')); turnable('#k-static', level('noise'));
  stops('#k-band', 'band', () => BANDS.indexOf(bandFor(S().tune)), setBand, BANDS.length);
  stops('#k-mode', 'mode', () => MODES.indexOf(S().rxMode || 'AM'), (i) => setMode(MODES[i]), MODES.length);

  // the drum: put the pointer where you want it
  const drum = $('#k-drum');
  let on = false;
  const to = (e) => { const r = drum.getBoundingClientRect(); tune(Math.round(dialFreq((e.clientX - r.left) / r.width))); };
  drum.addEventListener('pointerdown', (e) => { if (e.button) return; fly = 0; on = true; drum.setPointerCapture(e.pointerId); to(e); });
  drum.addEventListener('pointermove', (e) => { if (on) to(e); });
  drum.addEventListener('pointerup', () => { on = false; });
  drum.addEventListener('wheel', (e) => { e.preventDefault(); fly = 0; tune(S().tune + (e.deltaY > 0 || e.deltaX < 0 ? -1 : 1) * step() * (e.shiftKey ? 10 : 1)); }, { passive: false });
  drum.addEventListener('keydown', (e) => { const k = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key]; if (k) { e.preventDefault(); tune(S().tune + k * step()); } });

  const flip = () => { touched('power'); setPower(!app.radio.on); };
  for (const id of ['#power', '#key-power', '#switch-on']) $(id).addEventListener('click', flip);

  const freq = $('#freq-input');
  freq.addEventListener('focus', () => freq.select());
  freq.addEventListener('blur', () => { freq.value = fmtKhz(S().tune); });
  freq.addEventListener('change', () => {
    const f = parseFloat(freq.value.replace(',', '.'));
    if (Number.isFinite(f) && f >= 100 && f <= 30000) tune(f);
    else toast('Enter a frequency between 100 and 30000 kHz.', 'error');
  });
  freq.addEventListener('keydown', (e) => { if (e.key === 'Enter') freq.blur(); });

  // the plain keys, for small screens and fingers
  const fill = (id, list) => { $(id).innerHTML = list.map(([v, l]) => `<option value="${v}">${l}</option>`).join(''); };
  fill('#key-step', STEPS); fill('#key-band', BANDS.map((b, i) => [i, `${b.label} MHz`])); fill('#key-mode', MODES.map((m) => [m, m]));
  $('#key-step').value = String(step());
  $('#key-step').addEventListener('change', (e) => { S().tuneStep = Number(e.target.value); save('settings'); });
  $('#key-band').addEventListener('change', (e) => setBand(Number(e.target.value)));
  $('#key-mode').addEventListener('change', (e) => setMode(e.target.value));
  $('#key-down').addEventListener('click', () => tune(S().tune - step())); $('#key-up').addEventListener('click', () => tune(S().tune + step()));
  for (const [id, key] of [['#key-volume', 'volume'], ['#key-static', 'noise']]) { $(id).addEventListener('input', (e) => put(key, Number(e.target.value))); $(id).addEventListener('change', () => save('settings')); }

  setMode(S().rxMode || 'AM', false);
  tune(S().tune, false);
  touch.at = '';
}

/** Four times a second: the readout a screen reader gets from the meter. */
export function readMeter() {
  const m = $('#smeter'), v = Math.round(signalLevel() * 9);
  if (m.getAttribute('aria-valuenow') === String(v)) return;
  m.setAttribute('aria-valuenow', String(v)); m.setAttribute('aria-valuetext', v ? `S${v}` : 'No signal');
}

/** Where each control goes. rect(name) gives [x, y, w, h] in CSS lengths, for a circle or a window. */
export const PLACES = { '#k-tune': 'tune', '#k-fine': 'fine', '#k-volume': 'volume', '#k-static': 'static', '#k-band': 'band', '#k-mode': 'mode', '#power': 'power', '#k-drum': 'drum', '.counter-field': 'counter', '#smeter': 'meter', '#k-scope': 'scope' };
export function boxOf(k) {
  const o = L[k];
  if (o.r) { const r = o.r * (k === 'tune' || k === 'power' ? 1.1 : 1.3); return [o.x - r, o.y - r, o.x + r, o.y + r]; }
  return [o.x0, o.y0, o.x1, o.y1];
}
