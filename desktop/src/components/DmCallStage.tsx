import {
  ChevronDown,
  ChevronUp,
  HeadphoneOff,
  Headphones,
  Mic,
  MicOff,
  MonitorOff,
  MonitorPlay,
  Music,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  VolumeX,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { formatCallDuration } from "../lib/callSound";
import { playSoundboardAudio } from "../lib/sound";
import { useAuthStore } from "../stores/authStore";
import { useChatStore } from "../stores/chatStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useDmCallStore } from "../stores/useDmCallStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { DmChannel, ServerSound } from "../types/api";
import { Avatar } from "./Avatar";
import { StreamTile } from "./StreamTile";

const GoLiveModal = lazy(() =>
  import("./GoLiveModal").then((m) => ({ default: m.GoLiveModal })),
);
const SoundboardPopover = lazy(() =>
  import("./SoundboardPopover").then((m) => ({ default: m.SoundboardPopover })),
);

interface DmCallStageProps {
  dmChannel: DmChannel;
  layoutMode: "full" | "side";
}

export function DmCallStage({ dmChannel, layoutMode }: DmCallStageProps) {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);

  const status = useDmCallStore((s) => s.status);
  const dmChannelId = useDmCallStore((s) => s.dmChannelId);
  const peerUser = useDmCallStore((s) => s.peerUser);
  const startedAt = useDmCallStore((s) => s.startedAt);
  const acceptedAt = useDmCallStore((s) => s.acceptedAt);
  const stageCollapsed = useDmCallStore((s) => s.stageCollapsed);
  const pendingScreenShare = useDmCallStore((s) => s.pendingScreenShare);
  const dmSoundToast = useDmCallStore((s) => s.dmSoundToast);
  const endCall = useDmCallStore((s) => s.endCall);
  const toggleStageCollapsed = useDmCallStore((s) => s.toggleStageCollapsed);
  const consumePendingScreenShare = useDmCallStore(
    (s) => s.consumePendingScreenShare,
  );
  const showDmSoundToast = useDmCallStore((s) => s.showDmSoundToast);

  const connectionState = useVoiceStore((s) => s.connectionState);
  const activeCallMode = useVoiceStore((s) => s.activeCallMode);
  const participants = useVoiceStore((s) => s.participants);
  const isMuted = useVoiceStore((s) => s.isMuted);
  const isDeafened = useVoiceStore((s) => s.isDeafened);
  const isScreenSharing = useVoiceStore((s) => s.isScreenSharing);
  const isCameraOn = useVoiceStore((s) => s.isCameraOn);
  const videoTracks = useVoiceStore((s) => s.videoTracks);
  const watchedStreamKeys = useVoiceStore((s) => s.watchedStreamKeys);
  const spotlightTrackKey = useVoiceStore((s) => s.spotlightTrackKey);
  const nativeScreenStats = useVoiceStore((s) => s.nativeScreenStats);
  const streamNotice = useVoiceStore((s) => s.streamNotice);
  const clearStreamNotice = useVoiceStore((s) => s.clearStreamNotice);
  const voicePingMs = useVoiceStore((s) => s.voicePingMs);
  const voiceRegion = useVoiceStore((s) => s.voiceRegion);
  const voiceTransportType = useVoiceStore((s) => s.voiceTransportType);
  const toggleMute = useVoiceStore((s) => s.toggleMute);
  const toggleDeafen = useVoiceStore((s) => s.toggleDeafen);
  const toggleCamera = useVoiceStore((s) => s.toggleCamera);
  const stopScreenShare = useVoiceStore((s) => s.stopScreenShare);
  const startWatchingStream = useVoiceStore((s) => s.startWatchingStream);
  const setSpotlightTrackKey = useVoiceStore((s) => s.setSpotlightTrackKey);
  const sendDmSoundboardPacket = useVoiceStore(
    (s) => s.sendDmSoundboardPacket,
  );

  const servers = useChatStore((s) => s.servers);
  const openVoiceContextMenu = useChatStore((s) => s.openVoiceContextMenu);

  const gamingMode = useSettingsStore((s) => s.gamingMode);
  const inputMode = useSettingsStore((s) => s.inputMode);
  const localMutedUsers = useSettingsStore((s) => s.localMutedUsers);
  const soundboardVolume = useSettingsStore((s) => s.soundboardVolume);
  const soundboardMuted = useSettingsStore((s) => s.soundboardMuted);
  const audioOutputId = useSettingsStore((s) => s.audioOutputId);

  const dismissedStreamKeysRef = useRef<Set<string>>(new Set());

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showGoLiveModal, setShowGoLiveModal] = useState(false);
  const [showSoundboard, setShowSoundboard] = useState(false);
  const [soundServerId, setSoundServerId] = useState<string | null>(
    () => servers[0]?.id ?? null,
  );

  const isThisDmCall =
    dmChannelId === dmChannel.id &&
    (status === "outgoing_ringing" || status === "active");

  useEffect(() => {
    if (!isThisDmCall || status !== "active") return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isThisDmCall, status]);

  useEffect(() => {
    if (
      isThisDmCall &&
      status === "active" &&
      pendingScreenShare &&
      activeCallMode === "dm" &&
      connectionState === "connected"
    ) {
      consumePendingScreenShare();
      setShowGoLiveModal(true);
    }
  }, [
    isThisDmCall,
    status,
    pendingScreenShare,
    activeCallMode,
    connectionState,
    consumePendingScreenShare,
  ]);

  useEffect(() => {
    if (
      soundServerId &&
      servers.some((srv) => srv.id === soundServerId)
    ) {
      return;
    }
    setSoundServerId(servers[0]?.id ?? null);
  }, [servers, soundServerId]);

  const primaryVideoItem = useMemo(() => {
    if (videoTracks.length === 0) return null;
    if (spotlightTrackKey) {
      const matched = videoTracks.find((t) => t.key === spotlightTrackKey);
      if (matched) return matched;
    }
    return (
      videoTracks.find((t) => !t.isLocal && t.source === "screen_share") ??
      videoTracks.find((t) => t.source === "screen_share") ??
      videoTracks[0] ??
      null
    );
  }, [videoTracks, spotlightTrackKey]);

  const secondaryTracks = useMemo(() => {
    if (!primaryVideoItem || videoTracks.length <= 1) return [];
    return videoTracks.filter((t) => t.key !== primaryVideoItem.key);
  }, [videoTracks, primaryVideoItem]);

  useEffect(() => {
    if (!primaryVideoItem) return;
    if (watchedStreamKeys[primaryVideoItem.key]) return;
    if (dismissedStreamKeysRef.current.has(primaryVideoItem.key)) return;
    if (!primaryVideoItem.isLocal || !gamingMode) {
      startWatchingStream(primaryVideoItem.key);
    }
  }, [
    primaryVideoItem,
    watchedStreamKeys,
    gamingMode,
    startWatchingStream,
  ]);

  useEffect(() => {
    if (!isThisDmCall) {
      dismissedStreamKeysRef.current.clear();
    }
  }, [isThisDmCall]);

  if (!isThisDmCall || !currentUser) return null;

  const peer = peerUser ?? dmChannel.peer;
  const peerName = (peer.display_name || "").trim() || peer.username;
  const myName =
    (currentUser.display_name || "").trim() || currentUser.username || "Bạn";

  const localParticipant = participants.find((p) => p.isLocal) ?? null;
  const remoteParticipant = participants.find((p) => !p.isLocal) ?? null;
  const isPeerLocallyMuted = Boolean(localMutedUsers[peer.id]);

  const handlePlayDmSound = (sound: ServerSound) => {
    const myDisplayName = myName;
    if (!isDeafened && !soundboardMuted) {
      playSoundboardAudio(
        sound.audio_url,
        soundboardVolume,
        audioOutputId,
        sound.id,
      );
    }
    showDmSoundToast({
      emoji: sound.emoji || "🔊",
      name: sound.name,
      triggeredByName: myDisplayName,
    });
    void sendDmSoundboardPacket({
      audio_url: sound.audio_url,
      name: sound.name,
      emoji: sound.emoji || "🔊",
      triggered_by_name: myDisplayName,
    });
  };

  if (status === "outgoing_ringing") {
    return (
      <section className="shrink-0 border-b border-purple-500/20 bg-[#120c20] px-4 py-5">
        <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 text-center">
          <div className="flex items-center justify-center gap-6">
            <div className="flex flex-col items-center gap-1.5">
              <div className="rounded-full ring-2 ring-purple-500/35 ring-offset-2 ring-offset-[#120c20]">
                <Avatar
                  name={myName}
                  avatarUrl={currentUser.avatar_url}
                  size="lg"
                />
              </div>
              <span className="max-w-[110px] truncate text-xs font-semibold text-[#d8ccf0]">
                {myName}
              </span>
            </div>

            <div className="flex items-center gap-1 text-[#d946ef]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#b545f0]" />
              <span className="h-1.5 w-1.5 rounded-full bg-[#d946ef]" />
              <span className="h-1.5 w-1.5 rounded-full bg-[#e879f9]" />
            </div>

            <div className="flex flex-col items-center gap-1.5">
              <div className="relative">
                {!gamingMode && (
                  <span className="pointer-events-none absolute -inset-1.5 rounded-full border-2 border-[#d946ef]/65 animate-ping" />
                )}
                <div className="relative rounded-full ring-2 ring-[#d946ef] ring-offset-2 ring-offset-[#120c20]">
                  <Avatar
                    name={peerName}
                    avatarUrl={peer.avatar_url}
                    size="lg"
                  />
                </div>
              </div>
              <span className="max-w-[110px] truncate text-xs font-semibold text-white">
                {peerName}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-center gap-2 text-xs font-medium text-[#c4b5fd]">
              <Phone className="h-3.5 w-3.5 text-[#e879f9]" />
              <span>Đang đổ chuông tới {peerName}...</span>
            </div>
            <button
              type="button"
              onClick={() => void endCall(token)}
              className="inline-flex items-center gap-2 rounded-full bg-rose-600 px-5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-rose-500"
            >
              <PhoneOff className="h-3.5 w-3.5" />
              <span>Hủy cuộc gọi</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  const pingColorClass =
    voicePingMs === null
      ? "text-[#9a8ec2]"
      : voicePingMs < 80
        ? "text-[#23a55a]"
        : voicePingMs <= 150
          ? "text-[#f0b232]"
          : "text-rose-400";

  const durationText = formatCallDuration(acceptedAt ?? startedAt, nowMs);

  return (
    <section
      className={`relative flex shrink-0 flex-col border-b border-purple-500/20 bg-[#120c20] ${
        layoutMode === "side" && !stageCollapsed
          ? "h-full min-w-0 flex-1 border-b-0"
          : ""
      }`}
    >
      {/* Top Call Bar */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-purple-500/15 bg-[#161026] px-4 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              connectionState === "connected"
                ? "bg-[#23a55a]"
                : "bg-amber-400"
            }`}
          />
          <span className="truncate font-bold text-white">
            {connectionState === "connected"
              ? `Đang gọi thoại 1-1 với ${peerName}`
              : `Đang kết nối âm thanh với ${peerName}...`}
          </span>
          <span className="rounded-md bg-[#251c38] px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[#e9d5ff]">
            {durationText}
          </span>
          {voicePingMs !== null && (
            <span
              title={`Độ trễ WebRTC: ${voicePingMs} ms · ${voiceRegion ?? "Tự động"}${voiceTransportType ? ` (${voiceTransportType})` : ""}`}
              className={`hidden font-mono text-[11px] font-bold sm:inline ${pingColorClass}`}
            >
              {voicePingMs} ms
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {stageCollapsed && (
            <>
              <button
                type="button"
                disabled={inputMode === "push_to_talk"}
                onClick={() => void toggleMute()}
                title={isMuted ? "Bật Micro" : "Tắt Micro"}
                className={`rounded-lg p-1.5 transition ${
                  isMuted
                    ? "bg-rose-500/20 text-rose-300"
                    : "bg-[#251c38] text-[#e9e3f5] hover:bg-[#342750]"
                }`}
              >
                {isMuted ? (
                  <MicOff className="h-3.5 w-3.5" />
                ) : (
                  <Mic className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void toggleDeafen()}
                title={isDeafened ? "Mở loa" : "Tắt loa"}
                className={`rounded-lg p-1.5 transition ${
                  isDeafened
                    ? "bg-rose-500/20 text-rose-300"
                    : "bg-[#251c38] text-[#e9e3f5] hover:bg-[#342750]"
                }`}
              >
                {isDeafened ? (
                  <HeadphoneOff className="h-3.5 w-3.5" />
                ) : (
                  <Headphones className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void endCall(token)}
                title="Kết thúc cuộc gọi"
                className="rounded-lg bg-rose-600 p-1.5 text-white transition hover:bg-rose-500"
              >
                <PhoneOff className="h-3.5 w-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={toggleStageCollapsed}
            title={stageCollapsed ? "Mở rộng sân khấu" : "Thu gọn sân khấu"}
            className="inline-flex items-center gap-1 rounded-lg bg-[#251c38] px-2.5 py-1 text-[11px] font-semibold text-[#c4b5fd] transition hover:bg-[#342750] hover:text-white"
          >
            {stageCollapsed ? (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Mở rộng</span>
              </>
            ) : (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Thu gọn</span>
              </>
            )}
          </button>
        </div>
      </div>

      {streamNotice && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-200">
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

      {!stageCollapsed && (
        <div
          className={`flex min-h-0 flex-col gap-3 p-3.5 ${
            layoutMode === "side" ? "flex-1" : ""
          }`}
        >
          {dmSoundToast && (
            <div className="mx-auto inline-flex items-center gap-1.5 rounded-full border border-purple-500/30 bg-[#251c38] px-3 py-1 text-[11px] text-[#ede9fe]">
              <span>{dmSoundToast.emoji}</span>
              <span>
                <strong className="text-white">
                  {dmSoundToast.triggeredByName}
                </strong>{" "}
                vừa phát <strong>{dmSoundToast.name}</strong>
              </span>
            </div>
          )}

          {/* Screen Share / Video Stage */}
          {primaryVideoItem && (
            <div
              className={`flex min-h-0 flex-col gap-2 ${
                layoutMode === "side" ? "flex-1" : ""
              }`}
            >
              <div
                className={`flex min-h-0 w-full items-center justify-center ${
                  layoutMode === "side"
                    ? "flex-1"
                    : "mx-auto max-h-[340px] max-w-4xl"
                }`}
              >
                {watchedStreamKeys[primaryVideoItem.key] ? (
                  <div className="h-full w-full min-h-[220px]">
                    <StreamTile
                      item={primaryVideoItem}
                      watchedCount={1}
                      isSpotlight={false}
                      nativeStats={
                        primaryVideoItem.isLocal ? nativeScreenStats : null
                      }
                      onOpenVoiceContextMenu={openVoiceContextMenu}
                    />
                  </div>
                ) : (
                  <div className="flex h-full min-h-[220px] w-full flex-col items-center justify-center gap-2.5 rounded-xl border border-purple-500/25 bg-black px-5 py-6 text-center">
                    <div className="text-sm font-bold text-white">
                      {primaryVideoItem.participantName}
                      {primaryVideoItem.isLocal ? " (Bạn)" : ""}
                    </div>
                    <p className="text-[11px] text-[#9A8EC2]">
                      {primaryVideoItem.isLocal
                        ? "Bấm để xem trước màn hình bạn đang chia sẻ."
                        : "Đang chia sẻ màn hình trực tiếp"}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        dismissedStreamKeysRef.current.delete(
                          primaryVideoItem.key,
                        );
                        startWatchingStream(primaryVideoItem.key);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] px-4 py-2 text-xs font-bold text-white shadow-lg shadow-fuchsia-500/20 transition hover:brightness-110"
                    >
                      <span>Bấm để xem stream</span>
                    </button>
                  </div>
                )}
              </div>

              {secondaryTracks.length > 0 && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {secondaryTracks.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setSpotlightTrackKey(item.key)}
                      className="rounded-lg border border-purple-500/25 bg-[#1b142c] px-2.5 py-1 text-[11px] font-semibold text-[#d8ccf0] transition hover:border-[#d946ef] hover:text-white"
                    >
                      Chuyển sang: {item.participantName}{" "}
                      {item.source === "screen_share" ? "(Màn hình)" : "(Cam)"}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 2 Symmetric Participant Cards */}
          <div
            className={`mx-auto grid w-full max-w-2xl grid-cols-2 gap-3 ${
              primaryVideoItem ? "max-w-lg" : ""
            }`}
          >
            {/* Self Card */}
            <div
              data-zephord-context="voice-participant"
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openVoiceContextMenu({
                  userId: currentUser.id,
                  displayName: myName,
                  avatarUrl: currentUser.avatar_url,
                  isLocal: true,
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
              className={`flex items-center gap-3 rounded-2xl border bg-[#1b142c] transition ${
                primaryVideoItem ? "px-3 py-2" : "px-4 py-3.5"
              } ${
                localParticipant?.isSpeaking && !isMuted
                  ? "zp-speaking-ring border-[#23a55a] ring-1 ring-[#23a55a]/50"
                  : "border-purple-500/20"
              }`}
            >
              <div
                className={`rounded-full transition ${
                  localParticipant?.isSpeaking && !isMuted
                    ? "zp-speaking-ring ring-2 ring-[#23a55a] ring-offset-2 ring-offset-[#1b142c]"
                    : ""
                }`}
              >
                <Avatar
                  name={myName}
                  avatarUrl={currentUser.avatar_url}
                  size={primaryVideoItem ? "sm" : "lg"}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-bold text-white">
                  {myName}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#9a8ec2]">
                  <span>Bạn</span>
                  {isMuted && <MicOff className="h-3 w-3 text-rose-400" />}
                  {isDeafened && (
                    <HeadphoneOff className="h-3 w-3 text-rose-400" />
                  )}
                </div>
              </div>
            </div>

            {/* Peer Card */}
            <div
              data-zephord-context="voice-participant"
              title="Chuột phải để chỉnh âm lượng (0%–200%) & tắt tiếng riêng"
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openVoiceContextMenu({
                  userId: peer.id,
                  displayName: peerName,
                  avatarUrl: peer.avatar_url,
                  isLocal: false,
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
              className={`flex items-center gap-3 rounded-2xl border bg-[#1b142c] transition ${
                primaryVideoItem ? "px-3 py-2" : "px-4 py-3.5"
              } ${
                remoteParticipant?.isSpeaking
                  ? "zp-speaking-ring border-[#23a55a] ring-1 ring-[#23a55a]/50"
                  : "border-purple-500/20 hover:border-purple-500/40"
              }`}
            >
              <div
                className={`rounded-full transition ${
                  remoteParticipant?.isSpeaking
                    ? "zp-speaking-ring ring-2 ring-[#23a55a] ring-offset-2 ring-offset-[#1b142c]"
                    : ""
                }`}
              >
                <Avatar
                  name={peerName}
                  avatarUrl={peer.avatar_url}
                  size={primaryVideoItem ? "sm" : "lg"}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-bold text-white">
                  {peerName}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#9a8ec2]">
                  <span>
                    {remoteParticipant
                      ? "Đã kết nối"
                      : connectionState === "connected"
                        ? "Đang vào phòng..."
                        : "Đang kết nối"}
                  </span>
                  {remoteParticipant?.isMuted && (
                    <MicOff
                      className="h-3 w-3 text-rose-400"
                      aria-label="Đối phương đang tắt mic"
                    />
                  )}
                  {isPeerLocallyMuted && (
                    <VolumeX
                      className="h-3 w-3 text-pink-400"
                      aria-label="Bạn đã tắt tiếng người này"
                    />
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Control Bar */}
          <div className="relative flex flex-wrap items-center justify-center gap-2 pt-0.5">
            <button
              type="button"
              disabled={inputMode === "push_to_talk"}
              onClick={() => void toggleMute()}
              title={
                inputMode === "push_to_talk"
                  ? "Đang dùng chế độ Nhấn để nói (Push-to-Talk)"
                  : isMuted
                    ? "Bật Micro"
                    : "Tắt Micro"
              }
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                isMuted
                  ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/35 hover:bg-rose-500/30"
                  : "bg-[#251c38] text-[#ede9fe] hover:bg-[#342750]"
              }`}
            >
              {isMuted ? (
                <MicOff className="h-4 w-4 text-rose-400" />
              ) : (
                <Mic className="h-4 w-4" />
              )}
              <span>{isMuted ? "Bật Mic" : "Micro"}</span>
            </button>

            <button
              type="button"
              onClick={() => void toggleDeafen()}
              title={isDeafened ? "Mở lại Tai nghe" : "Tắt Tai nghe"}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                isDeafened
                  ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/35 hover:bg-rose-500/30"
                  : "bg-[#251c38] text-[#ede9fe] hover:bg-[#342750]"
              }`}
            >
              {isDeafened ? (
                <HeadphoneOff className="h-4 w-4 text-rose-400" />
              ) : (
                <Headphones className="h-4 w-4" />
              )}
              <span>{isDeafened ? "Mở loa" : "Tai nghe"}</span>
            </button>

            <button
              type="button"
              disabled={connectionState !== "connected" && !isCameraOn}
              onClick={() => void toggleCamera()}
              title={isCameraOn ? "Tắt Camera" : "Bật Camera"}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                isCameraOn
                  ? "bg-[#23a55a] text-white"
                  : "bg-[#251c38] text-[#ede9fe] hover:bg-[#342750]"
              }`}
            >
              {isCameraOn ? (
                <Video className="h-4 w-4" />
              ) : (
                <VideoOff className="h-4 w-4" />
              )}
              <span>Camera</span>
            </button>

            <button
              type="button"
              disabled={connectionState !== "connected"}
              onClick={() => setShowGoLiveModal(true)}
              title="Chia sẻ màn hình 1080p 60/120fps"
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:opacity-45 ${
                isScreenSharing
                  ? "bg-gradient-to-r from-[#8B3DFF] to-[#D946EF] text-white shadow-sm"
                  : "bg-[#251c38] text-[#ede9fe] hover:bg-[#342750]"
              }`}
            >
              <MonitorPlay className="h-4 w-4" />
              <span>
                {isScreenSharing ? "Đổi nguồn phát" : "Chia sẻ màn hình"}
              </span>
            </button>

            {isScreenSharing && (
              <button
                type="button"
                onClick={() => void stopScreenShare()}
                title="Dừng chia sẻ màn hình"
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/20 px-3 py-2 text-xs font-semibold text-rose-200 ring-1 ring-rose-500/35 transition hover:bg-rose-500/30"
              >
                <MonitorOff className="h-4 w-4 text-rose-400" />
                <span className="hidden sm:inline">Dừng phát</span>
              </button>
            )}

            <button
              type="button"
              disabled={!soundServerId || connectionState !== "connected"}
              onClick={() => setShowSoundboard((prev) => !prev)}
              title={
                soundServerId
                  ? "Mở Soundboard"
                  : "Tham gia ít nhất 1 máy chủ để dùng Soundboard"
              }
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                showSoundboard
                  ? "bg-[#b545f0] text-white"
                  : "bg-[#251c38] text-[#ede9fe] hover:bg-[#342750]"
              }`}
            >
              <Music className="h-4 w-4" />
              <span className="hidden md:inline">Soundboard</span>
            </button>

            <button
              type="button"
              onClick={() => void endCall(token)}
              title="Kết thúc cuộc gọi"
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-rose-500"
            >
              <PhoneOff className="h-4 w-4" />
              <span>Kết thúc</span>
            </button>

            {showSoundboard && soundServerId && (
              <Suspense fallback={null}>
                <SoundboardPopover
                  serverId={soundServerId}
                  channelId={dmChannel.id}
                  allowServerSwitch
                  onChangeServerId={setSoundServerId}
                  onPlaySoundOverride={handlePlayDmSound}
                  onClose={() => setShowSoundboard(false)}
                />
              </Suspense>
            )}
          </div>
        </div>
      )}

      {showGoLiveModal && (
        <Suspense fallback={null}>
          <GoLiveModal
            isOpen
            onClose={() => setShowGoLiveModal(false)}
          />
        </Suspense>
      )}
    </section>
  );
}
