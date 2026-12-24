// The receiver: what the dial is on, how well it comes in, and the slip of paper that says
// what you hear. Drives the Player. The knobs themselves are in controls.js.

import { state, save, now, listener } from './store.js';
import { app, onAir, contentOf, titleOf } from './context.js';
import { $, esc, fmtKhz, fmtUTC } from './ui.js';
import { eventAt } from './core/formats.js';
import { fmtDuration } from './core/util.js';
import { demod } from './core/demod.js';
import { propagation, siteFor } from './core/propagation.js';
import { websdrUrl } from './catalog.js';
import { sUnits, kiwiPageUrl } from './kiwi.js';

export const BANDS = [
  { id: 'mf', label: '0.1–3', lo: 100, hi: 3000 },
  { id: 'b3', label: '3–5', lo: 3000, hi: 5000 },
  { id: 'b5', label: '5–7', lo: 5000, hi: 7000 },
  { id: 'b7', label: '7–10', lo: 7000, hi: 10000 },
  { id: 'b10', label: '10–14', lo: 10000, hi: 14000 },
  { id: 'b14', label: '14–20', lo: 14000, hi: 20000 },
  { id: 'b20', label: '20–30', lo: 20000, hi: 30000 },
];

// Broadcast bands printed on old receiver dials.
export const METER_BANDS = [
  ['160m', 1810, 2000], ['120m', 2300, 2495], ['90m', 3200, 3400], ['75m', 3900, 4000], ['60m', 4750, 5060],
  ['49m', 5900, 6200], ['41m', 7200, 7450], ['31m', 9400, 9900], ['25m', 11600, 12100], ['22m', 13570, 13870],
  ['19m', 15100, 15800], ['16m', 17480, 17900], ['15m', 18900, 19020], ['13m', 21450, 21850], ['11m', 25670, 26100],
];

const TUNE_WIDTH = 3; // kHz either side where a station is audible

let tuned = null;      // { tx, strength, detune }
let onAirNow = [];

export const MODES = ['AM', 'USB', 'LSB', 'CW'];
export const STEPS = [[0.01, '10 Hz'], [0.1, '100 Hz'], [1, '1 kHz'], [5, '5 kHz']];
const step = () => state.settings.tuneStep || 1;

export function bandFor(f) {
  return BANDS.find((b) => f >= b.lo && f < b.hi) || BANDS[BANDS.length - 1];
}

const roundHz = (f) => Math.round(f * 100) / 100; // the dial reads to 10 Hz

/** The demodulator: AM, USB, LSB or CW. */
export function setMode(m, persist = true) {
  state.settings.rxMode = MODES.includes(m) ? m : 'AM';
  app.hooks.turned?.();
  if (persist) { save('settings'); update(); }
}

export async function setPower(on) {
  if (!on) {
    app.hooks.stopLive?.();
    app.radio.powerOff();
  } else if (!app.radio.on) {
    await app.radio.powerOn();
    app.player.stop();
    tuned = null;
    update();
  }
  document.body.classList.toggle('powered', app.radio.on);
  app.hooks.turned?.();
}

export function tune(freq, persist = true) {
  state.settings.tune = Math.min(30000, Math.max(100, roundHz(freq)));
  app.hooks.turned?.();
  update();
  if (persist) {
    clearTimeout(tune.t);
    tune.t = setTimeout(() => save('settings'), 600);
  }
}

/** Turn to a band (by its place on the switch), keeping to the middle of it. */
export function setBand(i) {
  const b = BANDS[Math.max(0, Math.min(BANDS.length - 1, i))];
  if (b !== bandFor(state.settings.tune)) tune(Math.round((b.lo + b.hi) / 2));
}

/** What the S-meter reads now: 0 for nothing, 1 for S9. */
export function signalLevel() {
  if (!app.radio?.on) return 0;
  if (app.live) return app.live.dBm == null ? 0 : sUnits(app.live.dBm) / 9;
  return tuned ? tuned.level * (0.55 + 0.45 * app.radio.fade) : 0.02;
}

/** The nearest of a station's frequencies within earshot of the dial (kHz off), or null. */
function nearestOff(tx, f) {
  let best = null;
  for (const x of tx.freqs?.length ? tx.freqs : [tx.freq]) {
    if (x == null) continue;
    const df = f - x;
    if (Math.abs(df) <= TUNE_WIDTH && (best == null || Math.abs(df) < Math.abs(best))) best = df;
  }
  return best;
}

/** How well this transmitter reaches you on f right now (your own networks and samples always do). */
function reach(tx, f, t) {
  const where = tx.kind !== 'demo' && (tx.station?.country || tx.broadcaster?.country);
  const site = where && siteFor(where);
  return site ? propagation(f, site, listener(), t) : 1;
}

/** Called every 250 ms: who's on air, what we're tuned to, feed the player. */
export function update() {
  const f = state.settings.tune;
  const t = now();
  const rx = state.settings.rxMode || 'AM';
  onAirNow = onAir();
  let best = null;
  for (const tx of onAirNow) {
    const detune = nearestOff(tx, f);
    if (detune == null) continue;
    const dm = demod(tx.mode, rx, detune * 1000, tx.station?.recording?.toneHz);
    const strength = reach(tx, f, t);
    const level = strength * Math.min(1, dm.gain + (dm.whistle ? 0.3 : 0)); // what the S-meter sees
    if (level > 0 && (!best || level > best.level)) best = { tx, strength, detune, dm, level };
  }
  tuned = best;
  app.tuned = best;
  app.clarity = best ? best.dm.clarity * Math.min(1, best.strength / 0.25) : 0;
  // the demodulator first: the player may sound its first event straight away
  app.radio.setDemod(best?.dm || null, rx === 'CW');
  app.radio.setTuning(best ? best.strength : 0, best ? best.detune : 0);
  const bc = best?.tx.kind === 'broadcast' ? best.tx.broadcaster : null;
  const rec = !bc && best?.tx.station?.recording;
  app.radio.setStream(bc || (rec ? { stream: rec.url, loop: true, start: best.tx.start } : null));
  app.hooks.syncLive?.(best);
  if (app.live) {
    if (app.player.current) app.player.stop();
  } else if (best && !bc) {
    const c = contentOf(best.tx);
    app.player.set({ key: best.tx.key, start: best.tx.start, script: c.script, voice: c.voice, meta: best.tx, content: c, recording: rec || null });
  } else if (app.player.current) {
    app.player.stop();
  }
  renderOnAir();
}

export function tunedTx() {
  return tuned;
}

let onAirKey = '';

function renderOnAir() {
  const box = $('#onair');
  const s = tuned;
  if (app.live) { renderLive(box, s); return; }
  const rx = state.settings.rxMode || 'AM';
  if (!s) {
    const msg = app.radio.on ? `Only static on ${fmtKhz(state.settings.tune)} kHz ${rx}. Stations keep to their hours. The schedule on the notice board has the times, frequencies and modes; tune there slowly.` : `The set is off. Switch it on, then turn the big knob.`;
    if (onAirKey !== msg) { onAirKey = msg; box.innerHTML = `<p class="onair-idle">${esc(msg)}</p>`; }
    return;
  }
  if (app.clarity < 0.5) {
    const msg = hintFor(s, rx);
    const key = `?|${msg}|${app.radio.on}`;
    if (onAirKey !== key) {
      onAirKey = key;
      box.innerHTML = `<div class="onair-head"><h2>Unidentified signal</h2><span class="badge badge-sim">${esc(rx)}</span></div>
        <p>${esc(msg)}</p>${app.radio.on ? '' : '<p class="hint">The set is off. Switch it on to hear this.</p>'}`;
    }
    return;
  }
  const tx = s.tx;
  const station = tx.kind !== 'net' ? tx.station : null;
  const bc = tx.kind === 'broadcast' ? tx.broadcaster : null;
  const key = `${tx.key}|${app.radio.on}`;
  if (onAirKey !== key) {
    onAirKey = key;
    const kind = tx.kind === 'net'
      ? '<span class="badge badge-net">Your network</span>'
      : bc ? (bc.closed ? `<span class="badge badge-sim">Closed ${esc(String(bc.closed).match(/\d{4}/)?.[0] || bc.closed)}</span>` : `<span class="badge badge-live">${bc.stream ? 'Live stream' : 'Real station'}</span>`)
      : tx.kind === 'demo' ? `<span class="badge badge-sim">${tx.net ? 'Preview' : 'Sample'}</span>`
      : station?.recording ? `<a class="badge badge-live" href="${esc(station.recording.page)}" target="_blank" rel="noopener" title="${esc(station.recording.license)}, ${esc(station.recording.author)}, from ${esc(station.recording.source)}">Real recording</a>` : '<span class="badge badge-sim">Simulated imitation</span>';
    const rec = tx.kind !== 'demo' && station?.recording;
    const links = bc?.closed
      ? `<a href="${esc(bc.recording.page)}" target="_blank" rel="noopener">The recording on Wikimedia Commons</a>`
      : bc
      ? `${bc.sources?.[0] ? `<a href="${esc(bc.sources[0])}" target="_blank" rel="noopener">Schedule source</a>` : ''}`
      : station ? `<a href="#/stations/${esc(station.id)}">About ${esc(station.id)}</a>` : tx.netId ? `<a href="#/pads/${esc(tx.netId)}">Open network</a>` : '';
    box.innerHTML = `
      <div class="onair-head"><h2>${esc(titleOf(tx))}</h2>${kind}</div>
      <p class="onair-meta"><span data-f="freq"></span><span data-f="started"></span><span data-f="left"></span></p>
      <div class="progress" role="progressbar" aria-label="Transmission progress" aria-valuemin="0" aria-valuemax="100"><span></span></div>
      <div class="onair-actions">
        <button type="button" data-act="log">Log it</button>
        ${links}
        ${station || (bc && !bc.closed) ? `<a href="${esc(websdrUrl(nearestFreq(tx, state.settings.tune), tx.mode))}" target="_blank" rel="noopener">Hear it on shortwave (WebSDR)</a>` : ''}
      </div>
      ${rec ? `<p class="muted small">${tx.continuous ? `${esc(rec.what[0].toUpperCase() + rec.what.slice(1))}, recorded off the air and looped into the static.` : `A real off-air recording of ${esc(station.id)} (${esc(rec.what)}), played into the static during this scheduled slot, so the groups are that recording's, not today's.`} ${esc(rec.license)}, ${esc(rec.author)}, from <a href="${esc(rec.page)}" target="_blank" rel="noopener">${esc(rec.source)}</a>.</p>` : ''}
      ${bc?.closed ? `<p class="muted small">${esc(bc.notes || '')} Nothing is on ${esc(fmtKhz(nearestFreq(tx, state.settings.tune)))} kHz now: you're hearing ${esc(bc.recording.what)}, an archive recording looped into the static (${esc(bc.recording.license)}, ${esc(bc.recording.author)}).</p>` : ''}
      ${bc && !bc.closed && !app.live ? `<p class="muted small">${bc.stream ? 'The broadcaster\'s own internet stream, mixed into the static. The frequency and hours are its real shortwave ones.' : 'No stream to play here: connect a KiwiSDR to hear it off the air.'}</p>` : ''}
      ${app.radio.on ? '' : '<p class="hint">The set is off. Switch it on to hear this.</p>'}`;
    box.querySelector('[data-act="log"]').onclick = () => app.hooks.openLog({ fromTx: tx });
  }
  const t = now();
  const c = contentOf(tx);
  const dur = tx.continuous ? tx.end - tx.start : c.script.duration;
  const pct = Math.min(100, ((t - tx.start) / dur) * 100);
  const set = (f, v) => { const el = box.querySelector(`[data-f="${f}"]`); if (el && el.textContent !== v) el.textContent = v; };
  set('freq', `${fmtKhz(nearestFreq(tx, state.settings.tune))} kHz`);
  set('started', bc?.closed ? `On the air ${bc.yearsOnAir || ''}`.trim() : bc ? `On air ${fmtUTC(tx.start)}–${fmtUTC(tx.end)} UTC` : tx.continuous ? 'Around the clock' : `Started ${fmtUTC(tx.start)} UTC`);
  set('left', bc?.closed || (tx.continuous && !bc) ? '' : `${fmtDuration(Math.max(0, tx.start + dur - t))} left`);
  const bar = box.querySelector('.progress');
  bar.hidden = !!bc?.closed;
  bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  bar.firstElementChild.style.width = `${pct}%`;
}

function renderLive(box, s) {
  const L = app.live;
  const f = state.settings.tune;
  const key = `live|${L.status}|${s?.tx.key || ''}`;
  if (onAirKey !== key) {
    onAirKey = key;
    box.innerHTML = `
      <div class="onair-head"><h2>${s ? esc(titleOf(s.tx)) : 'Live receiver'}</h2><span class="badge badge-live">Live · KiwiSDR</span></div>
      <p class="onair-meta"><span data-f="freq"></span><span data-f="sig"></span><span>${esc(L.host)}</span></p>
      <p class="muted small">${L.status === 'connecting' ? `Connecting to ${esc(L.host)}…` : s ? 'Scheduled on this frequency now. What you hear is the real signal, if it is getting through. Listening for 30 s or more logs it, with a recording.' : 'Real audio from the receiver. Tune to a scheduled station\'s frequency (the Schedule has them) to log and record it.'}</p>
      <div class="onair-actions">
        <button type="button" data-act="log">Log it</button>
        <button type="button" data-act="rec" aria-pressed="false">Record</button>
        <a data-f="page" target="_blank" rel="noopener">Open on the KiwiSDR's page</a>
        <button type="button" class="quiet" data-act="stop">Disconnect</button>
      </div>`;
    box.querySelector('[data-act="log"]').onclick = () => app.hooks.openLog(s ? { fromTx: s.tx } : { station: '', freq: f });
    box.querySelector('[data-act="stop"]').onclick = () => app.hooks.stopLive?.();
    box.querySelector('[data-act="rec"]').onclick = () => app.hooks.toggleRecord?.();
  }
  const set = (k, v) => { const el = box.querySelector(`[data-f="${k}"]`); if (el && el.textContent !== v) el.textContent = v; };
  set('freq', `${fmtKhz(f)} kHz ${(L.mode || '').toUpperCase()}`);
  set('sig', L.dBm == null ? '' : `${L.dBm.toFixed(0)} dBm (S${Math.round(sUnits(L.dBm))})`);
  const rec = box.querySelector('[data-act="rec"]');
  const recText = L.rec ? `Stop recording (${fmtDuration(now() - L.rec.began)})` : 'Record';
  if (rec.textContent !== recText) { rec.textContent = recText; rec.setAttribute('aria-pressed', String(!!L.rec)); }
  const page = box.querySelector('[data-f="page"]');
  const href = kiwiPageUrl(L.cfg, f, L.mode || 'am');
  if (page.getAttribute('href') !== href) page.setAttribute('href', href);
}

/** What a listener would make of a signal they can't copy yet. */
function hintFor(s, rx) {
  const { dm, strength, tx } = s;
  if (strength < 0.25) return 'Something faint, mostly lost in the noise. The band may not be open between here and the transmitter at this hour: try its other frequencies, or come back later.';
  if (dm.kind === 'envelope') return /CW|MCW/i.test(tx.mode || '') ? 'Only clicks and thumps, like a carrier keyed on and off. Morse needs the CW mode (or USB) to become a tone.' : 'A rhythmic, garbled sound with no carrier under it. An AM detector can\'t make sense of single sideband or data: try USB.';
  if (dm.kind === 'invert') return 'It sounds back to front, like speech played through a scrambler: that\'s the other sideband. Try the other one.';
  if (!dm.gain && dm.whistle) return 'A steady whistle: a carrier just off the dial. Tune toward it until the whistle drops to nothing.';
  if (rx === 'CW') return 'Muffled, through the narrow CW filter. Voice needs a wider mode.';
  if (dm.kind === 'shift') return 'Nearly: a voice, but squeaky or growling. Single sideband has to be tuned to within a few tens of hertz: step in 10 Hz until it sounds natural.';
  return 'Off to one side of a signal. Tune closer.';
}

function nearestFreq(tx, f) {
  const freqs = tx.freqs?.length ? tx.freqs : [tx.freq];
  return freqs.reduce((a, b) => (Math.abs(b - f) < Math.abs(a - f) ? b : a));
}

// ---------- the scope ----------

const SPAN = 30; // kHz across the screen

/** Signal strength across the band around the dial, as n levels from 0 to 1. */
export function spectrum(n) {
  const level = new Float32Array(n);
  const t = now();
  if (app.live && app.radio.analyser) {
    // real audio: its spectrum, 0 to 6 kHz across the screen
    const an = app.radio.analyser, bins = new Uint8Array(an.frequencyBinCount);
    an.getByteFrequencyData(bins);
    const top = Math.floor((6000 / (app.radio.ctx.sampleRate / 2)) * bins.length);
    for (let i = 0; i < n; i++) level[i] = Math.pow(bins[Math.floor((i / n) * top)] / 255, 1.6);
    return level;
  }
  const noise = 0.05 + state.settings.noise * 0.16;
  for (let i = 0; i < n; i++) level[i] = Math.random() * noise;
  for (const tx of onAirNow) {
    let busy = false, kind = 'say';
    if (tx.kind === 'broadcast' || tx.station?.recording) busy = Math.random() > 0.15;
    else if (app.player.current?.tx.key === tx.key) {
      const a = app.player.activity();
      busy = !!a?.busy; kind = a?.kind || kind;
    } else {
      const { script } = contentOf(tx), at = (t - tx.start) % script.duration, ev = script.events[eventAt(script, at)];
      if (ev) { kind = ev.kind; busy = at - ev.t < ev.d * 0.75; }
    }
    for (const f of tx.freqs?.length ? tx.freqs : [tx.freq]) {
      if (f == null || Math.abs(f - state.settings.tune) > SPAN * 0.7) continue;
      const mid = ((f - state.settings.tune) / SPAN + 0.5) * n, keyed = ['morse', 'tones', 'marker'].includes(kind);
      const carrier = (keyed ? (busy ? 1 : 0.12) : 0.85) * reach(tx, f, t), side = kind === 'say' && busy ? 2.6 : kind === 'interval' ? 1.4 : 0;
      const half = (side / SPAN) * n;
      for (let i = Math.max(0, Math.floor(mid - half - 4)); i < Math.min(n, mid + half + 4); i++) {
        const d = Math.abs(i - mid);
        level[i] = Math.max(level[i], carrier * Math.max(0, 1 - d / 2.4), d < half ? 0.42 * carrier * (1 - d / half) * (0.5 + Math.random() * 0.5) : 0);
      }
    }
  }
  return level;
}
