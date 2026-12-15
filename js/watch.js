// The pocket watch: set the simulator's time, run it faster, or turn the dial
// back to the 1980s. Your own networks keep real time, so they stay in step
// with everyone you share them with.

import { state, save, now, realNow, watch, setWatch } from './store.js';
import { app } from './context.js';
import { $, $$, toast } from './ui.js';
import { fmtDuration, pad2 } from './core/util.js';


export function initWatch() {
  const btn = $('#watch-btn');
  const panel = $('#watch-panel');
  const open = (on) => {
    panel.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) { render(); $('[data-rate]', panel)?.focus(); }
  };
  btn.addEventListener('click', () => open(panel.hidden));
  app.hooks.openWatch = () => open(true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { open(false); btn.focus(); } });
  document.addEventListener('pointerdown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target) && e.target.id !== 'scene') open(false); });

  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (app.live && (b.dataset.rate || b.dataset.jump)) { toast('A real KiwiSDR only hears what is on the air now. Switch it off to move the watch.', 'info', 6000); return; }
    if (b.dataset.rate) setWatch(now(), Number(b.dataset.rate));
    else if (b.dataset.jump) setWatch(now() + Number(b.dataset.jump) * 60000, watch?.rate || 1);
    else if (b.id === 'watch-real') setWatch(null);
    render();
  });
  $('#watch-set').addEventListener('change', (e) => {
    const t = new Date(e.target.value).getTime(); // datetime-local is local time
    if (Number.isFinite(t) && !app.live) setWatch(t, watch?.rate || 1);
    render();
  });
  $('#era').addEventListener('change', (e) => {
    state.settings.era = e.target.value;
    save('settings');
    toast(e.target.value === '1980s'
      ? 'The dial is back in the 1980s: Cold War stations and broadcasters only, on frequencies they used. Their schedules are illustrative.'
      : 'Back to today\'s stations.', 'info', 7000);
    render();
  });
}

/** Called every second by the app's clock. */
export function render() {
  const t = now();
  const off = t - realNow();
  const ahead = Math.abs(off) > 30000;
  const fast = watch && watch.rate !== 1;
  const era = state.settings.era === '1980s';
  const chip = $('#watch-state');
  chip.hidden = !(ahead || fast || era);
  chip.textContent = [era ? '1980s' : '', fast ? `${watch.rate}×` : '', ahead ? `${off > 0 ? '+' : '−'}${fmtDuration(Math.abs(off))}` : ''].filter(Boolean).join(' · ');
  document.body.classList.toggle('watch-moved', ahead || fast);

  const panel = $('#watch-panel');
  if (panel.hidden) return;
  const d = new Date(t);
  $('#watch-time').textContent = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  $('#watch-date').textContent = `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
  $('#watch-note').textContent = !ahead && !fast
    ? 'Keeping real time.'
    : `${fast ? `Running ${watch.rate}× fast. ` : ''}${ahead ? `${fmtDuration(Math.abs(off))} ${off > 0 ? 'ahead of' : 'behind'} real time. ` : ''}Your own networks still air on real time.`;
  $$('[data-rate]', panel).forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.rate) === (watch?.rate || 1))));
  $('#era').value = state.settings.era || 'now';
  const set = $('#watch-set');
  if (document.activeElement !== set) set.value = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
