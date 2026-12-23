// Settings: voices, sound, reminders, clock, data.

import { state, save, now, listener, exportAll, importAll, storageUsage, resetAll } from '../store.js';
import { app } from '../context.js';
import { LANGS } from '../core/formats.js';
import { voicesFor, pickVoice } from '../audio.js';
import { checkClock } from '../services.js';
import { testReceiver, DEFAULT_WEBSDR } from '../live.js';
import { parseReceiverUrl } from '../kiwi.js';
import { $, esc, download, readFile, toast } from '../ui.js';
import { utcDate } from '../core/util.js';

let root = null;

export function render(el) {
  root = el;
  const s = state.settings;
  const clock = state.meta.clock;
  el.innerHTML = `
    <div class="view-head"><div><h2>Settings</h2><p>Stored in this browser only.</p></div></div>
    <div class="cols">
      <div>
        <section class="panel">
          <h3>Voices</h3>
          <p class="small muted">English digits are cut from real recordings of E11 and E06. Other languages use your browser's built-in voices; ones it doesn't have are read in English. Installing more voices in your operating system adds them here.</p>
          <div class="stack" id="voices"></div>
          <label class="field" style="margin-top:12px"><span>Speaking rate</span><input type="range" min="0.6" max="1.3" step="0.05" data-num="speechRate" value="${s.speechRate}"></label>
        </section>
        <section class="panel">
          <h3>Sound</h3>
          <div class="stack small">
            <label class="check"><input type="checkbox" data-bool="fading" ${s.fading ? 'checked' : ''}> Fading: the signal drifts in and out like real shortwave</label>
            <label class="field"><span>Volume</span><input type="range" min="0" max="1" step="0.01" data-num="volume" value="${s.volume}"></label>
            <label class="field"><span>Static</span><input type="range" min="0" max="1" step="0.01" data-num="noise" value="${s.noise}"></label>
          </div>
        </section>
        <section class="panel">
          <h3>Reminders</h3>
          <div class="stack small">
            <label class="check"><input type="checkbox" id="notify" ${s.notify ? 'checked' : ''}> Notify me before watched stations and monitored networks go on air (while this page is open)</label>
            <label class="check">Minutes ahead <input type="number" min="1" max="60" data-num="notifyLeadMin" value="${s.notifyLeadMin}" style="width:5em"></label>
            <p class="muted" id="notify-state"></p>
          </div>
        </section>
      </div>
      <div>
        <section class="panel">
          <h3>Clock</h3>
          <p class="small">Broadcasts are timed from the clock, so two computers only hear the same thing at the same moment if their clocks agree. On load the app compares your clock with the web server's.</p>
          <p class="small" id="clock-state">${clock ? clockText(clock) : 'Not checked yet.'}</p>
          <div class="row"><button type="button" data-act="clock">Check now</button>
          <label class="check small"><input type="checkbox" data-bool="autoClock" ${s.autoClock !== false ? 'checked' : ''}> Correct for clock error automatically</label></div>
        </section>
        <section class="panel">
          <h3>Where you listen</h3>
          <p class="small">Propagation and the room's daylight depend on where you are. ${listener().guessed ? 'Right now it is guessed from your time zone.' : ''} Two decimals is plenty; it stays in this browser.</p>
          <div class="row">
            <label class="small">Latitude <input data-loc="lat" inputmode="decimal" size="7" value="${s.location?.lat ?? ''}" placeholder="${listener().lat}"></label>
            <label class="small">Longitude <input data-loc="lon" inputmode="decimal" size="7" value="${s.location?.lon ?? ''}" placeholder="${listener().lon}"></label>
            <button type="button" data-act="locate">Use my location</button>
          </div>
        </section>
        <section class="panel">
          <h3>Display and log</h3>
          <div class="stack small">
            <label class="check"><input type="checkbox" data-bool="showLocal" ${s.showLocal ? 'checked' : ''}> Show local time next to UTC</label>
            <label class="check"><input type="checkbox" data-bool="view3d" ${s.view3d !== false ? 'checked' : ''}> Show the 3D radio room (off: flat 2D view)</label>
            <label class="check"><input type="checkbox" data-bool="intro" ${s.intro !== false ? 'checked' : ''}> Play the walk-in intro when the page opens</label>
            <label class="field"><span>Operator name or handle</span><input data-text="operator" value="${esc(s.operator)}" maxlength="40"><small>Printed at the top of text log exports.</small></label>
            <label class="field"><span>Receiver and antenna</span><input data-text="receiverNote" value="${esc(s.receiverNote)}" maxlength="80" placeholder="e.g. WebSDR Twente, or a portable with 10 m wire"></label>
          </div>
        </section>
        <section class="panel">
          <h3>Real receivers</h3>
          <div class="stack small">
            <label class="field"><span>KiwiSDR address</span><input data-text="kiwiUrl" value="${esc(s.kiwiUrl || '')}" placeholder="https://sdr.example.org/" spellcheck="false" autocomplete="off">
              <small>Find one on <a href="http://rx.kiwisdr.com/" target="_blank" rel="noopener">rx.kiwisdr.com</a>. On this https page only receivers reachable over https can stream here (a few have an https address); the others open in their own tab, tuned to the dial. Some operators allow only their own page; you'll be told if so.</small></label>
            <div class="row"><button type="button" data-act="test-kiwi">Test it</button><span id="kiwi-state" class="muted" aria-live="polite"></span></div>
            <label class="check"><input type="checkbox" data-bool="kiwiMonitor" ${s.kiwiMonitor ? 'checked' : ''}> Record watched stations with this KiwiSDR when they're due, and log them (up to 3 minutes each, while this page is open)</label>
            <label class="field"><span>WebSDR address</span><input data-text="websdrUrl" value="${esc(s.websdrUrl || DEFAULT_WEBSDR)}" spellcheck="false" autocomplete="off">
              <small>Used by the WebSDR buttons. WebSDRs can't be streamed into other sites, so they open in their own window, which follows the dial on WebSDRs that support it (Twente does). Log what you hear there by hand.</small></label>
          </div>
        </section>
        <section class="panel">
          <h3>Your data</h3>
          <p class="small">Logbook, networks, pads, traffic and settings: ${(storageUsage() / 1024).toFixed(0)} KB in this browser's storage.</p>
          <p class="small note">A backup contains your pads. Keep it as safe as the station keys themselves.</p>
          <div class="row">
            <button type="button" data-act="backup">Download a backup</button>
            <button type="button" class="quiet" data-act="restore">Restore a backup</button>
            <button type="button" class="danger quiet" data-act="reset">Erase everything</button>
          </div>
        </section>
      </div>
    </div>`;
  drawVoices();
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.onvoiceschanged = () => root && drawVoices();
  drawNotify();

  el.querySelectorAll('[data-num]').forEach((i) => i.addEventListener('change', () => { s[i.dataset.num] = Number(i.value); save('settings'); app.radio.applyLevels(); }));
  el.querySelectorAll('[data-bool]').forEach((i) => i.addEventListener('change', () => { s[i.dataset.bool] = i.checked; if (i.dataset.bool === 'autoClock' && !i.checked) s.timeOffsetMs = 0; save('settings'); }));
  const setLoc = (lat, lon) => {
    s.location = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 } : null;
    save('settings');
  };
  el.querySelectorAll('[data-loc]').forEach((i) => i.addEventListener('change', () => {
    const v = (k) => parseFloat($(`[data-loc="${k}"]`, el).value.replace(',', '.'));
    setLoc(v('lat'), v('lon'));
  }));
  $('[data-act="locate"]', el).addEventListener('click', () => navigator.geolocation?.getCurrentPosition(
    (pos) => { setLoc(pos.coords.latitude, pos.coords.longitude); render(el); toast('Location set.'); },
    () => toast('The browser did not share a location. Type it in instead.', 'info'),
    { maximumAge: 3600e3, timeout: 15000 },
  ));
  el.querySelectorAll('[data-text]').forEach((i) => i.addEventListener('change', () => { s[i.dataset.text] = i.value.trim(); save('settings'); }));
  $('#notify', el).addEventListener('change', async (e) => {
    if (e.target.checked && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') { e.target.checked = false; toast('Notifications are blocked for this site. Allow them in your browser\'s site settings.', 'error'); }
    }
    s.notify = e.target.checked;
    save('settings');
    drawNotify();
  });
  el.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'test-kiwi') {
      const cfg = parseReceiverUrl($('[data-text="kiwiUrl"]', el).value);
      const out = $('#kiwi-state', el);
      if (!cfg) { out.textContent = 'Enter an address like https://sdr.example.org/ or host:8073.'; return; }
      out.textContent = `Connecting to ${cfg.host}…`;
      b.disabled = true;
      const r = await testReceiver(cfg);
      b.disabled = false;
      out.textContent = r.text;
      return;
    }
    if (act === 'clock') {
      const c = await checkClock();
      if (!c) { $('#clock-state', el).textContent = 'Could not reach the server to compare clocks.'; return; }
      state.meta.clock = c;
      save('meta');
      if (s.autoClock !== false) { s.timeOffsetMs = Math.abs(c.offset) > 1500 ? Math.round(c.offset) : 0; save('settings'); }
      $('#clock-state', el).textContent = clockText(c);
    }
    if (act === 'backup') download(`numbers-station-backup-${utcDate(now())}.json`, JSON.stringify(exportAll(), null, 1), 'application/json');
    if (act === 'restore') {
      const text = await readFile('.json,application/json');
      if (!text) return;
      try {
        if (!confirm('Replace everything in this browser with the backup?')) return;
        importAll(JSON.parse(text));
        toast('Backup restored.');
        render(el);
      } catch (err) { toast(err.message || 'That file could not be read.', 'error'); }
    }
    if (act === 'reset' && confirm('Erase the logbook, networks, pads and settings from this browser? This cannot be undone. Download a backup first if you might need them.')) resetAll();
    const test = e.target.closest('[data-test]');
    if (test) testVoice(test.dataset.test);
  };
}

export function unmount() { root = null; }

function clockText(c) {
  const off = c.offset / 1000;
  const when = new Date(c.checked).toLocaleTimeString();
  if (Math.abs(off) < 1.5) return `Your clock agrees with the server to within about a second (checked ${when}).`;
  return `Your clock is ${Math.abs(off).toFixed(1)} s ${off > 0 ? 'slow' : 'fast'} (checked ${when}).${state.settings.timeOffsetMs ? ' The app corrects for it.' : ''}`;
}

function drawNotify() {
  const el = root && $('#notify-state', root);
  if (!el) return;
  if (typeof Notification === 'undefined') el.textContent = 'This browser does not support notifications.';
  else if (Notification.permission === 'denied') el.textContent = 'Notifications are blocked for this site in your browser settings.';
  else el.textContent = state.watch.length ? `Watching ${state.watch.length} station${state.watch.length > 1 ? 's' : ''}.` : 'Watch stations from the Schedule or Stations pages to be reminded.';
}

function drawVoices() {
  const box = root && $('#voices', root);
  if (!box) return;
  box.innerHTML = Object.entries(LANGS).filter(([code]) => code !== 'en').map(([code, L]) => {
    const vs = voicesFor(code);
    const chosen = state.settings.voices[code] || '';
    const auto = pickVoice(code, 'female', {});
    return `<div class="row small">
      <label class="field" style="flex:1"><span>${esc(L.name)}</span>
        <select data-voice="${code}" ${vs.length ? '' : 'disabled'}>
          ${vs.length ? `<option value="">Automatic${auto ? ` (${esc(auto.name)})` : ''}</option>${vs.map((v) => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === chosen ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('')}` : '<option>No voice installed: read in English</option>'}
        </select></label>
      <button type="button" class="quiet" data-test="${code}" ${vs.length ? '' : 'disabled'} style="align-self:flex-end">Test</button>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-voice]').forEach((sel) => sel.addEventListener('change', () => {
    state.settings.voices[sel.dataset.voice] = sel.value;
    save('settings');
  }));
}

function testVoice(code) {
  if (typeof speechSynthesis === 'undefined') { toast('This browser has no speech synthesis.', 'error'); return; }
  const L = LANGS[code];
  const v = pickVoice(code, 'female', state.settings.voices);
  if (!v) return;
  const u = new SpeechSynthesisUtterance(`${L.attention}. ${[3, 7, 5].map((d) => L.digits[d]).join(' ')}`);
  u.lang = L.tts;
  u.voice = v;
  u.rate = state.settings.speechRate;
  u.volume = state.settings.volume;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
