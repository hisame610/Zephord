import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { DesktopContextMenu } from "./components/DesktopContextMenu";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <DesktopContextMenu />
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
