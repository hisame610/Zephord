import {
  Track,
  type AudioProcessorOptions,
  type RemoteTrack,
  type TrackProcessor,
} from "livekit-client";

export interface MicProcessorConfig {
  highPassFilter: boolean;
  noiseGateEnabled: boolean;
  voiceThresholdDb: number;
  micGainPercent: number;
  limiterEnabled: boolean;
  onSpeakingChange?: (speaking: boolean) => void;
}

export function computeRmsDb(samples: Float32Array): number {
  if (samples.length === 0) return -100;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  if (rms <= 0.00001) return -100;
  const db = 20 * Math.log10(rms);
  return Math.max(-100, Math.min(0, db));
}

export class ZephordMicProcessor
  implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>
{
  name = "zephord-mic-dsp";
  processedTrack?: MediaStreamTrack;

  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highPassNode: BiquadFilterNode | null = null;
  private micGainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private gateGainNode: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;
  private timerId: number | null = null;
  private sampleBuffer: Float32Array<ArrayBuffer> | null = null;
  private lastAboveThresholdAt = 0;
  private gateOpen = true;
  private lastReportedSpeaking = false;
  private config: MicProcessorConfig;

  constructor(config: MicProcessorConfig) {
    this.config = { ...config };
  }

  private applyGainAndLimiter(ctx: AudioContext): void {
    const gainVal = Math.max(50, Math.min(200, this.config.micGainPercent)) / 100;
    if (this.micGainNode) {
      this.micGainNode.gain.setTargetAtTime(gainVal, ctx.currentTime, 0.015);
    }
    if (this.limiterNode) {
      if (this.config.limiterEnabled) {
        this.limiterNode.threshold.setValueAtTime(-6, ctx.currentTime);
        this.limiterNode.knee.setValueAtTime(6, ctx.currentTime);
        this.limiterNode.ratio.setValueAtTime(12, ctx.currentTime);
        this.limiterNode.attack.setValueAtTime(0.003, ctx.currentTime);
        this.limiterNode.release.setValueAtTime(0.15, ctx.currentTime);
      } else {
        this.limiterNode.threshold.setValueAtTime(0, ctx.currentTime);
        this.limiterNode.ratio.setValueAtTime(1, ctx.currentTime);
      }
    }
  }

  updateConfig(next: Partial<MicProcessorConfig>): void {
    this.config = { ...this.config, ...next };
    if (this.audioCtx) {
      if (this.highPassNode) {
        this.highPassNode.frequency.setValueAtTime(
          this.config.highPassFilter ? 85 : 10,
          this.audioCtx.currentTime,
        );
      }
      this.applyGainAndLimiter(this.audioCtx);
      if (!this.config.noiseGateEnabled && this.gateGainNode) {
        this.gateOpen = true;
        this.gateGainNode.gain.setTargetAtTime(
          1,
          this.audioCtx.currentTime,
          0.015,
        );
      }
    }
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    await this.destroy();

    const ctx = opts.audioContext;
    this.audioCtx = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }

    const stream = new MediaStream([opts.track]);
    const source = ctx.createMediaStreamSource(stream);

    const highPass = ctx.createBiquadFilter();
    highPass.type = "highpass";
    highPass.frequency.value = this.config.highPassFilter ? 85 : 10;
    highPass.Q.value = 0.707;

    const micGain = ctx.createGain();
    micGain.gain.value =
      Math.max(50, Math.min(200, this.config.micGainPercent)) / 100;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;

    const gateGain = ctx.createGain();
    gateGain.gain.value = 1;

    const limiter = ctx.createDynamicsCompressor();
    const destination = ctx.createMediaStreamDestination();

    source.connect(highPass);
    highPass.connect(micGain);
    micGain.connect(analyser);
    analyser.connect(gateGain);
    gateGain.connect(limiter);
    limiter.connect(destination);

    this.sourceNode = source;
    this.highPassNode = highPass;
    this.micGainNode = micGain;
    this.analyserNode = analyser;
    this.gateGainNode = gateGain;
    this.limiterNode = limiter;
    this.destinationNode = destination;
    this.applyGainAndLimiter(ctx);

    this.processedTrack = destination.stream.getAudioTracks()[0];
    this.sampleBuffer = new Float32Array(
      new ArrayBuffer(analyser.fftSize * 4),
    );
    this.lastAboveThresholdAt = performance.now();
    this.gateOpen = !this.config.noiseGateEnabled;
    this.lastReportedSpeaking = false;

    // Interval keeps working cleanly even when window is minimized to tray
    this.timerId = window.setInterval(() => {
      this.tickNoiseGate();
    }, 35);
  }

  async restart(opts: AudioProcessorOptions): Promise<void> {
    await this.init(opts);
  }

  async destroy(): Promise<void> {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.lastReportedSpeaking) {
      this.lastReportedSpeaking = false;
      this.config.onSpeakingChange?.(false);
    }
    try {
      this.sourceNode?.disconnect();
      this.highPassNode?.disconnect();
      this.micGainNode?.disconnect();
      this.analyserNode?.disconnect();
      this.gateGainNode?.disconnect();
      this.limiterNode?.disconnect();
      this.destinationNode?.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
    this.sourceNode = null;
    this.highPassNode = null;
    this.micGainNode = null;
    this.analyserNode = null;
    this.gateGainNode = null;
    this.limiterNode = null;
    this.destinationNode = null;
    this.processedTrack = undefined;
    this.sampleBuffer = null;
    this.audioCtx = null;
  }

  private tickNoiseGate(): void {
    if (
      !this.audioCtx ||
      !this.analyserNode ||
      !this.gateGainNode ||
      !this.sampleBuffer
    ) {
      return;
    }

    this.analyserNode.getFloatTimeDomainData(this.sampleBuffer);
    const db = computeRmsDb(this.sampleBuffer);
    const now = performance.now();
    const threshold = this.config.voiceThresholdDb;
    const closeThreshold = threshold - 3;

    const isSpeakingNow = db >= threshold;
    if (isSpeakingNow) {
      this.lastAboveThresholdAt = now;
    }
    const speakingHold = isSpeakingNow || now - this.lastAboveThresholdAt <= 250;
    if (speakingHold !== this.lastReportedSpeaking) {
      this.lastReportedSpeaking = speakingHold;
      this.config.onSpeakingChange?.(speakingHold);
    }

    if (!this.config.noiseGateEnabled) {
      if (!this.gateOpen) {
        this.gateOpen = true;
        this.gateGainNode.gain.setTargetAtTime(
          1,
          this.audioCtx.currentTime,
          0.015,
        );
      }
      return;
    }

    if (db >= threshold || (this.gateOpen && db >= closeThreshold)) {
      this.lastAboveThresholdAt = now;
      if (!this.gateOpen) {
        this.gateOpen = true;
        this.gateGainNode.gain.setTargetAtTime(
          1,
          this.audioCtx.currentTime,
          0.012,
        );
      }
    } else if (this.gateOpen && now - this.lastAboveThresholdAt > 200) {
      this.gateOpen = false;
      this.gateGainNode.gain.setTargetAtTime(
        0,
        this.audioCtx.currentTime,
        0.03,
      );
    }
  }
}

interface RemoteAudioEntry {
  elements: Set<HTMLAudioElement>;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
}

type AudioContextWithSinkId = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

let sharedAudioCtx: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext {
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export class RemoteAudioController {
  private audioCtx: AudioContext | null = null;
  private duckingGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private masterVolumePercent = 100;
  private isAttenuated = false;
  private entries = new Map<string, RemoteAudioEntry>();
  private outputDeviceId = "";

  private ensureContext(): AudioContext {
    const ctx = getSharedAudioContext();
    const isNewRef = this.audioCtx !== ctx || !this.masterGain || !this.duckingGain;
    this.audioCtx = ctx;
    if (isNewRef) {
      const ducking = ctx.createGain();
      ducking.gain.value = this.isAttenuated ? 0.5 : 1;
      const master = ctx.createGain();
      master.gain.value =
        Math.max(0, Math.min(200, this.masterVolumePercent)) / 100;
      ducking.connect(master);
      master.connect(ctx.destination);
      this.duckingGain = ducking;
      this.masterGain = master;
      if (this.outputDeviceId) {
        void this.applySinkId(ctx, this.outputDeviceId);
      }
    }
    return ctx;
  }

  private async applySinkId(ctx: AudioContext, deviceId: string): Promise<void> {
    const sinkCtx = ctx as AudioContextWithSinkId;
    if (typeof sinkCtx.setSinkId !== "function") return;
    try {
      await sinkCtx.setSinkId(deviceId || "default");
    } catch (err) {
      console.warn("Could not switch AudioContext sinkId:", err);
    }
  }

  setMasterVolume(volumePercent: number): void {
    this.masterVolumePercent = Math.max(0, Math.min(200, volumePercent));
    if (this.audioCtx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        this.masterVolumePercent / 100,
        this.audioCtx.currentTime,
        0.02,
      );
    }
  }

  setAttenuated(active: boolean): void {
    if (this.isAttenuated === active) return;
    this.isAttenuated = active;
    if (this.audioCtx && this.duckingGain) {
      this.duckingGain.gain.setTargetAtTime(
        active ? 0.5 : 1,
        this.audioCtx.currentTime,
        active ? 0.04 : 0.22,
      );
    }
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    this.outputDeviceId = deviceId;
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      await this.applySinkId(this.audioCtx, deviceId);
    }
    for (const entry of this.entries.values()) {
      for (const el of entry.elements) {
        const mediaEl = el as HTMLAudioElement & {
          setSinkId?: (id: string) => Promise<void>;
        };
        if (typeof mediaEl.setSinkId === "function") {
          void mediaEl.setSinkId(deviceId || "default").catch(() => {});
        }
      }
    }
  }

  attach(
    identity: string,
    track: RemoteTrack,
    volumePercent: number,
    isDeafened: boolean,
  ): void {
    this.detach(identity);

    const el = track.attach() as HTMLAudioElement;
    el.autoplay = true;
    // Mute the raw <audio> element so WebRTC pumps audio while GainNode handles 0-200% boost without echo
    el.muted = true;
    el.style.display = "none";
    document.body.appendChild(el);

    const mediaTrack = track.mediaStreamTrack;
    if (!mediaTrack) {
      el.muted = isDeafened;
      el.volume = Math.max(0, Math.min(1, volumePercent / 100));
      return;
    }

    const ctx = this.ensureContext();
    const stream = new MediaStream([mediaTrack]);
    const source = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    const clamped = Math.max(0, Math.min(200, volumePercent));
    gain.gain.value = isDeafened ? 0 : clamped / 100;

    source.connect(gain);
    gain.connect(this.duckingGain ?? ctx.destination);

    this.entries.set(identity, {
      elements: new Set([el]),
      source,
      gain,
    });
  }

  detach(identity: string): void {
    const entry = this.entries.get(identity);
    if (!entry) return;

    try {
      entry.source.disconnect();
      entry.gain.disconnect();
    } catch {
      // Ignore already disconnected
    }
    for (const el of entry.elements) {
      el.pause();
      el.srcObject = null;
      el.remove();
    }
    this.entries.delete(identity);
  }

  detachPrefix(prefix: string): void {
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.detach(key);
      }
    }
  }

  setVolume(
    streamKey: string,
    volumePercent: number,
    isDeafened: boolean,
  ): void {
    const entry = this.entries.get(streamKey);
    if (!entry || !this.audioCtx) return;
    const clamped = Math.max(0, Math.min(200, volumePercent));
    const targetGain = isDeafened ? 0 : clamped / 100;
    entry.gain.gain.setTargetAtTime(
      targetGain,
      this.audioCtx.currentTime,
      0.015,
    );
  }

  setDeafenedAll(
    isDeafened: boolean,
    getVolume: (streamKey: string) => number,
  ): void {
    if (!this.audioCtx) return;
    for (const [streamKey, entry] of this.entries.entries()) {
      const vol = getVolume(streamKey);
      const targetGain =
        isDeafened ? 0 : Math.max(0, Math.min(200, vol)) / 100;
      entry.gain.gain.setTargetAtTime(
        targetGain,
        this.audioCtx.currentTime,
        0.015,
      );
    }
  }

  cleanupAll(): void {
    this.setAttenuated(false);
    for (const identity of Array.from(this.entries.keys())) {
      this.detach(identity);
    }
  }
}
