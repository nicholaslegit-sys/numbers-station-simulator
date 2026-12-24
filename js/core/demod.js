// What a receiver's demodulator makes of a station: how the station's audio
// has to be shifted, inverted or turned into its envelope, how much of it gets
// through the filter, and whether its carrier whistles. Pure, so it's tested.
//
// D is the tuning error in Hz (dial minus station; positive = tuned above).
// The station's audio is the clean baseband of its mode: speech or tones for
// USB/AM/LSB, and a tone for CW, at the pitch it was recorded at.

export const CW_TONE = 1005;     // the recorded Morse: M01 (1010 Hz), M12 (997) and M14 (1003)
const CW_PITCH = 700;            // where a CW receiver puts a zero-beat carrier

/** The parts a mode puts on the air. */
export function emission(mode = 'AM') {
  const m = String(mode).toUpperCase();
  if (m === 'CW' || m === 'MCW') return { cw: true };
  if (m === 'LSB') return { lsb: true };
  if (m === 'USB/AM' || m === 'AME' || m === 'H3E') return { carrier: true, usb: true };
  if (m === 'AM') return { carrier: true, usb: true, lsb: true };
  return { usb: true }; // USB, RTTY and the other data modes sit above a suppressed carrier
}

// Share of a 300–3000 Hz band that lands inside the receiver's passband.
const overlap = (lo, hi, [plo, phi]) => Math.max(0, Math.min(hi, phi) - Math.max(lo, plo)) / 2700;
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/**
 * @returns {{ kind: 'pass'|'shift'|'invert'|'envelope', shift: number, gain: number, whistle: number, clarity: number }}
 *  shift: Hz to move the audio by (invert: f becomes shift - f); whistle: carrier beat in Hz, 0 for none;
 *  clarity: 0..1, whether a listener could copy what's said.
 */
export function demod(stationMode, rxMode, D, tone = CW_TONE) {
  const e = emission(stationMode);
  const rx = String(rxMode || 'AM').toUpperCase();
  const r = (kind, shift, gain, whistle = 0, clarity) => ({ kind, shift, gain: clamp01(gain), whistle, clarity: clamp01(clarity ?? gain) });
  const voiceClarity = (shift) => clamp01(1 - (Math.abs(shift) - 60) / 240); // past ~300 Hz off, speech is gibberish

  if (rx === 'AM') {
    const a = Math.abs(D);
    const falloff = a <= 400 ? 1 : 1 - ((a - 400) / 2600) * 0.85;
    if (e.carrier) return r('pass', 0, falloff, 0, falloff * (a < 1500 ? 1 : 0.4));
    // no carrier: the envelope detector makes a rhythmic mess of SSB and data, and only clicks of Morse
    return r('envelope', 0, e.cw ? 0.5 : 0.8, 0, 0);
  }

  // Single sideband and CW: the receiver puts RF at (dial + offset) onto audio, in a passband.
  const upper = rx !== 'LSB';
  const bfo = rx === 'CW' ? CW_PITCH : 0;
  const band = rx === 'CW' ? [CW_PITCH - 250, CW_PITCH + 250] : [300, 3000];
  const k = upper ? 1 : -1;      // USB/CW: audio = RF - dial (+ bfo); LSB: audio = dial - RF
  const base = -k * D + bfo;     // where the station's carrier frequency lands in the audio
  const inBand = (f) => f >= band[0] - 60 && f <= band[1] + 60;

  if (e.cw) {
    const pitch = base;
    return r('shift', pitch - tone, inBand(pitch) ? 1 : 0, 0, inBand(pitch) ? 1 : 0);
  }
  const whistle = e.carrier && base > 40 && inBand(base) ? base : 0; // a carrier below the dial is outside a USB filter
  // the sideband that comes out the right way up
  const right = upper ? e.usb : e.lsb;
  if (right) {
    const g = overlap(300 + base, 3000 + base, band);
    return r('shift', base, g, whistle, g * voiceClarity(base));
  }
  // only the other sideband: mirrored audio, f -> base - f
  const g = overlap(base - 3000, base - 300, band);
  return r('invert', base, g, whistle, 0);
}
