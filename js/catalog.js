// Real-station reference data (from priyom.org and Wikipedia, see data/) and
// the simulated stand-ins the receiver plays at their scheduled times.

import { realTransmissions, concreteTransmissions } from './core/schedule.js';
import { buildScript, dummyGroups, langOf, T } from './core/formats.js';
import { rngFor, randInt, MIN, HOUR, DAY } from './core/util.js';
import { sunElevation, siteFor } from './core/propagation.js';

export const catalog = {
  stations: [],
  byId: new Map(),
  entries: [],
  scheduleMeta: {},
  broadcasters: [],
  loaded: false,
};

export async function loadCatalog() {
  const [st, sc, up, bc] = await Promise.all([
    fetch('data/stations.json').then((r) => r.json()),
    fetch('data/schedule.json').then((r) => r.json()),
    fetch('data/upcoming.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch('data/broadcasters.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  catalog.broadcasters = bc?.broadcasters || [];
  if (up?.events?.length) {
    catalog.upcoming = {
      from: Date.parse(`${up.coverage.from}T00:00:00Z`),
      to: Date.parse(`${up.coverage.to}T00:00:00Z`),
      events: up.events.map((e) => ({ ...e, startMs: Date.parse(e.start) })),
    };
  }
  catalog.stations = (st.stations || st).slice().sort(byDesignation);
  catalog.stationsMeta = st.stations ? { ...st, stations: undefined } : {};
  catalog.byId = new Map(catalog.stations.map((s) => [s.id, s]));
  catalog.entries = sc.entries || [];
  catalog.scheduleMeta = { ...sc, entries: undefined };
  catalog.loaded = true;
  return catalog;
}

const CAT_ORDER = ['english', 'german', 'slavic', 'other', 'morse', 'digital', 'noise'];
function byDesignation(a, b) {
  const ca = CAT_ORDER.indexOf(a.category), cb = CAT_ORDER.indexOf(b.category);
  if (ca !== cb) return ca - cb;
  return a.id.localeCompare(b.id, 'en', { numeric: true });
}

export const CATEGORY_LABELS = {
  english: 'English language',
  german: 'German language',
  slavic: 'Slavic languages',
  other: 'Other languages',
  morse: 'Morse',
  digital: 'Digital and hybrid',
  noise: 'Markers and noise',
};

const MARKERS = { S28: 'buzzer', S30: 'pip', S32: 'wheel' };

/** How the simulator imitates a real station's format. */
export function profileForStation(st) {
  if (!st) return { mode: 'voice', lang: 'en', voice: 'female', interval: 'none', callupRepeats: 4 };
  if (MARKERS[st.id]) return { mode: MARKERS[st.id], lang: 'ru' };
  const f = st.format || {};
  const groupSize = Number(f.groupSize) || 5;
  const mode = st.mode;
  if (mode === 'morse') return { mode: 'morse', lang: 'en', wpm: 18, callupRepeats: 4, groupSize, messageRepeat: !!f.messageRepeated };
  if (mode === 'noise') return { mode: 'pip', lang: 'en' };
  if (mode === 'polytone' || /^(XP|P0)/.test(st.id)) return { mode: 'polytone', lang: 'en', interval: 'sweep', callupRepeats: 3, groupSize };
  if (mode === 'digital') return { mode: 'fsk', lang: 'en', interval: 'none', callupRepeats: 8, groupSize };
  return {
    mode: 'voice',
    lang: langOf(st.language),
    voice: st.voice === 'male' ? 'male' : 'female',
    interval: f.intervalSignal && !/^none/i.test(f.intervalSignal) ? (st.id.startsWith('E03') ? 'tones' : /gong|chime/i.test(f.intervalSignal) ? 'chime' : 'musicbox') : 'none',
    callupRepeats: 4,
    groupRepeat: !!f.groupsRepeated,
    messageRepeat: f.messageRepeated !== false,
    preambleEachCallup: st.id === 'V02a',
    groupSize,
  };
}

const scriptCache = new Map();

/** A reproducible imitation of a real transmission (random groups, plausible call-up). */
export function realScript(tx) {
  if (scriptCache.has(tx.key)) return scriptCache.get(tx.key);
  const profile = profileForStation(tx.station);
  const seed = tx.key;
  const rng = rngFor('call', seed);
  const callsign = String(100 + randInt(rng, 900));
  const marker = ['buzzer', 'pip', 'wheel'].includes(profile.mode);
  const groups = marker ? null : dummyGroups(seed, 8, 22, profile.groupSize || 5);
  let script = buildScript({ profile: { ...profile, callupRepeats: 1 }, callsign, groups, seed });
  if (!marker) {
    // Real call-ups run for minutes: repeat ours to fill the scheduled slot.
    const one = script.events.find((e) => e.section === 'callup');
    const per = one ? one.d + (profile.preambleEachCallup ? T.digit * 2 + T.wordGap : 0) : 0;
    const extra = per ? Math.max(0, Math.min(60, Math.floor((tx.end - tx.start - script.duration) / per))) : 0;
    script = buildScript({ profile: { ...profile, callupRepeats: 1 + extra }, callsign, groups, seed });
  }
  const out = { script, callsign, groups, voice: profile.voice };
  scriptCache.set(tx.key, out);
  if (scriptCache.size > 300) scriptCache.delete(scriptCache.keys().next().value);
  return out;
}

/** Station record, falling back from a variant (F03j, P03g) to its parent (F03, P03). */
export function stationFor(id) {
  return catalog.byId.get(id) || catalog.byId.get(String(id).replace(/[a-z]+$/, '')) || null;
}
const lookup = { get: stationFor };

/**
 * Scheduled real transmissions in [from, to): exact dated events from the feed
 * where data/upcoming.json covers the window, recurring rules elsewhere.
 */
export function realUpcoming(from, to) {
  const up = catalog.upcoming;
  if (!up || to <= up.from || from >= up.to) return realTransmissions(catalog.entries, lookup, from, to);
  const out = [];
  if (from < up.from) out.push(...realTransmissions(catalog.entries, lookup, from, up.from));
  out.push(...concreteTransmissions(up.events, lookup, Math.max(from, up.from - 6 * 3600000), Math.min(to, up.to)).filter((x) => x.end > from));
  if (to > up.to) out.push(...realTransmissions(catalog.entries, lookup, up.to, to).filter((x) => x.start >= up.to));
  return out.sort((a, b) => a.start - b.start);
}

export function scheduleSource() {
  const up = catalog.upcoming;
  return { feedFrom: up?.from, feedTo: up?.to, rulesRetrieved: catalog.scheduleMeta?.retrieved };
}

/** Round-the-clock stations (e.g. the Buzzer), as 10-minute windows for the receiver. */
export function continuousOnAir(t, era = 'now') {
  const out = [];
  const span = 10 * MIN;
  for (const st of catalog.stations) {
    const freqs = st.continuousFreqsKhz || st.frequenciesKhz;
    if (!st.continuous || !freqs?.length || (era === '1980s' ? !inEighties(st.years) : st.status === 'inactive')) continue;
    const start = Math.floor(t / span) * span;
    out.push({
      kind: 'real', continuous: true, key: `cont:${st.id}:${start}`, stationId: st.id, station: st,
      start, end: start + span, freq: freqs[0], freqs, mode: st.id === 'S32' ? 'USB' : 'AM', note: 'On air around the clock',
    });
  }
  return out;
}

export function stationLabel(id) {
  const st = stationFor(id);
  return st ? `${st.id} ${st.nickname || ''}`.trim() : id;
}

/** WebSDR (University of Twente) link tuned to a frequency. */
export const prefs = { websdr: 'http://websdr.ewi.utwente.nl:8901/' };

export function websdrUrl(freqKhz, mode) {
  const m = String(mode || '').toLowerCase();
  const sdrMode = m.includes('cw') || m.includes('morse') ? 'cw' : m.includes('lsb') ? 'lsb' : m === 'usb/am' || m === 'am' || !m ? 'am' : 'usb';
  try {
    const u = new URL(prefs.websdr);
    u.searchParams.set('tune', `${freqKhz}${sdrMode}`);
    return u.href;
  } catch {
    return `http://websdr.ewi.utwente.nl:8901/?tune=${freqKhz}${sdrMode}`;
  }
}

// ---------- broadcasters ----------

/**
 * The on-air window containing t for an hours string like
 * "0500-0700, 1200-1900" or "0745-2000 (11780), 2000-0300 (6180)".
 * null hours = around the clock; "off air ..." = never.
 */
export function windowAt(hours, t) {
  const day = Math.floor(t / DAY) * DAY;
  if (hours == null) return { start: day, end: day + DAY, freqs: null };
  for (const m of hours.matchAll(/(\d{2})(\d{2})-(\d{2})(\d{2})(?:\s*\((\d+)\))?/g)) {
    const a = (+m[1] * 60 + +m[2]) * MIN;
    let b = (+m[3] * 60 + +m[4]) * MIN;
    if (b <= a) b += DAY;
    const freqs = m[5] ? [Number(m[5])] : null;
    for (const d of [day - DAY, day]) if (t >= d + a && t < d + b) return { start: d + a, end: d + b, freqs };
  }
  return null;
}

/**
 * Broadcasters on air at t. Without a live receiver only those with a stream make a sound.
 * Closed ones (an archive clip on their old frequency) only exist in the simulator, never on a real receiver.
 */
export function broadcastersOnAir(t, all = false, era = 'now') {
  const out = [];
  for (const b of catalog.broadcasters) {
    // the 1980s dial: only the closed services that were on the air then (today's streams would be anachronisms)
    if (era === '1980s' ? !(b.closed && inEighties(b.yearsOnAir)) : all ? b.closed : !b.stream) continue;
    const w = windowAt(b.hoursUtc, t);
    if (!w) continue;
    out.push({
      kind: 'broadcast', key: `bc:${b.id}:${w.start}`, stationId: b.short, broadcaster: b,
      freqs: w.freqs || b.freqsKhz, start: w.start, end: w.end, continuous: true, mode: 'AM',
    });
  }
  return out;
}

// ---------- the 1980s dial ----------
// Stations whose documented years cover the 1980s, on frequencies they're known
// to have used. Exact Cold War schedules are mostly lost, so the slots are
// illustrative: a fixed pattern per station, lower frequencies after dark.

/** Was a "years on air" text (e.g. "mid-1970s–2008", "unknown–1990") on the air in the 1980s? */
export function inEighties(years) {
  if (!years) return false;
  const [a = '', b = ''] = String(years).split(/\s*[–-]\s*(?=[^–-]*$)/);
  const end = /present/i.test(b) ? 9999 : Number(/(\d{4})/.exec(b)?.[1] ?? NaN);
  const y = /(\d{4})s?/.exec(a);
  const start = /soviet era/i.test(a) ? 1950 : y ? Number(y[1]) + (/late/i.test(a) && /\d{4}s/.test(a) ? 7 : /mid/i.test(a) ? 5 : 0) : null;
  if (!Number.isFinite(end) || end < 1980) return false;
  return start != null ? start <= 1989 : end <= 1991; // unknown start: only if it closed with the Cold War
}

export const eightiesStations = () => catalog.stations.filter((st) => !st.continuous && st.frequenciesKhz?.length && inEighties(st.years));

export function eightiesTransmissions(from, to) {
  const out = [];
  for (const st of eightiesStations()) {
    const rng = rngFor('1980s', st.id);
    const period = (2 + randInt(rng, 3)) * HOUR;
    const offset = randInt(rng, period / MIN) * MIN;
    const dur = (st.format?.typicalDurationMin || 10 + randInt(rng, 16)) * MIN;
    const freqs = [...st.frequenciesKhz].sort((x, y) => x - y);
    const night = freqs.slice(0, Math.ceil(freqs.length / 2));
    const day = freqs.slice(Math.floor(freqs.length / 2));
    const site = siteFor(st.country) || { lat: 50, lon: 20 };
    for (let s = Math.floor((from - dur - offset) / period) * period + offset; s < to; s += period) {
      if (s + dur <= from) continue;
      const k = Math.round(s / period);
      const dark = sunElevation(s, site.lat, site.lon) < 0;
      const list = dark ? night : day;
      const freq = list[k % list.length];
      out.push({
        kind: 'real', key: `1980s:${st.id}:${s}`, stationId: st.id, station: st, start: s, end: s + dur,
        freq, freqs: [freq], mode: st.mode === 'morse' ? 'CW' : 'AM', note: 'Illustrative 1980s slot', confidence: 'illustrative', rule: null,
      });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
