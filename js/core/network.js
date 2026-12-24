// A "network" is a station you run (or listen to) with a shared one-time pad.
// Its shareable config fully determines the schedule, the frequency of every
// slot and the filler traffic, so every browser holding the same config hears
// the same broadcast at the same moment. Real messages travel as "traffic
// slips": ciphertext only, safe to pass over any channel.

import {
  b64urlEncode, b64urlDecode, randomBytes, hashHex, rngFor, randInt, pick, packDigits, unpackDigits,
  utf8, fromUtf8, deflate, inflate, sealWithPassphrase, openWithPassphrase, hmacSha256, toHex, MIN, DAY,
} from './util.js';
import { ruleOccurrences } from './schedule.js';
import { buildScript, dummyGroups, PROFILES } from './formats.js';
import { encrypt, decrypt, pagesNeeded, normalizePlaintext, textToDigits, padToGroups } from './otp.js';

export const SHARE_PREFIX = 'NSS1.';
export const SHARE_PREFIX_SEALED = 'NSS1E.';
export const SLIP_PREFIX = 'NSST1.';
export const DEFAULT_RELAY = 'https://ntfy.sh';

export const netIdFor = (secret) => hashHex(`net|${secret}`, 8);
export const secretBytes = (net) => b64urlDecode(net.secret);

function randomDigitString(n) {
  let s = '';
  while (s.length < n) {
    for (const b of randomBytes(Math.min(4096, n))) {
      if (b < 250) s += String(b % 10);
      if (s.length === n) break;
    }
  }
  return s;
}

export function randomCallsign() {
  const b = randomBytes(2);
  return String(100 + (((b[0] << 8) | b[1]) % 900));
}

/** Create a new network with fresh key material. */
export function createNetwork(opts = {}) {
  const secret = b64urlEncode(randomBytes(32));
  const padType = opts.padType === 'random' ? 'random' : 'seeded';
  const pages = clamp(Number(opts.pages) || (padType === 'random' ? 60 : 1000), 1, padType === 'random' ? 500 : 99999);
  const groupsPerPage = clamp(Number(opts.groupsPerPage) || 50, 10, 200);
  const pad = { type: padType, pages, groupsPerPage };
  if (padType === 'random') pad.packed = b64urlEncode(packDigits(randomDigitString(pages * groupsPerPage * 5)));
  return normalizeNetwork({
    v: 1,
    id: netIdFor(secret),
    name: opts.name || 'Unnamed station',
    secret,
    callsign: opts.callsign || randomCallsign(),
    profile: opts.profile || 'voice-en-f',
    schedule: opts.schedule || { days: ['daily'], times: ['19:00', '21:00'] },
    freqs: opts.freqs || [5448, 6855, 7745],
    filler: opts.filler || 'dummy',
    pad,
    relay: { enabled: !!opts.relay?.enabled, server: opts.relay?.server || DEFAULT_RELAY },
    created: new Date().toISOString(),
  });
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Validate and tidy a config (also used on anything imported from a link). */
export function normalizeNetwork(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Not a station config.');
  const secret = String(raw.secret || '');
  if (!/^[A-Za-z0-9_-]{40,}$/.test(secret)) throw new Error('Station key is missing or damaged.');
  const callsign = String(raw.callsign || '').replace(/\D/g, '').slice(0, 5);
  if (callsign.length < 2) throw new Error('Callsign must be 2–5 digits.');
  const freqs = (Array.isArray(raw.freqs) ? raw.freqs : []).map(Number).filter((f) => f >= 100 && f <= 30000).slice(0, 12);
  if (!freqs.length) throw new Error('At least one frequency (100–30000 kHz) is needed.');
  const sched = raw.schedule || {};
  const schedule = sched.everyMin
    ? { everyMin: clamp(Number(sched.everyMin), 15, 7 * 24 * 60), offsetMin: clamp(Number(sched.offsetMin) || 0, 0, 59), days: cleanDays(sched.days) }
    : { days: cleanDays(sched.days), times: (sched.times || []).map(String).filter((x) => /^\d{2}:\d{2}$/.test(x)).slice(0, 24) };
  if (!schedule.everyMin && !schedule.times.length) throw new Error('The schedule needs at least one time.');
  const p = raw.pad || {};
  const pad = { type: p.type === 'random' ? 'random' : 'seeded', pages: clamp(Number(p.pages) || 1, 1, 99999), groupsPerPage: clamp(Number(p.groupsPerPage) || 50, 10, 200) };
  if (pad.type === 'random') {
    pad.packed = String(p.packed || '');
    const have = unpackDigits(b64urlDecode(pad.packed)).length;
    if (have < pad.pages * pad.groupsPerPage * 5) throw new Error('The one-time pad in this config is incomplete.');
  }
  const profile = PROFILES[raw.profile] ? raw.profile : 'voice-en-f';
  const server = String(raw.relay?.server || DEFAULT_RELAY);
  return {
    v: 1,
    id: netIdFor(secret),
    name: String(raw.name || 'Unnamed station').slice(0, 60),
    secret,
    callsign,
    profile,
    schedule,
    freqs,
    filler: raw.filler === 'null' ? 'null' : 'dummy',
    pad,
    relay: { enabled: !!raw.relay?.enabled, server: /^https:\/\/[^\s/]+/.test(server) ? server.replace(/\/+$/, '') : DEFAULT_RELAY },
    created: String(raw.created || new Date().toISOString()),
  };
}

function cleanDays(days) {
  if (!Array.isArray(days) || !days.length || days.includes('daily')) return ['daily'];
  const ok = days.filter((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].includes(d));
  return ok.length ? ok : ['daily'];
}

// ---------- sharing a station between browsers ----------

export async function packShare(net, passphrase) {
  const json = JSON.stringify({ t: 'nss-net', ...normalizeNetwork(net) });
  const z = await deflate(utf8(json));
  if (passphrase) return SHARE_PREFIX_SEALED + b64urlEncode(await sealWithPassphrase(z, passphrase));
  return SHARE_PREFIX + b64urlEncode(z);
}

/** Pull a share token out of a link, a file or pasted text. */
export function extractToken(text) {
  const s = String(text || '').trim();
  const m = /(NSS1E?\.[A-Za-z0-9_-]+)/.exec(s);
  return m ? m[1] : null;
}

export const isSealed = (token) => String(token).startsWith(SHARE_PREFIX_SEALED);

export async function unpackShare(token, passphrase) {
  let bytes;
  if (token.startsWith(SHARE_PREFIX_SEALED)) {
    if (!passphrase) throw new Error('This station key is protected. Enter the passphrase.');
    bytes = await openWithPassphrase(b64urlDecode(token.slice(SHARE_PREFIX_SEALED.length)), passphrase);
  } else if (token.startsWith(SHARE_PREFIX)) {
    bytes = b64urlDecode(token.slice(SHARE_PREFIX.length));
  } else {
    throw new Error('That is not a station key (it should start with NSS1).');
  }
  let obj;
  try {
    obj = JSON.parse(fromUtf8(await inflate(bytes)));
  } catch {
    throw new Error('The station key is incomplete. Copy the whole link or text and try again.');
  }
  if (obj.t !== 'nss-net') throw new Error('That key is not a station config.');
  return normalizeNetwork(obj);
}

// ---------- schedule ----------

export function slotFrequency(net, start) {
  if (net.freqs.length === 1) return net.freqs[0];
  return pick(rngFor(net.secret, 'freq', start), net.freqs);
}

/** Slots overlapping [from, to). `messages` = local queue for this network. */
export function slots(net, from, to, messages = []) {
  const lookback = 3 * 60 * MIN;
  return ruleOccurrences(net.schedule, from - lookback, to)
    .map((start) => {
      const tx = transmissionFor(net, start, messages);
      return { kind: 'net', key: `net:${net.id}:${start}`, netId: net.id, start, end: start + tx.script.duration, freq: slotFrequency(net, start), tx };
    })
    .filter((s) => s.end > from);
}

/** What goes out in a slot: queued traffic, or filler that every holder can reproduce. */
export function transmissionFor(net, start, messages = []) {
  const msg = messages.find((m) => m.netId === net.id && m.slot === start);
  const profile = PROFILES[net.profile];
  const seed = `${net.secret}|${start}`;
  if (msg) {
    return { traffic: true, message: msg, callsign: msg.callsign || net.callsign, groups: msg.groups, script: buildScript({ profile, callsign: msg.callsign || net.callsign, groups: msg.groups, seed }) };
  }
  if (net.filler === 'null') {
    return { traffic: false, callsign: net.callsign, groups: [], script: buildScript({ profile, callsign: net.callsign, groups: null, seed }) };
  }
  // Dummy traffic goes to someone else's callsign, so a listener holding the
  // pad knows it is not for them, while outsiders cannot tell the difference.
  const rng = rngFor('dummy-call', seed);
  let callsign;
  do callsign = String(100 + randInt(rng, 900)); while (callsign === net.callsign);
  const groups = dummyGroups(seed, 12, 28);
  return { traffic: false, callsign, groups, script: buildScript({ profile, callsign, groups, seed }) };
}

/** What a slot of a network with these settings sounds like, on made-up groups: nothing from a real pad. */
export function rehearsal(draft, withMessage, start = Date.now()) {
  const net = { filler: 'dummy', ...draft, id: 'rehearsal', secret: 'rehearsal' };
  const groups = dummyGroups(`rehearsal|${start}`, 8, 12);
  return transmissionFor(net, start, withMessage ? [{ netId: net.id, slot: start, callsign: net.callsign, groups }] : []);
}

export function nextFreeSlot(net, now, messages = [], minLeadMs = 2 * MIN) {
  const taken = new Set(messages.filter((m) => m.netId === net.id).map((m) => m.slot));
  const starts = ruleOccurrences(net.schedule, now + minLeadMs, now + 14 * DAY);
  return starts.find((s) => !taken.has(s)) ?? null;
}

// ---------- pad pages ----------

/** Center sends from page 1 upward, agents from the last page downward, so two senders never collide. */
export function nextFreePages(net, usedPages, role, count) {
  const used = new Set(usedPages);
  const free = (p) => { for (let i = 0; i < count; i++) if (p + i > net.pad.pages || used.has(p + i)) return false; return true; };
  if (role === 'agent') {
    for (let p = net.pad.pages - count + 1; p >= 1; p--) if (free(p)) return p;
  } else {
    for (let p = 1; p + count - 1 <= net.pad.pages; p++) if (free(p)) return p;
  }
  return null;
}

export function pagesForText(net, text) {
  return pagesNeeded(net.pad, padToGroups(textToDigits(text)).length);
}

export async function encryptForNet(net, page, text) {
  return encrypt(net.pad, secretBytes(net), page, text);
}

export async function decryptForNet(net, groups) {
  return decrypt(net.pad, secretBytes(net), groups);
}

export { normalizePlaintext };

// ---------- traffic slips ----------

export function makeSlip(net, { slot, groups, callsign, pages }) {
  return {
    t: 'nss-slip', v: 1, n: net.id, s: slot, c: callsign || net.callsign, g: groups, p: pages,
    id: hashHex(`${net.id}|${slot}|${groups.join('')}`, 12),
  };
}

export const packSlip = (slip) => SLIP_PREFIX + b64urlEncode(utf8(JSON.stringify(slip)));

export function extractSlipToken(text) {
  const m = /(NSST1\.[A-Za-z0-9_-]+)/.exec(String(text || ''));
  return m ? m[1] : null;
}

export function unpackSlip(token) {
  if (!token?.startsWith(SLIP_PREFIX)) throw new Error('That is not a traffic slip (it should start with NSST1).');
  let o;
  try { o = JSON.parse(fromUtf8(b64urlDecode(token.slice(SLIP_PREFIX.length)))); } catch { throw new Error('The traffic slip is damaged or incomplete.'); }
  if (o.t !== 'nss-slip' || !/^[0-9a-f]{8}$/.test(o.n) || !Number.isFinite(o.s) || !Array.isArray(o.g)) throw new Error('The traffic slip is not valid.');
  const groups = o.g.map((g) => String(g).replace(/\D/g, '')).filter((g) => g.length === 5).slice(0, 2000);
  return { id: String(o.id || hashHex(token, 12)).slice(0, 16), netId: o.n, slot: o.s, callsign: String(o.c || '').replace(/\D/g, '').slice(0, 5), groups, pages: Number(o.p) || 1 };
}

export function slipText(net, slip, link) {
  const d = new Date(slip.s).toISOString().slice(0, 16).replace('T', ' ');
  const lines = [];
  for (let i = 0; i < slip.g.length; i += 10) lines.push(slip.g.slice(i, i + 10).join(' '));
  return [
    `Traffic slip for "${net.name}" (net ${net.id})`,
    `Airs ${d} UTC, call ${slip.c}, ${slip.g.length} groups`,
    '',
    ...lines,
    '',
    link || packSlip(slip),
  ].join('\n');
}

// ---------- relay (optional, ntfy-compatible pub/sub) ----------
// Only ciphertext slips are posted, to a topic name derived from the shared
// secret, so only key holders know where to look.

export async function relayTopic(net) {
  const mac = await hmacSha256(secretBytes(net), 'nss/relay-topic/v1');
  return `nss_${toHex(mac).slice(0, 28)}`;
}

export async function relayPublish(net, token, fetchImpl = fetch) {
  const url = `${net.relay.server}/${await relayTopic(net)}`;
  const res = await fetchImpl(url, { method: 'POST', body: token });
  if (!res.ok) throw new Error(`Relay refused the slip (HTTP ${res.status}).`);
}

export async function relayPoll(net, since = '12h', fetchImpl = fetch) {
  const url = `${net.relay.server}/${await relayTopic(net)}/json?poll=1&since=${encodeURIComponent(since)}`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Relay did not answer (HTTP ${res.status}).`);
  const text = await res.text();
  const slips = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      const tok = ev.event === 'message' ? extractSlipToken(ev.message) : null;
      if (tok) slips.push(unpackSlip(tok));
    } catch { /* ignore junk lines */ }
  }
  return slips.filter((s) => s.netId === net.id);
}
