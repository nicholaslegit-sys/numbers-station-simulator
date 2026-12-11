// Recurring-schedule expansion. Everything is computed in UTC so every browser,
// in any time zone, lists the same transmissions at the same instants.

import { MIN, HOUR, DAY, utcDate } from './util.js';

export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayIndexes(days) {
  if (!days || !days.length || days.includes('daily')) return null;
  return days.map((x) => (typeof x === 'number' ? x : DOW.indexOf(String(x).slice(0, 3))));
}

export function dayMatches(rule, dayStartMs) {
  const d = new Date(dayStartMs);
  const idx = dayIndexes(rule.days);
  if (idx && !idx.includes(d.getUTCDay())) return false;
  if (rule.nthWeekOfMonth?.length && !rule.nthWeekOfMonth.includes(Math.ceil(d.getUTCDate() / 7))) return false;
  if (rule.months?.length && !rule.months.includes(d.getUTCMonth() + 1)) return false;
  if (rule.daysOfMonth?.length && !rule.daysOfMonth.includes(d.getUTCDate())) return false;
  if (rule.dates?.length && !rule.dates.includes(utcDate(dayStartMs))) return false;
  if (rule.validFrom && dayStartMs < Date.parse(rule.validFrom)) return false;
  if (rule.validTo && dayStartMs > Date.parse(rule.validTo)) return false;
  return true;
}

function parseHM(hm) {
  const m = /^(\d{1,2}):?(\d{2})/.exec(String(hm).trim());
  if (!m) return null;
  return Number(m[1]) * HOUR + Number(m[2]) * MIN;
}

/**
 * Start times (ms) of a rule within [from, to).
 * Rule shapes:
 *   { days: ['Mon','Wed'] | ['daily'], times: ['19:00'] | timeUtc: '19:00', nthWeekOfMonth?, months?, dates? }
 *   { everyMin: 60, offsetMin: 5, days? }   // every hour at :05
 */
export function ruleOccurrences(rule, from, to) {
  const out = [];
  if (rule.everyMin) {
    const step = Math.max(5, rule.everyMin) * MIN;
    const off = (rule.offsetMin ?? 0) * MIN;
    for (let s = Math.ceil((from - off) / step) * step + off; s < to; s += step) {
      if (dayMatches(rule, Math.floor(s / DAY) * DAY)) out.push(s);
    }
    return out;
  }
  const times = (rule.times ?? (rule.timeUtc ? [rule.timeUtc] : [])).map(parseHM).filter((x) => x !== null);
  for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) {
    if (!dayMatches(rule, day)) continue;
    for (const off of times) {
      const s = day + off;
      if (s >= from && s < to) out.push(s);
    }
  }
  return out.sort((a, b) => a - b);
}

/** Human summary of a rule, e.g. "Mon, Wed at 19:00 UTC". */
export function describeRule(rule) {
  const when = (() => {
    const idx = dayIndexes(rule.days);
    let s = idx ? idx.map((i) => DOW[i]).join(', ') : 'Daily';
    if (rule.nthWeekOfMonth?.length) s = `${rule.nthWeekOfMonth.map(ordinal).join(' & ')} ${s} of the month`;
    if (rule.months?.length) s += ` (months ${rule.months.join(', ')})`;
    return s;
  })();
  if (rule.everyMin) {
    const every = rule.everyMin % 60 === 0 ? `${rule.everyMin / 60} h` : `${rule.everyMin} min`;
    return `${when}, every ${every} from :${String(rule.offsetMin ?? 0).padStart(2, '0')}`;
  }
  const times = rule.times ?? (rule.timeUtc ? [rule.timeUtc] : []);
  return `${when} at ${times.join(', ')} UTC`;
}

const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][n % 10 > 3 || [11, 12, 13].includes(n % 100) ? 0 : n % 10]}`;

/**
 * Real-station transmissions overlapping [from, to).
 * entries: data/schedule.json entries; stations: Map id -> station.
 */
export function realTransmissions(entries, stations, from, to) {
  const out = [];
  entries.forEach((e, i) => {
    const st = stations.get(e.station);
    const dur = (e.durationMin ?? st?.format?.typicalDurationMin ?? defaultDuration(st)) * MIN;
    for (const start of ruleOccurrences(e, from - dur, to)) {
      if (start + dur <= from) continue;
      out.push({
        kind: 'real',
        key: `real:${e.station}:${start}:${i}`,
        stationId: e.station,
        station: st,
        start,
        end: start + dur,
        freq: e.freqsKhz?.[0] ?? null,
        freqs: e.freqsKhz ?? [],
        mode: e.mode ?? null,
        note: e.note ?? '',
        confidence: e.confidence ?? null,
        rule: e,
      });
    }
  });
  return out.sort((a, b) => a.start - b.start);
}

/** Dated events (data/upcoming.json) overlapping [from, to), same shape as realTransmissions. */
export function concreteTransmissions(events, stations, from, to) {
  const out = [];
  for (const e of events) {
    const start = e.startMs ?? Date.parse(e.start);
    if (start >= to) continue;
    const st = stations.get(e.station);
    const dur = (e.durationMin ?? st?.format?.typicalDurationMin ?? defaultDuration(st)) * MIN;
    if (start + dur <= from) continue;
    out.push({
      kind: 'real', key: `real:${e.station}:${start}:x`, stationId: e.station, station: st, start, end: start + dur,
      freq: e.freqsKhz?.[0] ?? null, freqs: e.freqsKhz ?? [], mode: e.mode ?? null, note: e.note ?? '', confidence: 'feed', rule: null,
    });
  }
  return out;
}

function defaultDuration(st) {
  if (!st) return 10;
  if (st.mode === 'morse') return 15;
  if (st.mode === 'digital') return 8;
  return 10;
}
