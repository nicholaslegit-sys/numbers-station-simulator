import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demod, CW_TONE } from '../js/core/demod.js';

test('a USB station: clear on USB, Donald Duck off tune, mirrored on LSB, a mess on AM', () => {
  assert.deepEqual(demod('USB', 'USB', 0), { kind: 'shift', shift: 0, gain: 1, whistle: 0, clarity: 1 });
  const off = demod('USB', 'USB', 400); // dial 400 Hz above: everything 400 Hz lower
  assert.equal(off.shift, -400);
  assert.ok(off.clarity < 0.3 && off.gain > 0.8);
  assert.equal(demod('USB', 'LSB', 0).gain, 0);           // the signal is on the other side of the filter
  const inv = demod('USB', 'LSB', 3000);                   // tuned 3 kHz up: inverted speech
  assert.equal(inv.kind, 'invert');
  assert.ok(inv.gain > 0.8 && inv.clarity === 0);
  assert.equal(demod('USB', 'AM', 0).kind, 'envelope');
  assert.equal(demod('RTTY', 'AM', 0).clarity, 0);
});

test('an AM station: fine on AM, fine on either sideband at zero beat, whistles when off', () => {
  assert.equal(demod('AM', 'AM', 0).clarity, 1);
  assert.equal(demod('AM', 'USB', 0).clarity, 1);
  assert.equal(demod('AM', 'LSB', 0).clarity, 1);
  assert.equal(demod('AM', 'USB', -1200).whistle, 1200); // carrier 1.2 kHz into the USB filter
  assert.equal(demod('AM', 'USB', 1200).whistle, 0);     // carrier below the filter
  assert.equal(demod('AM', 'LSB', 1200).whistle, 1200);
});

test('Morse: a tone whose pitch follows the dial, near silence on AM', () => {
  assert.equal(demod('CW', 'CW', 0).shift, 700 - CW_TONE);
  assert.equal(demod('CW', 'CW', 100).shift, 600 - CW_TONE);
  assert.equal(demod('CW', 'CW', 0, 748).shift, -48);      // M23's recording has its own pitch
  assert.equal(demod('CW', 'CW', 600).gain, 0);           // outside the narrow filter
  assert.equal(demod('CW', 'USB', -800).shift, 800 - CW_TONE);
  assert.equal(demod('CW', 'USB', 0).gain, 0);            // zero beat: no audible tone
  assert.equal(demod('CW', 'AM', 0).kind, 'envelope');
});
