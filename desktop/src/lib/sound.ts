let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;

  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  ctx: AudioContext,
  startTime: number,
  freq: number,
  duration: number,
  peakGain: number,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + duration + 0.01);
}

export function playNotificationBeep(isMention: boolean): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (isMention) {
      playTone(ctx, now, 660, 0.08, 0.07);
      playTone(ctx, now + 0.09, 880, 0.11, 0.08);
    } else {
      playTone(ctx, now, 580, 0.075, 0.045);
    }
  } catch {
    // Ignore audio context errors when autoplay policy restricts sound
  }
}

export function playPttBeep(active: boolean): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (active) {
      playTone(ctx, now, 720, 0.045, 0.032);
    } else {
      playTone(ctx, now, 520, 0.045, 0.025);
    }
  } catch {
    // Ignore audio context errors
  }
}

export function playVoiceCue(
  kind: "join" | "leave" | "mute" | "unmute",
): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (kind === "join") {
      playTone(ctx, now, 523.25, 0.06, 0.04);
      playTone(ctx, now + 0.065, 659.25, 0.08, 0.045);
    } else if (kind === "leave") {
      playTone(ctx, now, 587.33, 0.06, 0.04);
      playTone(ctx, now + 0.065, 440, 0.08, 0.035);
    } else if (kind === "unmute") {
      playTone(ctx, now, 620, 0.045, 0.035);
    } else {
      playTone(ctx, now, 420, 0.045, 0.03);
    }
  } catch {
    // Ignore audio context errors
  }
}

const activeSoundboardPlayers = new Set<HTMLAudioElement>();
const soundBufferCache = new Map<string, AudioBuffer>();
const inflightSoundLoads = new Map<string, Promise<AudioBuffer | null>>();
const activeBufferSources = new Set<AudioBufferSourceNode>();
const MAX_CACHED_SOUND_BUFFERS = 64;
let lastCtxSinkId = "";

function touchSoundBufferCache(soundId: string, buffer: AudioBuffer): void {
  if (soundBufferCache.has(soundId)) {
    soundBufferCache.delete(soundId);
  }
  soundBufferCache.set(soundId, buffer);
  while (soundBufferCache.size > MAX_CACHED_SOUND_BUFFERS) {
    const oldestKey = soundBufferCache.keys().next().value;
    if (oldestKey === undefined) break;
    soundBufferCache.delete(oldestKey);
  }
}

export function removeSoundboardBuffer(soundId: string): void {
  soundBufferCache.delete(soundId);
  inflightSoundLoads.delete(soundId);
}

export async function preloadSoundboardClip(
  soundId: string,
  audioUrl: string,
): Promise<AudioBuffer | null> {
  const existing = soundBufferCache.get(soundId);
  if (existing) {
    touchSoundBufferCache(soundId, existing);
    return existing;
  }

  const inflight = inflightSoundLoads.get(soundId);
  if (inflight) return inflight;

  const ctx = getAudioContext();
  if (!ctx) return null;

  const loadPromise = (async () => {
    try {
      const res = await fetch(audioUrl, { mode: "cors" });
      if (!res.ok) return null;
      const rawBuf = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
      touchSoundBufferCache(soundId, decoded);
      return decoded;
    } catch {
      return null;
    } finally {
      inflightSoundLoads.delete(soundId);
    }
  })();

  inflightSoundLoads.set(soundId, loadPromise);
  return loadPromise;
}

export function preloadSoundboardBuffers(
  sounds: Array<{ id: string; audio_url: string }>,
): void {
  if (typeof window === "undefined" || sounds.length === 0) return;
  const pending = sounds.filter((s) => !soundBufferCache.has(s.id));
  if (pending.length === 0) return;

  const CONCURRENCY = 4;
  let index = 0;

  const worker = async () => {
    while (index < pending.length) {
      const item = pending[index++];
      if (!item) break;
      await preloadSoundboardClip(item.id, item.audio_url);
    }
  };

  const workerCount = Math.min(CONCURRENCY, pending.length);
  for (let i = 0; i < workerCount; i += 1) {
    void worker();
  }
}

function playFromDecodedBuffer(
  ctx: AudioContext,
  buffer: AudioBuffer,
  volumePercent: number,
  outputDeviceId?: string,
): void {
  const sinkCtx = ctx as AudioContext & {
    setSinkId?: (id: string) => Promise<void>;
  };
  const desiredSink = outputDeviceId ?? "";
  if (
    typeof sinkCtx.setSinkId === "function" &&
    desiredSink !== lastCtxSinkId
  ) {
    lastCtxSinkId = desiredSink;
    void sinkCtx.setSinkId(desiredSink).catch(() => {});
  }

  if (activeBufferSources.size >= 4) {
    const oldest = activeBufferSources.values().next().value;
    if (oldest) {
      try {
        oldest.stop();
        oldest.disconnect();
      } catch {
        // Ignore stop errors
      }
      activeBufferSources.delete(oldest);
    }
  }

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.value = Math.max(0, Math.min(1, volumePercent / 100));

  source.connect(gain);
  gain.connect(ctx.destination);

  source.onended = () => {
    activeBufferSources.delete(source);
    try {
      source.disconnect();
      gain.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  };

  activeBufferSources.add(source);
  source.start(0);
}

export async function setSoundboardOutputDevice(
  deviceId: string,
): Promise<void> {
  const targetSink = deviceId || "default";
  lastCtxSinkId = deviceId || "";

  if (audioCtx && audioCtx.state !== "closed") {
    const sinkCtx = audioCtx as AudioContext & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (typeof sinkCtx.setSinkId === "function") {
      try {
        await sinkCtx.setSinkId(targetSink);
      } catch {
        // Ignore unsupported audio output sink
      }
    }
  }

  for (const audio of activeSoundboardPlayers) {
    const sinkAudio = audio as HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (typeof sinkAudio.setSinkId === "function") {
      try {
        await sinkAudio.setSinkId(targetSink);
      } catch {
        // Ignore unsupported HTMLAudioElement sink
      }
    }
  }
}

export function playSoundboardAudio(
  audioUrl: string,
  volumePercent: number,
  outputDeviceId?: string,
  soundId?: string,
): void {
  try {
    const clamped = Math.max(0, Math.min(100, volumePercent));
    if (clamped <= 0) return;

    if (soundId) {
      const cached = soundBufferCache.get(soundId);
      const ctx = getAudioContext();
      if (cached && ctx) {
        touchSoundBufferCache(soundId, cached);
        playFromDecodedBuffer(ctx, cached, clamped, outputDeviceId);
        return;
      }
      void preloadSoundboardClip(soundId, audioUrl);
    }

    if (typeof Audio === "undefined") return;

    if (activeSoundboardPlayers.size >= 3) {
      const oldest = activeSoundboardPlayers.values().next().value;
      if (oldest) {
        oldest.pause();
        oldest.src = "";
        activeSoundboardPlayers.delete(oldest);
      }
    }

    const audio = new Audio(audioUrl);
    audio.volume = clamped / 100;

    const sinkAudio = audio as HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    };
    if (outputDeviceId && typeof sinkAudio.setSinkId === "function") {
      void sinkAudio.setSinkId(outputDeviceId).catch(() => {});
    }

    const cleanup = () => {
      activeSoundboardPlayers.delete(audio);
      audio.onended = null;
      audio.onerror = null;
    };
    audio.onended = cleanup;
    audio.onerror = cleanup;

    activeSoundboardPlayers.add(audio);
    void audio.play().catch(() => {
      cleanup();
    });
  } catch {
    // Ignore soundboard playback errors
  }
}
