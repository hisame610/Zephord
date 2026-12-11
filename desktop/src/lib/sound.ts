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

const activeSoundboardPlayers = new Set<HTMLAudioElement>();

export function playSoundboardAudio(
  audioUrl: string,
  volumePercent: number,
  outputDeviceId?: string,
): void {
  try {
    if (typeof Audio === "undefined") return;
    const clamped = Math.max(0, Math.min(100, volumePercent));
    if (clamped <= 0) return;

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
