import { getVersion } from "@tauri-apps/api/app";
import { Channel, invoke } from "@tauri-apps/api/core";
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
  NATIVE_SCREEN_AUDIO_WARNING: "native-screen-audio-warning",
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
  share_activity?: boolean;
  manual_override?: boolean;
  custom_games?: string[];
  ignored_exes?: string[];
  is_screen_sharing?: boolean;
  is_camera_on?: boolean;
  is_in_voice?: boolean;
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

export function isTauriWindows(): boolean {
  return (
    isTauriRuntime() &&
    typeof navigator !== "undefined" &&
    /windows/i.test(navigator.userAgent)
  );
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

export type ProcessLoopbackMode = "exclude_self" | "include_pid";

export interface ProcessLoopbackPcmFormat {
  sample_rate: number;
  channels: number;
  sample_format: string;
  bits_per_sample: number;
  frame_duration_ms: number;
  samples_per_channel: number;
  samples_per_packet: number;
  bytes_per_packet: number;
}

export interface ProcessLoopbackSupportInfo {
  supported: boolean;
  windows_build: number;
  min_windows_build: number;
  has_render_device: boolean;
  reason: string | null;
  format: ProcessLoopbackPcmFormat;
}

export interface ProcessLoopbackStartInfo {
  session_id: number;
  mode: ProcessLoopbackMode;
  target_pid: number;
  windows_build: number;
  format: ProcessLoopbackPcmFormat;
}

const DEFAULT_PROCESS_LOOPBACK_FORMAT: ProcessLoopbackPcmFormat = {
  sample_rate: 48_000,
  channels: 2,
  sample_format: "s16le",
  bits_per_sample: 16,
  frame_duration_ms: 20,
  samples_per_channel: 960,
  samples_per_packet: 1_920,
  bytes_per_packet: 3_840,
};

function extractInvokeErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim()
  ) {
    return (err as { message: string }).message.trim();
  }
  return fallback;
}

export async function checkProcessLoopbackSupport(): Promise<ProcessLoopbackSupportInfo> {
  if (!isTauriRuntime()) {
    return {
      supported: false,
      windows_build: 0,
      min_windows_build: 19_041,
      has_render_device: false,
      reason:
        "Tính năng tách tiếng phòng thoại Zephord chỉ khả dụng trên ứng dụng Desktop Windows.",
      format: DEFAULT_PROCESS_LOOPBACK_FORMAT,
    };
  }
  try {
    return await invoke<ProcessLoopbackSupportInfo>(
      "check_process_loopback_support",
    );
  } catch (err) {
    return {
      supported: false,
      windows_build: 0,
      min_windows_build: 19_041,
      has_render_device: false,
      reason: extractInvokeErrorMessage(
        err,
        "Không thể kiểm tra khả năng tách âm thanh hệ thống.",
      ),
      format: DEFAULT_PROCESS_LOOPBACK_FORMAT,
    };
  }
}

export type ProcessLoopbackPcmPayload = ArrayBuffer | Uint8Array | number[];

export async function startProcessLoopbackCapture(
  onPcm: Channel<ProcessLoopbackPcmPayload>,
  opts?: { mode?: ProcessLoopbackMode; targetPid?: number | null },
): Promise<ProcessLoopbackStartInfo> {
  if (!isTauriRuntime()) {
    throw new Error(
      "Tính năng thu âm tách tiếng chỉ khả dụng trên ứng dụng Zephord Desktop Windows.",
    );
  }
  try {
    return await invoke<ProcessLoopbackStartInfo>(
      "start_process_loopback_capture",
      {
        onPcm,
        mode: opts?.mode ?? "exclude_self",
        targetPid: opts?.targetPid ?? null,
      },
    );
  } catch (err) {
    throw new Error(
      extractInvokeErrorMessage(
        err,
        "Không thể khởi động bộ thu âm tách tiếng Zephord.",
      ),
    );
  }
}

export async function stopProcessLoopbackCapture(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("stop_process_loopback_capture");
  } catch {
    // Ignore cleanup failures
  }
}

export type OverlayCorner =
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export interface VoiceOverlayConfigPayload {
  enabled: boolean;
  only_when_gaming: boolean;
  only_speaking: boolean;
  corner: OverlayCorner;
  compact: boolean;
  max_visible: number;
}

export interface OverlayParticipantPayload {
  id: string;
  display_name: string;
  avatar_url: string | null;
  is_speaking: boolean;
  is_muted: boolean;
  is_deafened: boolean;
  is_self: boolean;
}

export interface VoiceOverlaySnapshotPayload {
  in_call: boolean;
  is_preview: boolean;
  gaming_active: boolean;
  channel_name: string | null;
  participants: OverlayParticipantPayload[];
}

export async function syncVoiceOverlay(
  config: VoiceOverlayConfigPayload,
  snapshot: VoiceOverlaySnapshotPayload,
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("sync_voice_overlay", { config, snapshot });
  } catch (err) {
    console.warn("[voice_overlay]", err);
  }
}

export async function closeVoiceOverlay(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("close_voice_overlay");
  } catch {
    // Ignore overlay close failures
  }
}
