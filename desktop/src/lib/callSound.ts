import { useAuthStore } from "../stores/authStore";
import { useSettingsStore } from "../stores/settingsStore";

let callAudioCtx: AudioContext | null = null;
let incomingIntervalId: number | null = null;
let outgoingIntervalId: number | null = null;
const activeNodes = new Set<AudioNode>();

function getCallAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  if (!callAudioCtx || callAudioCtx.state === "closed") {
    callAudioCtx = new Ctx();
  }
  if (callAudioCtx.state === "suspended") {
    void callAudioCtx.resume().catch(() => {});
  }
  return callAudioCtx;
}

function shouldMuteCallSounds(isIncoming: boolean): boolean {
  const settings = useSettingsStore.getState();
  if (
    !settings.soundEnabled ||
    !settings.soundVoiceEnabled ||
    !settings.voiceSoundsEnabled ||
    settings.soundVolume <= 0
  ) {
    return true;
  }
  if (isIncoming && useAuthStore.getState().user?.status === "dnd") {
    return true;
  }
  return false;
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  peakGain: number,
  type: OscillatorType = "sine",
): void {
  const rawVolume = useSettingsStore.getState().soundVolume;
  const volumeScale = Number.isFinite(rawVolume)
    ? Math.max(0, Math.min(1, rawVolume / 100))
    : 0.8;
  const scaledPeakGain = peakGain * volumeScale;
  if (scaledPeakGain <= 0.0001) return;

  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(
    Math.max(0.0002, scaledPeakGain),
    now + Math.min(0.03, durationSec * 0.25),
  );
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  activeNodes.add(osc);
  osc.onended = () => {
    activeNodes.delete(osc);
    try {
      osc.disconnect();
      gain.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
  };

  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

function playIncomingChimeOnce(): void {
  if (shouldMuteCallSounds(true)) return;
  const ctx = getCallAudioContext();
  if (!ctx) return;

  // Nhịp chuông đôi ấm, êm tai (C5 -> E5 -> G5 nhẹ, lặp 2 nhịp ngắn)
  scheduleTone(ctx, 523.25, 0.0, 0.17, 0.075, "sine");
  scheduleTone(ctx, 659.25, 0.09, 0.2, 0.07, "sine");
  scheduleTone(ctx, 523.25, 0.34, 0.17, 0.075, "sine");
  scheduleTone(ctx, 783.99, 0.43, 0.28, 0.065, "sine");
}

function playOutgoingRingbackOnce(): void {
  if (shouldMuteCallSounds(false)) return;
  const ctx = getCallAudioContext();
  if (!ctx) return;

  // Tiếng tút chờ gọi đi nhẹ nhàng (~440Hz + 480Hz âm lượng nhỏ)
  scheduleTone(ctx, 440, 0.0, 0.48, 0.035, "sine");
  scheduleTone(ctx, 480, 0.0, 0.48, 0.025, "sine");
}

export function stopAllCallTones(): void {
  if (incomingIntervalId !== null) {
    window.clearInterval(incomingIntervalId);
    incomingIntervalId = null;
  }
  if (outgoingIntervalId !== null) {
    window.clearInterval(outgoingIntervalId);
    outgoingIntervalId = null;
  }
  for (const node of activeNodes) {
    try {
      if ("stop" in node && typeof (node as OscillatorNode).stop === "function") {
        (node as OscillatorNode).stop();
      }
      node.disconnect();
    } catch {
      // Ignore stop errors on finished oscillators
    }
  }
  activeNodes.clear();
}

export function startIncomingRingtone(): void {
  stopAllCallTones();
  if (shouldMuteCallSounds(true)) return;
  playIncomingChimeOnce();
  incomingIntervalId = window.setInterval(() => {
    if (shouldMuteCallSounds(true)) {
      stopAllCallTones();
      return;
    }
    playIncomingChimeOnce();
  }, 2500);
}

export function startOutgoingRingback(): void {
  stopAllCallTones();
  if (shouldMuteCallSounds(false)) return;
  playOutgoingRingbackOnce();
  outgoingIntervalId = window.setInterval(() => {
    if (shouldMuteCallSounds(false)) {
      stopAllCallTones();
      return;
    }
    playOutgoingRingbackOnce();
  }, 3000);
}

export function playCallConnectedCue(): void {
  if (shouldMuteCallSounds(false)) return;
  const ctx = getCallAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, 523.25, 0.0, 0.09, 0.06, "triangle");
  scheduleTone(ctx, 698.46, 0.08, 0.14, 0.065, "triangle");
}

export function formatCallDuration(
  startedAtIso: string | null,
  nowMs: number,
): string {
  if (!startedAtIso) return "00:00";
  const parsed = Date.parse(startedAtIso);
  if (Number.isNaN(parsed)) return "00:00";
  const totalSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function playCallEndedCue(): void {
  if (shouldMuteCallSounds(false)) return;
  const ctx = getCallAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, 493.88, 0.0, 0.09, 0.055, "triangle");
  scheduleTone(ctx, 349.23, 0.08, 0.15, 0.055, "triangle");
}
