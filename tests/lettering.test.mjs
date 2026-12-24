import test from 'node:test';
import assert from 'node:assert/strict';
import { lettering } from '../js/core/lettering.js';

test('text becomes pen strokes that stay on the line', () => {
  const { strokes, width } = lettering('48213', 100, 50, 7, { slant: 0 });
  assert.ok(strokes.length >= 5 && width > 25 && width < 40);
  for (const s of strokes) {
    assert.ok(s.length > 1);
    for (const [x, y] of s) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
      assert.ok(x >= 99 && x <= 101 + width && y >= 42.5 && y <= 50.5, `${x},${y}`);
    }
  }
  assert.ok(lettering('a b', 0, 0, 7).width > lettering('ab', 0, 0, 7).width);
  assert.equal(lettering('', 0, 0, 7).width, 0);
  assert.ok(lettering('é', 0, 0, 7).strokes.length, 'a letter with no glyph still leaves a mark');
});
