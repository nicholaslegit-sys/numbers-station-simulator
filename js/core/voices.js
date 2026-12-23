// Real voices for stations that have no recording of their own, and for your
// networks: words cut out of the recordings the site already plays, so they go
// through the receiver like any other signal. Each cut is [start, length] in s.
// ponytail: English only; the other recordings couldn't be labelled digit by
// digit with certainty, and one wrong digit would spoil a message.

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
};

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
