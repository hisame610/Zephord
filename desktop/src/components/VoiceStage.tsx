import { memo, useEffect, useRef, useState } from "react";
import {
  Columns2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  MonitorPlay,
  PanelTopClose,
  RotateCcw,
  Video,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useSettingsStore } from "../stores/settingsStore";
import {
  useVoiceStore,
  type VoiceVideoTrackItem,
} from "../stores/voiceStore";

interface VideoTileProps {
  item: VoiceVideoTrackItem;
  isSpotlight: boolean;
  compact?: boolean;
  streamVolume: number;
  gamingMode: boolean;
  onToggleSpotlight: (key: string) => void;
  onSetStreamVolume: (participantId: string, volume: number) => void;
}

const VideoTile = memo(function VideoTile({
  item,
  isSpotlight,
  compact = false,
  streamVolume,
  gamingMode,
  onToggleSpotlight,
  onSetStreamVolume,
}: VideoTileProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [revealedInGaming, setRevealedInGaming] = useState(false);
  const [statsText, setStatsText] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const shouldDecode = !gamingMode || revealedInGaming;

  useEffect(() => {
    if (!shouldDecode) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    item.track.attach(videoEl);
    // Audio playback is handled independently by RemoteAudioController
    videoEl.muted = true;
    videoEl.playsInline = true;

    const updateStats = () => {
      const settings = item.track.mediaStreamTrack?.getSettings();
      const h = videoEl.videoHeight || settings?.height || 0;
      const fps = settings?.frameRate ? Math.round(settings.frameRate) : 0;
      if (h > 0) {
        setStatsText(fps > 0 ? `${h}p ${fps}fps` : `${h}p`);
      }
    };

    updateStats();
    videoEl.addEventListener("loadedmetadata", updateStats);
    videoEl.addEventListener("resize", updateStats);

    return () => {
      videoEl.removeEventListener("loadedmetadata", updateStats);
      videoEl.removeEventListener("resize", updateStats);
      item.track.detach(videoEl);
    };
  }, [item.track, shouldDecode]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

  const toggleFullscreen = async (e: React.MouseEvent) => {
    e.stopPropagation();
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
  };

  return (
    <div
      ref={containerRef}
      onClick={() => {
        if (shouldDecode) {
          onToggleSpotlight(item.key);
        }
      }}
      className={`group relative flex flex-col items-center justify-center overflow-hidden rounded-lg border bg-[#111214] ${
        isSpotlight
          ? "h-full min-h-[260px] w-full border-[#5865f2]"
          : compact
            ? "h-28 w-48 shrink-0 cursor-pointer border-[#2b2d31] hover:border-[#5865f2]"
            : "aspect-video min-h-[180px] w-full cursor-pointer border-[#2b2d31] hover:border-[#5865f2]"
      }`}
    >
      {!shouldDecode ? (
        <div className="flex flex-col items-center gap-2 p-4 text-center">
          {item.source === "screen_share" ? (
            <MonitorPlay className="h-7 w-7 text-[#5865f2]" />
          ) : (
            <Video className="h-7 w-7 text-[#5865f2]" />
          )}
          <div className="text-xs font-semibold text-white">
            {item.participantName}
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRevealedInGaming(true);
            }}
            className="rounded-md bg-[#5865f2] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4752c4]"
          >
            Bấm để xem stream
          </button>
        </div>
      ) : (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full ${
            item.source === "screen_share" ? "object-contain" : "object-cover"
          }`}
        />
      )}

      {/* Top-left badges */}
      <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1.5">
        {item.source === "screen_share" ? (
          <span className="inline-flex items-center gap-1 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
            <Monitor className="h-2.5 w-2.5" />
            LIVE
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded bg-[#1e1f22]/90 px-1.5 py-0.5 text-[10px] font-semibold text-[#dbdee1]">
            <Video className="h-2.5 w-2.5 text-[#23a55a]" />
            CAM
          </span>
        )}
        {statsText && shouldDecode && (
          <span className="rounded bg-[#1e1f22]/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#dbdee1]">
            {statsText}
          </span>
        )}
      </div>

      {/* Top-right fullscreen button */}
      {shouldDecode && (
        <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
          <button
            type="button"
            onClick={(e) => void toggleFullscreen(e)}
            title={isFullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
            className="rounded bg-[#1e1f22]/90 p-1.5 text-[#dbdee1] hover:bg-[#5865f2] hover:text-white"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      )}

      {/* Bottom overlay bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="absolute right-0 bottom-0 left-0 flex flex-wrap items-center justify-between gap-2 bg-[#111214]/85 px-2.5 py-1.5 text-xs"
      >
        <span className="truncate font-semibold text-white">
          {item.participantName}
          {item.isLocal ? " (Bạn)" : ""}
        </span>

        {!item.isLocal && item.source === "screen_share" && !compact && (
          <div className="flex items-center gap-1.5">
            {streamVolume === 0 ? (
              <VolumeX className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#b5bac1]" />
            )}
            <input
              type="range"
              min={0}
              max={200}
              value={streamVolume}
              onChange={(e) =>
                onSetStreamVolume(item.participantId, Number(e.target.value))
              }
              title={`Âm lượng stream: ${streamVolume}%`}
              className="h-1 w-20 cursor-pointer accent-[#5865f2]"
            />
            <span
              className={`w-8 text-right font-mono text-[10px] ${
                streamVolume > 100
                  ? "font-semibold text-amber-300"
                  : "text-[#b5bac1]"
              }`}
            >
              {streamVolume}%
            </span>
            {streamVolume !== 100 && (
              <button
                type="button"
                title="Đặt lại 100%"
                onClick={() => onSetStreamVolume(item.participantId, 100)}
                className="rounded p-0.5 text-[#949ba4] hover:text-white"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

interface VoiceStageProps {
  layoutMode: "side" | "full";
  onToggleLayout: () => void;
  onOpenVoiceChat: () => void;
  isVoiceChatActive: boolean;
  onHideStage: () => void;
}

export function VoiceStage({
  layoutMode,
  onToggleLayout,
  onOpenVoiceChat,
  isVoiceChatActive,
  onHideStage,
}: VoiceStageProps) {
  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const videoTracks = useVoiceStore((s) => s.videoTracks);
  const spotlightTrackKey = useVoiceStore((s) => s.spotlightTrackKey);
  const streamVolumes = useVoiceStore((s) => s.streamVolumes);
  const setSpotlightTrackKey = useVoiceStore((s) => s.setSpotlightTrackKey);
  const setStreamVolume = useVoiceStore((s) => s.setStreamVolume);
  const gamingMode = useSettingsStore((s) => s.gamingMode);

  const spotlightTrack = spotlightTrackKey
    ? videoTracks.find((t) => t.key === spotlightTrackKey) ?? null
    : null;
  const secondaryTracks = spotlightTrack
    ? videoTracks.filter((t) => t.key !== spotlightTrack.key)
    : [];

  const handleToggleSpotlight = (key: string) => {
    setSpotlightTrackKey(spotlightTrackKey === key ? null : key);
  };

  return (
    <section
      className={`flex min-h-0 flex-1 flex-col bg-[#1a1b1e] ${
        layoutMode === "side" ? "min-w-0" : ""
      }`}
    >
      {/* Stage Top Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#26272b] px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            STAGE
          </span>
          <span className="truncate text-xs font-semibold text-white">
            {activeChannelName ?? "Kênh thoại"}
          </span>
          <span className="hidden text-[11px] text-[#949ba4] sm:inline">
            ({videoTracks.length} luồng video)
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {spotlightTrack && (
            <button
              type="button"
              onClick={() => setSpotlightTrackKey(null)}
              className="rounded bg-[#2b2d31] px-2.5 py-1 text-[11px] font-medium text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
            >
              Xem dạng lưới
            </button>
          )}
          <button
            type="button"
            onClick={onOpenVoiceChat}
            title="Mở chat riêng của phòng Voice này"
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold transition ${
              isVoiceChatActive && layoutMode === "side"
                ? "bg-[#5865f2] text-white"
                : "bg-[#2b2d31] text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Chat phòng</span>
          </button>
          <button
            type="button"
            onClick={onToggleLayout}
            title={
              layoutMode === "side"
                ? "Mở rộng Stage toàn khung"
                : "Chia đôi xem Stream + Chat phòng"
            }
            className="inline-flex items-center gap-1 rounded bg-[#2b2d31] px-2.5 py-1 text-[11px] font-medium text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span>
              {layoutMode === "side" ? "Toàn khung" : "Chia đôi (Split View)"}
            </span>
          </button>
          <button
            type="button"
            onClick={onHideStage}
            title="Ẩn Voice Stage (vẫn giữ Voice)"
            className="inline-flex items-center gap-1 rounded bg-[#2b2d31] px-2.5 py-1 text-[11px] font-medium text-[#dbdee1] hover:bg-[#383a40] hover:text-white"
          >
            <PanelTopClose className="h-3.5 w-3.5" />
            <span>Ẩn Stage</span>
          </button>
        </div>
      </div>

      {/* Stage Video Content */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {videoTracks.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-[#949ba4]">
            <Monitor className="h-8 w-8 text-[#4e5058]" />
            <span>
              Chưa có ai bật Camera hoặc Chia sẻ màn hình trong phòng Voice này.
            </span>
          </div>
        ) : spotlightTrack ? (
          <div className="flex h-full flex-col gap-2.5">
            <div className="min-h-0 flex-1">
              <VideoTile
                item={spotlightTrack}
                isSpotlight
                streamVolume={
                  streamVolumes[spotlightTrack.participantId] ?? 100
                }
                gamingMode={gamingMode}
                onToggleSpotlight={handleToggleSpotlight}
                onSetStreamVolume={setStreamVolume}
              />
            </div>

            {secondaryTracks.length > 0 && (
              <div className="flex shrink-0 gap-2 overflow-x-auto pb-1">
                {secondaryTracks.map((trackItem) => (
                  <VideoTile
                    key={trackItem.key}
                    item={trackItem}
                    isSpotlight={false}
                    compact
                    streamVolume={
                      streamVolumes[trackItem.participantId] ?? 100
                    }
                    gamingMode={gamingMode}
                    onToggleSpotlight={handleToggleSpotlight}
                    onSetStreamVolume={setStreamVolume}
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            className={`grid gap-3 ${
              videoTracks.length === 1
                ? "mx-auto max-w-4xl grid-cols-1"
                : videoTracks.length <= 4
                  ? "grid-cols-1 sm:grid-cols-2"
                  : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
            }`}
          >
            {videoTracks.map((trackItem) => (
              <VideoTile
                key={trackItem.key}
                item={trackItem}
                isSpotlight={false}
                streamVolume={streamVolumes[trackItem.participantId] ?? 100}
                gamingMode={gamingMode}
                onToggleSpotlight={handleToggleSpotlight}
                onSetStreamVolume={setStreamVolume}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
