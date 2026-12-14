// The receiver panel: slide-rule dial, tuning, signal meter, waterfall,
// and the "now on air" readout. Drives the Player.

import { state, save, now } from './store.js';
import { app, onAir, transmissions, contentOf, titleOf } from './context.js';
import { $, $$, esc, fmtKhz, fmtUTC, toast } from './ui.js';
import { eventAt } from './core/formats.js';
import { fmtDuration, MIN } from './core/util.js';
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
const METER_BANDS = [
  ['160m', 1810, 2000], ['120m', 2300, 2495], ['90m', 3200, 3400], ['75m', 3900, 4000], ['60m', 4750, 5060],
  ['49m', 5900, 6200], ['41m', 7200, 7450], ['31m', 9400, 9900], ['25m', 11600, 12100], ['22m', 13570, 13870],
  ['19m', 15100, 15800], ['16m', 17480, 17900], ['15m', 18900, 19020], ['13m', 21450, 21850], ['11m', 25670, 26100],
];

const TUNE_WIDTH = 3; // kHz either side where a station is audible

let band = BANDS[2];
let tuned = null;      // { tx, strength, detune }
let onAirNow = [];
let markersKey = '';

export function bandFor(f) {
  return BANDS.find((b) => f >= b.lo && f < b.hi) || BANDS[BANDS.length - 1];
}

export function initReceiver() {
  band = bandFor(state.settings.tune);
  const bandBox = $('#bands');
  bandBox.innerHTML = BANDS.map((b) => `<button type="button" data-band="${b.id}" aria-pressed="false">${b.label}<small> MHz</small></button>`).join('');
  bandBox.addEventListener('click', (e) => {
    const b = e.target.closest('[data-band]');
    if (!b) return;
    const nb = BANDS.find((x) => x.id === b.dataset.band);
    tune(Math.round((nb.lo + nb.hi) / 2));
  });

  const dial = $('#dial');
  let dragging = false;
  const fromX = (clientX) => {
    const r = dial.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return band.lo + x * (band.hi - band.lo);
  };
  dial.addEventListener('pointerdown', (e) => {
    const marker = e.target.closest('[data-tune]');
    if (marker) { tune(Number(marker.dataset.tune)); return; }
    dragging = true;
    dial.setPointerCapture(e.pointerId);
    tune(Math.round(fromX(e.clientX)));
  });
  dial.addEventListener('pointermove', (e) => { if (dragging) tune(Math.round(fromX(e.clientX))); });
  dial.addEventListener('pointerup', () => { dragging = false; });
  dial.addEventListener('wheel', (e) => {
    e.preventDefault();
    const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    tune(round1(state.settings.tune + (e.deltaY > 0 || e.deltaX > 0 ? -step : step)));
  }, { passive: false });
  dial.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 1;
    const map = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, PageDown: -10, PageUp: 10 };
    if (map[e.key] !== undefined) { e.preventDefault(); tune(round1(state.settings.tune + map[e.key])); }
  });

  const input = $('#freq-input');
  input.addEventListener('change', () => {
    const f = parseFloat(input.value.replace(',', '.'));
    if (Number.isFinite(f) && f >= 100 && f <= 30000) tune(round1(f));
    else { input.value = fmtKhz(state.settings.tune); toast('Enter a frequency between 100 and 30000 kHz.', 'error'); }
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });

  $('#seek-down').addEventListener('click', () => seek(-1));
  $('#seek-up').addEventListener('click', () => seek(1));

  $('#power').addEventListener('click', () => setPower(!app.radio.on));

  const vol = $('#vol');
  vol.value = state.settings.volume;
  vol.addEventListener('input', () => { state.settings.volume = Number(vol.value); app.radio.applyLevels(); });
  vol.addEventListener('change', () => save('settings'));
  const noise = $('#noise');
  noise.value = state.settings.noise;
  noise.addEventListener('input', () => { state.settings.noise = Number(noise.value); app.radio.applyLevels(); });
  noise.addEventListener('change', () => save('settings'));

  window.addEventListener('resize', () => { markersKey = ''; drawDial(); });
  tune(state.settings.tune, false);
  requestAnimationFrame(drawWaterfall);
}

const round1 = (f) => Math.round(f * 10) / 10;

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
  $('#power').setAttribute('aria-pressed', String(app.radio.on));
  document.body.classList.toggle('powered', app.radio.on);
}

export function tune(freq, persist = true) {
  const f = Math.min(30000, Math.max(100, round1(freq)));
  state.settings.tune = f;
  const nb = bandFor(f);
  if (nb !== band) { band = nb; markersKey = ''; }
  $('#freq-input').value = fmtKhz(f);
  const dial = $('#dial');
  dial.setAttribute('aria-valuenow', String(f));
  dial.setAttribute('aria-valuetext', `${fmtKhz(f)} kilohertz`);
  dial.setAttribute('aria-valuemin', String(band.lo));
  dial.setAttribute('aria-valuemax', String(band.hi));
  $$('#bands [data-band]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.band === band.id)));
  drawDial();
  update();
  if (persist) {
    clearTimeout(tune.t);
    tune.t = setTimeout(() => save('settings'), 600);
  }
}

function seek(dir) {
  const f = state.settings.tune;
  const freqs = [...new Set(onAir().flatMap((t) => (t.freqs?.length ? t.freqs : [t.freq])).filter((x) => x != null))].sort((a, b) => a - b);
  const next = dir > 0 ? freqs.find((x) => x > f + 0.5) : freqs.reverse().find((x) => x < f - 0.5);
  if (next) tune(next);
  else toast(dir > 0 ? 'Nothing on air above this frequency right now.' : 'Nothing on air below this frequency right now.');
}

function strengthFor(tx, f) {
  const freqs = (tx.freqs?.length ? tx.freqs : [tx.freq]).filter((x) => x != null);
  let best = { strength: 0, detune: 99 };
  for (const x of freqs) {
    const df = f - x;
    const a = Math.abs(df);
    if (a > TUNE_WIDTH) continue;
    const s = a <= 0.4 ? 1 : 1 - ((a - 0.4) / (TUNE_WIDTH - 0.4)) * 0.85;
    if (s > best.strength) best = { strength: s, detune: df };
  }
  return best;
}

/** Called every 250 ms: who's on air, what we're tuned to, feed the player. */
export function update() {
  const f = state.settings.tune;
  onAirNow = onAir();
  let best = null;
  for (const tx of onAirNow) {
    const s = strengthFor(tx, f);
    if (s.strength > 0 && (!best || s.strength > best.strength)) best = { tx, ...s };
  }
  tuned = best;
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
  app.radio.setTuning(best ? best.strength : 0, best ? best.detune : 0);
  renderOnAir();
  drawMarkersIfChanged();
}

export function tunedTx() {
  return tuned;
}

let onAirKey = '';

function renderOnAir() {
  const box = $('#onair');
  const s = tuned;
  const meter = $('#smeter');
  const level = app.live
    ? (app.live.dBm == null ? 0 : Math.round(sUnits(app.live.dBm)))
    : s ? Math.round(s.strength * (app.radio.on ? (0.55 + 0.45 * app.radio.fade) : 1) * 9) : 0;
  meter.style.setProperty('--level', String(level / 9));
  meter.setAttribute('aria-valuenow', String(level));
  meter.setAttribute('aria-valuetext', level ? `S${level}` : 'No signal');
  if (app.live) { renderLive(box, s); return; }
  if (!s) {
    const count = onAirNow.length;
    const msg = count
      ? `No station within ${TUNE_WIDTH} kHz. ${count} on air now: press Seek, or pick one on the Listen page.`
      : 'Nothing on air right now. The Schedule page lists what is coming up.';
    if (onAirKey !== msg) { onAirKey = msg; box.innerHTML = `<p class="onair-idle">${esc(msg)}</p>`; }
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
      : tx.kind === 'demo' ? '<span class="badge badge-sim">Sample</span>'
      : station?.recording ? '<span class="badge badge-live">Real recording</span>' : '<span class="badge badge-sim">Simulated imitation</span>';
    const rec = tx.kind !== 'demo' && station?.recording;
    const links = bc?.closed
      ? `<a href="${esc(bc.recording.page)}" target="_blank" rel="noopener">The recording on Wikimedia Commons</a>`
      : bc
      ? `${bc.sources?.[0] ? `<a href="${esc(bc.sources[0])}" target="_blank" rel="noopener">Schedule source</a>` : ''}`
      : station ? `<a href="#/stations/${esc(station.id)}">About ${esc(station.id)}</a>` : `<a href="#/pads/${esc(tx.netId)}">Open network</a>`;
    box.innerHTML = `
      <div class="onair-head"><h2>${esc(titleOf(tx))}</h2>${kind}</div>
      <p class="onair-meta"><span data-f="freq"></span><span data-f="started"></span><span data-f="left"></span><span data-f="detune" class="detune"></span></p>
      <div class="progress" role="progressbar" aria-label="Transmission progress" aria-valuemin="0" aria-valuemax="100"><span></span></div>
      <div class="onair-actions">
        <button type="button" data-act="log">Log it</button>
        ${links}
        ${station || (bc && !bc.closed) ? `<a href="${esc(websdrUrl(nearestFreq(tx, state.settings.tune), tx.mode))}" target="_blank" rel="noopener">Hear it on shortwave (WebSDR)</a>` : ''}
      </div>
      ${rec ? `<p class="muted small">${tx.continuous ? `${esc(rec.what[0].toUpperCase() + rec.what.slice(1))}, recorded off the air and looped into the static.` : `A real off-air recording of ${esc(station.id)} (${esc(rec.what)}), played into the static during this scheduled slot, so the groups are that recording's, not today's.`} ${esc(rec.license)}, ${esc(rec.author)}, from <a href="${esc(rec.page)}" target="_blank" rel="noopener">${esc(rec.source)}</a>.</p>` : ''}
      ${bc?.closed ? `<p class="muted small">${esc(bc.notes || '')} Nothing is on ${esc(fmtKhz(nearestFreq(tx, state.settings.tune)))} kHz now: you're hearing ${esc(bc.recording.what)}, an archive recording looped into the static (${esc(bc.recording.license)}, ${esc(bc.recording.author)}).</p>` : ''}
      ${bc && !bc.closed && !app.live ? `<p class="muted small">${bc.stream ? 'The broadcaster\'s own internet stream, mixed into the static. The frequency and hours are its real shortwave ones.' : 'No stream to play here: connect a KiwiSDR to hear it off the air.'}</p>` : ''}
      ${app.radio.on ? '' : '<p class="hint">Power is off. Press Power to hear it.</p>'}`;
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
  set('detune', Math.abs(s.detune) > 0.15 ? `${s.detune > 0 ? '+' : ''}${s.detune.toFixed(1)} kHz off tune` : '');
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
      <p class="muted small">${L.status === 'connecting' ? `Connecting to ${esc(L.host)}…` : s ? 'Scheduled on this frequency now. What you hear is the real signal, if it is getting through. Listening for 30 s or more logs it, with a recording.' : 'Real audio from the receiver. Tune to a scheduled station (Seek, or the Listen page) to log and record it.'}</p>
      <div class="onair-actions">
        <button type="button" data-act="log">Log it</button>
        <a data-f="page" target="_blank" rel="noopener">Open on the KiwiSDR's page</a>
        <button type="button" class="quiet" data-act="stop">Disconnect</button>
      </div>`;
    box.querySelector('[data-act="log"]').onclick = () => app.hooks.openLog(s ? { fromTx: s.tx } : { station: '', freq: f });
    box.querySelector('[data-act="stop"]').onclick = () => app.hooks.stopLive?.();
  }
  const set = (k, v) => { const el = box.querySelector(`[data-f="${k}"]`); if (el && el.textContent !== v) el.textContent = v; };
  set('freq', `${fmtKhz(f)} kHz ${(L.mode || '').toUpperCase()}`);
  set('sig', L.dBm == null ? '' : `${L.dBm.toFixed(0)} dBm (S${Math.round(sUnits(L.dBm))})`);
  const page = box.querySelector('[data-f="page"]');
  const href = kiwiPageUrl(L.cfg, f, L.mode || 'am');
  if (page.getAttribute('href') !== href) page.setAttribute('href', href);
}

function nearestFreq(tx, f) {
  const freqs = tx.freqs?.length ? tx.freqs : [tx.freq];
  return freqs.reduce((a, b) => (Math.abs(b - f) < Math.abs(a - f) ? b : a));
}

// ---------- dial drawing ----------

export function niceStep(range) {
  const target = range / 40;
  return [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => s >= target) || 1000;
}

function drawDial() {
  const svg = $('#dial-scale');
  const W = 1000, H = 120;
  const { lo, hi } = band;
  const x = (f) => ((f - lo) / (hi - lo)) * W;
  const step = niceStep(hi - lo);
  let ticks = '';
  for (let f = Math.ceil(lo / step) * step; f <= hi; f += step) {
    const major = f % (step * 5) === 0;
    ticks += `<line x1="${x(f)}" x2="${x(f)}" y1="${major ? 58 : 66}" y2="78" class="${major ? 'tick-major' : 'tick'}"/>`;
    if (major) ticks += `<text x="${x(f)}" y="98" class="tick-label">${f / 1000}</text>`;
  }
  let meters = '';
  for (const [name, a, b] of METER_BANDS) {
    if (b < lo || a > hi) continue;
    const x1 = Math.max(0, x(a)), x2 = Math.min(W, x(b));
    meters += `<rect x="${x1}" y="82" width="${Math.max(2, x2 - x1)}" height="4" class="meter-band"/><text x="${(x1 + x2) / 2}" y="114" class="meter-label">${name}</text>`;
  }
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<g class="scale">${ticks}${meters}</g><g id="dial-markers"></g>`;
  markersKey = '';
  drawMarkersIfChanged();
  $('#needle').style.left = `${((state.settings.tune - lo) / (hi - lo)) * 100}%`;
}

function drawMarkersIfChanged() {
  const t = now();
  const soon = transmissions(t, t + 60 * MIN).filter((x) => x.start > t);
  const live = onAirNow;
  const key = `${band.id}|${live.map((x) => x.key).join()}|${soon.map((x) => x.key).join()}`;
  if (key === markersKey) return;
  markersKey = key;
  const g = $('#dial-markers');
  if (!g) return;
  const { lo, hi } = band;
  const W = 1000;
  const x = (f) => ((f - lo) / (hi - lo)) * W;
  const items = [];
  const seen = new Set();
  const add = (tx, liveNow) => {
    for (const f of tx.freqs?.length ? tx.freqs : [tx.freq]) {
      if (f == null || f < lo || f > hi) continue;
      const id = `${f}|${liveNow}`;
      const label = tx.kind === 'net' ? tx.net.name : tx.stationId;
      if (seen.has(id + label)) continue;
      seen.add(id + label);
      items.push({ f, liveNow, label, tip: `${titleOf(tx)} · ${fmtKhz(f)} kHz · ${liveNow ? 'on air now' : `starts ${fmtUTC(tx.start)} UTC`}` });
    }
  };
  live.forEach((tx) => add(tx, true));
  soon.forEach((tx) => add(tx, false));
  // stagger labels so neighbours don't overprint
  items.sort((a, b) => a.f - b.f);
  let lastX = -999, row = 0;
  g.innerHTML = items.map((it) => {
    const px = x(it.f);
    row = px - lastX < 46 ? (row + 1) % 3 : 0;
    lastX = px;
    const y = 10 + row * 14;
    return `<g class="marker ${it.liveNow ? 'live' : 'soon'}" data-tune="${it.f}" role="button" aria-label="${esc(it.tip)}"><title>${esc(it.tip)}</title><line x1="${px}" x2="${px}" y1="${y + 4}" y2="56"/><text x="${px}" y="${y}">${esc(it.label)}</text><rect x="${px - 12}" y="${y - 12}" width="24" height="70" fill="transparent"/></g>`;
  }).join('');
}

// ---------- waterfall ----------
// A synthetic RF waterfall ±15 kHz around the dial: carriers of on-air stations,
// sidebands when they are speaking, and a speckled noise floor.

const WF_SPAN = 30; // kHz across the canvas
let wfLast = 0;

function drawWaterfall(ts) {
  requestAnimationFrame(drawWaterfall);
  if (ts - wfLast < 70) return;
  wfLast = ts;
  const cv = $('#waterfall');
  if (!cv || cv.offsetParent === null) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.floor(cv.clientWidth * dpr), h = Math.floor(cv.clientHeight * dpr);
  const ctx = cv.getContext('2d');
  if (cv.width !== w || cv.height !== h) {
    cv.width = w; cv.height = h;
    ctx.fillStyle = 'rgb(28,21,9)';
    ctx.fillRect(0, 0, w, h);
  }
  const rowH = Math.max(1, Math.round(dpr * 2));
  ctx.drawImage(cv, 0, 0, w, h - rowH, 0, rowH, w, h - rowH);
  const row = ctx.createImageData(w, rowH);
  const f0 = state.settings.tune - WF_SPAN / 2;
  const level = new Float32Array(w);
  const noise = 0.08 + state.settings.noise * 0.25;
  const t = now();
  if (app.live && app.radio.analyser) {
    // real audio: its spectrum, 0 to 6 kHz across the screen
    const an = app.radio.analyser;
    const bins = new Uint8Array(an.frequencyBinCount);
    an.getByteFrequencyData(bins);
    const top = Math.floor((6000 / (app.radio.ctx.sampleRate / 2)) * bins.length);
    for (let i = 0; i < w; i++) level[i] = Math.pow(bins[Math.floor((i / w) * top)] / 255, 1.6);
  } else for (let i = 0; i < w; i++) level[i] = Math.random() * noise;
  for (const tx of app.live ? [] : onAirNow) {
    const c = contentOf(tx);
    let busy = false, kind = 'say';
    if (tx.kind === 'broadcast' || tx.station?.recording) {
      busy = true;
    } else if (app.player.current?.tx.key === tx.key) {
      const a = app.player.activity();
      busy = !!a?.busy; kind = a?.kind || kind;
    } else {
      const idx = eventAt(c.script, (t - tx.start) % c.script.duration);
      const ev = c.script.events[idx];
      if (ev) { kind = ev.kind; busy = (t - tx.start) % c.script.duration - ev.t < ev.d * 0.75; }
    }
    for (const f of tx.freqs?.length ? tx.freqs : [tx.freq]) {
      if (f == null) continue;
      const cx = ((f - f0) / WF_SPAN) * w;
      if (cx < -w * 0.2 || cx > w * 1.2) continue;
      const carrier = kind === 'morse' || kind === 'tones' || kind === 'marker' ? (busy ? 1 : 0.15) : 0.85;
      const bw = kind === 'say' && busy ? 3 : kind === 'interval' ? 1.2 : 0.25; // kHz half-width
      const half = (bw / WF_SPAN) * w;
      for (let i = Math.max(0, Math.floor(cx - half - 2)); i < Math.min(w, cx + half + 2); i++) {
        const d = Math.abs(i - cx);
        if (d < 1.5 * dpr) level[i] = Math.max(level[i], carrier);
        else if (d < half) level[i] = Math.max(level[i], (busy ? 0.55 : 0.25) * (1 - d / half) * (0.6 + Math.random() * 0.4));
      }
    }
  }
  for (let y = 0; y < rowH; y++) {
    for (let i = 0; i < w; i++) {
      const v = Math.min(1, level[i]);
      const p = (y * w + i) * 4;
      row.data[p] = 24 + v * 216;
      row.data[p + 1] = 18 + v * 162;
      row.data[p + 2] = 8 + v * 60;
      row.data[p + 3] = 255;
    }
  }
  ctx.putImageData(row, 0, 0);
}
