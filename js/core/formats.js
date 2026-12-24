// Transmission formats: turn "callsign + groups" into a timed script of events.
// Every duration here is fixed arithmetic (whatever the recordings sound like),
// so two browsers with the same inputs agree on what is on air at any instant.

import { rngFor, randDigits, randInt, pick } from './util.js';

export const LANGS = {
  en: { name: 'English', attention: 'Attention', message: 'Message', repeat: 'Repeat', end: 'End', nothing: 'No message' },
  de: { name: 'German', attention: 'Achtung', message: 'Nachricht', repeat: 'Wiederholung', end: 'Ende', nothing: 'Keine Nachricht' },
  ru: { name: 'Russian', attention: 'Внимание', message: 'Сообщение', repeat: 'Повторяю', end: 'Конец', nothing: 'Сообщений нет' },
  es: { name: 'Spanish', attention: '¡Atención!', message: 'Mensaje', repeat: 'Repito', end: 'Final', nothing: 'Sin mensaje' },
  cs: { name: 'Czech', attention: 'Pozor', message: 'Zpráva', repeat: 'Opakuji', end: 'Konec', nothing: 'Bez zprávy' },
  pl: { name: 'Polish', attention: 'Uwaga', message: 'Wiadomość', repeat: 'Powtarzam', end: 'Koniec', nothing: 'Brak wiadomości' },
  zh: { name: 'Mandarin', attention: '注意', message: '电文', repeat: '重复', end: '完毕', nothing: '无电文' },
  ko: { name: 'Korean', attention: '주의', message: '통보', repeat: '반복', end: '끝', nothing: '통보 없음' },
  bg: { name: 'Bulgarian', attention: 'Внимание', message: 'Съобщение', repeat: 'Повтарям', end: 'Край', nothing: 'Няма съобщение' },
  ro: { name: 'Romanian', attention: 'Atenție', message: 'Mesaj', repeat: 'Repet', end: 'Sfârșit', nothing: 'Niciun mesaj' },
  vi: { name: 'Vietnamese', attention: 'Chú ý', message: 'Tin nhắn', repeat: 'Nhắc lại', end: 'Hết', nothing: 'Không có tin' },
  fa: { name: 'Persian', attention: 'توجه', message: 'پیام', repeat: 'تکرار', end: 'پایان', nothing: 'پیامی نیست' },
  fr: { name: 'French', attention: 'Attention', message: 'Message', repeat: 'Je répète', end: 'Fin', nothing: 'Pas de message' },
};

export function langOf(code) {
  const base = String(code || 'en').toLowerCase().split('-')[0];
  return LANGS[base] ? base : 'en';
}

// Formats you can give your own station. "like" names the real station whose
// format inspired it; the simulation is an approximation, not a recording.
export const PROFILES = {
  'voice-en-f': { label: 'English Lady', like: 'in E11\'s recorded voice', mode: 'voice', lang: 'en', voice: 'female', interval: 'chime', callupRepeats: 5, groupRepeat: false, messageRepeat: true },
  'voice-en-m': { label: 'English Man', like: 'in E06\'s recorded voice', mode: 'voice', lang: 'en', voice: 'male', interval: 'none', callupRepeats: 6, groupRepeat: false, messageRepeat: true },
  'voice-en-poacher': { label: 'Poacher Lady', like: 'E11\'s voice after "The Lincolnshire Poacher"', mode: 'voice', lang: 'en', voice: 'female', interval: 'tones', callupRepeats: 5, groupRepeat: true, messageRepeat: false },
  'voice-en-musicbox': { label: 'Music Box Lady', like: 'E11\'s voice after "Swedish Rhapsody"', mode: 'voice', lang: 'en', voice: 'female', interval: 'musicbox', callupRepeats: 4, groupRepeat: true, messageRepeat: false },
  'morse': { label: 'Morse (CW)', like: 'in M01\'s own keying', mode: 'morse', lang: 'en', interval: 'none', callupRepeats: 4, wpm: 17 },
  'polytone': { label: 'Polytone', like: 'in XPA\'s own tones', mode: 'polytone', lang: 'en', interval: 'sweep', callupRepeats: 3 },
  'fsk': { label: 'Teleprinter (FSK)', like: 'in F06\'s own signal', mode: 'fsk', lang: 'en', interval: 'none', callupRepeats: 6 },
};

// Formats that once used synthetic voices: networks made with them carry on in a real one.
for (const [old, to] of Object.entries({ 'voice-ru-m': 'voice-en-m', 'voice-de-m': 'voice-en-m', 'voice-es-f': 'voice-en-f', 'voice-cs-f': 'voice-en-musicbox', 'voice-zh-f': 'voice-en-musicbox' })) {
  Object.defineProperty(PROFILES, old, { value: PROFILES[to], enumerable: false }); // works everywhere, but isn't on offer
}

// ---- timing (milliseconds) ----
export const T = {
  digit: 600,       // per spoken digit word
  groupGap: 1100,   // silence after each spoken group
  wordGap: 900,     // after a stand-alone word ("Attention")
  lineGap: 1400,    // after each callup line
  interval: 14000,  // interval signal length
  toneMs: 100,      // polytone symbol, as on XPA
  fskChar: 165,     // one RTTY character: 7.5 bits at 45.45 baud
};

// Zero goes out as one dash, the way operators cut it short (M01 does).
const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
  N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
  '=': '-...-', '/': '-..-.', '?': '..--..', '+': '.-.-.',
};

/** Morse timing as a list of [on, durationUnits] pairs. */
export function morseElements(text) {
  const out = [];
  const words = String(text).toUpperCase().trim().split(/\s+/);
  words.forEach((word, wi) => {
    [...word].forEach((ch, ci) => {
      const code = MORSE[ch];
      if (!code) return;
      [...code].forEach((sym, si) => {
        out.push([1, sym === '.' ? 1 : 3]);
        if (si < code.length - 1) out.push([0, 1]);
      });
      if (ci < word.length - 1) out.push([0, 3]);
    });
    if (wi < words.length - 1) out.push([0, 7]);
  });
  out.push([0, 7]);
  return out;
}

export const morseUnitMs = (wpm) => 1200 / wpm;
export function morseDurationMs(text, wpm) {
  return morseElements(text).reduce((s, [, u]) => s + u, 0) * morseUnitMs(wpm);
}

/** When each character of a Morse text starts: [[character, seconds], ...]. */
export function morseChars(text, wpm) {
  const out = [];
  let t = 0;
  for (const word of String(text).trim().split(/\s+/)) {
    for (const ch of word) { out.push([ch, t / 1000]); t += morseDurationMs(ch, wpm) - 4 * morseUnitMs(wpm); } // 3 units between characters
    t += 4 * morseUnitMs(wpm); // 7 between words
  }
  return out;
}

/**
 * Build the event script for one transmission.
 * @param {object} p
 *  profile   - a PROFILES entry (or a station-derived profile)
 *  callsign  - recipient id, e.g. "375"
 *  groups    - array of 5-figure groups, or null/[] for "no message"
 *  seed      - string used for any randomness (keeps browsers in agreement)
 */
export function buildScript({ profile, callsign, groups, seed = '' }) {
  const events = [];
  let t = 0;
  const lang = langOf(profile.lang);
  const L = LANGS[lang];
  const push = (ev) => { events.push({ t, ...ev }); t += ev.d; };
  const word = (w, section) => push({ kind: 'say', text: w, lang, d: T.digit * 2 + T.wordGap, section });

  if (profile.mode === 'buzzer' || profile.mode === 'pip' || profile.mode === 'wheel') {
    return buildMarker({ profile, seed });
  }

  const hasMsg = Array.isArray(groups) && groups.length > 0;
  const gc = hasMsg ? String(groups.length).padStart(2, '0') : '000';

  if (profile.interval && profile.interval !== 'none') {
    push({ kind: 'interval', style: profile.interval, d: T.interval, text: 'Interval signal', section: 'interval' });
  }

  // ---- call-up ----
  const callLine = `${callsign} ${callsign} ${callsign} ${gc}`;
  for (let i = 0; i < (profile.callupRepeats ?? 5); i++) {
    if (profile.mode === 'morse') {
      const txt = `${callsign} ${callsign} ${callsign} ${gc} =`;
      push({ kind: 'morse', text: txt, wpm: profile.wpm ?? 17, d: morseDurationMs(txt, profile.wpm ?? 17), copy: callLine, section: 'callup' });
    } else if (profile.mode === 'polytone') {
      const digits = callLine.replace(/\D/g, '');
      push({ kind: 'tones', digits, d: (digits.length + 1) * T.toneMs + T.lineGap, copy: callLine, text: callLine, section: 'callup' });
    } else if (profile.mode === 'fsk') {
      const digits = callLine.replace(/\D/g, '');
      push({ kind: 'fsk', digits, d: digits.length * T.fskChar + T.lineGap, copy: callLine, text: callLine, section: 'callup' });
    } else {
      if (profile.preambleEachCallup) word(L.attention, 'callup');
      const n = callLine.replace(/\D/g, '').length;
      push({
        kind: 'say', text: callLine, lang, section: 'callup', copy: callLine,
        d: n * T.digit + 3 * 400 + T.lineGap,
      });
    }
  }

  if (!hasMsg) {
    if (profile.mode === 'voice') word(L.end, 'end');
    else if (profile.mode === 'morse') {
      const txt = '000 000';
      push({ kind: 'morse', text: txt, wpm: profile.wpm ?? 17, d: morseDurationMs(txt, profile.wpm ?? 17), copy: '000', section: 'end' });
    }
    return finish(events, t);
  }

  // ---- message ----
  const readGroups = (section) => {
    for (const g of groups) {
      const reps = profile.groupRepeat ? 2 : 1;
      for (let r = 0; r < reps; r++) {
        if (profile.mode === 'morse') {
          push({ kind: 'morse', text: g, wpm: profile.wpm ?? 17, d: morseDurationMs(g, profile.wpm ?? 17) + 400, copy: r === 0 ? g : null, group: g, section });
        } else if (profile.mode === 'polytone') {
          push({ kind: 'tones', digits: g, d: (g.length + 1) * T.toneMs + 600, copy: r === 0 ? g : null, text: g, group: g, section });
        } else if (profile.mode === 'fsk') {
          push({ kind: 'fsk', digits: g, d: g.length * T.fskChar + 120, copy: r === 0 ? g : null, text: g, group: g, section });
        } else {
          push({ kind: 'say', text: g, lang, d: g.length * T.digit + T.groupGap, copy: r === 0 ? g : null, group: g, section });
        }
      }
    }
  };

  if (profile.mode === 'voice') word(L.attention, 'message');
  else if (profile.mode === 'morse') push({ kind: 'morse', text: '= =', wpm: profile.wpm ?? 17, d: morseDurationMs('= =', profile.wpm ?? 17), section: 'message' });
  readGroups('message');

  if (profile.messageRepeat) {
    if (profile.mode === 'voice') word(L.repeat, 'repeat');
    readGroups('repeat');
  }

  if (profile.mode === 'voice') { word(L.end, 'end'); word(L.end, 'end'); }
  else if (profile.mode === 'morse') {
    const txt = '000 000';
    push({ kind: 'morse', text: txt, wpm: profile.wpm ?? 17, d: morseDurationMs(txt, profile.wpm ?? 17), copy: '000', section: 'end' });
  } else if (profile.mode === 'fsk') {
    push({ kind: 'fsk', digits: '00000', d: 5 * T.fskChar + 600, text: '00000', copy: '00000', section: 'end' });
  } else {
    push({ kind: 'tones', digits: '000', d: 4 * T.toneMs + 600, text: '000', copy: '000', section: 'end' });
  }
  return finish(events, t);
}

function finish(events, duration) {
  return { events, duration };
}

/** Continuous "marker" stations (buzzer, pip, squeaky wheel): a 10-minute loop. */
function buildMarker({ profile, seed }) {
  const events = [];
  const rng = rngFor('marker', seed);
  let t = 0;
  const span = 10 * 60_000;
  const style = profile.mode;
  const period = style === 'buzzer' ? 2300 : style === 'pip' ? 1100 : 2000;
  while (t < span) {
    events.push({ t, kind: 'marker', style, d: period, section: 'marker' });
    t += period;
  }
  // Rare voice message (only the buzzer is known for these); 1 in 6 windows.
  if (style === 'buzzer' && randInt(rng, 6) === 0) {
    const at = 4 * 60_000;
    const words = ['ДОЖДЬ', 'ЛИСТОК', 'ПОРТФЕЛЬ', 'ВОЛНА', 'КАРАНДАШ', 'ЯКОРЬ', 'КОМПАС', 'МАЯК'];
    const msg = `${randDigits(rng, 2)} ${randDigits(rng, 3)} ${pick(rng, words)} ${randDigits(rng, 2)} ${randDigits(rng, 2)} ${randDigits(rng, 2)} ${randDigits(rng, 2)}`;
    const idx = events.findIndex((e) => e.t >= at);
    events.splice(idx, 2, { t: events[idx].t, kind: 'say', lang: 'ru', text: msg, d: period * 2, copy: msg, section: 'message' });
  }
  return { events, duration: span, loop: true };
}

/** Random-looking but reproducible filler groups ("dummy traffic"). */
export function dummyGroups(seed, min = 10, max = 30, size = 5) {
  const rng = rngFor('dummy', seed);
  const n = min + randInt(rng, max - min + 1);
  const groups = [];
  for (let i = 0; i < n; i++) groups.push(randDigits(rng, size));
  return groups;
}

/** Event playing at `offsetMs` into the script (or null). */
export function eventAt(script, offsetMs) {
  const evs = script.events;
  let lo = 0, hi = evs.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (evs[mid].t <= offsetMs) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}
