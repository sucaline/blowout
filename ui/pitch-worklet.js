// Pitch shifter used on Linux only. WebKitGTK breaks when preservesPitch is turned off: Web Audio
// keeps getting samples at 1x while the playhead runs at the new speed, so sound and position
// drift apart. There the media element always keeps the pitch (which makes tempo work) and, with
// "Keep pitch" off, this moves the pitch to follow the speed.
//
// It reads a short delay line at `ratio` speed. When the read position runs out of room it jumps
// to the best matching spot (by cross-correlation) and crossfades, so bass notes stay in tune.
// Loaded by tauri-bridge.js as a file and by guest.js from an injected copy.
registerProcessor('blowout-pitch', class extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.size = 16384; // power of two, ~340 ms at 48 kHz
    this.mask = this.size - 1;
    this.ring = [new Float32Array(this.size), new Float32Array(this.size)];
    this.mono = new Float32Array(this.size);
    const ms = (n) => Math.round((n / 1000) * sampleRate);
    this.fade = ms(12);
    this.minJump = ms(12);
    this.maxJump = ms(52); // long enough to hold a whole period down to ~20 Hz
    this.match = ms(25);
    this.w = this.size; // absolute sample counters; masked on access
    this.r = this.w - this.match - this.maxJump;
    this.from = 0; // read position being faded out
    this.fading = 0;
  }

  // Distance d in [minJump, maxJump] where audio at r + dir * d looks most like audio at r.
  bestJump(dir) {
    const { mono, mask } = this;
    const base = Math.floor(this.r);
    const score = (d, step) => {
      let xy = 0, yy = 1e-9;
      for (let i = 0; i < this.match; i += step) {
        const y = mono[(base + dir * d + i) & mask];
        xy += mono[(base + i) & mask] * y;
        yy += y * y;
      }
      return xy / Math.sqrt(yy);
    };
    let best = this.minJump, top = -Infinity;
    for (let d = this.minJump; d <= this.maxJump; d += 8) {
      const s = score(d, 8);
      if (s > top) { top = s; best = d; }
    }
    const mid = best;
    top = -Infinity;
    for (let d = mid - 7; d <= mid + 7; d++) {
      const s = score(d, 2);
      if (s > top) { top = s; best = d; }
    }
    return best;
  }

  read(buf, pos) {
    const i = Math.floor(pos);
    const f = pos - i;
    const m = this.mask;
    const a = buf[(i - 1) & m], b = buf[i & m], c = buf[(i + 1) & m], d = buf[(i + 2) & m];
    // 4-point Hermite
    const c1 = (c - a) / 2, c2 = a - 2.5 * b + 2 * c - d / 2, c3 = (d - a) / 2 + 1.5 * (b - c);
    return ((c3 * f + c2) * f + c1) * f + b;
  }

  process(inputs, outputs, params) {
    const inp = inputs[0];
    const out = outputs[0];
    const n = out[0].length;
    const [ringL, ringR] = this.ring;
    const inL = inp[0], inR = inp[1] || inp[0];
    for (let i = 0; i < n; i++) {
      const p = (this.w + i) & this.mask;
      const l = inL ? inL[i] : 0, r = inR ? inR[i] : 0;
      ringL[p] = l;
      ringR[p] = r;
      this.mono[p] = l + r;
    }
    const near = this.match + 8; // closest the read position may get to the newest sample
    const far = near + this.maxJump + this.fade * 2;
    const ratio = params.ratio[0];
    for (let i = 0; i < n; i++) {
      if (!this.fading) {
        const lag = this.w + i - this.r;
        const dir = lag < near + this.fade * Math.max(0, ratio - 1) ? -1 : lag > far ? 1 : 0;
        if (dir) {
          const d = this.bestJump(dir);
          this.from = this.r;
          this.r += dir * d;
          this.fading = this.fade;
        }
      }
      let l = this.read(ringL, this.r), r = this.read(ringR, this.r);
      if (this.fading) {
        const k = this.fading / this.fade;
        l += (this.read(ringL, this.from) - l) * k;
        r += (this.read(ringR, this.from) - r) * k;
        this.from += ratio;
        this.fading--;
      }
      out[0][i] = l;
      if (out[1]) out[1][i] = r;
      this.r += ratio;
    }
    this.w += n;
    return true;
  }
});
