import { create } from "zustand";
import { setMinimizeToTray } from "../lib/tauriBridge";
import {
  normalizeHexColor,
  type AccentColorKey,
  type ThemePreset,
} from "../lib/theme";
import type { CameraQuality, MicMode } from "../types/api";

const SETTINGS_STORAGE_KEY = "zephord_settings_v1";
const LEGACY_MIC_MODE_KEY = "zephord_mic_mode";
const LEGACY_PTT_KEY = "zephord_ptt_key";
const LEGACY_VOLUMES_KEY = "zephord_participant_volumes";
const CUSTOM_CURSOR_KEY = "zephord_custom_cursor";
const LEGACY_CURSOR_STYLE_KEY = "zephord_cursor_style";

export function applyCustomCursorClass(enabled: boolean): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.remove("zp-cursor-mascot", "zp-cursor-minimal");
  root.classList.toggle("zp-custom-cursor", enabled);
}

export interface AppSettingsData {
  audioInputId: string;
  audioOutputId: string;
  videoInputId: string;
  cameraQuality: CameraQuality;
  // Browser-level AGC is disabled so silent background hum isn't amplified
  aiNoiseSuppression: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  highPassFilter: boolean;
  micGain: number;
  masterOutputVolume: number;
  micLimiterEnabled: boolean;
  voiceAttenuationEnabled: boolean;
  voiceSoundsEnabled: boolean;
  inputMode: MicMode;
  voiceThresholdDb: number;
  pttKey: string;
  pttSoundEnabled: boolean;
  muteKey: string;
  deafenKey: string;
  userVolumes: Record<string, number>;
  localMutedUsers: Record<string, boolean>;
  streamVolumes: Record<string, number>;
  soundboardVolume: number;
  soundboardMuted: boolean;
  themePreset: ThemePreset;
  accentColor: AccentColorKey;
  customAccentHex: string;
  customBackgroundUrl: string;
  hasLocalWallpaper: boolean;
  backgroundDimming: number;
  backgroundBlur: number;
  customCursorEnabled: boolean;
  gamingMode: boolean;
  minimizeToTray: boolean;
  desktopNotificationsEnabled: boolean;
  soundEnabled: boolean;
  soundVolume: number;
  soundMessagesEnabled: boolean;
  soundVoiceEnabled: boolean;
  soundMuteEnabled: boolean;
}

const DEFAULT_SETTINGS: AppSettingsData = {
  audioInputId: "",
  audioOutputId: "",
  videoInputId: "",
  cameraQuality: "720p30",
  aiNoiseSuppression: true,
  noiseSuppression: false,
  echoCancellation: true,
  autoGainControl: false,
  highPassFilter: true,
  micGain: 100,
  masterOutputVolume: 100,
  micLimiterEnabled: true,
  voiceAttenuationEnabled: false,
  voiceSoundsEnabled: true,
  inputMode: "voice_activity",
  voiceThresholdDb: -50,
  pttKey: "F9",
  pttSoundEnabled: true,
  muteKey: "Ctrl+Shift+M",
  deafenKey: "Ctrl+Shift+D",
  userVolumes: {},
  localMutedUsers: {},
  streamVolumes: {},
  soundboardVolume: 80,
  soundboardMuted: false,
  themePreset: "zephord_purple",
  accentColor: "zephord_magenta",
  customAccentHex: "#b545f0",
  customBackgroundUrl: "",
  hasLocalWallpaper: false,
  backgroundDimming: 72,
  backgroundBlur: 0,
  customCursorEnabled: true,
  gamingMode: false,
  minimizeToTray: true,
  desktopNotificationsEnabled: true,
  soundEnabled: true,
  soundVolume: 80,
  soundMessagesEnabled: true,
  soundVoiceEnabled: true,
  soundMuteEnabled: true,
};

function clampDimming(val: number): number {
  if (!Number.isFinite(val)) return 72;
  return Math.max(20, Math.min(95, Math.round(val)));
}

function clampBlur(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(20, Math.round(val)));
}

function clampMicGain(val: number): number {
  if (!Number.isFinite(val)) return 100;
  return Math.max(50, Math.min(200, Math.round(val)));
}

function migrateAccentColor(val: unknown): AccentColorKey {
  switch (val) {
    case "zephord_purple":
    case "zephord_magenta":
      return "zephord_magenta";
    case "neon_pink":
    case "violet":
    case "indigo":
    case "sky_blue":
    case "teal_cyan":
    case "emerald":
    case "sunset_orange":
    case "amber_gold":
    case "ruby_red":
    case "rose_crimson":
    case "platinum":
    case "custom":
      return val;
    case "cyan":
      return "teal_cyan";
    case "neon_green":
      return "emerald";
    case "rose":
      return "rose_crimson";
    case "amber":
      return "amber_gold";
    default:
      return "zephord_magenta";
  }
}

function clampVolume(vol: number): number {
  if (!Number.isFinite(vol)) return 100;
  return Math.max(0, Math.min(200, Math.round(vol)));
}

function clampThresholdDb(db: number): number {
  if (!Number.isFinite(db)) return -50;
  return Math.max(-90, Math.min(0, Math.round(db)));
}

function sanitizeBackgroundUrl(url: unknown): string {
  if (typeof url !== "string") return "";
  if (url.trim().startsWith("data:")) return "";
  return url;
}

function loadInitialSettings(): AppSettingsData {
  if (typeof window === "undefined") {
    return { ...DEFAULT_SETTINGS };
  }

  let base: AppSettingsData = { ...DEFAULT_SETTINGS };
  let needsRewrite = false;

  try {
    const legacyMode = localStorage.getItem(LEGACY_MIC_MODE_KEY);
    if (legacyMode === "push_to_talk" || legacyMode === "voice_activity") {
      base.inputMode = legacyMode;
    }
    const legacyPtt = localStorage.getItem(LEGACY_PTT_KEY);
    if (legacyPtt && legacyPtt.trim()) {
      base.pttKey = legacyPtt.trim();
    }
    const legacyVolumesRaw = localStorage.getItem(LEGACY_VOLUMES_KEY);
    if (legacyVolumesRaw) {
      const parsedVols = JSON.parse(legacyVolumesRaw) as Record<string, number>;
      if (parsedVols && typeof parsedVols === "object") {
        const cleaned: Record<string, number> = {};
        for (const [uid, val] of Object.entries(parsedVols)) {
          cleaned[uid] = clampVolume(val);
        }
        base.userVolumes = cleaned;
      }
    }

    const legacyCursorStyle = localStorage.getItem(LEGACY_CURSOR_STYLE_KEY);
    if (legacyCursorStyle !== null) {
      const migratedEnabled = legacyCursorStyle !== "system";
      base.customCursorEnabled = migratedEnabled;
      localStorage.setItem(CUSTOM_CURSOR_KEY, String(migratedEnabled));
      localStorage.removeItem(LEGACY_CURSOR_STYLE_KEY);
      needsRewrite = true;
    } else {
      const rawCursorPref = localStorage.getItem(CUSTOM_CURSOR_KEY);
      if (rawCursorPref === "false") {
        base.customCursorEnabled = false;
      } else if (rawCursorPref === "true") {
        base.customCursorEnabled = true;
      }
    }

    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettingsData>;
      if (parsed && typeof parsed === "object") {
        if (
          typeof parsed.customBackgroundUrl === "string" &&
          parsed.customBackgroundUrl.trim().startsWith("data:")
        ) {
          needsRewrite = true;
        }
        const rawAccent = (parsed as { accentColor?: unknown }).accentColor;
        const migratedAccent = migrateAccentColor(rawAccent);
        if (rawAccent !== undefined && migratedAccent !== rawAccent) {
          needsRewrite = true;
        }
        const resolvedAiNs = parsed.aiNoiseSuppression ?? base.aiNoiseSuppression;
        base = {
          ...base,
          ...parsed,
          cameraQuality:
            parsed.cameraQuality === "1080p30" ? "1080p30" : "720p30",
          aiNoiseSuppression: resolvedAiNs,
          noiseSuppression: !resolvedAiNs,
          echoCancellation: true,
          autoGainControl: false,
          highPassFilter: true,
          micGain: clampMicGain(parsed.micGain ?? base.micGain),
          masterOutputVolume: clampVolume(
            parsed.masterOutputVolume ?? base.masterOutputVolume,
          ),
          micLimiterEnabled:
            parsed.micLimiterEnabled ?? base.micLimiterEnabled,
          voiceAttenuationEnabled:
            parsed.voiceAttenuationEnabled ?? base.voiceAttenuationEnabled,
          voiceSoundsEnabled:
            parsed.voiceSoundsEnabled ?? base.voiceSoundsEnabled,
          voiceThresholdDb: clampThresholdDb(
            parsed.voiceThresholdDb ?? base.voiceThresholdDb,
          ),
          inputMode:
            parsed.inputMode === "push_to_talk"
              ? "push_to_talk"
              : "voice_activity",
          userVolumes:
            parsed.userVolumes && typeof parsed.userVolumes === "object"
              ? Object.fromEntries(
                  Object.entries(parsed.userVolumes).map(([k, v]) => [
                    k,
                    clampVolume(v),
                  ]),
                )
              : base.userVolumes,
          localMutedUsers:
            parsed.localMutedUsers && typeof parsed.localMutedUsers === "object"
              ? Object.fromEntries(
                  Object.entries(parsed.localMutedUsers)
                    .filter(([, v]) => Boolean(v))
                    .map(([k]) => [k, true]),
                )
              : base.localMutedUsers,
          streamVolumes:
            parsed.streamVolumes && typeof parsed.streamVolumes === "object"
              ? Object.fromEntries(
                  Object.entries(parsed.streamVolumes).map(([k, v]) => [
                    k,
                    clampVolume(v),
                  ]),
                )
              : base.streamVolumes,
          soundboardVolume:
            typeof parsed.soundboardVolume === "number" &&
            Number.isFinite(parsed.soundboardVolume)
              ? Math.max(0, Math.min(100, Math.round(parsed.soundboardVolume)))
              : base.soundboardVolume,
          soundboardMuted: Boolean(parsed.soundboardMuted),
          themePreset: "zephord_purple",
          accentColor: migratedAccent,
          customAccentHex: normalizeHexColor(
            parsed.customAccentHex,
            base.customAccentHex,
          ),
          customBackgroundUrl: sanitizeBackgroundUrl(
            parsed.customBackgroundUrl,
          ),
          hasLocalWallpaper: Boolean(parsed.hasLocalWallpaper),
          backgroundDimming: clampDimming(
            parsed.backgroundDimming ?? base.backgroundDimming,
          ),
          backgroundBlur: clampBlur(
            parsed.backgroundBlur ?? base.backgroundBlur,
          ),
          customCursorEnabled:
            legacyCursorStyle !== null
              ? base.customCursorEnabled
              : localStorage.getItem(CUSTOM_CURSOR_KEY) === "false"
                ? false
                : localStorage.getItem(CUSTOM_CURSOR_KEY) === "true"
                  ? true
                  : ((parsed as { customCursorEnabled?: boolean })
                      .customCursorEnabled ?? base.customCursorEnabled),
          desktopNotificationsEnabled:
            parsed.desktopNotificationsEnabled ??
            base.desktopNotificationsEnabled,
          soundEnabled: parsed.soundEnabled ?? base.soundEnabled,
          soundVolume:
            typeof parsed.soundVolume === "number" &&
            Number.isFinite(parsed.soundVolume)
              ? Math.max(0, Math.min(100, Math.round(parsed.soundVolume)))
              : base.soundVolume,
          soundMessagesEnabled:
            parsed.soundMessagesEnabled ?? base.soundMessagesEnabled,
          soundVoiceEnabled:
            parsed.soundVoiceEnabled ?? base.soundVoiceEnabled,
          soundMuteEnabled: parsed.soundMuteEnabled ?? base.soundMuteEnabled,
        };
      }
    }
  } catch {
    // Fallback to defaults if localStorage is corrupt
  }

  if (needsRewrite) {
    persistSettings(base);
  }

  return base;
}

function persistSettings(state: AppSettingsData): void {
  if (typeof window === "undefined") return;
  try {
    const serializable: AppSettingsData = {
      audioInputId: state.audioInputId,
      audioOutputId: state.audioOutputId,
      videoInputId: state.videoInputId,
      cameraQuality: state.cameraQuality,
      aiNoiseSuppression: state.aiNoiseSuppression,
      noiseSuppression: !state.aiNoiseSuppression,
      echoCancellation: true,
      autoGainControl: false,
      highPassFilter: true,
      micGain: state.micGain,
      masterOutputVolume: state.masterOutputVolume,
      micLimiterEnabled: state.micLimiterEnabled,
      voiceAttenuationEnabled: state.voiceAttenuationEnabled,
      voiceSoundsEnabled: state.voiceSoundsEnabled,
      inputMode: state.inputMode,
      voiceThresholdDb: state.voiceThresholdDb,
      pttKey: state.pttKey,
      pttSoundEnabled: state.pttSoundEnabled,
      muteKey: state.muteKey,
      deafenKey: state.deafenKey,
      userVolumes: state.userVolumes,
      localMutedUsers: state.localMutedUsers,
      streamVolumes: state.streamVolumes,
      soundboardVolume: state.soundboardVolume,
      soundboardMuted: state.soundboardMuted,
      themePreset: "zephord_purple",
      accentColor: state.accentColor,
      customAccentHex: state.customAccentHex,
      customBackgroundUrl: sanitizeBackgroundUrl(state.customBackgroundUrl),
      hasLocalWallpaper: state.hasLocalWallpaper,
      backgroundDimming: state.backgroundDimming,
      backgroundBlur: state.backgroundBlur,
      customCursorEnabled: state.customCursorEnabled,
      gamingMode: state.gamingMode,
      minimizeToTray: state.minimizeToTray,
      desktopNotificationsEnabled: state.desktopNotificationsEnabled,
      soundEnabled: state.soundEnabled,
      soundVolume: state.soundVolume,
      soundMessagesEnabled: state.soundMessagesEnabled,
      soundVoiceEnabled: state.soundVoiceEnabled,
      soundMuteEnabled: state.soundMuteEnabled,
    };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(serializable));
    localStorage.setItem(CUSTOM_CURSOR_KEY, String(serializable.customCursorEnabled));
    localStorage.setItem(LEGACY_MIC_MODE_KEY, serializable.inputMode);
    localStorage.setItem(LEGACY_PTT_KEY, serializable.pttKey);
    localStorage.setItem(
      LEGACY_VOLUMES_KEY,
      JSON.stringify(serializable.userVolumes),
    );
  } catch {
    // Ignore storage quota errors
  }
}

interface SettingsState extends AppSettingsData {
  wallpaperVersion: number;
  updateSettings: (partial: Partial<AppSettingsData>) => void;
  bumpWallpaperVersion: () => void;
  setUserVolume: (userId: string, volume: number) => void;
  setUserLocalMuted: (userId: string, muted: boolean) => void;
  setStreamVolume: (participantId: string, volume: number) => void;
  setSoundboardVolume: (volume: number) => void;
  toggleSoundboardMuted: () => void;
  setGamingMode: (enabled: boolean) => void;
  toggleGamingMode: () => void;
  setCustomCursorEnabled: (enabled: boolean) => void;
  setMinimizeToTraySetting: (enabled: boolean) => void;
}

const initial = loadInitialSettings();

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...initial,
  wallpaperVersion: 0,

  bumpWallpaperVersion: () => {
    set((state) => ({ wallpaperVersion: state.wallpaperVersion + 1 }));
  },

  updateSettings: (partial) => {
    const prev = get();
    const next: AppSettingsData = {
      audioInputId: partial.audioInputId ?? prev.audioInputId,
      audioOutputId: partial.audioOutputId ?? prev.audioOutputId,
      videoInputId: partial.videoInputId ?? prev.videoInputId,
      cameraQuality: partial.cameraQuality ?? prev.cameraQuality,
      aiNoiseSuppression:
        partial.aiNoiseSuppression ?? prev.aiNoiseSuppression,
      noiseSuppression: !(
        partial.aiNoiseSuppression ?? prev.aiNoiseSuppression
      ),
      echoCancellation: true,
      autoGainControl: false,
      highPassFilter: true,
      micGain: clampMicGain(partial.micGain ?? prev.micGain),
      masterOutputVolume: clampVolume(
        partial.masterOutputVolume ?? prev.masterOutputVolume,
      ),
      micLimiterEnabled: partial.micLimiterEnabled ?? prev.micLimiterEnabled,
      voiceAttenuationEnabled:
        partial.voiceAttenuationEnabled ?? prev.voiceAttenuationEnabled,
      voiceSoundsEnabled:
        partial.voiceSoundsEnabled ?? prev.voiceSoundsEnabled,
      inputMode: partial.inputMode ?? prev.inputMode,
      voiceThresholdDb: clampThresholdDb(
        partial.voiceThresholdDb ?? prev.voiceThresholdDb,
      ),
      pttKey: partial.pttKey ?? prev.pttKey,
      pttSoundEnabled: partial.pttSoundEnabled ?? prev.pttSoundEnabled,
      muteKey: partial.muteKey ?? prev.muteKey,
      deafenKey: partial.deafenKey ?? prev.deafenKey,
      userVolumes: partial.userVolumes ?? prev.userVolumes,
      localMutedUsers: partial.localMutedUsers ?? prev.localMutedUsers,
      streamVolumes: partial.streamVolumes ?? prev.streamVolumes,
      soundboardVolume:
        partial.soundboardVolume !== undefined
          ? Math.max(0, Math.min(100, Math.round(partial.soundboardVolume)))
          : prev.soundboardVolume,
      soundboardMuted: partial.soundboardMuted ?? prev.soundboardMuted,
      themePreset: "zephord_purple",
      accentColor: partial.accentColor ?? prev.accentColor,
      customAccentHex: normalizeHexColor(
        partial.customAccentHex ?? prev.customAccentHex,
      ),
      customBackgroundUrl: sanitizeBackgroundUrl(
        partial.customBackgroundUrl ?? prev.customBackgroundUrl,
      ),
      hasLocalWallpaper: partial.hasLocalWallpaper ?? prev.hasLocalWallpaper,
      backgroundDimming: clampDimming(
        partial.backgroundDimming ?? prev.backgroundDimming,
      ),
      backgroundBlur: clampBlur(partial.backgroundBlur ?? prev.backgroundBlur),
      customCursorEnabled:
        partial.customCursorEnabled ?? prev.customCursorEnabled,
      gamingMode: partial.gamingMode ?? prev.gamingMode,
      minimizeToTray: partial.minimizeToTray ?? prev.minimizeToTray,
      desktopNotificationsEnabled:
        partial.desktopNotificationsEnabled ?? prev.desktopNotificationsEnabled,
      soundEnabled: partial.soundEnabled ?? prev.soundEnabled,
      soundVolume:
        partial.soundVolume !== undefined
          ? Math.max(0, Math.min(100, Math.round(partial.soundVolume)))
          : prev.soundVolume,
      soundMessagesEnabled:
        partial.soundMessagesEnabled ?? prev.soundMessagesEnabled,
      soundVoiceEnabled: partial.soundVoiceEnabled ?? prev.soundVoiceEnabled,
      soundMuteEnabled: partial.soundMuteEnabled ?? prev.soundMuteEnabled,
    };
    persistSettings(next);
    applyCustomCursorClass(next.customCursorEnabled);
    set(next);
  },

  setUserVolume: (userId, volume) => {
    const clamped = clampVolume(volume);
    const prev = get();
    const nextVolumes = {
      ...prev.userVolumes,
      [userId]: clamped,
    };
    const nextData: AppSettingsData = {
      ...prev,
      userVolumes: nextVolumes,
    };
    persistSettings(nextData);
    set({ userVolumes: nextVolumes });
  },

  setUserLocalMuted: (userId, muted) => {
    const prev = get();
    const nextMutedMap = { ...prev.localMutedUsers };
    if (muted) {
      nextMutedMap[userId] = true;
    } else {
      delete nextMutedMap[userId];
    }
    const nextData: AppSettingsData = {
      ...prev,
      localMutedUsers: nextMutedMap,
    };
    persistSettings(nextData);
    set({ localMutedUsers: nextMutedMap });
  },

  setStreamVolume: (participantId, volume) => {
    const clamped = clampVolume(volume);
    const prev = get();
    const nextVolumes = {
      ...prev.streamVolumes,
      [participantId]: clamped,
    };
    const nextData: AppSettingsData = {
      ...prev,
      streamVolumes: nextVolumes,
    };
    persistSettings(nextData);
    set({ streamVolumes: nextVolumes });
  },

  setSoundboardVolume: (volume) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    const prev = get();
    const nextMuted = clamped === 0 ? true : false;
    const nextData: AppSettingsData = {
      ...prev,
      soundboardVolume: clamped,
      soundboardMuted: nextMuted,
    };
    persistSettings(nextData);
    set({ soundboardVolume: clamped, soundboardMuted: nextMuted });
  },

  toggleSoundboardMuted: () => {
    const prev = get();
    const nextMuted = !prev.soundboardMuted;
    const nextData: AppSettingsData = {
      ...prev,
      soundboardMuted: nextMuted,
    };
    persistSettings(nextData);
    set({ soundboardMuted: nextMuted });
  },

  setGamingMode: (enabled) => {
    const prev = get();
    const nextData: AppSettingsData = { ...prev, gamingMode: enabled };
    persistSettings(nextData);
    set({ gamingMode: enabled });
  },

  toggleGamingMode: () => {
    const next = !get().gamingMode;
    get().setGamingMode(next);
  },

  setCustomCursorEnabled: (enabled) => {
    const prev = get();
    const nextData: AppSettingsData = {
      ...prev,
      customCursorEnabled: enabled,
    };
    persistSettings(nextData);
    applyCustomCursorClass(enabled);
    set({ customCursorEnabled: enabled });
  },

  setMinimizeToTraySetting: (enabled) => {
    const prev = get();
    const nextData: AppSettingsData = { ...prev, minimizeToTray: enabled };
    persistSettings(nextData);
    set({ minimizeToTray: enabled });
    void setMinimizeToTray(enabled);
  },
}));
