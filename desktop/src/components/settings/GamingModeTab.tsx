import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Cpu,
  Eye,
  EyeOff,
  Gamepad2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { formatVietnameseError } from "../../lib/errorMessages";
import {
  isTauriRuntime,
  listRunningUserApps,
  type NativeRunningUserApp,
  type OverlayCorner,
} from "../../lib/tauriBridge";
import { useGamingModeStore } from "../../stores/gamingModeStore";

interface ZephordToggleRowProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

function ZephordToggleRow({
  title,
  description,
  checked,
  onChange,
}: ZephordToggleRowProps) {
  return (
    <div
      onClick={() => onChange(!checked)}
      role="switch"
      tabIndex={0}
      aria-checked={checked}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onChange(!checked);
        }
      }}
      className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[#1e1f22] bg-[#2b2d31] px-4 py-3.5 transition hover:bg-[#35373c]"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-xs font-bold text-white">{title}</div>
        <p className="text-[11px] leading-relaxed text-[#9a8ec2]">
          {description}
        </p>
      </div>

      <span
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
          checked
            ? "border-[#d946ef] bg-gradient-to-r from-[#8b3dff] to-[#d946ef]"
            : "border-purple-500/25 bg-[#120d1d]"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
            checked ? "translate-x-5" : "translate-x-1"
          }`}
        />
      </span>
    </div>
  );
}

export function GamingModeTab() {
  const isDesktop = isTauriRuntime();

  const isActive = useGamingModeStore((s) => s.isActive);
  const autoEnabled = useGamingModeStore((s) => s.autoEnabled);
  const shareGameActivity = useGamingModeStore((s) => s.shareGameActivity);
  const manualEnabled = useGamingModeStore((s) => s.manualEnabled);
  const freezeAnimations = useGamingModeStore((s) => s.freezeAnimations);
  const flushInactiveCache = useGamingModeStore((s) => s.flushInactiveCache);
  const autoDndWhileGaming = useGamingModeStore((s) => s.autoDndWhileGaming);
  const customGames = useGamingModeStore((s) => s.customGames);
  const ignoredExes = useGamingModeStore((s) => s.ignoredExes);
  const voiceOverlay = useGamingModeStore((s) => s.voiceOverlay);
  const voiceOverlayPreviewActive = useGamingModeStore(
    (s) => s.voiceOverlayPreviewActive,
  );
  const detectedGameName = useGamingModeStore((s) => s.detectedGameName);
  const detectedExe = useGamingModeStore((s) => s.detectedExe);
  const ramMb = useGamingModeStore((s) => s.ramMb);
  const ramSavedMb = useGamingModeStore((s) => s.ramSavedMb);

  const setAutoEnabled = useGamingModeStore((s) => s.setAutoEnabled);
  const setShareGameActivity = useGamingModeStore(
    (s) => s.setShareGameActivity,
  );
  const setManualEnabled = useGamingModeStore((s) => s.setManualEnabled);
  const setFreezeAnimations = useGamingModeStore((s) => s.setFreezeAnimations);
  const setFlushInactiveCache = useGamingModeStore(
    (s) => s.setFlushInactiveCache,
  );
  const setAutoDndWhileGaming = useGamingModeStore(
    (s) => s.setAutoDndWhileGaming,
  );
  const addCustomGame = useGamingModeStore((s) => s.addCustomGame);
  const removeCustomGame = useGamingModeStore((s) => s.removeCustomGame);
  const addIgnoredExe = useGamingModeStore((s) => s.addIgnoredExe);
  const removeIgnoredExe = useGamingModeStore((s) => s.removeIgnoredExe);
  const updateVoiceOverlayConfig = useGamingModeStore(
    (s) => s.updateVoiceOverlayConfig,
  );
  const startVoiceOverlayPreview = useGamingModeStore(
    (s) => s.startVoiceOverlayPreview,
  );
  const stopVoiceOverlayPreview = useGamingModeStore(
    (s) => s.stopVoiceOverlayPreview,
  );
  const freeRamNow = useGamingModeStore((s) => s.freeRamNow);
  const refreshNativeStatus = useGamingModeStore((s) => s.refreshNativeStatus);

  const [trimmingRam, setTrimmingRam] = useState(false);
  const [ramToast, setRamToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<"custom" | "ignore">("custom");
  const [runningApps, setRunningApps] = useState<NativeRunningUserApp[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);
  const [appSearch, setAppSearch] = useState("");
  const [manualExeInput, setManualExeInput] = useState("");

  useEffect(() => {
    if (isDesktop) {
      void refreshNativeStatus();
    }
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [isDesktop, refreshNativeStatus]);

  const showToast = useCallback((msg: string) => {
    setRamToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setRamToast(null);
      toastTimerRef.current = null;
    }, 4800);
  }, []);

  const handleFreeRamNow = async () => {
    if (trimmingRam) return;
    setTrimmingRam(true);
    try {
      const res = await freeRamNow();
      if (
        isDesktop &&
        res.beforeMb !== null &&
        res.afterMb !== null &&
        res.beforeMb > 0
      ) {
        showToast(`Đã giải phóng RAM: ${res.beforeMb} MB → ${res.afterMb} MB`);
      } else if (res.flushedChannels > 0) {
        showToast(
          `Đã dọn bộ nhớ đệm ${res.flushedChannels} kênh không xem`,
        );
      } else {
        showToast("Bộ nhớ đệm Zephord đã ở mức tối ưu");
      }
    } catch (err) {
      showToast(formatVietnameseError(err, "Không thể giải phóng RAM lúc này."));
    } finally {
      setTrimmingRam(false);
    }
  };

  const fetchRunningApps = useCallback(async () => {
    if (!isDesktop) return;
    setLoadingApps(true);
    try {
      const apps = await listRunningUserApps();
      setRunningApps(apps);
    } catch (err) {
      showToast(
        formatVietnameseError(err, "Không thể tải danh sách ứng dụng đang chạy."),
      );
    } finally {
      setLoadingApps(false);
    }
  }, [isDesktop, showToast]);

  const handleOpenPicker = (mode: "custom" | "ignore" = "custom") => {
    setPickerMode(mode);
    setAppSearch("");
    setPickerOpen(true);
    void fetchRunningApps();
  };

  useEffect(() => {
    if (!pickerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPickerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [pickerOpen]);

  const customLowerSet = useMemo(
    () => new Set(customGames.map((g) => g.toLowerCase())),
    [customGames],
  );
  const ignoredLowerSet = useMemo(
    () => new Set(ignoredExes.map((g) => g.toLowerCase())),
    [ignoredExes],
  );

  const filteredRunningApps = useMemo(() => {
    const q = appSearch.trim().toLowerCase();
    if (!q) return runningApps;
    return runningApps.filter(
      (a) =>
        a.title.toLowerCase().includes(q) || a.exe.toLowerCase().includes(q),
    );
  }, [runningApps, appSearch]);

  const statusHeadline = isActive
    ? detectedGameName
      ? `Đang hoạt động — ${detectedGameName}`
      : "Đang hoạt động — Bật thủ công"
    : autoEnabled
      ? "Đang chờ phát hiện game"
      : shareGameActivity && detectedGameName
        ? `Đang chơi — ${detectedGameName}`
        : "Đang tắt";

  const statusSubtext = isActive
    ? detectedExe
      ? `Đã tự nhận diện tiến trình ${detectedExe} và tối ưu bộ nhớ nền.`
      : "Đang đóng băng hiệu ứng nền và giữ bộ nhớ đệm ở mức tối thiểu."
    : autoEnabled
      ? isDesktop
        ? "Zephord tự động bật Chế độ Chơi game ngay khi bạn mở game toàn màn hình hoặc cửa sổ không viền."
        : "Tính năng tự động nhận diện game hoạt động trên ứng dụng Zephord Desktop. Bạn vẫn có thể bật thủ công bên dưới."
      : shareGameActivity && detectedGameName
        ? `Đang hiển thị trạng thái chơi ${detectedGameName}${detectedExe ? ` (${detectedExe})` : ""} cho bạn bè mà không bật tối ưu hiệu năng.`
        : "Bật công tắc tự động hoặc bật thủ công bên dưới để tiết kiệm RAM & GPU.";

  const handleManualExeSubmit = () => {
    const raw = manualExeInput.trim();
    if (!raw) return;
    const normalized = raw.toLowerCase().endsWith(".exe") ? raw : `${raw}.exe`;
    if (pickerMode === "custom") {
      addCustomGame(normalized);
    } else {
      addIgnoredExe(normalized);
    }
    setManualExeInput("");
  };

  return (
    <div className="space-y-6">
      {/* Top Status Card */}
      <section
        className={`rounded-2xl border p-5 ${
          isActive
            ? "border-[#d946ef]/45 bg-[#1d1432]"
            : "border-[#1e1f22] bg-[#2b2d31]"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${
                  isActive
                    ? "border-[#2dd4bf]/40 bg-[#2dd4bf]/15 text-[#2dd4bf]"
                    : "border-purple-500/25 bg-[#161122] text-[#e879f9]"
                }`}
              >
                <Gamepad2 className="h-4 w-4" />
              </span>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-extrabold text-white">
                    {statusHeadline}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                      isActive
                        ? "bg-[#2dd4bf]/20 text-[#2dd4bf]"
                        : autoEnabled
                          ? "bg-purple-500/20 text-[#e879f9]"
                          : "bg-[#120d1d] text-[#9a8ec2]"
                    }`}
                  >
                    {isActive ? "Đang bật" : autoEnabled ? "Tự động" : "Tắt"}
                  </span>
                </div>
              </div>
            </div>

            <p className="text-xs leading-relaxed text-[#b4a7d6]">
              {statusSubtext}
            </p>

            {isDesktop && detectedExe && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => addIgnoredExe(detectedExe)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/25 bg-[#140e24] px-2.5 py-1 text-[11px] font-semibold text-[#c4b5fd] transition hover:border-rose-400/50 hover:text-rose-200"
                >
                  <EyeOff className="h-3 w-3" />
                  <span>Không phải game? Bỏ qua {detectedExe}</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {isDesktop && (
              <div className="rounded-xl border border-purple-500/25 bg-[#140e24] px-3.5 py-2 text-right">
                <div className="flex items-center justify-end gap-1 text-[10px] font-bold uppercase tracking-wider text-[#9a8ec2]">
                  <Cpu className="h-3 w-3 text-[#e879f9]" />
                  <span>RAM Zephord</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-end gap-1.5">
                  <span className="font-mono text-base font-extrabold text-white">
                    {ramMb !== null && ramMb > 0 ? `${ramMb} MB` : "-- MB"}
                  </span>
                  {ramSavedMb !== null && ramSavedMb > 0 && (
                    <span className="rounded bg-[#23a55a]/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#4ade80]">
                      -{ramSavedMb} MB
                    </span>
                  )}
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={trimmingRam}
              onClick={() => void handleFreeRamNow()}
              className="btn-accent-gradient inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold text-white transition disabled:opacity-60"
            >
              {trimmingRam ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>Giải phóng RAM ngay</span>
            </button>
          </div>
        </div>

        {ramToast && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#2dd4bf]/35 bg-[#122229] px-3.5 py-2 text-xs font-semibold text-[#99f6e4]">
            <span className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-[#2dd4bf]" />
              <span>{ramToast}</span>
            </span>
            <button
              type="button"
              onClick={() => setRamToast(null)}
              className="rounded p-0.5 text-[#5eead4] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Main Gaming Mode Toggles */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
          Cấu hình Chế độ Chơi game
        </h3>

        <ZephordToggleRow
          title="Hiển thị trò chơi đang chơi làm trạng thái"
          description="Hiển thị tên game bạn đang mở cho bạn bè và thành viên máy chủ. Tự động ẩn khi bạn chọn trạng thái Ẩn."
          checked={shareGameActivity}
          onChange={setShareGameActivity}
        />

        <ZephordToggleRow
          title="Tự động bật khi mở game"
          description="Tự nhận diện game toàn màn hình và cửa sổ không viền, không can thiệp tiến trình game."
          checked={autoEnabled}
          onChange={setAutoEnabled}
        />

        <ZephordToggleRow
          title="Bật thủ công Chế độ Chơi game"
          description="Bật ngay chế độ tối ưu siêu nhẹ kể cả khi bạn đang không mở game."
          checked={manualEnabled}
          onChange={setManualEnabled}
        />

        <ZephordToggleRow
          title="Đóng băng hiệu ứng động giao diện"
          description="Tắt hiệu ứng chuyển cảnh và đổ bóng phát sáng tốn GPU, vẫn giữ nguyên vòng sáng giọng nói và khung xem stream."
          checked={freezeAnimations}
          onChange={setFreezeAnimations}
        />

        <ZephordToggleRow
          title="Xả bộ nhớ đệm tin nhắn & ảnh kênh không xem"
          description="Tự động giải phóng lịch sử tin nhắn và ảnh của các kênh không mở, giữ gọn 40 tin mới nhất ở kênh hiện tại."
          checked={flushInactiveCache}
          onChange={setFlushInactiveCache}
        />

        <ZephordToggleRow
          title='Tự chuyển sang "Không làm phiền" khi vào game'
          description="Tạm tắt chuông cuộc gọi đến khi đang trong game và tự động khôi phục trạng thái trước đó khi thoát game."
          checked={autoDndWhileGaming}
          onChange={setAutoDndWhileGaming}
        />
      </section>

      {/* Voice Overlay Settings */}
      <section className="space-y-3 rounded-2xl border border-[#1e1f22] bg-[#2b2d31] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
              Hiển thị người nói trong game (Voice Overlay)
            </h3>
            <p className="mt-0.5 text-[11px] text-[#9a8ec2]">
              Cửa sổ xuyên chuột, tự động hủy khi rời phòng thoại để không tốn RAM. Hoạt động tốt nhất khi game chạy chế độ Cửa sổ không viền (Borderless).
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              if (voiceOverlayPreviewActive) {
                stopVoiceOverlayPreview();
              } else {
                startVoiceOverlayPreview(5000);
              }
            }}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              voiceOverlayPreviewActive
                ? "border border-[#2dd4bf]/45 bg-[#122229] text-[#5eead4] hover:bg-[#183039]"
                : "btn-accent-gradient text-white"
            }`}
          >
            {voiceOverlayPreviewActive ? (
              <EyeOff className="h-3.5 w-3.5" />
            ) : (
              <Eye className="h-3.5 w-3.5" />
            )}
            <span>
              {voiceOverlayPreviewActive
                ? "Đang xem thử — Bấm để tắt"
                : "Xem thử 5 giây"}
            </span>
          </button>
        </div>

        <div className="space-y-2">
          <ZephordToggleRow
            title="Bật Voice Overlay trong game"
            description="Hiển thị danh sách người đang nói ở góc màn hình khi bạn tham gia phòng thoại hoặc cuộc gọi 1-1."
            checked={voiceOverlay.enabled}
            onChange={(enabled) => updateVoiceOverlayConfig({ enabled })}
          />

          <ZephordToggleRow
            title="Chỉ hiện khi đang chơi game"
            description="Chỉ hiện khi bạn đang mở cửa sổ game; tự động ẩn khi chuyển sang trình duyệt hoặc quay lại Zephord."
            checked={voiceOverlay.onlyWhenGaming}
            onChange={(onlyWhenGaming) =>
              updateVoiceOverlayConfig({ onlyWhenGaming })
            }
          />

          <ZephordToggleRow
            title="Chỉ hiện người đang nói"
            description="Ẩn các thành viên đang im lặng để giữ khung overlay thật gọn trên màn hình."
            checked={voiceOverlay.onlySpeaking}
            onChange={(onlySpeaking) =>
              updateVoiceOverlayConfig({ onlySpeaking })
            }
          />

          <ZephordToggleRow
            title="Chế độ thu gọn"
            description="Giảm chiều rộng và khoảng cách dòng để ít chiếm diện tích hiển thị."
            checked={voiceOverlay.compact}
            onChange={(compact) => updateVoiceOverlayConfig({ compact })}
          />
        </div>

        <div className="grid gap-3 pt-1 sm:grid-cols-2">
          <div className="space-y-2 rounded-xl border border-purple-500/20 bg-[#140e24] p-3.5">
            <div className="text-xs font-bold text-white">Vị trí hiển thị</div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { value: "top-left", label: "Trên trái" },
                  { value: "top-right", label: "Trên phải" },
                  { value: "bottom-left", label: "Dưới trái" },
                  { value: "bottom-right", label: "Dưới phải" },
                ] as const satisfies ReadonlyArray<{
                  value: OverlayCorner;
                  label: string;
                }>
              ).map((opt) => {
                const selected = voiceOverlay.corner === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      updateVoiceOverlayConfig({ corner: opt.value })
                    }
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                      selected
                        ? "btn-accent-gradient text-white"
                        : "border border-purple-500/20 bg-[#1d1432] text-[#c4b5fd] hover:border-[#d946ef]/50 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col justify-between gap-2 rounded-xl border border-purple-500/20 bg-[#140e24] p-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-white">
                Số người hiển thị tối đa
              </span>
              <span className="font-mono font-bold text-[#e879f9]">
                {voiceOverlay.maxVisible}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((count) => {
                const selected = voiceOverlay.maxVisible === count;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() =>
                      updateVoiceOverlayConfig({ maxVisible: count })
                    }
                    className={`rounded-md py-1.5 font-mono text-xs font-bold transition ${
                      selected
                        ? "btn-accent-gradient text-white"
                        : "border border-purple-500/20 bg-[#1d1432] text-[#c4b5fd] hover:border-[#d946ef]/50 hover:text-white"
                    }`}
                  >
                    {count}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Manage Game Lists (Desktop Only) */}
      {isDesktop && (
        <section className="space-y-4 rounded-2xl border border-[#1e1f22] bg-[#2b2d31] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#c4b5fd]">
                Quản lý danh sách Game
              </h3>
              <p className="mt-0.5 text-[11px] text-[#9a8ec2]">
                Thêm nhanh các tựa game indie, bản rời hoặc loại trừ ứng dụng không muốn kích hoạt Chế độ Chơi game.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleOpenPicker("ignore")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/25 bg-[#19122b] px-3 py-2 text-xs font-semibold text-[#c4b5fd] transition hover:border-[#d946ef]/60 hover:text-white"
              >
                <EyeOff className="h-3.5 w-3.5" />
                <span>Bỏ qua ứng dụng</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenPicker("custom")}
                className="btn-accent-gradient inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white transition"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Thêm game đang chạy</span>
              </button>
            </div>
          </div>

          {/* Inline Running Apps Picker Panel */}
          {pickerOpen && (
            <div className="space-y-3 rounded-xl border border-[#d946ef]/35 bg-[#160f26] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPickerMode("custom")}
                    className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                      pickerMode === "custom"
                        ? "btn-accent-gradient text-white"
                        : "bg-[#251c38] text-[#c4b5fd] hover:text-white"
                    }`}
                  >
                    Thêm vào Game
                  </button>
                  <button
                    type="button"
                    onClick={() => setPickerMode("ignore")}
                    className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                      pickerMode === "ignore"
                        ? "bg-rose-600 text-white"
                        : "bg-[#251c38] text-[#c4b5fd] hover:text-white"
                    }`}
                  >
                    Thêm vào Bỏ qua
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    title="Làm mới danh sách ứng dụng đang mở"
                    disabled={loadingApps}
                    onClick={() => void fetchRunningApps()}
                    className="inline-flex items-center gap-1 rounded-lg border border-purple-500/25 bg-[#251c38] px-2.5 py-1 text-[11px] font-semibold text-[#ede9fe] transition hover:border-[#d946ef] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${loadingApps ? "animate-spin" : ""}`}
                    />
                    <span>Làm mới</span>
                  </button>

                  <button
                    type="button"
                    title="Đóng bảng chọn"
                    onClick={() => setPickerOpen(false)}
                    className="rounded-lg p-1 text-[#9a8ec2] hover:bg-[#251c38] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="flex items-center gap-2 rounded-lg border border-purple-500/25 bg-[#120d1d] px-2.5 py-1.5 focus-within:border-[#d946ef]">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[#9a8ec2]" />
                  <input
                    type="text"
                    value={appSearch}
                    onChange={(e) => setAppSearch(e.target.value)}
                    placeholder="Lọc cửa sổ đang chạy..."
                    className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#7c6ea8] outline-none"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={manualExeInput}
                    onChange={(e) => setManualExeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleManualExeSubmit();
                      }
                    }}
                    placeholder="Hoặc nhập tên file (vd: game.exe)"
                    className="min-w-0 flex-1 rounded-lg border border-purple-500/25 bg-[#120d1d] px-2.5 py-1.5 text-xs text-white placeholder-[#7c6ea8] outline-none focus:border-[#d946ef]"
                  />
                  <button
                    type="button"
                    disabled={!manualExeInput.trim()}
                    onClick={handleManualExeSubmit}
                    className="shrink-0 rounded-lg bg-[#2e2246] px-2.5 py-1.5 text-xs font-bold text-white transition hover:bg-[#b545f0] disabled:opacity-40"
                  >
                    Thêm
                  </button>
                </div>
              </div>

              <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                {loadingApps ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-xs text-[#9a8ec2]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#e879f9]" />
                    <span>Đang quét các cửa sổ đang mở...</span>
                  </div>
                ) : filteredRunningApps.length === 0 ? (
                  <div className="py-5 text-center text-xs text-[#9a8ec2]">
                    Không tìm thấy cửa sổ ứng dụng phù hợp.
                  </div>
                ) : (
                  filteredRunningApps.map((app) => {
                    const exeLower = app.exe.toLowerCase();
                    const alreadyAdded =
                      pickerMode === "custom"
                        ? customLowerSet.has(exeLower)
                        : ignoredLowerSet.has(exeLower);

                    return (
                      <button
                        key={`${app.exe}-${app.pid}`}
                        type="button"
                        disabled={alreadyAdded}
                        onClick={() => {
                          if (pickerMode === "custom") {
                            addCustomGame(app.exe);
                          } else {
                            addIgnoredExe(app.exe);
                          }
                        }}
                        className="flex w-full items-center justify-between gap-3 rounded-lg border border-purple-500/15 bg-[#1d1432] px-3 py-2 text-left transition hover:border-[#d946ef]/50 hover:bg-[#271b42] disabled:cursor-default disabled:opacity-55"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-bold text-white">
                            {app.title}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[#b4a7d6]">
                            {app.exe}
                          </div>
                        </div>

                        <span
                          className={`shrink-0 rounded-md px-2 py-1 text-[11px] font-bold ${
                            alreadyAdded
                              ? "bg-[#23a55a]/20 text-[#4ade80]"
                              : pickerMode === "custom"
                                ? "bg-[#b545f0]/25 text-[#f0abfc]"
                                : "bg-rose-500/20 text-rose-300"
                          }`}
                        >
                          {alreadyAdded
                            ? "Đã thêm"
                            : pickerMode === "custom"
                              ? "+ Thêm game"
                              : "Bỏ qua"}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Custom Games Chips */}
          <div className="space-y-2">
            <div className="text-[11px] font-bold text-[#ede9fe]">
              Game đã tự thêm ({customGames.length})
            </div>
            {customGames.length === 0 ? (
              <div className="rounded-xl border border-dashed border-purple-500/20 bg-[#181226] px-3.5 py-2.5 text-[11px] text-[#9a8ec2]">
                Chưa có game tự thêm nào. Các tựa game phổ biến (Valorant, PUBG, Delta Force, LMHT, CS2, Genshin...) đã được Zephord nhận diện sẵn.
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {customGames.map((exe) => (
                  <span
                    key={exe}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#d946ef]/40 bg-[#251c38] px-3 py-1 text-xs font-semibold text-[#f5d0fe]"
                  >
                    <Gamepad2 className="h-3 w-3 text-[#e879f9]" />
                    <span className="font-mono">{exe}</span>
                    <button
                      type="button"
                      title={`Xóa ${exe}`}
                      onClick={() => removeCustomGame(exe)}
                      className="ml-0.5 rounded-full p-0.5 text-[#c4b5fd] transition hover:bg-rose-500/25 hover:text-rose-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Ignored Exes Chips */}
          <div className="space-y-2 pt-1">
            <div className="text-[11px] font-bold text-[#ede9fe]">
              Ứng dụng đã bỏ qua ({ignoredExes.length})
            </div>
            {ignoredExes.length === 0 ? (
              <div className="text-[11px] text-[#9a8ec2]">
                Chưa có ứng dụng nào trong danh sách bỏ qua.
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {ignoredExes.map((exe) => (
                  <span
                    key={exe}
                    className="inline-flex items-center gap-1.5 rounded-full border border-purple-500/25 bg-[#181226] px-3 py-1 text-xs font-medium text-[#c4b5fd]"
                  >
                    <EyeOff className="h-3 w-3 text-[#9a8ec2]" />
                    <span className="font-mono">{exe}</span>
                    <button
                      type="button"
                      title={`Gỡ bỏ qua ${exe}`}
                      onClick={() => removeIgnoredExe(exe)}
                      className="ml-0.5 rounded-full p-0.5 text-[#9a8ec2] transition hover:bg-rose-500/25 hover:text-rose-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
