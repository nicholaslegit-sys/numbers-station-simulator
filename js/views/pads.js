// Pads and networks: create a station with a one-time pad, share it with
// other browsers, encrypt traffic, import slips and decode by hand.

import { state, save, realNow as now, netEntry } from '../store.js';
import { tuneTo } from '../context.js';
import {
  createNetwork, normalizeNetwork, packShare, unpackShare, extractToken, isSealed, nextFreePages,
  pagesForText, encryptForNet, decryptForNet, makeSlip, packSlip, slipText, relayPublish, relayPoll, relayTopic,
  extractSlipToken, randomCallsign, secretBytes, normalizePlaintext, DEFAULT_RELAY, slots,
} from '../core/network.js';
import { padPage, parseGroups, textToDigits, padToGroups } from '../core/otp.js';
import { PROFILES } from '../core/formats.js';
import { describeRule, DOW } from '../core/schedule.js';
import { auditionHtml, wireAudition } from '../audition.js';
import { importSlipToken, acceptSlip } from '../services.js';
import { $, esc, fmtUTC, fmtLocal, fmtKhz, modal, copyText, download, readFile, toast } from '../ui.js';
import { groupDigits, randomBytes, fmtDuration, DAY, utcDate } from '../core/util.js';

let root = null;
let current = null;
let padView = 1;

const appUrl = () => `${location.origin}${location.pathname}`;

export function render(el, param) {
  root = el;
  current = param && netEntry(param) ? param : null;
  if (current) renderDetail(el, netEntry(current));
  else renderList(el);
}

export function unmount() { root = null; }

export function onChange(names) {
  if (!root) return;
  if (names?.some((n) => ['networks', 'messages'].includes(n))) {
    if (root.contains(document.activeElement) && ['TEXTAREA', 'INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
    render(root, current);
  }
}

export function tick() {
  if (!root) return;
  root.querySelectorAll('[data-count]').forEach((el) => {
    const s = Number(el.dataset.count);
    const t = now();
    el.textContent = s > t ? `in ${fmtDuration(s - t)}` : Number(el.dataset.end) > t ? 'on air now' : 'aired';
  });
}

// ---------- list ----------

function renderList(el) {
  const nets = state.networks;
  el.innerHTML = `
    <div class="view-head">
      <div>
        <h2>Your networks</h2>
        <p>A network is a numbers station you run, with its own one-time pad. Give its key to another browser and both play the same broadcast at the same moment; messages you encrypt go out as five-figure groups that only key holders can read.</p>
      </div>
      <div class="toolbar">
        <button type="button" data-act="create">Create a network</button>
        <button type="button" data-act="join">Join with a station key</button>
        <button type="button" class="quiet" data-act="slip">Import a traffic slip</button>
      </div>
    </div>
    <div class="cols">
      <section class="panel" aria-label="Your networks">
        ${nets.length ? nets.map(card).join('') : '<p class="empty">No networks yet. Create one to run your own station, or join one with a key someone shared with you.</p>'}
      </section>
      <section class="panel prose">
        <h3>Using a station between two computers</h3>
        <ol class="small">
          <li><b>Create</b> a network on the first computer. This makes the pad and the schedule.</li>
          <li><b>Share</b> its key from the network page: a link, text or file. Add a passphrase if the key travels over a channel you don't trust, and say the passphrase out loud.</li>
          <li><b>Join</b> on the second computer by opening the link or pasting the key. Both now list the same broadcasts at the same times and frequencies.</li>
          <li><b>Send</b> a message: it is encrypted with the next unused pad page and booked into a broadcast slot. Pass the traffic slip along, or turn on the relay to deliver it automatically.</li>
          <li><b>Receive</b>: the other browser plays it at the slot time, copies the groups, and decrypts them with its copy of the pad.</li>
        </ol>
        <p class="small muted">You can also do it the old way: play the broadcast out loud, have the other person copy the groups by ear, then type them into <b>Decode by hand</b>.</p>
      </section>
    </div>`;
  el.onclick = (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'create') openCreate();
    if (act === 'join') openJoin('');
    if (act === 'slip') openSlipImport('');
  };
}

function card(n) {
  const c = n.config;
  const t = now();
  const next = slots(c, t, t + 7 * DAY, state.messages).find((s) => s.start > t);
  const used = n.local.usedPages.length;
  return `<article class="net-card">
    <div>
      <h4><a href="#/pads/${esc(c.id)}">${esc(c.name)}</a></h4>
      <div class="sub">
        <span>Call ${esc(c.callsign)}</span><span>${esc(PROFILES[c.profile].label)}</span><span>${esc(describeRule(c.schedule))}</span>
        <span>${c.freqs.map(fmtKhz).join(', ')} kHz</span>
        <span>${n.local.role === 'agent' ? 'You are an agent' : 'You run it'}</span>
        <span>Pad ${used}/${c.pad.pages} pages used</span>
        ${c.relay.enabled ? '<span>Relay on</span>' : ''}
      </div>
    </div>
    <div class="muted small" style="text-align:right">${next ? `Next ${fmtUTC(next.start)} UTC<br><span data-count="${next.start}" data-end="${next.end}"></span>` : ''}</div>
  </article>`;
}

// ---------- create ----------

function randomFreqs() {
  const b = randomBytes(6);
  const bands = [[4000, 4600], [5100, 5700], [6800, 7200], [7500, 8100], [9000, 9400], [10100, 10900]];
  const picked = [];
  for (let i = 0; i < 3; i++) {
    const [lo, hi] = bands[(b[i] + i * 2) % bands.length];
    let f = lo + ((b[i + 3] * 7) % (hi - lo));
    while (picked.includes(f)) f += 3;
    picked.push(f);
  }
  return picked.sort((a, x) => a - x);
}

function scheduleFields(sched = { everyMin: 15, offsetMin: 0 }) {
  const fixed = !sched.everyMin;
  const days = sched.days && !sched.days.includes('daily') ? sched.days : [];
  return `
    <fieldset class="stack" style="border:0;padding:0;margin:0">
      <legend style="font-weight:600;margin-bottom:6px">Schedule</legend>
      <label class="check"><input type="radio" name="skind" value="every" ${fixed ? '' : 'checked'}> Every
        <select name="everyMin" style="width:auto">${[15, 20, 30, 60, 120, 180, 360, 720].map((m) => `<option value="${m}" ${sched.everyMin === m ? 'selected' : ''}>${m < 60 ? `${m} min` : `${m / 60} h`}</option>`).join('')}</select>
        starting at minute <input name="offsetMin" type="number" min="0" max="59" value="${sched.offsetMin ?? 0}" style="width:5em"></label>
      <label class="check"><input type="radio" name="skind" value="fixed" ${fixed ? 'checked' : ''}> At fixed UTC times
        <input name="times" value="${esc((sched.times || ['19:00', '21:00']).join(', '))}" placeholder="19:00, 21:00" style="width:12em"></label>
      <div class="row small" role="group" aria-label="Days (none ticked means every day)">${DOW.map((d) => `<label class="check"><input type="checkbox" name="day" value="${d}" ${days.includes(d) ? 'checked' : ''}> ${d}</label>`).join('')}<span class="muted">No days ticked means every day.</span></div>
    </fieldset>`;
}

function readSchedule(fd) {
  const days = fd.getAll('day');
  if (fd.get('skind') === 'fixed') {
    const times = String(fd.get('times')).split(/[,\s]+/).filter(Boolean).map((x) => {
      const m = /^(\d{1,2}):?(\d{2})$/.exec(x);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`"${x}" is not a time. Use HH:MM in UTC, e.g. 19:00.`);
      return `${m[1].padStart(2, '0')}:${m[2]}`;
    });
    if (!times.length) throw new Error('Add at least one time.');
    return { days: days.length ? days : ['daily'], times };
  }
  return { everyMin: Number(fd.get('everyMin')), offsetMin: Number(fd.get('offsetMin')) || 0, days: days.length ? days : ['daily'] };
}

function readFreqs(v) {
  const freqs = String(v).split(/[,\s]+/).filter(Boolean).map((x) => parseFloat(x));
  if (!freqs.length || freqs.some((f) => !(f >= 100 && f <= 30000))) throw new Error('Frequencies must be in kHz between 100 and 30000, separated by commas.');
  return freqs;
}

function profileOptions(sel) {
  return Object.entries(PROFILES).map(([id, p]) => `<option value="${id}" ${PROFILES[sel] === p ? 'selected' : ''}>${esc(p.label)} (${esc(p.like)})</option>`).join('');
}

/** What the open form says so far, for the preview. */
function formDraft(form) {
  const fd = new FormData(form);
  return { name: String(fd.get('name')).trim(), callsign: String(fd.get('callsign')), profile: String(fd.get('profile')), freqs: readFreqs(fd.get('freqs')), filler: String(fd.get('filler')) };
}

function openPreview(c) {
  modal(`Preview ${c.name}`, `<p class="small">This is how a broadcast of this network sounds to someone who tunes in. The groups are made up; no pad page is used.</p>${auditionHtml()}`);
  wireAudition($('#modal'), () => c);
}

function openCreate() {
  modal('Create a network', `
    <form class="stack">
      <div class="grid-form">
        <label class="field"><span>Name</span><input name="name" required maxlength="60" placeholder="e.g. Kestrel" autofocus></label>
        <label class="field"><span>Your agent's callsign</span><input name="callsign" class="typed-input" required pattern="\\d{2,5}" value="${randomCallsign()}"><small>Digits read out at the start of traffic meant for the agent.</small></label>
        <label class="field"><span>Format</span><select name="profile">${profileOptions('voice-en-f')}</select></label>
        <label class="field"><span>Frequencies (kHz)</span><input name="freqs" value="${randomFreqs().join(', ')}"><small>Each broadcast picks one of these.</small></label>
      </div>
      ${auditionHtml()}
      ${scheduleFields()}
      <div class="grid-form">
        <label class="field"><span>When there's no message</span><select name="filler"><option value="dummy">Send dummy traffic to other callsigns</option><option value="null">Send the call-up and "no message"</option></select></label>
        <label class="field"><span>Pad</span><select name="padType"><option value="seeded">Compact pad from a shared key (1000 pages)</option><option value="random">True random pad (stored in full)</option></select></label>
        <label class="field"><span>Random pad pages</span><input name="pages" type="number" min="5" max="500" value="60"><small>Only for a true random pad. 60 pages of 50 groups is about 20 KB to share.</small></label>
      </div>
      <label class="check"><input type="checkbox" name="relay"> Deliver traffic slips automatically through a relay (${esc(DEFAULT_RELAY.replace('https://', ''))})</label>
      <p class="note">The relay carries only ciphertext, posted to a topic name derived from the key. Leave it off to pass slips by hand, or not at all and copy groups by ear.</p>
      <div class="form-actions"><button type="button" class="quiet" data-close>Cancel</button><button type="submit">Create network</button></div>
    </form>`, {
    onSubmit(fd) {
      const net = createNetwork({
        name: String(fd.get('name')).trim() || 'Unnamed station',
        callsign: String(fd.get('callsign')),
        profile: String(fd.get('profile')),
        freqs: readFreqs(fd.get('freqs')),
        schedule: readSchedule(fd),
        filler: String(fd.get('filler')),
        padType: String(fd.get('padType')),
        pages: fd.get('padType') === 'random' ? Number(fd.get('pages')) : undefined,
        relay: { enabled: fd.get('relay') === 'on' },
      });
      state.networks.push({ config: net, local: { role: 'center', usedPages: [], monitor: true, joined: new Date(now()).toISOString() } });
      save('networks');
      location.hash = `#/pads/${net.id}`;
      toast(`Created ${net.name}. Share its key so another browser can join.`);
    },
  });
  wireAudition($('#modal'), () => formDraft($('#modal form')));
}

// ---------- join ----------

export function openJoin(token) {
  let parsed = null;
  modal('Join a network', `
    <form class="stack">
      <label class="field"><span>Station key or link</span><textarea name="token" class="typed-input" placeholder="Paste the link or the text starting with NSS1" required>${esc(token || '')}</textarea></label>
      <div class="row"><button type="button" class="quiet" data-file>Open a key file</button></div>
      <label class="field" data-pass hidden><span>Passphrase</span><input name="pass" type="password" autocomplete="off"><small>This key is protected. Ask the sender for the passphrase.</small></label>
      <div data-preview></div>
      <label class="field" data-role hidden><span>Your role</span><select name="role"><option value="agent">Agent: I receive, and reply from the back of the pad</option><option value="center">Center: I also run the station from the front of the pad</option></select></label>
      <div class="form-actions"><button type="button" class="quiet" data-close>Cancel</button><button type="submit" data-submit>Read key</button></div>
    </form>`, {
    async onSubmit(fd, dlg) {
      const tok = extractToken(fd.get('token'));
      if (!tok) throw new Error('No station key found. It starts with NSS1.');
      if (!parsed || parsed.token !== tok) {
        const sealed = isSealed(tok);
        dlg.querySelector('[data-pass]').hidden = !sealed;
        if (sealed && !fd.get('pass')) { dlg.querySelector('[name="pass"]').focus(); throw new Error('Enter the passphrase to open this key.'); }
        const net = await unpackShare(tok, String(fd.get('pass') || ''));
        parsed = { token: tok, net };
        const existing = netEntry(net.id);
        dlg.querySelector('[data-preview]').innerHTML = `<div class="paper" style="line-height:1.5;padding:12px 16px;background-image:none">
          <h3>${esc(net.name)}</h3>
          <p class="small">Call ${esc(net.callsign)}, ${esc(PROFILES[net.profile].label)}, ${esc(describeRule(net.schedule))} on ${net.freqs.map(fmtKhz).join(', ')} kHz.<br>
          ${net.pad.type === 'random' ? `True random pad, ${net.pad.pages} pages.` : `Compact pad, ${net.pad.pages} pages.`} ${net.relay.enabled ? 'Relay on.' : 'No relay.'}</p>
          ${existing ? '<p class="small"><b>You already have this network.</b> Joining again updates its settings and keeps your traffic and log.</p>' : ''}
        </div>`;
        dlg.querySelector('[data-role]').hidden = !!existing;
        dlg.querySelector('[data-submit]').textContent = existing ? 'Update network' : 'Join network';
        dlg.querySelector('.form-error')?.remove();
        return true; // keep the dialog open for confirmation
      }
      const net = parsed.net;
      const existing = netEntry(net.id);
      if (existing) existing.config = net;
      else state.networks.push({ config: net, local: { role: String(fd.get('role') || 'agent'), usedPages: [], monitor: true, joined: new Date(now()).toISOString() } });
      save('networks');
      location.hash = `#/pads/${net.id}`;
      toast(existing ? `Updated ${net.name}.` : `Joined ${net.name}. Its broadcasts now appear in your schedule.`);
      return false;
    },
  });
  const dlg = $('#modal');
  dlg.querySelector('[data-file]').onclick = async () => {
    const text = await readFile('.nsskey,.txt,.json,text/plain');
    if (text) dlg.querySelector('[name="token"]').value = text.trim();
  };
  if (token && extractToken(token)) {
    if (isSealed(extractToken(token))) { dlg.querySelector('[data-pass]').hidden = false; dlg.querySelector('[name="pass"]').focus(); }
    else dlg.querySelector('form').requestSubmit();
  }
}

// ---------- slips ----------

export function openSlipImport(token) {
  modal('Import a traffic slip', `
    <form class="stack">
      <label class="field"><span>Traffic slip</span><textarea name="slip" class="typed-input" required placeholder="Paste the slip or link (it contains NSST1…)">${esc(token || '')}</textarea></label>
      <p class="small muted">A slip holds only the encrypted groups and the broadcast slot. It is safe to send over any channel.</p>
      <div class="form-actions"><button type="button" class="quiet" data-close>Cancel</button><button type="submit">Add to traffic</button></div>
    </form>`, {
    onSubmit(fd) {
      const tok = extractSlipToken(fd.get('slip'));
      if (!tok) throw new Error('No traffic slip found. It contains NSST1.');
      const { slip, result } = importSlipToken(tok);
      if (result === 'unknown-net') throw new Error(`This slip is for network ${slip.netId}, which you haven't joined. Join it with its station key first.`);
      const n = netEntry(slip.netId);
      toast(result === 'duplicate' ? 'You already have this message.' : `Added traffic for ${n.config.name}, airing ${fmtUTC(slip.slot, true)} UTC.`);
      location.hash = `#/pads/${slip.netId}`;
    },
  });
}

// ---------- detail ----------

function renderDetail(el, n) {
  const c = n.config;
  const t = now();
  const upcoming = slots(c, t, t + 2 * DAY, state.messages).filter((s) => s.end > t).slice(0, 6);
  const msgs = state.messages.filter((m) => m.netId === c.id).sort((a, b) => b.slot - a.slot);
  padView = Math.min(Math.max(1, padView), c.pad.pages);
  el.innerHTML = `
    <div class="view-head">
      <div>
        <p class="small"><a href="#/pads">All networks</a></p>
        <h2>${esc(c.name)}</h2>
        <p>Network ${esc(c.id)}. Call ${esc(c.callsign)}, ${esc(PROFILES[c.profile].label)}, ${esc(describeRule(c.schedule))} on ${c.freqs.map(fmtKhz).join(', ')} kHz. ${n.local.role === 'agent' ? 'You are an agent: your messages use pad pages from the back.' : 'You run this station: your messages use pad pages from the front.'}</p>
      </div>
      <div class="toolbar">
        <button type="button" data-act="share">Share key</button>
        <button type="button" class="quiet" data-act="hear">Preview</button>
        <button type="button" class="quiet" data-act="edit">Edit</button>
      </div>
    </div>
    <div class="cols">
      <div>
        <section class="panel" aria-labelledby="send-h">
          <h3 id="send-h">Send a message</h3>
          <form id="send" class="stack">
            <label class="field"><span>Message</span><textarea name="text" rows="3" maxlength="600" placeholder="MEET AT THE BRIDGE 2200" style="font-family:var(--f-type)"></textarea>
              <small id="send-info">Letters, digits and spaces are sent; other characters become spaces.</small></label>
            <div class="row">
              <label class="field" style="flex:1"><span>Broadcast slot</span><select name="slot" id="slot-pick"></select></label>
              <label class="field"><span>To callsign</span><input name="callsign" class="typed-input" value="${esc(c.callsign)}" pattern="\\d{2,5}" style="width:7em"></label>
            </div>
            <div class="form-actions" style="margin-top:4px"><button type="submit">Encrypt and schedule</button></div>
          </form>
        </section>

        <section class="panel" aria-labelledby="traffic-h">
          <h3 id="traffic-h">Traffic</h3>
          <div class="row" style="margin-bottom:8px">
            <button type="button" class="quiet" data-act="slip">Import a slip</button>
            ${c.relay.enabled ? '<button type="button" class="quiet" data-act="poll">Check the relay now</button>' : ''}
            ${c.relay.enabled ? `<span class="small muted">${n.local.relayError ? `Relay problem: ${esc(n.local.relayError)}` : n.local.relayOk ? `Relay checked ${esc(new Date(n.local.relayOk).toLocaleTimeString())}` : 'Relay not checked yet'}</span>` : ''}
          </div>
          ${msgs.length ? `<ul class="list">${msgs.map((m) => trafficRow(m)).join('')}</ul>` : '<p class="empty">No traffic yet. Messages you send or receive show up here with their broadcast slot.</p>'}
        </section>

        <section class="panel" aria-labelledby="decode-h">
          <h3 id="decode-h">Decode by hand</h3>
          <form id="decode" class="stack">
            <label class="field"><span>Groups as copied</span><textarea name="groups" rows="3" placeholder="00007 48213 99021 …" style="font-family:var(--f-type)"></textarea><small>The first group is the pad page number (the key indicator).</small></label>
            <div class="form-actions" style="margin-top:0"><button type="submit">Decrypt</button></div>
            <p class="plaintext" id="decode-out" aria-live="polite"></p>
          </form>
        </section>
      </div>

      <div>
        <section class="panel" aria-labelledby="next-h">
          <h3 id="next-h">Next broadcasts</h3>
          <ul class="list">${upcoming.map((s) => `<li>
            <div class="when">${fmtUTC(s.start)}<small>${esc(fmtLocal(s.start, true))}</small></div>
            <div class="what"><div class="sub"><span>${fmtKhz(s.freq)} kHz</span><span>${s.tx.traffic ? `<b>Message for ${esc(s.tx.callsign)}</b>` : s.tx.groups.length ? `Dummy traffic for ${esc(s.tx.callsign)}` : 'No message'}</span><span data-count="${s.start}" data-end="${s.end}"></span></div></div>
            <div class="acts"><button type="button" data-tune="${s.freq}">Tune</button></div></li>`).join('')}</ul>
        </section>

        <section class="panel" aria-labelledby="pad-h">
          <h3 id="pad-h">One-time pad</h3>
          <p class="small muted">${c.pad.type === 'random'
            ? 'True one-time pad: every digit came from your browser\'s cryptographic random generator, and the full pad travels inside the station key. Never use a page twice.'
            : 'Compact pad: each page is generated from the shared 256-bit key with HMAC-SHA-256, so the key stays short enough for a link. That makes it a strong stream cipher rather than a true one-time pad. Choose a true random pad when creating a network if that matters to you.'}</p>
          <div class="row no-print">
            <button type="button" class="quiet" data-page="-1" aria-label="Previous page">Previous</button>
            <label class="small">Page <input type="number" id="page-no" min="1" max="${c.pad.pages}" value="${padView}" style="width:6em"></label>
            <button type="button" class="quiet" data-page="1" aria-label="Next page">Next</button>
            <button type="button" class="quiet" data-act="print">Print pages…</button>
          </div>
          <div id="padpage" style="margin-top:12px"></div>
          <p class="small muted" style="margin-top:10px">${n.local.usedPages.length} of ${c.pad.pages} pages used. Used pages are struck through.</p>
        </section>

        <section class="panel" aria-labelledby="set-h">
          <h3 id="set-h">This browser</h3>
          <div class="stack small">
            <label class="check"><input type="checkbox" data-local="monitor" ${n.local.monitor ? 'checked' : ''}> Monitor: log this network's traffic automatically and remind me before broadcasts</label>
            <label class="check">Role <select data-local="role"><option value="center" ${n.local.role !== 'agent' ? 'selected' : ''}>Center (front of the pad)</option><option value="agent" ${n.local.role === 'agent' ? 'selected' : ''}>Agent (back of the pad)</option></select></label>
            <div><button type="button" class="danger quiet" data-act="delete">Remove from this browser</button></div>
          </div>
        </section>
      </div>
    </div>`;
  wireDetail(el, n);
  drawPadPage(n);
  fillSlots(n);
  tick();
}

function trafficRow(m) {
  const t = now();
  const status = m.slot > t ? `airs ${fmtUTC(m.slot, true)} UTC` : `aired ${fmtUTC(m.slot, true)} UTC`;
  return `<li data-msg="${esc(m.id)}">
    <div class="when">${m.direction === 'out' ? 'Sent' : 'In'}<small>${esc(m.source || '')}</small></div>
    <div class="what"><div class="sub"><span>${esc(status)}</span><span>call ${esc(m.callsign)}</span><span>${m.groups.length} groups</span><span>page ${m.page}${m.pages > 1 ? `–${m.page + m.pages - 1}` : ''}</span></div>
      <div class="plaintext small" data-plain>${m.plaintext ? esc(m.plaintext) : ''}</div></div>
    <div class="acts"><button type="button" data-m="slip">Slip</button>${m.plaintext ? '' : '<button type="button" data-m="decrypt">Decrypt</button>'}<button type="button" class="quiet" data-m="remove" aria-label="Remove this message">Remove</button></div>
  </li>`;
}

function fillSlots(n) {
  const sel = $('#slot-pick', root);
  if (!sel) return;
  const t = now();
  const free = slots(n.config, t + 2 * 60000, t + 3 * DAY, state.messages).filter((s) => s.start > t + 2 * 60000 && !s.tx.traffic).map((s) => s.start).slice(0, 8);
  sel.innerHTML = free.map((s) => `<option value="${s}">${fmtUTC(s, true)} UTC (${esc(fmtLocal(s, true))}), in ${fmtDuration(s - t)}</option>`).join('') || '<option value="">No free slot in the next 3 days</option>';
}

async function drawPadPage(n) {
  const box = $('#padpage', root);
  if (!box) return;
  const digits = await padPage(n.config.pad, secretBytes(n.config), padView);
  const used = n.local.usedPages.includes(padView);
  box.innerHTML = pageHtml(n, padView, digits, used);
}

function pageHtml(n, page, digits, used) {
  return `<div class="padsheet ${used ? 'used' : ''}">
    <header><span>${esc(n.config.name)}</span><span class="page-no">${String(page).padStart(5, '0')}</span></header>
    <div class="digits">${groupDigits(digits).map((g) => `<span>${g}</span>`).join('')}</div>
  </div>`;
}

function wireDetail(el, n) {
  const c = n.config;
  const info = $('#send-info', el);
  const form = $('#send', el);
  form.text.addEventListener('input', () => {
    const v = form.text.value;
    if (!v.trim()) { info.textContent = 'Letters, digits and spaces are sent; other characters become spaces.'; return; }
    const digits = padToGroups(textToDigits(v)).length;
    const pages = pagesForText(c, v);
    info.textContent = `Sends as "${normalizePlaintext(v)}": ${digits / 5 + 1} groups, ${pages} pad page${pages > 1 ? 's' : ''}.`;
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await sendMessage(n, form.text.value, Number(form.slot.value), form.callsign.value);
      form.reset();
    } catch (err) { toast(err.message, 'error', 7000); }
  });
  $('#decode', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('#decode-out', el);
    try {
      const groups = parseGroups(e.target.groups.value);
      const bad = groups.find((g) => g.length !== 5);
      if (bad) throw new Error(`"${bad}" is not a five-figure group.`);
      const r = await decryptForNet(c, groups);
      out.textContent = r.text || '(nothing readable: wrong pad page or a copying error)';
    } catch (err) { out.textContent = err.message; }
  });
  el.querySelector('#page-no').addEventListener('change', (e) => { padView = Number(e.target.value) || 1; drawPadPage(n); });
  el.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tune) { tuneTo(Number(b.dataset.tune)); return; }
    if (b.dataset.page) { padView = Math.min(c.pad.pages, Math.max(1, padView + Number(b.dataset.page))); el.querySelector('#page-no').value = padView; drawPadPage(n); return; }
    const act = b.dataset.act;
    if (act === 'share') openShare(n);
    if (act === 'edit') openEdit(n);
    if (act === 'hear') openPreview(n.config);
    if (act === 'slip') openSlipImport('');
    if (act === 'print') openPrint(n);
    if (act === 'poll') {
      b.disabled = true;
      try {
        const slips = await relayPoll(c, '12h');
        let added = 0;
        for (const s of slips) if (acceptSlip(s, 'relay') === 'added') added++;
        n.local.relayOk = new Date().toISOString(); n.local.relayError = '';
        save('networks');
        toast(added ? `${added} new message${added > 1 ? 's' : ''} from the relay.` : 'Relay checked: nothing new.');
      } catch (err) { n.local.relayError = err.message; save('networks'); toast(err.message, 'error'); }
      b.disabled = false;
    }
    if (act === 'delete') {
      if (!confirm(`Remove ${c.name} from this browser? Its key and pad are deleted here; other browsers keep their copies. Your log entries stay.`)) return;
      state.networks = state.networks.filter((x) => x.config.id !== c.id);
      state.messages = state.messages.filter((m) => m.netId !== c.id);
      save('networks', 'messages');
      location.hash = '#/pads';
      toast(`Removed ${c.name}.`);
    }
    const li = b.closest('[data-msg]');
    if (li && b.dataset.m) {
      const m = state.messages.find((x) => x.id === li.dataset.msg);
      if (!m) return;
      if (b.dataset.m === 'slip') showSlip(n, m);
      if (b.dataset.m === 'decrypt') {
        try {
          const r = await decryptForNet(c, m.groups);
          li.querySelector('[data-plain]').textContent = r.text;
        } catch (err) { toast(err.message, 'error'); }
      }
      if (b.dataset.m === 'remove') {
        if (!confirm('Remove this message? The pad pages stay marked as used.')) return;
        state.messages = state.messages.filter((x) => x.id !== m.id);
        save('messages');
      }
    }
  };
  el.querySelectorAll('[data-local]').forEach((input) => input.addEventListener('change', () => {
    const k = input.dataset.local;
    n.local[k] = input.type === 'checkbox' ? input.checked : input.value;
    save('networks');
  }));
}

async function sendMessage(n, text, slot, callsign) {
  const c = n.config;
  if (!text.trim()) throw new Error('Write a message first.');
  if (!slot) throw new Error('No broadcast slot is free. Add times to the schedule.');
  const pages = pagesForText(c, text);
  if (pages > 4) throw new Error('That message needs more than 4 pad pages. Shorten it or split it across broadcasts.');
  const page = nextFreePages(c, n.local.usedPages, n.local.role, pages);
  if (!page) throw new Error('The pad has no unused pages left. Create a new network to get a fresh pad.');
  const enc = await encryptForNet(c, page, text);
  const cs = String(callsign || c.callsign).replace(/\D/g, '') || c.callsign;
  const slip = makeSlip(c, { slot, groups: enc.groups, callsign: cs, pages });
  state.messages.push({
    id: slip.id, netId: c.id, slot, callsign: cs, groups: enc.groups, page, pages, direction: 'out', source: 'you',
    plaintext: normalizePlaintext(text), received: new Date().toISOString(),
  });
  for (let p = page; p < page + pages; p++) n.local.usedPages.push(p);
  save('messages', 'networks');
  const token = packSlip(slip);
  if (c.relay.enabled) {
    try {
      await relayPublish(c, token);
      toast(`Encrypted on page ${page} and sent to the relay. It airs at ${fmtUTC(slot)} UTC.`);
    } catch (err) {
      toast(`Encrypted, but the relay failed (${err.message}). Pass the slip by hand.`, 'error', 8000);
      showSlip(n, state.messages.at(-1));
    }
  } else {
    showSlip(n, state.messages.at(-1));
  }
}

function showSlip(n, m) {
  const slip = makeSlip(n.config, { slot: m.slot, groups: m.groups, callsign: m.callsign, pages: m.pages });
  const token = packSlip(slip);
  const link = `${appUrl()}#slip=${token}`;
  const text = slipText(n.config, slip, link);
  modal('Traffic slip', `
    <p>Give this to the other station holders. It contains only ciphertext, so it can go over any channel: chat, email, paper.</p>
    <div class="slip">${esc(text)}</div>
    <div class="form-actions">
      <button type="button" class="quiet" data-x="text">Copy slip text</button>
      <button type="button" data-x="link">Copy link</button>
    </div>`, { wide: true });
  const dlg = $('#modal');
  dlg.querySelector('[data-x="text"]').onclick = () => copyText(text, 'Slip copied.');
  dlg.querySelector('[data-x="link"]').onclick = () => copyText(link, 'Link copied.');
}

function openShare(n) {
  const c = n.config;
  modal(`Share ${c.name}`, `
    <form class="stack">
      <p class="note"><b>Anyone holding this key can read every message on this network.</b> Hand it over in person or on a channel you trust. If it has to cross one you don't, set a passphrase and tell it separately.</p>
      <label class="field"><span>Passphrase (optional)</span><input name="pass" type="password" autocomplete="new-password" placeholder="Leave empty for an unprotected key"><small>Protected with AES-256-GCM, key stretched with PBKDF2 (310,000 rounds).</small></label>
      <div class="form-actions" style="justify-content:flex-start"><button type="submit">Make the key</button></div>
      <div data-out></div>
    </form>`, {
    async onSubmit(fd, dlg) {
      const token = await packShare(c, String(fd.get('pass') || ''));
      const link = `${appUrl()}#join=${token}`;
      const out = dlg.querySelector('[data-out]');
      out.innerHTML = `
        <div class="slip">${esc(link)}</div>
        <p class="small muted">${link.length.toLocaleString()} characters. The key sits after the # in the link, so it is never sent to the web server. ${link.length > 4000 ? 'Long links can be cut off by chat apps; use the key file instead.' : ''}</p>
        <div class="form-actions">
          <button type="button" class="quiet" data-x="file">Download key file</button>
          <button type="button" class="quiet" data-x="token">Copy key text</button>
          <button type="button" data-x="link">Copy link</button>
        </div>`;
      out.querySelector('[data-x="link"]').onclick = () => copyText(link, 'Link copied.');
      out.querySelector('[data-x="token"]').onclick = () => copyText(token, 'Key copied.');
      out.querySelector('[data-x="file"]').onclick = () => download(`${c.name.replace(/[^\w-]+/g, '_')}.nsskey`, `${token}\n`, 'text/plain');
      return true;
    },
  });
}

function openEdit(n) {
  const c = n.config;
  modal(`Edit ${c.name}`, `
    <form class="stack">
      <p class="note">The key and pad stay the same. Changes to the schedule, frequencies or format only reach other browsers when you share the key again and they re-join.</p>
      <div class="grid-form">
        <label class="field"><span>Name</span><input name="name" required maxlength="60" value="${esc(c.name)}"></label>
        <label class="field"><span>Agent's callsign</span><input name="callsign" class="typed-input" required pattern="\\d{2,5}" value="${esc(c.callsign)}"></label>
        <label class="field"><span>Format</span><select name="profile">${profileOptions(c.profile)}</select></label>
        <label class="field"><span>Frequencies (kHz)</span><input name="freqs" value="${esc(c.freqs.join(', '))}"></label>
      </div>
      ${auditionHtml()}
      ${scheduleFields(c.schedule)}
      <div class="grid-form">
        <label class="field"><span>When there's no message</span><select name="filler"><option value="dummy" ${c.filler === 'dummy' ? 'selected' : ''}>Dummy traffic to other callsigns</option><option value="null" ${c.filler === 'null' ? 'selected' : ''}>Call-up and "no message"</option></select></label>
        <label class="field"><span>Relay server</span><input name="server" value="${esc(c.relay.server)}" placeholder="${esc(DEFAULT_RELAY)}"><small>Any ntfy-compatible server over HTTPS.</small></label>
      </div>
      <label class="check"><input type="checkbox" name="relay" ${c.relay.enabled ? 'checked' : ''}> Deliver traffic slips through the relay</label>
      <div class="form-actions"><button type="button" class="quiet" data-close>Cancel</button><button type="submit">Save changes</button></div>
    </form>`, {
    onSubmit(fd) {
      n.config = normalizeNetwork({
        ...c,
        name: String(fd.get('name')).trim(),
        callsign: String(fd.get('callsign')),
        profile: String(fd.get('profile')),
        freqs: readFreqs(fd.get('freqs')),
        schedule: readSchedule(fd),
        filler: String(fd.get('filler')),
        relay: { enabled: fd.get('relay') === 'on', server: String(fd.get('server') || DEFAULT_RELAY).trim() },
      });
      save('networks');
      toast('Saved. Share the key again so other browsers pick up the changes.');
    },
  });
  wireAudition($('#modal'), () => formDraft($('#modal form')));
}

function openPrint(n) {
  const c = n.config;
  modal('Print pad pages', `
    <form class="stack">
      <p class="small">Print a range of pages to carry the pad on paper, the way it was done for real. Up to 20 pages at a time.</p>
      <div class="row"><label class="field"><span>From page</span><input name="from" type="number" min="1" max="${c.pad.pages}" value="${padView}"></label>
      <label class="field"><span>To page</span><input name="to" type="number" min="1" max="${c.pad.pages}" value="${Math.min(c.pad.pages, padView + 5)}"></label></div>
      <div class="form-actions"><button type="button" class="quiet" data-close>Cancel</button><button type="submit">Print</button></div>
    </form>`, {
    async onSubmit(fd) {
      const from = Math.max(1, Number(fd.get('from')));
      const to = Math.min(c.pad.pages, Number(fd.get('to')), from + 19);
      if (to < from) throw new Error('The last page must come after the first.');
      const parts = [];
      for (let p = from; p <= to; p++) parts.push(pageHtml(n, p, await padPage(c.pad, secretBytes(c), p), n.local.usedPages.includes(p)));
      const box = document.createElement('div');
      box.className = 'print-only';
      box.innerHTML = parts.join('');
      const main = $('#view');
      const saved = [...main.children];
      saved.forEach((ch) => { ch.dataset.wasHidden = ch.hidden; ch.hidden = true; });
      main.appendChild(box);
      setTimeout(() => {
        window.print();
        box.remove();
        saved.forEach((ch) => { ch.hidden = ch.dataset.wasHidden === 'true'; });
      }, 50);
    },
  });
}

export { relayTopic, utcDate };
