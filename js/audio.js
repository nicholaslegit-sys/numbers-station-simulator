// Receiver audio: band noise, fading, crackle, heterodyne whistle, and the
// signal, which is always a real recording: a station's own, a broadcaster's
// stream, or voices, Morse and data tones cut from them (core/voices.js).

import { LANGS, morseChars } from './core/formats.js';
import { VOICES, TUNES, KEYS, spoken, toned, printed } from './core/voices.js';
import { now } from './store.js';

const WARM_MS = 3200; // how long the valves take to warm up
const TONE_COLD = 350, TONE_WARM = 12000; // Hz: the valves' treble, cold and warm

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

export class Radio {
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.on = false;
    this.strength = 0;     // 0..1 how well tuned to the current station
    this.detune = 0;       // kHz off the station
    this.fade = 1;         // slow fading (QSB)
    this.activeNodes = new Set();
    this.onStreamError = null;
    this.streamUrl = null;    // a broadcaster's internet stream, mixed into the static
    this.cooling = 0;         // the timer of a switch-off that is still fading out
    this.epoch = 0;           // goes up when the sound is cut, so late loads stay silent
    this.clips = new Map();   // bank of cuts -> promise of their sound
  }

  async powerOn() {
    if (!this.ctx) { this.build(); await this.loadDemod(); }
    clearTimeout(this.cooling);
    this.cooling = 0;
    await this.ctx.resume();
    this.on = true;
    this.warmStart = performance.now();
    this.applyLevels();
  }

  powerOff() {
    this.on = false;
    if (!this.ctx) return;
    // the valves cool: the sound dulls and dies away over a second or so
    const t = this.ctx.currentTime;
    for (const [p, v, tc] of [[this.master.gain, 0, 0.32], [this.valves.frequency, 200, 0.25]]) {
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
    this.valves = ctx.createBiquadFilter();
    this.valves.type = 'lowpass';
    this.valves.Q.value = 0.5;
    this.valves.frequency.value = TONE_COLD;
    this.master.connect(this.valves).connect(ctx.destination);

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
      for (const p of [this.master.gain, this.valves.frequency]) { p.cancelScheduledValues(t); }
      this.master.gain.setValueAtTime(this.settings.volume * k, t);
      this.master.gain.linearRampToValueAtTime(this.settings.volume, t + left);
      this.valves.frequency.setValueAtTime(TONE_COLD * (TONE_WARM / TONE_COLD) ** k, t);
      this.valves.frequency.exponentialRampToValueAtTime(TONE_WARM, t + left);
    } else {
      this.master.gain.setTargetAtTime(this.settings.volume, t, 0.05);
      this.valves.frequency.setTargetAtTime(TONE_WARM, t, 0.1);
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

  /** Decode a recording once and keep only the cuts we use of it. */
  loadCuts(bank) {
    if (!this.clips.has(bank)) {
      const p = fetch(bank.url).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
        .then((a) => this.ctx.decodeAudioData(a))
        .then((buf) => Object.fromEntries(Object.entries(bank.cuts).map(([key, [start, len]]) => {
          const from = Math.floor(start * buf.sampleRate);
          const cut = this.ctx.createBuffer(1, Math.ceil(len * buf.sampleRate), buf.sampleRate);
          cut.copyToChannel(buf.getChannelData(0).subarray(from, from + cut.length), 0);
          return [key, cut];
        })));
      p.catch(() => this.clips.delete(bank)); // offline: try again next time
      this.clips.set(bank, p);
    }
    return this.clips.get(bank);
  }

  /** Play cuts [[key, seconds, from, length], ...] of a recording as a signal; what is already past is skipped. */
  async playCuts(bank, list, lateMs = 0) {
    const epoch = this.epoch;
    const began = performance.now() - lateMs;
    let cuts;
    try { cuts = await this.loadCuts(bank); } catch (err) { console.warn('Voice not loaded:', err); return; }
    if (!this.on || epoch !== this.epoch) return;
    const t0 = this.ctx.currentTime + 0.03 - (performance.now() - began) / 1000;
    for (const [key, at, from = 0, len] of list) {
      const buf = cuts[key];
      const dur = len ?? buf.duration;
      const skip = Math.max(0, this.ctx.currentTime - (t0 + at));
      if (skip > dur - 0.05) continue;
      const src = this.ctx.createBufferSource();
      const g = this.ctx.createGain();
      const start = t0 + at + skip;
      const end = t0 + at + dur;
      const fade = Math.min(0.03, dur / 8);
      src.buffer = buf;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(1.9, start + 0.01); // as loud as a recording through streamGain
      g.gain.setValueAtTime(1.9, Math.max(start + 0.01, end - fade));
      g.gain.linearRampToValueAtTime(0, end);
      src.connect(g).connect(this.sigGain);
      src.start(start, from + skip, dur - skip);
      this.activeNodes.add(src);
      src.onended = () => this.activeNodes.delete(src);
    }
  }

  silence() {
    this.epoch++;
    for (const n of this.activeNodes) { try { n.stop(); } catch { /* already stopped */ } }
    this.activeNodes.clear();
  }

  // ---- event renderers ----
  /** Sound one event of a script. Returns false for a word this voice never says. */
  fire(ev, lateMs = 0) {
    if (!this.on || !this.ctx) return;
    switch (ev.kind) {
      case 'say': return this.say(ev, lateMs);
      case 'morse': return this.playCuts(KEYS.morse, morseChars(ev.text, ev.wpm), lateMs);
      case 'tones': return this.playCuts(KEYS.tones, toned(ev.digits), lateMs);
      case 'fsk': return this.playCuts(KEYS.fsk, printed(ev.t, ev.d), lateMs);
      case 'interval': { const tune = TUNES[ev.style] || TUNES.musicbox; return this.playCuts(tune, (tune.plays || [0]).map((at) => ['tune', at]), lateMs); }
      default: // a channel marker: those stations always play their own recording
    }
  }

  /** A real station's voice. Words other languages use have a stand-in where the voice says one. */
  say(ev, lateMs) {
    const voice = VOICES[this.voice] || VOICES.female;
    const L = LANGS[ev.lang] || LANGS.en;
    const word = ['attention', 'message', 'repeat', 'end', 'nothing'].find((k) => L[k] === ev.text);
    const list = spoken(word || ev.text, voice);
    return list.length > 0 && this.playCuts(voice, list, lateMs);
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
    this.radio.voice = tx.voice || 'female';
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
