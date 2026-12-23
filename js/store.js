// Local persistence (localStorage) with cross-tab sync via the "storage" event.

const KEYS = {
  settings: 'nss.settings',
  networks: 'nss.networks',
  logs: 'nss.logs',
  messages: 'nss.messages',
  watch: 'nss.watch',
  meta: 'nss.meta',
};

export const DEFAULT_SETTINGS = {
  volume: 0.8,
  noise: 0.35,
  fading: true,
  speechRate: 0.95,
  voices: {},               // lang -> voiceURI
  tune: 4625,
  autoLogListened: true,    // log what you listen to
  autoLogMonitor: true,     // log your networks' traffic in the background
  autoLogNull: false,       // also log slots that carried no traffic
  autoLogWatched: false,    // add "unconfirmed" entries for watched real stations
  notify: false,
  notifyLeadMin: 5,
  timeOffsetMs: 0,          // correction from the clock check
  showLocal: true,
  view3d: true,
  roomOnly: false,          // 3D: the papers slid aside
  rxOpen: false,            // 3D: the receiver panel with all its controls
  intro: true,
  kiwiUrl: '',              // a KiwiSDR, e.g. https://sdr.example.org/
  kiwiMonitor: false,       // record watched stations with it when they're due
  rxMode: 'AM',             // the receiver's demodulator: AM, USB, LSB or CW
  tuneStep: 1,              // kHz per step of the tuning buttons, wheel and arrow keys
  era: 'now',               // 'now', or '1980s' for the Cold War dial
  location: null,           // { lat, lon } for propagation and daylight; null = guessed from the time zone
  websdrUrl: 'http://websdr.ewi.utwente.nl:8901/',
  operator: '',             // your name/handle for log exports
  receiverNote: '',         // e.g. "KiwiSDR Twente, 30 m wire"
};

const listeners = new Set();
const read = (k, fallback) => {
  try {
    const v = localStorage.getItem(k);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
};

export const state = {
  settings: { ...DEFAULT_SETTINGS, ...read(KEYS.settings, {}) },
  networks: read(KEYS.networks, []),   // [{ config, local: { role, usedPages, monitor, joined, lastRelayPoll } }]
  logs: read(KEYS.logs, []),
  messages: read(KEYS.messages, []),   // queued / received traffic
  watch: read(KEYS.watch, []),         // station ids
  meta: read(KEYS.meta, {}),           // lastMonitor, notified keys, etc.
};

export function save(...names) {
  for (const name of names) {
    try {
      localStorage.setItem(KEYS[name], JSON.stringify(state[name]));
    } catch (err) {
      emit('error', new Error(`Could not save ${name}: browser storage is full or blocked. Export your log and remove old entries.`));
    }
  }
  emit('change', names);
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(type, detail) {
  for (const fn of listeners) fn(type, detail);
}

// Another tab changed something: reload that slice.
window.addEventListener('storage', (e) => {
  const name = Object.keys(KEYS).find((k) => KEYS[k] === e.key);
  if (!name) return;
  state[name] = name === 'settings' ? { ...DEFAULT_SETTINGS, ...read(e.key, {}) } : read(e.key, state[name]);
  emit('change', [name]);
});

/** Real time, corrected for a wrong computer clock. Networks, reminders and relays use this. */
export const realNow = () => Date.now() + (state.settings.timeOffsetMs || 0);

// The pocket watch: the simulator's own time, which you can set and speed up.
// Kept in memory only, so a reload is always back to real time.
export let watch = null; // { sim, real, rate }
/** The simulator's time: what's on air, the schedule, the room's daylight. */
export const now = () => (watch ? watch.sim + (realNow() - watch.real) * watch.rate : realNow());
export function setWatch(sim, rate = 1) {
  watch = sim == null ? null : { sim, real: realNow(), rate };
  emit('change', ['watch']);
}

/** Where you listen from: your setting, or a guess from the time zone (15° of longitude an hour). */
export function listener() {
  const l = state.settings.location;
  if (l && Number.isFinite(l.lat) && Number.isFinite(l.lon)) return { ...l, guessed: false };
  return { lat: 45, lon: Math.max(-180, Math.min(180, -new Date().getTimezoneOffset() / 4)), guessed: true };
}

export function netEntry(id) {
  return state.networks.find((n) => n.config.id === id) || null;
}

export function exportAll() {
  return { t: 'nss-backup', v: 1, exported: new Date().toISOString(), ...state };
}

export function importAll(obj) {
  if (!obj || obj.t !== 'nss-backup') throw new Error('That file is not a Numbers Station Simulator backup.');
  for (const k of Object.keys(KEYS)) if (obj[k] !== undefined) state[k] = obj[k];
  state.settings = { ...DEFAULT_SETTINGS, ...state.settings };
  save(...Object.keys(KEYS));
}

export function storageUsage() {
  let bytes = 0;
  for (const k of Object.values(KEYS)) bytes += (localStorage.getItem(k) || '').length * 2;
  return bytes;
}

export function resetAll() {
  for (const k of Object.values(KEYS)) localStorage.removeItem(k);
  location.reload();
}
