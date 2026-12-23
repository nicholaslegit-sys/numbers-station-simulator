// Receiver audio: band noise, fading, crackle, heterodyne whistle, and the
// signal: recordings, streams, tones and Morse, and voices cut from real
// stations (core/voices.js). Languages without a real voice fall back to the
// browser's speech, which can't be routed through Web Audio, so there only its
// volume follows the receiver.

import { LANGS, morseElements, morseUnitMs, POLYTONE_HZ, T } from './core/formats.js';
import { VOICES, TUNES, spoken } from './core/voices.js';
import { now } from './store.js';

const WARM_MS = 3200; // how long the valves take to warm up
const TONE_COLD = 350, TONE_WARM = 12000; // Hz: the valves' treble, cold and warm

const hasSpeech = typeof speechSynthesis !== 'undefined';

function pinkNoise(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  return buf;
}

function crackleBuffer(ctx) {
  const len = Math.floor(ctx.sampleRate * 0.03);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len / 6));
  return buf;
}

const FEMALE = /female|samantha|victoria|karen|moira|tessa|fiona|serena|kate|susan|zira|hazel|milena|katya|irina|anna|helena|monica|paulina|marisol|zuzana|zosia|ting-?ting|mei-?jia|sin-?ji|yuna|amelie|sara|alice|ellen|ioana|lekha|veena|kyoko|joana|luciana|catherine|nora|martha/i;
const MALE = /\bmale|daniel|alex\b|fred|oliver|arthur|yuri|pavel|maxim|markus|jorge|diego|juan|carlos|david|george|james|rishi|thomas|aaron|reed|eddy|rocko|ralph|lee|tom\b|xander|jacques|eddie|grandpa/i;

export function voicesFor(lang) {
  if (!hasSpeech) return [];
  return speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(lang));
}

export function pickVoice(lang, gender, overrides = {}) {
  if (!hasSpeech) return null;
  const all = speechSynthesis.getVoices();
  if (overrides[lang]) {
    const v = all.find((x) => x.voiceURI === overrides[lang]);
    if (v) return v;
  }
  const cands = voicesFor(lang);
  if (!cands.length) return null;
  const region = (LANGS[lang]?.tts || '').toLowerCase();
  const score = (v) => {
    let s = 0;
    const female = FEMALE.test(v.name);
    const male = !female && MALE.test(v.name);
    if (gender === 'female' && female) s += 4;
    if (gender === 'male' && male) s += 4;
    if (v.lang.toLowerCase().replace('_', '-') === region) s += 2;
    if (v.localService) s += 1;
    if (/novelty|bells|bubbles|whisper|zarvox|trinoids|cellos|organ|bad news|good news|jester|superstar|boing|wobble/i.test(v.name)) s -= 10;
    return s;
  };
  return cands.slice().sort((a, b) => score(b) - score(a))[0];
}

export class Radio {
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.on = false;
    this.strength = 0;     // 0..1 how well tuned to the current station
    this.detune = 0;       // kHz off the station
    this.fade = 1;         // slow fading (QSB)
    this.activeNodes = new Set();
    this.speechLang = null;
    this.onVoiceFallback = null;
    this.onStreamError = null;
    this.streamUrl = null;    // a broadcaster's internet stream, mixed into the static
    this.cooling = 0;         // the timer of a switch-off that is still fading out
    this.epoch = 0;           // goes up when the sound is cut, so late loads stay silent
    this.clips = new Map();   // recording url -> promise of its cuts
  }

  async powerOn() {
    if (!this.ctx) { this.build(); await this.loadDemod(); }
    clearTimeout(this.cooling);
    this.cooling = 0;
    await this.ctx.resume();
    this.on = true;
    this.warmStart = performance.now();
    // iOS/Safari only allow speech that starts inside a tap; prime it now.
    if (hasSpeech) {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      speechSynthesis.speak(u);
    }
    this.applyLevels();
  }

  powerOff() {
    this.on = false;
    if (!this.ctx) return;
    // the valves cool: the sound dulls and dies away over a second or so
    const t = this.ctx.currentTime;
    for (const [p, v, tc] of [[this.master.gain, 0, 0.32], [this.tone.frequency, 200, 0.25]]) {
      p.cancelScheduledValues(t);
      p.setValueAtTime(p.value, t);
      p.setTargetAtTime(v, t, tc);
    }
    clearTimeout(this.cooling);
    this.cooling = setTimeout(() => {
      this.cooling = 0;
      this.setStream(null);
      this.silence();
      this.ctx.suspend();
    }, 1500);
  }

  build() {
    const ctx = (this.ctx = new (window.AudioContext || window.webkitAudioContext)());
    this.master = ctx.createGain();
    // the valves: dull while they warm, open once warm, dull again as they cool
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.Q.value = 0.5;
    this.tone.frequency.value = TONE_COLD;
    this.master.connect(this.tone).connect(ctx.destination);

    // band noise
    const src = ctx.createBufferSource();
    src.buffer = pinkNoise(ctx, 5);
    src.loop = true;
    const nbp = ctx.createBiquadFilter();
    nbp.type = 'bandpass'; nbp.frequency.value = 1400; nbp.Q.value = 0.45;
    this.noiseGain = ctx.createGain();
    src.connect(nbp).connect(this.noiseGain).connect(this.master);
    src.start();

    // signal bus -> demodulator -> receiver filter
    this.sigGain = ctx.createGain();
    this.streamGain = ctx.createGain();
    this.streamGain.gain.value = 0;
    this.bus = ctx.createGain();
    this.sigGain.connect(this.bus);
    this.streamGain.connect(this.bus);
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 280;
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 3200;
    this.bus.connect(this.hp).connect(this.lp).connect(this.master);

    // a real receiver's audio (KiwiSDR), already full of real noise
    this.liveGain = ctx.createGain();
    this.liveGain.gain.value = 0;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.liveGain.connect(this.analyser);
    this.liveGain.connect(this.master);
    this.liveT = 0;

    // heterodyne whistle when slightly off-tune
    this.het = ctx.createOscillator();
    this.het.type = 'sine';
    this.hetGain = ctx.createGain();
    this.hetGain.gain.value = 0;
    this.het.connect(this.hetGain).connect(this.master);
    this.het.start();

    this.crackle = crackleBuffer(ctx);
    this.loop = setInterval(() => this.tick(), 200);
  }

  /** The sideband demodulator. Without AudioWorklet (old browsers) the bus stays a plain AM receiver. */
  async loadDemod() {
    try {
      await this.ctx.audioWorklet.addModule(new URL('./demod.worklet.js', import.meta.url));
      this.demod = new AudioWorkletNode(this.ctx, 'demod');
      this.bus.disconnect();
      this.bus.connect(this.demod).connect(this.hp);
    } catch (err) {
      console.warn('No sideband demodulator:', err);
    }
  }

  /** Valves take a few seconds to warm up: 0 when switched off, 1 once the set is warm. */
  warmth() {
    if (!this.on) return 0;
    return Math.min(1, (performance.now() - (this.warmStart || 0)) / WARM_MS) ** 1.6;
  }

  /** d: what the demodulator does with the tuned station (core/demod.js); cw: the narrow CW filter. */
  setDemod(d, cw) {
    this.dm = d;
    this.cw = cw;
    if (this.on) this.applyLevels();
  }

  tick() {
    if (!this.on) return;
    // random-walk fading
    if (this.settings.fading) {
      this.fade += (Math.random() - 0.5) * 0.12;
      this.fade = Math.min(1, Math.max(0.3, this.fade + (0.75 - this.fade) * 0.02));
    } else this.fade = 1;
    this.applyLevels();
    // static crashes
    if (!this.live && Math.random() < 0.25 * this.settings.noise) {
      const s = this.ctx.createBufferSource();
      s.buffer = this.crackle;
      const g = this.ctx.createGain();
      g.gain.value = 0.15 + Math.random() * 0.5 * this.settings.noise;
      s.connect(g).connect(this.master);
      s.start(this.ctx.currentTime + Math.random() * 0.2);
    }
  }

  applyLevels() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const live = !!this.live;
    const dm = this.dm || { kind: 'pass', shift: 0, gain: 1, whistle: 0 };
    const sig = live ? 0 : this.strength * this.fade * dm.gain;
    const left = (WARM_MS - (performance.now() - (this.warmStart || 0))) / 1000;
    if (!this.on) {
      // switched off: powerOff is fading the sound out, leave it be
    } else if (left > 0.05) { // still warming: sound and treble come up on the audio clock
      const k = Math.max(0, 1 - left * 1000 / WARM_MS);
      for (const p of [this.master.gain, this.tone.frequency]) { p.cancelScheduledValues(t); }
      this.master.gain.setValueAtTime(this.settings.volume * k, t);
      this.master.gain.linearRampToValueAtTime(this.settings.volume, t + left);
      this.tone.frequency.setValueAtTime(TONE_COLD * (TONE_WARM / TONE_COLD) ** k, t);
      this.tone.frequency.exponentialRampToValueAtTime(TONE_WARM, t + left);
    } else {
      this.master.gain.setTargetAtTime(this.settings.volume, t, 0.05);
      this.tone.frequency.setTargetAtTime(TONE_WARM, t, 0.1);
    }
    // Weak signal = the receiver's AGC brings the noise up.
    this.noiseGain.gain.setTargetAtTime(live ? 0 : this.settings.noise * (1.15 - 0.6 * sig), t, 0.2);
    this.sigGain.gain.setTargetAtTime(0.5 * sig, t, 0.15);
    this.streamGain.gain.setTargetAtTime(this.streamUrl ? 0.95 * sig : 0, t, 0.15);
    this.liveGain.gain.setTargetAtTime(live ? 1 : 0, t, 0.05);
    // a carrier inside the sideband filter beats against the receiver's oscillator
    const whistle = !live && this.strength > 0 && dm.whistle ? Math.min(0.06, 0.08 * this.strength * this.fade) : 0;
    this.hetGain.gain.setTargetAtTime(whistle, t, 0.08);
    if (dm.whistle) this.het.frequency.setTargetAtTime(dm.whistle, t, 0.03);
    if (this.demod) {
      this.demod.parameters.get('mode').value = { pass: 0, shift: 1, invert: 2, envelope: 3 }[dm.kind] ?? 0;
      this.demod.parameters.get('shift').value = dm.shift;
    }
    this.hp.frequency.setTargetAtTime(this.cw ? 450 : 280, t, 0.02);
    this.lp.frequency.setTargetAtTime(this.cw ? 950 : 3200, t, 0.02);
  }

  setTuning(strength, detune) {
    this.strength = strength;
    this.detune = detune;
    if (this.on) this.applyLevels();
  }

  /**
   * Play a broadcaster's stream (or nothing). It goes through the same AM
   * filter and fading as the signal, so it sounds like it came off the air.
   * The streams send CORS headers, which Web Audio needs to hear them.
   */
  async setStream(b) {
    if (this.cooling) return; // switched off: whatever was playing dies away with the valves
    const url = (this.on && !this.live && b?.stream) || null;
    if (url === this.streamUrl) return;
    this.streamUrl = url;
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    if (this.streamEl) { this.streamEl.pause(); this.streamEl.removeAttribute('src'); this.streamEl.load(); }
    if (!url) return;
    if (!this.streamEl) {
      this.streamEl = new Audio();
      this.streamEl.crossOrigin = 'anonymous';
      this.ctx.createMediaElementSource(this.streamEl).connect(this.streamGain);
    }
    const el = this.streamEl;
    el.loop = !!b.loop; // closed stations: a short archive clip, over and over
    // a numbers station's recording runs with its slot, so retuning lands part-way through
    el.onloadedmetadata = b.start == null ? null : () => {
      if (this.streamUrl === url && Number.isFinite(el.duration)) el.currentTime = ((now() - b.start) / 1000) % el.duration;
    };
    el.onerror = () => { if (this.streamUrl === url) this.onStreamError?.(b); };
    try {
      if (b.streamType === 'hls' && !el.canPlayType('application/vnd.apple.mpegurl')) {
        const { default: Hls } = await import('https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.mjs');
        if (this.streamUrl !== url) return;
        if (!Hls.isSupported()) throw new Error('HLS is not supported in this browser');
        this.hls = new Hls({ lowLatencyMode: false });
        this.hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal && this.streamUrl === url) this.onStreamError?.(b); });
        this.hls.loadSource(url);
        this.hls.attachMedia(el);
      } else {
        el.src = url;
      }
      await el.play();
    } catch (err) {
      if (this.streamUrl === url && err.name !== 'AbortError') this.onStreamError?.(b, err);
    }
    this.applyLevels();
  }

  /** Switch between the simulator and a real receiver's audio. */
  setLive(on) {
    this.live = on;
    if (on) { this.setStream(null); this.silence(); }
    this.liveT = 0;
    this.applyLevels();
  }

  /** Queue one block of real-receiver audio, with a quarter-second jitter buffer. */
  playLive(pcm, rate) {
    if (!this.ctx || !this.on) return;
    const b = this.ctx.createBuffer(1, pcm.length, rate);
    b.copyToChannel(pcm, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = b;
    src.connect(this.liveGain);
    const t = this.ctx.currentTime;
    // ponytail: restart the buffer on underrun or drift, no resampling; an AudioWorklet ring buffer if clicks matter
    if (this.liveT < t + 0.03 || this.liveT > t + 1.5) this.liveT = t + 0.25;
    src.start(this.liveT);
    this.liveT += b.duration;
  }

  /** The browser's own voice can't be filtered or garbled, so it is only as loud as it is clear. */
  speechVolume() {
    const clarity = this.dm ? this.dm.clarity ?? 1 : 1;
    return Math.max(0, Math.min(1, this.settings.volume * this.strength * (0.55 + 0.45 * this.fade) * clarity * this.warmth()));
  }

  /** Decode a recording once and keep only the cuts we use of it. */
  loadCuts(bank) {
    if (!this.clips.has(bank.url)) {
      const p = fetch(bank.url).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
        .then((a) => this.ctx.decodeAudioData(a))
        .then((buf) => Object.fromEntries(Object.entries(bank.cuts).map(([key, [start, len]]) => {
          const from = Math.floor(start * buf.sampleRate);
          const cut = this.ctx.createBuffer(1, Math.ceil(len * buf.sampleRate), buf.sampleRate);
          cut.copyToChannel(buf.getChannelData(0).subarray(from, from + cut.length), 0);
          return [key, cut];
        })));
      p.catch(() => this.clips.delete(bank.url)); // offline: try again next time
      this.clips.set(bank.url, p);
    }
    return this.clips.get(bank.url);
  }

  /** Play cuts [[key, seconds], ...] of a recording as a signal; what is already past is skipped. */
  async playCuts(bank, list, lateMs = 0) {
    const epoch = this.epoch;
    const began = performance.now() - lateMs;
    let cuts;
    try { cuts = await this.loadCuts(bank); } catch (err) { console.warn('Voice not loaded:', err); return; }
    if (!this.on || epoch !== this.epoch) return;
    const t0 = this.ctx.currentTime + 0.03 - (performance.now() - began) / 1000;
    for (const [key, at] of list) {
      const buf = cuts[key];
      const skip = Math.max(0, this.ctx.currentTime - (t0 + at));
      if (skip > buf.duration - 0.05) continue;
      const src = this.ctx.createBufferSource();
      const g = this.ctx.createGain();
      const start = t0 + at + skip;
      const end = t0 + at + buf.duration;
      src.buffer = buf;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(1.9, start + 0.01); // as loud as a recording through streamGain
      g.gain.setValueAtTime(1.9, Math.max(start + 0.01, end - 0.03));
      g.gain.linearRampToValueAtTime(0, end);
      src.connect(g).connect(this.sigGain);
      src.start(start, skip);
      this.activeNodes.add(src);
      src.onended = () => this.activeNodes.delete(src);
    }
  }

  silence() {
    this.epoch++;
    if (hasSpeech) speechSynthesis.cancel();
    for (const n of this.activeNodes) { try { n.stop(); } catch { /* already stopped */ } }
    this.activeNodes.clear();
  }

  // ---- event renderers ----
  /** Sound one event of a script. Returns false for a word this voice never says. */
  fire(ev, lateMs = 0) {
    if (!this.on || !this.ctx) return;
    const t0 = this.ctx.currentTime + 0.03;
    switch (ev.kind) {
      case 'say': return this.say(ev, lateMs);
      case 'morse': return this.morse(ev.text, ev.wpm, t0);
      case 'tones': return this.tones(ev.digits, t0);
      case 'fsk': return this.fsk(ev.digits, t0);
      case 'interval': return this.interval(ev.style, (ev.d - lateMs) / 1000, t0);
      case 'marker': return this.marker(ev.style, t0);
      default:
    }
  }

  say(ev, lateMs) {
    const lang = ev.lang || 'en';
    const L = LANGS[lang] || LANGS.en;
    // Garbled, nobody can tell the language: a real voice through the wrong sideband does for all of them.
    const garbled = (this.dm?.clarity ?? 1) < 0.5;
    const v = lang === 'en' || garbled ? null : pickVoice(lang, this.voiceGender, this.settings.voices);
    if (!v) {
      // English is a real station's voice, and stands in for languages this browser can't speak.
      if (lang !== 'en' && !garbled) this.onVoiceFallback?.(lang);
      const own = VOICES[this.voiceGender === 'male' ? 'male' : 'female'];
      const word = ['attention', 'message', 'repeat', 'end', 'nothing'].find((k) => L[k] === ev.text);
      const list = spoken(word || ev.text, own);
      if (!list.length) return false;
      this.playCuts(own, list, lateMs);
      return;
    }
    if (speechSynthesis.speaking) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(ev.say || ev.text);
    u.lang = L.tts;
    u.voice = v;
    u.rate = this.settings.speechRate;
    u.pitch = this.voiceGender === 'male' && FEMALE.test(v.name) ? 0.7 : 1;
    u.volume = this.speechVolume();
    speechSynthesis.speak(u);
  }

  tone(freq, start, dur, type = 'sine', level = 0.5, attack = 0.005) {
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(level, start + attack);
    g.gain.setValueAtTime(level, Math.max(start + attack, start + dur - 0.01));
    g.gain.linearRampToValueAtTime(0, start + dur);
    o.connect(g).connect(this.sigGain);
    o.start(start);
    o.stop(start + dur + 0.02);
    this.activeNodes.add(o);
    o.onended = () => this.activeNodes.delete(o);
    return o;
  }

  morse(text, wpm, t0) {
    const unit = morseUnitMs(wpm) / 1000;
    let t = t0;
    for (const [on, units] of morseElements(text)) {
      if (on) this.tone(760, t, units * unit, 'sine', 0.55);
      t += units * unit;
    }
  }

  tones(digits, t0) {
    let t = t0;
    for (const d of digits) {
      this.tone(POLYTONE_HZ[Number(d)] || 800, t, T.toneMs / 1000, 'sine', 0.45, 0.01);
      t += (T.toneMs + T.toneGap) / 1000;
    }
  }

  /** RTTY-style two-tone keying: start bit, 5 data bits, 1.5 stop bits per character. */
  fsk(digits, t0) {
    const bit = 0.022;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sine';
    let t = t0;
    for (const ch of digits) {
      const code = (Number(ch) * 7 + 11) & 31;
      const bits = [0, ...[0, 1, 2, 3, 4].map((i) => (code >> i) & 1), 1, 1];
      for (const b of bits) { o.frequency.setValueAtTime(b ? 2125 : 2295, t); t += bit; }
    }
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.35, t0 + 0.005);
    g.gain.setValueAtTime(0.35, t - 0.005);
    g.gain.linearRampToValueAtTime(0, t);
    o.connect(g).connect(this.sigGain);
    o.start(t0);
    o.stop(t + 0.02);
    this.activeNodes.add(o);
    o.onended = () => this.activeNodes.delete(o);
  }

  interval(style, seconds, t0) {
    if (style !== 'sweep') {
      this.playCuts(TUNES[style] || TUNES.musicbox, [['tune', 0]], T.interval - seconds * 1000);
      return;
    }
    const end = t0 + Math.max(0, seconds);
    for (let t = t0; t < end - 1; t += 2) {
      const o = this.tone(500, t, 1.6, 'sine', 0.35, 0.05);
      o.frequency.setValueAtTime(500, t);
      o.frequency.linearRampToValueAtTime(1500, t + 1.6);
    }
  }

  marker(style, t0) {
    if (style === 'buzzer') {
      const o = this.tone(118, t0, 1.1, 'sawtooth', 0.42, 0.02);
      o.frequency.setValueAtTime(118, t0);
    } else if (style === 'pip') {
      this.tone(1000, t0, 0.12, 'sine', 0.5);
      this.tone(1000, t0 + 0.25, 0.12, 'sine', 0.5);
    } else {
      const o = this.tone(820, t0, 0.5, 'square', 0.18, 0.02);
      o.frequency.setValueAtTime(760, t0);
      o.frequency.linearRampToValueAtTime(980, t0 + 0.25);
      o.frequency.linearRampToValueAtTime(760, t0 + 0.5);
    }
  }
}

/** Follows the script of the transmission you are tuned to, in real time. */
export class Player {
  constructor(radio, hooks = {}) {
    this.radio = radio;
    this.hooks = hooks;
    this.cur = null;
    this.timer = null;
  }

  get current() {
    return this.cur;
  }

  set(tx) {
    if (tx && this.cur && tx.key === this.cur.tx.key) return;
    this.stop();
    if (!tx) return;
    const offset = now() - tx.start;
    const evs = tx.script.events;
    let i = 0;
    while (i < evs.length && evs[i].t + evs[i].d <= offset) i++;
    this.cur = { tx, next: i, joinedAt: offset, heardFrom: offset, firstIndex: i };
    this.radio.voiceGender = tx.voice || 'female';
    this.hooks.onStart?.(this.cur);
    this.timer = setInterval(() => this.tick(), 80);
    this.tick();
  }

  tick() {
    const c = this.cur;
    if (!c) return;
    const offset = now() - c.tx.start;
    const evs = c.tx.script.events;
    while (c.next < evs.length && evs[c.next].t <= offset) {
      const ev = evs[c.next++];
      const late = offset - ev.t;
      const sustained = ev.kind === 'interval' || ev.kind === 'marker';
      let missed = !this.radio.on || (!sustained && late > 450);
      // a real recording makes its own sound; and some voices leave out words the script has
      if (!missed && !c.tx.recording && this.radio.fire(ev, late) === false) missed = true;
      this.hooks.onEvent?.(ev, { missed, offset });
    }
    if (offset >= c.tx.script.duration) {
      const done = this.cur;
      this.stop(true);
      this.hooks.onEnd?.(done, true);
    }
  }

  /** Which kind of sound is on air right now (for the waterfall). */
  activity() {
    const c = this.cur;
    if (!c) return null;
    const offset = now() - c.tx.start;
    const evs = c.tx.script.events;
    const ev = evs[Math.max(0, c.next - 1)];
    if (!ev) return null;
    const into = offset - ev.t;
    let busy = into < ev.d * 0.8;
    if (ev.kind === 'marker') busy = into < (ev.style === 'buzzer' ? 1100 : 500);
    return { kind: ev.kind, busy };
  }

  stop(ended = false) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.cur && !ended) this.hooks.onEnd?.(this.cur, false);
    this.cur = null;
    this.radio.silence();
  }
}
