import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { VoiceOverlayWindow } from "./components/VoiceOverlayWindow";
import "./index.css";

const isVoiceOverlay =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("overlay") === "voice";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {isVoiceOverlay ? <VoiceOverlayWindow /> : <App />}
    </ErrorBoundary>
  </StrictMode>,
);
