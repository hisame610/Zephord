import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";
import { isAppBackgroundPaused, subscribeAppPower } from "../lib/appPower";
import {
  getGamingModeStatus,
  isTauriRuntime,
  listenTauri,
  TAURI_EVENTS,
  triggerRamTrimNow,
  updateGamingModeConfig,
  type NativeGamingModeStatus,
  type NativeRamStatsEvent,
  type OverlayCorner,
} from "../lib/tauriBridge";
import { wsClient } from "../lib/ws";
import type { UserStatus } from "../types/api";
import { useAuthStore } from "./authStore";
import { useChatStore } from "./chatStore";
import { useSettingsStore } from "./settingsStore";
import { useDmCallStore } from "./useDmCallStore";
import { useSocialStore } from "./useSocialStore";
import { useVoiceStore } from "./voiceStore";

const GAMING_MODE_STORAGE_KEY = "zephord_gaming_mode_v1";
const PRE_GAMING_STATUS_KEY = "zephord_pre_gaming_status_v1";

export interface VoiceOverlayConfig {
  enabled: boolean;
  onlyWhenGaming: boolean;
  onlySpeaking: boolean;
  corner: OverlayCorner;
  compact: boolean;
  maxVisible: number;
}

export interface GamingModePersistedConfig {
  autoEnabled: boolean;
  shareGameActivity: boolean;
  manualEnabled: boolean;
  freezeAnimations: boolean;
  flushInactiveCache: boolean;
  autoDndWhileGaming: boolean;
  customGames: string[];
  ignoredExes: string[];
  voiceOverlay: VoiceOverlayConfig;
}

const DEFAULT_VOICE_OVERLAY_CONFIG: VoiceOverlayConfig = {
  enabled: true,
  onlyWhenGaming: true,
  onlySpeaking: false,
  corner: "top-left",
  compact: false,
  maxVisible: 5,
};

const DEFAULT_GAMING_CONFIG: GamingModePersistedConfig = {
  autoEnabled: true,
  shareGameActivity: true,
  manualEnabled: false,
  freezeAnimations: true,
  flushInactiveCache: true,
  autoDndWhileGaming: false,
  customGames: [],
  ignoredExes: [],
  voiceOverlay: { ...DEFAULT_VOICE_OVERLAY_CONFIG },
};

function isValidOverlayCorner(val: unknown): val is OverlayCorner {
  return (
    val === "top-left" ||
    val === "top-right" ||
    val === "bottom-left" ||
    val === "bottom-right"
  );
}

function normalizeVoiceOverlayConfig(raw: unknown): VoiceOverlayConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_VOICE_OVERLAY_CONFIG };
  }
  const p = raw as Partial<VoiceOverlayConfig>;
  const rawMaxVisible =
    typeof p.maxVisible === "number" && Number.isFinite(p.maxVisible)
      ? Math.round(p.maxVisible)
      : DEFAULT_VOICE_OVERLAY_CONFIG.maxVisible;

  return {
    enabled:
      typeof p.enabled === "boolean"
        ? p.enabled
        : DEFAULT_VOICE_OVERLAY_CONFIG.enabled,
    onlyWhenGaming:
      typeof p.onlyWhenGaming === "boolean"
        ? p.onlyWhenGaming
        : DEFAULT_VOICE_OVERLAY_CONFIG.onlyWhenGaming,
    onlySpeaking:
      typeof p.onlySpeaking === "boolean"
        ? p.onlySpeaking
        : DEFAULT_VOICE_OVERLAY_CONFIG.onlySpeaking,
    corner: isValidOverlayCorner(p.corner)
      ? p.corner
      : DEFAULT_VOICE_OVERLAY_CONFIG.corner,
    compact:
      typeof p.compact === "boolean"
        ? p.compact
        : DEFAULT_VOICE_OVERLAY_CONFIG.compact,
    maxVisible: Math.min(8, Math.max(1, rawMaxVisible)),
  };
}

function normalizeActivityName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").trim();
  if (!cleaned) return null;
  return Array.from(cleaned).slice(0, 64).join("");
}

// Track temporary preview blob URLs that can be safely revoked when no longer mounted
const unusedTempBlobUrls = new Set<string>();

export function revokeQueuedTempBlobUrls(): number {
  let count = 0;
  for (const url of unusedTempBlobUrls) {
    try {
      URL.revokeObjectURL(url);
      count += 1;
    } catch {
      // Ignore already-revoked URLs
    }
  }
  unusedTempBlobUrls.clear();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("zephord:gaming-flush-cache"));
  }
  return count;
}

function normalizeExeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(trimmed);
  }
  return result;
}

function loadPersistedGamingConfig(): GamingModePersistedConfig {
  if (typeof window === "undefined") {
    return { ...DEFAULT_GAMING_CONFIG };
  }

  try {
    const raw = localStorage.getItem(GAMING_MODE_STORAGE_KEY);
    if (!raw) {
      // Migrate legacy manual toggle from settingsStore on first load
      const legacyManual = useSettingsStore.getState().gamingMode;
      return {
        ...DEFAULT_GAMING_CONFIG,
        manualEnabled: Boolean(legacyManual),
      };
    }

    const parsed = JSON.parse(raw) as Partial<GamingModePersistedConfig>;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_GAMING_CONFIG };
    }

    return {
      autoEnabled:
        typeof parsed.autoEnabled === "boolean"
          ? parsed.autoEnabled
          : DEFAULT_GAMING_CONFIG.autoEnabled,
      shareGameActivity:
        typeof parsed.shareGameActivity === "boolean"
          ? parsed.shareGameActivity
          : DEFAULT_GAMING_CONFIG.shareGameActivity,
      manualEnabled:
        typeof parsed.manualEnabled === "boolean"
          ? parsed.manualEnabled
          : DEFAULT_GAMING_CONFIG.manualEnabled,
      freezeAnimations:
        typeof parsed.freezeAnimations === "boolean"
          ? parsed.freezeAnimations
          : DEFAULT_GAMING_CONFIG.freezeAnimations,
      flushInactiveCache:
        typeof parsed.flushInactiveCache === "boolean"
          ? parsed.flushInactiveCache
          : DEFAULT_GAMING_CONFIG.flushInactiveCache,
      autoDndWhileGaming:
        typeof parsed.autoDndWhileGaming === "boolean"
          ? parsed.autoDndWhileGaming
          : DEFAULT_GAMING_CONFIG.autoDndWhileGaming,
      customGames: normalizeExeList(parsed.customGames),
      ignoredExes: normalizeExeList(parsed.ignoredExes),
      voiceOverlay: normalizeVoiceOverlayConfig(parsed.voiceOverlay),
    };
  } catch {
    return { ...DEFAULT_GAMING_CONFIG };
  }
}

function savePersistedGamingConfig(cfg: GamingModePersistedConfig): void {
  if (typeof window === "undefined") return;
  try {
    const payload: GamingModePersistedConfig = {
      autoEnabled: cfg.autoEnabled,
      shareGameActivity: cfg.shareGameActivity,
      manualEnabled: cfg.manualEnabled,
      freezeAnimations: cfg.freezeAnimations,
      flushInactiveCache: cfg.flushInactiveCache,
      autoDndWhileGaming: cfg.autoDndWhileGaming,
      customGames: cfg.customGames,
      ignoredExes: cfg.ignoredExes,
      voiceOverlay: cfg.voiceOverlay,
    };
    localStorage.setItem(GAMING_MODE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore localStorage quota errors
  }
}

interface SavedPreGamingStatusPayload {
  userId: string;
  status: UserStatus;
}

function isValidUserStatus(val: unknown): val is UserStatus {
  return (
    val === "online" ||
    val === "idle" ||
    val === "dnd" ||
    val === "offline"
  );
}

function readSavedPreGamingStatus(expectedUserId: string): UserStatus | null {
  if (typeof window === "undefined" || !expectedUserId) return null;
  try {
    const raw = localStorage.getItem(PRE_GAMING_STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedPreGamingStatusPayload>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.userId !== "string"
    ) {
      localStorage.removeItem(PRE_GAMING_STATUS_KEY);
      return null;
    }
    if (parsed.userId !== expectedUserId) {
      return null;
    }
    return isValidUserStatus(parsed.status) ? parsed.status : null;
  } catch {
    try {
      localStorage.removeItem(PRE_GAMING_STATUS_KEY);
    } catch {
      // Ignore storage errors
    }
    return null;
  }
}

function writeSavedPreGamingStatus(
  payload: SavedPreGamingStatusPayload | null,
): void {
  if (typeof window === "undefined") return;
  try {
    if (payload) {
      localStorage.setItem(PRE_GAMING_STATUS_KEY, JSON.stringify(payload));
    } else {
      localStorage.removeItem(PRE_GAMING_STATUS_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearSavedPreGamingStatusForUser(
  userId?: string | null,
): void {
  if (typeof window === "undefined") return;
  try {
    if (!userId) {
      localStorage.removeItem(PRE_GAMING_STATUS_KEY);
      return;
    }
    const raw = localStorage.getItem(PRE_GAMING_STATUS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<SavedPreGamingStatusPayload>;
    if (!parsed?.userId || parsed.userId === userId) {
      localStorage.removeItem(PRE_GAMING_STATUS_KEY);
    }
  } catch {
    try {
      localStorage.removeItem(PRE_GAMING_STATUS_KEY);
    } catch {
      // Ignore
    }
  }
}

export function syncGamingModeDomClass(
  isActive: boolean,
  freezeAnimations: boolean,
): void {
  if (typeof document === "undefined") return;
  const shouldFreeze = isActive && freezeAnimations;
  document.documentElement.classList.toggle("zp-gaming-mode", shouldFreeze);
  document.documentElement.classList.remove("gaming-mode");
  document.body?.classList.remove("gaming-mode");
}

function computeRamSaved(
  ramMb: number | null,
  peakMb: number | null,
  fallbackSaved: number | null,
): number | null {
  if (ramMb !== null && peakMb !== null && peakMb > ramMb) {
    return peakMb - ramMb;
  }
  return fallbackSaved;
}

export interface FreeRamSummary {
  beforeMb: number | null;
  afterMb: number | null;
  flushedChannels: number;
}

interface GamingModeStoreState extends GamingModePersistedConfig {
  isActive: boolean;
  detectedGameName: string | null;
  detectedExe: string | null;
  ramMb: number | null;
  peakRamBeforeGamingMb: number | null;
  ramSavedMb: number | null;
  isWindowBackgrounded: boolean;
  settingsOpen: boolean;
  voiceOverlayPreviewActive: boolean;

  setAutoEnabled: (enabled: boolean) => void;
  setShareGameActivity: (enabled: boolean) => void;
  setManualEnabled: (enabled: boolean) => void;
  toggleManualGamingMode: () => void;
  setFreezeAnimations: (enabled: boolean) => void;
  setFlushInactiveCache: (enabled: boolean) => void;
  setAutoDndWhileGaming: (enabled: boolean) => void;
  addCustomGame: (exe: string) => void;
  removeCustomGame: (exe: string) => void;
  addIgnoredExe: (exe: string) => void;
  removeIgnoredExe: (exe: string) => void;
  updateVoiceOverlayConfig: (patch: Partial<VoiceOverlayConfig>) => void;
  startVoiceOverlayPreview: (durationMs?: number) => void;
  stopVoiceOverlayPreview: () => void;
  setSettingsOpen: (open: boolean) => void;
  syncActivityToServer: (force?: boolean) => void;
  flushInactiveChannelCaches: () => number;
  freeRamNow: () => Promise<FreeRamSummary>;
  refreshNativeStatus: () => Promise<void>;
  initGamingModeRuntime: () => () => void;
}

const initialCfg = loadPersistedGamingConfig();
const initialActive = initialCfg.manualEnabled;

if (typeof document !== "undefined") {
  syncGamingModeDomClass(initialActive, initialCfg.freezeAnimations);
}

export const useGamingModeStore = create<GamingModeStoreState>((set, get) => {
  let lastSyncedActivityName: string | null = null;
  let voiceOverlayPreviewTimer: number | null = null;

  const clearPreviewTimer = () => {
    if (voiceOverlayPreviewTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(voiceOverlayPreviewTimer);
      voiceOverlayPreviewTimer = null;
    }
  };

  const syncActivityToServer = (force = false) => {
    const s = get();
    const name = s.shareGameActivity
      ? normalizeActivityName(s.detectedGameName)
      : null;
    if (!force && name === lastSyncedActivityName) {
      return;
    }
    if (wsClient.send({ type: "update_activity", name })) {
      lastSyncedActivityName = name;
    }
  };

  const syncLegacySettingsFlag = (active: boolean) => {
    const settings = useSettingsStore.getState();
    if (settings.gamingMode !== active) {
      settings.setGamingMode(active);
    }
  };

  const applyAutoDndTransition = (enteringGaming: boolean) => {
    const auth = useAuthStore.getState();
    const currentUser = auth.user;
    const token = auth.token;
    if (!currentUser || !token) return;

    if (enteringGaming) {
      if (!get().autoDndWhileGaming) return;
      if (currentUser.status !== "dnd") {
        writeSavedPreGamingStatus({
          userId: currentUser.id,
          status: currentUser.status,
        });
        void auth.updateProfile({ status: "dnd" }).catch(() => {});
      }
    } else {
      const savedStatus = readSavedPreGamingStatus(currentUser.id);
      if (savedStatus) {
        writeSavedPreGamingStatus(null);
        if (currentUser.status === "dnd" && savedStatus !== "dnd") {
          void auth.updateProfile({ status: savedStatus }).catch(() => {});
        }
      }
    }
  };

  const handleActiveChanged = (prevActive: boolean, nextActive: boolean) => {
    syncGamingModeDomClass(nextActive, get().freezeAnimations);
    syncLegacySettingsFlag(nextActive);

    if (!prevActive && nextActive) {
      if (get().flushInactiveCache) {
        get().flushInactiveChannelCaches();
      }
      useVoiceStore.getState().stopSelfStreamPreview();
      applyAutoDndTransition(true);
    } else if (prevActive && !nextActive) {
      applyAutoDndTransition(false);
    }
  };

  const applyNativeStatus = (payload: NativeGamingModeStatus) => {
    const prev = get();
    const shouldTrackGame =
      prev.autoEnabled ||
      prev.shareGameActivity ||
      (prev.voiceOverlay.enabled && prev.voiceOverlay.onlyWhenGaming);
    const detectedExe = shouldTrackGame ? payload.detected_exe : null;
    const detectedGameName = shouldTrackGame
      ? payload.detected_game_name
      : null;
    const nextActive =
      prev.manualEnabled || (prev.autoEnabled && Boolean(detectedExe));
    const ramMb = payload.ram_mb > 0 ? payload.ram_mb : prev.ramMb;
    const peakMb = payload.peak_ram_before_gaming_mb;
    const ramSavedMb = nextActive
      ? computeRamSaved(ramMb, peakMb, prev.ramSavedMb)
      : null;

    set({
      isActive: nextActive,
      detectedExe,
      detectedGameName,
      ramMb,
      peakRamBeforeGamingMb: peakMb,
      ramSavedMb,
    });

    if (prev.isActive !== nextActive) {
      handleActiveChanged(prev.isActive, nextActive);
    } else {
      syncGamingModeDomClass(nextActive, prev.freezeAnimations);
      syncLegacySettingsFlag(nextActive);
    }

    if (prev.detectedGameName !== detectedGameName) {
      syncActivityToServer();
    }
  };

  const computeCurrentMediaFlags = () => {
    const voice = useVoiceStore.getState();
    const dmCall = useDmCallStore.getState();
    return {
      isScreenSharing: Boolean(
        voice.isScreenSharing ||
          voice.isNativeScreenSharing ||
          dmCall.pendingScreenShare,
      ),
      isCameraOn: Boolean(voice.isCameraOn),
      isInVoice: Boolean(
        (voice.connectionState !== "disconnected" &&
          voice.activeCallMode !== "none") ||
          dmCall.status === "active",
      ),
    };
  };

  const pushConfigToRust = async (override?: {
    isScreenSharing?: boolean;
    isCameraOn?: boolean;
    isInVoice?: boolean;
    settingsOpen?: boolean;
  }) => {
    if (!isTauriRuntime()) return;
    const s = get();
    const media = computeCurrentMediaFlags();
    const isScreenSharing = override?.isScreenSharing ?? media.isScreenSharing;
    const isCameraOn = override?.isCameraOn ?? media.isCameraOn;
    const isInVoice = override?.isInVoice ?? media.isInVoice;
    const settingsOpen = override?.settingsOpen ?? s.settingsOpen;

    const status = await updateGamingModeConfig({
      auto_enabled: s.autoEnabled,
      share_activity:
        s.shareGameActivity ||
        (s.voiceOverlay.enabled && s.voiceOverlay.onlyWhenGaming),
      manual_override: s.manualEnabled,
      custom_games: s.customGames,
      ignored_exes: s.ignoredExes,
      is_screen_sharing: isScreenSharing,
      is_camera_on: isCameraOn,
      is_in_voice: isInVoice,
      settings_open: settingsOpen,
    });
    if (status) {
      applyNativeStatus(status);
    }
  };

  const updatePersistedFields = (
    partial: Partial<GamingModePersistedConfig>,
  ) => {
    const prev = get();
    const nextCfg: GamingModePersistedConfig = {
      autoEnabled: partial.autoEnabled ?? prev.autoEnabled,
      shareGameActivity: partial.shareGameActivity ?? prev.shareGameActivity,
      manualEnabled: partial.manualEnabled ?? prev.manualEnabled,
      freezeAnimations: partial.freezeAnimations ?? prev.freezeAnimations,
      flushInactiveCache: partial.flushInactiveCache ?? prev.flushInactiveCache,
      autoDndWhileGaming: partial.autoDndWhileGaming ?? prev.autoDndWhileGaming,
      customGames: partial.customGames ?? prev.customGames,
      ignoredExes: partial.ignoredExes ?? prev.ignoredExes,
      voiceOverlay: partial.voiceOverlay ?? prev.voiceOverlay,
    };

    const shouldTrackGame =
      nextCfg.autoEnabled ||
      nextCfg.shareGameActivity ||
      (nextCfg.voiceOverlay.enabled && nextCfg.voiceOverlay.onlyWhenGaming);
    const nextDetectedExe = shouldTrackGame ? prev.detectedExe : null;
    const nextDetectedName = shouldTrackGame ? prev.detectedGameName : null;
    const nextActive =
      nextCfg.manualEnabled ||
      (nextCfg.autoEnabled && Boolean(nextDetectedExe));

    savePersistedGamingConfig(nextCfg);
    set({
      ...nextCfg,
      isActive: nextActive,
      detectedExe: nextDetectedExe,
      detectedGameName: nextDetectedName,
      ...(nextActive ? {} : { ramSavedMb: null, peakRamBeforeGamingMb: null }),
    });

    if (prev.isActive !== nextActive) {
      handleActiveChanged(prev.isActive, nextActive);
    } else {
      syncGamingModeDomClass(nextActive, nextCfg.freezeAnimations);
      syncLegacySettingsFlag(nextActive);
    }

    if (
      prev.detectedGameName !== nextDetectedName ||
      prev.shareGameActivity !== nextCfg.shareGameActivity
    ) {
      syncActivityToServer();
    }

    void pushConfigToRust();
  };

  return {
    ...initialCfg,
    isActive: initialActive,
    detectedGameName: null,
    detectedExe: null,
    ramMb: null,
    peakRamBeforeGamingMb: null,
    ramSavedMb: null,
    isWindowBackgrounded:
      typeof document !== "undefined" ? document.hidden : false,
    settingsOpen: false,
    voiceOverlayPreviewActive: false,

    setAutoEnabled: (enabled) => {
      updatePersistedFields({ autoEnabled: enabled });
    },

    setShareGameActivity: (enabled) => {
      updatePersistedFields({ shareGameActivity: enabled });
    },

    setManualEnabled: (enabled) => {
      updatePersistedFields({ manualEnabled: enabled });
    },

    toggleManualGamingMode: () => {
      const prev = get();
      updatePersistedFields({ manualEnabled: !prev.manualEnabled });
    },

    setFreezeAnimations: (enabled) => {
      updatePersistedFields({ freezeAnimations: enabled });
    },

    setFlushInactiveCache: (enabled) => {
      updatePersistedFields({ flushInactiveCache: enabled });
      if (enabled && get().isActive) {
        get().flushInactiveChannelCaches();
      }
    },

    setAutoDndWhileGaming: (enabled) => {
      updatePersistedFields({ autoDndWhileGaming: enabled });
      if (get().isActive) {
        if (enabled) {
          applyAutoDndTransition(true);
        } else {
          applyAutoDndTransition(false);
        }
      }
    },

    addCustomGame: (exe) => {
      const cleaned = exe.trim();
      if (!cleaned) return;
      const lower = cleaned.toLowerCase();
      const prev = get();
      const nextCustom = prev.customGames.some(
        (g) => g.toLowerCase() === lower,
      )
        ? prev.customGames
        : [...prev.customGames, cleaned];
      const nextIgnored = prev.ignoredExes.filter(
        (g) => g.toLowerCase() !== lower,
      );
      updatePersistedFields({
        customGames: nextCustom,
        ignoredExes: nextIgnored,
      });
    },

    removeCustomGame: (exe) => {
      const lower = exe.trim().toLowerCase();
      const prev = get();
      updatePersistedFields({
        customGames: prev.customGames.filter((g) => g.toLowerCase() !== lower),
      });
    },

    addIgnoredExe: (exe) => {
      const cleaned = exe.trim();
      if (!cleaned) return;
      const lower = cleaned.toLowerCase();
      const prev = get();
      const nextIgnored = prev.ignoredExes.some(
        (g) => g.toLowerCase() === lower,
      )
        ? prev.ignoredExes
        : [...prev.ignoredExes, cleaned];
      const nextCustom = prev.customGames.filter(
        (g) => g.toLowerCase() !== lower,
      );
      const shouldClearCurrent =
        prev.detectedExe !== null && prev.detectedExe.toLowerCase() === lower;
      if (shouldClearCurrent) {
        set({ detectedExe: null, detectedGameName: null });
      }
      updatePersistedFields({
        ignoredExes: nextIgnored,
        customGames: nextCustom,
      });
      if (shouldClearCurrent) {
        syncActivityToServer();
      }
    },

    removeIgnoredExe: (exe) => {
      const lower = exe.trim().toLowerCase();
      const prev = get();
      updatePersistedFields({
        ignoredExes: prev.ignoredExes.filter((g) => g.toLowerCase() !== lower),
      });
    },

    updateVoiceOverlayConfig: (patch) => {
      const prev = get();
      const nextVoiceOverlay = normalizeVoiceOverlayConfig({
        ...prev.voiceOverlay,
        ...patch,
      });
      updatePersistedFields({ voiceOverlay: nextVoiceOverlay });
    },

    startVoiceOverlayPreview: (durationMs = 5000) => {
      clearPreviewTimer();
      set({ voiceOverlayPreviewActive: true });
      if (typeof window !== "undefined") {
        const safeMs = Math.max(1000, durationMs);
        voiceOverlayPreviewTimer = window.setTimeout(() => {
          voiceOverlayPreviewTimer = null;
          set({ voiceOverlayPreviewActive: false });
        }, safeMs);
      }
    },

    stopVoiceOverlayPreview: () => {
      clearPreviewTimer();
      if (get().voiceOverlayPreviewActive) {
        set({ voiceOverlayPreviewActive: false });
      }
    },

    setSettingsOpen: (open) => {
      if (get().settingsOpen === open) return;
      set({ settingsOpen: open });
      void pushConfigToRust({ settingsOpen: open });
      if (open && isTauriRuntime()) {
        void get().refreshNativeStatus();
      }
    },

    syncActivityToServer,

    flushInactiveChannelCaches: () => {
      const flushedServerChannels = useChatStore
        .getState()
        .flushInactiveChannelCaches();
      const flushedDmChannels = useSocialStore
        .getState()
        .flushInactiveDmCaches();
      revokeQueuedTempBlobUrls();
      return flushedServerChannels + flushedDmChannels;
    },

    freeRamNow: async () => {
      const flushedChannels = get().flushInactiveChannelCaches();
      if (!isTauriRuntime()) {
        return {
          beforeMb: null,
          afterMb: null,
          flushedChannels,
        };
      }

      const trimResult = await triggerRamTrimNow();
      if (!trimResult) {
        const status = await getGamingModeStatus();
        const ram = status?.ram_mb ?? get().ramMb;
        if (ram !== null) {
          set({ ramMb: ram });
        }
        return {
          beforeMb: ram,
          afterMb: ram,
          flushedChannels,
        };
      }

      const savedDelta =
        trimResult.before_mb > trimResult.after_mb
          ? trimResult.before_mb - trimResult.after_mb
          : get().ramSavedMb;

      set({
        ramMb: trimResult.after_mb,
        ramSavedMb: savedDelta,
      });

      return {
        beforeMb: trimResult.before_mb,
        afterMb: trimResult.after_mb,
        flushedChannels,
      };
    },

    refreshNativeStatus: async () => {
      if (!isTauriRuntime()) return;
      const status = await getGamingModeStatus();
      if (status) {
        applyNativeStatus(status);
      }
    },

    initGamingModeRuntime: () => {
      let disposed = false;
      syncLegacySettingsFlag(get().isActive);
      syncGamingModeDomClass(get().isActive, get().freezeAnimations);

      if (get().isActive && get().flushInactiveCache) {
        get().flushInactiveChannelCaches();
      }

      let windowFocused =
        typeof document !== "undefined" ? document.hasFocus() : true;

      const recomputeWindowBackgrounded = () => {
        if (disposed || typeof document === "undefined") return;
        const nextBg =
          document.hidden || !windowFocused || isAppBackgroundPaused();
        const prevBg = get().isWindowBackgrounded;
        if (nextBg === prevBg) return;
        set({ isWindowBackgrounded: nextBg });
        if (!prevBg && nextBg && get().isActive && get().flushInactiveCache) {
          get().flushInactiveChannelCaches();
        }
      };

      const onWindowFocus = () => {
        windowFocused = true;
        recomputeWindowBackgrounded();
      };

      const onWindowBlur = () => {
        windowFocused = false;
        recomputeWindowBackgrounded();
      };

      const onVisibilityChange = () => {
        if (!document.hidden && document.hasFocus()) {
          windowFocused = true;
        }
        recomputeWindowBackgrounded();
      };

      if (typeof window !== "undefined" && typeof document !== "undefined") {
        window.addEventListener("focus", onWindowFocus);
        window.addEventListener("blur", onWindowBlur);
        document.addEventListener("visibilitychange", onVisibilityChange);
      }

      const unsubAppPower = subscribeAppPower(() => {
        recomputeWindowBackgrounded();
      });

      let lastMediaFlags = computeCurrentMediaFlags();

      const checkMediaStateSync = () => {
        if (disposed || !isTauriRuntime()) return;
        const nextMedia = computeCurrentMediaFlags();
        if (
          nextMedia.isScreenSharing === lastMediaFlags.isScreenSharing &&
          nextMedia.isCameraOn === lastMediaFlags.isCameraOn &&
          nextMedia.isInVoice === lastMediaFlags.isInVoice
        ) {
          return;
        }
        lastMediaFlags = nextMedia;
        void updateGamingModeConfig({
          is_screen_sharing: nextMedia.isScreenSharing,
          is_camera_on: nextMedia.isCameraOn,
          is_in_voice: nextMedia.isInVoice,
        });
      };

      const unsubVoice = useVoiceStore.subscribe(checkMediaStateSync);
      const unsubDmCall = useDmCallStore.subscribe(checkMediaStateSync);

      let unlistenModeChanged: (() => void) | null = null;
      let unlistenRamStats: (() => void) | null = null;
      let unlistenFocusChanged: (() => void) | null = null;

      if (isTauriRuntime()) {
        void pushConfigToRust({
          isScreenSharing: lastMediaFlags.isScreenSharing,
          isCameraOn: lastMediaFlags.isCameraOn,
          isInVoice: lastMediaFlags.isInVoice,
        });

        void listenTauri<NativeGamingModeStatus>(
          TAURI_EVENTS.GAMING_MODE_CHANGED,
          (payload) => {
            if (!disposed) {
              applyNativeStatus(payload);
            }
          },
        ).then((fn) => {
          if (disposed) fn();
          else unlistenModeChanged = fn;
        });

        void listenTauri<NativeRamStatsEvent>(
          TAURI_EVENTS.ZEPHORD_RAM_STATS,
          (payload) => {
            if (disposed) return;
            const prev = get();
            const ramMb = payload.ram_mb > 0 ? payload.ram_mb : prev.ramMb;
            const peakMb =
              payload.peak_ram_before_gaming_mb ?? prev.peakRamBeforeGamingMb;
            const ramSavedMb = prev.isActive
              ? computeRamSaved(ramMb, peakMb, prev.ramSavedMb)
              : null;
            set({
              ramMb,
              peakRamBeforeGamingMb: peakMb,
              ramSavedMb,
            });
          },
        ).then((fn) => {
          if (disposed) fn();
          else unlistenRamStats = fn;
        });

        try {
          const appWin = getCurrentWindow();
          void appWin
            .onFocusChanged(({ payload: focused }) => {
              if (disposed) return;
              windowFocused = focused;
              recomputeWindowBackgrounded();
            })
            .then((fn) => {
              if (disposed) fn();
              else unlistenFocusChanged = fn;
            })
            .catch(() => {});
        } catch {
          // Ignore window focus listener unavailability
        }
      }

      return () => {
        disposed = true;
        if (typeof window !== "undefined" && typeof document !== "undefined") {
          window.removeEventListener("focus", onWindowFocus);
          window.removeEventListener("blur", onWindowBlur);
          document.removeEventListener("visibilitychange", onVisibilityChange);
        }
        unsubAppPower();
        unsubVoice();
        unsubDmCall();
        unlistenModeChanged?.();
        unlistenRamStats?.();
        unlistenFocusChanged?.();
      };
    },
  };
});
