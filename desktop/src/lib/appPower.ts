import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime, listenTauri, TAURI_EVENTS } from "./tauriBridge";

type PowerListener = (paused: boolean) => void;

const listeners = new Set<PowerListener>();

let docHidden = typeof document !== "undefined" ? document.hidden : false;
let hiddenToTray = false;
let windowMinimized = false;
let backgroundPaused = docHidden;

function applyBodyPowerClass(paused: boolean): void {
  if (typeof document === "undefined") return;
  document.body?.classList.toggle("app-background-paused", paused);
  document.documentElement?.classList.toggle("app-background-paused", paused);
}

function recomputeBackgroundPaused(): void {
  const next = docHidden || hiddenToTray || windowMinimized;
  if (next === backgroundPaused) return;
  backgroundPaused = next;
  applyBodyPowerClass(next);
  for (const listener of listeners) {
    try {
      listener(next);
    } catch (err) {
      console.warn("[appPower] Listener error:", err);
    }
  }
}

export function isAppBackgroundPaused(): boolean {
  return backgroundPaused;
}

export function subscribeAppPower(listener: PowerListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function initAppPowerMonitor(): () => void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  docHidden = document.hidden;
  recomputeBackgroundPaused();
  applyBodyPowerClass(backgroundPaused);

  let disposed = false;
  let unlistenTrayHidden: (() => void) | null = null;
  let unlistenFocusChanged: (() => void) | null = null;

  const checkTauriMinimized = async () => {
    if (!isTauriRuntime() || disposed) return;
    try {
      const appWindow = getCurrentWindow();
      const minimized = await appWindow.isMinimized();
      if (disposed) return;
      windowMinimized = minimized;
      if (!minimized && !docHidden) {
        hiddenToTray = false;
      }
      recomputeBackgroundPaused();
    } catch {
      // Ignore if window API is unavailable
    }
  };

  const handleVisibilityChange = () => {
    docHidden = document.hidden;
    if (!docHidden) {
      hiddenToTray = false;
      windowMinimized = false;
    }
    recomputeBackgroundPaused();
  };

  let blurTimer: number | null = null;

  const handleWindowFocus = () => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
    docHidden = document.hidden;
    hiddenToTray = false;
    windowMinimized = false;
    recomputeBackgroundPaused();
  };

  const handleWindowBlur = () => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
    }
    blurTimer = window.setTimeout(() => {
      blurTimer = null;
      void checkTauriMinimized();
    }, 120);
  };

  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("focus", handleWindowFocus);
  window.addEventListener("blur", handleWindowBlur);

  if (isTauriRuntime()) {
    void listenTauri(TAURI_EVENTS.WINDOW_HIDDEN_TO_TRAY, () => {
      if (disposed) return;
      hiddenToTray = true;
      recomputeBackgroundPaused();
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenTrayHidden = fn;
      }
    });

    try {
      const appWindow = getCurrentWindow();
      void appWindow
        .onFocusChanged(({ payload: focused }) => {
          if (disposed) return;
          if (focused) {
            docHidden = document.hidden;
            hiddenToTray = false;
            windowMinimized = false;
            recomputeBackgroundPaused();
          } else {
            void checkTauriMinimized();
          }
        })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenFocusChanged = fn;
          }
        })
        .catch(() => {});
    } catch {
      // Ignore Tauri window focus listener unavailability
    }
  }

  return () => {
    disposed = true;
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("focus", handleWindowFocus);
    window.removeEventListener("blur", handleWindowBlur);
    unlistenTrayHidden?.();
    unlistenFocusChanged?.();
  };
}
