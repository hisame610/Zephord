import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import {
  Columns2,
  Eye,
  Grid2x2,
  HeadphoneOff,
  Headphones,
  LayoutPanelLeft,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  MonitorPlay,
  PanelTopClose,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useStreamHudVisibility } from "../hooks/useStreamHudVisibility";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import {
  useVoiceStore,
  type VoiceVideoTrackItem,
} from "../stores/voiceStore";
import type { ServerMember } from "../types/api";
import { Avatar } from "./Avatar";
import { PersistentStreamVideo } from "./PersistentStreamVideo";
import { StreamTile } from "./StreamTile";
import { ZephordSlider } from "./ui/ZephordSlider";

const GoLiveModal = lazy(() =>
  import("./GoLiveModal").then((m) => ({ default: m.GoLiveModal })),
);

interface VoiceStageProps {
  layoutMode: "side" | "full";
  minimized?: boolean;
  onToggleLayout: () => void;
  onOpenVoiceChat: () => void;
  isVoiceChatActive: boolean;
  onHideStage: () => void;
  onExpandStage?: () => void;
}

const EMPTY_MEMBERS: ServerMember[] = [];
const TOP_HUD_GRADIENT =
  "linear-gradient(180deg, rgba(13, 9, 24, 0.82) 0%, rgba(13, 9, 24, 0) 100%)";
const BOTTOM_HUD_GRADIENT =
  "linear-gradient(0deg, rgba(13, 9, 24, 0.92) 0%, rgba(13, 9, 24, 0.52) 65%, rgba(13, 9, 24, 0) 100%)";

export function VoiceStage({
  layoutMode,
  minimized = false,
  onToggleLayout,
  onOpenVoiceChat,
  isVoiceChatActive,
  onHideStage,
  onExpandStage,
}: VoiceStageProps) {
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const currentUserAvatarUrl = useAuthStore((s) => s.user?.avatar_url ?? null);

  const activeServerId = useChatStore((s) => s.activeServerId);
  const membersByServer = useChatStore((s) => s.membersByServer);
  const openVoiceContextMenu = useChatStore((s) => s.openVoiceContextMenu);

  const activeChannelName = useVoiceStore((s) => s.activeChannelName);
  const participants = useVoiceStore((s) => s.participants);
  const videoTracks = useVoiceStore((s) => s.videoTracks);
  const watchedStreamIds = useVoiceStore((s) => s.watchedStreamIds);
  const streamLayoutMode = useVoiceStore((s) => s.streamLayoutMode);
  const spotlightStreamId = useVoiceStore((s) => s.spotlightStreamId);
  const streamAudioById = useVoiceStore((s) => s.streamAudioById);
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const canStream = useVoiceStore((s) => s.canStream);
  const nativeScreenStats = useVoiceStore((s) => s.nativeScreenStats);
  const streamNotice = useVoiceStore((s) => s.streamNotice);

  const watchStream = useVoiceStore((s) => s.watchStream);
  const unwatchStream = useVoiceStore((s) => s.unwatchStream);
  const toggleWatchStream = useVoiceStore((s) => s.toggleWatchStream);
  const unwatchAllStreams = useVoiceStore((s) => s.unwatchAllStreams);
  const setStreamLayoutMode = useVoiceStore((s) => s.setStreamLayoutMode);
  const setSpotlightStreamId = useVoiceStore((s) => s.setSpotlightStreamId);
  const setStreamVolume = useVoiceStore((s) => s.setStreamVolume);
  const setStreamMuted = useVoiceStore((s) => s.setStreamMuted);
  const toggleMute = useVoiceStore((s) => s.toggleMute);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);
  const stopScreenShare = useVoiceStore((s) => s.stopScreenShare);
  const resubscribeStream = useVoiceStore((s) => s.resubscribeStream);
  const clearStreamNotice = useVoiceStore((s) => s.clearStreamNotice);

  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const localMutedUsers = useSettingsStore((s) => s.localMutedUsers);
  const userVolumes = useSettingsStore((s) => s.userVolumes);

  const [showGoLiveModal, setShowGoLiveModal] = useState(false);

  const memberAvatarMap = useMemo(() => {
    const list = activeServerId
      ? (membersByServer[activeServerId] ?? EMPTY_MEMBERS)
      : EMPTY_MEMBERS;
    const map = new Map<string, string | null>();
    for (const m of list) {
      map.set(m.user_id, m.avatar_url ?? null);
    }
    if (currentUserId && currentUserAvatarUrl) {
      map.set(currentUserId, currentUserAvatarUrl);
    }
    return map;
  }, [activeServerId, membersByServer, currentUserId, currentUserAvatarUrl]);

  const trackByKey = useMemo(() => {
    const map = new Map<string, VoiceVideoTrackItem>();
    for (const t of videoTracks) {
      map.set(t.key, t);
    }
    return map;
  }, [videoTracks]);

  const screenTracks = useMemo(
    () => videoTracks.filter((t) => t.source === "screen_share"),
    [videoTracks],
  );

  const watchedTracks = useMemo(() => {
    const list: VoiceVideoTrackItem[] = [];
    for (const id of watchedStreamIds) {
      const found = trackByKey.get(id);
      if (found) list.push(found);
    }
    return list;
  }, [watchedStreamIds, trackByKey]);

  const effectiveSpotlightTrack = useMemo(() => {
    if (watchedTracks.length === 0) return null;
    if (spotlightStreamId) {
      const found = watchedTracks.find((t) => t.key === spotlightStreamId);
      if (found) return found;
    }
    return watchedTracks[0] ?? null;
  }, [watchedTracks, spotlightStreamId]);

  const secondaryTracks = useMemo(() => {
    if (!effectiveSpotlightTrack) return [];
    return watchedTracks.filter((t) => t.key !== effectiveSpotlightTrack.key);
  }, [watchedTracks, effectiveSpotlightTrack]);

  const primaryMiniTrack = effectiveSpotlightTrack;

  const handlePinSpotlight = useCallback(
    (streamId: string) => {
      setSpotlightStreamId(streamId);
      setStreamLayoutMode("spotlight");
    },
    [setSpotlightStreamId, setStreamLayoutMode],
  );

  const handleBackToGrid = useCallback(() => {
    setStreamLayoutMode("grid");
  }, [setStreamLayoutMode]);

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
  const miniAudioState = primaryMiniTrack
    ? streamAudioById[primaryMiniTrack.key]
    : undefined;
  const miniVolumePercent = miniAudioState
    ? Math.max(0, Math.min(200, Math.round(miniAudioState.volume * 100)))
    : 100;
  const miniIsMuted = Boolean(miniAudioState?.muted) || miniVolumePercent === 0;

  const compactLabelClass =
    layoutMode === "side" ? "hidden 2xl:inline" : "hidden lg:inline";

  if (minimized) {
    return (
      <section
        onMouseEnter={miniHud.containerHandlers.onMouseEnter}
        onMouseMove={miniHud.containerHandlers.onMouseMove}
        onMouseLeave={miniHud.containerHandlers.onMouseLeave}
        onPointerDown={miniHud.containerHandlers.onPointerDown}
        onDoubleClick={onExpandStage ? () => onExpandStage() : undefined}
        className="fixed right-4 bottom-4 z-40 aspect-video w-80 overflow-hidden rounded-2xl border border-purple-500/35 bg-black shadow-[0_18px_45px_rgba(0,0,0,0.75)]"
      >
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
                className="inline-flex items-center gap-1 rounded-md bg-[#251C38]/95 px-2 py-1 text-[10px] font-semibold text-[#E9E3F5] transition hover:bg-[#B545F0] hover:text-white"
              >
                <Maximize2 className="h-3 w-3" />
                <span>Phóng to</span>
              </button>
            )}
            {primaryMiniTrack && (
              <button
                type="button"
                onClick={() => unwatchStream(primaryMiniTrack.key)}
                title="Ngừng xem luồng này"
                className="rounded-md bg-[#251C38]/90 p-1 text-[#C4B5FD] transition hover:bg-rose-500/30 hover:text-rose-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Mini-player Bottom Floating HUD */}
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
                onClick={() => {
                  if (miniIsMuted) {
                    if (miniVolumePercent === 0) {
                      setStreamVolume(primaryMiniTrack.key, 100);
                    } else {
                      setStreamMuted(primaryMiniTrack.key, false);
                    }
                  } else {
                    setStreamMuted(primaryMiniTrack.key, true);
                  }
                }}
                title={
                  miniIsMuted ? "Bật tiếng luồng này" : "Tắt tiếng luồng này"
                }
                className="rounded p-0.5 transition hover:bg-[#251C38]"
              >
                {miniIsMuted ? (
                  <VolumeX className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#C4B5FD]" />
                )}
              </button>
              <ZephordSlider
                size="sm"
                min={0}
                max={200}
                value={miniIsMuted ? 0 : miniVolumePercent}
                onChange={(val) => setStreamVolume(primaryMiniTrack.key, val)}
                title={`Âm lượng luồng: ${miniIsMuted ? 0 : miniVolumePercent}%`}
                ariaLabel={`Âm lượng luồng của ${primaryMiniTrack.participantName}`}
                className="min-w-0 flex-1"
              />
              <span className="w-8 shrink-0 text-right font-mono text-[10px] text-[#C4B5FD]">
                {miniIsMuted ? "0%" : `${miniVolumePercent}%`}
              </span>
            </div>
          )}

        <div className="h-full w-full min-h-0 min-w-0 overflow-hidden bg-black">
          {primaryMiniTrack?.track ? (
            <PersistentStreamVideo
              track={primaryMiniTrack.track}
              streamKey={primaryMiniTrack.key}
              onWatchdogRecover={resubscribeStream}
              className="block h-full w-full object-contain"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-[#B4A7D6]">
              <MonitorPlay className="h-6 w-6 text-[#D946EF]" />
              <span>Đang kết nối luồng hình...</span>
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#120D1D] text-white">
      {/* Stage Top Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-purple-500/20 bg-[#181226] px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-gradient-to-r from-[#EC4899] to-[#D946EF] px-2 py-0.5 text-[10px] font-bold text-white">
            SÂN KHẤU
            <span className={compactLabelClass}> PHÁT</span>
          </span>
          <span className="min-w-0 truncate text-xs font-semibold text-white">
            {activeChannelName ?? "Kênh thoại"}
          </span>
          {screenTracks.length > 0 && (
            <span className="hidden shrink-0 text-[11px] text-[#B4A7D6] xl:inline">
              · {screenTracks.length} luồng đang phát
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onOpenVoiceChat}
            title="Mở chat riêng của phòng thoại này"
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-semibold transition ${
              isVoiceChatActive && layoutMode === "side"
                ? "bg-[#8B3DFF] text-white"
                : "bg-[#251C38] text-[#E9E3F5] hover:bg-[#342750] hover:text-white"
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
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-[#251C38] px-2 py-1 text-[11px] font-medium text-[#E9E3F5] transition hover:bg-[#342750] hover:text-white"
          >
            <Columns2 className="h-3.5 w-3.5 shrink-0" />
            <span className={compactLabelClass}>
              {layoutMode === "side" ? "Toàn khung" : "Chia đôi"}
            </span>
          </button>
          <button
            type="button"
            onClick={onHideStage}
            title="Thu nhỏ Sân khấu phát"
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-[#251C38] px-2 py-1 text-[11px] font-medium text-[#E9E3F5] transition hover:bg-[#342750] hover:text-white"
          >
            <PanelTopClose className="h-3.5 w-3.5 shrink-0" />
            <span className={compactLabelClass}>Thu nhỏ</span>
          </button>
        </div>
      </div>

      {streamNotice && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
          <span className="min-w-0 truncate">{streamNotice}</span>
          <button
            type="button"
            onClick={clearStreamNotice}
            title="Đóng thông báo"
            className="shrink-0 rounded p-0.5 text-amber-200/80 transition hover:bg-amber-500/20 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Quick-select TRỰC TIẾP stream bar (only shown when >= 1 screen share is active) */}
      {screenTracks.length >= 1 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-purple-500/20 bg-[#151022] px-3 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
            {screenTracks.map((track) => {
              const isWatched = watchedStreamIds.includes(track.key);
              const avatarUrl = memberAvatarMap.get(track.participantId) ?? null;
              return (
                <button
                  key={track.key}
                  type="button"
                  onClick={() => toggleWatchStream(track.key)}
                  title={
                    isWatched
                      ? `Bấm để ngừng xem luồng của ${track.participantName}`
                      : `Bấm để xem luồng của ${track.participantName}`
                  }
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-xs font-medium transition ${
                    isWatched
                      ? "border-[#D946EF] bg-[#2B1B42] text-white shadow-sm shadow-fuchsia-500/20"
                      : "border-purple-500/25 bg-[#1D162D] text-[#C4B5FD] hover:border-purple-400/60 hover:text-white"
                  }`}
                >
                  <Avatar
                    name={track.participantName}
                    avatarUrl={avatarUrl}
                    size="xs"
                  />
                  <span className="max-w-[110px] truncate">
                    {track.participantName}
                    {track.isLocal ? " (Bạn)" : ""}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded bg-rose-600/90 px-1 py-0.5 text-[9px] font-bold leading-none text-white">
                    <span className="h-1.5 w-1.5 rounded-full bg-white" />
                    TRỰC TIẾP
                  </span>
                  {isWatched && (
                    <Eye className="h-3.5 w-3.5 shrink-0 text-[#EC4899]" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded-md bg-[#221936] px-2 py-1 text-[11px] font-semibold text-[#E9E3F5] ring-1 ring-purple-500/25">
              Đang xem {watchedTracks.length}/4
            </span>

            {watchedTracks.length >= 2 && (
              <div className="flex items-center rounded-md bg-[#1D162D] p-0.5 ring-1 ring-purple-500/25">
                <button
                  type="button"
                  onClick={() => setStreamLayoutMode("grid")}
                  title="Bố cục Lưới đều"
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                    streamLayoutMode === "grid"
                      ? "bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] text-white"
                      : "text-[#B4A7D6] hover:text-white"
                  }`}
                >
                  <Grid2x2 className="h-3 w-3" />
                  <span className="hidden sm:inline">Lưới đều</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStreamLayoutMode("spotlight")}
                  title="Bố cục 1 Chính + Phụ"
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                    streamLayoutMode === "spotlight"
                      ? "bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] text-white"
                      : "text-[#B4A7D6] hover:text-white"
                  }`}
                >
                  <LayoutPanelLeft className="h-3 w-3" />
                  <span className="hidden sm:inline">1 Chính + Phụ</span>
                </button>
              </div>
            )}

            {watchedTracks.length >= 1 && (
              <button
                type="button"
                onClick={unwatchAllStreams}
                title="Đóng tất cả luồng đang xem"
                className="inline-flex items-center gap-1 rounded-md bg-[#251C38] px-2 py-1 text-[11px] font-medium text-[#E9E3F5] ring-1 ring-purple-500/25 transition hover:bg-rose-600 hover:text-white"
              >
                <X className="h-3 w-3" />
                <span className="hidden sm:inline">Đóng hết</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Stage Area */}
      <div className="flex-1 min-h-0 min-w-0 w-full p-2 overflow-hidden">
        {watchedTracks.length === 0 ? (
          /* Voice Channel Member Cards Stage */
          <div className="flex h-full min-h-0 w-full flex-col items-center justify-center overflow-y-auto p-2">
            {participants.length === 0 ? (
              <div className="flex flex-col items-center gap-2 text-center text-xs text-[#9A8EC2]">
                <Monitor className="h-8 w-8 text-[#5A4B81]" />
                <span>Đang kết nối phòng thoại...</span>
              </div>
            ) : (
              <div className="grid w-full max-w-5xl grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {participants.map((member) => {
                  const avatarUrl = memberAvatarMap.get(member.identity) ?? null;
                  const memberScreenTrack = screenTracks.find(
                    (t) => t.participantId === member.identity,
                  );
                  const isLocallyMuted =
                    !member.isLocal &&
                    (Boolean(localMutedUsers[member.identity]) ||
                      (userVolumes[member.identity] ?? 100) === 0);

                  return (
                    <div
                      key={member.identity}
                      data-zephord-context="voice-participant"
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openVoiceContextMenu({
                          userId: member.identity,
                          displayName: member.name,
                          avatarUrl,
                          isLocal: member.isLocal,
                          x: e.clientX,
                          y: e.clientY,
                        });
                      }}
                      className={`relative flex flex-col items-center justify-center gap-3 rounded-2xl border bg-[#1B142B] p-5 transition ${
                        member.isSpeaking
                          ? "zp-speaking-ring border-[#23a55a]"
                          : "border-purple-500/20 hover:border-purple-400/45"
                      }`}
                    >
                      {memberScreenTrack && (
                        <span className="absolute top-3 left-3 inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-[#EC4899] to-[#D946EF] px-2 py-0.5 text-[10px] font-bold text-white">
                          <Monitor className="h-2.5 w-2.5" />
                          TRỰC TIẾP
                        </span>
                      )}

                      <div className="absolute top-3 right-3 flex items-center gap-1">
                        {isLocallyMuted && (
                          <span
                            title="Bạn đang tắt tiếng người này"
                            className="rounded-md bg-[#251C38] p-1 text-pink-300"
                          >
                            <VolumeX className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {member.isMuted && (
                          <span
                            title="Đang tắt micro"
                            className="rounded-md bg-[#251C38] p-1 text-rose-400"
                          >
                            <MicOff className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </div>

                      <Avatar
                        name={member.name}
                        avatarUrl={avatarUrl}
                        size="lg"
                        speaking={member.isSpeaking}
                        ringOffsetClass="ring-offset-[#1B142B]"
                      />

                      <div className="text-center">
                        <div className="text-sm font-bold text-white">
                          {member.name}
                          {member.isLocal ? " (Bạn)" : ""}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#9A8EC2]">
                          {memberScreenTrack
                            ? member.isLocal
                              ? "Đang chia sẻ màn hình"
                              : "Đang phát trực tiếp"
                            : member.isSpeaking
                              ? "Đang nói"
                              : "Trong kênh thoại"}
                        </div>
                      </div>

                      {memberScreenTrack && (
                        <button
                          type="button"
                          onClick={() => watchStream(memberScreenTrack.key)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] px-4 py-2 text-xs font-bold text-white shadow-md shadow-fuchsia-500/20 transition hover:brightness-110"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Xem trực tiếp</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : watchedTracks.length === 1 ? (
          /* 1 Stream: Full Stage */
          <div className="h-full w-full min-h-0 min-w-0">
            <StreamTile
              item={watchedTracks[0]}
              watchedCount={1}
              isSpotlight={false}
              nativeStats={
                watchedTracks[0].isLocal &&
                watchedTracks[0].source === "screen_share"
                  ? nativeScreenStats
                  : null
              }
              onPinSpotlight={handlePinSpotlight}
              onBackToGrid={handleBackToGrid}
              onOpenVoiceContextMenu={openVoiceContextMenu}
            />
          </div>
        ) : streamLayoutMode === "spotlight" && effectiveSpotlightTrack ? (
          /* 2-4 Streams: Spotlight (1 Main + Secondary Strip) */
          <div className="flex h-full min-h-0 gap-2">
            <div className="min-h-0 min-w-0 flex-1">
              <StreamTile
                item={effectiveSpotlightTrack}
                watchedCount={watchedTracks.length}
                isSpotlight
                nativeStats={
                  effectiveSpotlightTrack.isLocal &&
                  effectiveSpotlightTrack.source === "screen_share"
                    ? nativeScreenStats
                    : null
                }
                onPinSpotlight={handlePinSpotlight}
                onBackToGrid={handleBackToGrid}
                onOpenVoiceContextMenu={openVoiceContextMenu}
              />
            </div>
            <div className="flex w-[250px] shrink-0 flex-col gap-2 min-h-0 overflow-y-auto xl:w-[290px]">
              {secondaryTracks.map((track) => (
                <div key={track.key} className="aspect-video w-full shrink-0">
                  <StreamTile
                    item={track}
                    watchedCount={watchedTracks.length}
                    isSpotlight={false}
                    compact
                    nativeStats={
                      track.isLocal && track.source === "screen_share"
                        ? nativeScreenStats
                        : null
                    }
                    onPinSpotlight={handlePinSpotlight}
                    onBackToGrid={handleBackToGrid}
                    onOpenVoiceContextMenu={openVoiceContextMenu}
                  />
                </div>
              ))}
            </div>
          </div>
        ) : watchedTracks.length === 2 ? (
          /* 2 Streams: Equal Grid */
          <div className="grid h-full min-h-0 grid-cols-1 grid-rows-1 gap-2 lg:grid-cols-2">
            {watchedTracks.map((track) => (
              <div key={track.key} className="h-full w-full min-h-0 min-w-0">
                <StreamTile
                  item={track}
                  watchedCount={watchedTracks.length}
                  isSpotlight={false}
                  nativeStats={
                    track.isLocal && track.source === "screen_share"
                      ? nativeScreenStats
                      : null
                  }
                  onPinSpotlight={handlePinSpotlight}
                  onBackToGrid={handleBackToGrid}
                  onOpenVoiceContextMenu={openVoiceContextMenu}
                />
              </div>
            ))}
          </div>
        ) : (
          /* 3-4 Streams: 2x2 Grid */
          <div className="grid h-full min-h-0 grid-cols-2 grid-rows-2 gap-2">
            {watchedTracks.map((track) => (
              <div key={track.key} className="h-full w-full min-h-0 min-w-0">
                <StreamTile
                  item={track}
                  watchedCount={watchedTracks.length}
                  isSpotlight={false}
                  nativeStats={
                    track.isLocal && track.source === "screen_share"
                      ? nativeScreenStats
                      : null
                  }
                  onPinSpotlight={handlePinSpotlight}
                  onBackToGrid={handleBackToGrid}
                  onOpenVoiceContextMenu={openVoiceContextMenu}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Compact Participant Strip when watching streams */}
      {watchedTracks.length > 0 && participants.length > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-purple-500/15 bg-[#161122] px-3 py-1.5">
          {participants.map((member) => {
            const avatarUrl = memberAvatarMap.get(member.identity) ?? null;
            const isLocallyMuted =
              !member.isLocal &&
              (Boolean(localMutedUsers[member.identity]) ||
                (userVolumes[member.identity] ?? 100) === 0);

            return (
              <button
                key={member.identity}
                type="button"
                data-zephord-context="voice-participant"
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openVoiceContextMenu({
                    userId: member.identity,
                    displayName: member.name,
                    avatarUrl,
                    isLocal: member.isLocal,
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
                title="Chuột phải để chỉnh âm lượng & tùy chọn"
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition ${
                  member.isSpeaking
                    ? "zp-speaking-ring border-[#23a55a] bg-[#1b2b24] text-white"
                    : "border-purple-500/20 bg-[#1D162D] text-[#C4B5FD] hover:border-purple-400/50 hover:text-white"
                }`}
              >
                <Avatar
                  name={member.name}
                  avatarUrl={avatarUrl}
                  size="xs"
                  speaking={member.isSpeaking}
                />
                <span className="max-w-[90px] truncate">{member.name}</span>
                {isLocallyMuted && (
                  <VolumeX className="h-3 w-3 shrink-0 text-pink-300" />
                )}
                {member.isMuted && (
                  <MicOff className="h-3 w-3 shrink-0 text-rose-400" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Fixed Bottom Control Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-purple-500/20 bg-[#140F20] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-xs text-[#B4A7D6]">
          <span className="h-2 w-2 shrink-0 rounded-full bg-[#23a55a]" />
          <span className="truncate font-medium text-[#E9E3F5]">
            {activeChannelName ?? "Kênh thoại"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void toggleMute()}
            title={isMuted ? "Bật micro" : "Tắt micro"}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
              isMuted
                ? "bg-rose-600/90 text-white hover:bg-rose-700"
                : "bg-[#251C38] text-[#E9E3F5] hover:bg-[#342750]"
            }`}
          >
            {isMuted ? (
              <MicOff className="h-3.5 w-3.5" />
            ) : (
              <Mic className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {isMuted ? "Đang tắt mic" : "Micro"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void toggleDeafen()}
            title={isDeafened ? "Bật lại âm thanh" : "Tắt âm thanh phòng"}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
              isDeafened
                ? "bg-rose-600/90 text-white hover:bg-rose-700"
                : "bg-[#251C38] text-[#E9E3F5] hover:bg-[#342750]"
            }`}
          >
            {isDeafened ? (
              <HeadphoneOff className="h-3.5 w-3.5" />
            ) : (
              <Headphones className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {isDeafened ? "Đang tắt loa" : "Âm thanh"}
            </span>
          </button>

          {isScreenSharing ? (
            <>
              <button
                type="button"
                onClick={() => setShowGoLiveModal(true)}
                title="Đổi cửa sổ hoặc màn hình đang chia sẻ"
                className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/30 bg-[#251C38] px-2.5 py-1.5 text-xs font-semibold text-[#E9E3F5] transition hover:border-[#D946EF] hover:bg-[#342750] hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[#D946EF]" />
                <span className="hidden sm:inline">Đổi nguồn</span>
              </button>
              <button
                type="button"
                onClick={handleStopScreenShare}
                title="Dừng chia sẻ màn hình"
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-bold text-white transition hover:bg-rose-700"
              >
                <MonitorOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Dừng chia sẻ</span>
              </button>
            </>
          ) : (
            canStream && (
              <button
                type="button"
                onClick={() => setShowGoLiveModal(true)}
                title="Chia sẻ màn hình"
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] px-2.5 py-1.5 text-xs font-bold text-white transition hover:brightness-110"
              >
                <MonitorPlay className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Chia sẻ màn hình</span>
              </button>
            )
          )}
        </div>
      </div>

      {showGoLiveModal && (
        <Suspense fallback={null}>
          <GoLiveModal isOpen onClose={() => setShowGoLiveModal(false)} />
        </Suspense>
      )}
    </section>
  );
}
