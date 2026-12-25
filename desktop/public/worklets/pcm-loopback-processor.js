// Static AudioWorkletProcessor for WASAPI Process Loopback PCM (stereo Float32)
// Ring buffer: 160ms capacity, ~40ms pre-buffer, >120ms overflow drop (scaled by AudioWorkletGlobalScope.sampleRate).

const SR = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48000;
const CAPACITY_FRAMES = Math.round(SR * 0.16); // 160ms
const PREBUFFER_FRAMES = Math.round(SR * 0.04); // 40ms
const OVERFLOW_FRAMES = Math.round(SR * 0.12); // 120ms
const TRIM_TARGET_FRAMES = Math.round(SR * 0.08); // 80ms after overflow drop
const FADE_SAMPLES = Math.max(8, Math.round(SR * 0.00033)); // ~0.33ms micro-fade to prevent clicks on underrun/overflow

class PcmLoopbackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ringL = new Float32Array(CAPACITY_FRAMES);
    this.ringR = new Float32Array(CAPACITY_FRAMES);
    this.readPos = 0;
    this.writePos = 0;
    this.available = 0;
    this.playing = false;
    this.stopped = false;
    this.lastL = 0;
    this.lastR = 0;
    this.fadeFromL = 0;
    this.fadeFromR = 0;
    this.fadeRemaining = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === "stop") {
        this.stopped = true;
        this.available = 0;
        this.playing = false;
        return;
      }

      if (!(msg instanceof Float32Array) || msg.length < 2) {
        return;
      }

      const incomingFrames = msg.length >> 1;
      let wp = this.writePos;
      let rp = this.readPos;
      let avail = this.available;
      const ringL = this.ringL;
      const ringR = this.ringR;

      for (let i = 0; i < incomingFrames; i += 1) {
        const idx = i << 1;
        ringL[wp] = msg[idx];
        ringR[wp] = msg[idx + 1];
        wp += 1;
        if (wp >= CAPACITY_FRAMES) wp = 0;

        if (avail < CAPACITY_FRAMES) {
          avail += 1;
        } else {
          rp += 1;
          if (rp >= CAPACITY_FRAMES) rp = 0;
        }
      }

      // Drop oldest frames when buffered latency exceeds 120ms so drift never accumulates
      if (avail > OVERFLOW_FRAMES) {
        const dropCount = avail - TRIM_TARGET_FRAMES;
        rp = (rp + dropCount) % CAPACITY_FRAMES;
        avail = TRIM_TARGET_FRAMES;
        this.fadeFromL = this.lastL;
        this.fadeFromR = this.lastR;
        this.fadeRemaining = FADE_SAMPLES;
      }

      this.writePos = wp;
      this.readPos = rp;
      this.available = avail;
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) {
      return !this.stopped;
    }

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : outL;
    const blockLen = outL.length;

    if (this.stopped) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return false;
    }

    if (!this.playing) {
      if (this.available >= PREBUFFER_FRAMES) {
        this.playing = true;
        this.fadeFromL = this.lastL;
        this.fadeFromR = this.lastR;
        this.fadeRemaining = FADE_SAMPLES;
      } else {
        this.fillSilenceSmooth(outL, outR, 0, blockLen);
        return true;
      }
    }

    const readable = this.available < blockLen ? this.available : blockLen;
    let rp = this.readPos;
    const ringL = this.ringL;
    const ringR = this.ringR;

    for (let i = 0; i < readable; i += 1) {
      let sampleL = ringL[rp];
      let sampleR = ringR[rp];
      rp += 1;
      if (rp >= CAPACITY_FRAMES) rp = 0;

      if (this.fadeRemaining > 0) {
        const alpha = (FADE_SAMPLES - this.fadeRemaining + 1) / (FADE_SAMPLES + 1);
        sampleL = this.fadeFromL + (sampleL - this.fadeFromL) * alpha;
        sampleR = this.fadeFromR + (sampleR - this.fadeFromR) * alpha;
        this.fadeRemaining -= 1;
      }

      outL[i] = sampleL;
      if (outR !== outL) outR[i] = sampleR;
      this.lastL = sampleL;
      this.lastR = sampleR;
    }

    this.readPos = rp;
    this.available -= readable;

    if (readable < blockLen) {
      // Underrun: smoothly ramp down to 0.0 and re-arm 40ms pre-buffer
      this.fillSilenceSmooth(outL, outR, readable, blockLen);
      this.playing = false;
    }

    return true;
  }

  fillSilenceSmooth(outL, outR, startIdx, endIdx) {
    let l = this.lastL;
    let r = this.lastR;
    for (let i = startIdx; i < endIdx; i += 1) {
      if (Math.abs(l) > 1e-5 || Math.abs(r) > 1e-5) {
        l *= 0.8;
        r *= 0.8;
      } else {
        l = 0;
        r = 0;
      }
      outL[i] = l;
      if (outR !== outL) outR[i] = r;
    }
    this.lastL = l;
    this.lastR = r;
  }
}

registerProcessor("pcm-loopback-processor", PcmLoopbackProcessor);
