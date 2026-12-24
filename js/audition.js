// Hear a network before you share it. The preview is a slot built by the same code that airs the
// real ones, sent through the same receiver, with made-up groups instead of your pad.

import { state, now, watch, setWatch } from './store.js';
import { app, tuneTo } from './context.js';
import { rehearsal } from './core/network.js';
import { PROFILES } from './core/formats.js';
import { fmtKhz } from './ui.js';
import { fmtDuration } from './core/util.js';

const WARM_UP = 2500; // ms before the valves pass enough sound to follow

/** Put a made-up transmission on the air now and tune the set to it. */
export async function playOnAir(tx) {
  if (app.live) app.hooks.stopLive();
  if (watch && watch.rate !== 1) setWatch(now(), 1); // sound can't be hurried
  if (!app.radio.on) await app.hooks.setPower(true);
  tx.start = now() + 300 + WARM_UP * (1 - app.radio.warmth());
  tx.end = tx.start + tx.content.script.duration;
  tx.key = `demo:${tx.stationId || tx.net.name}:${tx.start}`;
  app.demo = tx;
  app.hooks.setMode(tx.mode);
  tuneTo(tx.freq);
}

export const auditionHtml = () => `
  <section class="audition" aria-label="Preview">
    <div class="row">
      <button type="button" data-hear aria-pressed="false">Preview the sound</button>
      <select data-what aria-label="What to preview"><option value="message">With a message for your agent</option><option value="quiet">A slot with no message</option></select>
    </div>
    <p class="typed" data-now aria-live="off"></p>
    <p class="small muted">Plays through the set, with made-up groups. The voices, Morse and tones are real recordings, so everyone who tunes in hears this.</p>
  </section>`;

/** Wire the preview box in a dialog. draft() returns { name, callsign, profile, freqs, filler } or throws. */
export function wireAudition(dlg, draft) {
  const q = (s) => dlg.querySelector(s), hear = q('[data-hear]'), line = q('[data-now]');
  let mine = null, before = null, timer = 0;
  const stop = () => {
    clearInterval(timer); timer = 0;
    hear.textContent = 'Preview the sound'; hear.setAttribute('aria-pressed', 'false'); line.textContent = '';
    if (!mine) return;
    if (app.demo === mine) app.demo = null;
    mine = null;
    app.hooks.setMode(before.mode); tuneTo(before.freq); // the set goes back to how it was
    if (!before.on) app.hooks.setPower(false);
    before = null;
  };
  const play = async () => {
    let d;
    try { d = draft(); if (!/^\d{2,5}$/.test(d.callsign)) throw new Error('The callsign is two to five digits.'); } catch (err) { stop(); line.textContent = err.message; return; }
    const profile = PROFILES[d.profile], slot = rehearsal(d, q('[data-what]').value === 'message');
    before ??= { mode: state.settings.rxMode || 'AM', freq: state.settings.tune, on: app.radio.on };
    mine = {
      kind: 'demo', net: { name: d.name || 'Your station' }, freq: d.freqs[0], freqs: [d.freqs[0]], mode: profile.mode === 'morse' ? 'CW' : 'AM', profile,
      content: { ...slot, voice: profile.voice || 'female', traffic: false },
    };
    const tx = mine;
    await playOnAir(tx);
    if (mine !== tx) return;
    hear.textContent = 'Stop the preview'; hear.setAttribute('aria-pressed', 'true');
    clearInterval(timer);
    timer = setInterval(() => {
      const left = tx.end - now(), ev = tx.content.script.events.findLast((e) => tx.start + e.t <= now());
      if (left <= 0 || app.demo !== tx) { stop(); return; }
      line.textContent = `${fmtKhz(tx.freq)} kHz, ${fmtDuration(left)} left: ${ev?.kind === 'interval' ? 'opening tune' : ev?.copy || ev?.text || ''}`;
    }, 200);
  };
  hear.addEventListener('click', () => (mine ? stop() : play()));
  dlg.querySelector('form')?.addEventListener('change', (e) => { if (mine && /profile|callsign|freqs|name|filler/.test(e.target.name)) play(); });
  q('[data-what]').addEventListener('change', () => { if (mine) play(); });
  dlg.addEventListener('close', stop, { once: true });
}
