import { useAuthStore } from "../stores/authStore";
import { useSettingsStore } from "../stores/settingsStore";

let uiAudioCtx: AudioContext | null = null;
let lastNotificationPingAt = 0;
const NOTIFICATION_THROTTLE_MS = 1200;

function getUiAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;

  if (!uiAudioCtx) {
    uiAudioCtx = new Ctor();
  }
  if (uiAudioCtx.state === "suspended") {
    void uiAudioCtx.resume().catch(() => {});
  }
  return uiAudioCtx;
}

function getNormalizedVolume(): number {
  const raw = useSettingsStore.getState().soundVolume;
  if (!Number.isFinite(raw)) return 0.8;
  return Math.max(0, Math.min(1, raw / 100));
}

function isDndActive(): boolean {
  return useAuthStore.getState().user?.status === "dnd";
}

interface ToneOptions {
  type?: OscillatorType;
  startOffset?: number;
  freqStart: number;
  freqEnd?: number;
  duration: number;
  attack?: number;
  peakGain: number;
}

function scheduleSmoothTone(
  ctx: AudioContext,
  baseTime: number,
  volume: number,
  opts: ToneOptions,
): void {
  const scaledGain = opts.peakGain * volume;
  if (scaledGain <= 0.0001) return;

  const startTime = baseTime + (opts.startOffset ?? 0);
  const attack = Math.min(opts.attack ?? 0.014, opts.duration * 0.4);
  const stopTime = startTime + opts.duration;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = opts.type ?? "sine";
  osc.frequency.setValueAtTime(opts.freqStart, startTime);
  if (opts.freqEnd !== undefined && opts.freqEnd !== opts.freqStart) {
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(20, opts.freqEnd),
      stopTime,
    );
  }

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(scaledGain, startTime + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, stopTime);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(stopTime + 0.015);
}

/**
 * 2 nốt tăng nhẹ êm ái khi mình vào phòng thoại.
 */
export function playVoiceJoin(preview = false): void {
  try {
    const settings = useSettingsStore.getState();
    if (!preview && (!settings.soundEnabled || !settings.soundVoiceEnabled)) {
      return;
    }
    const vol = getNormalizedVolume();
    if (vol <= 0) return;

    const ctx = getUiAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    scheduleSmoothTone(ctx, now, vol, {
      type: "sine",
      startOffset: 0,
      freqStart: 523.25, // C5
      duration: 0.09,
      attack: 0.012,
      peakGain: 0.09,
    });
    scheduleSmoothTone(ctx, now, vol, {
      type: "sine",
      startOffset: 0.075,
      freqStart: 659.25, // E5
      duration: 0.14,
      attack: 0.014,
      peakGain: 0.1,
    });
  } catch {
    // Bỏ qua lỗi AudioContext nếu trình duyệt chặn autoplay
  }
}

/**
 * 2 nốt hạ nhẹ khi mình rời phòng thoại.
 */
export function playVoiceLeave(preview = false): void {
  try {
    const settings = useSettingsStore.getState();
    if (!preview && (!settings.soundEnabled || !settings.soundVoiceEnabled)) {
      return;
    }
    const vol = getNormalizedVolume();
    if (vol <= 0) return;

    const ctx = getUiAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    scheduleSmoothTone(ctx, now, vol, {
      type: "sine",
      startOffset: 0,
      freqStart: 587.33, // D5
      duration: 0.085,
      attack: 0.012,
      peakGain: 0.085,
    });
    scheduleSmoothTone(ctx, now, vol, {
      type: "sine",
      startOffset: 0.07,
      freqStart: 440, // A4
      duration: 0.14,
      attack: 0.014,
      peakGain: 0.08,
    });
  } catch {
    // Bỏ qua lỗi AudioContext
  }
}

/**
 * Tiếng gõ nhẹ tinh tế khi người khác vào phòng thoại mình đang ngồi.
 */
export function playPeerVoiceJoin(): void {
  try {
    const settings = useSettingsStore.getState();
    if (!settings.soundEnabled || !settings.voiceSoundsEnabled) return;
    const vol = getNormalizedVolume();
    if (vol <= 0) return;

    const ctx = getUiAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    scheduleSmoothTone(ctx, now, vol, {
      type: "triangle",
      startOffset: 0,
      freqStart: 680,
      freqEnd: 860,
      duration: 0.065,
      attack: 0.008,
      peakGain: 0.05,
    });
  } catch {
    // Bỏ qua lỗi AudioContext
  }
}

/**
 * Tiếng gõ nhẹ tinh tế khi người khác rời phòng thoại mình đang ngồi.
 */
export function playPeerVoiceLeave(): void {
  try {
    const settings = useSettingsStore.getState();
    if (!settings.soundEnabled || !settings.voiceSoundsEnabled) return;
    const vol = getNormalizedVolume();
    if (vol <= 0) return;

    const ctx = getUiAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    scheduleSmoothTone(ctx, now, vol, {
      type: "triangle",
      startOffset: 0,
      freqStart: 540,
      freqEnd: 390,
      duration: 0.07,
      attack: 0.008,
      peakGain: 0.045,
    });
  } catch {
    // Bỏ qua lỗi AudioContext
  }
}

/**
 * Tiếng bật/tắt Micro ngắn gọn, phân biệt rõ cao độ bật vs tắt.
 */
export function playMuteToggle(muted: boolean, preview = false): void {
  try {
    const settings = useSettingsStore.getState();
    if (!preview && (!settings.soundEnabled || !settings.soundMuteEnabled)) {
      return;
    }
    const vol = getNormalizedVolume();
    if (vol <= 0) return;

    const ctx = getUiAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (muted) {
      // Tắt mic: cao độ hạ xuống
      scheduleSmoothTone(ctx, now, vol, {
        type: "triangle",
        startOffset: 0,
        freqStart: 440,
        freqEnd: 310,
        duration: 0.075,
        attack: 0.008,
        peakGain: 0.08,
      });
    } else {
      // Bật mic: cao độ nâng lên
      scheduleSmoothTone(ctx, now, vol, {
        type: "sine",
        startOffset: 0,
        freqStart: 560,
        freqEnd: 740,
        duration: 0.075,
        attack: 0.008,
        peakGain: 0.085,
      });
    }
  } catch {
    // Bỏ qua lỗi AudioContext
  }
}

/**
 * Tiếng đôi phân biệt rõ bật vs tắt Tai nghe.
 */
export function playDeafenToggle(deafened: boolean, preview = false): void {
  try {
    const settings = useSettingsStore.getState();
    if (!preview && (!settings.soundEnabled || !settings.soundMuteEnabled)) {
      return;
    }
    const vol = getNormalizedVolume();
    if (vol <= 0) return;

    const ctx = getUiAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (deafened) {
      // Tắt tai nghe: 2 nốt trầm xuống
      scheduleSmoothTone(ctx, now, vol, {
        type: "triangle",
        startOffset: 0,
        freqStart: 493.88, // B4
        duration: 0.065,
        attack: 0.008,
        peakGain: 0.08,
      });
      scheduleSmoothTone(ctx, now, vol, {
        type: "triangle",
        startOffset: 0.065,
        freqStart: 329.63, // E4
        duration: 0.09,
        attack: 0.008,
        peakGain: 0.075,
      });
    } else {
      // Mở lại tai nghe: 2 nốt sáng lên
      scheduleSmoothTone(ctx, now, vol, {
        type: "sine",
        startOffset: 0,
        freqStart: 440, // A4
        duration: 0.065,
        attack: 0.008,
        peakGain: 0.08,
      });
      scheduleSmoothTone(ctx, now, vol, {
        type: "sine",
        startOffset: 0.065,
        freqStart: 659.25, // E5
        duration: 0.095,
        attack: 0.008,
        peakGain: 0.09,
      });
    }
  } catch {
    // Bỏ qua lỗi AudioContext
  }
}

/**
 * Tiếng chuông bong bóng mềm (throttle tối đa 1 lần mỗi 1.2 giây).
 * Tôn trọng trạng thái Không làm phiền (dnd).
 */
export function playNotificationPing(preview = false): void {
  try {
    const settings = useSettingsStore.getState();
    if (!preview) {
      if (!settings.soundEnabled || !settings.soundMessagesEnabled) return;
      if (isDndActive()) return;

      const nowMs = Date.now();
      if (nowMs - lastNotificationPingAt < NOTIFICATION_THROTTLE_MS) {
        return;
      }
      lastNotificationPingAt = nowMs;
    }

    const vol = getNormalizedVolume();
    if (vol <= 0) return;

    const ctx = getUiAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    scheduleSmoothTone(ctx, now, vol, {
      type: "sine",
      startOffset: 0,
      freqStart: 783.99, // G5
      freqEnd: 880,
      duration: 0.08,
      attack: 0.01,
      peakGain: 0.085,
    });
    scheduleSmoothTone(ctx, now, vol, {
      type: "sine",
      startOffset: 0.068,
      freqStart: 1046.5, // C6
      duration: 0.16,
      attack: 0.01,
      peakGain: 0.095,
    });
  } catch {
    // Bỏ qua lỗi AudioContext
  }
}
