// Text as pen strokes, from the same glyphs as the Lauscher font. The man's hand follows these
// when he writes on the pad.

import GLYPHS from './glyphs.js';

const GAP = 1.7; // between letters, in glyph units (a capital is 7 high)

function points(stroke) {
  const out = [];
  for (const part of stroke.split(' ')) {
    if (part[0] !== '(') { out.push(part.split(',').map(Number)); continue; }
    const [cx, cy, rx, ry, a, b] = part.slice(1, -1).split(',').map(Number);
    const n = Math.max(3, Math.ceil(Math.abs(b - a) / 24));
    for (let i = 0; i <= n; i++) { const t = ((a + ((b - a) * i) / n) * Math.PI) / 180; out.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); }
  }
  return out;
}

/**
 * Lay out a line of text. (x, y) is where its baseline starts, with y growing downwards, and
 * cap is the height of a capital. Returns { strokes: [[[x, y], …], …], width }.
 */
export function lettering(text, x, y, cap, { slant = 0.12, wobble = 0 } = {}) {
  const k = cap / 7, strokes = [];
  let at = 0, seed = text.length * 7 + 3;
  const jig = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * wobble; };
  for (const ch of String(text)) {
    const g = GLYPHS[ch] || (ch === ' ' ? null : GLYPHS['?']);
    if (!g) { at += 4; continue; }
    const dx = jig(), dy = jig();
    for (const s of g.slice(1)) strokes.push(points(s).map(([px, py]) => [x + (at + px + dx + (py + dy) * slant) * k, y - (py + dy) * k]));
    at += g[0] + GAP;
  }
  return { strokes, width: Math.max(0, at - GAP) * k };
}
