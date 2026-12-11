import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { VoiceParticipantState } from "../types/api";

export const TAURI_EVENTS = {
  TRAY_TOGGLE_MUTE: "tray-toggle-mute",
  TRAY_TOGGLE_DEAFEN: "tray-toggle-deafen",
  WINDOW_HIDDEN_TO_TRAY: "window-hidden-to-tray",
  GLOBAL_PTT_STATE: "global-ptt-state",
  GLOBAL_TOGGLE_MUTE: "global-toggle-mute",
  GLOBAL_TOGGLE_DEAFEN: "global-toggle-deafen",
  OVERLAY_SYNC_STATE: "overlay-sync-state",
  OVERLAY_READY: "overlay-ready",
  OVERLAY_REQUEST_STATE: "overlay-request-state",
  OVERLAY_ACTION: "overlay-action",
  VOICE_OVERLAY_CLOSED: "voice-overlay-closed",
} as const;

export type OverlayActionType = "toggle_mute" | "toggle_deafen" | "disconnect";

export interface OverlaySyncPayload {
  connectionState: "disconnected" | "connecting" | "connected";
  channelName: string | null;
  isMuted: boolean;
  isDeafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  voicePingMs: number | null;
  participants: VoiceParticipantState[];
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

export async function emitTauri<T = unknown>(
  eventName: string,
  payload?: T,
): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await emit(eventName, payload);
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

export async function toggleVoiceOverlay(open: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("toggle_voice_overlay", { open });
}

export async function closeVoiceOverlay(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("close_voice_overlay");
}

export async function isVoiceOverlayOpen(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("is_voice_overlay_open");
}
