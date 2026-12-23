import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { VOICES, TUNES, spoken } from '../js/core/voices.js';
import { PROFILES, buildScript } from '../js/core/formats.js';

test('every cut lies inside its recording, and each voice has all ten digits', () => {
  for (const b of [...Object.values(VOICES), ...Object.values(TUNES)]) {
    const seconds = statSync(new URL(`../${b.url}`, import.meta.url)).size / 5000; // 40 kbit/s
    for (const [k, [start, len]] of Object.entries(b.cuts)) assert.ok(start >= 0 && len > 0.3 && start + len < seconds, `${b.station} ${k}`);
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
