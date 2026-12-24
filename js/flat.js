// The flat view: a picture of the radio, square on, wearing the same faces and knobs as the 3D one.

import { $ } from './ui.js';
import { drawPanel, faces, layout as L } from './panel.js';
import { PLACES, boxOf, turns } from './controls.js';

const M = 0.03; // margin round the panel in assets/flat.webp
const W = L.w + 2 * M, H = L.h + 2 * M;
const place = (el, [x0, y0, x1, y1]) => Object.assign(el.style, { left: `${((x0 + M) / W) * 100}%`, top: `${((L.h + M - y1) / H) * 100}%`, width: `${((x1 - x0) / W) * 100}%`, height: `${((y1 - y0) / H) * 100}%` });
const knobs = {};
let raf = 0, lever;

function build() {
  const box = $('#flat');
  box.innerHTML = '<img src="assets/flat.webp" alt="" class="set">';
  const add = (el, name, rect) => { el.classList.add(`face-${name}`); place(el, rect); box.append(el); return el; };
  add(faces.print, 'print', [0, 0, L.w, L.h]);
  for (const [face, k] of [['badge', 'badge'], ['strip', 'drum'], ['counter', 'counter'], ['meter', 'meter'], ['scope', 'scope']]) {
    const o = L[k]; add(faces[face], face, o.r ? [o.x - o.r, o.y - o.r, o.x + o.r, o.y + o.r] : [o.x0, o.y0, o.x1, o.y1]);
  }
  for (const k of ['tune', 'fine', 'volume', 'static', 'band', 'mode']) {
    const r = L[k].r * 1.2, img = Object.assign(new Image(), { src: `assets/flat_${k === 'tune' || k === 'fine' ? k : 'volume'}.webp`, alt: '' });
    knobs[k] = add(img, 'knob', [L[k].x - r, L[k].y - r, L[k].x + r, L[k].y + r]);
  }
  lever = add(document.createElement('span'), 'lever', [L.power.x - 0.004, L.power.y - 0.018, L.power.x + 0.004, L.power.y + 0.018]);
  add(document.createElement('span'), 'pilot', [L.pilot.x - 0.0055, L.pilot.y - 0.0055, L.pilot.x + 0.0055, L.pilot.y + 0.0055]);
}

function frame(t) {
  raf = requestAnimationFrame(frame);
  drawPanel(t, { flat: true });
  for (const k in knobs) knobs[k].style.rotate = `${turns[k].toFixed(3)}rad`;
  lever.classList.toggle('up', !!turns.power);
}

export function show() {
  if (!lever) build();
  for (const [sel, k] of Object.entries(PLACES)) place($(sel), boxOf(k));
  Object.assign($('#switch-on').style, { left: `${((L.power.x + M) / W) * 100}%`, top: `${((L.h + M - 0.016) / H) * 100}%` });
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(frame);
}
export function hide() { cancelAnimationFrame(raf); raf = 0; }
