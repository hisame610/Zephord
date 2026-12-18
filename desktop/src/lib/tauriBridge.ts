import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  CaptureSourcesResponse,
  NativeShareConfig,
} from "../types/api";

export const TAURI_EVENTS = {
  TRAY_TOGGLE_MUTE: "tray-toggle-mute",
  TRAY_TOGGLE_DEAFEN: "tray-toggle-deafen",
  TRAY_SET_STATUS: "tray-set-status",
  WINDOW_HIDDEN_TO_TRAY: "window-hidden-to-tray",
  GLOBAL_PTT_STATE: "global-ptt-state",
  GLOBAL_TOGGLE_MUTE: "global-toggle-mute",
  GLOBAL_TOGGLE_DEAFEN: "global-toggle-deafen",
  NATIVE_SCREEN_STOPPED: "native-screen-stopped",
  NATIVE_SCREEN_STATS: "native-screen-stats",
  GAMING_MODE_CHANGED: "gaming-mode-changed",
  ZEPHORD_RAM_STATS: "zephord-ram-stats",
} as const;

export interface NativeGamingModeStatus {
  active: boolean;
  detected_game_name: string | null;
  detected_exe: string | null;
  auto_enabled: boolean;
  manual_override: boolean;
  ram_mb: number;
  peak_ram_before_gaming_mb: number | null;
}

export interface NativeGamingModeConfigPayload {
  auto_enabled?: boolean;
  manual_override?: boolean;
  custom_games?: string[];
  ignored_exes?: string[];
  is_screen_sharing?: boolean;
  settings_open?: boolean;
}

export interface NativeRunningUserApp {
  exe: string;
  title: string;
  pid: number;
}

export interface NativeRamTrimResult {
  before_mb: number;
  after_mb: number;
}

export interface NativeRamStatsEvent {
  ram_mb: number;
  peak_ram_before_gaming_mb: number | null;
  active: boolean;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function invokeTauri<T = void>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<T>(command, args);
}

export async function listenTauri<T = void>(
  eventName: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<T>(eventName, (event) => {
    handler(event.payload);
  });
}

export async function setMinimizeToTray(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_minimize_to_tray", { enabled });
}

export async function updateGlobalShortcuts(payload: {
  pttKey?: string | null;
  muteKey?: string | null;
  deafenKey?: string | null;
}): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("update_global_shortcuts", {
    pttKey: payload.pttKey ?? null,
    muteKey: payload.muteKey ?? null,
    deafenKey: payload.deafenKey ?? null,
  });
}

export async function getDesktopAppVersion(
  fallbackVersion: string,
): Promise<string> {
  if (!isTauriRuntime()) return fallbackVersion;
  try {
    return await getVersion();
  } catch {
    return fallbackVersion;
  }
}

export async function hideScreenShareBar(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>("hide_screen_share_bar");
  } catch {
    return false;
  }
}

export async function listCaptureSources(): Promise<CaptureSourcesResponse> {
  if (!isTauriRuntime()) {
    return { screens: [], windows: [] };
  }
  return invoke<CaptureSourcesResponse>("list_capture_sources");
}

export async function listCaptureSourcesFast(): Promise<CaptureSourcesResponse> {
  if (!isTauriRuntime()) {
    return { screens: [], windows: [] };
  }
  return invoke<CaptureSourcesResponse>("list_capture_sources_fast");
}

export async function captureSourceThumbnails(
  sourceIds?: string[],
): Promise<Record<string, string>> {
  if (!isTauriRuntime()) {
    return {};
  }
  return invoke<Record<string, string>>("capture_source_thumbnails", {
    sourceIds: sourceIds ?? null,
  });
}

export async function startNativeScreenShare(
  config: NativeShareConfig,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(
      "Tính năng quay màn hình Native chỉ khả dụng trên ứng dụng Desktop.",
    );
  }
  await invoke("start_native_screen_share", { config });
}

export async function stopNativeScreenShare(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("stop_native_screen_share");
  } catch {
    // Ignore cleanup failures
  }
}

export async function getGamingModeStatus(): Promise<NativeGamingModeStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<NativeGamingModeStatus>("get_gaming_mode_status");
  } catch {
    return null;
  }
}

export async function updateGamingModeConfig(
  config: NativeGamingModeConfigPayload,
): Promise<NativeGamingModeStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<NativeGamingModeStatus>("update_gaming_mode_config", {
      config,
    });
  } catch {
    return null;
  }
}

export async function listRunningUserApps(): Promise<NativeRunningUserApp[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<NativeRunningUserApp[]>("list_running_user_apps");
  } catch {
    return [];
  }
}

export async function triggerRamTrimNow(): Promise<NativeRamTrimResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<NativeRamTrimResult>("trigger_ram_trim_now");
  } catch {
    return null;
  }
}

export interface TrayStateUpdatePayload {
  unread_count: number;
  is_in_voice: boolean;
  is_muted: boolean;
  is_deafened: boolean;
  user_status: string;
  voice_label: string | null;
}

export async function updateTrayState(
  payload: TrayStateUpdatePayload,
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("update_tray_state", { payload });
  } catch {
    // Ignore when tray handle is not initialized yet
  }
}

export interface WindowsPrefsResponse {
  close_to_tray: boolean;
  start_minimized: boolean;
  autostart: boolean;
}

export interface WindowsPrefsUpdatePayload {
  close_to_tray?: boolean;
  start_minimized?: boolean;
  autostart?: boolean;
}

export async function getWindowsPrefs(): Promise<WindowsPrefsResponse | null> {
  if (!isTauriRuntime()) return null;
  return invoke<WindowsPrefsResponse>("get_windows_prefs");
}

export async function updateWindowsPrefs(
  prefs: WindowsPrefsUpdatePayload,
): Promise<WindowsPrefsResponse | null> {
  if (!isTauriRuntime()) return null;
  return invoke<WindowsPrefsResponse>("update_windows_prefs", { prefs });
}
