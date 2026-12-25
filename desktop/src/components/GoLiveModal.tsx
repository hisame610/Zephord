import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  AppWindow,
  Gamepad2,
  Loader2,
  Monitor,
  Presentation,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import { formatVietnameseError } from "../lib/errorMessages";
import {
  captureSourceThumbnails,
  checkProcessLoopbackSupport,
  isTauriRuntime,
  isTauriWindows,
  listCaptureSourcesFast,
  type ProcessLoopbackSupportInfo,
} from "../lib/tauriBridge";
import { useAuthStore } from "../stores/authStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { CaptureSource, ScreenShareQuality } from "../types/api";

const CAPTURE_CACHE_TTL_MS = 10_000;
let captureSourceCache: {
  screens: CaptureSource[];
  windows: CaptureSource[];
  thumbnails: Record<string, string>;
  updatedAt: number;
} | null = null;
let loopbackSupportCache: ProcessLoopbackSupportInfo | null = null;

interface GoLiveModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const QUALITY_PILLS: {
  value: ScreenShareQuality;
  title: string;
  bitrate: string;
  note?: string;
  badge?: string;
}[] = [
  {
    value: "720p60",
    title: "720p · 60fps",
    bitrate: "3.2 Mbps",
    note: "Mượt tối đa cho máy tầm trung",
  },
  {
    value: "1080p30",
    title: "1080p · 30fps",
    bitrate: "3.5 Mbps",
    note: "Sắc nét cho làm việc / đọc chữ",
  },
  {
    value: "1080p60",
    title: "1080p · 60fps",
    bitrate: "5.5 Mbps",
    note: "Cân bằng mượt & ổn định cho Game FPS",
    badge: "Khuyên dùng",
  },
  {
    value: "1080p120",
    title: "1080p · 120fps",
    bitrate: "8.5 Mbps",
    note: "Tốc độ khung hình cao (cần mạng khỏe)",
    badge: "Máy mạnh",
  },
  {
    value: "1440p60",
    title: "1440p · 60fps",
    bitrate: "10 Mbps",
    note: "Siêu nét 2K",
  },
];

export function GoLiveModal({ isOpen, onClose }: GoLiveModalProps) {
  const isDesktop = isTauriRuntime();
  const isWindowsDesktop = isTauriWindows();
  const token = useAuthStore((s) => s.token);
  const storedQuality = useVoiceStore((s) => s.screenShareQuality);
  const storedAudio = useVoiceStore((s) => s.screenShareAudio);
  const storedSeparateAudio = useVoiceStore((s) => s.screenShareSeparateAudio);
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const prewarmScreenToken = useVoiceStore((s) => s.prewarmScreenToken);
  const setScreenShareQuality = useVoiceStore((s) => s.setScreenShareQuality);
  const setScreenShareAudio = useVoiceStore((s) => s.setScreenShareAudio);
  const setScreenShareSeparateAudio = useVoiceStore(
    (s) => s.setScreenShareSeparateAudio,
  );
  const startScreenShare = useVoiceStore((s) => s.startScreenShare);
  const startNativeScreenShare = useVoiceStore(
    (s) => s.startNativeScreenShare,
  );

  const [mode, setMode] = useState<"fps" | "detail">(() =>
    storedQuality === "1080p30" ? "detail" : "fps",
  );
  const [quality, setQuality] = useState<ScreenShareQuality>(storedQuality);
  const [shareAudio, setShareAudio] = useState(storedAudio);
  const [separateAudio, setSeparateAudio] = useState(storedSeparateAudio);
  const [useWebViewFallback, setUseWebViewFallback] = useState(false);
  const [loopbackSupport, setLoopbackSupport] =
    useState<ProcessLoopbackSupportInfo | null>(() => loopbackSupportCache);

  const [sourceTab, setSourceTab] = useState<"windows" | "screens">("windows");
  const [screens, setScreens] = useState<CaptureSource[]>([]);
  const [windows, setWindows] = useState<CaptureSource[]>([]);
  const [thumbnailsById, setThumbnailsById] = useState<Record<string, string>>(
    {},
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [loadingSources, setLoadingSources] = useState(false);
  const [loadingThumbnails, setLoadingThumbnails] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const refreshSeqRef = useRef(0);
  const hasVisibleSourcesRef = useRef(false);
  hasVisibleSourcesRef.current = screens.length > 0 || windows.length > 0;

  const refreshSources = useCallback(
    async (force = false) => {
      if (!isDesktop) return;
      const seq = ++refreshSeqRef.current;

      if (force) {
        captureSourceCache = null;
        if (!hasVisibleSourcesRef.current) {
          setLoadingSources(true);
        }
        setThumbnailsById({});
      } else if (!captureSourceCache) {
        setLoadingSources(true);
      }

      setSourcesError(null);
      setLoadingThumbnails(true);

      try {
        // Phase 1 (<30ms): metadata only so user can click and start immediately
        const fast = await listCaptureSourcesFast();
        if (refreshSeqRef.current !== seq) return;

        setScreens(fast.screens);
        setWindows(fast.windows);
        setLoadingSources(false);

        const allSources = [...fast.windows, ...fast.screens];
        setSelectedSourceId((prev) => {
          if (prev && allSources.some((item) => item.id === prev)) {
            return prev;
          }
          const primaryScreen =
            fast.screens.find((s) => s.is_primary) ?? fast.screens[0];
          return primaryScreen?.id ?? fast.windows[0]?.id ?? null;
        });

        if (fast.windows.length === 0 && fast.screens.length > 0) {
          setSourceTab("screens");
        }

        // Phase 2: parallel multi-threaded thumbnail capture
        const allIds = allSources.map((s) => s.id);
        if (allIds.length === 0) {
          captureSourceCache = {
            screens: fast.screens,
            windows: fast.windows,
            thumbnails: {},
            updatedAt: Date.now(),
          };
          setLoadingThumbnails(false);
          return;
        }

        const freshThumbs = await captureSourceThumbnails(allIds);
        if (refreshSeqRef.current !== seq) return;

        setThumbnailsById((prev) => {
          const next = force ? freshThumbs : { ...prev, ...freshThumbs };
          captureSourceCache = {
            screens: fast.screens,
            windows: fast.windows,
            thumbnails: next,
            updatedAt: Date.now(),
          };
          return next;
        });
      } catch (err) {
        if (refreshSeqRef.current === seq) {
          setSourcesError(
            formatVietnameseError(
              err,
              "Không thể quét danh sách màn hình và ứng dụng.",
            ),
          );
        }
      } finally {
        if (refreshSeqRef.current === seq) {
          setLoadingSources(false);
          setLoadingThumbnails(false);
        }
      }
    },
    [isDesktop],
  );

  useEffect(() => {
    if (!isOpen) {
      refreshSeqRef.current += 1;
      return;
    }
    setQuality(storedQuality);
    setShareAudio(storedAudio);
    setSeparateAudio(storedSeparateAudio);
    setUseWebViewFallback(false);
    setMode(storedQuality === "1080p30" ? "detail" : "fps");

    let cancelled = false;
    if (isWindowsDesktop) {
      void checkProcessLoopbackSupport().then((info) => {
        loopbackSupportCache = info;
        if (!cancelled) {
          setLoopbackSupport(info);
        }
      });
    }

    if (isDesktop) {
      if (token) {
        void prewarmScreenToken(token);
      }
      const now = Date.now();
      if (
        captureSourceCache &&
        now - captureSourceCache.updatedAt < CAPTURE_CACHE_TTL_MS
      ) {
        const cached = captureSourceCache;
        setScreens(cached.screens);
        setWindows(cached.windows);
        setThumbnailsById(cached.thumbnails);
        const allCached = [...cached.windows, ...cached.screens];
        setSelectedSourceId((prev) => {
          if (prev && allCached.some((item) => item.id === prev)) return prev;
          const primary =
            cached.screens.find((s) => s.is_primary) ?? cached.screens[0];
          return primary?.id ?? cached.windows[0]?.id ?? null;
        });
        if (cached.windows.length === 0 && cached.screens.length > 0) {
          setSourceTab("screens");
        }
        setLoadingSources(false);
        void refreshSources(false);
      } else {
        void refreshSources(true);
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    isOpen,
    storedQuality,
    storedAudio,
    storedSeparateAudio,
    isDesktop,
    isWindowsDesktop,
    token,
    prewarmScreenToken,
    refreshSources,
    onClose,
  ]);

  if (!isOpen) return null;

  const handleSelectMode = (nextMode: "fps" | "detail") => {
    setMode(nextMode);
    if (nextMode === "detail") {
      setQuality("1080p30");
    } else if (quality === "1080p30") {
      setQuality("1080p60");
    }
  };

  const [starting, setStarting] = useState(false);

  const visibleSources = sourceTab === "windows" ? windows : screens;
  const selectedSource =
    [...windows, ...screens].find((item) => item.id === selectedSourceId) ??
    null;
  const effectiveDesktopSource =
    selectedSource ??
    screens.find((s) => s.is_primary) ??
    screens[0] ??
    windows[0] ??
    null;
  const isFullScreenSelected =
    useWebViewFallback ||
    !isDesktop ||
    effectiveDesktopSource?.kind === "screen";

  const handleStart = async () => {
    if (starting || (isDesktop && !useWebViewFallback && loadingSources)) return;
    setScreenShareQuality(quality);
    setScreenShareAudio(shareAudio);
    setScreenShareSeparateAudio(separateAudio);
    setSourcesError(null);

    if (isDesktop && !useWebViewFallback) {
      const targetSource = effectiveDesktopSource;
      if (!targetSource || !token) {
        setSourcesError("Vui lòng chọn một màn hình hoặc ứng dụng để phát.");
        return;
      }
      setStarting(true);
      try {
        await startNativeScreenShare(token, {
          source: targetSource,
          quality,
          audio: shareAudio,
          mode,
        });
        onClose();
      } catch (err) {
        setSourcesError(
          formatVietnameseError(err, "Không thể bắt đầu phát trực tiếp."),
        );
      } finally {
        setStarting(false);
      }
      return;
    }

    setStarting(true);
    try {
      await startScreenShare({
        quality,
        audio: shareAudio,
        separateAudio,
        mode,
      });
      onClose();
    } catch (err) {
      setSourcesError(
        formatVietnameseError(err, "Không thể bắt đầu phát trực tiếp."),
      );
    } finally {
      setStarting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-[#161122] text-[#E9E3F5] shadow-[0_0_40px_rgba(181,69,240,0.22)] ${
          isDesktop ? "max-w-[740px]" : "max-w-xl"
        }`}
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-purple-500/15 bg-gradient-to-r from-[#231538] via-[#1B122B] to-[#161122] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B3DFF] to-[#D946EF] text-white shadow-lg shadow-fuchsia-500/25">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                {isScreenSharing
                  ? "Đổi nguồn phát trực tiếp"
                  : "Phát trực tiếp Zephord"}
              </h2>
              <p className="text-xs text-[#B4A7D6]">
                Phòng thoại:{" "}
                <strong className="text-white">
                  {activeChannelName ?? "Kênh thoại"}
                </strong>{" "}
                ·{" "}
                {mode === "fps"
                  ? "Ưu tiên mượt (VP8)"
                  : "Ưu tiên sắc nét (H.264)"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#9A8EC2] transition hover:bg-[#251C38] hover:text-white"
            title="Đóng (ESC)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
          {/* Desktop Native Source Picker */}
          {isDesktop && (
            <section className="space-y-3 rounded-xl border border-purple-500/20 bg-[#1C152B] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {!useWebViewFallback ? (
                  <div className="flex items-center gap-1.5 rounded-lg bg-[#120D1B] p-1">
                    <button
                      type="button"
                      onClick={() => setSourceTab("windows")}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                        sourceTab === "windows"
                          ? "bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] text-white shadow-sm"
                          : "text-[#B4A7D6] hover:text-white"
                      }`}
                    >
                      <AppWindow className="h-3.5 w-3.5" />
                      <span>Ứng dụng ({windows.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSourceTab("screens")}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                        sourceTab === "screens"
                          ? "bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] text-white shadow-sm"
                          : "text-[#B4A7D6] hover:text-white"
                      }`}
                    >
                      <Monitor className="h-3.5 w-3.5" />
                      <span>Màn hình ({screens.length})</span>
                    </button>
                  </div>
                ) : (
                  <div className="text-xs font-semibold text-[#E9E3F5]">
                    Chế độ trình chọn màn hình chuẩn của Windows
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSourcesError(null);
                      setUseWebViewFallback((prev) => !prev);
                    }}
                    className="rounded-lg border border-purple-500/20 bg-[#161122] px-2.5 py-1.5 text-[11px] font-medium text-[#B4A7D6] transition hover:border-purple-400/50 hover:text-white"
                  >
                    {useWebViewFallback
                      ? "Dùng bộ quay Native"
                      : "Trình chọn chuẩn"}
                  </button>

                  {!useWebViewFallback && (
                    <button
                      type="button"
                      disabled={loadingSources || loadingThumbnails}
                      onClick={() => void refreshSources(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/25 bg-[#251C38] px-3 py-1.5 text-xs font-medium text-[#E9E3F5] transition hover:border-[#D946EF] hover:text-white disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${loadingSources || loadingThumbnails ? "animate-spin" : ""}`}
                      />
                      <span>Làm mới</span>
                    </button>
                  )}
                </div>
              </div>

              {!useWebViewFallback && sourceTab === "windows" && (
                <div className="flex items-center gap-2 rounded-lg border border-purple-500/20 bg-[#161122] px-3 py-2 text-[11px] text-[#C4B5FD]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#D946EF]" />
                  <span>
                    Tự động tách riêng âm thanh ứng dụng này (không vọng tiếng phòng thoại)
                  </span>
                </div>
              )}

              {!useWebViewFallback &&
                sourceTab === "screens" &&
                loopbackSupport?.supported && (
                  <div className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span>
                      Tách tiếng phòng thoại Zephord (chống vọng) được bật tự động cho toàn màn hình
                    </span>
                  </div>
                )}

              {useWebViewFallback && (
                <p className="rounded-lg border border-purple-500/20 bg-[#161122] px-3 py-2 text-[11px] leading-relaxed text-[#B4A7D6]">
                  Sử dụng hộp thoại chọn màn hình chuẩn của Windows/WebView2 khi ứng dụng hoặc trình điều khiển GPU chặn quay Native.
                </p>
              )}

              {sourcesError && (
                <div className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                  {sourcesError}
                </div>
              )}

              {!useWebViewFallback &&
                (loadingSources && visibleSources.length === 0 ? (
                <div className="flex items-center justify-center py-10 text-xs text-[#9A8EC2]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#D946EF]" />
                  Đang quét màn hình và cửa sổ...
                </div>
              ) : visibleSources.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#9A8EC2]">
                  {sourceTab === "windows"
                    ? "Không tìm thấy cửa sổ ứng dụng đang mở."
                    : "Không tìm thấy màn hình khả dụng."}
                </div>
              ) : (
                <div className="grid max-h-60 grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3">
                  {visibleSources.map((src) => {
                    const isSelected = selectedSourceId === src.id;
                    const thumb = thumbnailsById[src.id] || src.thumbnail;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        onClick={() => setSelectedSourceId(src.id)}
                        className={`group flex flex-col overflow-hidden rounded-xl border text-left transition ${
                          isSelected
                            ? "border-[#D946EF] bg-[#B545F0]/15 ring-2 ring-[#D946EF]/50 shadow-[0_0_20px_rgba(217,70,239,0.2)]"
                            : "border-purple-500/20 bg-[#161122] hover:border-purple-400/50"
                        }`}
                      >
                        <div className="relative aspect-video w-full overflow-hidden bg-[#0E0A16]">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={src.title}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover transition duration-150 group-hover:scale-[1.02]"
                            />
                          ) : loadingThumbnails ? (
                            <div className="flex h-full w-full animate-pulse flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-[#231936] via-[#2e2246] to-[#1a1328] px-2 text-center">
                              {src.kind === "screen" ? (
                                <Monitor className="h-6 w-6 text-[#B4A7D6]/70" />
                              ) : (
                                <AppWindow className="h-6 w-6 text-[#B4A7D6]/70" />
                              )}
                              <span className="text-[10px] font-medium text-[#9A8EC2]">
                                Đang tải ảnh...
                              </span>
                            </div>
                          ) : (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-2 text-center">
                              {src.kind === "screen" ? (
                                <Monitor className="h-6 w-6 text-[#9A8EC2]" />
                              ) : (
                                <AppWindow className="h-6 w-6 text-[#9A8EC2]" />
                              )}
                              <span className="line-clamp-1 text-[10px] font-medium text-[#B4A7D6]">
                                {src.app_name || "Cửa sổ được bảo vệ"}
                              </span>
                            </div>
                          )}

                          {src.is_primary && (
                            <span className="absolute top-1.5 left-1.5 rounded bg-[#B545F0] px-1.5 py-0.5 text-[9px] font-bold text-white shadow">
                              Màn hình chính
                            </span>
                          )}

                          {src.width > 0 && src.height > 0 && (
                            <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[#E9E3F5]">
                              {src.width}×{src.height}
                            </span>
                          )}
                        </div>

                        <div className="px-2.5 py-2">
                          <div className="truncate text-xs font-semibold text-white">
                            {src.title}
                          </div>
                          <div className="mt-0.5 truncate text-[10px] text-[#9A8EC2]">
                            {src.kind === "screen"
                              ? src.device_name || "Toàn màn hình"
                              : src.app_name || "Ứng dụng"}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </section>
          )}

          {/* Purpose Cards */}
          <div>
            <div className="mb-2 text-xs font-bold tracking-wider text-[#C4B5FD] uppercase">
              Mục đích phát
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleSelectMode("fps")}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                  mode === "fps"
                    ? "border-[#D946EF] bg-[#B545F0]/15 shadow-[0_0_20px_rgba(217,70,239,0.18)]"
                    : "border-purple-500/20 bg-[#1C152B] hover:border-purple-400/40"
                }`}
              >
                <div
                  className={`mt-0.5 rounded-lg p-2 ${
                    mode === "fps"
                      ? "bg-[#B545F0] text-white"
                      : "bg-[#251C38] text-[#B4A7D6]"
                  }`}
                >
                  <Gamepad2 className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white">
                    Chơi game mượt FPS
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[#B4A7D6]">
                    Ưu tiên tốc độ khung hình 60/120 FPS, mã hóa đa luồng VP8 giảm giật khung hình.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectMode("detail")}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                  mode === "detail"
                    ? "border-[#D946EF] bg-[#B545F0]/15 shadow-[0_0_20px_rgba(217,70,239,0.18)]"
                    : "border-purple-500/20 bg-[#1C152B] hover:border-purple-400/40"
                }`}
              >
                <div
                  className={`mt-0.5 rounded-lg p-2 ${
                    mode === "detail"
                      ? "bg-[#B545F0] text-white"
                      : "bg-[#251C38] text-[#B4A7D6]"
                  }`}
                >
                  <Presentation className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-white">
                    Trình chiếu sắc nét
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[#B4A7D6]">
                    Ưu tiên độ rõ chữ, mã nguồn, thiết kế và tài liệu đọc chi tiết.
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* Resolution & FPS Pills */}
          <div>
            <div className="mb-2 text-xs font-bold tracking-wider text-[#C4B5FD] uppercase">
              Độ phân giải &amp; Tốc độ khung hình
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {QUALITY_PILLS.map((pill) => {
                const active = quality === pill.value;
                return (
                  <button
                    key={pill.value}
                    type="button"
                    onClick={() => setQuality(pill.value)}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition ${
                      active
                        ? "border-[#D946EF] bg-gradient-to-r from-[#8B3DFF]/25 to-[#D946EF]/20 text-white"
                        : "border-purple-500/15 bg-[#1C152B] text-[#D8CEF0] hover:border-purple-400/35 hover:bg-[#251C38]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white">
                          {pill.title}
                        </span>
                        <span className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-[#E9E3F5]">
                          {pill.bitrate}
                        </span>
                      </div>
                      {pill.note && (
                        <div className="mt-0.5 truncate text-[10px] text-[#9A8EC2]">
                          {pill.note}
                        </div>
                      )}
                    </div>

                    {pill.badge && (
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          pill.badge === "Khuyên dùng"
                            ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30"
                            : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/30"
                        }`}
                      >
                        {pill.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* System Audio Toggle */}
          <div className="rounded-xl border border-purple-500/20 bg-[#1C152B] p-3.5">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="rounded-lg bg-[#251C38] p-2 text-[#D946EF]">
                  <Volume2 className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">
                    Chia sẻ âm thanh hệ thống
                  </div>
                  <div className="text-[11px] text-[#9A8EC2]">
                    Phát kèm tiếng game, nhạc hoặc video cho mọi người cùng nghe.
                  </div>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={shareAudio}
                onClick={() => setShareAudio((prev) => !prev)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition ${
                  shareAudio ? "bg-[#B545F0]" : "bg-[#34294A]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                    shareAudio ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </label>

            {isWindowsDesktop &&
              shareAudio &&
              isFullScreenSelected &&
              loopbackSupport && (
                <div className="mt-3 border-t border-purple-500/15 pt-3">
                  {loopbackSupport.supported ? (
                    useWebViewFallback ? (
                      <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-[#161122] px-3 py-2.5">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-white">
                                Tách tiếng phòng thoại Zephord (chống vọng)
                              </span>
                              <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300 ring-1 ring-emerald-400/30">
                                Khuyên dùng
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] leading-relaxed text-[#9A8EC2]">
                              {separateAudio
                                ? "Thu âm toàn máy sạch qua WASAPI, tự loại bỏ giọng phòng thoại Zephord."
                                : "Đang tắt tách tiếng: dùng âm thanh hệ thống mặc định của trình chọn."}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={separateAudio}
                          onClick={() => setSeparateAudio((prev) => !prev)}
                          className={`relative h-5 w-9 shrink-0 rounded-full transition ${
                            separateAudio ? "bg-emerald-500" : "bg-[#34294A]"
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
                              separateAudio ? "translate-x-4" : "translate-x-0"
                            }`}
                          />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/25 bg-[#161122] px-3 py-2.5">
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-white">
                              Tách tiếng phòng thoại Zephord (chống vọng)
                            </span>
                            <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300 ring-1 ring-emerald-400/30">
                              Tự động bật
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-[#9A8EC2]">
                            Luồng Native toàn màn hình đã tự động tách tiếng phòng thoại Zephord để người xem nghe tiếng game/nhạc sạch, không bị vọng giọng.
                          </p>
                        </div>
                      </div>
                    )
                  ) : (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                      <span>
                        Đang dùng thu âm hệ thống mặc định:{" "}
                        {loopbackSupport.reason ||
                          "Yêu cầu Windows 10 2004 (Build 19041) trở lên và thiết bị phát âm thanh đang hoạt động."}
                      </span>
                    </div>
                  )}
                </div>
              )}

            {(!isDesktop ||
              (useWebViewFallback &&
                (!loopbackSupport?.supported || !separateAudio))) && (
              <p className="mt-2.5 border-t border-purple-500/10 pt-2 text-[11px] leading-relaxed text-[#9A8EC2]">
                Gợi ý: Ở hộp thoại chọn màn hình/cửa sổ kế tiếp, hãy đánh dấu{" "}
                <span className="font-medium text-[#E9E3F5]">
                  &ldquo;Chia sẻ âm thanh&rdquo;
                </span>{" "}
                nếu trình duyệt hỏi lại.
              </p>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-purple-500/15 bg-[#120D1B] px-6 py-4">
          <div className="min-w-0 truncate text-[11px] text-[#9A8EC2]">
            {isDesktop && !useWebViewFallback && effectiveDesktopSource ? (
              <span>
                Nguồn đã chọn:{" "}
                <strong className="text-[#E9E3F5]">
                  {effectiveDesktopSource.title}
                </strong>
              </span>
            ) : (
              <span>
                {mode === "fps"
                  ? "Sẵn sàng phát trực tiếp (VP8)"
                  : "Sẵn sàng phát trực tiếp (H.264)"}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              disabled={starting}
              onClick={onClose}
              className="rounded-xl border border-purple-500/20 bg-[#251C38] px-4 py-2 text-xs font-semibold text-[#D8CEF0] transition hover:text-white disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="button"
              disabled={(isDesktop && !useWebViewFallback && loadingSources) || starting}
              onClick={() => void handleStart()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] px-5 py-2 text-xs font-bold text-white shadow-lg shadow-fuchsia-500/25 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-55"
            >
              {starting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Monitor className="h-4 w-4" />
              )}
              {starting
                ? "Đang khởi tạo..."
                : isDesktop && !useWebViewFallback
                  ? isScreenSharing
                    ? "Chuyển nguồn phát"
                    : "Bắt đầu phát trực tiếp"
                  : "Chọn màn hình & Bắt đầu phát"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
