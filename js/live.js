// Real receivers. A KiwiSDR replaces the simulator with real audio: the dial
// tunes it, the meter shows its signal level, and what you listen to (or what
// your watched stations send while the page is open) is recorded and logged.
// A WebSDR can't be streamed into another site, so it opens in its own window
// and follows the dial.

import { state, save, realNow as now, setWatch, watch } from './store.js';
import { app, transmissions, titleOf } from './context.js';
import { kiwiConnect, kiwiMode, kiwiPageUrl, parseReceiverUrl, sUnits, wavBlob } from './kiwi.js';
import { upsertLog } from './services.js';
import { toast, fmtKhz, fmtUTC } from './ui.js';
import { hashHex, fmtDuration, DAY } from './core/util.js';

export const DEFAULT_WEBSDR = 'http://websdr.ewi.utwente.nl:8901/';
const REC_MAX_S = 180;   // seconds of audio kept per catch
const MIN_LISTEN_S = 30; // shorter visits aren't logged
const USER = 'numbers-station-simulator';

export const receiverConfig = () => parseReceiverUrl(state.settings.kiwiUrl);
/** Browsers block ws:// from an https page, so only TLS receivers work there. */
export const reachable = (cfg) => !!cfg && (cfg.secure || location.protocol !== 'https:');

function explain(k, v, host) {
  return {
    too_busy: `${host} is full, or its operator doesn't allow apps other than its own page. Try another KiwiSDR, or open it in its own tab.`,
    redirect: `${host} is full right now.`,
    monitor: `All of ${host}'s channels are busy right now.`,
    down: `${host} is down or being updated${v ? `: ${v}` : ''}.`,
    inactivity_timeout: `${host} disconnected you after its inactivity limit.`,
    ip_limit: `You've used ${host}'s daily time limit for your connection. Please give it a rest until tomorrow.`,
    badp: `${host} needs a password, or has no free channel.`,
    kiwi_kick: `${host}'s operator disconnected you.`,
    error: `Couldn't connect to ${host}.`,
  }[k] || `${host} closed the connection (${k}).`;
}

/** The KiwiSDR uses the receiver's mode buttons, like the simulator. */
export const liveModeFor = () => (state.settings.rxMode || 'AM').toLowerCase();

// ---------- recordings (IndexedDB) ----------

let dbp = null;
function store(mode, fn) {
  dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('nss-recordings', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('rec');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp.then((db) => new Promise((res, rej) => {
    const tx = db.transaction('rec', mode);
    const req = fn(tx.objectStore('rec'));
    tx.oncomplete = () => res(req?.result);
    tx.onerror = () => rej(tx.error);
  }));
}
export const getRecording = (id) => store('readonly', (s) => s.get(id));
export const deleteRecording = (id) => store('readwrite', (s) => s.delete(id));
async function saveRecording(blob) {
  const id = `${String(Date.now()).padStart(15, '0')}-${hashHex(String(Math.random()), 6)}`;
  await store('readwrite', (s) => s.put(blob, id));
  // keep the newest 40
  const keys = (await store('readonly', (s) => s.getAllKeys())).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 40))) await deleteRecording(k);
  return id;
}

// ---------- a catch: audio + signal level while one transmission is tuned ----------

function newCatch(tx, { host, freq, mode, trigger }) {
  return {
    tx, key: tx.key, host, freq, mode, trigger, began: now(),
    chunks: [], samples: 0, rate: 12000, sum: 0, n: 0, peak: -200,
    push(fr, rate) {
      this.rate = rate;
      this.sum += fr.dBm; this.n++; this.peak = Math.max(this.peak, fr.dBm);
      if (fr.pcm && this.samples < REC_MAX_S * rate) { this.chunks.push(fr.pcm); this.samples += fr.pcm.length; }
    },
  };
}

async function logCatch(c) {
  const secs = (now() - c.began) / 1000;
  if (secs < (c.trigger === 'kiwi-record' ? 3 : MIN_LISTEN_S) || !c.n) return;
  const avg = c.sum / c.n;
  const s = sUnits(avg);
  let recordingId = null;
  try { if (c.samples) recordingId = await saveRecording(wavBlob(c.chunks, c.rate)); } catch { /* storage full: log without audio */ }
  const tx = c.tx;
  upsertLog({
    id: `log-${hashHex(`${c.key}|${c.trigger}|${c.began}`, 10)}`,
    ts: c.began,
    stationId: tx.kind === 'real' ? tx.stationId : null,
    netId: null,
    station: titleOf(tx),
    freq: c.freq,
    mode: c.mode.toUpperCase(),
    sinpo: '',
    callup: '', callsign: '', groupCount: 0, groups: [], decrypted: '',
    notes: `KiwiSDR ${c.host}: signal S${Math.round(s)} (${avg.toFixed(0)} dBm average, ${c.peak.toFixed(0)} dBm peak) over ${fmtDuration(secs * 1000)}.`
      + (s >= 5 ? ' A signal was there; listen to the recording to make sure it was this station.' : ' Weak or no signal; listen to the recording before you confirm it.'),
    source: 'auto',
    trigger: c.trigger,
    status: s >= 5 ? 'heard' : 'unconfirmed',
    simulated: false,
    recordingId,
    receiver: `KiwiSDR ${c.host}`,
    txKey: tx.key,
    created: new Date().toISOString(),
  });
  toast(`Logged ${titleOf(tx)} from the KiwiSDR${recordingId ? ', with a recording' : ''}.`);
}

// ---------- live listening ----------

function setButtons() {
  const on = !!app.live;
  document.body.classList.toggle('live', on);
  const b = document.getElementById('live-btn');
  if (b) b.setAttribute('aria-pressed', String(on));
}

export async function startLive() {
  const cfg = receiverConfig();
  if (!cfg) {
    toast('Add a KiwiSDR address in the manual first.', 'info', 6000);
    location.hash = '#/settings';
    return;
  }
  const f = state.settings.tune;
  if (!reachable(cfg)) {
    window.open(kiwiPageUrl(cfg, f, liveModeFor(f)), '_blank', 'noopener');
    toast(`${cfg.host} only speaks plain http, which this https page isn't allowed to open, so it opened in its own tab.`, 'info', 9000);
    return;
  }
  if (watch || state.settings.era === '1980s') {
    setWatch(null);
    state.settings.era = 'now';
    save('settings');
    toast('Back to the present and real time: a real receiver only hears what is on the air now.', 'info', 7000);
  }
  if (!app.radio.on) await app.hooks.setPower(true);
  const live = { cfg, host: cfg.host, status: 'connecting', dBm: null, rate: 12000, sent: '', mode: liveModeFor(f), catch: null, error: null };
  live.client = kiwiConnect({
    ...cfg, freqKHz: f, mode: live.mode, user: USER,
    onReady: () => { live.status = 'live'; live.sent = ''; toast(`Listening live on ${cfg.host}.`); },
    onAudio: (fr, rate) => {
      if (!fr.pcm || fr.stereo || app.live !== live) return;
      live.rate = rate;
      live.dBm = fr.dBm;
      app.radio.playLive(fr.pcm, rate);
      live.catch?.push(fr, rate);
      live.rec?.push(fr, rate);
    },
    onMsg: (k, v) => { live.error = explain(k, v, cfg.host); },
    onClose: () => { if (app.live === live) stopLive(live.error || `${cfg.host} closed the connection.`); },
  });
  app.live = live;
  app.player.stop();
  app.radio.setLive(true);
  setButtons();
}

export function stopLive(reason) {
  const live = app.live;
  if (!live) return;
  app.live = null;
  if (live.catch) logCatch(live.catch);
  if (live.rec) logCatch(live.rec);
  live.client.close();
  app.radio.setLive(false);
  setButtons();
  if (reason) toast(reason, 'info', 9000);
}

/** Every 250 ms from the receiver: keep the Kiwi on the dial, and log what you listen to. */
export function syncLive(tuned) {
  syncWebSdr();
  const live = app.live;
  if (!live || live.status !== 'live') return;
  const f = state.settings.tune;
  const mode = liveModeFor(f);
  if (live.rec && now() > live.rec.stopAt) toggleRecord();
  if (`${f}|${mode}` !== live.sent) {
    live.client.tune(f, mode);
    live.sent = `${f}|${mode}`;
    live.mode = mode;
  }
  const tx = tuned && (tuned.tx.kind === 'real' || tuned.tx.kind === 'broadcast') && Math.abs(tuned.detune) < 1.5 ? tuned.tx : null;
  if (live.catch && live.catch.key !== tx?.key) { logCatch(live.catch); live.catch = null; }
  if (tx && !live.catch) live.catch = newCatch(tx, { host: live.host, freq: f, mode, trigger: 'kiwisdr' });
}

/** The Record button: keep whatever is on the dial (up to 3 minutes), then log it with the audio. */
export function toggleRecord() {
  const live = app.live;
  if (!live || live.status !== 'live') return;
  if (live.rec) {
    const c = live.rec;
    live.rec = null;
    logCatch(c);
    return;
  }
  const f = state.settings.tune;
  const t = now();
  const tx = app.tuned?.tx && Math.abs(app.tuned.detune) < 1.5 ? app.tuned.tx : { kind: 'manual', key: `rec:${f}:${t}`, stationId: `Signal on ${f} kHz`, freq: f };
  live.rec = newCatch(tx, { host: live.host, freq: f, mode: live.mode, trigger: 'kiwi-record' });
  live.rec.stopAt = t + REC_MAX_S * 1000;
}

// ---------- the monitor: record watched stations when they're due ----------

const pending = new Map();

export function kiwiMonitor() {
  const cfg = receiverConfig();
  if (!state.settings.kiwiMonitor || !reachable(cfg) || !state.watch.length) return;
  const t = now();
  state.meta.kiwiMon ||= {};
  for (const [k, v] of Object.entries(state.meta.kiwiMon)) if (t - v > DAY) delete state.meta.kiwiMon[k];
  const due = transmissions(t - 20_000, t + 60_000, { nets: false, era: 'now' })
    .filter((x) => x.kind === 'real' && state.watch.includes(x.stationId) && x.start >= t - 20_000 && (x.freqs?.[0] ?? x.freq) != null);
  for (const tx of due) {
    if (pending.has(tx.key) || state.meta.kiwiMon[tx.key]) continue;
    state.meta.kiwiMon[tx.key] = t;
    save('meta');
    pending.set(tx.key, setTimeout(() => record(tx, cfg), Math.max(0, tx.start - 10_000 - t)));
  }
}

function record(tx, cfg) {
  const f = tx.freqs?.[0] ?? tx.freq;
  // Already listening there live? That catch gets logged anyway.
  if (app.live && Math.abs(state.settings.tune - f) < 1.5) { pending.delete(tx.key); return; }
  const mode = kiwiMode(tx.mode);
  const c = newCatch(tx, { host: cfg.host, freq: f, mode, trigger: 'kiwi-monitor' });
  let error = null;
  const client = kiwiConnect({
    ...cfg, freqKHz: f, mode, user: USER,
    onAudio: (fr, rate) => { if (now() >= tx.start) { if (!c.n) c.began = now(); c.push(fr, rate); } },
    onMsg: (k, v) => { error = explain(k, v, cfg.host); },
    onClose: () => {
      clearTimeout(stop);
      pending.delete(tx.key);
      if (c.n) logCatch(c);
      else if (error) toast(`Couldn't record ${titleOf(tx)}: ${error}`, 'error', 9000);
    },
  });
  const stop = setTimeout(() => client.close(), Math.max(MIN_LISTEN_S * 1000 + 5000, Math.min(tx.end, tx.start + REC_MAX_S * 1000) - now()));
  toast(`Recording ${titleOf(tx)} on ${fmtKhz(f)} kHz from ${cfg.host} (${fmtUTC(tx.start)} UTC).`, 'info', 6000);
}

/** Quick check from the manual: connect, wait for audio, report. */
export function testReceiver(cfg) {
  return new Promise((resolve) => {
    if (!reachable(cfg)) { resolve({ ok: false, text: `${cfg.host} only speaks plain http, which an https page can't open. Use its own page instead (links open it tuned).` }); return; }
    let n = 0, dBm = 0, rate = 0, err = null;
    const c = kiwiConnect({
      ...cfg, freqKHz: 10000, mode: 'am', user: USER,
      onAudio: (fr, r) => { n++; dBm = fr.dBm; rate = r; },
      onMsg: (k, v) => { err = explain(k, v, cfg.host); },
      onClose: () => {
        clearTimeout(timer);
        resolve(n ? { ok: true, text: `Connected: ${rate.toFixed(0)} Hz audio, WWV 10 MHz at ${dBm.toFixed(0)} dBm.` } : { ok: false, text: err || `No audio from ${cfg.host}.` });
      },
    });
    const timer = setTimeout(() => c.close(), 6000);
  });
}

// ---------- WebSDR: its own window, following the dial ----------

let sdrWin = null;
let sdrSent = '';
const websdrBase = () => state.settings.websdrUrl || DEFAULT_WEBSDR;
const sdrMode = (m) => ({ cw: 'cw', lsb: 'lsb', usb: 'usb' }[m] || 'am');

export function openWebSdr() {
  const f = state.settings.tune;
  let url;
  try { url = new URL(websdrBase()); } catch { toast('The WebSDR address in the manual isn\'t a valid URL.', 'error'); return; }
  url.searchParams.set('tune', `${f}${sdrMode(liveModeFor(f))}`);
  // Newer WebSDR builds retune when we postMessage("tune ...") from this
  // origin. It compares the parameter as written, so it can't be %-encoded.
  const href = `${url.href}&messageorigin=${location.origin}`;
  // Not noopener: we need the window handle to send it tuning messages.
  sdrWin = window.open(href, 'nss-websdr');
  sdrSent = `${f}`;
}

function syncWebSdr() {
  if (!sdrWin || sdrWin.closed) return;
  const f = state.settings.tune;
  const key = `${f}${sdrMode(liveModeFor(f))}`;
  if (key === sdrSent) return;
  sdrSent = key;
  try { sdrWin.postMessage(`tune ${key}`, new URL(websdrBase()).origin); } catch { /* window gone */ }
}
