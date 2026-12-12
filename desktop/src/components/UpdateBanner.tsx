import { Download, Loader2, Sparkles, X } from "lucide-react";
import { isTauriRuntime } from "../lib/tauriBridge";
import { useUpdaterStore } from "../stores/updaterStore";

export function UpdateBanner() {
  const status = useUpdaterStore((s) => s.status);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const releaseNotes = useUpdaterStore((s) => s.releaseNotes);
  const downloadProgress = useUpdaterStore((s) => s.downloadProgress);
  const dismissedBanner = useUpdaterStore((s) => s.dismissedBanner);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);
  const dismissBanner = useUpdaterStore((s) => s.dismissBanner);

  if (!isTauriRuntime()) return null;

  const isVisibleStatus =
    status === "available" ||
    status === "downloading" ||
    status === "installing";
  if (!isVisibleStatus) return null;
  if (dismissedBanner && status === "available") return null;

  const isBusy = status === "downloading" || status === "installing";
  const pct = downloadProgress ?? 0;

  return (
    <div className="fixed top-3 left-1/2 z-50 w-[min(92vw,540px)] -translate-x-1/2 rounded-xl border border-[#5865f2]/60 bg-[#232428] px-4 py-3 text-xs text-[#dbdee1] shadow-2xl">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 font-bold text-white">
            <Sparkles className="h-4 w-4 shrink-0 text-[#5865f2]" />
            <span>
              {status === "installing"
                ? `Đang cài đặt Zephord v${availableVersion}...`
                : `Đã có bản Zephord v${availableVersion}`}
            </span>
          </div>

          {releaseNotes && releaseNotes.trim() && status === "available" && (
            <p className="mt-1 max-h-16 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[#b5bac1]">
              {releaseNotes.trim()}
            </p>
          )}

          {isBusy && (
            <div className="mt-2 space-y-1">
              <div className="flex items-center justify-between text-[11px] text-[#b5bac1]">
                <span>
                  {status === "installing"
                    ? "Đang cài đặt & khởi động lại..."
                    : "Đang tải bản cập nhật..."}
                </span>
                <span className="font-mono font-semibold text-white">
                  {downloadProgress !== null ? `${pct}%` : "..."}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1e1f22]">
                <div
                  className="h-full bg-[#5865f2] transition-all duration-150"
                  style={{
                    width: `${downloadProgress !== null ? pct : 35}%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void installUpdate()}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#5865f2] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#4752c4] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>
              {status === "downloading"
                ? `${pct}%`
                : status === "installing"
                  ? "Đang cài..."
                  : "Cập nhật ngay"}
            </span>
          </button>

          {status === "available" && (
            <button
              type="button"
              title="Ẩn thông báo"
              onClick={dismissBanner}
              className="rounded p-1 text-[#949ba4] hover:bg-[#35373c] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
