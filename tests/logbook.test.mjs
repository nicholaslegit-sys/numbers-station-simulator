import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { addEventListener() {} };
globalThis.localStorage = { getItem: () => null, setItem() {} };
const el = () => ({ classList: { add() {}, remove() {}, toggle() {} }, style: {}, append() {}, appendChild() {}, remove() {}, setAttribute() {}, querySelector: () => null, addEventListener() {} });
globalThis.document = { createElement: el, getElementById: el, querySelector: el, querySelectorAll: () => [], body: el() };
const { state, now } = await import('../js/store.js');
const { app } = await import('../js/context.js');
const { playerHooks, trackListening, logFromCopy } = await import('../js/services.js');

const tx = { kind: 'demo', key: 'k', stationId: 'E11', start: 0, end: 1, freq: 5000, content: { callsign: '759', traffic: false } };
const call = { section: 'callup', copy: '759 759 759 02', kind: 'say', text: '' };
const group = { section: 'message', copy: '12345', kind: 'say', text: '12345' };
const start = (recording) => { app.radio = { on: true, fade: 1 }; playerHooks.onStart({ joinedAt: 0, tx: { meta: tx, script: { events: [call, group] }, recording } }); };
const listen = () => { app.copy.lastTick = now() - 1000; trackListening(1); };

test('only what you could make out is copied and counted as heard', () => {
  start(null);
  app.clarity = 0.2;                       // the wrong sideband: garble
  playerHooks.onEvent(group, { missed: false });
  listen();
  assert.deepEqual([app.copy.groups[0], app.copy.poweredMs], [null, 0]);
  app.clarity = 1;
  playerHooks.onEvent(group, { missed: true }); // power off, or tuned in too late
  assert.equal(app.copy.groups[0], null);
  playerHooks.onEvent(group, { missed: false });
  listen();
  assert.equal(app.copy.groups[0], '12345');
  assert.ok(app.copy.poweredMs >= 900);
});

test('a real recording is never logged with the simulator\'s made-up callsign', () => {
  state.logs.length = 0;
  start({ url: 'x' });
  app.clarity = 1;
  playerHooks.onEvent(call, { missed: false });
  logFromCopy(app.copy);
  assert.equal(state.logs[0].callsign, '');
  start(null);
  playerHooks.onEvent(call, { missed: false });
  logFromCopy(app.copy);
  assert.equal(state.logs[0].callsign, '759');
  assert.deepEqual([state.logs[0].simulated, state.logs[0].stationId], [true, 'E11']); // a sample is an imitation, and says so
});
