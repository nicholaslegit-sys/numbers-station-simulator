import { test } from 'node:test';
import assert from 'node:assert/strict';

import { textToDigits, digitsToText, padToGroups, encrypt, decrypt, padPage, parseGroups, normalizePlaintext } from '../js/core/otp.js';
import { ruleOccurrences, realTransmissions, describeRule } from '../js/core/schedule.js';
import {
  createNetwork, packShare, unpackShare, extractToken, slots, nextFreePages, makeSlip, packSlip, unpackSlip,
  encryptForNet, decryptForNet, transmissionFor, nextFreeSlot, relayTopic, relayPoll,
} from '../js/core/network.js';
import { buildScript, PROFILES, morseDurationMs, eventAt } from '../js/core/formats.js';
import { packDigits, unpackDigits, b64urlEncode, b64urlDecode } from '../js/core/util.js';

test('checkerboard round-trips letters, spaces and figures', () => {
  for (const msg of ['ATTACK AT DAWN', 'MEET AT 1900 ON BRIDGE 7', 'XYZ QUIZ JUMPS', 'A', '12345', 'Zürich café 99']) {
    const back = digitsToText(padToGroups(textToDigits(msg)));
    assert.equal(back, normalizePlaintext(msg));
  }
});

test('padding always gives whole 5-figure groups', () => {
  for (let n = 1; n < 30; n++) {
    const d = padToGroups(textToDigits('B'.repeat(n)));
    assert.equal(d.length % 5, 0);
    assert.equal(digitsToText(d), 'B'.repeat(n));
  }
});

test('packed digits survive base64url', () => {
  for (const s of ['0', '01', '0123456789', '9'.repeat(101)]) {
    assert.equal(unpackDigits(b64urlDecode(b64urlEncode(packDigits(s)))), s);
  }
});

test('seeded pad: encrypt then decrypt, indicator group is the page', async () => {
  const net = createNetwork({ padType: 'seeded' });
  const { groups, page } = await encryptForNet(net, 7, 'RENDEZVOUS POINT B AT 2200');
  assert.equal(groups[0], '00007');
  assert.equal(page, 7);
  assert.ok(groups.every((g) => /^\d{5}$/.test(g)));
  const out = await decryptForNet(net, groups);
  assert.equal(out.text, 'RENDEZVOUS POINT B AT 2200');
});

test('true random pad: encrypt then decrypt, multi-page message', async () => {
  const net = createNetwork({ padType: 'random', pages: 8, groupsPerPage: 10 });
  const long = 'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG '.repeat(3).trim();
  const enc = await encryptForNet(net, 2, long);
  assert.ok(enc.pages > 1);
  assert.equal((await decryptForNet(net, enc.groups)).text, long);
});

test('different pages give different ciphertext; same page is deterministic', async () => {
  const net = createNetwork();
  const a = await encryptForNet(net, 1, 'HELLO');
  const b = await encryptForNet(net, 2, 'HELLO');
  const c = await encryptForNet(net, 1, 'HELLO');
  assert.notDeepEqual(a.groups.slice(1), b.groups.slice(1));
  assert.deepEqual(a.groups, c.groups);
});

test('pad digits are uniform-ish', async () => {
  const net = createNetwork();
  const counts = Array(10).fill(0);
  for (let p = 1; p <= 20; p++) for (const ch of await padPage(net.pad, b64urlDecode(net.secret), p)) counts[ch]++;
  const total = counts.reduce((a, b) => a + b);
  for (const c of counts) assert.ok(Math.abs(c / total - 0.1) < 0.02, `skewed digit counts ${counts}`);
});

test('share token round-trip, plain and passphrase-sealed', async () => {
  const net = createNetwork({ name: 'Kestrel', padType: 'random', pages: 5, groupsPerPage: 20 });
  const plain = await packShare(net);
  assert.ok(plain.startsWith('NSS1.'));
  assert.deepEqual(await unpackShare(extractToken(`https://x.github.io/app/#join=${plain}`)), net);

  const sealed = await packShare(net, 'correct horse battery staple');
  assert.ok(sealed.startsWith('NSS1E.'));
  assert.deepEqual(await unpackShare(sealed, 'correct horse battery staple'), net);
  await assert.rejects(unpackShare(sealed, 'wrong'), /Wrong passphrase/);
  await assert.rejects(unpackShare(sealed), /passphrase/);
});

test('two browsers with the same config compute identical broadcasts', async () => {
  const a = createNetwork({ schedule: { days: ['daily'], times: ['01:00', '13:30'] }, freqs: [4000, 5000, 6000] });
  const b = await unpackShare(await packShare(a));
  const from = Date.UTC(2026, 11, 1), to = from + 7 * 86400000;
  const sa = slots(a, from, to), sb = slots(b, from, to);
  assert.equal(sa.length, 14);
  assert.deepEqual(sa.map((s) => [s.start, s.freq, s.tx.callsign, s.tx.groups.join()]), sb.map((s) => [s.start, s.freq, s.tx.callsign, s.tx.groups.join()]));
  // filler goes to a different callsign than the network's own
  assert.ok(sa.every((s) => s.tx.callsign !== a.callsign));
});

test('queued traffic replaces filler in its slot', async () => {
  const net = createNetwork({ schedule: { everyMin: 60, offsetMin: 5 } });
  const now = Date.UTC(2026, 11, 11, 10, 0);
  const slot = nextFreeSlot(net, now, []);
  assert.equal(slot, Date.UTC(2026, 11, 11, 10, 5));
  const enc = await encryptForNet(net, 1, 'TEST');
  const msg = { netId: net.id, slot, groups: enc.groups, callsign: net.callsign };
  const tx = transmissionFor(net, slot, [msg]);
  assert.equal(tx.traffic, true);
  assert.equal(tx.callsign, net.callsign);
  assert.equal(nextFreeSlot(net, now, [msg]), Date.UTC(2026, 11, 11, 11, 5));
});

test('traffic slip round-trip', async () => {
  const net = createNetwork();
  const enc = await encryptForNet(net, 3, 'ABORT');
  const slip = makeSlip(net, { slot: 1765400000000, groups: enc.groups, pages: 1 });
  const back = unpackSlip(packSlip(slip));
  assert.equal(back.netId, net.id);
  assert.deepEqual(back.groups, enc.groups);
  assert.equal((await decryptForNet(net, back.groups)).text, 'ABORT');
  assert.throws(() => unpackSlip('NSST1.garbage!!'), /damaged|valid/);
});

test('center allocates pages upward, agent downward', () => {
  const net = createNetwork({ pages: 10 });
  assert.equal(nextFreePages(net, [], 'center', 1), 1);
  assert.equal(nextFreePages(net, [1, 2], 'center', 2), 3);
  assert.equal(nextFreePages(net, [], 'agent', 1), 10);
  assert.equal(nextFreePages(net, [9, 10], 'agent', 2), 7);
  assert.equal(nextFreePages(net, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'agent', 1), null);
});

test('schedule rules: weekdays, nth week, intervals', () => {
  const from = Date.UTC(2026, 11, 1); // Tue 1 Dec 2026
  const to = Date.UTC(2027, 0, 1);
  const wed = ruleOccurrences({ days: ['Wed'], timeUtc: '19:00' }, from, to);
  assert.equal(wed.length, 5);
  assert.ok(wed.every((t) => new Date(t).getUTCDay() === 3 && new Date(t).getUTCHours() === 19));
  const firstSat = ruleOccurrences({ days: ['Sat'], nthWeekOfMonth: [1], timeUtc: '08:10' }, from, to);
  assert.deepEqual(firstSat, [Date.UTC(2026, 11, 5, 8, 10)]);
  const hourly = ruleOccurrences({ everyMin: 60, offsetMin: 5 }, from, from + 86400000);
  assert.equal(hourly.length, 24);
  assert.match(describeRule({ days: ['Mon', 'Wed'], times: ['19:00'] }), /Mon, Wed at 19:00 UTC/);
});

test('real transmissions include ones already on air', () => {
  const stations = new Map([['S06', { id: 'S06', mode: 'voice', format: { typicalDurationMin: 10 } }]]);
  const entries = [{ station: 'S06', days: ['daily'], timeUtc: '19:00', freqsKhz: [5448] }];
  const now = Date.UTC(2026, 11, 11, 19, 4);
  const tx = realTransmissions(entries, stations, now, now + 3600000);
  assert.equal(tx.length, 1);
  assert.equal(tx[0].start, Date.UTC(2026, 11, 11, 19, 0));
});

test('scripts have fixed timing and copyable groups', () => {
  const groups = ['00004', '12345', '67890'];
  for (const id of Object.keys(PROFILES)) {
    const s = buildScript({ profile: PROFILES[id], callsign: '375', groups, seed: 'x' });
    assert.ok(s.duration > 20000, `${id} too short`);
    const copied = s.events.filter((e) => e.section === 'message' && e.copy).map((e) => e.copy);
    assert.deepEqual(copied, groups, `${id} copy sheet`);
    const again = buildScript({ profile: PROFILES[id], callsign: '375', groups, seed: 'x' });
    assert.equal(again.duration, s.duration);
    assert.equal(eventAt(s, 0), 0);
    assert.equal(eventAt(s, s.duration + 1), s.events.length - 1);
  }
  assert.ok(Math.abs(morseDurationMs('PARIS', 20) - 3000) < 1); // PARIS = 50 units incl. word gap
});

test('relay topic is stable and poll filters to this net', async () => {
  const net = createNetwork({ relay: { enabled: true } });
  const t1 = await relayTopic(net);
  assert.match(t1, /^nss_[0-9a-f]{28}$/);
  assert.equal(await relayTopic(await unpackShare(await packShare(net))), t1);
  const other = createNetwork();
  const enc = await encryptForNet(net, 1, 'HI');
  const good = packSlip(makeSlip(net, { slot: 1, groups: enc.groups }));
  const bad = packSlip(makeSlip(other, { slot: 1, groups: enc.groups }));
  const body = [good, bad].map((m, i) => JSON.stringify({ id: String(i), event: 'message', message: m })).join('\n') + '\n{"event":"open"}\n';
  const fake = async (url) => { assert.match(url, /\/json\?poll=1&since=12h$/); return { ok: true, text: async () => body }; };
  const got = await relayPoll(net, '12h', fake);
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].groups, enc.groups);
});

test('parseGroups accepts sloppy copy', () => {
  assert.deepEqual(parseGroups('00004, 12345\n67890  -11111'), ['00004', '12345', '67890', '11111']);
});

test('broadcaster hours: windows, wrap past midnight, per-frequency, off air', async () => {
  const { windowAt } = await import('../js/catalog.js');
  const at = (hhmm) => Date.parse(`2026-12-11T${hhmm}:00Z`);
  assert.equal(windowAt('0500-0700, 1200-1900', at('13:00')).start, at('12:00'));
  assert.equal(windowAt('0500-0700, 1200-1900', at('08:00')), null);
  const wrap = windowAt('1400-0300', at('01:30'));
  assert.equal(wrap.start, Date.parse('2026-12-10T14:00:00Z'));
  assert.equal(wrap.end, at('03:00'));
  assert.deepEqual(windowAt('0745-2000 (11780), 2000-0300 (6180)', at('22:00')).freqs, [6180]);
  assert.equal(windowAt(null, at('09:00')).start, at('00:00'));
  assert.equal(windowAt('off air since 2026-06-22', at('09:00')), null);
});

test('KiwiSDR: SND frames, receiver addresses, modes, WAV', async () => {
  const { decodeSnd, parseReceiverUrl, kiwiMode, kiwiPageUrl, wavBlob, sUnits } = await import('../js/kiwi.js');
  // frames built the way the Kiwi's rx_sound.cpp builds them
  const frame = ({ flags, seq, smeter, samples, le = false, stereo = false }) => {
    const off = stereo ? 20 : 10;
    const buf = new ArrayBuffer(off + samples.length * 2);
    const dv = new DataView(buf);
    [83, 78, 68].forEach((c, i) => dv.setUint8(i, c));
    dv.setUint8(3, flags); dv.setUint32(4, seq, true); dv.setUint16(8, smeter, false);
    samples.forEach((s, i) => dv.setInt16(off + 2 * i, s, le));
    return buf;
  };
  let f = decodeSnd(frame({ flags: 0x05, seq: 7, smeter: 548, samples: [16384, -32768, 1] }));
  assert.equal(f.seq, 7);
  assert.ok(Math.abs(f.dBm - -72.2) < 1e-9);
  assert.deepEqual([...f.pcm], [0.5, -1, 1 / 32768]);
  f = decodeSnd(frame({ flags: 0x80, seq: 1, smeter: 0, samples: [-16384], le: true }));
  assert.equal(f.pcm[0], -0.5);
  f = decodeSnd(frame({ flags: 0x08, seq: 2, smeter: 0, samples: [100, -100], stereo: true }));
  assert.ok(f.stereo && f.pcm.length === 2);
  assert.equal(decodeSnd(frame({ flags: 0x10, seq: 3, smeter: 0, samples: [1] })).pcm, null);

  assert.deepEqual(parseReceiverUrl('https://sdr.example.org/'), { host: 'sdr.example.org', port: 443, secure: true });
  assert.deepEqual(parseReceiverUrl('kiwi.example.org:8073'), { host: 'kiwi.example.org', port: 8073, secure: false });
  assert.deepEqual(parseReceiverUrl('1.2.3.4'), { host: '1.2.3.4', port: 8073, secure: false });
  assert.deepEqual(parseReceiverUrl('http://rx.example.net'), { host: 'rx.example.net', port: 80, secure: false });
  assert.equal(parseReceiverUrl('ftp://x'), null);
  assert.equal(kiwiPageUrl({ host: 'a.b', port: 8073, secure: false }, 4625, 'usb'), 'http://a.b:8073/?f=4625usb');
  assert.equal(kiwiMode('USB/AM'), 'am');
  assert.equal(kiwiMode('CW'), 'cw');
  assert.equal(kiwiMode('FSK'), 'usb');
  assert.equal(sUnits(-73), 9);
  assert.equal(sUnits(-127), 0);

  const wav = await wavBlob([new Float32Array([0, 0.5]), new Float32Array([-1])], 12000).arrayBuffer();
  const dv = new DataView(wav);
  assert.equal(wav.byteLength, 44 + 6);
  assert.equal(dv.getUint32(24, true), 12000);
  assert.equal(dv.getInt16(46, true), 16384);
  assert.equal(dv.getInt16(48, true), -32767);
});

test('a preview is built like a real slot, on made-up groups', async () => {
  const { rehearsal, transmissionFor } = await import('../js/core/network.js');
  const draft = { callsign: '417', filler: 'null' };
  for (const profile of Object.keys(PROFILES)) {
    const msg = rehearsal({ ...draft, profile }, true, 1e12), quiet = rehearsal({ ...draft, profile }, false, 1e12);
    assert.equal(msg.callsign, '417');
    assert.ok(msg.groups.length >= 8 && msg.groups.every((g) => /^\d{5}$/.test(g)), profile);
    assert.equal(quiet.groups.length, 0);
    assert.ok(msg.script.duration > quiet.script.duration, profile);
    // the same code airs the real thing
    const real = transmissionFor({ ...draft, profile, id: 'x', secret: 's' }, 1e12, [{ netId: 'x', slot: 1e12, callsign: '417', groups: msg.groups }]);
    assert.deepEqual(real.script.events.map((e) => [e.kind, e.t, e.text]), msg.script.events.map((e) => [e.kind, e.t, e.text]), profile);
  }
  assert.ok(rehearsal({ ...draft, profile: 'morse', filler: 'dummy' }, false, 1e12).groups.length >= 12); // filler sounds like traffic
});
