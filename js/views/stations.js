// Stations: reference pages for real numbers stations, with a playable sample.

import { state, save, now } from '../store.js';
import { app, tuneTo } from '../context.js';
import { catalog, CATEGORY_LABELS, profileForStation, websdrUrl } from '../catalog.js';
import { describeRule, ruleOccurrences } from '../core/schedule.js';
import { buildScript, dummyGroups } from '../core/formats.js';
import { $, esc, fmtUTC, fmtLocal, fmtKhz, toast } from '../ui.js';
import { DAY, rngFor, randInt } from '../core/util.js';

let root = null;
let q = '';
let showInactive = true;
let shown = location.hash.split('/')[2]; // a page opened on a station stays at the top

export function render(el, param) {
  root = el;
  const id = param && catalog.byId.has(param) ? param : null;
  el.innerHTML = `
    <div class="view-head"><div><h2>Stations</h2><p>${catalog.stations.length} stations, using the ENIGMA 2000 / Priyom designations: E English, G German, S Slavic, V other languages, M Morse, F, P and X digital modes.</p></div></div>
    <div class="cols station-cols">
      <nav class="panel" aria-label="Station list">
        <div class="toolbar" style="margin-bottom:6px">
          <input type="search" id="sq" placeholder="Search stations" aria-label="Search stations" value="${esc(q)}" style="width:100%">
          <label><input type="checkbox" id="sinactive" ${showInactive ? 'checked' : ''}> Include inactive</label>
        </div>
        <div id="sindex" class="station-index"></div>
      </nav>
      <article id="sdetail"></article>
    </div>`;
  $('#sq', el).addEventListener('input', (e) => { q = e.target.value; drawIndex(id); });
  $('#sinactive', el).addEventListener('change', (e) => { showInactive = e.target.checked; drawIndex(id); });
  drawIndex(id);
  drawDetail(id);
  el.addEventListener('click', onClick);
  // picked from far down the list, or stacked on a phone: bring the details into view
  if (id && id !== shown) {
    const top = $('#sdetail', el).getBoundingClientRect().top;
    if (top < 0 || top > innerHeight / 2) $('#sdetail', el).scrollIntoView();
  }
  shown = id;
}

export function unmount() { root?.removeEventListener('click', onClick); root = null; }

function drawIndex(current) {
  const needle = q.trim().toLowerCase();
  const groups = {};
  for (const s of catalog.stations) {
    if (!showInactive && s.status === 'inactive') continue;
    if (needle && !`${s.id} ${s.nickname} ${(s.aliases || []).join(' ')} ${s.country} ${s.attribution}`.toLowerCase().includes(needle)) continue;
    (groups[s.category] ||= []).push(s);
  }
  $('#sindex', root).innerHTML = Object.keys(CATEGORY_LABELS).filter((k) => groups[k]).map((k) => `
    <h4>${esc(CATEGORY_LABELS[k])}</h4>
    ${groups[k].map((s) => `<a href="#/stations/${esc(s.id)}" aria-current="${s.id === current}"><span><b>${esc(s.id)}</b> ${esc(s.nickname || '')}</span><span class="st-status ${s.status}">${esc(s.status === 'active' ? 'active' : s.status === 'irregular' ? 'irregular' : 'inactive')}</span></a>`).join('')}
  `).join('') || '<p class="empty">No station matches.</p>';
}

function drawDetail(id) {
  const box = $('#sdetail', root);
  if (!id) {
    const watched = state.watch.map((w) => catalog.byId.get(w)).filter(Boolean);
    box.innerHTML = `<div class="panel prose">
      <h3>What numbers stations are</h3>
      <p>Numbers stations are shortwave broadcasts that read out groups of digits, letters or tones, usually attributed to intelligence services sending one-way messages to officers in the field. A recipient with the matching one-time pad can read the message; to everyone else the groups are indistinguishable from random noise, which is why the method has survived since the Cold War.</p>
      <p>Pick a station to see its format, frequencies, schedule and history, and to hear a real recording of it (a simulated sample for the few with no free recording).</p>
      ${watched.length ? `<h3>Watching</h3><p>${watched.map((s) => `<a href="#/stations/${esc(s.id)}">${esc(s.id)} ${esc(s.nickname || '')}</a>`).join(', ')}</p>` : ''}
    </div>`;
    return;
  }
  const s = catalog.byId.get(id);
  const f = s.format || {};
  const rules = catalog.entries.filter((e) => e.station === id);
  const t = now();
  const upcoming = rules.flatMap((r) => ruleOccurrences(r, t, t + 7 * DAY).map((start) => ({ start, r }))).sort((a, b) => a.start - b.start).slice(0, 6);
  const watching = state.watch.includes(id);
  const lang = s.language ? languageName(s.language) : null;
  const fact = (k, v) => (v ? `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>` : '');
  box.innerHTML = `
    <div class="panel">
      <div class="view-head" style="margin-top:0">
        <div><h3 style="margin:0;font-size:var(--s-xl)">${esc(s.id)} ${esc(s.nickname || '')}</h3>${s.aliases?.length ? `<p class="muted">Also known as ${esc(s.aliases.join(', '))}</p>` : ''}</div>
        <div class="toolbar">
          ${s.recording ? '' : '<button type="button" data-act="sample">Play a simulated sample</button>'}
          <button type="button" data-act="watch" aria-pressed="${watching}">${watching ? 'Watching' : 'Watch'}</button>
          <button type="button" class="quiet" data-act="log">Log a catch</button>
        </div>
      </div>
      <dl class="facts">
        ${fact('Status', s.status === 'active' ? 'Active' : s.status === 'irregular' ? 'Irregular' : 'Inactive')}
        ${fact('Years', s.years)}
        ${fact('Attributed to', s.attribution)}
        ${fact('Country', s.country)}
        ${fact('Language', lang)}
        ${fact('Mode', { voice: 'Voice', morse: 'Morse (CW)', digital: 'Digital', hybrid: 'Voice and digital', noise: 'Marker / noise', polytone: 'Polytone' }[s.mode] || s.mode)}
        ${fact('Voice', s.voice && s.voice !== 'none' ? s.voice : null)}
      </dl>
      <p class="prose">${esc(s.summary || '')}</p>
      ${s.recording ? `<figure class="recording">
        <figcaption><b>Hear the real station:</b> ${esc(s.recording.what)}. ${esc(s.recording.license)}, ${esc(s.recording.author)}, from <a href="${esc(s.recording.page)}" target="_blank" rel="noopener">${esc(s.recording.source)}</a>${s.recording.edited ? ` (${esc(s.recording.edited)})` : ''}. On the dial it plays whenever the station is on the air.</figcaption>
        <audio controls preload="none" src="${esc(s.recording.url)}"></audio>
      </figure>` : ''}
    </div>

    <div class="panel">
      <h3>Format</h3>
      ${f.description ? `<p class="prose">${esc(f.description)}</p>` : '<p class="muted">Format details are not documented.</p>'}
      <dl class="facts">
        ${fact('Call-up', f.callup)}
        ${fact('Before the call-up', f.preamble)}
        ${fact('Message start', f.messageStart)}
        ${fact('Group size', f.groupSize ? `${f.groupSize} figures` : null)}
        ${fact('Groups read twice', f.groupsRepeated == null ? null : f.groupsRepeated ? 'Yes' : 'No')}
        ${fact('Message repeated', f.messageRepeated == null ? null : f.messageRepeated ? 'Yes' : 'No')}
        ${fact('Ending', f.ending)}
        ${fact('Interval signal', f.intervalSignal)}
        ${fact('Typical length', f.typicalDurationMin ? `${f.typicalDurationMin} min` : null)}
      </dl>
      ${s.recording ? '' : `<p class="muted small">No freely licensed recording of this station turned up, so its sample is an approximation: this layout with random groups, ${s.mode !== 'voice' ? 'keyed by the simulator' : s.language?.startsWith('en') ? 'in the recorded voice of another station (E11 or E06)' : 'read by your browser\'s voice'}.</p>`}
    </div>

    <div class="panel">
      <h3>Frequencies and schedule</h3>
      ${s.frequenciesKhz?.length ? `<div class="freq-chips" aria-label="Known frequencies">${s.frequenciesKhz.map((k) => `<span>${fmtKhz(k)} kHz</span>`).join('')}</div>` : '<p class="muted">No recent frequencies recorded.</p>'}
      ${s.scheduleSummary ? `<p class="prose" style="margin-top:10px">${esc(s.scheduleSummary)}</p>` : ''}
      ${rules.length ? `<h4 style="margin:12px 0 4px">Regular slots in the Priyom schedule</h4><ul class="small">${rules.map((r) => `<li>${esc(describeRule(r))}: ${esc((r.freqsKhz || []).map(fmtKhz).join(', '))} kHz${r.mode ? ` ${esc(r.mode)}` : ''}${r.note ? `. ${esc(r.note)}` : ''}</li>`).join('')}</ul>` : ''}
      ${upcoming.length ? `<h4 style="margin:12px 0 4px">Next 7 days</h4><ul class="list">${upcoming.map(({ start, r }) => `<li><div class="when">${fmtUTC(start)}<small>${esc(fmtLocal(start, true))}</small></div><div class="what"><div class="sub"><span>${esc(new Date(start).toUTCString().slice(0, 11))}</span><span>${esc((r.freqsKhz || []).map(fmtKhz).join(', '))} kHz</span></div></div><div class="acts"><a class="btn quiet" href="${esc(websdrUrl(r.freqsKhz?.[0], r.mode))}" target="_blank" rel="noopener">WebSDR</a></div></li>`).join('')}</ul>` : `<p class="muted small" style="margin-top:8px">${s.continuous ? 'On air around the clock.' : s.status === 'inactive' ? 'Not heard recently, so nothing is scheduled.' : 'No regular slot in the current schedule data; it may transmit irregularly.'}</p>`}
    </div>

    ${s.history ? `<div class="panel"><h3>History</h3><p class="prose">${esc(s.history)}</p></div>` : ''}

    <div class="panel">
      <h3>Sources</h3>
      <ul class="small">${(s.sources || []).map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a></li>`).join('')}</ul>
      <p class="muted small">Summaries are written for this project from these sources. Read them for full detail and recordings.</p>
    </div>`;
}

function languageName(code) {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code); } catch { return code; }
}

function onClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = location.hash.split('/')[2];
  const s = catalog.byId.get(decodeURIComponent(id || ''));
  const act = b.dataset.act;
  if (!s) return;
  if (act === 'sample') playSample(s);
  if (act === 'watch') {
    const i = state.watch.indexOf(s.id);
    if (i >= 0) state.watch.splice(i, 1); else state.watch.push(s.id);
    save('watch');
    b.setAttribute('aria-pressed', String(i < 0));
    b.textContent = i < 0 ? 'Watching' : 'Watch';
    toast(i < 0 ? `Watching ${s.id}. You can be reminded before its slots and have them added to the logbook.` : `Stopped watching ${s.id}.`);
  }
  if (act === 'log') app.hooks.openLog({ station: `${s.id} ${s.nickname || ''}`.trim(), freq: s.frequenciesKhz?.[0] });
}

/** A short demo transmission, starting now, on the station's first frequency. */
async function playSample(s) {
  const profile = profileForStation(s);
  const seed = `sample|${s.id}|${Date.now()}`;
  const rng = rngFor(seed);
  const callsign = String(100 + randInt(rng, 900));
  const marker = ['buzzer', 'pip', 'wheel'].includes(profile.mode);
  const groups = marker ? null : dummyGroups(seed, 5, 8, profile.groupSize || 5);
  const script = buildScript({ profile: { ...profile, callupRepeats: 2, interval: profile.interval === 'none' ? 'none' : profile.interval }, callsign, groups, seed });
  if (marker) script.duration = Math.min(script.duration, 60_000);
  const freq = s.frequenciesKhz?.[0] || state.settings.tune;
  app.demo = {
    kind: 'demo', key: `demo:${s.id}:${Date.now()}`, stationId: s.id, station: s, start: now() + 300, end: now() + script.duration,
    freq, freqs: [freq], mode: s.mode === 'morse' ? 'CW' : 'AM', profile,
    content: { script, callsign, groups: groups || [], voice: profile.voice, traffic: false },
  };
  if (!app.radio.on) document.getElementById('power').click();
  app.hooks.setMode(app.demo.mode);
  tuneTo(freq);
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  toast(`Playing a simulated ${s.id} sample on ${fmtKhz(freq)} kHz.`);
}
