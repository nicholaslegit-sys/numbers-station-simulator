import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sunElevation, path, propagation, siteFor } from '../js/core/propagation.js';

const london = { lat: 51.5, lon: -0.1 };
const noon = Date.UTC(2026, 5, 21, 12);
const midnight = Date.UTC(2026, 5, 21, 0);

test('the sun is high over London at midsummer noon and down at midnight', () => {
  assert.ok(Math.abs(sunElevation(noon, london.lat, london.lon) - 62) < 1.5);
  assert.ok(sunElevation(midnight, london.lat, london.lon) < -10);
});

test('London to Warsaw is about 1450 km', () => {
  assert.ok(Math.abs(path(london, { lat: 52.2, lon: 21 }).km - 1450) < 30);
});

test('low bands work at night and high bands by day', () => {
  const pl = siteFor('Poland');
  assert.ok(propagation(4600, pl, london, midnight) > 0.8);
  assert.ok(propagation(16000, pl, london, midnight) < 0.1);
  assert.ok(propagation(16000, pl, london, noon) > 0.8);
  assert.ok(propagation(3000, pl, london, noon) < 0.5);
});

test('transmitter sites come from where a station transmits, not who runs it', () => {
  assert.deepEqual(siteFor('United Kingdom (transmitting from Cyprus)'), { lat: 34.6, lon: 32.9 });
  assert.deepEqual(siteFor('United States (transmitting from Germany)'), { lat: 49.9, lon: 8.6 });
  assert.equal(siteFor('Unknown'), null);
});

test('the 1980s dial takes stations whose years cover the decade', async () => {
  const { inEighties } = await import('../js/catalog.js');
  assert.equal(inEighties('mid-1970s–2008'), true);
  assert.equal(inEighties('unknown–1990'), true);      // closed with the Cold War
  assert.equal(inEighties('unknown–2003'), false);     // start unknown, could be after 1989
  assert.equal(inEighties('1986–present'), true);
  assert.equal(inEighties('c. 2000–present'), false);
  assert.equal(inEighties('1927–1940'), false);
});
