import { state, subscribe, now, save } from './store.js';
import { loadCatalog, prefs } from './catalog.js';
import { app } from './context.js';
import { Radio, Player } from './audio.js';
import { initReceiver, update as updateReceiver, tune, tunedTx, setPower, setMode as setRxMode } from './receiver.js';
import { startLive, stopLive, syncLive, kiwiMonitor, openWebSdr, toggleRecord } from './live.js';
import {
  playerHooks, trackListening, monitorNetworks, checkReminders, pollRelays, autoLogWatched, checkClock,
} from './services.js';
import { $, $$, toast } from './ui.js';
import { initWatch, render as renderWatch } from './watch.js';
import { pad2 } from './core/util.js';
import { LANGS } from './core/formats.js';

import * as listen from './views/listen.js';
import * as schedule from './views/schedule.js';
import * as logbook from './views/logbook.js';
import * as stations from './views/stations.js';
import * as pads from './views/pads.js';
import * as settings from './views/settings.js';

const routes = { listen, schedule, log: logbook, stations, pads, settings };
let current = null;
let currentName = '';
let currentParam = '';
let scene3d = null;
let introPlayed = false;

async function main() {
  app.radio = new Radio(state.settings);
  app.player = new Player(app.radio, playerHooks);
  app.radio.onVoiceFallback = (lang) => {
    if (app.warnedLang === lang) return;
    app.warnedLang = lang;
    toast(`No ${LANGS[lang]?.name || lang} voice is installed in this browser, so digits are read in English. Settings lists the voices you have.`, 'info', 7000);
  };
  const streamFails = new Set();
  app.radio.onStreamError = (b) => {
    if (streamFails.has(b.id)) return;
    streamFails.add(b.id);
    toast(`${b.name}'s stream isn't playing right now, so you only hear static there.`, 'info', 6000);
  };
  app.hooks.tune = tune;
  app.hooks.setPower = setPower;
  app.hooks.setMode = setRxMode;
  app.hooks.stopLive = () => stopLive();
  app.hooks.syncLive = syncLive;
  app.hooks.toggleRecord = toggleRecord;
  prefs.websdr = state.settings.websdrUrl || prefs.websdr;
  app.hooks.openLog = (prefill) => { setRoomOnly(false); logbook.openLogForm(prefill); };
  app.hooks.render = () => render();

  subscribe((type, detail) => {
    if (type === 'error') { toast(detail.message, 'error', 8000); return; }
    if (detail?.includes('settings')) {
      app.radio.settings = state.settings;
      prefs.websdr = state.settings.websdrUrl || prefs.websdr;
      if (wants3d() !== document.body.classList.contains('mode-3d')) setMode(wants3d());
    }
    current?.onChange?.(detail);
  });

  try {
    await loadCatalog();
  } catch (err) {
    toast('Could not load the station database. Check your connection and reload.', 'error', 10000);
  }

  initReceiver();
  initWatch();
  window.addEventListener('hashchange', route);
  route();
  $('#view-toggle').addEventListener('click', () => { state.settings.view3d = !wants3d(); save('settings'); setMode(state.settings.view3d); });
  $('#skip-intro').addEventListener('click', () => scene3d?.finishIntro());
  $('#live-btn').addEventListener('click', () => (app.live ? stopLive() : startLive()));
  $('#websdr-btn').addEventListener('click', openWebSdr);
  $('#room-toggle').addEventListener('click', () => setRoomOnly(!state.settings.roomOnly));
  $('#rx-more').addEventListener('click', () => { state.settings.rxOpen = !state.settings.rxOpen; save('settings'); drawPanels(); });
  // anything that leads to the papers brings them back
  document.addEventListener('click', (e) => { if (e.target.closest('a[href^="#/"]')) setRoomOnly(false); });
  app.hooks.goto = (hash) => { location.hash = hash; setRoomOnly(false); };
  drawPanels();
  setMode(wants3d());

  setInterval(() => {
    updateReceiver();
    trackListening(tunedTx()?.strength || 0);
  }, 250);
  setInterval(() => { clock(); current?.tick?.(); }, 1000);
  clock();

  const slow = () => { monitorNetworks(); autoLogWatched(); checkReminders(); kiwiMonitor(); };
  setTimeout(slow, 1500);
  setInterval(slow, 30_000);
  setTimeout(pollRelays, 2500);
  setInterval(pollRelays, 60_000);

  if (state.settings.autoClock !== false) {
    const c = await checkClock();
    if (c) {
      state.meta.clock = c;
      if (Math.abs(c.offset) > 1500) {
        state.settings.timeOffsetMs = Math.round(c.offset);
        save('settings');
        toast(`Your computer clock is ${Math.abs(c.offset / 1000).toFixed(0)} s ${c.offset > 0 ? 'slow' : 'fast'}. Times are corrected so broadcasts line up with other browsers.`, 'info', 8000);
      } else if (state.settings.timeOffsetMs) {
        state.settings.timeOffsetMs = 0;
        save('settings');
      }
      save('meta');
    }
  }
}

function route() {
  const h = location.hash || '#/listen';
  if (h.startsWith('#join=') || h.startsWith('#slip=')) {
    const kind = h.startsWith('#join=') ? 'join' : 'slip';
    const token = decodeURIComponent(h.slice(6));
    history.replaceState(null, '', `${location.pathname}#/pads`);
    route();
    if (kind === 'join') pads.openJoin(token);
    else pads.openSlipImport(token);
    return;
  }
  const [, name = 'listen', param = ''] = /^#\/([a-z]+)\/?(.*)$/.exec(h) || [];
  const view = routes[name] || listen;
  const viewName = routes[name] ? name : 'listen';
  current?.unmount?.();
  current = view;
  currentName = viewName;
  $$('nav.functions a').forEach((a) => a.setAttribute('aria-current', a.dataset.view === viewName ? 'page' : 'false'));
  render(decodeURIComponent(param));
}

function render(param) {
  const root = $('#view');
  root.dataset.view = currentName;
  if (param !== undefined) currentParam = param;
  current.render(root, currentParam);
}

// ---------- 3D room / 2D view ----------

const webgl = (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
const wants3d = () => state.settings.view3d !== false && webgl;

function setRoomOnly(on) {
  if (!!state.settings.roomOnly === on) return;
  state.settings.roomOnly = on;
  save('settings');
  drawPanels();
}

/** What's out in the 3D room: the papers, and how much of the receiver panel. */
function drawPanels() {
  const { roomOnly, rxOpen } = state.settings;
  document.body.classList.toggle('room-only', !!roomOnly);
  $('#room-toggle').textContent = roomOnly ? 'Show papers' : 'Full room';
  $('#room-toggle').setAttribute('aria-pressed', String(!!roomOnly));
  $('.receiver').classList.toggle('open', !!rxOpen);
  $('#rx-more').textContent = rxOpen ? 'Fewer controls' : 'More controls';
  $('#rx-more').setAttribute('aria-expanded', String(!!rxOpen));
}

async function setMode(on) {
  const btn = $('#view-toggle');
  btn.hidden = !webgl;
  btn.textContent = on ? '2D view' : '3D view';
  btn.setAttribute('aria-pressed', String(!on));
  document.body.classList.toggle('mode-3d', on);
  if (!on) { scene3d?.hide(); return; }
  const intro = !introPlayed && state.settings.intro !== false && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  introPlayed = true;
  if (intro) { document.body.classList.add('intro'); $('#intro-ui').hidden = false; }
  try {
    scene3d ??= await import('./scene3d.js');
    if (document.body.classList.contains('mode-3d')) scene3d.show({ intro });
  } catch (err) {
    console.error(err);
    document.body.classList.remove('intro');
    $('#intro-ui').hidden = true;
    document.body.classList.remove('mode-3d');
    btn.textContent = '3D view';
    toast('The 3D room could not load (it needs WebGL and a connection to cdn.jsdelivr.net). Showing the 2D view.', 'error', 8000);
  }
}

function clock() {
  const t = new Date(now());
  $('#clock-utc').textContent = `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}:${pad2(t.getUTCSeconds())}`;
  const local = $('#clock-local');
  local.textContent = t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  $('#clock-local-wrap').hidden = !state.settings.showLocal;
  renderWatch();
}

main();
