// Background jobs: the copy sheet, automatic logging, network monitoring,
// reminders, relay polling and the clock check.

import { state, save, now, realNow, netEntry } from './store.js';
import { app, transmissions, contentOf, titleOf } from './context.js';
import { catalog, stationLabel } from './catalog.js';
import { decryptForNet, relayPoll, unpackSlip } from './core/network.js';
import { hashHex, MIN, DAY } from './core/util.js';
import { toast, fmtUTC } from './ui.js';

const listeners = new Set();
export const onCopy = (fn) => (listeners.add(fn), () => listeners.delete(fn));
const emitCopy = () => listeners.forEach((fn) => fn(app.copy));

// ---------- copy sheet ----------

/** Can you make out what's on the dial: the right mode, tuned, and a signal getting through? */
const readable = () => (app.clarity ?? 1) >= 0.5;

export const playerHooks = {
  onStart(cur) {
    const tx = cur.tx.meta;
    const evs = cur.tx.script.events;
    const msgIdx = new Map();
    let i = 0;
    const recording = !!cur.tx.recording; // a real recording: the script only keeps time, its groups aren't what you hear
    if (!recording) for (const ev of evs) if (ev.section === 'message' && ev.copy) msgIdx.set(ev, i++);
    let j = 0;
    for (const ev of evs) if (ev.section === 'repeat' && ev.copy) msgIdx.set(ev, j++);
    app.copy = {
      key: tx.key,
      tx,
      title: titleOf(tx),
      freq: state.settings.tune,
      start: tx.start,
      joinedAt: cur.joinedAt,
      firstHeard: now(),
      callups: new Map(),
      groups: new Array(i).fill(null),
      expected: i,
      words: [],
      ended: false,
      complete: false,
      msgIdx,
      strengthSum: 0,
      strengthN: 0,
      heardMs: 0,
      poweredMs: 0,
      lastTick: now(),
      plaintext: null,
      recording,
    };
    emitCopy();
  },
  onEvent(ev, { missed }) {
    const c = app.copy;
    if (!c || c.recording || missed || !readable()) return;
    if (ev.section === 'callup' && ev.copy) c.callups.set(ev.copy, (c.callups.get(ev.copy) || 0) + 1);
    if ((ev.section === 'message' || ev.section === 'repeat') && ev.copy) {
      const i = c.msgIdx.get(ev);
      if (i !== undefined && c.groups[i] == null) c.groups[i] = ev.copy;
    }
    if (ev.kind === 'say' && !ev.copy) c.words.push(ev.text);
    emitCopy();
  },
  onEnd(cur, completed) {
    const c = app.copy;
    if (!c) return;
    c.ended = true;
    c.complete = completed && c.joinedAt < 15000;
    app.lastCopy = c;
    tryDecrypt(c).finally(() => {
      emitCopy();
      const markerOnly = c.tx.continuous && !c.groups.some(Boolean);
      const preview = c.tx.kind === 'demo' && c.tx.net; // your own station, not on the air
      if (state.settings.autoLogListened && c.poweredMs >= 20000 && !markerOnly && !preview) logFromCopy(c);
    });
  },
};

/** Called by the app loop: accumulate listening time and signal for SINPO. */
export function trackListening(strength) {
  const c = app.copy;
  if (!c || c.ended) return;
  const t = now();
  const dt = Math.min(2000, t - c.lastTick);
  c.lastTick = t;
  if (app.radio.on && strength > 0 && readable()) { // garble you couldn't identify doesn't count as heard
    c.poweredMs += dt;
    c.strengthSum += strength * (0.55 + 0.45 * app.radio.fade);
    c.strengthN++;
  }
}

async function tryDecrypt(c) {
  if (c.tx.kind !== 'net' || c.plaintext) return;
  const net = c.tx.net;
  const content = contentOf(c.tx);
  if (!content.traffic || content.callsign !== net.callsign) return;
  if (c.groups.some((g) => g == null)) return;
  try {
    c.plaintext = (await decryptForNet(net, c.groups)).text;
  } catch { /* incomplete copy */ }
}

export async function decryptCopyNow() {
  const c = app.copy || app.lastCopy;
  if (!c) return null;
  await tryDecrypt(c);
  emitCopy();
  return c.plaintext;
}

function sinpoFrom(strengthAvg) {
  const s = Math.max(1, Math.min(5, Math.round(strengthAvg * 5)));
  const n = Math.max(1, Math.min(5, Math.round(5 - state.settings.noise * 3)));
  const p = state.settings.fading ? 3 : 5;
  const o = Math.max(1, Math.min(s, n, p));
  return `${s}5${n}${p}${o}`;
}

function topCallup(c) {
  let best = '', n = 0;
  for (const [line, k] of c.callups) if (k > n) { best = line; n = k; }
  return best;
}

export function logFromCopy(c) {
  const tx = c.tx;
  const content = contentOf(tx);
  const imitation = tx.kind === 'real' || tx.kind === 'demo';
  const entry = {
    id: `log-${hashHex(`${tx.key}|listen`, 10)}`,
    ts: tx.start,
    stationId: imitation ? tx.stationId : null,
    netId: tx.kind === 'net' ? tx.netId : null,
    station: titleOf(tx),
    freq: c.freq,
    mode: tx.mode || '',
    sinpo: c.strengthN ? sinpoFrom(c.strengthSum / c.strengthN) : '',
    callup: topCallup(c),
    callsign: topCallup(c) ? content.callsign : '', // a recording's call isn't the script's
    groupCount: c.expected,
    groups: c.groups.map((g) => g ?? '?????'),
    decrypted: c.plaintext || '',
    notes: [c.recording ? 'Heard as the station\'s real archive recording; groups not copied.' : '', c.joinedAt > 15000 ? `Tuned in ${Math.round(c.joinedAt / 60000)} min after the start.` : ''].filter(Boolean).join(' '),
    source: 'auto',
    trigger: 'listened',
    status: 'heard',
    simulated: imitation,
    txKey: tx.key,
    created: new Date().toISOString(),
  };
  upsertLog(entry);
  toast(`Logged ${entry.station} on ${entry.freq} kHz.`);
}

export function upsertLog(entry) {
  const i = state.logs.findIndex((l) => l.id === entry.id);
  if (i >= 0) state.logs[i] = { ...state.logs[i], ...entry, updated: new Date().toISOString() };
  else state.logs.unshift(entry);
  save('logs');
}

// ---------- monitoring your networks ----------

export async function monitorNetworks() {
  if (!state.settings.autoLogMonitor) return;
  const t = realNow(); // real life, not the pocket watch
  state.meta.lastMonitor ||= {};
  let added = 0;
  for (const n of state.networks) {
    if (!n.local.monitor) continue;
    const id = n.config.id;
    const since = Math.max(state.meta.lastMonitor[id] || Date.parse(n.local.joined || 0) || t, t - 7 * DAY);
    const done = transmissions(since - 6 * 60 * MIN, t, { real: false }).filter((x) => x.netId === id && x.end > since && x.end <= t);
    for (const x of done) {
      const traffic = x.tx.traffic;
      if (!traffic && !state.settings.autoLogNull) continue;
      const lid = `log-${hashHex(`${x.key}|monitor`, 10)}`;
      if (state.logs.some((l) => l.txKey === x.key)) continue;
      let decrypted = '';
      if (traffic && x.tx.callsign === n.config.callsign) {
        try { decrypted = (await decryptForNet(n.config, x.tx.groups)).text; } catch { /* leave blank */ }
      }
      state.logs.unshift({
        id: lid, ts: x.start, stationId: null, netId: id, station: n.config.name, freq: x.freq, mode: x.mode,
        sinpo: '', callup: `${x.tx.callsign} ${x.tx.callsign} ${x.tx.callsign} ${x.tx.groups.length ? String(x.tx.groups.length).padStart(2, '0') : '000'}`,
        callsign: x.tx.callsign, groupCount: x.tx.groups.length, groups: x.tx.groups, decrypted,
        notes: traffic ? '' : (x.tx.groups.length ? `Dummy traffic for ${x.tx.callsign}.` : 'No message.'),
        source: 'auto', trigger: 'monitor', status: 'heard', simulated: false, txKey: x.key, created: new Date().toISOString(),
      });
      added++;
    }
    state.meta.lastMonitor[id] = t;
  }
  save('meta');
  if (added) { save('logs'); toast(`Monitor logged ${added} transmission${added > 1 ? 's' : ''} from your networks.`); }
}

// ---------- watched real stations ----------

export function autoLogWatched() {
  if (!state.settings.autoLogWatched || !state.watch.length || !catalog.loaded) return;
  const t = realNow(); // real life, not the pocket watch
  const since = Math.max(state.meta.lastWatchLog || t - 6 * 60 * MIN, t - 2 * DAY);
  const ended = transmissions(since - 3 * 60 * MIN, t, { nets: false, era: 'now' }).filter((x) => state.watch.includes(x.stationId) && x.end > since && x.end <= t);
  let added = 0;
  for (const x of ended) {
    if (state.logs.some((l) => l.txKey === x.key)) continue;
    state.logs.unshift({
      id: `log-${hashHex(`${x.key}|watch`, 10)}`, ts: x.start, stationId: x.stationId, netId: null, station: stationLabel(x.stationId),
      freq: x.freq, mode: x.mode || '', sinpo: '', callup: '', callsign: '', groupCount: 0, groups: [], decrypted: '',
      notes: 'Added from the schedule. Confirm it if you heard it.', source: 'auto', trigger: 'schedule', status: 'unconfirmed',
      simulated: false, txKey: x.key, created: new Date().toISOString(),
    });
    added++;
  }
  state.meta.lastWatchLog = t;
  save('meta');
  if (added) save('logs');
}

// ---------- reminders ----------

export function checkReminders() {
  if (!state.settings.notify || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const t = realNow(); // real life, not the pocket watch
  const lead = (state.settings.notifyLeadMin || 5) * MIN;
  state.meta.notified ||= {};
  const upcoming = transmissions(t, t + lead, { era: 'now' }).filter((x) => x.start > t && (
    (x.kind === 'real' && state.watch.includes(x.stationId)) || (x.kind === 'net' && netEntry(x.netId)?.local.monitor)
  ));
  let changed = false;
  for (const x of upcoming) {
    if (state.meta.notified[x.key]) continue;
    state.meta.notified[x.key] = t;
    changed = true;
    const n = new Notification(`${titleOf(x)} at ${fmtUTC(x.start)} UTC`, {
      body: `${x.freq} kHz${x.mode ? ` ${x.mode}` : ''}, in ${Math.round((x.start - t) / MIN)} min.`,
      tag: x.key,
    });
    n.onclick = () => window.focus();
  }
  for (const k of Object.keys(state.meta.notified)) if (t - state.meta.notified[k] > DAY) { delete state.meta.notified[k]; changed = true; }
  if (changed) save('meta');
}

// ---------- traffic ----------

/** Add a received slip to the queue. Returns 'added' | 'duplicate' | 'unknown-net'. */
export function acceptSlip(slip, source) {
  const n = netEntry(slip.netId);
  if (!n) return 'unknown-net';
  if (state.messages.some((m) => m.id === slip.id)) return 'duplicate';
  const firstPage = Number(slip.groups[0]);
  state.messages.push({
    id: slip.id, netId: slip.netId, slot: slip.slot, callsign: slip.callsign || n.config.callsign, groups: slip.groups,
    page: firstPage, pages: slip.pages, direction: 'in', source, received: new Date().toISOString(),
  });
  for (let p = firstPage; p < firstPage + (slip.pages || 1); p++) if (!n.local.usedPages.includes(p)) n.local.usedPages.push(p);
  save('messages', 'networks');
  return 'added';
}

export function importSlipToken(token) {
  const slip = unpackSlip(token);
  return { slip, result: acceptSlip(slip, 'slip') };
}

export async function pollRelays() {
  for (const n of state.networks) {
    if (!n.config.relay?.enabled) continue;
    try {
      const slips = await relayPoll(n.config, '12h');
      let added = 0;
      for (const s of slips) if (acceptSlip(s, 'relay') === 'added') added++;
      n.local.relayOk = new Date().toISOString();
      n.local.relayError = '';
      if (added) toast(`${added} new message${added > 1 ? 's' : ''} for ${n.config.name} arrived by relay.`);
    } catch (err) {
      n.local.relayError = err.message || 'Relay unreachable';
    }
  }
  if (state.networks.some((n) => n.config.relay?.enabled)) save('networks');
}

// ---------- clock check ----------

export async function checkClock() {
  try {
    const t0 = Date.now();
    const res = await fetch(`${location.pathname}?clock=${t0}`, { method: 'HEAD', cache: 'no-store' });
    const t1 = Date.now();
    const date = res.headers.get('date');
    if (!date) return null;
    const server = Date.parse(date) + 500; // Date has 1 s resolution
    const offset = server - (t0 + t1) / 2;
    return { offset, rtt: t1 - t0, checked: new Date().toISOString() };
  } catch {
    return null;
  }
}
