// KiwiSDR audio client: the SND stream of KiwiSDR firmware v1.9, as its own
// web UI and kiwiclient use it (github.com/jks-prv/KiwiSDR, rx/rx_sound*.cpp).
//
// From an https page this only reaches receivers behind a TLS proxy (wss://);
// most KiwiSDRs speak plain ws://, which browsers block there as mixed content.
// Operators can refuse apps other than their own page: such a receiver sends
// "too_busy" about 10 s in. That is their choice, and we just report it.

// Kiwi UI default passbands, Hz
export const PASSBANDS = {
  am: [-4900, 4900], amn: [-2500, 2500], sam: [-4900, 4900],
  lsb: [-2700, -300], usb: [300, 2700], cw: [300, 700], cwn: [470, 530], nbfm: [-6000, 6000],
};

const FATAL = new Set(['too_busy', 'redirect', 'down', 'monitor', 'inactivity_timeout', 'ip_limit',
  'password_timeout', 'exclusive_use', 'wb_only', 'kiwi_kick']);

/** SND frame: "SND" | flags u8 | seq u32 LE | smeter u16 BE | [10 GPS bytes if stereo] | int16 samples */
export function decodeSnd(buf) {
  const dv = new DataView(buf);
  const flags = dv.getUint8(3);
  const stereo = !!(flags & 0x08);
  const off = stereo ? 20 : 10;
  const out = { flags, seq: dv.getUint32(4, true), dBm: dv.getUint16(8, false) / 10 - 127, stereo, pcm: null };
  if (flags & 0x10) return out; // ADPCM-compressed; we ask for compression=0
  const le = !!(flags & 0x80);
  const n = (buf.byteLength - off) >> 1;
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) pcm[i] = dv.getInt16(off + 2 * i, le) / 32768;
  out.pcm = pcm;
  return out;
}

/** Schedule mode ("USB", "CW", "USB/AM", "FSK"...) to a Kiwi demodulator. */
export function kiwiMode(mode) {
  const m = String(mode || '').toLowerCase();
  if (m.includes('cw') || m.includes('morse')) return 'cw';
  if (m.includes('lsb')) return 'lsb';
  if (m === 'usb' || /fsk|rtty|psk|mfsk|olivia|mt63/.test(m)) return 'usb';
  return 'am';
}

/** "https://sdr.example.org/", "kiwi.example.org:8073", "1.2.3.4" -> { host, port, secure } */
export function parseReceiverUrl(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `http://${s}`);
    if (!/^(https?|wss?):$/.test(u.protocol) || !u.hostname) return null;
    const secure = u.protocol === 'https:' || u.protocol === 'wss:' || u.port === '443';
    const port = Number(u.port) || (secure ? 443 : /^https?:\/\//i.test(s) && !u.port ? 80 : 8073);
    return { host: u.hostname, port, secure };
  } catch {
    return null;
  }
}

/** The receiver's own web page, tuned: ?f=<kHz><mode> */
export function kiwiPageUrl({ host, port, secure }, freqKHz, mode = 'am') {
  const dflt = secure ? 443 : 80;
  return `${secure ? 'https' : 'http'}://${host}${port === dflt ? '' : `:${port}`}/?f=${freqKHz}${mode}`;
}

/**
 * Connect and stream audio. onAudio(frame, sampleRate) gets every SND frame;
 * onMsg(key, value) gets the messages that end the session.
 */
export function kiwiConnect({ host, port, secure, freqKHz, mode = 'am', user = 'numbers-station-simulator', onReady, onAudio, onMsg, onClose }) {
  const ws = new WebSocket(`${secure ? 'wss' : 'ws'}://${host}:${port}/ws/kiwi/${Date.now()}/SND`);
  ws.binaryType = 'arraybuffer';
  const st = { sampleRate: 12000, foff: 0, freqKHz, mode, ka: 0, ready: false };
  const send = (s) => ws.readyState === WebSocket.OPEN && ws.send(s);

  function tune(fKHz = st.freqKHz, m = st.mode) {
    st.freqKHz = fKHz; st.mode = m;
    if (!st.ready) return; // anything but auth/keepalive before auth gets you kicked
    const [lo, hi] = PASSBANDS[m] || PASSBANDS.am;
    let car = fKHz - st.foff;                                // baseband kHz
    if (m === 'cw' || m === 'cwn') car -= (lo + hi) / 2000;  // the UI shows the CW tone, not the carrier
    send(`SET mod=${m} low_cut=${lo} high_cut=${hi} freq=${car.toFixed(3)}`);
  }

  ws.onopen = () => {
    send('SET auth t=kiwi p=#');
    st.ka = setInterval(() => send('SET keepalive'), 5000);
  };
  ws.onmessage = ({ data }) => {
    if (typeof data === 'string') return;
    const u8 = new Uint8Array(data);
    const tag = String.fromCharCode(u8[0], u8[1], u8[2]);
    if (tag === 'SND') { onAudio?.(decodeSnd(data), st.sampleRate); return; }
    if (tag !== 'MSG') return;
    for (const kv of new TextDecoder().decode(u8.subarray(4)).split(' ')) {
      const i = kv.indexOf('=');
      const k = i < 0 ? kv : kv.slice(0, i);
      const v = i < 0 ? '' : kv.slice(i + 1);
      if (k === 'sample_rate') st.sampleRate = parseFloat(v) || st.sampleRate;
      else if (k === 'freq_offset') st.foff = parseFloat(v) || 0;
      else if (k === 'audio_rate') {
        // only sent once auth has succeeded: set the channel up now
        st.ready = true;
        send(`SET AR OK in=${v} out=48000`);
        tune();
        send('SET agc=1 hang=0 thresh=-100 slope=6 decay=1000 manGain=50');
        send('SET compression=0');
        send(`SET ident_user=${encodeURIComponent(user)}`);
        onReady?.(st.sampleRate);
      } else if ((k === 'badp' && v !== '0') || FATAL.has(k)) {
        let val = v;
        try { val = decodeURIComponent(v); } catch { /* keep raw */ }
        onMsg?.(k, val);
        ws.close();
      }
    }
  };
  ws.onerror = () => onMsg?.('error', '');
  ws.onclose = (e) => { clearInterval(st.ka); onClose?.(e); };
  return { tune, close: () => ws.close(), get sampleRate() { return st.sampleRate; } };
}

/** Mono float PCM chunks to a 16-bit WAV file. */
export function wavBlob(chunks, rate) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  const r = Math.round(rate);
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, r, true); dv.setUint32(28, r * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) dv.setInt16(o, Math.max(-32768, Math.min(32767, Math.round(c[i] * 32767))), true);
  return new Blob([buf], { type: 'audio/wav' });
}

/** dBm to S-units (S9 = -73 dBm, 6 dB per unit). */
export const sUnits = (dBm) => Math.max(0, Math.min(9, 9 + (dBm + 73) / 6));
