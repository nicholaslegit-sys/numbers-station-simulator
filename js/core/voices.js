// Every sound a station makes is cut from a real off-air recording: the voices,
// the opening tunes, the Morse characters, the polytone digits and the
// teleprinter signal. They serve stations that have no recording of their own,
// and your networks. Each cut is [start, length] in seconds.
// ponytail: English voices only; the other languages couldn't be labelled digit
// by digit with certainty, and one wrong digit would spoil a message.

import { T } from './formats.js';

export const VOICES = {
  male: {
    station: 'E06', url: 'audio/stations/e06.mp3',
    cuts: {
      0: [78.4, 0.74], 1: [14.25, 0.7], 2: [18.46, 0.64], 3: [24.22, 0.71], 4: [23.35, 0.74],
      5: [56.8, 0.71], 6: [50.21, 0.6], 7: [15.89, 0.77], 8: [40.72, 0.53], 9: [47.67, 0.79],
    },
    words: { end: ['0', '0', '0'] }, // E06 has no keywords: it just closes with zeros
  },
  female: {
    station: 'E11', url: 'audio/stations/e11.mp3',
    cuts: {
      0: [24.4, 0.68], 1: [15.29, 0.59], 2: [35.17, 0.47], 3: [25.11, 0.63], 4: [4.05, 0.65],
      5: [17.95, 0.77], 6: [11.96, 0.62], 7: [21.89, 0.71], 8: [57.95, 0.49], 9: [58.62, 0.82],
      attention: [9.79, 0.94], out: [61.74, 0.71],
    },
    words: { attention: ['attention'], repeat: ['attention'], end: ['out'] }, // E11 opens its repeat with a second "Attention"
  },
};

/** Opening tunes, from the stations that made them famous. */
export const TUNES = {
  chime: { station: 'G03', url: 'audio/stations/g03.mp3', cuts: { tune: [0.7, 13.9] } },     // the East German gongs
  musicbox: { station: 'G02', url: 'audio/stations/g02.mp3', cuts: { tune: [19, 11.5] } },   // "Swedish Rhapsody"
  tones: { station: 'E03', url: 'audio/stations/e03.mp3', cuts: { tune: [0, 11.5] } },       // "The Lincolnshire Poacher"
  sweep: { station: 'XPA', url: 'audio/stations/xpa.mp3', cuts: { tune: [0, 5.9] }, plays: [0, 5.9] }, // XPA's two alternating tones
};

/** One operator's Morse, one transmitter's tones, one teleprinter's signal. */
export const KEYS = {
  morse: {
    station: 'M01', url: 'audio/stations/m01.mp3',
    cuts: {
      0: [76.744, 0.226], 1: [36.622, 1.144], 2: [9.502, 1.014], 3: [33.33, 0.88], 4: [45.046, 0.752], 5: [6.606, 0.62],
      6: [35.7, 0.752], 7: [14.636, 0.886], 8: [61.338, 1.016], 9: [43.73, 1.146], '=': [26.88, 0.882],
    },
  },
  tones: {
    station: 'XPA', url: 'audio/stations/xpa.mp3',
    cuts: {
      0: [73.175, 0.1], 1: [108.175, 0.095], 2: [105.975, 0.095], 3: [103.375, 0.095], 4: [88.275, 0.1], 5: [104.375, 0.095],
      6: [106.575, 0.095], 7: [125.57, 0.1], 8: [97.175, 0.1], 9: [154.97, 0.1], ' ': [110.275, 0.095], again: [106.375, 0.095],
    },
  },
  fsk: { station: 'F06', url: 'audio/stations/f06.mp3', cuts: { data: [0.1, 8.4] } }, // can't be read by ear, so any stretch will do
};

/** Polytone digits, with XPA's own "same again" tone for doubles and its separator at the end. */
export function toned(digits) {
  let last = '';
  const out = [...digits].map((d, i) => { const key = d === last ? 'again' : d; last = key === 'again' ? '' : d; return [key, (i * T.toneMs) / 1000]; });
  return [...out, [' ', (digits.length * T.toneMs) / 1000]];
}

/** A stretch of the teleprinter recording that carries on where the last event left off: [[key, at, from, length], ...]. */
export function printed(startMs, ms) {
  const loop = KEYS.fsk.cuts.data[1] - 0.05, out = [];
  for (let at = 0, from = (startMs / 1000) % loop; at < ms / 1000; from = 0) {
    const len = Math.min(loop - from, ms / 1000 - at);
    out.push(['data', at, from, len + 0.03]); // the overlap hides the join
    at += len;
  }
  return out;
}

/** The cuts that say digits ("375 02") or a keyword ("attention"): [[key, seconds from the start], ...]. Spacing as in formats.js. */
export function spoken(text, voice) {
  if (!/\d/.test(text)) return (voice.words[text] || []).map((k, i) => [k, i * 0.6]);
  const out = [];
  let t = 0;
  for (const ch of text) {
    if (/\d/.test(ch)) { out.push([ch, t]); t += 0.6; } else if (ch === ' ') t += 0.4;
  }
  return out;
}
