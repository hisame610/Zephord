import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import pkg from "../../package.json";
import { formatVietnameseError } from "../lib/errorMessages";
import { getDesktopAppVersion, isTauriRuntime } from "../lib/tauriBridge";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "up_to_date"
  | "downloading"
  | "installing"
  | "error";

interface UpdaterState {
  currentVersion: string;
  status: UpdaterStatus;
  availableVersion: string | null;
  releaseNotes: string | null;
  downloadProgress: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  errorMessage: string | null;
  dismissedBanner: boolean;

  initVersion: () => Promise<void>;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  installUpdate: () => Promise<void>;
  dismissBanner: () => void;
}

let pendingUpdate: Update | null = null;

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  currentVersion: pkg.version,
  status: "idle",
  availableVersion: null,
  releaseNotes: null,
  downloadProgress: null,
  downloadedBytes: 0,
  totalBytes: null,
  errorMessage: null,
  dismissedBanner: false,

  initVersion: async () => {
    const version = await getDesktopAppVersion(pkg.version);
    set({ currentVersion: version });
  },

  checkForUpdates: async (options) => {
    const silent = Boolean(options?.silent);
    if (!isTauriRuntime()) return;

    const currentStatus = get().status;
    if (
      currentStatus === "checking" ||
      currentStatus === "downloading" ||
      currentStatus === "installing"
    ) {
      return;
    }

    if (!silent) {
      set({ status: "checking", errorMessage: null });
    }

    try {
      const update = await check();
      if (update) {
        pendingUpdate = update;
        set({
          status: "available",
          availableVersion: update.version,
          releaseNotes: update.body ?? null,
          dismissedBanner: false,
          errorMessage: null,
        });
      } else {
        pendingUpdate = null;
        set({
          status: silent ? "idle" : "up_to_date",
          availableVersion: null,
          releaseNotes: null,
          errorMessage: null,
        });
      }
    } catch (err) {
      if (silent) {
        console.debug("[Updater] Silent check skipped:", err);
        if (get().status === "checking") {
          set({ status: "idle" });
        }
        return;
      }
      set({
        status: "error",
        errorMessage: formatVietnameseError(
          err,
          "Không thể kiểm tra cập nhật lúc này.",
        ),
      });
    }
  },

  installUpdate: async () => {
    if (!isTauriRuntime() || !pendingUpdate) return;

    const currentStatus = get().status;
    if (currentStatus === "downloading" || currentStatus === "installing") {
      return;
    }

    set({
      status: "downloading",
      downloadProgress: 0,
      downloadedBytes: 0,
      totalBytes: null,
      errorMessage: null,
      dismissedBanner: false,
    });

    let downloaded = 0;
    let total: number | null = null;

    try {
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          downloaded = 0;
          set({
            totalBytes: total,
            downloadedBytes: 0,
            downloadProgress: 0,
          });
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          const pct =
            total && total > 0
              ? Math.min(100, Math.round((downloaded / total) * 100))
              : null;
          set({
            downloadedBytes: downloaded,
            downloadProgress: pct,
          });
        } else if (event.event === "Finished") {
          set({
            status: "installing",
            downloadProgress: 100,
          });
        }
      });

      set({ status: "installing", downloadProgress: 100 });
      await relaunch();
    } catch (err) {
      set({
        status: "error",
        errorMessage: formatVietnameseError(
          err,
          "Tải hoặc cài đặt bản cập nhật thất bại.",
        ),
      });
    }
  },

  dismissBanner: () => set({ dismissedBanner: true }),
}));
