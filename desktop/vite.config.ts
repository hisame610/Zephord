import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  envDir: rootDir,
  envPrefix: "VITE_",
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: {
        main: resolve(rootDir, "index.html"),
        overlay: resolve(rootDir, "overlay.html"),
      },
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) {
            return undefined;
          }
          const normalized = id.replace(/\\/g, "/");
          if (
            normalized.includes("/livekit-client/") ||
            normalized.includes("/@livekit/") ||
            normalized.includes("/@bufbuild/") ||
            normalized.includes("/webrtc-adapter/") ||
            normalized.includes("/sdp/") ||
            normalized.includes("/sdp-transform/")
          ) {
            return "livekit";
          }
          if (normalized.includes("/lucide-react/")) {
            return "lucide";
          }
          if (
            normalized.includes("/react-markdown/") ||
            normalized.includes("/remark-") ||
            normalized.includes("/rehype-") ||
            normalized.includes("/micromark") ||
            normalized.includes("/mdast-") ||
            normalized.includes("/unist-") ||
            normalized.includes("/hast-") ||
            normalized.includes("/unified/") ||
            normalized.includes("/vfile") ||
            normalized.includes("/trough/") ||
            normalized.includes("/bail/") ||
            normalized.includes("/markdown-table/") ||
            normalized.includes("/property-information/")
          ) {
            return "markdown";
          }
          if (
            normalized.includes("/react-dom/") ||
            normalized.includes("/react/") ||
            normalized.includes("/scheduler/")
          ) {
            return "react-vendor";
          }
          if (normalized.includes("/@tauri-apps/")) {
            return "tauri-api";
          }
          if (
            normalized.includes("/@sapphi-red/") ||
            normalized.includes("/zustand/") ||
            normalized.includes("/qrcode.react/")
          ) {
            return "tauri-vendor";
          }
          return undefined;
        },
      },
    },
  },
});
