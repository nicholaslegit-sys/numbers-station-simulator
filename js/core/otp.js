// One-time pad arithmetic, in the style used with real numbers stations:
//   plaintext --(straddling checkerboard)--> digits
//   digits + pad digits (mod 10, no carry) --> ciphertext, sent in 5-figure groups
// The first group of every message is the key indicator: the pad page number,
// sent in the clear so the recipient knows which page to use.

import { hmacSha256, unpackDigits, groupDigits } from './util.js';

// Conversion table ("checkerboard"). The 8 most common letters get one digit;
// rows 8 and 9 are prefixes for two-digit codes.
//        0 1 2 3 4 5 6 7 8 9
//        A T O N E S I R
//   8    B C D F G H J K L M
//   9    P Q U V W X Y Z ␣ FIG
export const CHECKERBOARD = {
  single: 'ATONESIR',
  row8: 'BCDFGHJKLM',
  row9: 'PQUVWXYZ',
  SPACE: '98',
  FIG: '99', // enter figures: each digit is then written twice ("dd"); "90" leaves figures
  FIG_END: '90',
};

export const GROUP = 5;

/** Uppercase, strip accents, keep only what the checkerboard can carry. */
export function normalizePlaintext(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function textToDigits(text) {
  const t = normalizePlaintext(text);
  const { single, row8, row9, SPACE, FIG, FIG_END } = CHECKERBOARD;
  let out = '';
  let figures = false;
  for (const ch of t) {
    const isDigit = ch >= '0' && ch <= '9';
    if (isDigit && !figures) { out += FIG; figures = true; }
    if (!isDigit && figures) { out += FIG_END; figures = false; }
    if (isDigit) { out += ch + ch; continue; }
    if (ch === ' ') { out += SPACE; continue; }
    let i = single.indexOf(ch);
    if (i >= 0) { out += String(i); continue; }
    i = row8.indexOf(ch);
    if (i >= 0) { out += '8' + i; continue; }
    i = row9.indexOf(ch);
    if (i >= 0) { out += '9' + i; continue; }
  }
  if (figures) out += FIG_END;
  return out;
}

/** Pad to a whole number of groups with spaces (and a dangling row prefix if odd). */
export function padToGroups(digits) {
  let d = digits;
  while (d.length % GROUP !== 0) d += GROUP - (d.length % GROUP) >= 2 ? CHECKERBOARD.SPACE : '8';
  return d;
}

export function digitsToText(digits) {
  const { single, row8, row9 } = CHECKERBOARD;
  let out = '';
  let figures = false;
  for (let i = 0; i < digits.length; ) {
    if (figures) {
      const pair = digits.slice(i, i + 2);
      i += 2;
      if (pair.length < 2) break;
      if (pair[0] === pair[1]) out += pair[0];
      else figures = false; // "90" (or anything malformed) leaves figures mode
      continue;
    }
    const d = digits[i];
    if (d === '8' || d === '9') {
      if (i + 1 >= digits.length) break; // dangling prefix = padding
      const code = d + digits[i + 1];
      i += 2;
      if (d === '8') out += row8[Number(digits[i - 1])];
      else if (code === CHECKERBOARD.SPACE) out += ' ';
      else if (code === CHECKERBOARD.FIG) figures = true;
      else out += row9[Number(digits[i - 1])] ?? '?';
      continue;
    }
    out += single[Number(d)];
    i += 1;
  }
  return out.replace(/\s+$/, '');
}

export const addMod10 = (a, b) => Array.from(a, (c, i) => (Number(c) + Number(b[i])) % 10).join('');
export const subMod10 = (a, b) => Array.from(a, (c, i) => (Number(c) - Number(b[i]) + 10) % 10).join('');

// ---------- pads ----------

export function pageDigitCount(pad) {
  return pad.groupsPerPage * GROUP;
}

/**
 * Digits of one pad page.
 *  - "random" pads store every page (true one-time pad, generated with crypto.getRandomValues)
 *  - "seeded" pads derive pages from the shared 256-bit secret with HMAC-SHA-256
 *    (compact to share, but strictly a stream cipher rather than an information-theoretic pad)
 */
export async function padPage(pad, secretBytes, page) {
  if (page < 1 || page > pad.pages) throw new Error(`Pad page ${page} does not exist (pad has ${pad.pages}).`);
  const need = pageDigitCount(pad);
  if (pad.type === 'random') {
    const all = pad.digits ?? unpackDigits(pad.packed);
    return all.slice((page - 1) * need, page * need);
  }
  let out = '';
  for (let block = 0; out.length < need; block++) {
    const mac = await hmacSha256(secretBytes, `nss/pad/v1/${page}/${block}`);
    for (const b of mac) {
      if (b < 250) out += String(b % 10); // reject 250..255 to keep digits uniform
      if (out.length === need) break;
    }
  }
  return out;
}

export async function keystream(pad, secretBytes, firstPage, length) {
  let ks = '';
  let p = firstPage;
  while (ks.length < length) ks += await padPage(pad, secretBytes, p++);
  return ks.slice(0, length);
}

export function pagesNeeded(pad, digitLength) {
  return Math.max(1, Math.ceil(digitLength / pageDigitCount(pad)));
}

/** Encrypt text with the pad starting at `page`. Returns the groups to transmit. */
export async function encrypt(pad, secretBytes, page, text) {
  const plain = padToGroups(textToDigits(text));
  if (!plain.length) throw new Error('Nothing to send: the message has no letters or digits.');
  const pages = pagesNeeded(pad, plain.length);
  if (page + pages - 1 > pad.pages) throw new Error('Not enough pad pages left for a message this long.');
  const ks = await keystream(pad, secretBytes, page, plain.length);
  const cipher = addMod10(plain, ks);
  const indicator = String(page).padStart(GROUP, '0');
  return { page, pages, groups: [indicator, ...groupDigits(cipher)], plainDigits: plain };
}

/** Decrypt a list of groups whose first group is the key indicator. */
export async function decrypt(pad, secretBytes, groups) {
  const clean = groups.map((g) => String(g).replace(/\D/g, '')).filter(Boolean);
  if (clean.length < 2) throw new Error('Need the key indicator group plus at least one message group.');
  const page = Number(clean[0]);
  const cipher = clean.slice(1).join('');
  const ks = await keystream(pad, secretBytes, page, cipher.length);
  const plainDigits = subMod10(cipher, ks);
  return { page, pages: pagesNeeded(pad, cipher.length), plainDigits, text: digitsToText(plainDigits) };
}

/** Parse groups typed by a listener: any separators, 5-digit groups. */
export function parseGroups(input) {
  return String(input).split(/[^0-9]+/).filter((g) => g.length > 0);
}
