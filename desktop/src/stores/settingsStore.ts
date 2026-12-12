import { create } from "zustand";
import { setMinimizeToTray } from "../lib/tauriBridge";
import type { AccentColorKey, ThemePreset } from "../lib/theme";
import type { CameraQuality, MicMode } from "../types/api";

const SETTINGS_STORAGE_KEY = "zephord_settings_v1";
const LEGACY_MIC_MODE_KEY = "zephord_mic_mode";
const LEGACY_PTT_KEY = "zephord_ptt_key";
const LEGACY_VOLUMES_KEY = "zephord_participant_volumes";

export interface AppSettingsData {
  audioInputId: string;
  audioOutputId: string;
  videoInputId: string;
  cameraQuality: CameraQuality;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  highPassFilter: boolean;
  inputMode: MicMode;
  voiceThresholdDb: number;
  pttKey: string;
  pttSoundEnabled: boolean;
  muteKey: string;
  deafenKey: string;
  userVolumes: Record<string, number>;
  streamVolumes: Record<string, number>;
  soundboardVolume: number;
  soundboardMuted: boolean;
  themePreset: ThemePreset;
  accentColor: AccentColorKey;
  customBackgroundUrl: string;
  hasLocalWallpaper: boolean;
  backgroundDimming: number;
  gamingMode: boolean;
  minimizeToTray: boolean;
}

const DEFAULT_SETTINGS: AppSettingsData = {
  audioInputId: "",
  audioOutputId: "",
  videoInputId: "",
  cameraQuality: "720p30",
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
  highPassFilter: true,
  inputMode: "voice_activity",
  voiceThresholdDb: -50,
  pttKey: "F9",
  pttSoundEnabled: true,
  muteKey: "Ctrl+Shift+M",
  deafenKey: "Ctrl+Shift+D",
  userVolumes: {},
  streamVolumes: {},
  soundboardVolume: 80,
  soundboardMuted: false,
  themePreset: "zephord_dark",
  accentColor: "zephord_magenta",
  customBackgroundUrl: "",
  hasLocalWallpaper: false,
  backgroundDimming: 72,
  gamingMode: false,
  minimizeToTray: true,
};

function clampDimming(val: number): number {
  if (!Number.isFinite(val)) return 72;
  return Math.max(20, Math.min(95, Math.round(val)));
}

function isValidThemePreset(val: unknown): val is ThemePreset {
  return (
    val === "zephord_dark" ||
    val === "amoled" ||
    val === "midnight_blue" ||
    val === "carbon_slate"
  );
}

function isValidAccent(val: unknown): val is AccentColorKey {
  return (
    val === "zephord_magenta" ||
    val === "indigo" ||
    val === "cyan" ||
    val === "neon_green" ||
    val === "rose" ||
    val === "amber"
  );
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
  let strippedLegacyDataUrl = false;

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

    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettingsData>;
      if (parsed && typeof parsed === "object") {
        if (
          typeof parsed.customBackgroundUrl === "string" &&
          parsed.customBackgroundUrl.trim().startsWith("data:")
        ) {
          strippedLegacyDataUrl = true;
        }
        const rawAccent = (parsed as { accentColor?: unknown }).accentColor;
        if (rawAccent === "zephord_purple") {
          strippedLegacyDataUrl = true;
        }
        base = {
          ...base,
          ...parsed,
          cameraQuality:
            parsed.cameraQuality === "1080p30" ? "1080p30" : "720p30",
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
          themePreset: isValidThemePreset(parsed.themePreset)
            ? parsed.themePreset
            : base.themePreset,
          accentColor:
            rawAccent === "zephord_purple"
              ? "zephord_magenta"
              : isValidAccent(rawAccent)
                ? rawAccent
                : base.accentColor,
          customBackgroundUrl: sanitizeBackgroundUrl(
            parsed.customBackgroundUrl,
          ),
          hasLocalWallpaper: Boolean(parsed.hasLocalWallpaper),
          backgroundDimming: clampDimming(
            parsed.backgroundDimming ?? base.backgroundDimming,
          ),
        };
      }
    }
  } catch {
    // Fallback to defaults if localStorage is corrupt
  }

  if (strippedLegacyDataUrl) {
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
      noiseSuppression: state.noiseSuppression,
      echoCancellation: state.echoCancellation,
      autoGainControl: state.autoGainControl,
      highPassFilter: state.highPassFilter,
      inputMode: state.inputMode,
      voiceThresholdDb: state.voiceThresholdDb,
      pttKey: state.pttKey,
      pttSoundEnabled: state.pttSoundEnabled,
      muteKey: state.muteKey,
      deafenKey: state.deafenKey,
      userVolumes: state.userVolumes,
      streamVolumes: state.streamVolumes,
      soundboardVolume: state.soundboardVolume,
      soundboardMuted: state.soundboardMuted,
      themePreset: state.themePreset,
      accentColor: state.accentColor,
      customBackgroundUrl: sanitizeBackgroundUrl(state.customBackgroundUrl),
      hasLocalWallpaper: state.hasLocalWallpaper,
      backgroundDimming: state.backgroundDimming,
      gamingMode: state.gamingMode,
      minimizeToTray: state.minimizeToTray,
    };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(serializable));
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
  setStreamVolume: (participantId: string, volume: number) => void;
  setSoundboardVolume: (volume: number) => void;
  toggleSoundboardMuted: () => void;
  setGamingMode: (enabled: boolean) => void;
  toggleGamingMode: () => void;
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
      noiseSuppression: partial.noiseSuppression ?? prev.noiseSuppression,
      echoCancellation: partial.echoCancellation ?? prev.echoCancellation,
      autoGainControl: partial.autoGainControl ?? prev.autoGainControl,
      highPassFilter: partial.highPassFilter ?? prev.highPassFilter,
      inputMode: partial.inputMode ?? prev.inputMode,
      voiceThresholdDb: clampThresholdDb(
        partial.voiceThresholdDb ?? prev.voiceThresholdDb,
      ),
      pttKey: partial.pttKey ?? prev.pttKey,
      pttSoundEnabled: partial.pttSoundEnabled ?? prev.pttSoundEnabled,
      muteKey: partial.muteKey ?? prev.muteKey,
      deafenKey: partial.deafenKey ?? prev.deafenKey,
      userVolumes: partial.userVolumes ?? prev.userVolumes,
      streamVolumes: partial.streamVolumes ?? prev.streamVolumes,
      soundboardVolume:
        partial.soundboardVolume !== undefined
          ? Math.max(0, Math.min(100, Math.round(partial.soundboardVolume)))
          : prev.soundboardVolume,
      soundboardMuted: partial.soundboardMuted ?? prev.soundboardMuted,
      themePreset: partial.themePreset ?? prev.themePreset,
      accentColor: partial.accentColor ?? prev.accentColor,
      customBackgroundUrl: sanitizeBackgroundUrl(
        partial.customBackgroundUrl ?? prev.customBackgroundUrl,
      ),
      hasLocalWallpaper: partial.hasLocalWallpaper ?? prev.hasLocalWallpaper,
      backgroundDimming: clampDimming(
        partial.backgroundDimming ?? prev.backgroundDimming,
      ),
      gamingMode: partial.gamingMode ?? prev.gamingMode,
      minimizeToTray: partial.minimizeToTray ?? prev.minimizeToTray,
    };
    persistSettings(next);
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

  setMinimizeToTraySetting: (enabled) => {
    const prev = get();
    const nextData: AppSettingsData = { ...prev, minimizeToTray: enabled };
    persistSettings(nextData);
    set({ minimizeToTray: enabled });
    void setMinimizeToTray(enabled);
  },
}));
