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
  WINDOW_HIDDEN_TO_TRAY: "window-hidden-to-tray",
  GLOBAL_PTT_STATE: "global-ptt-state",
  GLOBAL_TOGGLE_MUTE: "global-toggle-mute",
  GLOBAL_TOGGLE_DEAFEN: "global-toggle-deafen",
  NATIVE_SCREEN_STOPPED: "native-screen-stopped",
  NATIVE_SCREEN_STATS: "native-screen-stats",
} as const;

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
