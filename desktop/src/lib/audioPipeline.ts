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
  aiNoiseSuppression: boolean;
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
  readonly suspended: boolean;
  updateConfig: (next: Partial<MicProcessorConfig>) => void;
  setSuspended: (suspended: boolean) => void;
  destroy: () => Promise<void>;
}

const GATE_POLL_MS = 33;
const GATE_ATTACK_TIME_CONSTANT = 0.0033; // ~10ms smooth attack
const GATE_HOLD_MS = 180;
const GATE_RELEASE_TIME_CONSTANT = 0.04; // ~120ms smooth release
const HIGH_PASS_HZ = 85;
const TARGET_SAMPLE_RATE = 48_000;

export function create48kAudioContext(): AudioContext {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  try {
    return new Ctor({
      sampleRate: TARGET_SAMPLE_RATE,
      latencyHint: "interactive",
    });
  } catch {
    return new Ctor();
  }
}

export function isMobileBrowser(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  const ua = navigator.userAgent || "";
  if ("__TAURI_INTERNALS__" in window || /tauri/i.test(ua)) {
    return false;
  }
  if (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(
      ua,
    )
  ) {
    return true;
  }
  return navigator.maxTouchPoints > 1 && window.innerWidth <= 1024;
}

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
  timeConstantSec: number,
): void {
  const now = ctx.currentTime;
  param.cancelScheduledValues(now);
  param.setTargetAtTime(target, now, Math.max(0.002, timeConstantSec));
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
  let suspended = false;
  let timerId: number | null = null;
  let lastLevelEmitAt = 0;
  let sourceConnected = false;
  let preAnalyserConnected = false;

  const stream = new MediaStream([rawTrack]);
  const sourceNode = ctx.createMediaStreamSource(stream);

  const highPassNode = ctx.createBiquadFilter();
  highPassNode.type = "highpass";
  highPassNode.frequency.value = config.highPassFilter ? HIGH_PASS_HZ : 10;
  highPassNode.Q.value = 0.7;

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
      limiterNode.threshold.setValueAtTime(-3, ctx.currentTime);
      limiterNode.knee.setValueAtTime(6, ctx.currentTime);
      limiterNode.ratio.setValueAtTime(12, ctx.currentTime);
      limiterNode.attack.setValueAtTime(0.003, ctx.currentTime);
      limiterNode.release.setValueAtTime(0.08, ctx.currentTime);
    } else {
      limiterNode.threshold.setValueAtTime(0, ctx.currentTime);
      limiterNode.ratio.setValueAtTime(1, ctx.currentTime);
    }
  };
  applyGainAndLimiter();

  sourceNode.connect(highPassNode);
  sourceConnected = true;

  let rnnoiseNode: RnnoiseWorkletNode | null = null;
  let rnnoiseActive = false;

  if (config.aiNoiseSuppression) {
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
        highPassNode.connect(rnnoiseNode);
        rnnoiseNode.connect(analyserNode);
        preAnalyserConnected = true;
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
        highPassNode.connect(analyserNode);
        preAnalyserConnected = true;
      }
    }
  } else {
    void rawTrack
      .applyConstraints({ noiseSuppression: true })
      .catch(() => {});
    highPassNode.connect(analyserNode);
    preAnalyserConnected = true;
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

  const emitLevelDb = (now: number, db: number, open: boolean) => {
    if (!config.onLevelDb) return;
    // Cap settings mic test level updates at <= 20 FPS
    if (now - lastLevelEmitAt < 50) return;
    lastLevelEmitAt = now;
    config.onLevelDb(db, open);
  };

  const tickNoiseGate = () => {
    if (destroyed || suspended) return;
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
        rampGainSmoothly(
          gateGainNode.gain,
          ctx,
          1,
          GATE_ATTACK_TIME_CONSTANT,
        );
      }
      emitLevelDb(now, db, true);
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
        rampGainSmoothly(
          gateGainNode.gain,
          ctx,
          0,
          GATE_RELEASE_TIME_CONSTANT,
        );
      }
    } else if (
      isAboveOpen &&
      (consecutiveAboveTicks >= 2 || db >= threshold + 6)
    ) {
      gateOpen = true;
      lastAboveThresholdAt = now;
      rampGainSmoothly(
        gateGainNode.gain,
        ctx,
        1,
        GATE_ATTACK_TIME_CONSTANT,
      );
    }

    emitLevelDb(now, db, gateOpen);

    if (gateOpen !== lastReportedSpeaking) {
      lastReportedSpeaking = gateOpen;
      config.onSpeakingChange?.(gateOpen);
    }
  };

  const syncGateLoop = () => {
    const needsLoop =
      !destroyed &&
      !suspended &&
      (config.noiseGateEnabled ||
        Boolean(config.onLevelDb) ||
        Boolean(config.onSpeakingChange));
    if (needsLoop) {
      if (timerId === null) {
        timerId = window.setInterval(tickNoiseGate, GATE_POLL_MS);
      }
    } else if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
  };

  syncGateLoop();

  const applySuspended = (nextSuspended: boolean) => {
    if (destroyed || suspended === nextSuspended) return;
    suspended = nextSuspended;
    const targetAfterHighPass: AudioNode = rnnoiseNode ?? analyserNode;

    if (suspended) {
      rawTrack.enabled = false;
      syncGateLoop();
      if (sourceConnected) {
        try {
          sourceNode.disconnect(highPassNode);
        } catch {
          // Ignore already disconnected
        }
        sourceConnected = false;
      }
      if (preAnalyserConnected) {
        try {
          highPassNode.disconnect(targetAfterHighPass);
        } catch {
          // Ignore already disconnected
        }
        preAnalyserConnected = false;
      }
      try {
        gateGainNode.gain.cancelScheduledValues(ctx.currentTime);
        gateGainNode.gain.setValueAtTime(0, ctx.currentTime);
      } catch {
        // Ignore AudioParam updates on closed context
      }
      if (lastReportedSpeaking) {
        lastReportedSpeaking = false;
        config.onSpeakingChange?.(false);
      }
      return;
    }

    rawTrack.enabled = true;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    if (!sourceConnected) {
      try {
        sourceNode.connect(highPassNode);
        sourceConnected = true;
      } catch {
        // Ignore reconnect errors
      }
    }
    if (!preAnalyserConnected) {
      try {
        highPassNode.connect(targetAfterHighPass);
        preAnalyserConnected = true;
      } catch {
        // Ignore reconnect errors
      }
    }
    consecutiveAboveTicks = 0;
    lastAboveThresholdAt = performance.now();
    gateOpen = !config.noiseGateEnabled;
    try {
      gateGainNode.gain.cancelScheduledValues(ctx.currentTime);
      gateGainNode.gain.setValueAtTime(gateOpen ? 1 : 0, ctx.currentTime);
    } catch {
      // Ignore AudioParam updates on closed context
    }
    syncGateLoop();
  };

  return {
    get rnnoiseActive() {
      return rnnoiseActive;
    },
    get suspended() {
      return suspended;
    },
    updateConfig(next) {
      config = { ...config, ...next };
      if (destroyed) return;
      highPassNode.frequency.setValueAtTime(
        config.highPassFilter ? HIGH_PASS_HZ : 10,
        ctx.currentTime,
      );
      applyGainAndLimiter();
      if (!suspended && !config.noiseGateEnabled && !gateOpen) {
        gateOpen = true;
        rampGainSmoothly(
          gateGainNode.gain,
          ctx,
          1,
          GATE_ATTACK_TIME_CONSTANT,
        );
      }
      syncGateLoop();
    },
    setSuspended(nextSuspended) {
      applySuspended(nextSuspended);
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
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
  private ownedAudioCtx: AudioContext | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;
  private config: MicProcessorConfig;
  private suspended = false;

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

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    this.chain?.setSuspended(suspended);
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    await this.destroy();
    // Always lock mic DSP pipeline to 48kHz matching Opus/LiveKit to avoid Windows resampling crackle
    const ctx =
      opts.audioContext.sampleRate === TARGET_SAMPLE_RATE
        ? opts.audioContext
        : create48kAudioContext();
    if (ctx !== opts.audioContext) {
      this.ownedAudioCtx = ctx;
    }
    const destination = ctx.createMediaStreamDestination();
    this.destinationNode = destination;
    this.processedTrack = destination.stream.getAudioTracks()[0];
    this.chain = await createMicDspChain(
      ctx,
      opts.track,
      this.config,
      destination,
    );
    if (this.suspended) {
      this.chain.setSuspended(true);
    }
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
    try {
      this.processedTrack?.stop();
    } catch {
      // Ignore already stopped
    }
    this.processedTrack = undefined;
    if (this.ownedAudioCtx) {
      const ctxToClose = this.ownedAudioCtx;
      this.ownedAudioCtx = null;
      await ctxToClose.close().catch(() => {});
    }
  }
}

interface RemoteAudioEntry {
  track: RemoteTrack;
  el: HTMLAudioElement;
  volumePercent: number;
  isDeafened: boolean;
  source: MediaStreamAudioSourceNode | null;
  gain: GainNode | null;
}

type AudioContextWithSinkId = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

let sharedAudioCtx: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext {
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = create48kAudioContext();
  }
  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export class RemoteAudioController {
  private audioCtx: AudioContext | null = null;
  private masterVolumePercent = 100;
  private isAttenuated = false;
  private entries = new Map<string, RemoteAudioEntry>();
  private outputDeviceId = "";

  private ensureContext(): AudioContext {
    const ctx = getSharedAudioContext();
    const isNewRef = this.audioCtx !== ctx;
    this.audioCtx = ctx;
    if (isNewRef && this.outputDeviceId) {
      void this.applySinkId(ctx, this.outputDeviceId);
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

  private computeEffectiveGain(
    volumePercent: number,
    isDeafened: boolean,
  ): number {
    if (isDeafened) return 0;
    const clampedVol = Math.max(0, Math.min(200, volumePercent)) / 100;
    const clampedMaster =
      Math.max(0, Math.min(200, this.masterVolumePercent)) / 100;
    const duckMultiplier = this.isAttenuated ? 0.5 : 1;
    return clampedVol * clampedMaster * duckMultiplier;
  }

  private teardownEntryWebAudio(entry: RemoteAudioEntry): void {
    try {
      entry.source?.disconnect();
      entry.gain?.disconnect();
    } catch {
      // Ignore already disconnected
    }
    entry.source = null;
    entry.gain = null;
  }

  private applyEntryPlayback(entry: RemoteAudioEntry): void {
    const effectiveGain = this.computeEffectiveGain(
      entry.volumePercent,
      entry.isDeafened,
    );
    const shouldUseBoostWebAudio =
      !isMobileBrowser() &&
      !entry.isDeafened &&
      effectiveGain > 1.001 &&
      Boolean(entry.track.mediaStreamTrack);

    if (!shouldUseBoostWebAudio) {
      // Standard <audio> element path preserves OS/browser hardware AEC echo reference
      this.teardownEntryWebAudio(entry);
      entry.el.muted = entry.isDeafened || effectiveGain <= 0;
      entry.el.volume = Math.max(0, Math.min(1, effectiveGain));
      if (entry.el.paused && !entry.el.muted) {
        void entry.el.play().catch(() => {});
      }
      return;
    }

    // Desktop >100% volume boost path via GainNode (mute raw <audio> to avoid double playback)
    const ctx = this.ensureContext();
    entry.el.muted = true;
    if (!entry.source || !entry.gain) {
      const stream = new MediaStream([entry.track.mediaStreamTrack!]);
      const source = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain();
      gain.gain.value = Math.min(4, effectiveGain);
      source.connect(gain);
      gain.connect(ctx.destination);
      entry.source = source;
      entry.gain = gain;
    } else {
      entry.gain.gain.setTargetAtTime(
        Math.min(4, effectiveGain),
        ctx.currentTime,
        0.015,
      );
    }
  }

  setMasterVolume(volumePercent: number): void {
    this.masterVolumePercent = Math.max(0, Math.min(200, volumePercent));
    for (const entry of this.entries.values()) {
      this.applyEntryPlayback(entry);
    }
  }

  setAttenuated(active: boolean): void {
    if (this.isAttenuated === active) return;
    this.isAttenuated = active;
    for (const entry of this.entries.values()) {
      this.applyEntryPlayback(entry);
    }
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    this.outputDeviceId = deviceId;
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      await this.applySinkId(this.audioCtx, deviceId);
    }
    for (const entry of this.entries.values()) {
      const mediaEl = entry.el as HTMLAudioElement & {
        setSinkId?: (id: string) => Promise<void>;
      };
      if (typeof mediaEl.setSinkId === "function") {
        void mediaEl.setSinkId(deviceId || "default").catch(() => {});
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
    el.setAttribute("playsinline", "true");
    el.style.display = "none";

    if (this.outputDeviceId) {
      const mediaEl = el as HTMLAudioElement & {
        setSinkId?: (id: string) => Promise<void>;
      };
      if (typeof mediaEl.setSinkId === "function") {
        void mediaEl.setSinkId(this.outputDeviceId).catch(() => {});
      }
    }

    document.body.appendChild(el);

    const entry: RemoteAudioEntry = {
      track,
      el,
      volumePercent: Math.max(0, Math.min(200, volumePercent)),
      isDeafened,
      source: null,
      gain: null,
    };

    this.entries.set(identity, entry);
    this.applyEntryPlayback(entry);
  }

  detach(identity: string): void {
    const entry = this.entries.get(identity);
    if (!entry) return;

    this.teardownEntryWebAudio(entry);
    try {
      entry.track.detach(entry.el);
    } catch {
      // Ignore detach failures
    }
    entry.el.pause();
    entry.el.srcObject = null;
    entry.el.remove();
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
    if (!entry) return;
    entry.volumePercent = Math.max(0, Math.min(200, volumePercent));
    entry.isDeafened = isDeafened;
    this.applyEntryPlayback(entry);
  }

  setDeafenedAll(
    isDeafened: boolean,
    getVolume: (streamKey: string) => number,
  ): void {
    for (const [streamKey, entry] of this.entries.entries()) {
      entry.isDeafened = isDeafened;
      entry.volumePercent = Math.max(0, Math.min(200, getVolume(streamKey)));
      this.applyEntryPlayback(entry);
    }
  }

  cleanupAll(): void {
    this.isAttenuated = false;
    for (const identity of Array.from(this.entries.keys())) {
      this.detach(identity);
    }
  }
}
