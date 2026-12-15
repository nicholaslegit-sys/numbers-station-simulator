// The receiver's demodulator, run on the audio thread. A Hilbert filter
// gives the signal's quadrature; with it the audio can be moved up or down in
// pitch (single sideband off tune), mirrored (the wrong sideband), or reduced
// to its envelope (an AM detector on a signal with no carrier).
// mode: 0 pass, 1 shift, 2 invert, 3 envelope.

const N = 127;
const C = (N - 1) / 2;
const h = new Float32Array(N);
for (let i = 0; i < N; i++) {
  const n = i - C;
  const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (N - 1));
  h[i] = n % 2 ? (2 / (Math.PI * n)) * w : 0;
}

class Demod extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'shift', defaultValue: 0, automationRate: 'k-rate' },
      { name: 'mode', defaultValue: 0, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.buf = new Float32Array(2 * N);
    this.pos = 0;
    this.phase = 0;
  }

  process(inputs, outputs, p) {
    const y = outputs[0][0];
    if (!y) return true;
    const x = inputs[0][0];
    const mode = p.mode[0];
    const dphi = (2 * Math.PI * p.shift[0]) / sampleRate;
    const buf = this.buf;
    for (let i = 0; i < y.length; i++) {
      const s = x ? x[i] : 0;
      this.pos = (this.pos + 1) % N;
      buf[this.pos] = s;
      buf[this.pos + N] = s;
      const end = this.pos + N; // newest sample
      const d = buf[end - C];
      if (mode === 0) { y[i] = d; continue; }
      let q = 0;
      for (let k = 0; k < N; k += 2) q += h[k] * buf[end - k];
      if (mode === 3) { y[i] = Math.sqrt(d * d + q * q); continue; }
      this.phase += dphi;
      if (this.phase > Math.PI) this.phase -= 2 * Math.PI;
      else if (this.phase < -Math.PI) this.phase += 2 * Math.PI;
      const c = Math.cos(this.phase);
      const sn = Math.sin(this.phase);
      y[i] = mode === 1 ? d * c - q * sn : d * c + q * sn;
    }
    return true;
  }
}

registerProcessor('demod', Demod);
