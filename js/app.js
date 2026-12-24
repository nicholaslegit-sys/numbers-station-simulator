import { state, subscribe, now, save } from './store.js';
import { loadCatalog, prefs } from './catalog.js';
import { app } from './context.js';
import { Radio, Player } from './audio.js';
import { update as updateReceiver, tune, tunedTx, setPower, setMode as setRxMode } from './receiver.js';
import { initControls, readMeter } from './controls.js';
import * as flat from './flat.js';
import { startLive, stopLive, syncLive, kiwiMonitor, openWebSdr, toggleRecord } from './live.js';
import {
  playerHooks, trackListening, monitorNetworks, checkReminders, pollRelays, autoLogWatched, checkClock,
} from './services.js';
import { $, $$, toast } from './ui.js';
import { initWatch, render as renderWatch } from './watch.js';
import { pad2 } from './core/util.js';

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
  app.hooks.openLog = (prefill) => logbook.openLogForm(prefill);
  app.hooks.render = () => render();

  subscribe((type, detail) => {
    if (type === 'error') { toast(detail.message, 'error', 8000); return; }
    if (detail?.includes('settings')) {
      app.radio.settings = state.settings;
      prefs.websdr = state.settings.websdrUrl || prefs.websdr;
      if (wants3d() !== document.body.classList.contains('mode-3d')) setView(wants3d());
    }
    current?.onChange?.(detail);
  });

  try {
    await loadCatalog();
  } catch (err) {
    toast('Could not load the station database. Check your connection and reload.', 'error', 10000);
  }

  initControls();
  initWatch();
  window.addEventListener('hashchange', route);
  route();
  $('#view-toggle').addEventListener('click', () => { state.settings.view3d = !wants3d(); save('settings'); setView(state.settings.view3d); });
  $('#room-toggle').addEventListener('click', () => sitBack(!document.body.classList.contains('sit-back')));
  $('#skip-intro').addEventListener('click', () => scene3d?.finishIntro());
  $('#live-btn').addEventListener('click', () => (app.live ? stopLive() : startLive()));
  $('#websdr-btn').addEventListener('click', openWebSdr);
  $('#doc-close').addEventListener('click', putDown);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || $('#modal').open || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (document.body.classList.contains('intro')) scene3d?.finishIntro();
    else if (document.body.classList.contains('doc-open') && wide.matches) putDown();
  });
  popover($('#aerial-btn'), $('#aerial-panel'));
  app.hooks.openAerial = () => $('#aerial-btn').click();
  app.hooks.goto = (hash) => { location.hash = hash; };
  wide.addEventListener('change', () => route());
  setView(wants3d());

  setInterval(() => {
    updateReceiver();
    readMeter();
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
  const h = location.hash || '#/';
  if (h.startsWith('#join=') || h.startsWith('#slip=')) {
    const kind = h.startsWith('#join=') ? 'join' : 'slip';
    const token = decodeURIComponent(h.slice(6));
    history.replaceState(null, '', `${location.pathname}#/pads`);
    route();
    if (kind === 'join') pads.openJoin(token);
    else pads.openSlipImport(token);
    return;
  }
  const [, name = '', param = ''] = /^#\/([a-z]*)\/?(.*)$/.exec(h) || [];
  // with room to spare the desk can be clear; on a small screen or the flat view the pad is always out
  const viewName = routes[name] ? name : desk() ? '' : 'listen';
  current?.unmount?.();
  current = routes[viewName] || null;
  currentName = viewName;
  document.body.classList.toggle('doc-open', !!current);
  document.body.dataset.doc = viewName;
  $$('nav.tapes a').forEach((a) => a.setAttribute('aria-current', a.dataset.view === viewName ? 'page' : 'false'));
  if (current) { sitBack(false); render(decodeURIComponent(param)); $('#doc').scrollTop = 0; } else { $('#view').dataset.view = ''; $('#view').innerHTML = ''; }
  scene3d?.opened(viewName);
}

const wide = matchMedia('(min-width: 900px) and (min-height: 480px)');
const desk = () => wide.matches && document.body.classList.contains('mode-3d');
function putDown() { location.hash = '#/'; }

/** A button that opens a small card beside it. */
function popover(btn, panel) {
  const open = (on) => { panel.hidden = !on; btn.setAttribute('aria-expanded', String(on)); if (on) panel.querySelector('button')?.focus(); };
  btn.addEventListener('click', () => open(panel.hidden));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { e.preventDefault(); open(false); btn.focus(); } }, true);
  document.addEventListener('pointerdown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) open(false); });
}

function render(param) {
  const root = $('#view');
  root.dataset.view = currentName;
  if (param !== undefined) currentParam = param;
  current?.render(root, currentParam);
}

// ---------- 3D room / 2D view ----------

const webgl = (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
const wants3d = () => state.settings.view3d !== false && webgl;

/** Lean back from the desk and see the room, or come back to the radio. */
function sitBack(on) {
  if (on && document.body.classList.contains('doc-open') && desk()) putDown();
  document.body.classList.toggle('sit-back', on);
  $('#room-toggle').textContent = on ? 'Back to the radio' : 'Sit back';
  $('#room-toggle').setAttribute('aria-pressed', String(on));
  scene3d?.sitBack(on);
}

async function setView(on) {
  const btn = $('#view-toggle');
  btn.hidden = !webgl;
  btn.textContent = on ? 'Flat view' : '3D room';
  btn.setAttribute('aria-pressed', String(!on));
  document.body.classList.toggle('mode-3d', on);
  document.body.classList.toggle('mode-flat', !on);
  $('#room-toggle').hidden = !on;
  route();
  if (!on) { scene3d?.hide(); flat.show(); return; }
  flat.hide();
  const intro = !introPlayed && state.settings.intro !== false && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  introPlayed = true;
  document.body.classList.add('loading-room');
  if (intro) { document.body.classList.add('intro'); $('#intro-ui').hidden = false; }
  try {
    scene3d ??= await import('./scene3d.js');
    await scene3d.load();
    if (document.body.classList.contains('mode-3d')) scene3d.show({ intro, doc: currentName });
  } catch (err) {
    console.error(err);
    document.body.classList.remove('intro');
    $('#intro-ui').hidden = true;
    state.settings.view3d = false; // for this visit only: it isn't saved
    setView(false);
    btn.hidden = false;
    toast('The 3D room could not load (it needs WebGL and a connection to cdn.jsdelivr.net). Showing the flat radio.', 'error', 8000);
  }
  document.body.classList.remove('loading-room');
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
