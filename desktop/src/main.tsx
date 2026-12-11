import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { VoiceOverlayWindow } from "./components/VoiceOverlayWindow";
import "./index.css";

function detectVoiceOverlayWindow(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as unknown as {
    __ZEPHORD_OVERLAY__?: boolean;
    __TAURI_INTERNALS__?: {
      metadata?: { currentWindow?: { label?: string } };
    };
  };
  if (win.__ZEPHORD_OVERLAY__ === true) return true;
  if (
    win.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === "voice-overlay"
  ) {
    return true;
  }
  return (
    window.location.hash.includes("overlay=voice") ||
    window.location.search.includes("overlay=voice")
  );
}

const isVoiceOverlay = detectVoiceOverlayWindow();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {isVoiceOverlay ? <VoiceOverlayWindow /> : <App />}
    </ErrorBoundary>
  </StrictMode>,
);
