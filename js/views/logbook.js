// Logbook: automatic and manual log entries, with export and import.

import { state, save, now } from '../store.js';
import { app, transmissions, titleOf, contentOf, networks } from '../context.js';
import { catalog } from '../catalog.js';
import { getRecording, deleteRecording } from '../live.js';
import { $, esc, fmtUTC, fmtKhz, modal, download, readFile, toast } from '../ui.js';
import { parseGroups } from '../core/otp.js';
import { hashHex, HOUR, MIN, utcDate, pad2 } from '../core/util.js';

let root = null;
let f = { q: '', source: '', status: '', hideSim: false };

export function render(el) {
  root = el;
  el.innerHTML = `
    <div class="view-head">
      <div>
        <h2>Logbook</h2>
        <p>Entries marked <span class="tag tag-auto">auto</span> were written by the simulator: what you listened to, your networks' traffic, and (if you turn it on) watched real stations from the schedule. Add your own catches of real stations with <b>New entry</b>.</p>
      </div>
      <div class="toolbar">
        <button type="button" data-act="new">New entry</button>
        <select id="export" aria-label="Export the logbook"><option value="">Export…</option><option value="csv">CSV spreadsheet</option><option value="txt">Plain-text log</option><option value="json">JSON (re-importable)</option></select>
        <button type="button" class="quiet" data-act="import">Import</button>
      </div>
    </div>
    <div class="toolbar" role="search">
      <input type="search" id="lq" placeholder="Station, kHz, call-up, notes" aria-label="Search the logbook" value="${esc(f.q)}">
      <select id="lsource" aria-label="Source"><option value="">Auto and manual</option><option value="auto">Auto only</option><option value="manual">Manual only</option></select>
      <select id="lstatus" aria-label="Status"><option value="">Any status</option><option value="heard">Heard</option><option value="unconfirmed">Unconfirmed</option><option value="not-heard">Not heard</option></select>
      <label><input type="checkbox" id="lsim" ${f.hideSim ? 'checked' : ''}> Hide simulated imitations</label>
      <span class="muted small" id="lstats"></span>
    </div>
    <div id="logtable"></div>
    <div class="panel" style="margin-top:18px">
      <h3>Automatic logging</h3>
      <div class="stack small">
        ${toggle('autoLogListened', 'Log transmissions I listen to for at least 20 seconds (with the copy sheet)')}
        ${toggle('autoLogMonitor', "Log my monitored networks' traffic in the background, including slots missed while the app was closed (up to 7 days)")}
        ${toggle('autoLogNull', 'Also log network slots that carried no traffic for me')}
        ${toggle('autoLogWatched', 'Add an unconfirmed entry when a watched real station finishes a scheduled transmission')}
      </div>
    </div>`;
  $('#lsource', el).value = f.source;
  $('#lstatus', el).value = f.status;
  const on = (sel, key, prop = 'value') => $(sel, el).addEventListener('input', (e) => { f[key] = e.target[prop]; draw(); });
  on('#lq', 'q'); on('#lsource', 'source'); on('#lstatus', 'status'); on('#lsim', 'hideSim', 'checked');
  $('#export', el).addEventListener('change', (e) => { if (e.target.value) exportLog(e.target.value); e.target.value = ''; });
  el.querySelectorAll('[data-setting]').forEach((cb) => cb.addEventListener('change', () => { state.settings[cb.dataset.setting] = cb.checked; save('settings'); }));
  el.addEventListener('click', onClick);
  el.addEventListener('keydown', onKey);
  draw();
}

const toggle = (key, label) => `<label class="check"><input type="checkbox" data-setting="${key}" ${state.settings[key] ? 'checked' : ''}> ${esc(label)}</label>`;

export function unmount() { root?.removeEventListener('click', onClick); root?.removeEventListener('keydown', onKey); root = null; }
export function onChange(names) { if (names?.includes('logs')) draw(); }

function filtered() {
  const q = f.q.trim().toLowerCase();
  return state.logs.filter((l) => {
    if (f.source && l.source !== f.source) return false;
    if (f.status && (l.status || 'heard') !== f.status) return false;
    if (f.hideSim && l.simulated) return false;
    if (q && !`${l.station} ${l.freq} ${l.callup} ${l.notes} ${l.decrypted} ${l.mode}`.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => b.ts - a.ts);
}

function draw() {
  if (!root) return;
  const rows = filtered();
  const stations = new Set(state.logs.map((l) => l.stationId || l.netId || l.station));
  $('#lstats', root).textContent = `${state.logs.length} entries, ${stations.size} stations`;
  const box = $('#logtable', root);
  if (!rows.length) {
    box.innerHTML = `<div class="paper"><p>${state.logs.length ? 'No entries match these filters.' : 'The logbook is empty. Listen to something with the set switched on and it is logged automatically, or press New entry to log a real catch.'}</p></div>`;
    return;
  }
  box.innerHTML = `<div class="paper logsheet"><table>
    <thead><tr><th scope="col">Date</th><th scope="col">UTC</th><th scope="col">kHz</th><th scope="col">Station</th><th scope="col">Mode</th><th scope="col">SINPO</th><th scope="col">Call-up / groups</th><th scope="col">Entry</th></tr></thead>
    <tbody>${rows.map((l) => `<tr data-id="${esc(l.id)}" tabindex="0" aria-label="Open entry: ${esc(l.station)} ${esc(fmtUTC(l.ts, true))} UTC">
      <td>${esc(utcDate(l.ts))}</td><td class="typed">${esc(fmtUTC(l.ts).replace(':', ''))}</td><td class="typed">${esc(fmtKhz(l.freq))}</td>
      <td>${esc(l.station)}</td><td>${esc(l.mode || '')}</td><td class="typed">${esc(l.sinpo || '')}</td>
      <td class="typed">${esc(l.callup || '')}${l.groupCount ? ` <span class="muted">(${l.groupCount} gr)</span>` : ''}${l.decrypted ? ` <span class="plaintext" style="font-size:.9rem">${esc(l.decrypted.slice(0, 40))}${l.decrypted.length > 40 ? '…' : ''}</span>` : ''}</td>
      <td>${tags(l)}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

function tags(l) {
  let s = l.source === 'auto' ? '<span class="tag tag-auto">auto</span>' : '<span class="tag tag-manual">manual</span>';
  if (l.status === 'unconfirmed') s += ' <span class="tag tag-unconfirmed">unconfirmed</span>';
  if (l.status === 'not-heard') s += ' <span class="tag tag-unconfirmed">not heard</span>';
  if (l.simulated) s += ' <span class="tag tag-sim">sim</span>';
  return s;
}

function onClick(e) {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'new') openLogForm({});
  if (act === 'import') importLog();
  const tr = e.target.closest('tr[data-id]');
  if (tr) openEntry(tr.dataset.id);
}

function onKey(e) {
  const tr = e.target.closest?.('tr[data-id]');
  if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openEntry(tr.dataset.id); }
}

function openEntry(id) {
  const l = state.logs.find((x) => x.id === id);
  if (!l) return;
  const groups = l.groups || [];
  const lines = [];
  for (let i = 0; i < groups.length; i += 10) lines.push(groups.slice(i, i + 10).join(' '));
  const dlg = modal(`${l.station}`, `
    <dl class="facts" style="color:var(--ink)">
      <dt>When</dt><dd>${esc(fmtUTC(l.ts, true))} UTC</dd>
      <dt>Frequency</dt><dd>${esc(fmtKhz(l.freq))} kHz ${esc(l.mode || '')}</dd>
      ${l.sinpo ? `<dt>SINPO</dt><dd>${esc(l.sinpo)}</dd>` : ''}
      ${l.callup ? `<dt>Call-up</dt><dd class="typed">${esc(l.callup)}</dd>` : ''}
      <dt>Entry</dt><dd>${tags(l)} ${l.trigger ? `<span class="muted small">(${esc({ listened: 'from listening', monitor: 'network monitor', schedule: 'from the schedule', kiwisdr: 'heard live on a KiwiSDR', 'kiwi-monitor': 'recorded by the KiwiSDR monitor' }[l.trigger] || l.trigger)})</span>` : ''}</dd>
    </dl>
    ${l.recordingId ? '<audio class="rec-player" controls preload="none" data-rec></audio><p class="small"><a data-rec-dl download>Download the recording</a></p>' : ''}
    ${lines.length ? `<div class="slip">${esc(lines.join('\n'))}</div>` : ''}
    ${l.decrypted ? `<p class="plaintext" style="margin-top:10px">${esc(l.decrypted)}</p>` : ''}
    ${l.notes ? `<p>${esc(l.notes)}</p>` : ''}
    ${l.simulated ? '<p class="muted small">This came from the simulator\'s imitation of a real station: the groups are random, not a real intercept.</p>' : ''}
    <div class="form-actions">
      <button type="button" class="danger quiet" data-x="delete">Delete</button>
      ${l.status === 'unconfirmed' ? '<button type="button" class="quiet" data-x="not-heard">Not heard</button><button type="button" data-x="confirm">I heard it</button>' : ''}
      <button type="button" data-x="edit">Edit</button>
    </div>`);
  if (l.recordingId) {
    getRecording(l.recordingId).then((blob) => {
      const a = dlg.querySelector('[data-rec]');
      if (!blob || !a) { a?.replaceWith(Object.assign(document.createElement('p'), { className: 'muted small', textContent: 'The recording is no longer in this browser.' })); return; }
      const url = URL.createObjectURL(blob);
      a.src = url;
      const dl = dlg.querySelector('[data-rec-dl]');
      dl.href = url;
      dl.download = `${l.station.replace(/[^\w.-]+/g, '_')}_${fmtUTC(l.ts, true).replace(/[^\d]/g, '')}.wav`;
      dlg.addEventListener('close', () => URL.revokeObjectURL(url), { once: true });
    }).catch(() => {});
  }
  dlg.querySelector('[data-x="edit"]').onclick = () => openLogForm({ entry: l });
  dlg.querySelector('[data-x="delete"]').onclick = () => {
    if (!confirm('Delete this log entry?')) return;
    state.logs = state.logs.filter((x) => x.id !== id);
    save('logs');
    if (l.recordingId) deleteRecording(l.recordingId).catch(() => {});
    dlg.close();
    toast('Entry deleted.');
  };
  dlg.querySelector('[data-x="confirm"]')?.addEventListener('click', () => { openLogForm({ entry: { ...l, status: 'heard' } }); });
  dlg.querySelector('[data-x="not-heard"]')?.addEventListener('click', () => { l.status = 'not-heard'; save('logs'); dlg.close(); });
}

// ---------- the form ----------

function stationOptions() {
  const opts = catalog.stations.map((s) => `${s.id}${s.nickname ? ` ${s.nickname}` : ''}`);
  for (const n of networks()) opts.push(n.name);
  return opts;
}

function resolveStation(text) {
  const t = String(text || '').trim();
  const id = t.split(/\s+/)[0];
  if (catalog.byId.has(id)) return { stationId: id, netId: null };
  const n = networks().find((x) => x.name.toLowerCase() === t.toLowerCase());
  return n ? { stationId: null, netId: n.id } : { stationId: null, netId: null };
}

/**
 * Open the log form. prefill: { entry } to edit, { fromTx } to start from a
 * scheduled/on-air transmission, or {} for a blank manual entry.
 */
export function openLogForm(prefill = {}) {
  let e = prefill.entry ? { ...prefill.entry } : null;
  if (!e) {
    const tx = prefill.fromTx;
    const ts = tx ? tx.start : now();
    e = { ts, station: prefill.station || '', freq: prefill.freq || state.settings.tune, mode: '', sinpo: '', callup: '', groups: [], notes: '', status: 'heard', source: 'manual' };
    if (tx) {
      e.station = titleOf(tx);
      e.stationId = tx.kind === 'real' || tx.kind === 'demo' ? tx.stationId : null;
      e.netId = tx.kind === 'net' ? tx.netId : null;
      const fs = tx.freqs?.length ? tx.freqs : [tx.freq];
      e.freq = fs.reduce((a, b) => (Math.abs(b - state.settings.tune) < Math.abs(a - state.settings.tune) ? b : a));
      e.mode = tx.mode || '';
      e.simulated = tx.kind !== 'net' && tx.start <= now() && tx.end > now() && (!!app.copy || tx.kind === 'broadcast');
      if (tx.kind === 'broadcast' && !app.live) e.notes = 'Heard on the broadcaster\'s internet stream, not off the air.';
      const c = app.copy?.key === tx.key ? app.copy : app.lastCopy?.key === tx.key ? app.lastCopy : null;
      if (c) {
        const top = [...c.callups.entries()].sort((a, b) => b[1] - a[1])[0];
        e.callup = top ? top[0] : '';
        e.groups = c.groups.map((g) => g ?? '?????');
        e.decrypted = c.plaintext || '';
        e.simulated = tx.kind !== 'net';
      }
      e.txKey = tx.key;
    }
  }
  const d = new Date(e.ts);
  const dateStr = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const timeStr = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  const editing = !!prefill.entry;
  modal(editing ? 'Edit log entry' : 'New log entry', `
    <form class="stack" autocomplete="off">
      <datalist id="station-list">${stationOptions().map((o) => `<option value="${esc(o)}">`).join('')}</datalist>
      <div class="grid-form">
        <label class="field"><span>Station</span><input name="station" list="station-list" required value="${esc(e.station)}" placeholder="e.g. S06 Russian Man" autofocus></label>
        <label class="field"><span>Date (UTC)</span><input name="date" type="date" required value="${dateStr}"></label>
        <label class="field"><span>Time (UTC)</span><input name="time" type="time" required value="${timeStr}"></label>
        <label class="field"><span>Frequency (kHz)</span><input name="freq" inputmode="decimal" required value="${esc(fmtKhz(e.freq))}"></label>
        <label class="field"><span>Mode</span><select name="mode">${['', 'AM', 'USB', 'LSB', 'CW', 'FM', 'MFSK', 'OFDM', 'Other'].map((m) => `<option ${m === (e.mode || '') ? 'selected' : ''} value="${m}">${m || 'Unknown'}</option>`).join('')}</select></label>
        <label class="field"><span>SINPO</span><input name="sinpo" class="typed-input" pattern="[1-5]{5}" maxlength="5" value="${esc(e.sinpo || '')}" placeholder="35433"><small>Signal, interference, noise, propagation, overall: 1–5 each.</small></label>
        <label class="field"><span>Status</span><select name="status">${[['heard', 'Heard'], ['unconfirmed', 'Unconfirmed'], ['not-heard', 'Not heard']].map(([v, l]) => `<option value="${v}" ${v === (e.status || 'heard') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>Call-up</span><input name="callup" class="typed-input" value="${esc(e.callup || '')}" placeholder="375 375 375 23"></label>
      <label class="field"><span>Groups</span><textarea name="groups" placeholder="Type the groups as you copied them, any spacing">${esc((e.groups || []).join(' '))}</textarea></label>
      <label class="field"><span>Notes</span><textarea name="notes" style="font-family:inherit;min-height:70px" placeholder="Receiver, antenna, audio quality, anything unusual">${esc(e.notes || '')}</textarea></label>
      <div class="form-actions">
        <button type="button" class="quiet" data-fill>Fill from schedule</button>
        <button type="button" class="quiet" data-close>Cancel</button>
        <button type="submit">${editing ? 'Save changes' : 'Add to logbook'}</button>
      </div>
    </form>`, {
    onSubmit(fd) {
      const [y, mo, da] = String(fd.get('date')).split('-').map(Number);
      const [hh, mm] = String(fd.get('time')).split(':').map(Number);
      const ts = Date.UTC(y, mo - 1, da, hh, mm);
      const freq = parseFloat(String(fd.get('freq')).replace(',', '.'));
      if (!Number.isFinite(ts)) throw new Error('Enter a valid date and time.');
      if (!(freq >= 1 && freq <= 3_000_000)) throw new Error('Enter the frequency in kHz, e.g. 5448.');
      const station = String(fd.get('station')).trim();
      const ids = resolveStation(station);
      const groups = parseGroups(fd.get('groups'));
      const entry = {
        ...e,
        id: e.id || `log-${hashHex(`${Date.now()}|${Math.random()}`, 10)}`,
        ts, station, ...ids, freq, mode: String(fd.get('mode')), sinpo: String(fd.get('sinpo')),
        callup: String(fd.get('callup')).trim(), groups, groupCount: groups.length,
        notes: String(fd.get('notes')).trim(), status: String(fd.get('status')),
        source: e.source || 'manual', created: e.created || new Date().toISOString(),
      };
      const i = state.logs.findIndex((x) => x.id === entry.id);
      if (i >= 0) state.logs[i] = { ...entry, updated: new Date().toISOString() };
      else state.logs.unshift(entry);
      save('logs');
      toast(editing ? 'Entry saved.' : 'Added to the logbook.');
    },
  });
  const dlg = $('#modal');
  dlg.querySelector('[data-fill]').addEventListener('click', () => {
    const form = dlg.querySelector('form');
    const fd = new FormData(form);
    const [y, mo, da] = String(fd.get('date')).split('-').map(Number);
    const [hh, mm] = String(fd.get('time')).split(':').map(Number);
    const ts = Date.UTC(y, mo - 1, da, hh, mm);
    const { stationId, netId } = resolveStation(fd.get('station'));
    const near = transmissions(ts - 3 * HOUR, ts + 3 * HOUR)
      .filter((x) => (stationId ? x.stationId === stationId : netId ? x.netId === netId : true))
      .sort((a, b) => Math.abs(a.start - ts) - Math.abs(b.start - ts))[0];
    if (!near) { toast('Nothing in the schedule within 3 hours of that time for this station.', 'error'); return; }
    const t = new Date(near.start);
    form.elements.station.value = titleOf(near);
    form.elements.date.value = `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
    form.elements.time.value = `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
    form.elements.freq.value = fmtKhz(near.freq);
    if (near.mode) form.elements.mode.value = ['AM', 'USB', 'LSB', 'CW', 'FM', 'MFSK', 'OFDM'].includes(near.mode) ? near.mode : 'Other';
    toast(`Filled from the ${fmtUTC(near.start)} UTC slot on ${fmtKhz(near.freq)} kHz.`);
  });
}

// ---------- export / import ----------

const CSV_COLS = ['date', 'utc', 'khz', 'station', 'station_id', 'mode', 'sinpo', 'callup', 'groups', 'decrypted', 'status', 'source', 'simulated', 'notes'];
const csvCell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

function exportLog(kind) {
  const rows = filtered();
  if (!rows.length) { toast('No entries to export.', 'error'); return; }
  const stamp = utcDate(now());
  if (kind === 'json') {
    download(`logbook-${stamp}.json`, JSON.stringify({ t: 'nss-log', v: 1, exported: new Date().toISOString(), operator: state.settings.operator, entries: rows }, null, 2), 'application/json');
  } else if (kind === 'csv') {
    const lines = [CSV_COLS.join(',')];
    for (const l of rows) {
      lines.push([utcDate(l.ts), fmtUTC(l.ts).replace(':', ''), l.freq, l.station, l.stationId || '', l.mode, l.sinpo, l.callup, (l.groups || []).join(' '), l.decrypted || '', l.status || 'heard', l.source, l.simulated ? 'yes' : 'no', l.notes].map(csvCell).join(','));
    }
    download(`logbook-${stamp}.csv`, lines.join('\n'), 'text/csv');
  } else {
    const head = [`Logbook exported ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`];
    if (state.settings.operator) head.push(`Operator: ${state.settings.operator}`);
    if (state.settings.receiverNote) head.push(`Receiver: ${state.settings.receiverNote}`);
    const body = rows.map((l) => {
      const parts = [`${utcDate(l.ts)} ${fmtUTC(l.ts).replace(':', '')}z`, `${fmtKhz(l.freq)} kHz`, l.mode, l.station];
      let line = parts.filter(Boolean).join(' ');
      if (l.callup) line += `: ${l.callup}`;
      if (l.groupCount) line += ` (${l.groupCount} groups)`;
      if (l.sinpo) line += `, SINPO ${l.sinpo}`;
      if (l.status && l.status !== 'heard') line += ` [${l.status}]`;
      if (l.simulated) line += ' [simulated]';
      if (l.notes) line += `. ${l.notes}`;
      return line;
    });
    download(`logbook-${stamp}.txt`, [...head, '', ...body].join('\n'));
  }
  toast(`Exported ${rows.length} entries.`);
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

async function importLog() {
  const text = await readFile('.json,.csv,application/json,text/csv');
  if (!text) return;
  let entries = [];
  try {
    if (text.trim().startsWith('{')) {
      const o = JSON.parse(text);
      entries = o.t === 'nss-log' ? o.entries : o.t === 'nss-backup' ? o.logs : null;
      if (!entries) throw new Error('That JSON file is not a logbook export.');
    } else {
      const [head, ...rows] = parseCsv(text);
      const idx = (k) => head.indexOf(k);
      if (idx('date') < 0 || idx('khz') < 0) throw new Error('That CSV does not have the logbook columns (date, utc, khz, station…).');
      entries = rows.map((r) => {
        const utc = (r[idx('utc')] || '0000').replace(':', '').padStart(4, '0');
        const [y, m, d] = r[idx('date')].split('-').map(Number);
        const groups = parseGroups(r[idx('groups')] || '');
        return {
          ts: Date.UTC(y, m - 1, d, Number(utc.slice(0, 2)), Number(utc.slice(2, 4))), freq: Number(r[idx('khz')]), station: r[idx('station')],
          stationId: r[idx('station_id')] || null, mode: r[idx('mode')] || '', sinpo: r[idx('sinpo')] || '', callup: r[idx('callup')] || '',
          groups, groupCount: groups.length, decrypted: r[idx('decrypted')] || '', status: r[idx('status')] || 'heard',
          source: r[idx('source')] || 'manual', simulated: r[idx('simulated')] === 'yes', notes: r[idx('notes')] || '',
        };
      });
    }
  } catch (err) {
    toast(err.message.startsWith('That') ? err.message : 'Could not read that file.', 'error');
    return;
  }
  let added = 0;
  for (const raw of entries) {
    if (!raw || !Number.isFinite(raw.ts)) continue;
    const entry = { ...raw, id: raw.id || `log-${hashHex(`${raw.ts}|${raw.freq}|${raw.station}`, 10)}` };
    if (state.logs.some((l) => l.id === entry.id)) continue;
    state.logs.push(entry);
    added++;
  }
  save('logs');
  toast(added ? `Imported ${added} entries.` : 'Nothing new to import: every entry is already in the logbook.');
}

export { contentOf, MIN };
