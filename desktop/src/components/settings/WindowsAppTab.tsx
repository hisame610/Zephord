import { useCallback, useEffect, useState } from "react";
import { Download, Loader2, Monitor, ShieldCheck } from "lucide-react";
import { formatVietnameseError } from "../../lib/errorMessages";
import {
  getWindowsPrefs,
  isTauriRuntime,
  updateWindowsPrefs,
  type WindowsPrefsResponse,
  type WindowsPrefsUpdatePayload,
} from "../../lib/tauriBridge";
import { useSettingsStore } from "../../stores/settingsStore";
import { useUpdaterStore } from "../../stores/updaterStore";

interface ZephordToggleProps {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
}

function ZephordToggle({
  checked,
  disabled = false,
  onChange,
  ariaLabel,
}: ZephordToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
        disabled
          ? "cursor-not-allowed opacity-45"
          : "cursor-pointer"
      } ${
        checked
          ? "bg-gradient-to-r from-[#a855f7] to-[#ec4899]"
          : "bg-[#4e5058]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

const DEFAULT_PREFS: WindowsPrefsResponse = {
  autostart: false,
  start_minimized: true,
  close_to_tray: true,
};

export function WindowsAppTab() {
  const [prefs, setPrefs] = useState<WindowsPrefsResponse>(DEFAULT_PREFS);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<
    keyof WindowsPrefsUpdatePayload | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  const currentVersion = useUpdaterStore((s) => s.currentVersion);
  const updaterStatus = useUpdaterStore((s) => s.status);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const downloadProgress = useUpdaterStore((s) => s.downloadProgress);
  const updaterError = useUpdaterStore((s) => s.errorMessage);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);

  useEffect(() => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void getWindowsPrefs()
      .then((res) => {
        if (cancelled) return;
        if (res) {
          setPrefs(res);
          useSettingsStore.setState({ minimizeToTray: res.close_to_tray });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          formatVietnameseError(
            err,
            "Không thể tải cấu hình ứng dụng Windows.",
          ),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggle = useCallback(
    async (key: keyof WindowsPrefsUpdatePayload, nextValue: boolean) => {
      if (!isTauriRuntime() || savingKey !== null) return;

      const prevPrefs = prefs;
      const optimistic: WindowsPrefsResponse = {
        ...prevPrefs,
        [key]: nextValue,
      };
      setPrefs(optimistic);
      setSavingKey(key);
      setError(null);

      try {
        const updated = await updateWindowsPrefs({ [key]: nextValue });
        if (updated) {
          setPrefs(updated);
          useSettingsStore.setState({ minimizeToTray: updated.close_to_tray });
        }
      } catch (err) {
        setPrefs(prevPrefs);
        setError(
          formatVietnameseError(
            err,
            "Không thể lưu thay đổi cấu hình Windows.",
          ),
        );
      } finally {
        setSavingKey(null);
      }
    },
    [prefs, savingKey],
  );

  if (!isTauriRuntime()) {
    return null;
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Monitor className="h-4 w-4 text-[#e879f9]" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
              Ứng dụng Windows
            </h3>
          </div>
          {(loading || savingKey !== null) && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-[#c4b5fd]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e879f9]" />
              <span>{loading ? "Đang tải..." : "Đang lưu..."}</span>
            </span>
          )}
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="divide-y divide-[#1e1f22] rounded-xl border border-[#1e1f22] bg-[#2b2d31]">
          {/* 1. Khởi động cùng Windows */}
          <div className="flex items-center justify-between gap-4 p-4">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">
                Khởi động cùng Windows
              </div>
              <div className="mt-0.5 text-[11px] text-[#949ba4]">
                Tự động mở Zephord khi bạn bật máy tính.
              </div>
            </div>
            <ZephordToggle
              checked={prefs.autostart}
              disabled={loading || savingKey !== null}
              onChange={(val) => void handleToggle("autostart", val)}
              ariaLabel="Khởi động cùng Windows"
            />
          </div>

          {/* 2. Khởi động ẩn xuống khay hệ thống */}
          <div
            className={`flex items-center justify-between gap-4 p-4 transition-opacity ${
              !prefs.autostart ? "opacity-60" : ""
            }`}
          >
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">
                Khởi động ẩn xuống khay hệ thống
              </div>
              <div className="mt-0.5 text-[11px] text-[#949ba4]">
                Chạy ngầm gọn gàng ở góc đồng hồ khi khởi động máy mà không bật
                cửa sổ.
              </div>
            </div>
            <ZephordToggle
              checked={prefs.start_minimized}
              disabled={loading || !prefs.autostart || savingKey !== null}
              onChange={(val) => void handleToggle("start_minimized", val)}
              ariaLabel="Khởi động ẩn xuống khay hệ thống"
            />
          </div>

          {/* 3. Thu gọn xuống khay hệ thống khi bấm nút đóng (X) */}
          <div className="flex items-center justify-between gap-4 p-4">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">
                Thu gọn xuống khay hệ thống khi bấm nút đóng (X)
              </div>
              <div className="mt-0.5 text-[11px] text-[#949ba4]">
                Giữ Zephord chạy ngầm nhẹ RAM để luôn nhận tin nhắn và cuộc gọi.
                Tắt tùy chọn này để thoát hẳn ứng dụng khi bấm X.
              </div>
            </div>
            <ZephordToggle
              checked={prefs.close_to_tray}
              disabled={loading || savingKey !== null}
              onChange={(val) => void handleToggle("close_to_tray", val)}
              ariaLabel="Thu gọn xuống khay hệ thống khi bấm nút đóng (X)"
            />
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
          Cập nhật ứng dụng
        </h3>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1e1f22] bg-[#2b2d31] p-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-xs font-bold text-white">
              <ShieldCheck className="h-4 w-4 text-[#e879f9]" />
              Phiên bản ứng dụng: v{currentVersion}
            </div>
            {updaterStatus === "up_to_date" && (
              <div className="text-[11px] text-[#23a55a]">
                Bạn đang sử dụng phiên bản Zephord mới nhất.
              </div>
            )}
            {updaterStatus === "error" && updaterError && (
              <div className="text-[11px] text-rose-400">{updaterError}</div>
            )}
          </div>

          <button
            type="button"
            disabled={
              updaterStatus === "checking" ||
              updaterStatus === "downloading" ||
              updaterStatus === "installing"
            }
            onClick={() => {
              if (updaterStatus === "available") {
                void installUpdate();
              } else {
                void checkForUpdates({ silent: false });
              }
            }}
            className="btn-accent-gradient inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white transition disabled:opacity-60"
          >
            {updaterStatus === "checking" ||
            updaterStatus === "downloading" ||
            updaterStatus === "installing" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>
              {updaterStatus === "checking"
                ? "Đang kiểm tra..."
                : updaterStatus === "available"
                  ? `Cài đặt bản v${availableVersion}`
                  : updaterStatus === "downloading"
                    ? `Đang tải ${downloadProgress ?? 0}%`
                    : updaterStatus === "installing"
                      ? "Đang cài đặt..."
                      : "Kiểm tra cập nhật"}
            </span>
          </button>
        </div>
      </section>
    </div>
  );
}
