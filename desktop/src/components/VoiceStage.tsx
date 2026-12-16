import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  Columns2,
  Eye,
  EyeOff,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  MonitorOff,
  MonitorPlay,
  PanelTopClose,
  RefreshCw,
  RotateCcw,
  Video,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { isAppBackgroundPaused, subscribeAppPower } from "../lib/appPower";
import { useStreamHudVisibility } from "../hooks/useStreamHudVisibility";
import { useChatStore, type VoiceContextMenuState } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import {
  useVoiceStore,
  type VoiceVideoTrackItem,
} from "../stores/voiceStore";
import type { NativeScreenStats } from "../types/api";
import { GoLiveModal } from "./GoLiveModal";
import { PersistentStreamVideo } from "./PersistentStreamVideo";
import { ZephordSlider } from "./ui/ZephordSlider";

export interface VideoTileProps {
  item: VoiceVideoTrackItem;
  isWatching: boolean;
  isSpotlight: boolean;
  compact?: boolean;
  minimized?: boolean;
  gamingMode: boolean;
  layoutMode: "side" | "full";
  streamVolume: number;
  nativeStats: NativeScreenStats | null;
  onStartWatching: (key: string) => void;
  onStopWatching: (key: string) => void;
  onWatchdogRecover: (streamKey: string) => void;
  onToggleSpotlight: (key: string) => void;
  onSetStreamVolume: (participantId: string, volume: number) => void;
  onToggleLayout: () => void;
  onStopScreenShare: () => void;
  onOpenVoiceContextMenu: (menu: VoiceContextMenuState) => void;
}

function formatVideoCodecLabel(mimeType?: string): string | null {
  if (!mimeType) return null;
  const raw = mimeType.replace(/^video\//i, "").trim().toUpperCase();
  if (!raw) return null;
  if (raw === "H264") return "H.264";
  if (raw === "H265" || raw === "HEVC") return "H.265";
  return raw;
}

function formatBitrateLabel(bps: number): string | null {
  if (!Number.isFinite(bps) || bps <= 0) return null;
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  }
  if (bps >= 1_000) {
    return `${Math.round(bps / 1_000)} kbps`;
  }
  return null;
}

const TOP_HUD_GRADIENT =
  "linear-gradient(180deg, rgba(13, 9, 24, 0.78) 0%, rgba(13, 9, 24, 0) 100%)";
const BOTTOM_HUD_GRADIENT =
  "linear-gradient(0deg, rgba(13, 9, 24, 0.92) 0%, rgba(13, 9, 24, 0.55) 65%, rgba(13, 9, 24, 0) 100%)";

export const VideoTile = memo(function VideoTile({
  item,
  isWatching,
  isSpotlight,
  compact = false,
  minimized = false,
  gamingMode,
  layoutMode,
  streamVolume,
  nativeStats,
  onStartWatching,
  onStopWatching,
  onWatchdogRecover,
  onToggleSpotlight,
  onSetStreamVolume,
  onToggleLayout,
  onStopScreenShare,
  onOpenVoiceContextMenu,
}: VideoTileProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [statsText, setStatsText] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const hudActive = !minimized && isWatching && Boolean(item.track);
  const {
    controlsVisible,
    hideCursor,
    isRecentTouch,
    containerHandlers,
    controlsHandlers,
  } = useStreamHudVisibility({
    isFullscreen,
    enabled: hudActive,
    autoHideMs: 2500,
    touchAutoHideMs: 3000,
  });

  const handleVideoRef = useCallback((el: HTMLVideoElement | null) => {
    videoElRef.current = el;
  }, []);

  useEffect(() => {
    const track = item.track;
    if (!isWatching || !track) {
      setStatsText(null);
      return;
    }

    let prevBytes: number | null = null;
    let prevTimestampMs: number | null = null;
    let disposed = false;

    const updateFallbackStats = () => {
      const settings = track.mediaStreamTrack?.getSettings();
      const h = videoElRef.current?.videoHeight || settings?.height || 0;
      const fps = settings?.frameRate ? Math.round(settings.frameRate) : 0;
      if (h > 0) {
        setStatsText((prev) =>
          prev && prev.includes("Mbps")
            ? prev
            : fps > 0
              ? `${h}p · ${fps} FPS`
              : `${h}p`,
        );
      }
    };

    const pollWebRtcStats = async () => {
      if (disposed || typeof track.getRTCStatsReport !== "function") {
        return;
      }
      try {
        const stats = await track.getRTCStatsReport();
        if (!stats || disposed) return;

        const targetType = item.isLocal ? "outbound-rtp" : "inbound-rtp";
        let bestRtp: Record<string, unknown> | null = null;
        let bestBytes = -1;

        for (const report of stats.values()) {
          if (report.type !== targetType) continue;
          const rec = report as unknown as Record<string, unknown>;
          const kind = rec.kind ?? rec.mediaType;
          if (kind !== "video") continue;
          const bytes = Number(
            item.isLocal ? rec.bytesSent ?? 0 : rec.bytesReceived ?? 0,
          );
          if (bytes >= bestBytes) {
            bestBytes = bytes;
            bestRtp = rec;
          }
        }

        if (!bestRtp) {
          updateFallbackStats();
          return;
        }

        const codecId =
          typeof bestRtp.codecId === "string" ? bestRtp.codecId : null;
        const codecReport = codecId
          ? (stats.get(codecId) as { mimeType?: string } | undefined)
          : undefined;
        const codecLabel = formatVideoCodecLabel(codecReport?.mimeType);

        const settings = track.mediaStreamTrack?.getSettings();
        const height =
          Number(bestRtp.frameHeight ?? 0) ||
          videoElRef.current?.videoHeight ||
          settings?.height ||
          0;
        const fpsRaw =
          typeof bestRtp.framesPerSecond === "number"
            ? bestRtp.framesPerSecond
            : (settings?.frameRate ?? 0);
        const fps = fpsRaw > 0 ? Math.round(fpsRaw) : 0;

        const nowTs =
          typeof bestRtp.timestamp === "number"
            ? bestRtp.timestamp
            : performance.now();
        let bitrateLabel: string | null = null;
        if (
          prevBytes !== null &&
          prevTimestampMs !== null &&
          bestBytes >= prevBytes &&
          nowTs > prevTimestampMs
        ) {
          const dtSec = (nowTs - prevTimestampMs) / 1000;
          if (dtSec > 0.2) {
            bitrateLabel = formatBitrateLabel(
              ((bestBytes - prevBytes) * 8) / dtSec,
            );
          }
        }
        prevBytes = bestBytes;
        prevTimestampMs = nowTs;

        const parts: string[] = [];
        if (height > 0) parts.push(`${height}p`);
        if (fps > 0) parts.push(`${fps} FPS`);
        if (codecLabel) parts.push(codecLabel);
        if (bitrateLabel) parts.push(bitrateLabel);

        if (parts.length > 0) {
          setStatsText(parts.join(" · "));
        }
      } catch {
        updateFallbackStats();
      }
    };

    const getPollIntervalMs = () => {
      if (isAppBackgroundPaused()) return 12_000;
      if (useSettingsStore.getState().gamingMode) return 10_000;
      return 3_500;
    };

    let statsTimer: number | null = null;
    const scheduleNextPoll = () => {
      if (disposed) return;
      if (statsTimer !== null) {
        window.clearTimeout(statsTimer);
      }
      statsTimer = window.setTimeout(() => {
        statsTimer = null;
        if (disposed) return;
        if (!isAppBackgroundPaused()) {
          void pollWebRtcStats();
        }
        scheduleNextPoll();
      }, getPollIntervalMs());
    };

    updateFallbackStats();
    if (!isAppBackgroundPaused()) {
      void pollWebRtcStats();
    }
    scheduleNextPoll();

    const unsubscribePower = subscribeAppPower((paused) => {
      if (disposed) return;
      if (!paused) {
        void pollWebRtcStats();
      }
      scheduleNextPoll();
    });

    return () => {
      disposed = true;
      unsubscribePower();
      if (statsTimer !== null) {
        window.clearTimeout(statsTimer);
      }
    };
  }, [item.track, item.isLocal, isWatching]);

  useEffect(() => {
    const onFullscreenChange = () => {
      const nextFs = document.fullscreenElement === containerRef.current;
      setIsFullscreen(nextFs);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

  const toggleFullscreen = useCallback(async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch (err) {
      console.warn("Fullscreen toggle failed:", err);
    }
  }, []);

  const hudVisible = !isWatching || !item.track || controlsVisible;
  const transitionClass = gamingMode ? "" : "transition-all duration-200";
  const topHudVisibilityClass = hudVisible
    ? "opacity-100 translate-y-0"
    : "opacity-0 -translate-y-1";
  const bottomHudVisibilityClass = hudVisible
    ? "opacity-100 pointer-events-auto translate-y-0"
    : "opacity-0 pointer-events-none translate-y-1";

  const frameSizeClass = minimized
    ? "aspect-video w-full border-0 rounded-none"
    : isFullscreen
      ? "h-full w-full border-0 rounded-none"
      : isSpotlight
        ? "order-first col-span-full min-h-[280px] flex-1 w-full border-[#B545F0]/70"
        : compact
          ? "h-28 w-48 shrink-0 cursor-pointer border-purple-500/20 hover:border-[#D946EF]"
          : "aspect-video min-h-[180px] w-full cursor-pointer border-purple-500/20 hover:border-[#D946EF]";

  const buttonLabelClass = isFullscreen
    ? "inline"
    : layoutMode === "side"
      ? "hidden 2xl:inline"
      : "hidden lg:inline";

  const sentFps = nativeStats ? (nativeStats.sent_fps ?? nativeStats.fps) : 0;
  const captureFps = nativeStats?.capture_fps;
  const displayStatsText =
    item.isLocal &&
    item.source === "screen_share" &&
    nativeStats &&
    nativeStats.height > 0
      ? captureFps !== undefined && captureFps !== sentFps
        ? `${nativeStats.height}p · ${sentFps} FPS (cap ${captureFps}) · ${nativeStats.codec}`
        : `${nativeStats.height}p · ${sentFps} FPS · ${nativeStats.codec}`
      : statsText;

  return (
    <div
      ref={containerRef}
      data-zephord-context={!minimized ? "voice-participant" : undefined}
      onMouseEnter={containerHandlers.onMouseEnter}
      onMouseMove={containerHandlers.onMouseMove}
      onMouseLeave={containerHandlers.onMouseLeave}
      onPointerDown={containerHandlers.onPointerDown}
      onContextMenu={(e) => {
        if (minimized) return;
        e.preventDefault();
        e.stopPropagation();
        if (isFullscreen) return;
        onOpenVoiceContextMenu({
          userId: item.participantId,
          displayName: item.participantName,
          avatarUrl: null,
          isLocal: item.isLocal,
          x: e.clientX,
          y: e.clientY,
        });
      }}
      onClick={() => {
        if (isRecentTouch()) return;
        if (!minimized && isWatching && item.track) {
          onToggleSpotlight(item.key);
        }
      }}
      onDoubleClick={() => {
        if (!minimized && isWatching && item.track) {
          void toggleFullscreen();
        }
      }}
      className={`group relative flex items-center justify-center overflow-hidden rounded-xl border bg-black ${frameSizeClass} ${
        hideCursor ? "cursor-none" : ""
      }`}
    >
      {!isWatching ? (
        <div className="flex flex-col items-center gap-2.5 px-5 pt-7 pb-12 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#251C38] ring-1 ring-purple-500/30">
            {item.source === "screen_share" ? (
              <MonitorPlay className="h-6 w-6 text-[#D946EF]" />
            ) : (
              <Video className="h-6 w-6 text-[#D946EF]" />
            )}
          </div>
          <div>
            <div className="text-sm font-bold text-white">
              {item.participantName}
              {item.isLocal ? " (Bạn)" : ""}
            </div>
            <p className="mt-0.5 text-[11px] text-[#9A8EC2]">
              {item.isLocal
                ? "Bấm để xem trước màn hình bạn đang chia sẻ (tùy chọn để tiết kiệm GPU)."
                : item.source === "screen_share"
                  ? "Đang chia sẻ màn hình trực tiếp"
                  : "Đang bật Camera"}
            </p>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onStartWatching(item.key);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] px-4 py-2 text-xs font-bold text-white shadow-lg shadow-fuchsia-500/20 transition hover:brightness-110"
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Bấm để xem stream</span>
          </button>
        </div>
      ) : !item.track ? (
        <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-[#B4A7D6]">
          <MonitorPlay className="h-6 w-6 text-[#D946EF]" />
          <span>Đang kết nối luồng hình...</span>
        </div>
      ) : (
        <PersistentStreamVideo
          track={item.track}
          streamKey={item.key}
          onVideoRef={handleVideoRef}
          onWatchdogRecover={onWatchdogRecover}
          className={`h-full w-full ${
            item.source === "screen_share" ? "object-contain" : "object-cover"
          }`}
        />
      )}

      {/* Top-left floating HUD overlay */}
      {!minimized && (
        <div
          style={{ background: TOP_HUD_GRADIENT }}
          className={`pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-1.5 px-3 pt-2.5 pb-6 ${transitionClass} ${topHudVisibilityClass}`}
        >
          {item.source === "screen_share" ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-[#EC4899] to-[#D946EF] px-2 py-0.5 text-[10px] font-bold tracking-wide text-white">
              <Monitor className="h-2.5 w-2.5" />
              TRỰC TIẾP
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md bg-[#161122]/90 px-2 py-0.5 text-[10px] font-semibold text-[#E9E3F5] ring-1 ring-purple-500/25">
              <Video className="h-2.5 w-2.5 text-[#23a55a]" />
              CAM
            </span>
          )}
          {displayStatsText && isWatching && (
            <span className="rounded-md bg-[#161122]/90 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#F3E8FF] ring-1 ring-purple-500/25">
              {displayStatsText}
            </span>
          )}
        </div>
      )}

      {/* Bottom floating HUD control bar */}
      {!minimized && (
        <div
          style={{ background: BOTTOM_HUD_GRADIENT }}
          onMouseEnter={controlsHandlers.onMouseEnter}
          onMouseLeave={controlsHandlers.onMouseLeave}
          onPointerDown={(e) => {
            e.stopPropagation();
            controlsHandlers.onPointerDown();
          }}
          onFocusCapture={controlsHandlers.onFocusCapture}
          onBlurCapture={controlsHandlers.onBlurCapture}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className={`absolute inset-x-0 bottom-0 z-20 flex min-w-0 items-center justify-between gap-2 px-3 pt-8 pb-2.5 text-xs ${transitionClass} ${bottomHudVisibilityClass}`}
        >
          <span className="min-w-0 flex-1 truncate font-semibold text-white">
            {item.participantName}
            {item.isLocal ? " (Bạn)" : ""}
          </span>

          <div className="flex shrink-0 items-center gap-1.5">
            {!item.isLocal &&
              item.source === "screen_share" &&
              isWatching &&
              !compact && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onSetStreamVolume(
                        item.participantId,
                        streamVolume === 0 ? 100 : 0,
                      )
                    }
                    title={
                      streamVolume === 0
                        ? "Bật lại tiếng stream"
                        : "Tắt tiếng stream"
                    }
                    className="rounded p-0.5 transition hover:bg-[#251C38]"
                  >
                    {streamVolume === 0 ? (
                      <VolumeX className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#C4B5FD]" />
                    )}
                  </button>
                  <ZephordSlider
                    size="sm"
                    min={0}
                    max={200}
                    value={streamVolume}
                    onChange={(val) =>
                      onSetStreamVolume(item.participantId, val)
                    }
                    title={`Âm lượng stream: ${streamVolume}%`}
                    ariaLabel={`Âm lượng stream của ${item.participantName}`}
                    className="w-16 sm:w-20"
                  />
                  <span
                    className={`w-8 text-right font-mono text-[10px] ${
                      streamVolume > 100
                        ? "font-semibold text-amber-300"
                        : "text-[#C4B5FD]"
                    }`}
                  >
                    {streamVolume}%
                  </span>
                  {streamVolume !== 100 && (
                    <button
                      type="button"
                      title="Đặt lại 100%"
                      onClick={() => onSetStreamVolume(item.participantId, 100)}
                      className="rounded p-0.5 text-[#9A8EC2] hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

            {isWatching && !compact && (
              <>
                <button
                  type="button"
                  onClick={() => onStopWatching(item.key)}
                  title="Ngừng xem luồng này"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[#251C38]/90 px-2 py-1 text-[11px] font-medium text-[#E9E3F5] transition hover:bg-[#342750] hover:text-white"
                >
                  <EyeOff className="h-3 w-3 shrink-0" />
                  <span className={buttonLabelClass}>Ngừng xem</span>
                </button>

                <button
                  type="button"
                  onClick={onToggleLayout}
                  title={
                    layoutMode === "side"
                      ? "Mở rộng toàn khung"
                      : "Chế độ chia đôi với Chat"
                  }
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[#251C38]/90 px-2 py-1 text-[11px] font-medium text-[#E9E3F5] transition hover:bg-[#342750] hover:text-white"
                >
                  <Columns2 className="h-3 w-3 shrink-0" />
                  <span className={buttonLabelClass}>
                    {layoutMode === "side" ? "Toàn khung" : "Chia đôi"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={(e) => void toggleFullscreen(e)}
                  title={isFullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[#251C38]/90 px-2 py-1 text-[11px] font-medium text-[#E9E3F5] transition hover:bg-[#B545F0] hover:text-white"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-3 w-3 shrink-0" />
                  ) : (
                    <Maximize2 className="h-3 w-3 shrink-0" />
                  )}
                  <span className={buttonLabelClass}>
                    {isFullscreen ? "Thu nhỏ" : "Toàn màn hình"}
                  </span>
                </button>
              </>
            )}

            {item.isLocal && item.source === "screen_share" && (
              <button
                type="button"
                onClick={onStopScreenShare}
                title="Dừng chia sẻ màn hình"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-rose-600 px-2 py-1 text-[11px] font-bold text-white shadow-sm transition hover:bg-rose-700"
              >
                <MonitorOff className="h-3 w-3 shrink-0" />
                <span className={buttonLabelClass}>Dừng chia sẻ</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

interface VoiceStageProps {
  layoutMode: "side" | "full";
  minimized?: boolean;
  onToggleLayout: () => void;
  onOpenVoiceChat: () => void;
  isVoiceChatActive: boolean;
  onHideStage: () => void;
  onExpandStage?: () => void;
}

export function VoiceStage({
  layoutMode,
  minimized = false,
  onToggleLayout,
  onOpenVoiceChat,
  isVoiceChatActive,
  onHideStage,
  onExpandStage,
}: VoiceStageProps) {
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const videoTracks = useVoiceStore((s) => s.videoTracks);
  const watchedStreamKeys = useVoiceStore((s) => s.watchedStreamKeys);
  const spotlightTrackKey = useVoiceStore((s) => s.spotlightTrackKey);
  const streamVolumes = useVoiceStore((s) => s.streamVolumes);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const nativeScreenStats = useVoiceStore((s) => s.nativeScreenStats);
  const stopScreenShare = useVoiceStore((s) => s.stopScreenShare);
  const setSpotlightTrackKey = useVoiceStore((s) => s.setSpotlightTrackKey);
  const setStreamVolume = useVoiceStore((s) => s.setStreamVolume);
  const startWatchingStream = useVoiceStore((s) => s.startWatchingStream);
  const stopWatchingStream = useVoiceStore((s) => s.stopWatchingStream);
  const resubscribeStream = useVoiceStore((s) => s.resubscribeStream);
  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const openVoiceContextMenu = useChatStore((s) => s.openVoiceContextMenu);
  const [showSwitchSourceModal, setShowSwitchSourceModal] = useState(false);

  const isTrackWatched = (item: VoiceVideoTrackItem) =>
    item.source === "screen_share"
      ? Boolean(watchedStreamKeys[item.key])
      : !gamingMode || Boolean(watchedStreamKeys[item.key]);

  const spotlightTrack = spotlightTrackKey
    ? videoTracks.find((t) => t.key === spotlightTrackKey) ?? null
    : null;

  const primaryMiniTrack =
    (spotlightTrack && isTrackWatched(spotlightTrack)
      ? spotlightTrack
      : null) ??
    videoTracks.find((t) => t.source === "screen_share" && isTrackWatched(t)) ??
    videoTracks.find((t) => isTrackWatched(t)) ??
    null;

  const handleToggleSpotlight = useCallback(
    (key: string) => {
      setSpotlightTrackKey(spotlightTrackKey === key ? null : key);
    },
    [setSpotlightTrackKey, spotlightTrackKey],
  );

  const handleStopScreenShare = useCallback(() => {
    void stopScreenShare();
  }, [stopScreenShare]);

  const miniHud = useStreamHudVisibility({
    isFullscreen: false,
    enabled: minimized && Boolean(primaryMiniTrack?.track),
    autoHideMs: 2500,
    touchAutoHideMs: 3000,
  });
  const miniHudVisible = !primaryMiniTrack?.track || miniHud.controlsVisible;
  const miniTransitionClass = gamingMode ? "" : "transition-all duration-200";
  const miniStreamVolume = primaryMiniTrack
    ? (streamVolumes[primaryMiniTrack.participantId] ?? 100)
    : 100;

  const compactLabelClass =
    layoutMode === "side" ? "hidden 2xl:inline" : "hidden lg:inline";

  return (
    <section
      onMouseEnter={minimized ? miniHud.containerHandlers.onMouseEnter : undefined}
      onMouseMove={minimized ? miniHud.containerHandlers.onMouseMove : undefined}
      onMouseLeave={minimized ? miniHud.containerHandlers.onMouseLeave : undefined}
      onPointerDown={minimized ? miniHud.containerHandlers.onPointerDown : undefined}
      onDoubleClick={
        minimized && onExpandStage
          ? () => onExpandStage()
          : undefined
      }
      className={
        minimized
          ? "fixed right-4 bottom-4 z-40 aspect-video w-80 overflow-hidden rounded-2xl border border-purple-500/35 bg-black shadow-[0_18px_45px_rgba(0,0,0,0.75)]"
          : `flex min-h-0 min-w-0 flex-1 flex-col bg-[#1a1b1e] ${
              layoutMode === "side" ? "min-w-0" : ""
            }`
      }
    >
      {minimized ? (
        <>
          {/* Mini-player Top Floating HUD Overlay */}
          <div
            style={{ background: TOP_HUD_GRADIENT }}
            onMouseEnter={miniHud.controlsHandlers.onMouseEnter}
            onMouseLeave={miniHud.controlsHandlers.onMouseLeave}
            onPointerDown={(e) => {
              e.stopPropagation();
              miniHud.controlsHandlers.onPointerDown();
            }}
            onFocusCapture={miniHud.controlsHandlers.onFocusCapture}
            onBlurCapture={miniHud.controlsHandlers.onBlurCapture}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 px-3 pt-2 pb-5 ${miniTransitionClass} ${
              miniHudVisible
                ? "pointer-events-auto translate-y-0 opacity-100"
                : "pointer-events-none -translate-y-1 opacity-0"
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-gradient-to-r from-[#EC4899] to-[#D946EF] px-1.5 py-0.5 text-[9px] font-bold text-white">
                TRỰC TIẾP
              </span>
              <span className="truncate text-xs font-semibold text-white">
                {primaryMiniTrack?.participantName ?? activeChannelName ?? "Stream"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {onExpandStage && (
                <button
                  type="button"
                  onClick={onExpandStage}
                  title="Phóng to Sân khấu phát"
                  className="inline-flex items-center gap-1 rounded-md bg-[#251C38]/90 px-2 py-1 text-[10px] font-semibold text-[#E9E3F5] transition hover:bg-[#B545F0] hover:text-white"
                >
                  <Maximize2 className="h-3 w-3" />
                  <span>Phóng to</span>
                </button>
              )}
              {primaryMiniTrack && (
                <button
                  type="button"
                  onClick={() => stopWatchingStream(primaryMiniTrack.key)}
                  title="Ngừng xem stream"
                  className="rounded-md bg-[#251C38]/80 p-1 text-[#C4B5FD] transition hover:bg-rose-500/30 hover:text-rose-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Mini-player Bottom Floating HUD (Stream Volume when watching remote stream) */}
          {primaryMiniTrack &&
            !primaryMiniTrack.isLocal &&
            primaryMiniTrack.source === "screen_share" && (
              <div
                style={{ background: BOTTOM_HUD_GRADIENT }}
                onMouseEnter={miniHud.controlsHandlers.onMouseEnter}
                onMouseLeave={miniHud.controlsHandlers.onMouseLeave}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  miniHud.controlsHandlers.onPointerDown();
                }}
                onFocusCapture={miniHud.controlsHandlers.onFocusCapture}
                onBlurCapture={miniHud.controlsHandlers.onBlurCapture}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`absolute inset-x-0 bottom-0 z-20 flex items-center gap-2 px-3 pt-6 pb-2 ${miniTransitionClass} ${
                  miniHudVisible
                    ? "pointer-events-auto translate-y-0 opacity-100"
                    : "pointer-events-none translate-y-1 opacity-0"
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    setStreamVolume(
                      primaryMiniTrack.participantId,
                      miniStreamVolume === 0 ? 100 : 0,
                    )
                  }
                  title={
                    miniStreamVolume === 0
                      ? "Bật lại tiếng stream"
                      : "Tắt tiếng stream"
                  }
                  className="rounded p-0.5 transition hover:bg-[#251C38]"
                >
                  {miniStreamVolume === 0 ? (
                    <VolumeX className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#C4B5FD]" />
                  )}
                </button>
                <ZephordSlider
                  size="sm"
                  min={0}
                  max={200}
                  value={miniStreamVolume}
                  onChange={(val) =>
                    setStreamVolume(primaryMiniTrack.participantId, val)
                  }
                  title={`Âm lượng stream: ${miniStreamVolume}%`}
                  ariaLabel={`Âm lượng stream của ${primaryMiniTrack.participantName}`}
                  className="min-w-0 flex-1"
                />
                <span className="w-8 shrink-0 text-right font-mono text-[10px] text-[#C4B5FD]">
                  {miniStreamVolume}%
                </span>
              </div>
            )}
        </>
      ) : (
        <div className="flex shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[#26272b] px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-gradient-to-r from-[#EC4899] to-[#D946EF] px-2 py-0.5 text-[10px] font-bold text-white">
              SÂN KHẤU
              <span className={compactLabelClass}> PHÁT</span>
            </span>
            <span className="min-w-0 truncate text-xs font-semibold text-white">
              {activeChannelName ?? "Kênh thoại"}
            </span>
            <span className="hidden shrink-0 text-[11px] text-[#949ba4] xl:inline">
              ({videoTracks.length} luồng)
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {spotlightTrack && (
              <button
                type="button"
                onClick={() => setSpotlightTrackKey(null)}
                title="Xem dạng lưới"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded bg-[#2b2d31] px-2 py-1 text-[11px] font-medium text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
              >
                <span>Lưới</span>
              </button>
            )}
            {isScreenSharing && (
              <>
                <button
                  type="button"
                  onClick={() => setShowSwitchSourceModal(true)}
                  title="Đổi cửa sổ hoặc màn hình đang chia sẻ"
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-purple-500/30 bg-[#251C38] px-2 py-1 text-[11px] font-semibold text-[#E9E3F5] transition hover:border-[#D946EF] hover:bg-[#342750] hover:text-white"
                >
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[#D946EF]" />
                  <span className={compactLabelClass}>Đổi nguồn</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopScreenShare}
                  title="Dừng chia sẻ màn hình"
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-sm transition hover:bg-rose-700"
                >
                  <MonitorOff className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">Dừng</span>
                  <span className={compactLabelClass}> chia sẻ</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onOpenVoiceChat}
              title="Mở chat riêng của phòng thoại này"
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[11px] font-semibold transition ${isVoiceChatActive && layoutMode === "side"
                  ? "bg-[#5865f2] text-white"
                  : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
                }`}
            >
              <MessageSquare className="h-3.5 w-3.5 shrink-0" />
              <span className={compactLabelClass}>Chat phòng</span>
            </button>
            <button
              type="button"
              onClick={onToggleLayout}
              title={
                layoutMode === "side"
                  ? "Mở rộng Sân khấu phát toàn khung"
                  : "Chia đôi xem phát hình và chat phòng"
              }
              className="inline-flex items-center gap-1 whitespace-nowrap rounded bg-[#2b2d31] px-2 py-1 text-[11px] font-medium text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
            >
              <Columns2 className="h-3.5 w-3.5 shrink-0" />
              <span className={compactLabelClass}>
                {layoutMode === "side" ? "Toàn khung" : "Chia đôi"}
              </span>
            </button>
            <button
              type="button"
              onClick={onHideStage}
              title="Thu nhỏ Sân khấu phát (giữ luồng xem ở góc màn hình)"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded bg-[#2b2d31] px-2 py-1 text-[11px] font-medium text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
            >
              <PanelTopClose className="h-3.5 w-3.5 shrink-0" />
              <span className={compactLabelClass}>Thu nhỏ</span>
            </button>
          </div>
        </div>
      )}

      {/* Single Persistent Video Tile Container across Grid / Spotlight / Fullscreen / Mini PiP */}
      <div
        className={
          minimized
            ? "h-full w-full bg-black"
            : "min-h-0 flex-1 overflow-y-auto p-3"
        }
      >
        {videoTracks.length === 0 ? (
          !minimized && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-[#949ba4]">
              <Monitor className="h-8 w-8 text-[#4e5058]" />
              <span>
                Chưa có ai bật Camera hoặc Chia sẻ màn hình trong phòng thoại này.
              </span>
            </div>
          )
        ) : (
          <div
            className={
              minimized
                ? "h-full w-full"
                : spotlightTrack
                  ? "grid h-full grid-cols-[repeat(auto-fill,minmax(192px,1fr))] grid-rows-[minmax(280px,1fr)_auto] gap-2.5"
                  : `grid gap-3 ${videoTracks.length === 1
                    ? "mx-auto max-w-4xl grid-cols-1"
                    : videoTracks.length <= 4
                      ? "grid-cols-1 sm:grid-cols-2"
                      : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
                  }`
            }
          >
            {videoTracks.map((trackItem) => {
              const isSpot = Boolean(
                !minimized && spotlightTrack?.key === trackItem.key,
              );
              const isCompact = Boolean(
                !minimized && spotlightTrack && spotlightTrack.key !== trackItem.key,
              );
              const hiddenInMini = Boolean(
                minimized && primaryMiniTrack?.key !== trackItem.key,
              );

              return (
                <div
                  key={trackItem.key}
                  className={
                    hiddenInMini
                      ? "hidden"
                      : isSpot
                        ? "order-first col-span-full flex h-full min-h-[280px] w-full"
                        : minimized
                          ? "h-full w-full"
                          : ""
                  }
                >
                  <VideoTile
                    item={trackItem}
                    isWatching={isTrackWatched(trackItem)}
                    isSpotlight={isSpot}
                    compact={isCompact}
                    minimized={minimized}
                    gamingMode={gamingMode}
                    layoutMode={layoutMode}
                    streamVolume={streamVolumes[trackItem.participantId] ?? 100}
                    nativeStats={
                      trackItem.isLocal && trackItem.source === "screen_share"
                        ? nativeScreenStats
                        : null
                    }
                    onStartWatching={startWatchingStream}
                    onStopWatching={stopWatchingStream}
                    onWatchdogRecover={resubscribeStream}
                    onToggleSpotlight={handleToggleSpotlight}
                    onSetStreamVolume={setStreamVolume}
                    onToggleLayout={onToggleLayout}
                    onStopScreenShare={handleStopScreenShare}
                    onOpenVoiceContextMenu={openVoiceContextMenu}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>

      {showSwitchSourceModal && (
        <GoLiveModal
          isOpen
          onClose={() => setShowSwitchSourceModal(false)}
        />
      )}
    </section>
  );
}
