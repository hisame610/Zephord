import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { VoiceOverlayWindow } from "./components/VoiceOverlayWindow";
import "./index.css";

const isVoiceOverlay =
  typeof window !== "undefined" &&
  (window.location.hash.includes("overlay=voice") ||
    window.location.search.includes("overlay=voice"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {isVoiceOverlay ? <VoiceOverlayWindow /> : <App />}
    </ErrorBoundary>
  </StrictMode>,
);
