import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { VOICES, TUNES, KEYS, spoken, toned, printed } from '../js/core/voices.js';
import { PROFILES, buildScript, morseChars } from '../js/core/formats.js';

test('every cut lies inside its recording, and each voice has all ten digits', () => {
  for (const b of [...Object.values(VOICES), ...Object.values(TUNES), ...Object.values(KEYS)]) {
    const seconds = statSync(new URL(`../${b.url}`, import.meta.url)).size / 5000; // 40 kbit/s
    for (const [k, [start, len]] of Object.entries(b.cuts)) assert.ok(start >= 0 && len > 0.09 && start + len < seconds, `${b.station} ${k}`);
  }
  for (const v of Object.values(VOICES)) {
    for (const d of '0123456789') assert.ok(v.cuts[d], `${v.station} has no ${d}`);
    for (const keys of Object.values(v.words)) for (const k of keys) assert.ok(v.cuts[k], `${v.station} has no ${k}`);
  }
});

test('digits are spoken in order and fit the event, words only if the station says them', () => {
  assert.deepEqual(spoken('37 5', VOICES.male), [['3', 0], ['7', 0.6], ['5', 1.6]]);
  assert.deepEqual(spoken('attention', VOICES.male), []);
  assert.deepEqual(spoken('repeat', VOICES.female), [['attention', 0]]);
  for (const id of ['voice-en-f', 'voice-en-m']) {
    const p = PROFILES[id];
    const v = VOICES[p.voice];
    for (const ev of buildScript({ profile: p, callsign: '375', groups: ['01234', '56789'], seed: 'x' }).events.filter((e) => e.kind === 'say')) {
      const list = spoken(ev.text.toLowerCase(), v);
      if (ev.group) assert.equal(list.map(([k]) => k).join(''), ev.group);
      for (const [k, t] of list) assert.ok((t + v.cuts[k][1]) * 1000 <= ev.d, `${id}: "${ev.text}" runs over`);
    }
  }
});

test('Morse, polytone and teleprinter cuts say every digit and never run into each other', () => {
  for (const id of ['morse', 'polytone', 'fsk']) {
    const script = buildScript({ profile: PROFILES[id], callsign: '375', groups: ['01234', '56789', '55500'], seed: 'x' });
    for (const ev of script.events) {
      const bank = ev.kind === 'interval' ? TUNES[ev.style] : KEYS[ev.kind];
      const list = ev.kind === 'morse' ? morseChars(ev.text, ev.wpm) : ev.kind === 'tones' ? toned(ev.digits) : ev.kind === 'fsk' ? printed(ev.t, ev.d) : (bank.plays || [0]).map((at) => ['tune', at]);
      list.forEach(([k, at, from = 0, len = bank.cuts[k]?.[1]], i) => {
        assert.ok(bank.cuts[k], `${id} has no ${k}`);
        assert.ok(from + len <= bank.cuts[k][1] + 1e-9, `${id}: past the end of the cut`);
        if (ev.kind !== 'fsk') assert.ok((at + len) * 1000 <= (list[i + 1]?.[1] * 1000 || ev.d) + 1, `${id}: ${k} in "${ev.text}" runs over`);
      });
    }
  }
  assert.deepEqual(toned('99917').map(([k]) => k), ['9', 'again', '9', '1', '7', ' ']);
  assert.deepEqual(morseChars('30 5', 12).map(([k, t]) => [k, +t.toFixed(2)]), [['3', 0], ['0', 1.6], ['5', 2.6]]);
});

test('networks made with a synthetic voice carry on in a real one', () => {
  assert.equal(PROFILES['voice-ru-m'], PROFILES['voice-en-m']);
  assert.ok(!Object.keys(PROFILES).includes('voice-ru-m'));
  for (const p of Object.values(PROFILES)) assert.ok(p.mode !== 'voice' || VOICES[p.voice], p.label);
});

test('the sound engine makes no station sounds of its own', async () => {
  const { readFileSync } = await import('node:fs');
  assert.doesNotMatch(readFileSync(new URL('../js/audio.js', import.meta.url), 'utf8'), /speechSynthesis|SpeechSynthesisUtterance/);
});

test('no field of the radio hides one of its methods', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../js/audio.js', import.meta.url), 'utf8');
  const methods = new Set([...src.matchAll(/^  (?:async )?(\w+)\([^)]*\) \{$/gm)].map((m) => m[1]));
  assert.ok(methods.has('say') && methods.has('playCuts'));
  const hidden = [...src.matchAll(/this\.(\w+) = /g)].map((m) => m[1]).filter((f) => methods.has(f));
  assert.deepEqual(hidden, []); // `this.tone = filter` once silenced every Morse and polytone station
});
