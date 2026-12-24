// Listen: the copy sheet for what you're tuned to, and what's on air now.

import { state, now } from '../store.js';
import { app, onAir, transmissions, titleOf, contentOf } from '../context.js';
import { onCopy, logFromCopy, decryptCopyNow } from '../services.js';
import { $, esc, fmtUTC, fmtLocal, fmtKhz, toast } from '../ui.js';
import { fmtDuration, HOUR } from '../core/util.js';

let root = null;
let off = null;
let listKey = '';

export function render(el) {
  root = el;
  listKey = '';
  el.innerHTML = `
    <div class="cols">
      <section aria-labelledby="copy-title">
        <div class="view-head"><div><h2 id="copy-title">Copy sheet</h2><p>What you hear is written down here as it is read out. Missed groups stay blank until the repeat fills them in.</p></div></div>
        <div id="copy"></div>
      </section>
      <section aria-labelledby="onair-title">
        <div class="view-head"><div><h2 id="onair-title">On air now</h2></div></div>
        <div class="panel"><ul class="list" id="onair-list"></ul></div>
        <div class="view-head"><div><h2>Coming up</h2></div><a href="#/schedule">Full schedule</a></div>
        <div class="panel"><ul class="list" id="next-list"></ul></div>
      </section>
    </div>`;
  off?.();
  off = onCopy(drawCopy);
  drawCopy();
  tick();
  el.addEventListener('click', onClick);
}

export function unmount() {
  off?.();
  off = null;
  root?.removeEventListener('click', onClick);
}

function onClick(e) {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'log-copy') {
    const c = app.copy || app.lastCopy;
    if (c?.recording) app.hooks.openLog({ fromTx: c.tx }); // groups copied by ear go in the log form
    else if (c) logFromCopy(c);
  }
  if (act === 'decrypt') {
    decryptCopyNow().then((t) => { if (!t) toast('The copy is not complete yet, or this traffic is for another callsign.', 'error'); });
  }
}

export function tick() {
  if (!root) return;
  const t = now();
  const live = onAir(t);
  const next = transmissions(t, t + 12 * HOUR).filter((x) => x.start > t).slice(0, 8);
  const key = live.map((x) => x.key).join() + '|' + next.map((x) => x.key).join();
  if (key !== listKey) {
    listKey = key;
    $('#onair-list', root).innerHTML = live.length
      ? live.map((x) => row(x, true)).join('')
      : '<li><p class="empty">Nothing is on air this minute. Real stations from the schedule and your own networks appear here when they start.</p></li>';
    $('#next-list', root).innerHTML = next.length
      ? next.map((x) => row(x, false)).join('')
      : '<li><p class="empty">Nothing scheduled in the next 12 hours.</p></li>';
  }
  root.querySelectorAll('[data-count]').forEach((el) => {
    const start = Number(el.dataset.count);
    const end = Number(el.dataset.end);
    if (!end) return;
    el.textContent = start > t ? `in ${fmtDuration(start - t)}` : `${fmtDuration(Math.max(0, end - t))} left`;
  });
}

function row(x, live) {
  const freqs = (x.freqs?.length ? x.freqs : [x.freq]).filter((f) => f != null);
  const end = live && x.kind !== 'net' ? x.start + contentOf(x).script.duration : x.end;
  const kind = x.kind === 'net' ? '<span class="badge badge-net">Your network</span>' : x.kind === 'demo' ? `<span class="badge badge-sim">${x.net ? 'Preview' : 'Sample'}</span>` : x.kind === 'broadcast' ? (x.broadcaster.closed ? '<span class="badge badge-sim">Closed station</span>' : '<span class="badge badge-live">Broadcaster</span>') : '';
  const allDay = x.continuous && x.kind !== 'broadcast';
  const closed = x.broadcaster?.closed;
  const when = closed ? `Archive<small>${esc(x.broadcaster.yearsOnAir || '')}</small>` : `${allDay ? '24/7' : fmtUTC(x.start)}<small>${allDay ? 'marker' : state.settings.showLocal ? esc(fmtLocal(x.start)) : 'UTC'}</small>`;
  return `<li class="${live ? 'live' : ''}">
    <div class="when">${when}</div>
    <div class="what"><b>${esc(titleOf(x))}</b> ${kind}
      <div class="sub"><span>${freqs.length ? `${freqs.map(fmtKhz).join(', ')} kHz` : 'Frequency not known yet'}</span>${x.mode ? `<span>${esc(x.mode)}</span>` : ''}<span class="countdown" data-count="${x.start}" data-end="${allDay || closed ? 0 : end}">${allDay ? 'around the clock' : closed ? 'archive recording' : ''}</span></div>
    </div>
  </li>`;
}

function drawCopy() {
  const box = root && $('#copy', root);
  if (!box) return;
  const c = app.copy || app.lastCopy;
  if (!c) {
    box.innerHTML = `<div class="paper"><p class="muted">Nothing copied yet.</p>
      <p><b>Switch on</b>, pick a station from the list below and tune to one of its frequencies, in its mode: most voice stations are <b>USB</b>, Morse is <b>CW</b>, broadcasters are <b>AM</b>. Single sideband only sounds right within a few tens of hertz, so finish with the 10 Hz step. Transmissions keep to their schedule, so if you tune in late you join part-way through, and a band that's closed at this hour gives you nothing but static. The pocket watch moves time on.</p>
      <p>Your own stations live on the <a href="#/pads">Your networks</a> page. Anyone you share a network with hears the same broadcast at the same moment.</p></div>`;
    return;
  }
  const callups = [...c.callups.entries()].sort((a, b) => b[1] - a[1]);
  const isNet = c.tx.kind === 'net';
  const content = contentOf(c.tx);
  const ours = isNet && content.callsign === c.tx.net.callsign && content.traffic;
  const complete = c.groups.length > 0 && c.groups.every((g) => g != null);
  const status = !c.ended ? 'Copying…' : c.complete ? 'Complete' : 'Ended (joined late)';
  box.innerHTML = `<div class="paper">
    <h3>${esc(c.title)}</h3>
    <div class="copy-head"><span><b>${fmtKhz(c.freq)}</b> kHz</span><span>${fmtUTC(c.start, true)} UTC</span><span>${status}</span></div>
    ${c.recording && !c.tx.continuous ? '<p>You\'re hearing a real recording, so nothing is filled in for you: copy the groups by ear, then <b>Log this copy</b> to type them in.</p>' : callups.length ? callups.map(([line, n]) => `<div class="typed">${esc(line)}${n > 1 ? ` <span class="muted">×${n}</span>` : ''}</div>`).join('') : `<div class="muted">${c.tx.continuous ? 'Marker only. Voice messages on this channel are rare and unannounced.' : 'Waiting for the call-up…'}</div>`}
    ${c.words.length ? `<div class="muted small">${esc([...new Set(c.words)].join(' / '))}</div>` : ''}
    ${c.expected ? `<div class="copy-groups" aria-label="Message groups">${c.groups.map((g) => (g ? `<span>${esc(g)}</span>` : '<span class="missing">·····</span>')).join('')}</div>` : ''}
    ${c.plaintext ? `<div class="plaintext">${esc(c.plaintext)}</div>` : ''}
    ${c.tx.kind !== 'net' && !c.recording ? `<p class="muted small">${c.tx.net ? 'A preview of your own station, with made-up groups.' : 'Simulated imitation: the call-up and groups are random, not real traffic.'}</p>` : ''}
    ${isNet && !content.traffic && content.groups.length ? `<p class="muted small">Traffic for ${esc(content.callsign)}. Your callsign is ${esc(c.tx.net.callsign)}, so this one is not for you.</p>` : ''}
    <div class="row no-print">
      <button type="button" data-act="log-copy">Log this copy</button>
      ${ours && complete && !c.plaintext ? '<button type="button" data-act="decrypt">Decrypt with pad</button>' : ''}
    </div>
  </div>`;
}

export function onChange() { listKey = ''; tick(); }
