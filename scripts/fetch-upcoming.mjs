#!/usr/bin/env node
// Refresh data/upcoming.json: the exact transmissions for the next N days,
// from the priyom.org calendar feed (the same feed its schedule page uses).
//
//   node scripts/fetch-upcoming.mjs            # fetch 14 days from the feed
//   node scripts/fetch-upcoming.mjs --days 7
//   node scripts/fetch-upcoming.mjs --dir path/to/day-files   # build from saved responses
//
// Politeness: one 24-hour slice per request (as priyom's own page does),
// 2 seconds apart, honest User-Agent. The app falls back to the recurring
// rules in data/schedule.json outside the window this file covers.

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FEED = 'https://calendar2.priyom.org/events';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'upcoming.json');
const UA = 'numbers-station-simulator schedule mirror (GitHub Action, once a day)';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const days = Math.min(31, Math.max(1, Number(opt('--days', 14))));
const dir = opt('--dir', null);
const startArg = opt('--start', null);

const SUMMARY = /^(\w+) (?:Search|([0-9][0-9, .kHz]*?kHz) ([A-Z/]+)) ?(.*)$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);

function notes(rem) {
  const out = [];
  if (/\(In case of traffic\)/.test(rem)) out.push('only sent when there is traffic');
  if (/\(Fake messages\)/.test(rem)) out.push('carries dummy messages');
  if (/\(May not always transmit\)/.test(rem)) out.push('irregular, can be skipped');
  const target = /\[Target: ([\w -]+)\]/.exec(rem);
  if (target) out.push(`target area ${target[1]}`);
  const last = /\[Last used: ([\d.]+) ?kHz\]/.exec(rem);
  if (last) out.push(`frequency not known yet, last used ${last[1]} kHz`);
  return out.join('; ');
}

async function fetchDay(dayMs) {
  const url = `${FEED}?timeMin=${new Date(dayMs).toISOString()}&timeMax=${new Date(dayMs + 86400000).toISOString()}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === 3) throw new Error(`${dayStr(dayMs)}: ${err.message}`);
      await sleep(5000 * attempt);
    }
  }
}

async function loadDay(dayMs) {
  if (dir) {
    const f = path.join(dir, `${dayStr(dayMs)}.json`);
    if (!existsSync(f)) throw new Error(`missing ${f}`);
    return JSON.parse(await readFile(f, 'utf8'));
  }
  return fetchDay(dayMs);
}

const start = startArg ? Date.parse(`${startArg}T00:00:00Z`) : Math.floor(Date.now() / 86400000) * 86400000;
const grouped = new Map();
let unparsed = 0;
for (let i = 0; i < days; i++) {
  const day = start + i * 86400000;
  const data = await loadDay(day);
  for (const item of data.items || []) {
    const m = SUMMARY.exec(item.summary || '');
    const t = Date.parse(item.start?.dateTime || '');
    if (!m || !Number.isFinite(t)) { unparsed++; continue; }
    const key = `${m[1]}|${t}`;
    const ev = grouped.get(key) || { station: m[1], start: new Date(t).toISOString(), freqsKhz: [], mode: null, note: '' };
    for (const f of (m[2] || '').matchAll(/([\d.]+) ?kHz/g)) {
      const k = Number(f[1]);
      if (!ev.freqsKhz.includes(k)) ev.freqsKhz.push(k);
    }
    ev.mode ||= m[3] || null;
    const n = notes(m[4] || '');
    if (n && !ev.note.includes(n)) ev.note = ev.note ? `${ev.note}; ${n}` : n;
    grouped.set(key, ev);
  }
  if (!dir && i < days - 1) await sleep(2000);
}

const events = [...grouped.values()].sort((a, b) => a.start.localeCompare(b.start) || a.station.localeCompare(b.station));
if (events.length < 20 * days) {
  console.error(`Only ${events.length} events for ${days} days: the feed may have changed. Keeping the old file.`);
  process.exit(1);
}

const out = {
  source: 'https://priyom.org/number-stations/station-schedule',
  feed: FEED,
  license: 'CC BY-NC-SA 4.0, derived from the priyom.org station schedule',
  coverage: { from: dayStr(start), to: dayStr(start + days * 86400000) },
  events,
};
const json = `${JSON.stringify(out, null, 0).replace(/\},\{"station"/g, '},\n{"station"')}\n`;
let old = '';
try { old = await readFile(OUT, 'utf8'); } catch { /* first run */ }
if (old === json) {
  console.log('No change.');
} else {
  await writeFile(OUT, json);
  console.log(`Wrote ${events.length} transmissions, ${out.coverage.from} to ${out.coverage.to}${unparsed ? ` (${unparsed} items not understood)` : ''}.`);
}
