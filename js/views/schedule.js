// Schedule: upcoming and past transmissions from real stations and your networks.

import { state, save, now } from '../store.js';
import { app, transmissions, titleOf, tuneTo, contentOf } from '../context.js';
import { catalog, websdrUrl, CATEGORY_LABELS } from '../catalog.js';
import { $, esc, fmtUTC, fmtLocal, fmtKhz, fmtDayHeading, download, toast } from '../ui.js';
import { fmtDuration, HOUR, DAY, utcDate } from '../core/util.js';

// negative spans look back: what was scheduled, newest first
const RANGES = [
  ['-168', 'Past 7 days', -7 * DAY],
  ['-24', 'Past 24 hours', -DAY],
  ['6', 'Next 6 hours', 6 * HOUR],
  ['24', 'Next 24 hours', DAY],
  ['72', 'Next 3 days', 3 * DAY],
  ['168', 'Next 7 days', 7 * DAY],
];

let root = null;
let filters = { range: '24', q: '', real: true, nets: true, watched: false, cat: '' };
let rendered = '';

export function render(el) {
  root = el;
  rendered = '';
  const meta = catalog.scheduleMeta || {};
  el.innerHTML = `
    <div class="view-head">
      <div>
        <h2 id="sched-title">${past() ? 'Past transmissions' : 'Upcoming transmissions'}</h2>
        <p id="sched-past" class="muted small" ${past() ? '' : 'hidden'}>Past slots are what the schedule said would air, not confirmed reception; the ones in your logbook are marked.</p>
        <p>Times are UTC first, as monitors log them${state.settings.showLocal ? ', with your local time underneath' : ''}. Real-station times come from the Priyom schedule${meta.retrieved ? ` as of ${esc(meta.retrieved)}` : ''}; they shift with daylight saving and stations go quiet without warning, so check <a href="https://priyom.org/number-stations/station-schedule" target="_blank" rel="noopener">priyom.org</a> before a listening session.</p>
      </div>
      <div class="toolbar">
        <button type="button" id="ics">Export to calendar (.ics)</button>
      </div>
    </div>
    <div class="toolbar" role="search">
      <select id="f-range" aria-label="Time range">${RANGES.map(([v, l]) => `<option value="${v}" ${filters.range === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <input type="search" id="f-q" placeholder="Station, nickname or kHz" aria-label="Filter by station or frequency" value="${esc(filters.q)}">
      <select id="f-cat" aria-label="Station type"><option value="">All types</option>${Object.entries(CATEGORY_LABELS).map(([k, v]) => `<option value="${k}" ${filters.cat === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <label><input type="checkbox" id="f-real" ${filters.real ? 'checked' : ''}> Real stations</label>
      <label><input type="checkbox" id="f-nets" ${filters.nets ? 'checked' : ''}> Your networks</label>
      <label><input type="checkbox" id="f-watched" ${filters.watched ? 'checked' : ''}> Watched only</label>
    </div>
    <div id="sched"></div>`;
  const bind = (id, key, prop = 'value') => $(id, el).addEventListener('input', (e) => {
    filters[key] = e.target[prop];
    rendered = '';
    $('#sched-title', el).textContent = past() ? 'Past transmissions' : 'Upcoming transmissions';
    $('#sched-past', el).hidden = !past();
    tick();
  });
  bind('#f-range', 'range');
  bind('#f-q', 'q');
  bind('#f-cat', 'cat');
  bind('#f-real', 'real', 'checked');
  bind('#f-nets', 'nets', 'checked');
  bind('#f-watched', 'watched', 'checked');
  $('#ics', el).addEventListener('click', exportIcs);
  el.addEventListener('click', onClick);
  tick();
}

export function unmount() { root?.removeEventListener('click', onClick); root = null; }
export function onChange() { rendered = ''; tick(); }

const past = () => RANGES.find((r) => r[0] === filters.range)[2] < 0;

function list() {
  const t = now();
  const span = RANGES.find((r) => r[0] === filters.range)[2];
  const q = filters.q.trim().toLowerCase();
  const all = span < 0 ? transmissions(t + span, t, { real: filters.real, nets: filters.nets }).reverse() : transmissions(t, t + span, { real: filters.real, nets: filters.nets });
  return all.filter((x) => {
    if (span < 0 ? x.start >= t : x.end <= t) return false;
    if (filters.watched && !(x.kind === 'real' ? state.watch.includes(x.stationId) : x.local?.monitor)) return false;
    if (filters.cat && (x.kind !== 'real' || x.station?.category !== filters.cat)) return false;
    if (q) {
      const hay = `${titleOf(x)} ${x.station?.aliases?.join(' ') || ''} ${(x.freqs || [x.freq]).join(' ')} ${x.note || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function tick() {
  if (!root) return;
  const t = now();
  const items = list();
  const key = items.map((x) => x.key).join();
  if (key !== rendered) {
    rendered = key;
    const box = $('#sched', root);
    if (!items.length) {
      box.innerHTML = `<div class="panel"><p class="empty">Nothing matches in this window. Widen the time range or clear the filters. ${!state.networks.length ? 'You can also <a href="#/pads">create a network</a> to schedule your own broadcasts.' : ''}</p></div>`;
      return;
    }
    let day = '';
    let out = '';
    for (const x of items) {
      const at = past() ? x.start : Math.max(x.start, t);
      const d = utcDate(at);
      if (d !== day) {
        if (day) out += '</ul></div>';
        day = d;
        out += `<h3 class="sched-day">${esc(fmtDayHeading(at))} (UTC)</h3><div class="panel"><ul class="list">`;
      }
      out += row(x, t);
    }
    box.innerHTML = `${out}</ul></div>`;
  }
  root.querySelectorAll('[data-count]').forEach((el) => {
    const start = Number(el.dataset.count), end = Number(el.dataset.end);
    const li = el.closest('li');
    const live = start <= t && end > t;
    li.classList.toggle('live', live);
    el.textContent = live ? `On air, ${fmtDuration(end - t)} left` : start < t ? `${fmtDuration(t - end)} ago` : `in ${fmtDuration(start - t)}`;
  });
}

function row(x, t) {
  const freqs = (x.freqs?.length ? x.freqs : [x.freq]).filter((f) => f != null);
  const watched = x.kind === 'real' ? state.watch.includes(x.stationId) : !!x.local?.monitor;
  const logged = x.start < t && state.logs.some((l) => l.txKey === x.key);
  const subtitle = x.kind === 'net'
    ? `<span class="badge badge-net">Your network</span> <span>call ${esc(x.tx.callsign)}${x.tx.traffic ? ', carries your traffic' : ''}</span>`
    : `${x.station?.status === 'inactive' ? '<span class="badge badge-sim">Listed, but reported inactive</span>' : ''}`;
  const loggedBadge = logged ? ' <span class="badge badge-net">In your logbook</span>' : '';
  return `<li data-key="${esc(x.key)}">
    <div class="when">${fmtUTC(x.start)}<small>${state.settings.showLocal ? esc(fmtLocal(x.start, true)) : 'UTC'}</small></div>
    <div class="what">
      <b>${x.kind === 'real' ? `<a href="#/stations/${esc(x.stationId)}">${esc(titleOf(x))}</a>` : `<a href="#/pads/${esc(x.netId)}">${esc(titleOf(x))}</a>`}</b> ${subtitle}${loggedBadge}
      <div class="sub">
        <span>${freqs.length ? `${freqs.map(fmtKhz).join(', ')} kHz` : 'Frequency not known yet'}</span>
        ${x.mode ? `<span>${esc(x.mode)}</span>` : ''}
        <span class="countdown" data-count="${x.start}" data-end="${x.end}"></span>
        ${x.note ? `<span>${esc(x.note)}</span>` : ''}
      </div>
    </div>
    <div class="acts">
      ${x.end > t ? `<button type="button" data-act="tune" data-freq="${freqs[0] ?? ''}" ${freqs.length ? '' : 'disabled'}>Tune</button>` : ''}
      <button type="button" data-act="watch" aria-pressed="${watched}" title="${x.kind === 'real' ? 'Watch this station: reminders and optional auto-logging' : 'Monitor this network: auto-log and reminders'}">${watched ? 'Watching' : 'Watch'}</button>
      <button type="button" data-act="log">Log</button>
      ${x.kind === 'real' && freqs.length ? `<a class="btn quiet" href="${esc(websdrUrl(freqs[0], x.mode))}" target="_blank" rel="noopener">WebSDR</a>` : ''}
    </div>
  </li>`;
}

function onClick(e) {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const li = b.closest('li');
  const x = list().find((y) => y.key === li?.dataset.key);
  if (!x) return;
  if (b.dataset.act === 'tune') {
    tuneTo(Number(b.dataset.freq));
    if (x.start > now()) toast(`Tuned to ${fmtKhz(Number(b.dataset.freq))} kHz. ${titleOf(x)} starts in ${fmtDuration(x.start - now())}.`);
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  if (b.dataset.act === 'watch') toggleWatch(x);
  if (b.dataset.act === 'log') app.hooks.openLog({ fromTx: x });
}

export function toggleWatch(x) {
  if (x.kind === 'real') {
    const i = state.watch.indexOf(x.stationId);
    if (i >= 0) state.watch.splice(i, 1); else state.watch.push(x.stationId);
    save('watch');
    toast(i >= 0 ? `Stopped watching ${x.stationId}.` : `Watching ${x.stationId}.${state.settings.notify ? '' : ' Turn on reminders in Settings to be notified before it starts.'}`);
  } else if (x.local) {
    const n = state.networks.find((y) => y.config.id === x.netId);
    n.local.monitor = !n.local.monitor;
    save('networks');
    toast(n.local.monitor ? `Monitoring ${n.config.name}.` : `Stopped monitoring ${n.config.name}.`);
  }
}

// ---------- calendar export ----------

const icsDate = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`);

function exportIcs() {
  const items = list();
  if (!items.length) { toast('Nothing to export in this window.', 'error'); return; }
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Numbers Station Simulator//EN', 'CALSCALE:GREGORIAN'];
  for (const x of items) {
    const freqs = (x.freqs?.length ? x.freqs : [x.freq]).join(', ');
    const desc = [
      `${freqs} kHz ${x.mode || ''}`.trim(),
      x.note,
      x.kind === 'real' ? `Details: https://priyom.org` : `Your simulated network (call ${x.tx.callsign})`,
    ].filter(Boolean).join('\n');
    lines.push('BEGIN:VEVENT', `UID:${x.key.replace(/[^A-Za-z0-9:.-]/g, '')}@numbers-station-simulator`, `DTSTAMP:${icsDate(Date.now())}`,
      `DTSTART:${icsDate(x.start)}`, `DTEND:${icsDate(x.end)}`, `SUMMARY:${icsText(`${titleOf(x)} on ${freqs} kHz`)}`, `DESCRIPTION:${icsText(desc)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  download(`numbers-schedule-${utcDate(now())}.ics`, lines.join('\r\n'), 'text/calendar');
  toast(`Exported ${items.length} transmissions.`);
}

export { contentOf };
