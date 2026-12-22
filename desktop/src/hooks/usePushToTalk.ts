import { useEffect } from "react";
import {
  getWindowsPrefs,
  isTauriRuntime,
  listenTauri,
  TAURI_EVENTS,
  updateGlobalShortcuts,
} from "../lib/tauriBridge";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useVoiceStore } from "../stores/voiceStore";

function isTypingElement(target: EventTarget | null): boolean {
  const el =
    target instanceof HTMLElement
      ? target
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return el.isContentEditable;
}

export function formatKeyCode(code: string): string {
  if (!code) return "Chưa gán";
  return code
    .split("+")
    .map((part) => {
      if (part === "Space") return "Space";
      if (part.startsWith("Key")) return part.slice(3);
      if (part.startsWith("Digit")) return part.slice(5);
      return part;
    })
    .join("+");
}

function isPureModifierCode(code: string): boolean {
  return (
    code === "ControlLeft" ||
    code === "ControlRight" ||
    code === "ShiftLeft" ||
    code === "ShiftRight" ||
    code === "AltLeft" ||
    code === "AltRight" ||
    code === "MetaLeft" ||
    code === "MetaRight"
  );
}

export function keyboardEventToShortcut(event: KeyboardEvent): string | null {
  if (isPureModifierCode(event.code)) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.shiftKey) parts.push("Shift");
  if (event.altKey) parts.push("Alt");
  if (event.metaKey) parts.push("Super");
  parts.push(event.code);
  return parts.join("+");
}

function matchesShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const trimmed = shortcut.trim();
  if (!trimmed) return false;

  const tokens = trimmed.split("+").map((t) => t.trim());
  let wantCtrl = false;
  let wantShift = false;
  let wantAlt = false;
  let wantMeta = false;
  let targetKey = "";

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "ctrl" || lower === "control") wantCtrl = true;
    else if (lower === "shift") wantShift = true;
    else if (lower === "alt") wantAlt = true;
    else if (lower === "super" || lower === "meta") wantMeta = true;
    else targetKey = token;
  }

  if (
    event.ctrlKey !== wantCtrl ||
    event.shiftKey !== wantShift ||
    event.altKey !== wantAlt ||
    event.metaKey !== wantMeta
  ) {
    return false;
  }

  if (!targetKey) return false;
  if (event.code.toLowerCase() === targetKey.toLowerCase()) return true;
  if (
    targetKey.length === 1 &&
    event.code.toLowerCase() === `key${targetKey.toLowerCase()}`
  ) {
    return true;
  }
  return event.key.toLowerCase() === targetKey.toLowerCase();
}

export function usePushToTalk(): void {
  const connectionState = useVoiceStore((s) => s.connectionState);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const setPttActive = useVoiceStore((s) => s.setPttActive);
  const toggleMute = useVoiceStore((s) => s.toggleMute);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);

  const inputMode = useSettingsStore((s) => s.inputMode);
  const pttKey = useSettingsStore((s) => s.pttKey);
  const muteKey = useSettingsStore((s) => s.muteKey);
  const deafenKey = useSettingsStore((s) => s.deafenKey);

  // Hydrate minimizeToTray in settingsStore from windows_prefs.json (single source of truth)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void getWindowsPrefs()
      .then((prefs) => {
        if (prefs) {
          useSettingsStore.setState({ minimizeToTray: prefs.close_to_tray });
        }
      })
      .catch(() => {});
  }, []);

  // Sync global hotkeys to Tauri backend
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void updateGlobalShortcuts({
      pttKey: inputMode === "push_to_talk" ? pttKey : null,
      muteKey: muteKey || null,
      deafenKey: deafenKey || null,
    }).catch((err) => {
      console.warn("Failed to sync global shortcuts:", err);
    });
  }, [inputMode, pttKey, muteKey, deafenKey]);

  // Listen to Tauri native Tray + Global Shortcut events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      const fns = await Promise.all([
        listenTauri<boolean>(TAURI_EVENTS.GLOBAL_PTT_STATE, (pressed) => {
          void useVoiceStore.getState().setPttActive(Boolean(pressed));
        }),
        listenTauri(TAURI_EVENTS.GLOBAL_TOGGLE_MUTE, () => {
          void useVoiceStore.getState().toggleMute();
        }),
        listenTauri(TAURI_EVENTS.GLOBAL_TOGGLE_DEAFEN, () => {
          void useVoiceStore.getState().toggleDeafen();
        }),
        listenTauri(TAURI_EVENTS.TRAY_TOGGLE_MUTE, () => {
          void useVoiceStore.getState().toggleMute();
        }),
        listenTauri(TAURI_EVENTS.TRAY_TOGGLE_DEAFEN, () => {
          void useVoiceStore.getState().toggleDeafen();
        }),
        listenTauri(TAURI_EVENTS.WINDOW_HIDDEN_TO_TRAY, () => {
          document.body.classList.add("gaming-mode");
          useChatStore.getState().pruneInactiveChannelCaches();
        }),
      ]);

      if (!active) {
        for (const fn of fns) fn();
        return;
      }
      unlisteners.push(...fns);
    };

    void setup();
    return () => {
      active = false;
      for (const fn of unlisteners) fn();
    };
  }, []);

  // Web browser fallback hotkeys when not running inside Tauri Desktop
  useEffect(() => {
    if (isTauriRuntime()) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingElement(event.target)) return;

      if (!event.repeat && muteKey && matchesShortcut(event, muteKey)) {
        event.preventDefault();
        void toggleMute();
        return;
      }
      if (!event.repeat && deafenKey && matchesShortcut(event, deafenKey)) {
        event.preventDefault();
        void toggleDeafen();
        return;
      }

      if (
        connectionState !== "connected" ||
        inputMode !== "push_to_talk" ||
        isDeafened
      ) {
        return;
      }

      if (matchesShortcut(event, pttKey)) {
        if (event.code === "Space") {
          event.preventDefault();
        }
        if (!event.repeat) {
          void setPttActive(true);
        }
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (inputMode !== "push_to_talk" || connectionState !== "connected") {
        return;
      }
      if (matchesShortcut(event, pttKey)) {
        void setPttActive(false);
      }
    };

    const onBlur = () => {
      if (inputMode === "push_to_talk") {
        void setPttActive(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      if (inputMode === "push_to_talk") {
        void setPttActive(false);
      }
    };
  }, [
    connectionState,
    inputMode,
    pttKey,
    muteKey,
    deafenKey,
    isDeafened,
    setPttActive,
    toggleMute,
    toggleDeafen,
  ]);
}
