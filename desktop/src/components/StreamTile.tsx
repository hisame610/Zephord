import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  EyeOff,
  Grid2x2,
  Maximize2,
  Minimize2,
  Monitor,
  MonitorPlay,
  Pin,
  RotateCcw,
  Video,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { isAppBackgroundPaused, subscribeAppPower } from "../lib/appPower";
import { useStreamHudVisibility } from "../hooks/useStreamHudVisibility";
import { type VoiceContextMenuState } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import {
  useVoiceStore,
  type VoiceVideoTrackItem,
} from "../stores/voiceStore";
import type { NativeScreenStats } from "../types/api";
import { PersistentStreamVideo } from "./PersistentStreamVideo";
import { ZephordSlider } from "./ui/ZephordSlider";

export interface StreamTileProps {
  item: VoiceVideoTrackItem;
  watchedCount: number;
  isSpotlight: boolean;
  compact?: boolean;
  nativeStats?: NativeScreenStats | null;
  onPinSpotlight?: (streamId: string) => void;
  onBackToGrid?: () => void;
  onOpenVoiceContextMenu?: (menu: VoiceContextMenuState) => void;
}

const TOP_HUD_GRADIENT =
  "linear-gradient(180deg, rgba(13, 9, 24, 0.82) 0%, rgba(13, 9, 24, 0) 100%)";
const BOTTOM_HUD_GRADIENT =
  "linear-gradient(0deg, rgba(13, 9, 24, 0.92) 0%, rgba(13, 9, 24, 0.52) 65%, rgba(13, 9, 24, 0) 100%)";

function formatVideoCodecLabel(mimeType?: string): string | null {
  if (!mimeType) return null;
  const raw = mimeType.replace(/^video\//i, "").trim().toUpperCase();
  if (!raw) return null;
  if (raw === "H264") return "H.264";
  if (raw === "H265" || raw === "HEVC") return "H.265";
  return raw;
}

export const StreamTile = memo(function StreamTile({
  item,
  watchedCount,
  isSpotlight,
  compact = false,
  nativeStats = null,
  onPinSpotlight,
  onBackToGrid,
  onOpenVoiceContextMenu,
}: StreamTileProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [statsText, setStatsText] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const streamId = item.key;
  const audioState = useVoiceStore((s) => s.streamAudioById[streamId]);
  const unwatchStream = useVoiceStore((s) => s.unwatchStream);
  const setStreamMuted = useVoiceStore((s) => s.setStreamMuted);
  const setStreamVolume = useVoiceStore((s) => s.setStreamVolume);
  const resubscribeStream = useVoiceStore((s) => s.resubscribeStream);
  const gamingMode = useSettingsStore((s) => s.gamingMode);

  const volumePercent = audioState
    ? Math.max(0, Math.min(200, Math.round(audioState.volume * 100)))
    : 100;
  const isAudioMuted = Boolean(audioState?.muted) || volumePercent === 0;
  const isRemoteScreen = !item.isLocal && item.source === "screen_share";

  const {
    controlsVisible,
    hideCursor,
    containerHandlers,
    controlsHandlers,
  } = useStreamHudVisibility({
    isFullscreen,
    enabled: Boolean(item.track),
    autoHideMs: 2500,
    touchAutoHideMs: 3000,
  });

  const handleVideoRef = useCallback((el: HTMLVideoElement | null) => {
    videoElRef.current = el;
  }, []);

  useEffect(() => {
    const track = item.track;
    if (!track) {
      setStatsText(null);
      return;
    }

    let disposed = false;

    const updateFallbackStats = () => {
      const settings = track.mediaStreamTrack?.getSettings();
      const h = videoElRef.current?.videoHeight || settings?.height || 0;
      const fps = settings?.frameRate ? Math.round(settings.frameRate) : 0;
      if (h > 0) {
        setStatsText(fps > 0 ? `${h}p · ${fps} FPS` : `${h}p`);
      }
    };

    const pollWebRtcStats = async () => {
      if (disposed || typeof track.getRTCStatsReport !== "function") {
        updateFallbackStats();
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

        const parts: string[] = [];
        if (height > 0) parts.push(`${height}p`);
        if (fps > 0) parts.push(`${fps} FPS`);
        if (codecLabel) parts.push(codecLabel);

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
  }, [item.track, item.isLocal]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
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

  const handleToggleAudioMute = useCallback(() => {
    if (isAudioMuted) {
      if (volumePercent === 0) {
        setStreamVolume(streamId, 100);
      } else {
        setStreamMuted(streamId, false);
      }
    } else {
      setStreamMuted(streamId, true);
    }
  }, [isAudioMuted, setStreamMuted, setStreamVolume, streamId, volumePercent]);

  const handleDoubleClick = useCallback(() => {
    if (!item.track) return;
    if (watchedCount >= 2 && !isFullscreen) {
      if (isSpotlight && onBackToGrid) {
        onBackToGrid();
        return;
      }
      if (!isSpotlight && onPinSpotlight) {
        onPinSpotlight(streamId);
        return;
      }
    }
    void toggleFullscreen();
  }, [
    isFullscreen,
    isSpotlight,
    item.track,
    onBackToGrid,
    onPinSpotlight,
    streamId,
    toggleFullscreen,
    watchedCount,
  ]);

  const sentFps = nativeStats ? (nativeStats.sent_fps ?? nativeStats.fps) : 0;
  const displayStatsText =
    item.isLocal &&
    item.source === "screen_share" &&
    nativeStats &&
    nativeStats.height > 0
      ? `${nativeStats.height}p · ${sentFps} FPS`
      : statsText;

  const hudVisible = !item.track || controlsVisible;
  const transitionClass = gamingMode ? "" : "transition-all duration-200";
  const topHudVisibilityClass = hudVisible
    ? "opacity-100 pointer-events-auto translate-y-0"
    : "opacity-0 pointer-events-none -translate-y-1";
  const bottomHudVisibilityClass = hudVisible
    ? "opacity-100 pointer-events-auto translate-y-0"
    : "opacity-0 pointer-events-none translate-y-1";

  return (
    <div
      ref={containerRef}
      data-zephord-context="voice-participant"
      onMouseEnter={containerHandlers.onMouseEnter}
      onMouseMove={containerHandlers.onMouseMove}
      onMouseLeave={containerHandlers.onMouseLeave}
      onPointerDown={containerHandlers.onPointerDown}
      onDoubleClick={handleDoubleClick}
      onContextMenu={(e) => {
        if (!onOpenVoiceContextMenu || isFullscreen) return;
        e.preventDefault();
        e.stopPropagation();
        onOpenVoiceContextMenu({
          userId: item.participantId,
          displayName: item.participantName,
          avatarUrl: null,
          isLocal: item.isLocal,
          x: e.clientX,
          y: e.clientY,
        });
      }}
      className={`relative w-full h-full min-h-0 min-w-0 rounded-xl overflow-hidden bg-black border select-none ${
        isFullscreen
          ? "border-0 rounded-none"
          : isSpotlight && watchedCount >= 2
            ? "border-[#D946EF]/70"
            : "border-purple-500/25 hover:border-purple-400/50"
      } ${hideCursor ? "cursor-none" : ""}`}
    >
      {!item.track ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-[#B4A7D6]">
          <MonitorPlay className="h-6 w-6 text-[#D946EF]" />
          <span>Đang kết nối luồng hình...</span>
        </div>
      ) : (
        <PersistentStreamVideo
          track={item.track}
          streamKey={streamId}
          onVideoRef={handleVideoRef}
          onWatchdogRecover={resubscribeStream}
          className={
            item.source === "screen_share"
              ? "w-full h-full object-contain block"
              : "w-full h-full object-cover block"
          }
        />
      )}

      {/* Subtle muted indicator when HUD is hidden */}
      {isRemoteScreen && isAudioMuted && !hudVisible && (
        <div
          title="Luồng này đang tắt tiếng"
          className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1 rounded-full bg-[#161122]/80 px-1.5 py-1 text-rose-300/80 ring-1 ring-purple-500/20"
        >
          <VolumeX className="h-3 w-3" />
        </div>
      )}

      {/* Top HUD: Left (TRỰC TIẾP + Name + Resolution/FPS) & Right (Spotlight/Grid, Fullscreen, Close) */}
      <div
        style={{ background: TOP_HUD_GRADIENT }}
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
        className={`absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 px-2.5 pt-2 pb-6 ${transitionClass} ${topHudVisibilityClass}`}
      >
        {/* Top-left */}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {item.source === "screen_share" ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gradient-to-r from-[#EC4899] to-[#D946EF] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
              <Monitor className="h-2.5 w-2.5" />
              TRỰC TIẾP
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#161122]/90 px-1.5 py-0.5 text-[10px] font-semibold text-[#E9E3F5] ring-1 ring-purple-500/25">
              <Video className="h-2.5 w-2.5 text-[#23a55a]" />
              CAM
            </span>
          )}

          <span className="max-w-[160px] truncate rounded-md bg-[#161122]/85 px-1.5 py-0.5 text-[11px] font-semibold text-white ring-1 ring-purple-500/20">
            {item.participantName}
            {item.isLocal ? " (Bạn)" : ""}
          </span>

          {displayStatsText && !compact && (
            <span className="rounded-md bg-[#161122]/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#F3E8FF] ring-1 ring-purple-500/20">
              {displayStatsText}
            </span>
          )}
        </div>

        {/* Top-right */}
        <div className="flex shrink-0 items-center gap-1">
          {watchedCount >= 2 &&
            !isFullscreen &&
            (isSpotlight ? onBackToGrid : onPinSpotlight) && (
              <button
                type="button"
                onClick={() =>
                  isSpotlight ? onBackToGrid?.() : onPinSpotlight?.(streamId)
                }
              title={
                isSpotlight
                  ? "Thu về lưới đều"
                  : "Phóng to làm màn hình chính"
              }
              className="inline-flex items-center gap-1 rounded-md bg-[#251C38]/95 px-2 py-1 text-[10px] font-semibold text-[#E9E3F5] ring-1 ring-purple-500/30 transition hover:bg-[#8B3DFF] hover:text-white"
            >
              {isSpotlight ? (
                <>
                  <Grid2x2 className="h-3 w-3 shrink-0" />
                  {!compact && <span>Thu về lưới</span>}
                </>
              ) : (
                <>
                  <Pin className="h-3 w-3 shrink-0" />
                  {!compact && <span>Phóng to</span>}
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={(e) => void toggleFullscreen(e)}
            title={isFullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
            className="inline-flex items-center gap-1 rounded-md bg-[#251C38]/95 p-1.5 text-[10px] font-semibold text-[#E9E3F5] ring-1 ring-purple-500/30 transition hover:bg-[#B545F0] hover:text-white"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3 w-3" />
            ) : (
              <Maximize2 className="h-3 w-3" />
            )}
          </button>

          <button
            type="button"
            onClick={() => unwatchStream(streamId)}
            title="Ngừng xem luồng này"
            className="inline-flex items-center justify-center rounded-md bg-[#251C38]/95 p-1.5 text-[#C4B5FD] ring-1 ring-purple-500/30 transition hover:bg-rose-600 hover:text-white"
          >
            {compact ? <EyeOff className="h-3 w-3" /> : <X className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {/* Bottom HUD: Audio controls (only for other people's streams) */}
      {isRemoteScreen && (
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
          className={`absolute inset-x-0 bottom-0 z-20 flex items-center justify-between gap-2 px-2.5 pt-6 pb-2 text-xs ${transitionClass} ${bottomHudVisibilityClass}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleAudioMute}
              title={
                isAudioMuted ? "Bật tiếng luồng này" : "Tắt tiếng luồng này"
              }
              className={`inline-flex shrink-0 items-center gap-1 rounded-md p-1 transition ${
                isAudioMuted
                  ? "bg-rose-500/25 text-rose-300 ring-1 ring-rose-400/40 hover:bg-rose-500/40"
                  : "bg-[#251C38]/90 text-[#C4B5FD] hover:bg-[#342750] hover:text-white"
              }`}
            >
              {isAudioMuted ? (
                <VolumeX className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>

            <ZephordSlider
              size="sm"
              min={0}
              max={200}
              value={isAudioMuted ? 0 : volumePercent}
              onChange={(val) => setStreamVolume(streamId, val)}
              title={`Âm lượng luồng: ${isAudioMuted ? 0 : volumePercent}%`}
              ariaLabel={`Âm lượng luồng của ${item.participantName}`}
              className="min-w-0 flex-1 max-w-[140px]"
            />

            <span
              className={`w-8 shrink-0 text-right font-mono text-[10px] ${
                !isAudioMuted && volumePercent > 100
                  ? "font-semibold text-amber-300"
                  : isAudioMuted
                    ? "text-rose-300"
                    : "text-[#C4B5FD]"
              }`}
            >
              {isAudioMuted ? "0%" : `${volumePercent}%`}
            </span>

            {!isAudioMuted && volumePercent !== 100 && !compact && (
              <button
                type="button"
                title="Đặt lại 100%"
                onClick={() => setStreamVolume(streamId, 100)}
                className="rounded p-0.5 text-[#9A8EC2] transition hover:text-white"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
