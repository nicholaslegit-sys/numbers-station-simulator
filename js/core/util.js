// Pure helpers shared by the browser app and the Node tests.
// No DOM access in this file.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- deterministic, non-cryptographic randomness ----------
// cyrb128 + sfc32 (public domain, bryc). Used for things every browser must
// agree on (frequency hops, filler groups), never for key material.
export function cyrb128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0, k; i < str.length; i++) {
    k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export function sfc32(a, b, c, d) {
  return function () {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

/** Seeded PRNG: same parts in → same sequence out, on every machine. */
export function rngFor(...parts) {
  const r = sfc32(...cyrb128(parts.join('|')));
  for (let i = 0; i < 15; i++) r();
  return r;
}

export const randInt = (rng, n) => Math.floor(rng() * n);
export const pick = (rng, arr) => arr[randInt(rng, arr.length)];
export function randDigits(rng, n) {
  let s = '';
  for (let i = 0; i < n; i++) s += randInt(rng, 10);
  return s;
}

export function hashHex(str, len = 8) {
  return cyrb128(str).map((n) => n.toString(16).padStart(8, '0')).join('').slice(0, len);
}

// ---------- bytes / encodings ----------
export const utf8 = (s) => enc.encode(s);
export const fromUtf8 = (b) => dec.decode(b);

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export function b64urlEncode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  const clean = str.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Two decimal digits per byte (packed BCD). Odd-length strings get a 0xF nibble. */
export function packDigits(digits) {
  const out = new Uint8Array(Math.ceil(digits.length / 2));
  for (let i = 0; i < digits.length; i += 2) {
    const hi = digits.charCodeAt(i) - 48;
    const lo = i + 1 < digits.length ? digits.charCodeAt(i + 1) - 48 : 15;
    out[i >> 1] = (hi << 4) | lo;
  }
  return out;
}

export function unpackDigits(bytes) {
  let s = '';
  for (const b of bytes) {
    s += String(b >> 4);
    if ((b & 15) !== 15) s += String(b & 15);
  }
  return s;
}

// ---------- compression (deflate-raw via the Compression Streams API) ----------
async function pipeThrough(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}
export const deflate = (bytes) => pipeThrough(bytes, new CompressionStream('deflate-raw'));
export const inflate = (bytes) => pipeThrough(bytes, new DecompressionStream('deflate-raw'));

// ---------- WebCrypto ----------
const hmacKeys = new Map();
async function hmacKey(secretBytes) {
  const id = b64urlEncode(secretBytes);
  if (!hmacKeys.has(id)) {
    hmacKeys.set(id, subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']));
  }
  return hmacKeys.get(id);
}

export async function hmacSha256(secretBytes, message) {
  const key = await hmacKey(secretBytes);
  const data = typeof message === 'string' ? utf8(message) : message;
  return new Uint8Array(await subtle.sign('HMAC', key, data));
}

export async function sha256(data) {
  const bytes = typeof data === 'string' ? utf8(data) : data;
  return new Uint8Array(await subtle.digest('SHA-256', bytes));
}

const PBKDF2_ITERATIONS = 310000;

async function passphraseKey(passphrase, salt) {
  const base = await subtle.importKey('raw', utf8(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** AES-256-GCM with a PBKDF2-derived key. Returns salt(16) | iv(12) | ciphertext. */
export async function sealWithPassphrase(bytes, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await passphraseKey(passphrase, salt);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(28 + ct.length);
  out.set(salt, 0); out.set(iv, 16); out.set(ct, 28);
  return out;
}

export async function openWithPassphrase(sealed, passphrase) {
  const salt = sealed.subarray(0, 16);
  const iv = sealed.subarray(16, 28);
  const key = await passphraseKey(passphrase, salt);
  try {
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed.subarray(28)));
  } catch {
    throw new Error('Wrong passphrase, or the key text was changed in transit.');
  }
}

// ---------- time ----------
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;
export const pad2 = (n) => String(n).padStart(2, '0');

export function utcHHMM(ms) {
  const d = new Date(ms);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

export function utcDate(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function fmtDuration(ms) {
  const neg = ms < 0;
  let s = Math.round(Math.abs(ms) / 1000);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  let out;
  if (d) out = `${d}d ${h}h`;
  else if (h) out = `${h}h ${pad2(m)}m`;
  else if (m) out = `${m}m ${pad2(s)}s`;
  else out = `${s}s`;
  return neg ? `-${out}` : out;
}

export function groupDigits(digits, size = 5) {
  const out = [];
  for (let i = 0; i < digits.length; i += size) out.push(digits.slice(i, i + size));
  return out;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
