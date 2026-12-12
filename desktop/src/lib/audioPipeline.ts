import {
  loadRnnoise,
  RnnoiseWorkletNode,
} from "@sapphi-red/web-noise-suppressor";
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
  onLevelDb?: (db: number, gateOpen: boolean) => void;
}

export interface MicDspChain {
  readonly rnnoiseActive: boolean;
  updateConfig: (next: Partial<MicProcessorConfig>) => void;
  destroy: () => Promise<void>;
}

const GATE_POLL_MS = 20;
const GATE_ATTACK_SEC = 0.01;
const GATE_HOLD_MS = 180;
const GATE_RELEASE_SEC = 0.12;
const HIGH_PASS_HZ = 100;

let cachedRnnoiseWasmPromise: Promise<ArrayBuffer> | null = null;
const rnnoiseContextLoads = new WeakMap<AudioContext, Promise<void>>();

function resolvePublicAssetUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  if (typeof window === "undefined" || !window.location?.origin) {
    return cleanPath;
  }
  return `${window.location.origin}${cleanPath}`;
}

async function getRnnoiseWasmBinary(): Promise<ArrayBuffer> {
  if (!cachedRnnoiseWasmPromise) {
    cachedRnnoiseWasmPromise = loadRnnoise({
      url: resolvePublicAssetUrl("/audio/rnnoise.wasm"),
      simdUrl: resolvePublicAssetUrl("/audio/rnnoise_simd.wasm"),
    }).catch((err) => {
      cachedRnnoiseWasmPromise = null;
      throw err;
    });
  }
  return cachedRnnoiseWasmPromise;
}

async function ensureRnnoiseWorkletLoaded(ctx: AudioContext): Promise<void> {
  if (!ctx.audioWorklet) {
    throw new Error("AudioWorklet không khả dụng trong môi trường hiện tại.");
  }
  let pending = rnnoiseContextLoads.get(ctx);
  if (!pending) {
    pending = ctx.audioWorklet
      .addModule(resolvePublicAssetUrl("/audio/rnnoise-worklet.js"))
      .catch((err) => {
        rnnoiseContextLoads.delete(ctx);
        throw err;
      });
    rnnoiseContextLoads.set(ctx, pending);
  }
  await pending;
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

function rampGainSmoothly(
  param: AudioParam,
  ctx: AudioContext,
  target: number,
  durationSec: number,
): void {
  const now = ctx.currentTime;
  const current = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(current, now);
  param.linearRampToValueAtTime(target, now + Math.max(0.005, durationSec));
}

export async function createMicDspChain(
  ctx: AudioContext,
  rawTrack: MediaStreamTrack,
  initialConfig: MicProcessorConfig,
  outputTarget: AudioNode,
): Promise<MicDspChain> {
  if (ctx.state === "suspended") {
    await ctx.resume().catch(() => {});
  }

  let config: MicProcessorConfig = { ...initialConfig };
  let destroyed = false;

  const stream = new MediaStream([rawTrack]);
  const sourceNode = ctx.createMediaStreamSource(stream);

  const highPassNode = ctx.createBiquadFilter();
  highPassNode.type = "highpass";
  highPassNode.frequency.value = config.highPassFilter ? HIGH_PASS_HZ : 10;
  highPassNode.Q.value = 0.707;

  const notch50Node = ctx.createBiquadFilter();
  notch50Node.type = "notch";
  notch50Node.frequency.value = 50;
  notch50Node.Q.value = 10;

  const notch100Node = ctx.createBiquadFilter();
  notch100Node.type = "notch";
  notch100Node.frequency.value = 100;
  notch100Node.Q.value = 12;

  const analyserNode = ctx.createAnalyser();
  analyserNode.fftSize = 512;

  const gateGainNode = ctx.createGain();
  gateGainNode.gain.value = config.noiseGateEnabled ? 0 : 1;

  const micGainNode = ctx.createGain();
  const limiterNode = ctx.createDynamicsCompressor();

  const applyGainAndLimiter = () => {
    const gainVal = Math.max(50, Math.min(200, config.micGainPercent)) / 100;
    micGainNode.gain.setTargetAtTime(gainVal, ctx.currentTime, 0.015);
    if (config.limiterEnabled) {
      limiterNode.threshold.setValueAtTime(-6, ctx.currentTime);
      limiterNode.knee.setValueAtTime(6, ctx.currentTime);
      limiterNode.ratio.setValueAtTime(12, ctx.currentTime);
      limiterNode.attack.setValueAtTime(0.003, ctx.currentTime);
      limiterNode.release.setValueAtTime(0.15, ctx.currentTime);
    } else {
      limiterNode.threshold.setValueAtTime(0, ctx.currentTime);
      limiterNode.ratio.setValueAtTime(1, ctx.currentTime);
    }
  };
  applyGainAndLimiter();

  sourceNode.connect(highPassNode);
  highPassNode.connect(notch50Node);
  notch50Node.connect(notch100Node);

  let rnnoiseNode: RnnoiseWorkletNode | null = null;
  let rnnoiseActive = false;

  try {
    const [, wasmBinary] = await Promise.all([
      ensureRnnoiseWorkletLoaded(ctx),
      getRnnoiseWasmBinary(),
    ]);
    if (!destroyed) {
      rnnoiseNode = new RnnoiseWorkletNode(ctx, {
        maxChannels: 1,
        wasmBinary: wasmBinary.slice(0),
      });
      notch100Node.connect(rnnoiseNode);
      rnnoiseNode.connect(analyserNode);
      rnnoiseActive = true;
    }
  } catch (err) {
    console.warn(
      "[Zephord Audio] RNNoise không khả dụng, tự động chuyển về bộ lọc chuẩn:",
      err,
    );
    if (!destroyed) {
      void rawTrack
        .applyConstraints({ noiseSuppression: true })
        .catch(() => {});
      notch100Node.connect(analyserNode);
    }
  }

  analyserNode.connect(gateGainNode);
  gateGainNode.connect(micGainNode);
  micGainNode.connect(limiterNode);
  limiterNode.connect(outputTarget);

  const sampleBuffer = new Float32Array(
    new ArrayBuffer(analyserNode.fftSize * 4),
  );
  let lastAboveThresholdAt = performance.now();
  let gateOpen = !config.noiseGateEnabled;
  let lastReportedSpeaking = false;
  let consecutiveAboveTicks = 0;

  const tickNoiseGate = () => {
    if (destroyed) return;
    analyserNode.getFloatTimeDomainData(sampleBuffer);
    const db = computeRmsDb(sampleBuffer);
    const now = performance.now();
    const threshold = config.voiceThresholdDb;
    const closeThreshold = threshold - 3;

    const isAboveOpen = db >= threshold;
    if (isAboveOpen) {
      consecutiveAboveTicks += 1;
      lastAboveThresholdAt = now;
    } else {
      consecutiveAboveTicks = 0;
    }

    if (!config.noiseGateEnabled) {
      if (!gateOpen) {
        gateOpen = true;
        rampGainSmoothly(gateGainNode.gain, ctx, 1, GATE_ATTACK_SEC);
      }
      config.onLevelDb?.(db, true);
      const speakingHold =
        isAboveOpen || now - lastAboveThresholdAt <= GATE_HOLD_MS;
      if (speakingHold !== lastReportedSpeaking) {
        lastReportedSpeaking = speakingHold;
        config.onSpeakingChange?.(speakingHold);
      }
      return;
    }

    if (gateOpen) {
      if (db >= closeThreshold) {
        lastAboveThresholdAt = now;
      } else if (now - lastAboveThresholdAt > GATE_HOLD_MS) {
        gateOpen = false;
        rampGainSmoothly(gateGainNode.gain, ctx, 0, GATE_RELEASE_SEC);
      }
    } else if (
      isAboveOpen &&
      (consecutiveAboveTicks >= 2 || db >= threshold + 6)
    ) {
      gateOpen = true;
      lastAboveThresholdAt = now;
      rampGainSmoothly(gateGainNode.gain, ctx, 1, GATE_ATTACK_SEC);
    }

    config.onLevelDb?.(db, gateOpen);

    if (gateOpen !== lastReportedSpeaking) {
      lastReportedSpeaking = gateOpen;
      config.onSpeakingChange?.(gateOpen);
    }
  };

  const timerId = window.setInterval(tickNoiseGate, GATE_POLL_MS);

  return {
    get rnnoiseActive() {
      return rnnoiseActive;
    },
    updateConfig(next) {
      config = { ...config, ...next };
      if (destroyed) return;
      highPassNode.frequency.setValueAtTime(
        config.highPassFilter ? HIGH_PASS_HZ : 10,
        ctx.currentTime,
      );
      applyGainAndLimiter();
      if (!config.noiseGateEnabled && !gateOpen) {
        gateOpen = true;
        rampGainSmoothly(gateGainNode.gain, ctx, 1, GATE_ATTACK_SEC);
      }
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      window.clearInterval(timerId);
      if (lastReportedSpeaking) {
        lastReportedSpeaking = false;
        config.onSpeakingChange?.(false);
      }
      if (rnnoiseNode) {
        try {
          rnnoiseNode.destroy();
        } catch {
          // Ignore destroy failure
        }
      }
      try {
        sourceNode.disconnect();
        highPassNode.disconnect();
        notch50Node.disconnect();
        notch100Node.disconnect();
        rnnoiseNode?.disconnect();
        analyserNode.disconnect();
        gateGainNode.disconnect();
        micGainNode.disconnect();
        limiterNode.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
    },
  };
}

export class ZephordMicProcessor
  implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>
{
  name = "zephord-mic-dsp";
  processedTrack?: MediaStreamTrack;

  private chain: MicDspChain | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;
  private config: MicProcessorConfig;

  constructor(config: MicProcessorConfig) {
    this.config = { ...config };
  }

  get isRnnoiseActive(): boolean {
    return Boolean(this.chain?.rnnoiseActive);
  }

  updateConfig(next: Partial<MicProcessorConfig>): void {
    this.config = { ...this.config, ...next };
    this.chain?.updateConfig(this.config);
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    await this.destroy();
    const ctx = opts.audioContext;
    const destination = ctx.createMediaStreamDestination();
    this.destinationNode = destination;
    this.processedTrack = destination.stream.getAudioTracks()[0];
    this.chain = await createMicDspChain(
      ctx,
      opts.track,
      this.config,
      destination,
    );
  }

  async restart(opts: AudioProcessorOptions): Promise<void> {
    await this.init(opts);
  }

  async destroy(): Promise<void> {
    if (this.chain) {
      await this.chain.destroy();
      this.chain = null;
    }
    try {
      this.destinationNode?.disconnect();
    } catch {
      // Ignore already disconnected
    }
    this.destinationNode = null;
    this.processedTrack = undefined;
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
