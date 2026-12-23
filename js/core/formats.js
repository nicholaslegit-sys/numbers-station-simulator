// Transmission formats: turn "callsign + groups" into a timed script of events.
// Every duration here is fixed arithmetic (no dependence on the speech engine),
// so two browsers with the same inputs agree on what is on air at any instant.

import { rngFor, randDigits, randInt, pick } from './util.js';

export const LANGS = {
  en: { name: 'English', tts: 'en-GB', digits: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'], attention: 'Attention', message: 'Message', repeat: 'Repeat', end: 'End', nothing: 'No message' },
  de: { name: 'German', tts: 'de-DE', digits: ['null', 'eins', 'zwo', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun'], attention: 'Achtung', message: 'Nachricht', repeat: 'Wiederholung', end: 'Ende', nothing: 'Keine Nachricht' },
  ru: { name: 'Russian', tts: 'ru-RU', digits: ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'], attention: 'Внимание', message: 'Сообщение', repeat: 'Повторяю', end: 'Конец', nothing: 'Сообщений нет' },
  es: { name: 'Spanish', tts: 'es-ES', digits: ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve'], attention: '¡Atención!', message: 'Mensaje', repeat: 'Repito', end: 'Final', nothing: 'Sin mensaje' },
  cs: { name: 'Czech', tts: 'cs-CZ', digits: ['nula', 'jedna', 'dva', 'tři', 'čtyři', 'pět', 'šest', 'sedm', 'osm', 'devět'], attention: 'Pozor', message: 'Zpráva', repeat: 'Opakuji', end: 'Konec', nothing: 'Bez zprávy' },
  pl: { name: 'Polish', tts: 'pl-PL', digits: ['zero', 'jeden', 'dwa', 'trzy', 'cztery', 'pięć', 'sześć', 'siedem', 'osiem', 'dziewięć'], attention: 'Uwaga', message: 'Wiadomość', repeat: 'Powtarzam', end: 'Koniec', nothing: 'Brak wiadomości' },
  zh: { name: 'Mandarin', tts: 'zh-CN', digits: ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'], attention: '注意', message: '电文', repeat: '重复', end: '完毕', nothing: '无电文' },
  ko: { name: 'Korean', tts: 'ko-KR', digits: ['영', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'], attention: '주의', message: '통보', repeat: '반복', end: '끝', nothing: '통보 없음' },
  bg: { name: 'Bulgarian', tts: 'bg-BG', digits: ['нула', 'едно', 'две', 'три', 'четири', 'пет', 'шест', 'седем', 'осем', 'девет'], attention: 'Внимание', message: 'Съобщение', repeat: 'Повтарям', end: 'Край', nothing: 'Няма съобщение' },
  ro: { name: 'Romanian', tts: 'ro-RO', digits: ['zero', 'unu', 'doi', 'trei', 'patru', 'cinci', 'șase', 'șapte', 'opt', 'nouă'], attention: 'Atenție', message: 'Mesaj', repeat: 'Repet', end: 'Sfârșit', nothing: 'Niciun mesaj' },
  vi: { name: 'Vietnamese', tts: 'vi-VN', digits: ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'], attention: 'Chú ý', message: 'Tin nhắn', repeat: 'Nhắc lại', end: 'Hết', nothing: 'Không có tin' },
  fa: { name: 'Persian', tts: 'fa-IR', digits: ['صفر', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه'], attention: 'توجه', message: 'پیام', repeat: 'تکرار', end: 'پایان', nothing: 'پیامی نیست' },
  fr: { name: 'French', tts: 'fr-FR', digits: ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf'], attention: 'Attention', message: 'Message', repeat: 'Je répète', end: 'Fin', nothing: 'Pas de message' },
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
  'voice-ru-m': { label: 'Russian Man', like: 'S06 style, browser voice', mode: 'voice', lang: 'ru', voice: 'male', interval: 'none', callupRepeats: 6, groupRepeat: false, messageRepeat: true },
  'voice-de-m': { label: 'German Man', like: 'G06 style, browser voice', mode: 'voice', lang: 'de', voice: 'male', interval: 'none', callupRepeats: 5, groupRepeat: false, messageRepeat: true },
  'voice-es-f': { label: 'Cuban Lady', like: 'V02a "Atención" style, browser voice', mode: 'voice', lang: 'es', voice: 'female', interval: 'none', callupRepeats: 4, groupRepeat: false, messageRepeat: false, preambleEachCallup: true },
  'voice-cs-f': { label: 'Czech Lady', like: 'OLX-era style, browser voice', mode: 'voice', lang: 'cs', voice: 'female', interval: 'musicbox', callupRepeats: 4, groupRepeat: true, messageRepeat: false },
  'voice-zh-f': { label: 'Mandarin Lady', like: 'V13 style, browser voice', mode: 'voice', lang: 'zh', voice: 'female', interval: 'musicbox', callupRepeats: 3, groupRepeat: false, messageRepeat: true },
  'morse': { label: 'Morse (CW)', like: 'M12 style', mode: 'morse', lang: 'en', interval: 'none', callupRepeats: 4, wpm: 18 },
  'polytone': { label: 'Polytone', like: 'XPA style', mode: 'polytone', lang: 'en', interval: 'sweep', callupRepeats: 3 },
  'fsk': { label: 'Teleprinter (FSK)', like: 'F06 style', mode: 'fsk', lang: 'en', interval: 'none', callupRepeats: 6 },
};

// ---- timing (milliseconds) ----
export const T = {
  digit: 600,       // per spoken digit word
  groupGap: 1100,   // silence after each spoken group
  wordGap: 900,     // after a stand-alone word ("Attention")
  lineGap: 1400,    // after each callup line
  interval: 14000,  // interval signal length
  toneMs: 180,      // polytone symbol
  toneGap: 40,
  fskChar: 165,     // one RTTY character: 7.5 bits at 45.45 baud
};

const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
  N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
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

export const POLYTONE_HZ = [600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500];

function sayDigits(lang, digits) {
  const L = LANGS[lang];
  return [...digits].map((d) => L.digits[Number(d)]).join(' ');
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
  const word = (w, section) => push({ kind: 'say', text: w, say: w, lang, d: T.digit * 2 + T.wordGap, section });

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
      push({ kind: 'morse', text: txt, wpm: profile.wpm ?? 18, d: morseDurationMs(txt, profile.wpm ?? 18), copy: callLine, section: 'callup' });
    } else if (profile.mode === 'polytone') {
      const digits = callLine.replace(/\D/g, '');
      push({ kind: 'tones', digits, d: digits.length * (T.toneMs + T.toneGap) + T.lineGap, copy: callLine, text: callLine, section: 'callup' });
    } else if (profile.mode === 'fsk') {
      const digits = callLine.replace(/\D/g, '');
      push({ kind: 'fsk', digits, d: digits.length * T.fskChar + T.lineGap, copy: callLine, text: callLine, section: 'callup' });
    } else {
      if (profile.preambleEachCallup) word(L.attention, 'callup');
      const n = callLine.replace(/\D/g, '').length;
      push({
        kind: 'say', text: callLine, lang, section: 'callup', copy: callLine,
        say: [callsign, callsign, callsign, gc].map((x) => sayDigits(lang, x)).join(', '),
        d: n * T.digit + 3 * 400 + T.lineGap,
      });
    }
  }

  if (!hasMsg) {
    if (profile.mode === 'voice') word(L.end, 'end');
    else if (profile.mode === 'morse') {
      const txt = '000 000';
      push({ kind: 'morse', text: txt, wpm: profile.wpm ?? 18, d: morseDurationMs(txt, profile.wpm ?? 18), copy: '000', section: 'end' });
    }
    return finish(events, t);
  }

  // ---- message ----
  const readGroups = (section) => {
    for (const g of groups) {
      const reps = profile.groupRepeat ? 2 : 1;
      for (let r = 0; r < reps; r++) {
        if (profile.mode === 'morse') {
          push({ kind: 'morse', text: g, wpm: profile.wpm ?? 18, d: morseDurationMs(g, profile.wpm ?? 18) + 400, copy: r === 0 ? g : null, group: g, section });
        } else if (profile.mode === 'polytone') {
          push({ kind: 'tones', digits: g, d: g.length * (T.toneMs + T.toneGap) + 600, copy: r === 0 ? g : null, text: g, group: g, section });
        } else if (profile.mode === 'fsk') {
          push({ kind: 'fsk', digits: g, d: g.length * T.fskChar + 120, copy: r === 0 ? g : null, text: g, group: g, section });
        } else {
          push({ kind: 'say', text: g, say: sayDigits(lang, g), lang, d: g.length * T.digit + T.groupGap, copy: r === 0 ? g : null, group: g, section });
        }
      }
    }
  };

  if (profile.mode === 'voice') word(L.attention, 'message');
  else if (profile.mode === 'morse') push({ kind: 'morse', text: '= =', wpm: profile.wpm ?? 18, d: morseDurationMs('= =', profile.wpm ?? 18), section: 'message' });
  readGroups('message');

  if (profile.messageRepeat) {
    if (profile.mode === 'voice') word(L.repeat, 'repeat');
    readGroups('repeat');
  }

  if (profile.mode === 'voice') { word(L.end, 'end'); word(L.end, 'end'); }
  else if (profile.mode === 'morse') {
    const txt = '000 000';
    push({ kind: 'morse', text: txt, wpm: profile.wpm ?? 18, d: morseDurationMs(txt, profile.wpm ?? 18), copy: '000', section: 'end' });
  } else if (profile.mode === 'fsk') {
    push({ kind: 'fsk', digits: '00000', d: 5 * T.fskChar + 600, text: '00000', copy: '00000', section: 'end' });
  } else {
    push({ kind: 'tones', digits: '000', d: 3 * (T.toneMs + T.toneGap) + 600, text: '000', copy: '000', section: 'end' });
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
    events.splice(idx, 2, { t: events[idx].t, kind: 'say', lang: 'ru', text: msg, say: msg.replace(/(\d)/g, ' $1 '), d: period * 2, copy: msg, section: 'message' });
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
